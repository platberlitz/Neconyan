/* global document, window, getComputedStyle */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';
import {
    enterNotes,
    fillSource,
    openNotes,
    openWorkspace,
    revealNoteTools,
    revealNotebookOptions,
    showNotebooks,
} from './notebooks-browser-fixture.js';

const DESKTOP = { width: 1280, height: 900 };
const PHONE = IPHONE_SAFARI_CONTEXT.viewport;
const NARROW_PHONE = { width: 320, height: 568 };

async function measureGroup(page, selector, childSelector = 'button, a.menu_button, .menu_button') {
    await page.evaluate(() => Promise.all(
        document.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})),
    ));
    return page.evaluate(({ selector, childSelector }) => {
        const container = document.querySelector(selector);
        if (!container) return { found: false, containerClipped: false, items: [] };
        const rect = container.getBoundingClientRect();
        const containerStyle = getComputedStyle(container);
        const items = [...container.querySelectorAll(childSelector)]
            .filter(el => el.parentElement === container)
            .filter(el => {
                const style = getComputedStyle(el);
                const box = el.getBoundingClientRect();
                return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
            })
            .map(el => {
                const box = el.getBoundingClientRect();
                const style = getComputedStyle(el);
                const label = el.querySelector('span');
                const icon = el.querySelector('i');
                const iconStyle = icon ? getComputedStyle(icon) : null;
                const rawIconBox = icon ? icon.getBoundingClientRect() : null;
                const iconBox = rawIconBox && iconStyle.display !== 'none' && iconStyle.visibility !== 'hidden' && rawIconBox.width > 0 && rawIconBox.height > 0
                    ? rawIconBox
                    : null;
                const labelBox = label ? label.getBoundingClientRect() : null;
                const textTops = [];
                const walker = document.createTreeWalker(el, window.NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    if (!node.textContent || !node.textContent.trim()) continue;
                    const range = document.createRange();
                    range.selectNodeContents(node);
                    for (const r of range.getClientRects()) {
                        if (r.width > 0 && r.height > 0) textTops.push(Math.round(r.top));
                    }
                }
                const distinctLines = [...new Set(textTops)].length;
                const textTargets = [el, ...(label ? [label] : [])];
                const clipped = textTargets.some(node => node.scrollWidth > node.clientWidth + 1);
                const ancestorClipped = box.left < rect.left - 1 || box.right > rect.right + 1;
                return {
                    text: el.textContent.trim(),
                    left: box.left,
                    top: box.top,
                    width: box.width,
                    height: box.height,
                    paddingTop: parseFloat(style.paddingTop),
                    paddingBottom: parseFloat(style.paddingBottom),
                    paddingLeft: parseFloat(style.paddingLeft),
                    paddingRight: parseFloat(style.paddingRight),
                    borderRadius: style.borderRadius,
                    borderWidth: style.borderTopWidth,
                    fontSize: parseFloat(style.fontSize),
                    marginTop: parseFloat(style.marginTop),
                    marginBottom: parseFloat(style.marginBottom),
                    marginLeft: parseFloat(style.marginLeft),
                    marginRight: parseFloat(style.marginRight),
                    iconWidth: iconBox ? iconBox.width : null,
                    iconHeight: iconBox ? iconBox.height : null,
                    iconGap: iconBox && labelBox
                        ? Math.round((iconBox.right <= labelBox.left + 1 ? labelBox.left - iconBox.right : iconBox.left - labelBox.right) * 10) / 10
                        : null,
                    clipped,
                    ancestorClipped,
                    distinctLines,
                };
            });
        return {
            found: true,
            containerWidth: rect.width - parseFloat(containerStyle.paddingLeft) - parseFloat(containerStyle.paddingRight)
                - parseFloat(containerStyle.borderLeftWidth) - parseFloat(containerStyle.borderRightWidth),
            containerClipped: container.scrollWidth > container.clientWidth + 1,
            items,
        };
    }, { selector, childSelector });
}

function linesOf(items) {
    const lines = [];
    for (const item of [...items].sort((a, b) => a.top - b.top || a.left - b.left)) {
        const line = lines.find(row => Math.abs(row[0].top - item.top) < 2);
        if (line) line.push(item);
        else lines.push([item]);
    }
    return lines;
}

function expectSymmetricalSet(measurement, {
    phone = false,
    allowOddLastFullWidth = false,
    allowMultiLine = false,
    equalRowHeight = true,
    equalWidth = true,
} = {}) {
    expect(measurement.found).toBe(true);
    expect(measurement.containerClipped).toBe(false);
    expect(measurement.items.length).toBeGreaterThan(0);

    const { items } = measurement;
    const base = items[0];
    const lines = linesOf(items);

    for (const item of items) {
        expect(item.clipped).toBe(false);
        expect(item.ancestorClipped).toBe(false);
        if (!allowMultiLine) {
            expect(item.distinctLines).toBeLessThanOrEqual(1);
        }
        if (phone) {
            expect(item.height).toBeGreaterThanOrEqual(44);
        }
        if (equalRowHeight) {
            expect(Math.abs(item.height - base.height)).toBeLessThanOrEqual(1.5);
        }
        expect(Math.abs(item.paddingTop - base.paddingTop)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(item.paddingBottom - base.paddingBottom)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(item.paddingLeft - base.paddingLeft)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(item.paddingRight - base.paddingRight)).toBeLessThanOrEqual(0.5);
        expect(item.borderRadius).toBe(base.borderRadius);
        expect(item.borderWidth).toBe(base.borderWidth);
        expect(Math.abs(item.fontSize - base.fontSize)).toBeLessThanOrEqual(0.5);
        expect(item.marginTop).toBe(0);
        expect(item.marginBottom).toBe(0);
        expect(item.marginLeft).toBe(0);
        expect(item.marginRight).toBe(0);
        if (base.iconWidth !== null && item.iconWidth !== null) {
            expect(Math.abs(item.iconWidth - base.iconWidth)).toBeLessThanOrEqual(1);
            expect(Math.abs(item.iconHeight - base.iconHeight)).toBeLessThanOrEqual(1);
        }
        if (base.iconGap !== null && item.iconGap !== null) {
            expect(Math.abs(item.iconGap - base.iconGap)).toBeLessThanOrEqual(1.5);
        }
    }

    lines.forEach((line, lineIndex) => {
        const lineFirst = line[0];
        const isLastOddFullWidth = allowOddLastFullWidth
            && lineIndex === lines.length - 1
            && line.length === 1
            && items.length % 2 === 1;
        if (isLastOddFullWidth && measurement.containerWidth > 0) {
            expect(lineFirst.width).toBeGreaterThanOrEqual(measurement.containerWidth - 4);
        }
        for (const item of line) {
            expect(Math.abs(item.top - lineFirst.top)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(item.height - lineFirst.height)).toBeLessThanOrEqual(1.5);
            if (equalWidth) {
                expect(Math.abs(item.width - lineFirst.width)).toBeLessThanOrEqual(1.5);
            }
        }
    });
}

