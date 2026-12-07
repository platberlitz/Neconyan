/* global document, window */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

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
