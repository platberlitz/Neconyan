/* global window */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { withStoryProviders } from './story-studio-providers.js';
import { openStoryManuscript } from './story-mode-e2e-helpers.js';
import { consentQuestion } from './story-standalone-helpers.js';

const MODULES = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const SAVE_WAIT_REASON = 'Wait for the passage to finish saving before retrying.';
const RETRY_DEFAULT_TITLE = 'Retry the last passage (Alt+R)';
const NO_MODEL_REASON = 'Connect a model to get suggestions.';
const isChatSave = url => /\/api\/chats\/(save|patch|append)$/.test(new URL(url).pathname);

test.describe.configure({ mode: 'default' });
test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

async function openStoryRetryTest(page, { active }) {
    const client = page.request;
    const headers = { 'X-CSRF-Token': (await (await client.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await client.post('/api/' + path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };

    const id = randomUUID();
    const charName = 'Story retry wait ' + id;
    const chatName = 'Story retry chat ' + id;
    let avatar = '';
    const saves = { total: 0, held: 0, fate: null, hold() {}, release() {} };

    try {
        await isolateSettingsSaves(page, settings => {
            settings.main_api = 'openai';
            settings.oai_settings = {
                ...settings.oai_settings,
                stream_openai: false,
                chat_completion_source: 'custom',
                custom_url: active.url,
                custom_model: active.model,
            };
            settings.power_user = {
                ...settings.power_user,
                auto_label_chat: false,
                reply_generation_location: 'browser',
            };
            settings.extension_settings.disabledExtensions = (settings.extension_settings.disabledExtensions ?? [])
                .filter(name => name !== 'connection-manager');
            settings.extension_settings['Neconyan-Story-Mode'] = { roleBindings: {} };
        });

        await page.route('**/api/notebooks/reply-requirements', route => route.fulfill({ json: { required: false } }));
        await page.route('**/api/backends/chat-completions/generate', route =>
            route.request().postDataJSON().custom_url === active.url ? route.continue() : route.abort());

        avatar = await (await post('characters/create', { ch_name: charName, first_mes: 'A harbour lantern.' })).text();
        const fields = { avatar_url: avatar, file_name: chatName };
        const { account, vacancy } = JSON.parse((await post('chats/get', { ...fields, allow_create: true })).headers()['x-neconyan-roleplay']);
        await post('chats/save', {
            ...fields,
            roleplay: { account, vacancy, operationKey: randomUUID() },
            chat: [
                { user_name: 'Writer', character_name: charName, chat_metadata: { story_mode: { enabled: true } } },
                { name: charName, is_user: false, mes: 'The harbour lantern dimmed at dusk.', extra: {} },
                { name: 'Writer', is_user: true, mes: 'The tide rose along the quay.', extra: {} },
                {
                    name: charName,
                    is_user: false,
                    mes: 'A brass bell rang twice.',
                    swipe_id: 0,
                    swipes: ['A brass bell rang twice.'],
                    swipe_info: [{ extra: {} }],
                    extra: {},
                },
            ],
        });

        let gate = null;
        let open = null;
        const arm = () => { gate = new Promise(resolve => { open = resolve; }); };
        saves.hold = () => {
            saves.held = 0;
            arm();
        };
        saves.release = ({ holdNext = false } = {}) => {
            const release = open;
            gate = open = null;
            if (holdNext) arm();
            release?.();
        };

        await page.route(url => isChatSave(url.href), async route => {
            saves.total++;
            const parked = gate;
            if (parked) {
                saves.held++;
                await parked;
            }
            await (saves.fate ? saves.fate(route) : route.continue()).catch(() => {});
        });

        await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
        await page.addStyleTag({ content: '#toast-container { display: none !important; }' });
        await page.evaluate(async ({ avatar: cardAvatar, chatName: targetChat }) => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(card => card.avatar === cardAvatar), { switchMenu: false });
            if (core.getCurrentChatId() !== targetChat) await core.openCharacterChat(targetChat);
            core.setOnlineStatus('Story fixture connection');
        }, { avatar, chatName });

        await openStoryManuscript(page);
        const pending = () => page.evaluate(async () => (await import('/script.js')).storyRewriteSavePending());
        await expect.poll(pending).toBe(false);
        await expect(page.locator('#sbstory-retry')).toBeVisible();

        const beginSave = () => page.evaluate(async () => { void (await import('/script.js')).saveMetadata(); });
        const holdSave = async () => {
            saves.hold();
            await beginSave();
            await expect.poll(() => saves.held, { message: 'A real chat save must be held' }).toBe(1);
            expect(await pending()).toBe(true);
        };
        const refreshBar = () => page.evaluate(async modules => {
            (await import(modules + 'ui.js')).refreshBar();
        }, MODULES);
        const cleanup = async () => {
            saves.release();
            await page.close().catch(() => {});
            if (avatar) {
                await client.post('/api/characters/delete', { headers, data: { avatar_url: avatar, delete_chats: true } }).catch(() => {});
            }
        };

        return { saves, pending, beginSave, holdSave, refreshBar, cleanup };
    } catch (error) {
        saves.release();
        if (avatar) {
            await client.post('/api/characters/delete', { headers, data: { avatar_url: avatar, delete_chats: true } }).catch(() => {});
        }
        throw error;
    }
}

test.describe('Story bar Retry on touch (393x852)', () => {
    test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

    test('Story bar Retry re-enables after a held save settles and runs one swipe', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryRetryTest(page, providers);
            try {
                const retryBtn = page.locator('#sbstory-retry');
                const retryReason = page.locator('#sbstory-retry-reason');

                await story.holdSave();
                await story.refreshBar();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
                await expect(retryBtn).toHaveAttribute('title', SAVE_WAIT_REASON);
                await expect(retryReason).toHaveText(SAVE_WAIT_REASON);

                story.saves.release();
                await expect.poll(story.pending).toBe(false);
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');
                await expect(retryBtn).toHaveAttribute('title', RETRY_DEFAULT_TITLE);
                await expect(retryReason).toHaveText('');

                providers.active.reply = () => 'A new lantern flickered.';
                await retryBtn.click();
                await expect.poll(() => providers.active.calls.length).toBe(1);
                await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).swipes.length)).toBe(2);
            } finally {
                await story.cleanup();
            }
        });
    });
});

