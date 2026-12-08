/* global getComputedStyle */
import { test, expect } from '@playwright/test';
import { notesApi, showNotebooks } from './notebooks-browser-fixture.js';
import { accents, draftsFor, notebookWith, openNotebookOptions, openQuestion, paint, press, question, setAccent, setTone, tones, warningStates, withPage } from './notebooks-delete-fixture.js';

for (const phone of [false, true]) {
    const device = phone ? 'phone' : 'desktop';
    test.describe(`${device}`, () => {
        test(`Delete notebook sits beside Rename notebook and looks secondary at rest on ${device}`, async ({ browser }, testInfo) => {
            test.setTimeout(120000);
            await withPage(browser, phone, testInfo, async (page, viewport) => {
                const { tool } = await notebookWith(page, viewport, phone, ['# Map']);
                const rename = tool('Rename notebook');
                const remove = tool('Delete notebook');
                await expect(rename).toBeVisible();
                await expect(remove).toBeVisible();
                const [renameBox, removeBox] = await Promise.all([rename.boundingBox(), remove.boundingBox()]);
                expect(removeBox.height).toBeGreaterThanOrEqual(phone ? 44 : 40);
                expect(removeBox.height).toBe(await rename.evaluate(node => node.getBoundingClientRect().height));
                if (phone) {
                    // Both notebook tools share one row of the Notebook options panel.
                    expect(Math.abs(removeBox.y - renameBox.y)).toBeLessThan(2);
                    expect(removeBox.x).toBeGreaterThan(renameBox.x);
                } else {
                    // The nav wraps, so Delete starts the row directly under Rename.
                    expect(removeBox.y).toBeGreaterThan(renameBox.y);
                    expect(removeBox.x).toBeLessThanOrEqual(renameBox.x + 1);
                }
                const rest = control => control.evaluate(node => {
                    const style = getComputedStyle(node);
                    return { background: style.backgroundColor, colour: style.color, border: style.borderTopColor };
                });
                expect(await rest(remove)).toEqual(await rest(rename));
            });
        });

        test(`Delete notebook names the notebook and its notes, and Keep notebook changes nothing on ${device}`, async ({ browser }, testInfo) => {
            test.setTimeout(120000);
            await withPage(browser, phone, testInfo, async (page, viewport) => {
                const { name, notebookId, root, tool } = await notebookWith(page, viewport, phone, ['# One', '# Two']);
                const deletes = [];
                page.on('request', request => { if (request.url().endsWith('/api/notebooks/delete')) deletes.push(request.postData()); });

                const first = await openQuestion(page, phone, tool);
                await expect(first.popup.getByRole('heading', { level: 3 })).toHaveText(question(name, 2));
                await expect(first.popup.getByText('This cannot be undone. The notebook, its notes and its Trash are deleted for good.')).toBeVisible();
                await expect(first.popup.getByText('Lore published from this notebook stays in its lorebooks.')).toBeVisible();
                await expect(first.confirm).toHaveText('Delete notebook');
                await expect(first.keep).toHaveText('Keep notebook');

                // Keep notebook and Delete notebook are a pair: same shape and size, only the colour differs.
                const shape = locator => locator.evaluate(element => {
                    const style = getComputedStyle(element);
                    const box = element.getBoundingClientRect();
                    return { height: box.height, width: box.width, top: box.top, padding: style.padding, radius: style.borderRadius,
                        border: style.borderTopWidth + style.borderBottomWidth, font: style.fontSize };
                });
                const keepShape = await shape(first.keep);
                const confirmShape = await shape(first.confirm);
                console.log(`[notebooks-delete] ${device} button pair: ${JSON.stringify({ keep: keepShape, confirm: confirmShape })}`);
                expect(confirmShape.height).toBe(keepShape.height);
                expect(confirmShape.height).toBeGreaterThanOrEqual(phone ? 44 : 40);
                expect(confirmShape.top).toBe(keepShape.top);
                expect(confirmShape.padding).toBe(keepShape.padding);
                expect(confirmShape.radius).toBe(keepShape.radius);
                expect(confirmShape.border).toBe(keepShape.border);
                expect(confirmShape.font).toBe(keepShape.font);
                expect(Math.abs(confirmShape.width - keepShape.width)).toBeLessThan(1);

                await press(first.keep, phone);
                await expect(first.popup).toBeHidden();

                const second = await openQuestion(page, phone, tool);
                await second.popup.press('Escape');
                await expect(second.popup).toBeHidden();

                expect(deletes).toHaveLength(0);
                expect((await notesApi(page, '/list')).notebooks.some(item => item.id === notebookId)).toBe(true);
                await expect(root.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
            });
        });

        test(`the deletion question counts an empty notebook and a one-note notebook on ${device}`, async ({ browser }, testInfo) => {
            test.setTimeout(120000);
            await withPage(browser, phone, testInfo, async (page, viewport) => {
                const empty = await notebookWith(page, viewport, phone, []);
                const first = await openQuestion(page, phone, empty.tool);
                await expect(first.popup.getByRole('heading', { level: 3 })).toHaveText(question(empty.name, 0));
                await press(first.keep, phone);
                await expect(first.popup).toBeHidden();

                const single = await notebookWith(page, viewport, phone, ['# Only note']);
                const second = await openQuestion(page, phone, single.tool);
                await expect(second.popup.getByRole('heading', { level: 3 })).toHaveText(question(single.name, 1));
                await press(second.keep, phone);
                await expect(second.popup).toBeHidden();
            });
        });

        test(`confirming deletes the notebook, drops its draft and history, and selects another notebook on ${device}`, async ({ browser }, testInfo) => {
            test.setTimeout(120000);
            await withPage(browser, phone, testInfo, async (page, viewport) => {
                const { name, notebookId, root, titles, tool } = await notebookWith(page, viewport, phone, ['# Night watch\n\nKeep the lantern lit.']);
                if (phone) await root.locator('[data-section="list"]').getByText(titles[0], { exact: true }).tap();
                else await root.locator('[data-section="list"]').getByText(titles[0], { exact: true }).click();
                const editor = page.getByRole('textbox', { name: 'Note text (Markdown)' });
                await expect(editor).toBeVisible();
                // An unsaved edit leaves a device draft that belongs to this notebook alone.
                await editor.click();
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.insertText('# Night watch\n\nUnsaved words');
                await expect.poll(() => draftsFor(page, notebookId)).toHaveLength(1);
                if (phone) {
                    // An open note offers only Note tools on phones: the delete tool lives in the notebook list.
                    await showNotebooks(page, viewport);
                    await openNotebookOptions(page);
                }

                const { confirm } = await openQuestion(page, phone, tool);
                await press(confirm, phone);
                await expect(page.locator('dialog.popup[open]')).toBeHidden();

                const toast = page.locator('#toast-container .toast', { hasText: `Notebook '${name}' deleted.` });
                await expect(toast).toHaveCount(1);

                const list = await notesApi(page, '/list');
                expect(list.notebooks.some(item => item.id === notebookId)).toBe(false);
                expect(list.notebooks.length).toBeGreaterThan(0);
                await expect(page.getByText(`Notebook '${name}' deleted.`, { exact: true })).toBeVisible();
                await expect(root.getByRole('button', { name, exact: true })).toHaveCount(0);
                await expect.poll(() => page.evaluate(async () => {
                    const app = (await import('/scripts/notebooks/notes-app.js')).notesApp();
                    return { selected: app.state.notebookId, note: app.state.note, back: app.state.back.length, prefNote: app.readPrefs().noteId, prefNotebook: app.readPrefs().notebookId };
                })).toEqual(expect.objectContaining({ note: null, back: 0, prefNote: null }));
                // The remembered notebook is the one now open, never a stale id or an empty choice.
                await expect.poll(() => page.evaluate(async () => {
                    const app = (await import('/scripts/notebooks/notes-app.js')).notesApp();
                    const open = app.state.notebookId;
                    return /^nb_[a-f0-9]{16}$/.test(open ?? '') && app.readPrefs().notebookId === open;
                })).toBe(true);
                const state = await page.evaluate(async () => {
                    const app = (await import('/scripts/notebooks/notes-app.js')).notesApp();
                    return { notebookId: app.state.notebookId, prefNotebook: app.readPrefs().notebookId };
                });
                expect(state.prefNotebook).toBe(state.notebookId);
                expect(state.notebookId).not.toBe(notebookId);
                expect(list.notebooks.some(item => item.id === state.notebookId)).toBe(true);
                expect(await draftsFor(page, notebookId)).toHaveLength(0);
            });
        });

        test(`the deletion confirmation keeps its warning colour and a readable label under every accent and both surface tones on ${device}`, async ({ browser }, testInfo) => {
            test.setTimeout(180000);
            await withPage(browser, phone, testInfo, async (page, viewport) => {
                const { tool } = await notebookWith(page, viewport, phone, ['# One', '# Two']);
                // Accent and theme changes stay on this page: every settings save on it is acknowledged above.
                const measured = {};
                for (const [toneLabel, calico] of Object.entries(tones)) {
                    await setTone(page, calico);
                    const { keep } = await openQuestion(page, phone, tool);
                    const accentsSeen = new Set();
                    const fills = new Set();
                    for (const [label, rgba] of Object.entries(accents)) {
                        await setAccent(page, rgba);
                        // The page accent follows the dispatched colour; its exact formatting is the theme's business.
                        await expect.poll(() => paint(page, 'dialog.popup[open] .popup-button-ok').then(result => result.accent.replace(/[^\d]/g, ''))).toBe(rgba.replace(/[^\d]/g, ''));
                        accentsSeen.add(rgba);
                        const neutral = await paint(page, 'dialog.popup[open] .popup-button-cancel');
                        const states = await warningStates(page);
                        for (const [state, warning] of Object.entries(states)) {
                            measured[`${toneLabel}/${label}/${state}`] = Number(warning.ratio.toFixed(2));
                            expect(warning.fill, `${toneLabel} ${label} ${state}: the confirmation is painted with the warning colour`).not.toBe(neutral.fill);
                            expect(warning.ratio, `${toneLabel} ${label} ${state}: the confirmation label reads against its fill`).toBeGreaterThanOrEqual(4.5);
                            expect(warning.height, `${toneLabel} ${label} ${state}: the confirmation keeps its size`).toBeGreaterThanOrEqual(phone ? 44 : 40);
                        }
                        fills.add(states.rest.fill);
                        expect(neutral.ratio, `${toneLabel} ${label}: Keep notebook reads against its fill`).toBeGreaterThanOrEqual(4.5);
                        if (phone) expect(neutral.height).toBeGreaterThanOrEqual(44);
                    }
                    // The accent moves the rest of the page, never this one button.
                    expect(accentsSeen.size).toBe(3);
                    expect(fills.size).toBe(1);
                    measured[`${toneLabel}/fill`] = [...fills][0];
                    await press(keep, phone);
                    await expect(page.locator('dialog.popup[open]')).toBeHidden();
                }
                // One tone per fill, and the light tone needs its own: the same red cannot carry both labels.
                expect(measured['dark/fill']).not.toBe(measured['light/fill']);
                console.log(`[notebooks-delete] ${device} confirm label contrast: ${JSON.stringify(measured)}`);
            });
        });
    });
}
