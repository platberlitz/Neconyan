/* global document, window */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

// Keep both cards disposable even if the second creation or an assertion fails.
async function withCodexCards(page, scenario, { sharedBook = false } = {}) {
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    const id = randomUUID().slice(0, 8);
    const book = 'Harbour ' + id;
    const shared = sharedBook ? 'Coast ' + id : '';
    const headers = { 'X-CSRF-Token': (await (await page.request.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await page.request.post('/api/characters/' + path, { data, headers });
        expect(response.ok(), await response.text()).toBe(true);
        return response.text();
    };
    const avatars = [];
    try {
        for (const name of ['Amber', 'Birch']) {
            avatars.push(await post('create', { ch_name: name + ' ' + id, first_mes: name + ' begins a new chapter.', world: name === 'Amber' ? book : '' }));
        }
        const [amber, birch] = avatars;
        expect(amber).not.toBe(birch);
        await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
        await page.route('**/api/worldinfo/get', route => {
            const { name } = route.request().postDataJSON();
            if (name !== book && name !== shared) return route.continue();
            const title = name === book ? 'Amber Beacon' : 'Shared Cove';
            return route.fulfill({ json: { entries: { 0: { uid: 0, key: [title], comment: title, content: title, constant: true, order: 10 } } } });
        });
        await page.route('**/api/worldinfo/edit', route => {
            problems.push('Unexpected lorebook edit');
            return route.abort();
        });
        await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
        await page.evaluate(async shared => {
            await window.NeconyanShell.activateMode('roleplay');
            if (shared) (await import('/scripts/world-info.js')).selected_world_info.push(shared);
            const getContext = window.SillyTavern.getContext;
            window.cardWrites = [];
            window.SillyTavern.getContext = () => ({
                ...getContext(),
                writeExtensionField: async (id, key, value) => {
                    window.cardWrites.push({ avatar: getContext().characters[id].avatar, key, value });
                    return true;
                },
            });
        }, shared);
        const select = avatar => page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.selectCharacterById(context.characters.findIndex(card => card.avatar === avatar), { switchMenu: false });
        }, avatar);
        const active = () => page.evaluate(async () => {
            const context = window.SillyTavern.getContext();
            const card = context.characters[context.characterId];
            const world = await import('/scripts/world-info.js');
            return {
                avatar: card.avatar, chat: context.getCurrentChatId(), story: document.body.classList.contains('sbstory'),
                book: card.data.extensions.world, global: world.selected_world_info, chatBook: context.chatMetadata.world_info || '',
                entries: (await world.getSortedEntries()).map(entry => entry.comment).sort(),
            };
        });
        await select(amber);
        await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story')), { timeout: 30000 }).toBe(true);
        await page.evaluate(async () => {
            const api = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js');
            await api.updateSettings({ defaultOn: true });
            window.storyStates = [];
            window.addEventListener('neconyan:story-state-changed', event => {
                const panel = document.querySelector('#sbstory-inspector-codex');
                window.storyStates.push({ chat: window.SillyTavern.getContext().getCurrentChatId(), enabled: event.detail.enabled, oldEntry: panel.textContent.includes('Amber Beacon'),
                    oldEditor: !!panel.querySelector('.sbstory-codex-form'), note: panel.querySelector('.sbstory-codex-card-instruction').value });
            });
        });
        const tab = page.locator('#sbstory-tab-codex');
        if (!await tab.isVisible()) await page.locator('#sbstory-inspector-toggle').click();
        await tab.click();
        const panel = page.locator('#sbstory-inspector-codex');
        const note = panel.locator('.sbstory-codex-card-instruction');
        const row = panel.locator('.sbstory-codex-row', { hasText: 'Amber Beacon' });
        const globals = shared ? [shared] : [];
        const titles = shared ? ['Shared Cove'] : [];
        expect(await active()).toMatchObject({ avatar: amber, story: true, book, global: globals, entries: ['Amber Beacon', ...titles] });
        await expect(row).toBeVisible();
        await expect(panel.locator('.sbstory-codex-trace')).toContainText('Amber Beacon');

        // Read the active lore independently. Never refresh or search the Codex on Birch.
        async function checkBirch() {
            const first = await active();
            expect(first).toMatchObject({ avatar: birch, story: true, book: '', chatBook: '', global: globals, entries: titles });
            const appliedChats = () => page.evaluate(() => window.storyStates.map(state => state.chat));
            await expect.poll(appliedChats).toContain(first.chat);
            await page.evaluate(async () => (await import('/script.js')).doNewChat());
            const next = await active();
            expect(next.chat).toBeTruthy();
            expect(next.chat).not.toBe(first.chat);
            expect(next).toEqual({ ...first, chat: next.chat });
            await expect.poll(appliedChats).toContain(next.chat);
            const states = await page.evaluate(() => window.storyStates);
            expect(states).toEqual(states.map(({ chat }) => ({ chat, enabled: true, oldEntry: false, oldEditor: false, note: '' })));
            await expect(panel.locator('.sbstory-codex-row-title')).toHaveText(titles);
            await expect(panel.locator('.sbstory-codex-trace-title')).toHaveText(titles);
            await expect(panel.locator('.sbstory-codex-count')).toHaveText(`${titles.length} of ${titles.length} entries`);
            await expect(panel.locator('.sbstory-codex-book, .sbstory-codex-form')).toHaveCount(0);
            await expect(panel.locator('.sbstory-codex-search')).toHaveValue('');
            await expect(note).toHaveValue('');
        }

        async function returnToAmber() {
            await expect(panel).toBeVisible();
            expect(await page.evaluate(birch => window.cardWrites.filter(write => write.avatar === birch), birch)).toEqual([]);
            await select(amber);
            await expect(row).toBeVisible();
        }

        await scenario({ amber, birch, tab, panel, note, row, select, checkBirch, returnToAmber });
        expect(problems).toEqual([]);
    } finally {
        await page.close();
        for (const avatar of avatars) await post('delete', { avatar_url: avatar, delete_chats: true });
    }
}

