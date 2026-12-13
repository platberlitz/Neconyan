/* global window, document */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { withStoryProviders } from './story-studio-providers.js';

const MODULES = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const WAIT_BUSY_TEXT = 'Wait for the current reply to finish.';

test.describe.configure({ mode: 'default' });
test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

async function openStoryTryAgainTest(page, { active }) {
    const client = page.request;
    const headers = { 'X-CSRF-Token': (await (await client.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await client.post('/api/' + path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };

    const id = randomUUID();
    const charName = 'Story try again ' + id;
    const chatName = 'Story try again chat ' + id;
    let avatar = '';
    const pendingReplies = [];

    const holdReply = () => {
        let resolve = null;
        const promise = new Promise(done => { resolve = done; });
        pendingReplies.push(resolve);
        active.reply = () => promise;
        return {
            resolve(text) {
                const done = resolve;
                resolve = null;
                done?.(text);
            },
        };
    };

    const releaseReplies = () => {
        while (pendingReplies.length) {
            const done = pendingReplies.pop();
            done?.('settled');
        }
    };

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

        await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
        await page.addStyleTag({ content: '#toast-container { display: none !important; }' });
        await page.evaluate(async ({ avatar: cardAvatar, chatName: targetChat }) => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(card => card.avatar === cardAvatar), { switchMenu: false });
            if (core.getCurrentChatId() !== targetChat) await core.openCharacterChat(targetChat);
            core.setOnlineStatus('Story fixture connection');
        }, { avatar, chatName });

        await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).storyRewriteSavePending())).toBe(false);

        const cleanup = async () => {
            releaseReplies();
            await page.evaluate(() => {
                delete document.body.dataset.generating;
                if (window.__m187OrigGetContext) {
                    window.SillyTavern.getContext = window.__m187OrigGetContext;
                    delete window.__m187OrigGetContext;
                }
            }).catch(() => {});
            await page.close().catch(() => {});
            if (avatar) {
                await client.post('/api/characters/delete', { headers, data: { avatar_url: avatar, delete_chats: true } }).catch(() => {});
            }
        };

        return { holdReply, cleanup };
    } catch (error) {
        releaseReplies();
        if (avatar) {
            await client.post('/api/characters/delete', { headers, data: { avatar_url: avatar, delete_chats: true } }).catch(() => {});
        }
        throw error;
    }
}

async function selectWords(page, { mesId, words }) {
    const desktop = page.viewportSize().width > 1000;
    const passage = page.locator(`#chat .mes[mesid="${mesId}"] .mes_text`);
    await passage.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await expect.poll(async () => {
        const result = await passage.evaluate((node, arg) => {
            const selection = window.getSelection();
            if (selection.toString() === arg.words && node.contains(selection.anchorNode)) {
                return { ready: Boolean(document.querySelector('.sbstory-toolbar')?.getBoundingClientRect().width) };
            }
            const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
            let text = walker.nextNode();
            while (text && !text.data.includes(arg.words)) text = walker.nextNode();
            if (!text) return { ready: false };
            const start = text.data.indexOf(arg.words);
            const end = start + arg.words.length;
            const range = document.createRange();
            if (arg.desktop) {
                range.setStart(text, start);
                range.setEnd(text, start + 1);
                const first = range.getBoundingClientRect();
                range.setStart(text, end - 1);
                range.setEnd(text, end);
                const last = range.getBoundingClientRect();
                return {
                    from: [first.left + first.width * 0.2, first.top + first.height / 2],
                    to: [last.right - last.width * 0.2, last.top + last.height / 2],
                };
            }
            range.setStart(text, start);
            range.setEnd(text, end);
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
            document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
            return { ready: false };
        }, { words, desktop });
        if (result.from) {
            await page.mouse.move(...result.from);
            await page.mouse.down();
            await page.mouse.move(...result.to, { steps: 12 });
            await page.mouse.up();
        }
        return Boolean(result.ready);
    }, { message: `The rendered words "${words}" must open the selection toolbar` }).toBe(true);
}

async function openPreviewFromSelection(page, { mesId, words }) {
    await selectWords(page, { mesId, words });
    await page.locator('.sbstory-toolbar .sbstory-tool', { hasText: /^Rewrite$/ }).click();
    await expect(page.locator('.sbstory-diff')).toBeVisible({ timeout: 45000 });
}

async function clearSelectionAndCloseToolbar(page) {
    await page.evaluate(() => {
        window.getSelection().removeAllRanges();
        document.dispatchEvent(new Event('selectionchange'));
    });
    await expect(page.locator('.sbstory-toolbar')).toBeHidden();
    await expect(page.locator('.sbstory-diff')).toBeVisible();
}

