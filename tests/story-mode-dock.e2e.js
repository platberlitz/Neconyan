/* global document, getComputedStyle, window */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openQuietChatForSmoke, waitForAnimationFrames } from './chat-scroll-regression-helpers.js';
import { openStoryManuscript } from './story-mode-e2e-helpers.js';
import { withStoryProviders } from './story-studio-providers.js';

test.describe.configure({ mode: 'default' });
test.setTimeout(180000);

const SIZES = {
    phone: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' },
    desktop: { viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' },
};
const ORDINARY_CONTROLS = '#sb-bottom-chat-bar, #sb-bottom-chat-secondary-row, #qr--bar, #gg-action-button-container, #options_button, #extensionsMenuButton, #send_but';
const STORY_SETTINGS_KEY = 'Neconyan-Story-Mode';
const SEND_ON_ENTER = { disabled: -1, automatic: 0, enabled: 1 };

/** Loads the page afresh and opens the saved story. */
async function openSavedStory(page, avatar, chatName) {
    await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
    await page.addStyleTag({ content: '#toast-container { display: none !important; }' });
    await page.evaluate(async ({ cardAvatar, targetChat }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(card => card.avatar === cardAvatar), { switchMenu: false });
        if (core.getCurrentChatId() !== targetChat) await core.openCharacterChat(targetChat);
        core.setOnlineStatus('Story fixture connection');
    }, { cardAvatar: avatar, targetChat: chatName });
    // A saved story opens as a manuscript by itself once its tools have loaded.
    await expect(page.locator('body')).toHaveClass(/\bsbstory\b/, { timeout: 30000 });
}

/** Opens a saved story whose replies come from a local model, so Continue and Enter really run. */
async function openStory(page, active, { sendOnEnter = SEND_ON_ENTER.automatic, title = '', storySettings = null } = {}) {
    const client = page.request;
    const headers = { 'X-CSRF-Token': (await (await client.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await client.post('/api/' + path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };
    const id = randomUUID();
    const name = 'Story dock ' + id;
    const chatName = 'Story dock chat ' + id;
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
            send_on_enter: sendOnEnter,
        };
        if (storySettings) settings.extension_settings[STORY_SETTINGS_KEY] ??= storySettings;
    });
    await page.route('**/api/notebooks/reply-requirements', route => route.fulfill({ json: { required: false } }));
    const avatar = await (await post('characters/create', { ch_name: name, first_mes: 'A harbour lantern.' })).text();
    const fields = { avatar_url: avatar, file_name: chatName };
    const { account, vacancy } = JSON.parse((await post('chats/get', { ...fields, allow_create: true })).headers()['x-neconyan-roleplay']);
    await post('chats/save', {
        ...fields,
        roleplay: { account, vacancy, operationKey: randomUUID() },
        chat: [
            { user_name: 'Writer', character_name: name, chat_metadata: { story_mode: { enabled: true, ...(title && { title }) } } },
            { name, is_user: false, mes: 'The harbour lantern dimmed at dusk.', extra: {} },
        ],
    });
    const reopen = () => openSavedStory(page, avatar, chatName);
    await reopen();
    const leave = async () => {
        await page.close().catch(() => {});
        await client.post('/api/characters/delete', { headers, data: { avatar_url: avatar, delete_chats: true } }).catch(() => {});
    };
    return Object.assign(leave, { reopen });
}

/** The variable font file is named after its lightest weight; CSS picks the weight that is drawn. */
const BUNDLED_NUNITO = 'Nunito ExtraLight (bundled)';

/** The font files that really drew an element's letters, as Chromium reports them. */
async function drawnFonts(page, selector) {
    await page.evaluate(() => document.fonts.ready);
    const client = await page.context().newCDPSession(page);
    try {
        await client.send('DOM.enable');
        await client.send('CSS.enable');
        const { root } = await client.send('DOM.getDocument', { depth: 0 });
        const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
        return fonts.map(font => `${font.familyName}${font.isCustomFont ? ' (bundled)' : ''}`);
    } finally {
        await client.detach();
    }
}

/** Everything the manuscript may change about the host's composer. */
async function composer(page) {
    await waitForAnimationFrames(page, 4);
    return page.evaluate((selector) => {
        const box = document.getElementById('send_textarea');
        return {
            drawn: [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length).map(node => node.id).sort(),
            placeholder: box.placeholder,
            attributes: ['connected_text', 'no_connection_text'].map(name => box.getAttribute(name)),
            saved: ['sb-bottom-chat-bar-visible', 'sb-bottom-chat-secondary-open', 'sb-bottom-chat-bar-buttons'].map(key => window.localStorage.getItem(key)),
        };
    }, ORDINARY_CONTROLS);
}

async function chooseMenuItem(page, selector) {
    await page.locator('#sbstory-more-button').click();
    await page.locator(selector).click();
    if (await page.locator('#sbstory-studio-menu').isVisible()) await page.keyboard.press('Escape');
}

const passages = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => [message.is_user, message.mes]));