async function measureFilterFields(page, selector) {
    return page.evaluate(selector => [...document.querySelectorAll(`${selector} > .notes-field`)].map(field => {
        const label = field.querySelector('label');
        const control = field.querySelector('input, select');
        const labelBox = label.getBoundingClientRect();
        const controlBox = control.getBoundingClientRect();
        return {
            text: label.textContent.trim(),
            left: controlBox.left,
            labelTop: labelBox.top,
            controlTop: controlBox.top,
            controlHeight: controlBox.height,
            width: controlBox.width,
        };
    }), selector);
}

function expectFieldsSideBySide(fields, names) {
    const byName = names.map(name => fields.find(field => field.text === name));
    for (const field of byName) expect(field).toBeTruthy();
    const [first, second] = byName;
    expect(second.left).toBeGreaterThan(first.left + first.width - 1);
    expect(Math.abs(first.labelTop - second.labelTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(first.controlTop - second.controlTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(first.controlHeight - second.controlHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1.5);
}

function expectMenuList(measurement) {
    expectSymmetricalSet(measurement);
    const { items } = measurement;
    expect(linesOf(items)).toHaveLength(items.length);
    for (const item of items) {
        expect(Math.abs(item.left - items[0].left)).toBeLessThanOrEqual(1);
        expect(Math.abs(item.width - items[0].width)).toBeLessThanOrEqual(1);
        expect(item.height).toBeLessThanOrEqual(42);
    }
    const span = items.at(-1).top + items.at(-1).height - items[0].top;
    expect(span).toBeLessThanOrEqual(items.length * 44);
}

// Section controls only appear once the note has headings
async function addSections(page) {
    await page.locator('#neconyan-notes .cm-content').click();
    await page.keyboard.insertText('# First section\n\nWords.\n\n## Second section\n\nMore words.');
    await expect(page.locator('#neconyan-notes .notes-fold-controls > .notes-button')).toHaveCount(3);
}

async function expectGraphViewsBesideTitle(page) {
    // Diagram | List shares the title row instead of taking a row of its own
    const boxes = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { head: rect('#neconyan-notes .notes-graph-head'), title: rect('#neconyan-notes .notes-graph-head .notes-heading'), views: rect('#neconyan-notes .notes-graph-head .notes-graph-views') };
    });
    expect(boxes.views.top).toBeLessThan(boxes.title.bottom);
    expect(boxes.views.bottom).toBeGreaterThan(boxes.title.top);
    expect(boxes.views.left).toBeGreaterThanOrEqual(boxes.title.right - 1);
    expect(boxes.views.right).toBeLessThanOrEqual(boxes.head.right + 1);
}

async function expectTableOrderControls(page, phone = false) {
    const direction = await measureGroup(page, '#neconyan-notes .notes-table-direction');
    expect(direction.items.map(item => item.text)).toEqual(['Ascending', 'Descending']);
    expectSymmetricalSet(direction, { phone });
    expect(linesOf(direction.items)).toHaveLength(1);
    const sizes = await measureGroup(page, '#neconyan-notes .notes-table-sizes');
    expect(sizes.items).toHaveLength(3);
    expectSymmetricalSet(sizes, { phone });
    expect(linesOf(sizes.items)).toHaveLength(1);
    const layout = await page.evaluate(() => {
        const controls = document.querySelector('#neconyan-notes .notes-table-controls');
        const select = controls.querySelector('select.notes-table-sort');
        return { overflow: controls.scrollWidth - controls.clientWidth, options: select.options.length, height: select.getBoundingClientRect().height };
    });
    // The five sort fields are one dropdown instead of rows of buttons
    expect(layout.options).toBe(5);
    expect(layout.height).toBeGreaterThanOrEqual(44);
    expect(layout.overflow).toBeLessThanOrEqual(0);
}

async function openAndRunNonNotebooksPopup(page) {
    await page.evaluate(async () => {
        const { callGenericPopup, POPUP_TYPE } = await import('/scripts/popup.js');
        const body = document.createElement('p');
        body.className = 'symmetry-non-notes-probe';
        body.textContent = 'Standard popup footer isolation check';
        void callGenericPopup(body, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Yes',
            cancelButton: 'No, keep the existing settings',
        });
    });
    const probeDialog = page.locator('dialog.popup:visible', { has: page.locator('.symmetry-non-notes-probe') });
    await expect(probeDialog).toBeVisible();
    const probeButtons = await measureGroup(page, 'dialog.popup:has(.symmetry-non-notes-probe) .popup-controls');
    expect(probeButtons.items).toHaveLength(2);
    expect(Math.abs(probeButtons.items[0].width - probeButtons.items[1].width)).toBeGreaterThan(20);
    await probeDialog.locator('.popup-button-cancel').click();
    await expect(probeDialog).toBeHidden();
}