async function restoreSwipingContext(page) {
    await page.evaluate(async modules => {
        if (window.__m187OrigGetContext) {
            window.SillyTavern.getContext = window.__m187OrigGetContext;
            delete window.__m187OrigGetContext;
        }
        (await import(modules + 'api.js')).refreshBusy();
    }, MODULES);
}

test.describe('Rewrite preview Try Again while busy on touch (393x852)', () => {
    test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

    test('closed toolbar + open preview disables Try Again with busy notice during active reply, then auto-clears and retries', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryTryAgainTest(page, providers);
            try {
                providers.active.reply = () => 'tide surged';
                await openPreviewFromSelection(page, { mesId: 1, words: 'tide rose' });
                await clearSelectionAndCloseToolbar(page);

                const heldReply = story.holdReply();
                await page.evaluate(async modules => {
                    void (await import(modules + 'api.js')).continueStory();
                }, MODULES);
                await expect.poll(() => providers.active.calls.length).toBe(2);

                const toolbar = page.locator('.sbstory-toolbar');
                const preview = page.locator('.sbstory-diff');
                const again = preview.locator('.sbstory-diff-again');
                const availability = page.locator('#sbstory-diff-availability');

                await expect(toolbar).toBeHidden();
                await expect(again).toBeDisabled();
                await expect(availability).toBeVisible();
                await expect(availability).toHaveText(WAIT_BUSY_TEXT);

                const box = await preview.boundingBox();
                expect(box).not.toBeNull();
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.y).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(393);
                expect(box.y + box.height).toBeLessThanOrEqual(852);

                await again.dispatchEvent('click');
                await page.evaluate(async modules => {
                    await (await import(modules + 'selection.js')).retry();
                }, MODULES);
                expect(providers.active.calls.length).toBe(2);

                heldReply.resolve(' Lantern light spilled onto the stones.');
                await expect.poll(() => page.evaluate(async modules => (await import(modules + 'api.js')).isBusy(), MODULES)).toBe(false);

                await expect(availability).toHaveText('');
                await expect(again).toBeEnabled();

                providers.active.reply = () => 'water climbed';
                await again.click();
                await expect(preview.locator('.sbstory-diff-count')).toHaveText('2 / 2', { timeout: 45000 });
                expect(providers.active.calls.length).toBe(3);
                await expect(toolbar).toBeHidden();
                await expect(availability).toHaveText('');
            } finally {
                await story.cleanup();
            }
        });
    });
});