for (const [size, options] of Object.entries(SIZES)) {
    test.describe(`${size} writing dock`, () => {
        test.use(options);
        const phone = size === 'phone';

        test('the page is drawn in the bundled Nunito until another font is picked', async ({ page }) => {
            await withStoryProviders(async ({ active }) => {
                // An older version wrote its default out with every save, so this is not a choice.
                const leave = await openStory(page, active, { storySettings: { font: 'clean-sans', serif: false } });
                try {
                    const prose = '#chat .mes:not(.smallSysMes) .mes_text p';
                    await expect.poll(() => drawnFonts(page, prose)).toEqual([BUNDLED_NUNITO]);
                    expect(await page.locator(prose).first().evaluate(node => getComputedStyle(node).fontWeight)).toMatch(/^[45]00$/);
                    await page.locator(prose).first().click();
                    await expect(page.locator('#chat .edit_textarea')).toBeVisible();
                    await expect.poll(() => page.locator('#chat .edit_textarea').evaluate(node => getComputedStyle(node).fontFamily)).toMatch(/^"?Nunito"?,/);
                    await page.keyboard.press('Escape');
                    await expect(page.locator('#chat .edit_textarea')).toHaveCount(0);

                    const pickFont = async (font, current) => {
                        await page.evaluate(() => {
                            const toggle = document.getElementById('sbstory-paper-toggle');
                            if (toggle.getClientRects().length) toggle.click();
                            else document.getElementById('sbstory-more-button').click();
                        });
                        const item = page.locator('#sbstory-studio-menu').getByText('Paper & Type', { exact: true });
                        if (size === 'phone') await item.click();
                        await expect(page.locator('#sbstory-pop-font')).toBeVisible();
                        await expect(page.locator('#sbstory-pop-font')).toHaveValue(current);
                        await page.locator('#sbstory-pop-font').selectOption(font);
                    };
                    const saved = page.waitForRequest(request => request.url().includes('/api/settings/save')
                        && request.postDataJSON()?.extension_settings?.[STORY_SETTINGS_KEY]?.font === 'book-serif');
                    await pickFont('book-serif', 'nunito');
                    await expect.poll(() => drawnFonts(page, prose)).not.toContain(BUNDLED_NUNITO);
                    // Settings are saved after a short pause; the picked font must outlive a reload.
                    await saved;
                    await leave.reopen();
                    await expect(page.locator('body')).toHaveAttribute('data-sbstory-font', 'book-serif');
                    await expect.poll(() => drawnFonts(page, prose)).not.toContain(BUNDLED_NUNITO);
                } finally {
                    await leave();
                }
            });
        });

        test('gives the page the room, and Show chat tools and leaving both hand the ordinary controls back', async ({ page }) => {
            await withStoryProviders(async ({ active }) => {
                const close = await openStory(page, active);
                try {
                    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('roleplay'))).toBe(true);
                    const roleplay = await composer(page);
                    expect(roleplay.drawn).toContain('send_but');
                    expect(roleplay.drawn).toContain('sb-bottom-chat-bar');

                    await openStoryManuscript(page);
                    const story = await composer(page);
                    expect(story.drawn).toEqual([]);
                    expect(story.saved).toEqual(roleplay.saved);
                    expect(story.placeholder).toBe('Write the next lines, or press Continue');
                    if (phone) {
                        await expect(page.locator('body')).not.toHaveAttribute('data-sbstory-binder', 'open');
                        await expect(page.locator('body')).not.toHaveAttribute('data-sbstory-inspector', 'open');
                    } else {
                        await expect(page.locator('body')).toHaveAttribute('data-sbstory-binder', 'open');
                        await expect(page.locator('body')).toHaveAttribute('data-sbstory-inspector', 'open');
                    }

                    const layout = await page.evaluate(() => {
                        const box = selector => document.querySelector(selector).getBoundingClientRect();
                        const area = document.getElementById('send_textarea');
                        const canvas = document.createElement('canvas').getContext('2d');
                        canvas.font = getComputedStyle(area, '::placeholder').font;
                        return {
                            chatShare: box('#chat').height / window.innerHeight,
                            dock: box('#form_sheld').height,
                            textBottom: box('#send_textarea').bottom,
                            barTop: box('#sbstory-bar').top,
                            proseWidth: box('#chat .mes').width,
                            formWidth: box('#send_form').width,
                            hint: canvas.measureText(area.placeholder).width,
                            hintRoom: area.clientWidth - 24,
                            order: [...document.querySelectorAll('#sbstory-bar .sbstory-btn')].filter(node => node.getClientRects().length).map(node => node.id),
                            overflow: document.documentElement.scrollWidth - window.innerWidth,
                        };
                    });
                    expect(layout.chatShare).toBeGreaterThanOrEqual(0.7);
                    expect(layout.dock).toBeLessThanOrEqual(130);
                    expect(layout.barTop).toBeGreaterThanOrEqual(layout.textBottom - 1);
                    expect(layout.hint).toBeLessThanOrEqual(layout.hintRoom);
                    expect(layout.overflow).toBeLessThanOrEqual(0);
                    expect(layout.order).toEqual(['sbstory-retry', 'sbstory-undo', 'sbstory-redo', 'sbstory-direction-toggle', 'sbstory-continue']);
                    if (!phone) expect(Math.abs(layout.formWidth - layout.proseWidth)).toBeLessThanOrEqual(1);

                    await chooseMenuItem(page, '[data-sbstory-menu-chat-tools][aria-checked="false"]');
                    expect((await composer(page)).drawn).toEqual(roleplay.drawn);
                    await chooseMenuItem(page, '[data-sbstory-menu-chat-tools][aria-checked="true"]');
                    expect((await composer(page)).drawn).toEqual([]);

                    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('roleplay'))).toBe(true);
                    expect(await composer(page)).toEqual(roleplay);
                } finally {
                    await close();
                }
            });
        });

        test('Enter follows the send preference and continues the story instead of sending a chat message', async ({ page }) => {
            await withStoryProviders(async ({ active }) => {
                active.reply = () => ' It answered with a green light.';
                const close = await openStory(page, active, { sendOnEnter: SEND_ON_ENTER.enabled });
                try {
                    await openStoryManuscript(page);
                    await page.evaluate(async () => {
                        const { eventSource, event_types: types } = await import('/scripts/events.js');
                        window.generationTypes = [];
                        eventSource.on(types.GENERATION_STARTED, (type, _options, dryRun) => { if (!dryRun) window.generationTypes.push(type); });
                    });
                    const box = page.locator('#send_textarea');
                    await box.focus();
                    await page.keyboard.type('Mara raised her hand.');
                    await page.keyboard.press('Shift+Enter');
                    await page.keyboard.type('The boat turned.');
                    await expect(box).toHaveValue('Mara raised her hand.\nThe boat turned.');
                    expect(await passages(page)).toHaveLength(1);

                    // An input method uses Enter to accept its suggestion.
                    await box.evaluate(node => node.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })));
                    await expect(box).toHaveValue('Mara raised her hand.\nThe boat turned.');

                    await page.keyboard.press('Enter');
                    await expect.poll(async () => (await passages(page)).at(-1)[1], { timeout: 30000 }).toContain('It answered with a green light.');
                    // Continue writes on in the passage just typed, so there is no separate chat reply.
                    const written = await passages(page);
                    expect(written).toHaveLength(2);
                    expect(written[1][0]).toBe(true);
                    expect(written[1][1]).toMatch(/^Mara raised her hand\.\nThe boat turned\.\s+It answered with a green light\.$/);
                    await expect(box).toHaveValue('');
                    expect(await page.evaluate(() => window.generationTypes)).toEqual(['continue']);
                } finally {
                    await close();
                }
            });
        });

        test('Enter only adds a line when the send preference says so', async ({ page }) => {
            await withStoryProviders(async ({ active }) => {
                const close = await openStory(page, active, { sendOnEnter: phone ? SEND_ON_ENTER.automatic : SEND_ON_ENTER.disabled });
                try {
                    await openStoryManuscript(page);
                    const box = page.locator('#send_textarea');
                    await box.focus();
                    await page.keyboard.type('One');
                    await page.keyboard.press('Enter');
                    await page.keyboard.type('Two');
                    await expect(box).toHaveValue('One\nTwo');
                    expect(await passages(page)).toHaveLength(1);
                    expect(active.calls).toHaveLength(0);
                } finally {
                    await close();
                }
            });
        });

        for (const title of ['The Twelfth Lantern', '']) {
            test(`the header names ${title ? 'the saved story title' : 'the character while the story has no title'}`, async ({ page }) => {
                await withStoryProviders(async ({ active }) => {
                    const close = await openStory(page, active, { title });
                    try {
                        await openStoryManuscript(page);
                        const name = await page.evaluate(() => window.SillyTavern.getContext().name2);
                        await expect(page.locator('.sbstory-title')).toHaveText(title || name);
                    } finally {
                        await close();
                    }
                });
            });
        }

        test('Stop stays in reach and typed text is kept while a passage is written', async ({ page }) => {
            await withStoryProviders(async ({ active }) => {
                let release;
                active.reply = () => new Promise(resolve => { release = () => resolve('Too late.'); });
                const close = await openStory(page, active, { sendOnEnter: SEND_ON_ENTER.enabled });
                try {
                    await openStoryManuscript(page);
                    await page.locator('#sbstory-continue').click();
                    await expect.poll(() => active.calls.length, { timeout: 30000 }).toBe(1);
                    const stop = page.locator('#mes_stop');
                    await expect(stop).toBeVisible();
                    const box = page.locator('#send_textarea');
                    await box.focus();
                    await page.keyboard.type('Not yet.');
                    await page.keyboard.press('Enter');
                    await expect(box).toHaveValue('Not yet.');
                    expect(active.calls).toHaveLength(1);
                    await stop.click();
                    await expect(stop).toBeHidden();
                    await expect(page.locator('#sbstory-continue')).toBeEnabled();
                    expect(await passages(page)).toEqual([[false, 'The harbour lantern dimmed at dusk.']]);
                } finally {
                    release?.();
                    await close();
                }
            });
        });
    });
}
