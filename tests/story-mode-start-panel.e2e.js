/* global document, getComputedStyle, window */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, openQuietChatForSmoke, settleCssTransitions } from './chat-scroll-regression-helpers.js';

test.setTimeout(120000);

const SIZES = {
    phone: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true },
    desktop: { viewport: { width: 1280, height: 900 } },
};

async function openChat(page, options = {}) {
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
    await openQuietChatForSmoke(page, options);
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
    await page.evaluate(async (withCharacter) => {
        const getContext = window.SillyTavern.getContext;
        window.storyOpened = [];
        window.storyMetadata = {};
        let open = {};
        window.SillyTavern.getContext = () => ({
            ...getContext(),
            saveMetadata: async () => true,
            openCharacterChat: async (id) => {
                window.storyOpened.push(id);
                if (!window.storyMetadata[id]) return;
                open = { chatId: id, getCurrentChatId: () => id, chatMetadata: structuredClone(window.storyMetadata[id]) };
                const { eventSource, eventTypes } = getContext();
                await eventSource.emit(eventTypes.CHAT_CHANGED, id);
            },
            ...open,
        });
        if (withCharacter) await window.NeconyanShell.activateMode('roleplay');
    }, options.selectCharacter !== false);
}

async function openRailMode(page, phone, mode) {
    const rail = page.locator('#neconyan-workspace-rail');
    if (phone && await rail.getAttribute('aria-hidden') !== 'false') {
        await page.locator('#sb-hamburger').tap();
        await expect(rail).toHaveAttribute('aria-hidden', 'false');
    }
    await rail.locator(`[data-neconyan-chat-mode="${mode}"]`).click();
    await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', mode);
}

function surface(page) {
    return page.evaluate(() => ({
        panel: Boolean(document.getElementById('sbstory-start-panel')),
        manuscript: document.body.classList.contains('sbstory'),
        ownSurface: document.body.classList.contains('neco-own-surface'),
        chatVisible: Boolean(document.getElementById('chat')?.getClientRects().length),
        flag: window.SillyTavern.getContext().chatMetadata?.story_mode?.enabled,
        optedOut: window.SillyTavern.getContext().chatMetadata?.story_mode?.optedOut,
    }));
}

