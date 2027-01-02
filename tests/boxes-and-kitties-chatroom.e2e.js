/* global document, getComputedStyle, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, contrastProblems, currentTurnNumber, goToChoice, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, openStudioTab, press, screenshot, settle, useAccent, useTheme, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// The Chatroom (plan 10) at 393x852 with touch and at 1280x900, against the mock provider. The switch in the table
// menu: turned on after a plain question, one feed written for the next turn while the table stays as it was, turned
// off again with the feed kept, and offered in Simple Mode too. The page: its tab and dot, a feed, a poll, a post and
// its answer, the quiet and failed states with 'Try again', a reload, reduced motion and the read-only room of an
// ended campaign.

const FEED = 'chatroom-style|in-world\nchatroom|Ada Marsh|Lighthouse|42|That bell has not rung in years.\nchatroom-end';
// Prose the turn takes as it is; the steps that want another format fall back to the rules' own.
const STORY = 'Wren stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';

async function openMenu(page, phone) {
    const menu = page.locator(`${ROOT} .bk-menu`);
    if (!await menu.isVisible()) await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(menu.locator('.bk-forfeit')).toBeVisible();
    return menu;
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the Chatroom is turned on and off from the table menu on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const asked = [];
        const { account, page } = await openAccount(app, { phone, activeConnection: true });
        app.provider.mode.reply = body => {
            const room = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            if (room) asked.push(body);
            return { choices: [{ message: { role: 'assistant', content: room ? FEED : STORY } }] };
        };
        await openMode(page);
        await beginCampaign(page, { phone });
        const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
        const room = async () => (await account.context.request.get(`/api/boxes-and-kitties/campaigns/${id}/chatroom`, { headers: account.headers })).json();
        const chooseOne = async () => {
            const before = await currentTurnNumber(page);
            await goToChoicesPage(page, phone);
            const choice = page.locator(`${ROOT} .bk-plaques .bk-plaque:not([data-bk-risk='deadly'])`).first();
            await goToChoice(page, choice, phone);
            await press(page, choice, phone);
            await expect.poll(() => currentTurnNumber(page), { timeout: 60000 }).toBeGreaterThan(before);
            await waitForChoices(page);
        };
        await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
        let menu = await openMenu(page, phone);
        const on = menu.locator('.bk-menu-chatroom-on');
        const off = menu.locator('.bk-menu-chatroom-off');
        await expect(on).toHaveText('Turn on the Chatroom');
        await expect(off).toBeHidden();
        await on.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-chatroom-menu`);
        await press(page, on, phone);
        const dialog = page.locator('dialog.popup:has(.bk-confirm)');
        await expect(dialog.locator('h3')).toHaveText('Turn on the Chatroom?');
        await expect(dialog).toContainText('one more model call a turn');
        await settle(page);
        await screenshot(page, info, `after-${device}-chatroom-confirm`);
        await press(page, dialog.locator('.popup-button-ok'), phone);
        await expect(dialog).toHaveCount(0);
        await expect.poll(async () => (await room()).enabled).toBe(true);
        expect(asked).toHaveLength(0);
        // The switch turns at once, although the campaign itself has not moved.
        await expect(off).not.toHaveAttribute('hidden');

        await chooseOne();
        await expect.poll(async () => (await room()).feeds.length, { timeout: 30000 }).toBe(1);
        expect(asked).toHaveLength(1);
        // The story stays where it was: the feed waits behind its tab.
        await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'story');
        await expect(page.locator(`${ROOT} .bk-table-view`)).not.toContainText('That bell has not rung');

        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-chatroom-on')).toBeHidden();
        await press(page, menu.locator('.bk-menu-chatroom-off'), phone);
        await expect.poll(async () => (await room()).enabled).toBe(false);
        expect((await room()).feeds).toHaveLength(1);
        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-chatroom-on')).toBeVisible();
    });
}

const PARTY = [
    'chatroom-style|in-world',
    'chatroom|Ada Marsh|Lighthouse|42|That bell has not rung in years. <b>Years.</b>',
    'chatroom-reply|Netmender|Dockside|150|Ada Marsh|You say that every spring, and every spring it is the wind.',
    'chatroom|Old Corrigan|Harbour wall|205|Someone ought to ask who oiled the hinges.',
    'chatroom-event|Notice pinned by the Harbourmaster',
    'chatroom-poll|Ada Marsh|Who rang it?',
    'chatroom-option|The sea|70',
    'chatroom-option|Somebody with a key|30',
    'chatroom-end',
].join('\n');
const ANSWER = 'chatroom-style|in-world\nchatroom-reply|Ada Marsh|Lighthouse|42|Wren Ashdown|Then the sea has had an oil can all along.\nchatroom|Netmender|Dockside|315|I am not rowing out to ask it.\nchatroom-end';

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the Chatroom page shows feeds, takes a post and a vote, and survives a reload on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const shot = name => screenshot(page, info, `after-${device}-chatroom-${name}`);
        let feed = PARTY;
        let gate = null;
        const { account, page } = await openAccount(app, { phone, activeConnection: true });
        app.provider.mode.reply = async body => {
            const room = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            if (room) await gate;
            return { choices: [{ message: { role: 'assistant', content: room ? feed : STORY } }] };
        };
        const files = [];
        page.on('request', request => { if (request.url().includes('table-chatroom.js')) files.push(request.url()); });
        await openMode(page);
        await beginCampaign(page, { phone });
        const table = page.locator(`${ROOT} .bk-table-view`);
        const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
        const url = `/api/boxes-and-kitties/campaigns/${id}`;
        const get = async tail => (await account.context.request.get(url + tail, { headers: account.headers })).json();
        const play = async () => {
            const view = await get('');
            const card = view.state.choices.offered.find(choice => choice.risk !== 'deadly');
            await account.context.request.post(`${url}/choose`, { headers: account.headers, data: { seq: view.state.seq, choiceId: card.id } });
            await expect.poll(async () => (await get('')).state.turns.at(-1)?.n ?? 0, { timeout: 60000 }).toBe(view.state.turn);
        };
        // A phone opens the page from its fifth tab, a desktop from the switch over the sheet.
        const tab = page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='chatroom']`);
        const away = page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='story']`);

        // Off: no tab, no switch, no download.
        await expect(page.locator(`${ROOT} [data-bk-tab='chatroom']`)).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-room-tabs`)).toHaveCount(0);
        await account.context.request.put(`${url}/chatroom`, { headers: account.headers, data: { revision: 0, enabled: true } });
        await expect(tab).toBeVisible();
        await expect(tab).toHaveAccessibleName('Chatroom');
        await play();
        await expect(tab).toHaveAccessibleName('Chatroom, new posts', { timeout: 30000 });
        await expect(table).toHaveAttribute('data-bk-tab', 'story');
        expect(files).toEqual([]);
        await waitForChoices(page);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        if (phone) {
            // The dot sits beside the icon: neither the icon nor the label moves out of line with the other tabs.
            const tabs = await page.locator(`${ROOT} .bk-tabs .bk-tab`).evaluateAll(nodes => nodes.map(node => {
                const [mark, label, dot] = ['.fa-solid', 'span', '.bk-room-dot'].map(name => node.querySelector(name)?.getBoundingClientRect());
                const box = node.getBoundingClientRect();
                return { icon: Math.round(mark.top), label: Math.round(label.top), dot: dot && { clear: dot.bottom <= label.top && dot.left >= mark.left + mark.width / 2, inside: dot.top >= box.top && dot.right <= box.right, width: dot.width } };
            }));
            expect(tabs).toHaveLength(5);
            expect(tabs[4].dot).toEqual({ clear: true, inside: true, width: 8 });
            for (const item of tabs) expect([item.icon, item.label]).toEqual([tabs[0].icon, tabs[0].label]);
        }
        await shot('unread-dot');

        // The feed, as plain characters, with full-size targets.
        await press(page, tab, phone);
        const room = page.locator(`${ROOT} .bk-room`);
        await expect(room.locator('.bk-room-text').first()).toHaveText('That bell has not rung in years. Years.');
        await expect(tab).toHaveAccessibleName('Chatroom');
        expect(files).toHaveLength(1);
        await expect(room.locator('.bk-room-post')).toHaveCount(4);
        await expect(room.locator('.bk-room-event')).toHaveText('Notice pinned by the Harbourmaster');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        const small = await room.locator('button:visible, select:visible, textarea:visible').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height < 44).map(node => node.className));
        expect(small).toEqual([]);
        await room.locator('.bk-room-log').evaluate(node => { node.scrollTop = 0; });
        await shot('feed');
        await room.locator('.bk-room-log').evaluate(node => { node.scrollTop = node.scrollHeight; });
        await shot('poll');
        if (!phone) {
            // Scrolling the story keeps the switch in view, with the open side right below it and no gap above.
            const scroller = page.locator(`${ROOT} .bk-scroll`);
            await scroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
            await settle(page);
            const place = side => scroller.evaluate((node, name) => {
                const [top, bar, panel] = [node, node.querySelector('.bk-room-tabs'), node.querySelector(name)].map(item => item.getBoundingClientRect());
                return { scrolled: node.scrollTop > 24, above: Math.round(bar.top - top.top), below: Math.abs(panel.top - bar.bottom) <= 1 };
            }, side);
            expect(await place('.bk-room')).toEqual({ scrolled: true, above: 0, below: true });
            await shot('scrolled');
            await press(page, away, phone);
            await settle(page);
            expect(await place('.bk-right-inner')).toEqual({ scrolled: true, above: 0, below: true });
            await shot('scrolled-sheet');
            await press(page, tab, phone);
            await scroller.evaluate(node => { node.scrollTop = 0; });
            await settle(page);
        }

        // A vote only fills the box; the post shows at once and the room answers below it.
        await press(page, room.getByRole('button', { name: 'The sea' }), phone);
        const box = room.getByLabel('Respond to the chatroom');
        await expect(box).toHaveValue('I vote The sea');
        const seq = (await get('')).state.seq;
        let release;
        gate = new Promise(resolve => { release = resolve; });
        feed = ANSWER;
        await press(page, room.getByRole('button', { name: 'Send' }), phone);
        await expect(room.locator('.bk-room-post[data-bk-row=\'you\']')).toContainText('I vote The sea');
        await expect(room.locator('.bk-room-state')).toHaveText('The room is answering...');
        await expect(room.getByRole('button', { name: 'Send' })).toBeDisabled();
        await settle(page);
        await shot('reply-sent');
        release();
        gate = null;
        await expect(room.locator('.bk-room-post')).toHaveCount(7, { timeout: 30000 });
        await expect(room.locator('.bk-room-post').last()).toContainText('I am not rowing out');
        // The new posts slide in. The test pages ask for reduced motion and a small machine starts in the lite mode,
        // so both are lifted first; the mode is worked out again whenever the preference changes.
        const motion = async (media, setting) => {
            await page.emulateMedia({ reducedMotion: media });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await page.evaluate(on => document.body.classList.toggle('reduced-motion', on), setting);
            await page.locator(ROOT).evaluate(node => { node.dataset.bkPerf = 'balanced'; });
        };
        const slide = () => room.locator('.bk-room-post').last().evaluate(node => getComputedStyle(node).animationName);
        await motion('no-preference', false);
        expect(await slide()).toBe('bk-room-in');
        await motion('reduce', false);
        expect(await slide()).toBe('none');
        expect((await get('')).state.seq).toBe(seq);
        await settle(page);
        await shot('answered');
        // Readable with the default, a pale and a dark accent, on light and dark pages.
        for (const theme of ['Neconyan Calico', 'Neconyan Calico Dark']) {
            for (const [accent, rgba] of [['default', null], ['pale', 'rgba(110,231,183,1)'], ['dark', 'rgba(126,34,206,1)']]) {
                await useTheme(page, theme);
                if (rgba) await useAccent(page, rgba);
                await settle(page);
                expect(await contrastProblems(page, { text: ['.bk-room-name', '.bk-room-label', '.bk-room-to', '.bk-room-share', '.bk-room-text', '.bk-room-event', '.bk-room-turn span', '.bk-room-live', '.bk-room-tab'] }), `${theme}, ${accent} accent`).toEqual([]);
                await shot(`accent-${accent}-${theme.endsWith('Dark') ? 'dark' : 'light'}`);
            }
        }
        // The pictures below are the default look again: picking the theme brings its own accent back.
        await useTheme(page, 'Neconyan Calico');
        await expect(page.locator('html')).toHaveAttribute('data-neconyan-accent', 'theme');

        // A failed answer keeps the post and offers another try.
        feed = 'Nobody posts a thing.';
        await box.fill('And who holds the other key?');
        await press(page, room.getByRole('button', { name: 'Send' }), phone);
        await expect(room.locator('.bk-room-state')).toContainText('Nobody has answered your post yet, because', { timeout: 30000 });
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await shot('failed-try-again');
        feed = 'chatroom-reply|Old Corrigan|Harbour wall|205|Wren Ashdown|Ask the woman counting gulls.';
        await press(page, room.getByRole('button', { name: 'Try again' }), phone);
        await expect(room.locator('.bk-room-post').last()).toContainText('counting gulls', { timeout: 30000 });

        // A quiet turn while the page is open: the story still moved on, and nothing switched tab.
        feed = 'Nobody posts a thing.';
        await play();
        await expect(room.locator('.bk-room-state')).toContainText('The room is quiet this turn, because', { timeout: 30000 });
        await expect(table).toHaveAttribute('data-bk-tab', 'chatroom');
        await settle(page);
        await shot('quiet');

        // Reduced motion, both ways of asking for it, removes the only movement there is.
        feed = PARTY;
        await motion('no-preference', true);
        await press(page, room.getByRole('button', { name: 'Try again' }), phone);
        await expect(room.locator('.bk-room-feed')).toHaveCount(2, { timeout: 30000 });
        const still = () => room.evaluate(node => [node, ...node.querySelectorAll('*')].filter(item => getComputedStyle(item).animationName !== 'none' || item.getAnimations().length).length);
        expect(await still()).toBe(0);
        await motion('reduce', false);
        expect(await still()).toBe(0);

        // Back to the story by hand, then a reload: every feed is there, in turn order, already read.
        await press(page, away, phone);
        await expect(room).toBeHidden();
        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(tab).toBeVisible({ timeout: 60000 });
        await expect(table).toHaveAttribute('data-bk-tab', 'story');
        await expect(tab).toHaveAccessibleName('Chatroom');
        await press(page, tab, phone);
        await expect(room.locator('.bk-room-turn')).toHaveText(['Turn 1', 'Turn 2']);
        await expect(room.locator('.bk-room-post[data-bk-row=\'you\']')).toHaveCount(2);

        // An ended campaign keeps its room beside the Chronicle, read only.
        const { state } = await get('');
        await account.context.request.post(`${url}/forfeit`, { headers: account.headers, data: { seq: state.seq, confirm: 'forfeit' } });
        await expect.poll(async () => (await get('/chatroom')).readOnly, { timeout: 60000 }).toBe(true);
        await page.goto(`/boxes-and-kitties?chronicle=${id}`);
        await press(page, page.locator(`${ROOT} .bk-chronicle-room`), phone);
        const sheet = page.locator('dialog.bk-room-sheet');
        await expect(sheet.locator('.bk-room-turn')).toHaveText(['Turn 1', 'Turn 2']);
        await expect(sheet).toContainText('This story is finished, so the room can only be read.');
        await expect(sheet.locator('textarea, select, button.bk-room-option').filter({ visible: true })).toHaveCount(0);
        await settle(page);
        await shot('ended');
        await press(page, sheet.getByRole('button', { name: 'Close the Chatroom' }), phone);
        await expect(sheet).toHaveCount(0);
    });

    test(`Web Search, Chatroom on/off and Chatroom style apply globally across campaigns, Table Studio and Setup on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { account, page } = await openAccount(app, { phone, activeConnection: true });
        app.provider.mode.reply = body => {
            const isRoom = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            return { choices: [{ message: { role: 'assistant', content: isRoom ? FEED : STORY } }] };
        };
        const getSettings = async () => (await account.context.request.get('/api/boxes-and-kitties/settings', { headers: account.headers })).json();
        const openSheet = async () => {
            if (!phone) return;
            await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), true);
        };
        const roomTab = page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='chatroom']`);

        await openMode(page);
        await beginCampaign(page, { phone });
        const firstId = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
        await page.goto('/boxes-and-kitties');
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await beginCampaign(page, { phone });
        const secondId = await page.evaluate(async first => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active.find(entry => entry.id !== first).id, firstId);

        // Configure all three globals in Table Studio -> Table tab, and check layout + accent contrast.
        await page.goto('/boxes-and-kitties');
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
        await openStudioTab(page, 'table', phone);

        const webAlways = page.locator(`${ROOT} [data-bk-field='webSearch'] .bk-studio-segment`, { hasText: 'Always' });
        const chatSwitch = page.locator(`${ROOT} [data-bk-field='chatroom.enabled'] .bk-studio-flag`);
        const chatStyle = page.locator(`${ROOT} #bk-studio-chatroom-style`);
        await press(page, webAlways, phone);
        await expect(webAlways).toHaveAttribute('aria-pressed', 'true');
        await press(page, chatSwitch, phone);
        await expect(chatSwitch).toHaveAttribute('aria-checked', 'true');
        await chatStyle.selectOption('reddit');
        await expect.poll(async () => {
            const { values } = await getSettings();
            return [values.webSearch, values.chatroomEnabled, values.chatroomStyle];
        }, { timeout: 15000 }).toEqual(['always', true, 'reddit']);

        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-studio-global-web-chatroom`);
        for (const accent of [null, 'rgba(110, 231, 183, 1)', 'rgba(126, 34, 206, 1)']) {
            if (accent) await useAccent(page, accent);
            await settle(page);
            expect(await contrastProblems(page, `${ROOT} [data-bk-group='web-search'], ${ROOT} [data-bk-group='chatroom']`)).toEqual([]);
        }
        await useTheme(page, 'Neconyan Calico');

        // Both active campaigns immediately reflect the global Web Search, Chatroom on, and style.
        await page.goto(`/boxes-and-kitties?campaign=${firstId}`);
        await expect(roomTab).toBeVisible({ timeout: 60000 });
        await openSheet();
        const sheetWeb = page.locator(`${ROOT} [data-bk-widget='web-search']`);
        await expect(sheetWeb.locator('.bk-studio-segment', { hasText: 'Always' })).toHaveAttribute('aria-pressed', 'true');
        await press(page, sheetWeb.locator('.bk-studio-segment', { hasText: 'Auto' }), phone);
        await expect(sheetWeb.locator('.bk-studio-segment', { hasText: 'Auto' })).toHaveAttribute('aria-pressed', 'true');
        await press(page, roomTab, phone);
        await expect(page.locator(`${ROOT} .bk-room .bk-room-style`)).toHaveValue('reddit');
        await page.locator(`${ROOT} .bk-room .bk-room-style`).selectOption('newsroom');
        await expect.poll(async () => {
            const { values } = await getSettings();
            return [values.webSearch, values.chatroomStyle];
        }, { timeout: 15000 }).toEqual(['auto', 'newsroom']);

        // Campaign B sees the updated Web Search (Auto) and Chatroom style (Newsroom), then turns Chatroom off globally.
        await page.goto(`/boxes-and-kitties?campaign=${secondId}`);
        await expect(roomTab).toBeVisible({ timeout: 60000 });
        await openSheet();
        await expect(sheetWeb.locator('.bk-studio-segment', { hasText: 'Auto' })).toHaveAttribute('aria-pressed', 'true');
        await press(page, roomTab, phone);
        await expect(page.locator(`${ROOT} .bk-room .bk-room-style`)).toHaveValue('newsroom');

        const menu = await openMenu(page, phone);
        await press(page, menu.locator('.bk-menu-chatroom-off'), phone);
        await expect(roomTab).toHaveCount(0, { timeout: 15000 });

        // Campaign A also has Chatroom turned off after reload, and Setup reflects all three globals.
        await page.goto(`/boxes-and-kitties?campaign=${firstId}`);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await expect(roomTab).toHaveCount(0);

        await page.goto('/boxes-and-kitties');
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 30000 });
        await goToSetupStep(page, 'rules', phone);
        await openSetupExtra(page, 'chatroom', phone);
        await expect(page.locator(`${ROOT} #bk-setup-chatroom`)).not.toBeChecked();
        await expect(page.locator(`${ROOT} #bk-setup-chatroom-style`)).toHaveValue('newsroom');
        await openSetupExtra(page, 'web', phone);
        await expect(page.locator(`${ROOT} .bk-web-search-picker .bk-option[data-bk-group='webSearch'][data-bk-option='auto']`)).toHaveAttribute('aria-checked', 'true');
    });
}