// Observe just the timer created by this input. Start navigation in the same turn so the
// debounce cannot have fired. The later checkpoint survives cancellation of the save.
async function switchWithPendingNote(note, birch) {
    await note.focus();
    await expect(note).toBeFocused();
    await note.evaluate(async (field, avatar) => {
        const context = window.SillyTavern.getContext();
        const schedule = window.setTimeout;
        let checkpoint;
        try {
            window.setTimeout = (callback, delay, ...args) => {
                const timer = schedule(callback, delay, ...args);
                if (delay === 600) checkpoint = new Promise(resolve => schedule(resolve, delay + 1));
                return timer;
            };
            field.value = 'Only for Amber';
            field.dispatchEvent(new window.Event('input', { bubbles: true }));
        } finally {
            window.setTimeout = schedule;
        }
        if (!checkpoint || document.activeElement !== field) throw new Error('Expected a focused note with its save pending.');
        await context.selectCharacterById(context.characters.findIndex(card => card.avatar === avatar), { switchMenu: false });
        await checkpoint;
    }, birch);
}

// Auto-naming moves the chat pointer in place. The same card field must still save on debounce and blur.
async function checkRenamedCardNotes(page, note, avatar) {
    await page.route('**/api/characters/last-chat', route => route.fulfill({ json: {} }));
    const original = await note.elementHandle();
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        window.chatChanges = 0;
        context.eventSource.on(context.eventTypes.CHAT_CHANGED, () => window.chatChanges++);
        window.cardWrites = [];
        await (await import('/script.js')).updateRemoteChatName(context.characterId, 'Renamed chapter');
    });
    expect(await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBe('Renamed chapter');
    const stored = instruction => ({ avatar, key: 'story_mode', value: { default: null, instruction } });
    const writes = () => page.evaluate(() => window.cardWrites);
    await note.fill('First edit');
    await expect.poll(writes).toEqual([stored('First edit')]);
    await expect(note).toBeFocused();
    await note.fill('Second edit');
    await note.blur();
    await expect.poll(writes).toEqual([stored('First edit'), stored('Second edit')]);
    expect(await note.evaluate((field, original) => field === original, original)).toBe(true);
    expect(await page.evaluate(() => window.chatChanges)).toBe(0);
}