test.describe('Rewrite preview Try Again while busy on desktop (1280x900)', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('closed toolbar + open preview while Refine is busy preserves diff scroll, handles click-while-busy fallback, and clears when Refine finishes', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryTryAgainTest(page, providers);
            try {
                const longRewrite = Array.from({ length: 18 }, (_, index) =>
                    `Paragraph ${index + 1}: the lantern swung slowly above the wet stones while the harbour mist thickened along the pier.`,
                ).join('\n\n');
                providers.active.reply = () => longRewrite;
                await openPreviewFromSelection(page, { mesId: 1, words: 'tide rose' });

                const body = page.locator('.sbstory-diff > .sbstory-diff-body');
                await expect.poll(() => body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
                const scrolledTop = await body.evaluate(el => {
                    el.scrollTop = 60;
                    return el.scrollTop;
                });
                expect(scrolledTop).toBeGreaterThan(0);

                await page.evaluate(async modules => {
                    (await import(modules + 'variations.js')).openPassageRefine(2);
                }, MODULES);
                await expect(page.locator('.sbstory-toolbar')).toBeHidden();

                const heldRefine = story.holdReply();
                const refineInput = page.locator('.sbstory-refine-instruction');
                await refineInput.fill('Tighten the bell passage.');
                await refineInput.press('Enter');
                await expect.poll(() => providers.active.calls.length).toBe(2);

                const again = page.locator('.sbstory-diff-again');
                const availability = page.locator('#sbstory-diff-availability');
                await expect(again).toBeDisabled();
                await expect(availability).toBeVisible();
                await expect(availability).toHaveText(WAIT_BUSY_TEXT);
                expect(await body.evaluate(el => el.scrollTop)).toBe(scrolledTop);

                heldRefine.resolve('The brass bell struck twice.');
                await expect(page.locator('.sbstory-refine-preview')).toBeVisible({ timeout: 45000 });
                await expect(availability).toHaveText('');
                await expect(again).toBeEnabled();
                expect(await body.evaluate(el => el.scrollTop)).toBe(scrolledTop);

                await page.evaluate(() => {
                    const orig = window.SillyTavern.getContext;
                    window.__m187OrigGetContext = orig;
                    window.SillyTavern.getContext = () => ({ ...orig(), swipe: { ...orig().swipe, state: () => 'swiping' } });
                });
                try {
                    await expect.poll(() => page.evaluate(async modules => (await import(modules + 'api.js')).isBusy(), MODULES)).toBe(true);
                    await expect(again).toBeEnabled();
                    await again.click();
                    expect(providers.active.calls.length).toBe(2);
                    await expect(again).toBeDisabled();
                    await expect(availability).toHaveText(WAIT_BUSY_TEXT);
                } finally {
                    await restoreSwipingContext(page);
                }
                await expect(availability).toHaveText('');
                await expect(again).toBeEnabled();
            } finally {
                await story.cleanup();
            }
        });
    });

    test('closed toolbar Try Again shows progress and failure feedback and clears on retry, version switch, and cancel', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryTryAgainTest(page, providers);
            try {
                providers.active.reply = () => 'tide surged';
                await openPreviewFromSelection(page, { mesId: 1, words: 'tide rose' });
                await clearSelectionAndCloseToolbar(page);

                const toolbar = page.locator('.sbstory-toolbar');
                const preview = page.locator('.sbstory-diff');
                const again = preview.locator('.sbstory-diff-again');
                const availability = page.locator('#sbstory-diff-availability');

                const heldTryAgain = story.holdReply();
                await again.click();
                await expect.poll(() => providers.active.calls.length).toBe(2);
                await expect(again).toBeDisabled();
                await expect(availability).toBeVisible();
                await expect(availability).toHaveText('Working on the rewrite...');

                heldTryAgain.resolve('');
                await expect(availability).toBeVisible();
                await expect(availability).toHaveText('No message generated');
                await expect(toolbar).toBeHidden();
                await expect(again).toBeEnabled();

                providers.active.reply = () => 'water climbed';
                await again.click();
                await expect(preview.locator('.sbstory-diff-count')).toHaveText('2 / 2', { timeout: 45000 });
                await expect(availability).toHaveText('');
                await expect(toolbar).toBeHidden();

                providers.active.reply = () => '';
                await again.click();
                await expect.poll(() => providers.active.calls.length).toBe(4);
                await expect(availability).toHaveText('No message generated');

                await preview.locator('[data-sbstory-version="prev"]').click();
                await expect(preview.locator('.sbstory-diff-count')).toHaveText('1 / 2');
                await expect(availability).toHaveText('');

                await again.click();
                await expect.poll(() => providers.active.calls.length).toBe(5);
                await expect(availability).toHaveText('No message generated');

                await preview.locator('.sbstory-diff-cancel').click();
                await expect(preview).toBeHidden();
            } finally {
                await story.cleanup();
            }
        });
    });

    test('open toolbar and open preview stay in sync on host busy/idle, and unavailable reason beats busy notice', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStoryTryAgainTest(page, providers);
            try {
                providers.active.reply = () => 'tide surged';
                await openPreviewFromSelection(page, { mesId: 1, words: 'tide rose' });

                const toolbar = page.locator('.sbstory-toolbar');
                const toolbarStatus = page.locator('#sbstory-selection-status');
                const preview = page.locator('.sbstory-diff');
                const again = preview.locator('.sbstory-diff-again');
                const availability = page.locator('#sbstory-diff-availability');

                await expect(toolbar).toBeVisible();
                await expect(preview).toBeVisible();

                await page.evaluate(() => {
                    document.body.dataset.generating = 'true';
                });
                await expect(toolbarStatus).toHaveText(WAIT_BUSY_TEXT);
                await expect(availability).toHaveText(WAIT_BUSY_TEXT);
                await expect(toolbar.locator('.sbstory-toolbar-row .sbstory-tool:not(:disabled)')).toHaveCount(0);
                await expect(again).toBeDisabled();

                await page.evaluate(() => {
                    delete document.body.dataset.generating;
                });
                await expect(toolbarStatus).toHaveText('');
                await expect(availability).toHaveText('');
                await expect(toolbar.locator('.sbstory-toolbar-row .sbstory-tool:disabled')).toHaveCount(0);
                await expect(again).toBeEnabled();

                await page.evaluate(() => {
                    document.body.dataset.generating = 'true';
                    const context = window.SillyTavern.getContext();
                    context.chat[1].mes = 'The harbour tide turned unexpectedly.';
                    window.dispatchEvent(new CustomEvent('sbstory:role-routing-changed', { detail: { role: 'selection' } }));
                });
                await expect(availability).toHaveText('The passage changed. Select it again.');
                await expect(again).toBeDisabled();

                await page.evaluate(() => {
                    delete document.body.dataset.generating;
                });
                await expect(availability).toHaveText('The passage changed. Select it again.');
                await expect(again).toBeDisabled();
            } finally {
                await story.cleanup();
            }
        });
    });
});