// Languages whose captions are much longer, or for Japanese much narrower, than the English ones.
const shippedCaptions = language => JSON.parse(readFileSync(new URL(`../public/locales/neconyan/${language}.json`, import.meta.url), 'utf8'));

// How far any caption reaches past the inside of its button, and any button past its row.
async function measureCaptions(page, selector) {
    return page.evaluate((selector) => {
        const row = document.querySelector(selector);
        const rowBox = row.getBoundingClientRect();
        return [...row.children]
            .filter(el => el.matches('button, .menu_button') && el.getBoundingClientRect().width > 0)
            .map((button) => {
                const box = button.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(button.querySelector('span') ?? button);
                const textOver = Math.max(0, ...[...range.getClientRects()].map(text => Math.max(
                    box.left + 1 - text.left, text.right - (box.right - 1),
                    box.top + 1 - text.top, text.bottom - (box.bottom - 1))));
                return {
                    text: button.textContent.trim(),
                    textOver: Math.round(textOver * 10) / 10,
                    rowOver: Math.round(Math.max(0, rowBox.left - box.left, box.right - rowBox.right) * 10) / 10,
                    left: box.left,
                    top: box.top,
                    height: box.height,
                };
            });
    }, selector);
}

async function expectCaptionsHeld(page, selector, captions, where) {
    const items = await measureCaptions(page, selector);
    expect(items.map(item => item.text), `${where}: captions in ${selector}`).toEqual(captions);
    const spills = items.filter(item => item.textOver > 0.5 || item.rowOver > 0.5)
        .map(item => `${item.text}: text ${item.textOver}px past its button, button ${item.rowOver}px past its row`);
    expect.soft(spills, `${where}: ${selector}`).toEqual([]);
    for (const line of linesOf(items)) {
        for (const item of line) expect.soft(Math.abs(item.height - line[0].height), `${where}: equal heights in ${selector}`).toBeLessThanOrEqual(1.5);
    }
}

async function openInLanguage(browser, language, options) {
    const context = await browser.newContext(options);
    await context.addInitScript(language => window.localStorage.setItem('language', language), language);
    const page = await context.newPage();
    await openWorkspace(page);
    return { context, page };
}

async function enterNotesInAnyLanguage(page, viewport, captions) {
    if (viewport.width <= 768) await page.locator('#sb-hamburger').click();
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="notes"]').click();
    await expect(page.locator('#neconyan-notes')).toBeVisible({ timeout: 60000 });
    if (viewport.width <= 768) await page.locator('#neconyan-notes').getByRole('button', { name: captions.Notebooks, exact: true }).click();
    await expect(page.locator('#neconyan-notes .notes-create-row')).toBeVisible();
}

test.describe('Notebooks long captions', () => {
    for (const language of ['ru-ru', 'uk-ua', 'is-is']) {
        test(`the create row holds its ${language} captions in the desktop column and beside the chat`, async ({ browser }) => {
            const captions = shippedCaptions(language);
            const { context, page } = await openInLanguage(browser, language, { viewport: DESKTOP });
            try {
                await enterNotesInAnyLanguage(page, DESKTOP, captions);
                const row = '#neconyan-notes .notes-create-row';
                const expected = [captions['New note'], captions['Quick note']];
                await expectCaptionsHeld(page, row, expected, 'desktop column');
                await page.locator('#neconyan-notes .notes-layout-toggle').click();
                await expect(page.locator('#neconyan-notes')).toHaveAttribute('data-layout', 'beside');
                await expectCaptionsHeld(page, row, expected, 'beside the chat');
                await page.locator('#neconyan-notes .notes-layout-toggle').click();
                await expect(page.locator('#neconyan-notes')).toHaveAttribute('data-layout', 'full');
            } finally {
                await context.close();
            }
        });
    }

    for (const viewport of [{ width: 375, height: 812 }, NARROW_PHONE]) {
        for (const language of ['ru-ru', 'is-is', 'ja-jp']) {
            test(`the create row and note tools hold their ${language} captions on a ${viewport.width}px phone`, async ({ browser }) => {
                const captions = shippedCaptions(language);
                const { context, page } = await openInLanguage(browser, language, { ...IPHONE_SAFARI_CONTEXT, viewport });
                try {
                    await enterNotesInAnyLanguage(page, viewport, captions);
                    const where = `${viewport.width}px phone`;
                    const row = '#neconyan-notes .notes-create-row';
                    await expectCaptionsHeld(page, row, [captions['New note'], captions['Notebook options']], where);

                    await page.locator(`${row} button`).first().click();
                    const dialog = page.locator('dialog.popup:visible');
                    await dialog.locator('.popup-button-ok').click();
                    await expect(dialog).toBeHidden();
                    const writing = '#neconyan-notes .notes-writing-actions';
                    await expect(page.locator(`${writing} > .notes-view-tabs`)).toBeVisible();
                    await expectCaptionsHeld(page, `${writing} > .notes-view-tabs`, [captions.Write, captions.Read, captions.Outline], where);
                    await expectCaptionsHeld(page, writing, [captions['Note tools']], where);
                } finally {
                    await context.close();
                }
            });
        }
    }
});