for (const width of [393, 1280]) {
    test.describe(`Story manuscript at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, hasTouch: width === 393, isMobile: width === 393 });

        test('joins prose, rests the sleepers and still opens the editor', async ({ page }) => {
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await openQuietChatForSmoke(page);
            const skip = page.locator('[data-tour-coach-skip]');
            if (await skip.isVisible()) await skip.click();
            await page.evaluate(async () => {
                // Exercise the real mode and editor without saving the synthetic transcript.
                // Story Mode requires an acknowledged metadata save, unlike the smoke helper's
                // empty chat-save response, so acknowledge only that presentation preference.
                const getContext = window.SillyTavern.getContext;
                window.SillyTavern.getContext = () => ({ ...getContext(), saveMetadata: async () => true });
                await window.NeconyanShell.activateMode('roleplay');
                const context = window.SillyTavern.getContext();
                context.chat.splice(0);
                document.querySelector('#chat').replaceChildren();
                const paragraphs = [
                    'The lamp was still turning when the boat came in.',
                    'Mara climbed the steps. The door was',
                    'bolted from the inside. She knocked, then listened.',
                    'There was no answer.',
                    'Above her, someone began to wind the lamp.',
                ];
                for (const [index, mes] of paragraphs.entries()) {
                    context.chat.push({ name: index % 2 ? 'You' : 'Miso', is_user: index % 2 === 1,
                        is_system: false, send_date: Date.now(), mes, extra: {} });
                }
                await context.printMessages();
            });
            await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story')), { timeout: 30000 }).toBe(true);
            await expect(page.locator('body')).toHaveClass(/sbstory/);
            const rows = page.locator('#chat > .mes');
            await expect(rows).toHaveCount(5);
            await expect(rows.nth(2)).toHaveAttribute('data-sbstory-join', '');
            // The Studio manuscript is one sheet, so no sleeping cat sits on a passage.
            for (let i = 0; i < 5; i++) {
                await expect(rows.nth(i)).toHaveCSS('margin-top', '0px');
                await expect(rows.nth(i).locator(':scope > .neconyan-message-sleeper')).toHaveCSS('display', 'none');
                // Manuscript paragraphs drop the chat bubble frame from flat chat styles.
                const block = rows.nth(i).locator('.mes_block');
                await expect(block).toHaveCSS('border-top-width', '0px');
                await expect(block).toHaveCSS('border-top-left-radius', '0px');
                await expect(block).toHaveCSS('box-shadow', 'none');
            }
            const gap = await rows.evaluateAll(elements => elements[2].getBoundingClientRect().top - elements[1].getBoundingClientRect().bottom);
            expect(Math.abs(gap)).toBeLessThan(1);
            await expect(rows.nth(1)).toHaveCSS('padding-bottom', '0px');
            if (width === 393) {
                const actions = rows.first().locator('.mes_buttons');
                await expect(actions).toHaveCSS('clip-path', 'inset(50%)');
                // A keyboard user tabbing onto the pencil reveals the row.
                await rows.first().locator('.mes_edit').focus();
                await page.keyboard.press('Shift+Tab');
                await page.keyboard.press('Tab');
                await expect(rows.first().locator('.mes_edit')).toBeFocused();
                await expect(actions).toHaveCSS('clip-path', 'none');
                await page.locator('#send_textarea').focus();
                await rows.first().locator('.mes_text').tap();
            } else {
                // Message actions float over the passage corner only while it is hovered.
                const actions = rows.first().locator('.mes_buttons');
                await page.mouse.move(1, 1);
                await expect(actions).toHaveCSS('opacity', '0');
                await rows.first().hover();
                await expect(actions).toHaveCSS('opacity', '1');
                await rows.first().locator('.mes_text').click();
            }
            await expect(rows.first().locator('.edit_textarea')).toBeVisible();
            await expect(rows.first().locator('.mes_edit_cancel')).toBeVisible();
            await rows.first().locator('.mes_edit_cancel').click();
            await expect(rows.first().locator('.edit_textarea')).toHaveCount(0);
            if (width === 393) {
                // Focus goes back to the pencil, but a tapped Cancel keeps the action row hidden so the prose stays put.
                await expect(rows.first().locator('.mes_edit')).toBeFocused();
                await expect(rows.first().locator('.mes_buttons')).toHaveCSS('clip-path', 'inset(50%)');
            }
            await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
            await expect(rows.nth(2).locator(':scope > .neconyan-message-sleeper')).toHaveCSS('display', 'block');
            await expect(rows.nth(2)).toHaveCSS('margin-top', '44px');
        });

        test('Codex follows the current card with highlights off', async ({ page }) => {
            await withCodexCards(page, async ({ amber, birch, panel, note, row, checkBirch, returnToAmber }) => {
                await panel.locator('.sbstory-codex-highlight input').uncheck();
                await panel.locator('.sbstory-codex-search').fill('Beacon');
                await row.locator('.sbstory-codex-edit').click();
                await expect(panel.locator('.sbstory-codex-form')).toBeVisible();
                await switchWithPendingNote(note, birch);
                await checkBirch();
                await expect(panel.getByText(/No lorebook entries are active/)).toBeVisible();
                await returnToAmber();
                await checkRenamedCardNotes(page, note, amber);
            });
        });

        test('Codex follows the current card with Workshop selected', async ({ page }) => {
            await withCodexCards(page, async ({ birch, tab, panel, select, checkBirch, returnToAmber }) => {
                await panel.locator('.sbstory-codex-highlight input').check();
                await page.locator('#sbstory-tab-workshop').click();
                await expect(panel).toBeHidden();
                await select(birch);
                await checkBirch();
                await expect(panel).toBeHidden();
                await tab.click();
                await expect(panel.getByText(/No lorebook entries are active/)).toBeVisible();
                await returnToAmber();
            });
        });

        test('Codex follows the current card with shared book', async ({ page }) => {
            await withCodexCards(page, async ({ birch, panel, select, checkBirch, returnToAmber }) => {
                await panel.locator('.sbstory-codex-highlight input').check();
                await select(birch);
                await checkBirch();
                await expect(panel.locator('.sbstory-codex-row-title', { hasText: 'Shared Cove' })).toBeVisible();
                await returnToAmber();
            }, { sharedBook: true });
        });

        test('rewrites a selection through a preview, routes roles and marks Codex names', async ({ page }) => {
            const problems = [];
            page.on('console', (message) => {
                if (message.type() === 'error' && /sbstory|Story Mode/i.test(message.text())) problems.push(message.text());
            });
            page.on('pageerror', error => problems.push(error.message));
            // Serve one book from memory so the shared preview account keeps no lorebook.
            const book = 'Story Studio Test Book';
            let bookData = { entries: { 0: { uid: 0, key: ['Mara'], keysecondary: [], content: 'Mara keeps the lamp on the harbour wall.',
                comment: 'Mara', disable: false, constant: false, order: 100, position: 0, depth: 4, probability: 100, group: '' } } };
            const bookSaves = [];
            // The in-memory chat has no server-side Mewmory archive. A refresh sees an empty one.
            await page.route('**/api/mewmory/inspect', route => route.fulfill({ json: {
                locator: route.request().postDataJSON().locator, enabled: false, entities: [], records: [], operations: [],
            } }));
            await page.route('**/api/worldinfo/get', async (route) => {
                if (route.request().postDataJSON()?.name !== book) return route.continue();
                await route.fulfill({ json: bookData, headers: { 'X-World-Info-Revision': `r${bookSaves.length}` } });
            });
            await page.route('**/api/worldinfo/edit', async (route) => {
                const body = route.request().postDataJSON();
                if (body?.name !== book) return route.continue();
                bookData = body.data;
                bookSaves.push(body.data);
                await route.fulfill({ json: { ok: true, revision: `r${bookSaves.length}` } });
            });
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await openQuietChatForSmoke(page);
            const skip = page.locator('[data-tour-coach-skip]');
            if (await skip.isVisible()) await skip.click();
            await page.evaluate(async (bookName) => {
                const getContext = window.SillyTavern.getContext;
                // The synthetic transcript never reached the server, so its saves are acknowledged here.
                window.SillyTavern.getContext = () => ({
                    ...getContext(),
                    saveChat: async () => true,
                    saveMetadata: async () => true,
                    generateRaw: async () => 'turned its slow circle as the boat slid',
                    generateQuietPrompt: async () => 'turned its slow circle as the boat slid',
                });
                await window.NeconyanShell.activateMode('roleplay');
                const context = window.SillyTavern.getContext();
                context.chat.splice(0);
                document.querySelector('#chat').replaceChildren();
                const paragraphs = [
                    'The lamp was still turning when the boat came in.',
                    'Mara climbed the steps. The door was bolted from the inside.',
                    'She knocked, then listened. There was no answer.',
                ];
                for (const [index, mes] of paragraphs.entries()) {
                    context.chat.push({ name: index % 2 ? 'You' : 'Miso', is_user: index % 2 === 1,
                        is_system: false, send_date: Date.now(), mes, extra: {} });
                }
                const worldInfo = await import('/scripts/world-info.js');
                worldInfo.selected_world_info.push(bookName);
                context.extensionSettings.connectionManager.profiles.push({ id: 'studio-test-profile', name: 'Studio Test', api: 'openai', preset: '' });
                await context.printMessages();
            }, book);
            await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story')), { timeout: 30000 }).toBe(true);
            await expect(page.locator('body')).toHaveClass(/sbstory/);

            // Names from the book are marked on the page only; the stored passage stays plain.
            const mark = page.locator('#chat .mes[mesid="1"] .sbstory-entity-mark');
            await expect(mark).toHaveText('Mara', { timeout: 20000 });
            expect(await page.evaluate(() => window.SillyTavern.getContext().chat[1].mes)).toBe('Mara climbed the steps. The door was bolted from the inside.');
            // Cancelling an edit redraws the passage; its names are marked again straight away.
            await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit').click());
            await expect(page.locator('#chat .mes[mesid="1"] .edit_textarea')).toBeVisible();
            await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit_cancel').click());
            await expect(page.locator('#chat .mes[mesid="1"] .edit_textarea')).toHaveCount(0);
            await expect(mark).toHaveText('Mara', { timeout: 2000 });

            // A selection in a passage opens the toolbar outside the chat tree.
            await page.evaluate(() => {
                const node = document.querySelector('#chat .mes[mesid="0"] .mes_text');
                const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
                let text = walker.nextNode();
                while (text && !text.data.includes('lamp was')) text = walker.nextNode();
                const range = document.createRange();
                range.setStart(text, text.data.indexOf('was still'));
                range.setEnd(text, text.data.indexOf(' in.'));
                window.getSelection().removeAllRanges();
                window.getSelection().addRange(range);
                document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
            });
            const toolbar = page.locator('.sbstory-toolbar');
            await expect(toolbar).toBeVisible({ timeout: 10000 });
            expect(await toolbar.evaluate(node => node.parentElement === document.body && window.getComputedStyle(node).position === 'fixed')).toBe(true);
            const box = await toolbar.boundingBox();
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
            // The toolbar never covers the Studio header; near the top it drops below the selection.
            const headerBottom = await page.locator('#sbstory-studio-header').evaluate(node => node.getBoundingClientRect().bottom);
            expect(box.y).toBeGreaterThanOrEqual(headerBottom + 8);

            // The preview shows a word diff, keeps every version and replaces only the selected words.
            await toolbar.locator('.sbstory-tool', { hasText: 'Rewrite' }).click();
            const preview = page.locator('.sbstory-diff');
            await expect(preview).toBeVisible();
            await expect(preview.locator('.sbstory-diff-body ins').first()).toBeVisible();
            await expect(preview.locator('.sbstory-diff-body del').first()).toBeVisible();
            // A replacement that follows a removed word keeps a gap so the pair never reads as one word.
            const joined = preview.locator('.sbstory-diff-body del + ins.sbstory-diff-joined').last();
            await expect(joined).toHaveText('slid');
            expect(parseFloat(await joined.evaluate(node => window.getComputedStyle(node).marginInlineStart))).toBeGreaterThan(2);
            const toolbarBox = await toolbar.boundingBox();
            const previewBox = await preview.boundingBox();
            expect(previewBox.y >= toolbarBox.y + toolbarBox.height || previewBox.y + previewBox.height <= toolbarBox.y).toBe(true);
            await preview.locator('.sbstory-diff-again').click();
            await expect(preview.locator('.sbstory-diff-count')).toContainText('2');
            await preview.locator('.sbstory-diff-accept').click();
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat[0].mes))
                .toBe('The lamp turned its slow circle as the boat slid in.');
            await expect(page.locator('.sbstory-notice-undo')).toBeVisible();
            await page.locator('.sbstory-notice-undo').click();
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat[0].mes))
                .toBe('The lamp was still turning when the boat came in.');

            // The connection switch binds one role in the extension settings and releases it again.
            await page.locator('.sbstory-route-trigger:visible').click();
            const routes = page.locator('.sbstory-route');
            await expect(routes).toBeVisible();
            const selectionRole = routes.locator('.sbstory-route-role[data-sbstory-role="selection"]');
            await expect(routes.locator('.sbstory-route-role')).toHaveCount(6);
            await selectionRole.selectOption('studio-test-profile');
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().extensionSettings['Neconyan-Story-Mode'].roleBindings.selection?.connectionProfileId))
                .toBe('studio-test-profile');
            await selectionRole.selectOption('');
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().extensionSettings['Neconyan-Story-Mode'].roleBindings.selection ?? null))
                .toBeNull();
            await page.keyboard.press('Escape');
            await expect(routes).toBeHidden();

            // Codex lists the book, traces the next send and saves a switch through the guarded save.
            if (!await page.locator('#sbstory-tab-codex').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
            await page.locator('#sbstory-tab-codex').click();
            const codexRow = page.locator('#sbstory-inspector-codex .sbstory-codex-row', { hasText: 'Mara' });
            await expect(codexRow).toBeVisible({ timeout: 15000 });
            await expect(page.locator('#sbstory-inspector-codex .sbstory-codex-trace-row', { hasText: 'Mara' })).toBeVisible();
            await codexRow.locator('.sbstory-codex-constant').click();
            await expect.poll(() => bookSaves.at(-1)?.entries?.[0]?.constant).toBe(true);
            await expect(page.locator('#sbstory-inspector-codex .sbstory-codex-row .sbstory-codex-constant')).toHaveAttribute('aria-pressed', 'true');

            // The Librarian's Memory view shows the Author's Note and stays calm with Mewmory off.
            await page.locator('#sbstory-tab-librarian').click();
            await page.locator('#sbstory-inspector-librarian .sbstory-librarian-tab[data-tab="memory"]').click();
            await expect(page.locator('#sbstory-inspector-librarian .sbstory-note-text')).toBeVisible();
            await expect(page.locator('#sbstory-inspector-librarian')).toContainText(/Mewmory is off|Memory is off|Open a chat/);

            // A marked name opens its quick card, which Escape closes.
            await page.locator('.sbstory-pane-close[data-sbstory-close="inspector"]').click();
            if (width === 393) await mark.tap(); else await mark.click();
            const card = page.locator('.sbstory-entity-card');
            await expect(card).toBeVisible();
            await expect(card).toContainText('Mara keeps the lamp');
            const cardBox = await card.boundingBox();
            expect(cardBox.x).toBeGreaterThanOrEqual(0);
            expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(width + 1);
            await page.keyboard.press('Escape');
            await expect(card).toBeHidden();

            const passage = page.locator('#chat .mes[mesid="1"] .mes_text');
            const original = await passage.textContent();
            const stored = () => page.evaluate(() => window.SillyTavern.getContext().chat[1].mes);
            const originalStored = await stored();
            if (width === 393) await mark.tap(); else await mark.click();
            await expect(card).toBeVisible();
            // Switching without an outside press exercises the mode's own dismissal.
            expect(await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'))).toBe(true);
            await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'roleplay');
            await expect(card).toBeHidden();
            await expect(page.locator('#chat .sbstory-entity-mark')).toHaveCount(0);
            await expect.poll(() => passage.textContent()).toBe(original);
            expect(await stored()).toBe(originalStored);

            expect(await page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
            await expect(mark).toHaveText('Mara', { timeout: 20000 });
            if (width === 393) await mark.tap(); else await mark.click();
            await expect(card).toBeVisible();
            await expect(card).toContainText('Mara keeps the lamp');
            expect(problems).toEqual([]);
        });
    });
}