function measureButtons(page) {
    return page.evaluate(() => {
        const channels = value => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const luminance = rgb => {
            const [r, g, b] = rgb.map(part => {
                const c = part / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const contrast = (a, b) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        return [...document.querySelectorAll('#sbstory-start-panel .sbstory-start-btn')].map(button => {
            const style = getComputedStyle(button);
            const box = button.getBoundingClientRect();
            return {
                id: button.id,
                height: box.height,
                contrast: contrast(channels(style.color), channels(style.backgroundColor)),
                filled: style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.borderStyle !== 'none',
            };
        });
    });
}

for (const [size, options] of Object.entries(SIZES)) {
    test.describe(`Story Mode start panel on ${size}`, () => {
        test.use(options);

        test('a chat that is not a story opens the start panel, and leaving the mode keeps the chat a story', async ({ page }) => {
            const phone = size === 'phone';
            await openChat(page);
            expect(await surface(page)).toMatchObject({ panel: false, manuscript: false, ownSurface: false, chatVisible: true });

            await openRailMode(page, phone, 'story');
            const panel = page.locator('#sbstory-start-panel');
            await expect(panel).toBeVisible();
            await expect(panel.locator('#sbstory-start-new')).toHaveText('Start a new story');
            await expect(panel.locator('#sbstory-start-convert')).toHaveText('Turn this chat into a story');
            await expect(panel.locator('.sbstory-start-continue:not(#sbstory-start-blank-stories) .sbstory-start-note')).toHaveText(/^No saved stories with .+ yet\.$/);
            expect(await surface(page)).toMatchObject({ panel: true, manuscript: false, ownSurface: true, chatVisible: false });
            expect((await surface(page)).flag).toBeUndefined();
            await settleCssTransitions(page);
            for (const button of await measureButtons(page)) {
                expect(button.contrast, button.id).toBeGreaterThanOrEqual(4.5);
                expect(button.filled, button.id).toBe(true);
                if (phone) expect(button.height, button.id).toBeGreaterThanOrEqual(44);
            }

            await openRailMode(page, phone, 'roleplay');
            expect(await surface(page)).toMatchObject({ panel: false, manuscript: false, ownSurface: false, chatVisible: true });
            expect((await surface(page)).flag).toBeUndefined();

            await openRailMode(page, phone, 'story');
            await page.locator('#sbstory-start-convert').click();
            await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/);
            expect(await surface(page)).toMatchObject({ panel: false, manuscript: true, ownSurface: true, flag: true });

            await openRailMode(page, phone, 'roleplay');
            expect(await surface(page)).toMatchObject({ panel: false, manuscript: false, ownSurface: false, flag: true });

            await openRailMode(page, phone, 'story');
            await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/);
            expect(await surface(page)).toMatchObject({ panel: false, manuscript: true, flag: true });

            const settingsButton = page.locator('#sbstory-opt-chat');
            await expect(settingsButton).toHaveText('Stop treating this chat as a story');
            await settingsButton.evaluate(button => button.click());
            await expect.poll(() => surface(page)).toMatchObject({ manuscript: false, flag: false, optedOut: true });
            await expect(settingsButton).toHaveText('Turn this chat into a story');
            await settingsButton.evaluate(button => button.click());
            await expect.poll(() => surface(page)).toMatchObject({ manuscript: true, flag: true, optedOut: undefined });
        });

        test('Continue a story lists only saved stories and opens the chosen one', async ({ page }) => {
            const phone = size === 'phone';
            const metadata = {
                'Plain chat': {},
                'Harbour story': { story_mode: { enabled: true, counts: { words: 1200, passages: 9 } } },
                'Lantern story': { story_mode: { enabled: true, timeline: { title: 'The lantern boat' }, counts: { words: 340, passages: 3 } } },
                // Older versions saved `false` whenever the mode was left.
                'Old  draft': { story_mode: { enabled: false, beats: [{ id: 'b1', text: 'Light the lamp' }], counts: { words: 90, passages: 2 } } },
                'Left chat': { story_mode: { enabled: false, paper: 'sage', counts: { words: 50, passages: 1 } } },
                'Closed story': { story_mode: { enabled: false, optedOut: true, beats: [{ id: 'b2', text: 'Row home' }] } },
            };
            await page.route('**/api/characters/chats', async (route) => {
                const body = route.request().postDataJSON();
                if (!body?.metadata) return route.continue();
                const times = { 'Harbour story': 1000, 'Lantern story': 2000, 'Old  draft': 500 };
                await route.fulfill({ json: Object.entries(metadata).map(([name, chat_metadata]) => (
                    { file_name: `${name}.jsonl`, last_mes: times[name] ?? 3000, chat_items: 4, chat_metadata })) });
            });
            await openChat(page);
            await page.evaluate(saved => { window.storyMetadata = saved; }, metadata);
            await openRailMode(page, phone, 'story');
            const stories = page.locator('#sbstory-start-panel .sbstory-start-story');
            await expect(stories).toHaveCount(3);
            await expect(stories.locator('.sbstory-start-story-title')).toHaveText(['The lantern boat', 'Harbour story', 'Old  draft']);
            await expect(stories.first().locator('.sbstory-start-story-meta')).toHaveText('340 words');
            await stories.first().click();
            await expect.poll(() => page.evaluate(() => window.storyOpened)).toEqual(['Lantern story']);
            await expect.poll(() => surface(page)).toMatchObject({ panel: false, manuscript: true, flag: true });
        });

        test('a story an older version marked as left resumes only when it is chosen', async ({ page }) => {
            const phone = size === 'phone';
            const saved = { story_mode: { enabled: false, beats: [{ id: 'b1', text: 'Light the lamp' }] } };
            await page.route('**/api/characters/chats', async (route) => {
                if (!route.request().postDataJSON()?.metadata) return route.continue();
                await route.fulfill({ json: ['Old  draft', 'Missing draft'].map(name => ({ file_name: `${name}.jsonl`, last_mes: 1000, chat_metadata: saved })) });
            });
            await openChat(page);
            await page.evaluate(metadata => { window.storyMetadata = { 'Old  draft': metadata }; }, saved);
            await openRailMode(page, phone, 'story');
            const story = id => page.locator(`#sbstory-start-panel [data-sbstory-story="${id}"]`);

            // The chat that opens has to be the one chosen; anything else keeps the start page and saves nothing.
            await story('Missing draft').click();
            await expect.poll(() => page.evaluate(() => window.storyOpened)).toEqual(['Missing draft']);
            await expect(story('Old  draft')).toBeEnabled();
            expect(await surface(page)).toMatchObject({ panel: true, manuscript: false, flag: undefined });

            await story('Old  draft').click();
            await expect.poll(() => surface(page)).toMatchObject({ panel: false, manuscript: true, flag: true });
            expect(await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBe('Old  draft');
        });

        test('Start a new story opens a fresh chat as a story', async ({ page }) => {
            const phone = size === 'phone';
            await openChat(page);
            const before = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
            await openRailMode(page, phone, 'story');
            await page.locator('#sbstory-start-new').click();
            await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/);
            await expect(page.locator('#sbstory-start-panel')).toHaveCount(0);
            const after = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
            expect(after).toBeTruthy();
            expect(after).not.toBe(before);
            expect((await surface(page)).flag).toBe(true);
        });

        test('without a character the panel offers a blank story first, and the Characters panel', async ({ page }) => {
            const phone = size === 'phone';
            await openChat(page, { selectCharacter: false });
            await openRailMode(page, phone, 'story');
            const panel = page.locator('#sbstory-start-panel');
            await expect(panel.locator('.sbstory-start-lead')).toHaveText('Start with a blank page and write it your way, or write with a character.');
            await expect(panel.locator('#sbstory-start-blank')).toHaveClass(/menu_button_primary/);
            await expect(panel.locator('#sbstory-start-choose')).not.toHaveClass(/menu_button_primary/);
            await expect(panel.locator('#sbstory-start-new, #sbstory-start-convert')).toHaveCount(0);
            await panel.locator('#sbstory-start-choose').click();
            await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
        });

        for (const mode of ['story', 'meower', 'boxes-and-kitties']) {
            test(`one choice leaves Conversation for ${mode} without a Roleplay character`, async ({ page }) => {
                await openChat(page, { selectCharacter: false });
                expect(await page.evaluate(() => window.NeconyanShell.activateMode('conversation'))).toBe(true);
                await expect.poll(() => page.evaluate(async () => {
                    const { conversationState } = await import('/scripts/neconyan-conversation/state.js');
                    return Boolean(conversationState.conversationSelectedAvatar);
                })).toBe(true);
                expect(await page.evaluate(target => window.NeconyanShell.activateMode(target), mode)).toBe(true);
                await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', mode);
            });
        }
    });
}

for (const [size, options] of Object.entries(SIZES)) {
    test.describe(`Miso's invitation, ${size}`, () => {
        // The app's service worker answers pictures itself, out of reach of page.route.
        test.use({ ...options, serviceWorkers: 'block' });
        const phone = size === 'phone';
        const guide = '#sbstory-start-panel .sbstory-guide';

        test('the tour opens beside Miso, works by keyboard and changes nothing', async ({ page }) => {
            await openChat(page);
            await openRailMode(page, phone, 'story');
            const miso = page.locator(`${guide} .sbstory-guide-miso`);
            await expect(page.locator(guide)).toContainText('Come and write with me in Meownuscript');
            await expect.poll(() => miso.evaluate(node => node.naturalWidth)).toBeGreaterThan(0);
            const [art, card, bubble] = await Promise.all([miso, page.locator('.sbstory-start-card'), page.locator('#sbstory-guide-bubble')].map(node => node.boundingBox()));
            expect(art.width / art.height).toBeCloseTo(2 / 3, 1);
            expect(bubble.y).toBeGreaterThanOrEqual(card.y + card.height);
            expect(art.x + art.width).toBeLessThanOrEqual(bubble.x);

            const snapshot = () => page.evaluate(() => JSON.stringify([Object.entries(window.localStorage).filter(([key]) => !key.startsWith('neconyan.crash-session.v1:' /* its own 5 s heartbeat */)), window.SillyTavern.getContext().chatMetadata, window.SillyTavern.getContext().chat]));
            const before = await snapshot();
            const writes = [];
            // The app itself keeps asking for these, with or without the tour; they only read. Card Time Machine
            // reads the settings back to check its own save.
            const reads = ['/api/characters/chats', '/api/mewmory/config/get', '/api/mewmory/inspect', '/api/settings/get', '/api/story-studio/manuscripts/list'];
            page.on('request', request => { if (request.method() !== 'GET' && !/ping|heartbeat/.test(request.url()) && !reads.includes(new URL(request.url()).pathname)) writes.push(request.url()); });

            await page.locator('#sbstory-guide-open').focus();
            await page.keyboard.press('Enter');
            const heading = page.locator(`${guide} .sbstory-guide-title`);
            const next = page.locator(`${guide} .sbstory-guide-nav button`).last();
            const tops = [];
            for (let step = 1; step <= 5; step += 1) {
                await expect(page.locator(`${guide} .sbstory-guide-count`)).toHaveText(`Step ${step} of 5`);
                await expect(heading).toBeFocused();
                tops.push(Math.round((await next.boundingBox()).y));
                if (step < 5) await next.click();
            }
            expect(new Set(tops).size).toBe(1);
            await expect(next).toHaveText('Done');
            await page.keyboard.press('Escape');
            await expect(page.locator('#sbstory-guide-open')).toBeFocused();
            await expect(page.locator('#sbstory-start-panel')).toBeVisible();
            expect(await snapshot()).toBe(before);
            expect(writes).toEqual([]);

            await page.locator('#sbstory-guide-open').click();
            const heights = await page.locator(`${guide} button`).evaluateAll(nodes => nodes.map(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]));
            if (phone) expect(Math.min(...heights.flat())).toBeGreaterThanOrEqual(44);
            await page.locator(`${guide} .sbstory-guide-close`).click();
            await expect(page.locator('#sbstory-guide-open')).toBeVisible();
        });

        test('the tour names the controls the manuscript really has', async ({ page }) => {
            await openChat(page);
            await openRailMode(page, phone, 'story');
            await page.locator('#sbstory-guide-open').click();
            let text = '';
            for (let step = 1; step <= 5; step += 1) {
                text += await page.locator('#sbstory-guide-bubble').innerText();
                await page.locator(`${guide} .sbstory-guide-nav button`).last().click();
            }
            await page.locator('#sbstory-start-convert').click();
            await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/);
            await page.locator('#sbstory-more-button').click();
            const live = await page.evaluate(() => [...document.querySelectorAll('#sbstory-studio-header button, #sbstory-bar button, #sbstory-inspector button, #sbstory-studio-menu button')].map(node => `${node.textContent} ${node.getAttribute('aria-label') || ''}`).join('\n'));
            for (const name of ['Continue', 'Retry', 'Undo', 'Redo', 'Direction', 'Outline', 'Inspector', 'Codex', 'Workshop', 'Librarian', 'Paper & Type', 'More', 'Story Wizard', 'Export', 'Settings']) {
                expect(text, name).toContain(name);
                expect(live, name).toContain(name);
            }
            const menu = page.locator('#sbstory-studio-menu');
            for (const name of ['Story Wizard', 'Export', 'Settings', ...(phone ? ['Paper & Type'] : [])]) await expect(menu).toContainText(name);
        });

        test('Miso also invites without a character, on a short screen and without his picture', async ({ page }) => {
            await page.route('**/tour-07-miso-home-*', route => route.abort());
            await openChat(page, { selectCharacter: false });
            await openRailMode(page, phone, 'story');
            await expect(page.locator(`${guide} .sbstory-guide-miso`)).toHaveCount(0);
            await expect(page.locator('#sbstory-guide-open')).toBeVisible();
            await page.setViewportSize(phone ? { width: 852, height: 393 } : { width: 1280, height: 520 });
            const panel = page.locator('#sbstory-start-panel');
            await expect(page.locator('#sbstory-start-choose')).toBeInViewport({ ratio: 1 });
            await panel.evaluate((node) => { node.scrollTop = node.scrollHeight; });
            await expect(page.locator('#sbstory-guide-open')).toBeInViewport({ ratio: 1 });
            expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        });

        test('six long titles stay on one line above Miso, and a redraw leaves the tour open', async ({ page }) => {
            await page.route('**/api/characters/chats', async (route) => {
                if (!route.request().postDataJSON()?.metadata) return route.fallback();
                await route.fulfill({ json: Array.from({ length: 7 }, (_, index) => ({ file_name: `Story ${index} with a title that runs on well past the edge of the card and then some more.jsonl`, last_mes: 1760000000000 + index, chat_metadata: { story_mode: { enabled: true, counts: { words: 1234 } } } })) });
            });
            await openChat(page);
            await openRailMode(page, phone, 'story');
            const rows = page.locator('#sbstory-start-panel .sbstory-start-story');
            await expect(rows).toHaveCount(6);
            if (phone) await page.setViewportSize({ width: 393, height: 560 });
            await expect(page.locator('#sbstory-start-new')).toBeInViewport({ ratio: 1 });
            for (const box of await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) expect(box).toBeLessThan(50);
            const [card, art] = await Promise.all(['.sbstory-start-card', '.sbstory-guide-miso'].map(name => page.locator(`#sbstory-start-panel ${name}`).boundingBox()));
            expect(art.y).toBeGreaterThanOrEqual(card.y + card.height);
            await page.locator('#sbstory-guide-open').click();
            await page.locator(`${guide} .sbstory-guide-nav button`).last().click();
            await page.evaluate(() => window.NeconyanModeLifecycle.story.open());
            await expect(page.locator(`${guide} .sbstory-guide-count`)).toHaveText('Step 2 of 5');
        });
    });
}