test.describe('Story bar Retry and Role routing on desktop (1280x900)', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('Story bar Retry re-enables after a #chat mutation during a held save', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryRetryTest(page, providers);
            try {
                const retryBtn = page.locator('#sbstory-retry');
                const retryReason = page.locator('#sbstory-retry-reason');

                await story.holdSave();
                await page.evaluate(() => {
                    const context = window.SillyTavern.getContext();
                    context.chat[0].mes = 'The harbour lantern glowed brighter.';
                    context.updateMessageBlock(0, context.chat[0]);
                });

                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
                await expect(retryBtn).toHaveAttribute('title', SAVE_WAIT_REASON);
                await expect(retryReason).toHaveText(SAVE_WAIT_REASON);

                story.saves.release();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');
                await expect(retryBtn).toHaveAttribute('title', RETRY_DEFAULT_TITLE);
                await expect(retryReason).toHaveText('');

                providers.active.reply = () => 'The brass bell answered.';
                await retryBtn.click();
                await expect.poll(() => providers.active.calls.length).toBe(1);
                await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).swipes.length)).toBe(2);
            } finally {
                await story.cleanup();
            }
        });
    });

    test('Role routing popover clears the save-wait note automatically', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryRetryTest(page, providers);
            try {
                const routeNote = page.locator('[data-route-availability="continuation"]');

                await story.holdSave();
                await page.evaluate(async modules => {
                    (await import(modules + 'presets.js')).openRoleRouting('continuation');
                }, MODULES);

                await expect(routeNote).toBeVisible();
                await expect(routeNote).toHaveText(SAVE_WAIT_REASON);

                story.saves.release();
                await expect(routeNote).toHaveText('');
                await expect(routeNote).toBeHidden();
            } finally {
                await story.cleanup();
            }
        });
    });

    test('consecutive saves, refused 507 save, and non-save block transitions', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryRetryTest(page, providers);
            try {
                const retryBtn = page.locator('#sbstory-retry');
                const retryReason = page.locator('#sbstory-retry-reason');
                const barStatus = page.locator('#sbstory-bar .sbstory-status[role="status"]');

                // (a) Consecutive saves + click during save.
                await story.holdSave();
                await retryBtn.click();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
                await expect(barStatus).toHaveText(SAVE_WAIT_REASON);

                await story.beginSave();
                story.saves.release({ holdNext: true });
                await expect.poll(() => story.saves.held).toBe(2);
                await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');

                story.saves.release();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');
                await expect(retryReason).toHaveText('');
                await expect(barStatus).toHaveText('');
                await page.keyboard.press('Escape');

                // (b) Refused save (507).
                await page.evaluate(async () => {
                    (await import('/scripts/roleplay-save-chain.js')).setRoleplaySaveRetryDelays([]);
                });
                await story.holdSave();
                await story.refreshBar();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');

                story.saves.fate = route => route.fulfill({ status: 507, json: { error: 'roleplay_store_full' } });
                story.saves.release();
                await expect.poll(story.pending).toBe(false);
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');

                // (c) Non-save block replaces save-wait.
                story.saves.fate = null;
                await story.holdSave();
                await story.refreshBar();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
                await expect(retryReason).toHaveText(SAVE_WAIT_REASON);

                await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    api.updateSettings({ roleBindings: { continuation: { connectionProfileId: 'missing-profile' } } });
                    (await import('/script.js')).setOnlineStatus('no_connection');
                }, MODULES);

                story.saves.release();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
                await expect(retryReason).toHaveText(NO_MODEL_REASON);

                // (d) With a connection to fall back on, Retry asks first, and a refusal sends nothing.
                await page.evaluate(async () => (await import('/script.js')).setOnlineStatus('Story fixture connection'));
                await story.refreshBar();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');
                await expect(retryReason).toHaveText('');
                const sentBefore = providers.active.calls.length;
                await retryBtn.click();
                const question = consentQuestion(page);
                await expect(question).toContainText('a saved connection that no longer exists');
                await question.locator('.popup-button-cancel').click();
                await expect(question).toBeHidden();
                await expect(retryBtn).toHaveAttribute('aria-disabled', 'false');
                expect(providers.active.calls).toHaveLength(sentBefore);
            } finally {
                await story.cleanup();
            }
        });
    });
});