test.describe('Notebooks button symmetry', () => {
    test.describe.configure({ mode: 'serial' });

    test('all pairs, groups, and dialogs are symmetrical on desktop (1280x900)', async ({ page }) => {
        const runTag = `desktop-${Date.now()}`;
        await openNotes(page, DESKTOP);
        await expect(page.locator('#neconyan-notes .notes-create-row')).toBeVisible();
        await expect(page.locator('#neconyan-notes [data-section="tools"] .notes-notebook-tools')).toBeVisible();

        // 1. Workspace sidebar rows (Create row, Views, Tools, Folder actions)
        const createRow = await measureGroup(page, '#neconyan-notes .notes-create-row');
        expectSymmetricalSet(createRow);
        expect(linesOf(createRow.items), 'the English create row is one line').toHaveLength(1);

        // Views and tools are compact one-line menu rows in the narrow sidebar, not stacked slabs
        const viewsGroup = await measureGroup(page, '#neconyan-notes [data-section="views"] .notes-notebook-tools');
        expectMenuList(viewsGroup);
        expect(viewsGroup.items.map(i => i.text)).toEqual(['Graph', 'Property table', 'Canvas']);

        const toolsGroup = await measureGroup(page, '#neconyan-notes [data-section="tools"] .notes-notebook-tools');
        expectMenuList(toolsGroup);
        const toolLabels = toolsGroup.items.map(i => i.text);
        expect(toolLabels.indexOf('Export')).toBe(toolLabels.indexOf('Import') + 1);
        expect(toolLabels.indexOf('Delete notebook')).toBe(toolLabels.indexOf('Rename notebook') + 1);

        // Create a folder so Rename folder appears beside New folder
        await page.locator('#neconyan-notes [data-section="folders"] button:has-text("New folder")').click();
        const folderDialog = page.locator('dialog.popup:visible');
        await expect(folderDialog).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'));
        await folderDialog.locator('input, textarea').first().fill(`Symmetry Folder ${runTag}`);
        await folderDialog.locator('.popup-button-ok').click();
        await expect(folderDialog).toBeHidden();

        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes [data-section="folders"] .notes-nav-actions'));

        // 2. New note dialog: Start from choice row + 2-button footer
        await page.locator('#neconyan-notes .notes-create-row button:has-text("New note")').click();
        const newNoteDialog = page.locator('dialog.popup:visible');
        await expect(newNoteDialog).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .notes-choice-row'));
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'));
        await newNoteDialog.locator('.popup-button-ok').click();
        await expect(newNoteDialog).toBeHidden();
        await expect(page.locator('#neconyan-notes .notes-empty')).toBeHidden();
        await expect(page.locator('#neconyan-notes .notes-editor')).toBeVisible();
        await expect(page.locator('#neconyan-notes .notes-view-tabs')).toBeVisible();

        // 3. Note editor actions (viewTabs + writing noteActions)
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-view-tabs'));
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-writing-actions .notes-nav-actions'));
        await addSections(page);
        const foldControls = await measureGroup(page, '#neconyan-notes .notes-fold-controls');
        expectSymmetricalSet(foldControls);
        expect(linesOf(foldControls.items)).toHaveLength(1);

        // 4. Details tabs (one row) & Lore / AI action groups
        const detailTabs = await measureGroup(page, '#neconyan-notes .notes-detail-tabs');
        expectSymmetricalSet(detailTabs, { equalWidth: false });
        expect(linesOf(detailTabs.items)).toHaveLength(1);
        await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("Lore")').click();
        await expect(page.locator('#neconyan-notes .notes-pane-details .notes-nav-actions').first()).toBeVisible();
        const loreGroupCount = await page.locator('#neconyan-notes .notes-pane-details .notes-nav-actions').count();
        expect(loreGroupCount).toBeGreaterThan(0);
        for (let idx = 0; idx < loreGroupCount; idx++) {
            const result = await page.evaluate(index => {
                const container = document.querySelectorAll('#neconyan-notes .notes-pane-details .notes-nav-actions')[index];
                container.dataset.symmetryTarget = `lore-${index}`;
                return container.dataset.symmetryTarget;
            }, idx);
            // Lore pairs are equal halves, or stack full width when one label needs more than half
            expectSymmetricalSet(await measureGroup(page, `[data-symmetry-target="${result}"]`));
        }

        await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("AI access")').click();
        await expect(page.locator('#neconyan-notes .notes-pane-details .notes-choice-row').first()).toBeVisible();
        // AI access choices hug their labels in the narrow Details column instead of stretching into slabs
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-pane-details .notes-choice-row'), { equalWidth: false });

        // 5. Real 3-button dialog via History -> View (save an edit first so a prior revision exists)
        await fillSource(page, `Symmetry revision content ${runTag}`);
        await expect(page.locator('#neconyan-notes .notes-status')).toHaveText('Saved on server');
        await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("History")').click();
        const viewRevisionButton = page.locator('#neconyan-notes .notes-pane-details button:has-text("View")').first();
        await expect(viewRevisionButton).toBeVisible();
        await viewRevisionButton.click();
        const revisionDialog = page.locator('dialog.popup:visible');
        await expect(revisionDialog).toBeVisible();
        const revisionFooter = await measureGroup(page, 'dialog.popup .popup-controls');
        expect(revisionFooter.items).toHaveLength(3);
        // One compact row of equal one-line buttons at the end of the footer, not three giant thirds
        expectSymmetricalSet(revisionFooter);
        expect(linesOf(revisionFooter.items)).toHaveLength(1);
        const revisionBox = await revisionDialog.boundingBox();
        const revisionSpan = revisionFooter.items.at(-1).left + revisionFooter.items.at(-1).width - revisionFooter.items[0].left;
        expect(revisionSpan).toBeLessThan(revisionBox.width * 0.6);
        expect(revisionBox.x + revisionBox.width - (revisionFooter.items.at(-1).left + revisionFooter.items.at(-1).width)).toBeLessThanOrEqual(40);
        await revisionDialog.locator('.popup-button-cancel').click();
        await expect(revisionDialog).toBeHidden();

        // 6. Export dialog: inner select/clear pair + footer
        await page.locator('#neconyan-notes [data-section="tools"] button:has-text("Export")').click();
        const exportDialog = page.locator('dialog.popup:visible');
        await expect(exportDialog).toBeVisible();
        await exportDialog.locator('.notes-choice-row button', { hasText: 'Choose notes' }).click();
        await expect(exportDialog.locator('.notes-export-notes .notes-nav-actions')).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .notes-export-notes .notes-nav-actions'));
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'));
        await exportDialog.locator('.popup-button-cancel').click();
        await expect(exportDialog).toBeHidden();

        // 7. Non-Notebooks popup isolation while Notes is open in Beside chat mode
        await page.getByRole('button', { name: 'Show notes beside the chat', exact: true }).click();
        await expect(page.locator('#neconyan-notes')).toHaveAttribute('data-layout', 'beside');
        await openAndRunNonNotebooksPopup(page);
        await page.locator('#neconyan-notes [data-section="folders"] button:has-text("New folder")').click();
        const besideFolderDialog = page.locator('dialog.popup:visible');
        await expect(besideFolderDialog).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'));
        await besideFolderDialog.locator('.popup-button-cancel').click();
        await expect(besideFolderDialog).toBeHidden();
        await page.getByRole('button', { name: 'Show notes at full width', exact: true }).click();
        await expect(page.locator('#neconyan-notes')).toHaveAttribute('data-layout', 'full');

        // 8. Graph view: head actions, filter actions, choice rows
        await page.locator('#neconyan-notes [data-section="views"] button:has-text("Graph")').click();
        await expect(page.locator('#neconyan-notes .notes-graph-head')).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-graph-head .notes-head-actions'));
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-graph-filters .notes-nav-actions'));
        expectFieldsSideBySide(await measureFilterFields(page, '#neconyan-notes .notes-graph-filters'), ['Folder', 'Tag']);
        const graphChoiceCount = await page.locator('#neconyan-notes .notes-graph-controls .notes-choice-row').count();
        expect(graphChoiceCount).toBe(2);
        for (let idx = 0; idx < graphChoiceCount; idx++) {
            const attr = await page.evaluate(index => {
                const container = document.querySelectorAll('#neconyan-notes .notes-graph-controls .notes-choice-row')[index];
                container.dataset.symmetryTarget = `graph-choice-${index}`;
                return container.dataset.symmetryTarget;
            }, idx);
            const choices = await measureGroup(page, `[data-symmetry-target="${attr}"]`);
            expectSymmetricalSet(choices);
            expect(linesOf(choices.items)).toHaveLength(1);
        }
        await expectGraphViewsBesideTitle(page);

        // 9. Property table: head actions, filter actions, sort, direction, sizes, pages
        await page.locator('#neconyan-notes [data-section="views"] button:has-text("Property table")').click();
        await expect(page.locator('#neconyan-notes .notes-table-head')).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-head .notes-head-actions'));
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-filters .notes-filter-actions'));
        expectFieldsSideBySide(await measureFilterFields(page, '#neconyan-notes .notes-table-filters'), ['Folder', 'Tag']);
        await expectTableOrderControls(page);
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-pages'));

        // 10. Canvas view: header actions, views, toolbar, card controls
        await page.locator('#neconyan-notes [data-section="views"] button:has-text("Canvas")').click();
        await expect(page.locator('#neconyan-notes .notes-canvas-header')).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-header .notes-head-actions'));
        await page.locator('#neconyan-notes .notes-canvas-header button:has-text("New canvas")').click();
        const canvasNameDialog = page.locator('dialog.popup:visible');
        await expect(canvasNameDialog).toBeVisible();
        await canvasNameDialog.locator('input, textarea').first().fill(`Symmetry Canvas ${runTag}`);
        await canvasNameDialog.locator('.popup-button-ok').click();
        await expect(canvasNameDialog).toBeHidden();
        await expect(page.locator('#neconyan-notes .notes-canvas-actions')).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-views'));
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-actions'));
        await page.locator('#neconyan-notes .notes-canvas-actions button:has-text("Add text card")').click();
        const cardPromptDialog = page.locator('dialog.popup:visible');
        await expect(cardPromptDialog).toBeVisible();
        await cardPromptDialog.locator('input, textarea').first().fill('Card one');
        await cardPromptDialog.locator('.popup-button-ok').click();
        await expect(cardPromptDialog).toBeHidden();
        await page.locator('#neconyan-notes .notes-canvas-views button:has-text("Card list")').click();
        await expect(page.locator('#neconyan-notes .notes-canvas-card-controls').first()).toBeVisible();
        expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-card-controls'));
    });

    test('all pairs, groups, phone header, and dialogs are symmetrical on phone (393x852)', async ({ browser }) => {
        const context = await browser.newContext(IPHONE_SAFARI_CONTEXT);
        await installIPhoneSafari(context);
        const page = await context.newPage();
        try {
            const runTag = `phone-${Date.now()}`;
            await openWorkspace(page);
            await applyIOSOnlyCss(page);
            await enterNotes(page, PHONE);
            await applyIOSOnlyCss(page);
            await showNotebooks(page, PHONE);
            await expect(page.locator('#neconyan-notes .notes-create-row')).toBeVisible();

            // Phone header without Back: Help and Back to chat stay text-labelled with matching height/padding/weight
            const headerDefault = await measureGroup(page, '#neconyan-notes .notes-header');
            expectSymmetricalSet(headerDefault, { phone: true, equalWidth: false });
            for (const item of headerDefault.items) {
                expect(item.text.length).toBeGreaterThan(0);
            }

            // Pane tabs & Create row
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-pane-tabs'), { phone: true });
            const createRow = await measureGroup(page, '#neconyan-notes .notes-create-row');
            expectSymmetricalSet(createRow, { phone: true });
            expect(linesOf(createRow.items), 'the English create row is one line').toHaveLength(1);

            // Reveal Notebook options and check Views, Tools, Folder actions
            await revealNotebookOptions(page);
            const viewsGroup = await measureGroup(page, '#neconyan-notes [data-section="views"] .notes-notebook-tools');
            // One row: 'Property table' keeps its full label, so it may be wider than its equal share
            expectSymmetricalSet(viewsGroup, { phone: true, equalWidth: false });
            const [graphView, tableView, canvasView] = viewsGroup.items;
            expect(Math.abs(graphView.width - canvasView.width)).toBeLessThanOrEqual(1.5);
            expect(tableView.width).toBeGreaterThanOrEqual(graphView.width - 1.5);
            expect(viewsGroup.items.map(i => i.text)).toEqual(['Graph', 'Property table', 'Canvas']);
            expect(linesOf(viewsGroup.items)).toHaveLength(1);

            const notebookActions = await measureGroup(page, '#neconyan-notes .notes-notebook-actions');
            expectSymmetricalSet(notebookActions, { phone: true });
            expect(notebookActions.items.map(i => i.text)).toEqual(['New notebook', 'Quick note']);
            expect(linesOf(notebookActions.items)).toHaveLength(1);

            const toolsGroup = await measureGroup(page, '#neconyan-notes [data-section="tools"] .notes-notebook-tools');
            expectSymmetricalSet(toolsGroup, { phone: true, allowOddLastFullWidth: true });
            for (const line of linesOf(toolsGroup.items)) expect(line.length).toBeLessThanOrEqual(2);
            expect(linesOf(toolsGroup.items)).toHaveLength(Math.ceil(toolsGroup.items.length / 2));
            const toolLabels = toolsGroup.items.map(i => i.text);
            expect(toolLabels.indexOf('Export')).toBe(toolLabels.indexOf('Import') + 1);
            expect(toolLabels.indexOf('Delete notebook')).toBe(toolLabels.indexOf('Rename notebook') + 1);

            await page.locator('#neconyan-notes [data-section="folders"] button:has-text("New folder")').click();
            const folderDialog = page.locator('dialog.popup:visible');
            await expect(folderDialog).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'), { phone: true });
            await folderDialog.locator('input, textarea').first().fill(`Symmetry Folder ${runTag}`);
            await folderDialog.locator('.popup-button-ok').click();
            await expect(folderDialog).toBeHidden();
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes [data-section="folders"] .notes-nav-actions'), {
                phone: true,
                equalWidth: false,
            });

            // New note dialog on phone
            await page.locator('#neconyan-notes .notes-create-row button:has-text("New note")').click();
            const newNoteDialog = page.locator('dialog.popup:visible');
            await expect(newNoteDialog).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, 'dialog.popup .notes-choice-row'), { phone: true, allowOddLastFullWidth: true });
            expectSymmetricalSet(await measureGroup(page, 'dialog.popup .popup-controls'), { phone: true });
            await newNoteDialog.locator('.popup-button-ok').click();
            await expect(newNoteDialog).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-empty')).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-editor')).toBeVisible();
            await expect(page.locator('#neconyan-notes .notes-view-tabs')).toBeVisible();

            // Editor viewTabs + #notes-mobile-note-tools .notes-nav-actions + fullscreen mode
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-view-tabs'), { phone: true });
            const writingRow = await page.evaluate(() => ({
                tabs: document.querySelector('#neconyan-notes .notes-writing-actions > .notes-view-tabs').getBoundingClientRect().toJSON(),
                tools: document.querySelector('#neconyan-notes .notes-writing-actions > .notes-mobile-disclosure').getBoundingClientRect().toJSON(),
            }));
            // Note tools matches the Write, Read and Outline frame beside it
            expect(Math.abs(writingRow.tools.height - writingRow.tabs.height)).toBeLessThanOrEqual(1);
            expect(Math.abs(writingRow.tools.top - writingRow.tabs.top)).toBeLessThanOrEqual(1);
            await addSections(page);
            await revealNoteTools(page);
            await expect(page.locator('#notes-mobile-note-tools .notes-nav-actions')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#notes-mobile-note-tools .notes-nav-actions'), {
                phone: true,
                allowOddLastFullWidth: true,
            });
            const formatting = await measureGroup(page, '#notes-mobile-note-tools .notes-toolbar');
            expect(formatting.items).toHaveLength(17);
            expect(formatting.containerClipped).toBe(false);
            expect(linesOf(formatting.items).map(line => line.length)).toEqual([9, 8]);
            for (const tool of formatting.items) {
                expect(tool.height).toBeGreaterThanOrEqual(44);
                expect(Math.abs(tool.width - formatting.items[0].width)).toBeLessThanOrEqual(1);
            }
            const phoneFold = await measureGroup(page, '#notes-mobile-note-tools .notes-fold-controls');
            expectSymmetricalSet(phoneFold, { phone: true });
            expect(linesOf(phoneFold.items)).toHaveLength(1);
            await page.locator('#notes-mobile-note-tools button:has-text("Full screen")').click();
            await expect(page.locator('#neconyan-notes .notes-writing-actions button:has-text("Exit full screen")')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#notes-mobile-note-tools .notes-nav-actions'), {
                phone: true,
                allowOddLastFullWidth: true,
            });
            await page.locator('#neconyan-notes .notes-writing-actions button:has-text("Exit full screen")').click();

            // Details tabs, Lore, AI access, and real 3-button History View dialog
            await page.locator('#neconyan-notes .notes-pane-tabs [data-pane="details"]').click();
            const phoneDetailTabs = await measureGroup(page, '#neconyan-notes .notes-detail-tabs');
            expectSymmetricalSet(phoneDetailTabs, { phone: true, equalWidth: false });
            expect(linesOf(phoneDetailTabs.items)).toHaveLength(1);
            await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("Lore")').click();
            await expect(page.locator('#neconyan-notes .notes-pane-details .notes-nav-actions').first()).toBeVisible();
            const loreGroupCount = await page.locator('#neconyan-notes .notes-pane-details .notes-nav-actions').count();
            expect(loreGroupCount).toBeGreaterThan(0);
            for (let idx = 0; idx < loreGroupCount; idx++) {
                const attr = await page.evaluate(index => {
                    const container = document.querySelectorAll('#neconyan-notes .notes-pane-details .notes-nav-actions')[index];
                    container.dataset.symmetryTarget = `phone-lore-${index}`;
                    return container.dataset.symmetryTarget;
                }, idx);
                expectSymmetricalSet(await measureGroup(page, `[data-symmetry-target="${attr}"]`), { phone: true });
            }

            await page.locator('#neconyan-notes .notes-pane-tabs [data-pane="note"]').click();
            await fillSource(page, `Phone revision content ${runTag}`);
            await expect(page.locator('#neconyan-notes .notes-status')).toHaveText('Saved on server');
            await page.locator('#neconyan-notes .notes-pane-tabs [data-pane="details"]').click();
            await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("History")').click();
            const viewRevisionButton = page.locator('#neconyan-notes .notes-pane-details button:has-text("View")').first();
            await expect(viewRevisionButton).toBeVisible();
            await viewRevisionButton.click();
            const revisionDialog = page.locator('dialog.popup:visible');
            await expect(revisionDialog).toBeVisible();
            const revisionFooter = await measureGroup(page, 'dialog.popup .popup-controls');
            expect(revisionFooter.items).toHaveLength(3);
            // Two equal one-line buttons, then Close across the row: no wrapped labels
            expectSymmetricalSet(revisionFooter, { phone: true, allowOddLastFullWidth: true });
            expect(linesOf(revisionFooter.items).map(line => line.length)).toEqual([2, 1]);
            await revisionDialog.locator('.popup-button-cancel').click();
            await expect(revisionDialog).toBeHidden();

            // Non-Notebooks popup isolation on phone
            await openAndRunNonNotebooksPopup(page);

            // Graph, Property table, and Canvas on phone
            await showNotebooks(page, PHONE);
            await revealNotebookOptions(page);
            await page.locator('#neconyan-notes [data-section="views"] button:has-text("Graph")').click();
            await expect(page.locator('#neconyan-notes .notes-graph-head')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-graph-head .notes-head-actions'), { phone: true });
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-graph-filters .notes-nav-actions'), { phone: true });
            expectFieldsSideBySide(await measureFilterFields(page, '#neconyan-notes .notes-graph-filters'), ['Folder', 'Tag']);
            const graphChoiceCount = await page.locator('#neconyan-notes .notes-graph-controls .notes-choice-row').count();
            expect(graphChoiceCount).toBe(2);
            for (let idx = 0; idx < graphChoiceCount; idx++) {
                const attr = await page.evaluate(index => {
                    const container = document.querySelectorAll('#neconyan-notes .notes-graph-controls .notes-choice-row')[index];
                    container.dataset.symmetryTarget = `phone-graph-choice-${index}`;
                    return container.dataset.symmetryTarget;
                }, idx);
                const choices = await measureGroup(page, `[data-symmetry-target="${attr}"]`);
                expectSymmetricalSet(choices, { phone: true });
                expect(linesOf(choices.items)).toHaveLength(1);
            }
            await expectGraphViewsBesideTitle(page);

            await showNotebooks(page, PHONE);
            await revealNotebookOptions(page);
            await page.locator('#neconyan-notes [data-section="views"] button:has-text("Property table")').click();
            await expect(page.locator('#neconyan-notes .notes-table-head')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-head .notes-head-actions'), { phone: true });
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-filters .notes-filter-actions'), { phone: true });
            expectFieldsSideBySide(await measureFilterFields(page, '#neconyan-notes .notes-table-filters'), ['Folder', 'Tag']);
            await expectTableOrderControls(page, true);
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-table-pages'), { phone: true });

            await showNotebooks(page, PHONE);
            await revealNotebookOptions(page);
            await page.locator('#neconyan-notes [data-section="views"] button:has-text("Canvas")').click();
            await expect(page.locator('#neconyan-notes .notes-canvas-header')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-header .notes-head-actions'), {
                phone: true,
                allowOddLastFullWidth: true,
            });
            await page.locator('#neconyan-notes .notes-canvas-header button:has-text("New canvas")').click();
            const canvasNameDialog = page.locator('dialog.popup:visible');
            await expect(canvasNameDialog).toBeVisible();
            await canvasNameDialog.locator('input, textarea').first().fill(`Phone Canvas ${runTag}`);
            await canvasNameDialog.locator('.popup-button-ok').click();
            await expect(canvasNameDialog).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-canvas-actions')).toBeVisible();
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-views'), { phone: true });
            expectSymmetricalSet(await measureGroup(page, '#neconyan-notes .notes-canvas-actions'), {
                phone: true,
                allowOddLastFullWidth: true,
            });

            // Header with Back button visible on phone (3 labelled buttons on one row, no second header row)
            await page.locator('#neconyan-notes .notes-canvas-header button:has-text("Back to note")').click();
            await showNotebooks(page, PHONE);
            await page.locator('#neconyan-notes .notes-create-row button:has-text("New note")').click();
            const secondNoteDialog = page.locator('dialog.popup:visible');
            await expect(secondNoteDialog).toBeVisible();
            await secondNoteDialog.locator('.popup-button-ok').click();
            await expect(secondNoteDialog).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-header .notes-back')).toBeVisible();
            const headerWithBack = await measureGroup(page, '#neconyan-notes .notes-header');
            expect(headerWithBack.items.map(i => i.text)).toEqual(['Back', 'Help', 'Back to chat']);
            expectSymmetricalSet(headerWithBack, { phone: true, equalWidth: false });
            expect(linesOf(headerWithBack.items)).toHaveLength(1);
            const headerBox = await page.locator('#neconyan-notes .notes-header').boundingBox();
            expect(headerBox.height).toBeLessThanOrEqual(headerDefault.items[0].height + 24);
            await expect(page.locator('#neconyan-notes .notes-header .notes-heading')).toHaveText(/Notebooks/);
        } finally {
            await context.close();
        }
    });

    test('toolbar, header, table, dialog, and graph controls fit a narrow phone (320x568)', async ({ browser }) => {
        const context = await browser.newContext({ ...IPHONE_SAFARI_CONTEXT, viewport: NARROW_PHONE });
        await installIPhoneSafari(context);
        const page = await context.newPage();
        try {
            const runTag = `narrow-${Date.now()}`;
            await openWorkspace(page);
            await applyIOSOnlyCss(page);
            await enterNotes(page, NARROW_PHONE);
            await applyIOSOnlyCss(page);
            await showNotebooks(page, NARROW_PHONE);
            await expect(page.locator('#neconyan-notes .notes-create-row')).toBeVisible();
            const createRow = await measureGroup(page, '#neconyan-notes .notes-create-row');
            expect(linesOf(createRow.items), 'the English create row is one line').toHaveLength(1);

            await page.locator('#neconyan-notes .notes-create-row button:has-text("New note")').click();
            const newNoteDialog = page.locator('dialog.popup:visible');
            await expect(newNoteDialog).toBeVisible();
            await newNoteDialog.locator('.popup-button-ok').click();
            await expect(newNoteDialog).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-editor')).toBeVisible();

            // 17 formatting tools on two rows; each stays a usable tap target instead of shrinking silently
            await addSections(page);
            await revealNoteTools(page);
            const formatting = await measureGroup(page, '#notes-mobile-note-tools .notes-toolbar');
            expect(formatting.items).toHaveLength(17);
            expect(formatting.containerClipped).toBe(false);
            expect(linesOf(formatting.items).map(line => line.length)).toEqual([9, 8]);
            for (const tool of formatting.items) {
                expect(tool.height).toBeGreaterThanOrEqual(44);
                expect(tool.height).toBeLessThanOrEqual(45);
                expect(tool.width).toBeGreaterThanOrEqual(28);
                expect(Math.abs(tool.width - formatting.items[0].width)).toBeLessThanOrEqual(1);
                expect(tool.ancestorClipped).toBe(false);
            }

            // Three-button History dialog: one full-width button per row
            await page.locator('#neconyan-notes .notes-pane-tabs [data-pane="note"]').click();
            await fillSource(page, `Narrow revision content ${runTag}`);
            await expect(page.locator('#neconyan-notes .notes-status')).toHaveText('Saved on server');
            await page.locator('#neconyan-notes .notes-pane-tabs [data-pane="details"]').click();
            await page.locator('#neconyan-notes .notes-detail-tabs button:has-text("History")').click();
            const viewRevisionButton = page.locator('#neconyan-notes .notes-pane-details button:has-text("View")').first();
            await expect(viewRevisionButton).toBeVisible();
            await viewRevisionButton.click();
            const revisionDialog = page.locator('dialog.popup:visible');
            await expect(revisionDialog).toBeVisible();
            const revisionFooter = await measureGroup(page, 'dialog.popup .popup-controls');
            expect(revisionFooter.items).toHaveLength(3);
            expectSymmetricalSet(revisionFooter, { phone: true });
            expect(linesOf(revisionFooter.items).map(line => line.length)).toEqual([1, 1, 1]);
            for (const button of revisionFooter.items) {
                expect(button.width).toBeGreaterThanOrEqual(revisionFooter.containerWidth - 4);
            }
            await revisionDialog.locator('.popup-button-cancel').click();
            await expect(revisionDialog).toBeHidden();

            // Graph controls stay inside the screen with Folder and Tag labels lined up
            await showNotebooks(page, NARROW_PHONE);
            await revealNotebookOptions(page);
            await page.locator('#neconyan-notes [data-section="views"] button:has-text("Graph")').click();
            await expect(page.locator('#neconyan-notes .notes-graph-head')).toBeVisible();
            const graphOverflow = await page.evaluate(() => [
                '#neconyan-notes .notes-graph-head',
                '#neconyan-notes .notes-graph-filters',
                '#neconyan-notes .notes-graph-controls',
            ].map(selector => {
                const el = document.querySelector(selector);
                return el.scrollWidth - el.clientWidth;
            }));
            expect(graphOverflow).toEqual([0, 0, 0]);
            expectFieldsSideBySide(await measureFilterFields(page, '#neconyan-notes .notes-graph-filters'), ['Folder', 'Tag']);

            // Property table controls: Sort by, Ascending | Descending and 25 | 50 | 100 fit without overflow
            await showNotebooks(page, NARROW_PHONE);
            await revealNotebookOptions(page);
            await page.locator('#neconyan-notes [data-section="views"] button:has-text("Property table")').click();
            await expect(page.locator('#neconyan-notes .notes-table-head')).toBeVisible();
            await expectTableOrderControls(page, true);
            const sortHeight = await page.locator('#neconyan-notes select.notes-table-sort').evaluate(el => el.getBoundingClientRect().height);
            expect(Math.round(sortHeight)).toBe(44);

            // Phone header with Back: Back, Help and Back to chat share one row without clipping
            await page.locator('#neconyan-notes .notes-table-head button:has-text("Back to note")').click();
            await showNotebooks(page, NARROW_PHONE);
            await page.locator('#neconyan-notes .notes-create-row button:has-text("New note")').click();
            const secondNoteDialog = page.locator('dialog.popup:visible');
            await expect(secondNoteDialog).toBeVisible();
            await secondNoteDialog.locator('.popup-button-ok').click();
            await expect(secondNoteDialog).toBeHidden();
            await expect(page.locator('#neconyan-notes .notes-header .notes-back')).toBeVisible();
            const headerWithBack = await measureGroup(page, '#neconyan-notes .notes-header');
            expect(headerWithBack.items.map(i => i.text)).toEqual(['Back', 'Help', 'Back to chat']);
            expectSymmetricalSet(headerWithBack, { phone: true, equalWidth: false });
            expect(linesOf(headerWithBack.items)).toHaveLength(1);
        } finally {
            await context.close();
        }
    });
});
