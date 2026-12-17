/* global document, getComputedStyle, requestAnimationFrame, window */
/* eslint-disable playwright/no-standalone-expect -- Shared assertions run through the Chromium and WebKit fixtures. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

const webkitTest = test.extend({ browserName: 'webkit' });

function buildEntries() {
    const entries = {};
    for (let uid = 0; uid < 25; uid++) {
        const isUntitled = uid === 21;
        entries[uid] = {
            uid,
            key: isUntitled ? [] : [`harbour-${uid}`],
            keysecondary: [],
            comment: isUntitled ? '' : `Chronicle entry ${String(uid).padStart(2, '0')}`,
            content: uid === 20
                ? Array.from({ length: 18 }, (_, line) => `Harbour chronicle paragraph ${line + 1} for entry 20.`).join('\n\n')
                : `Notes for chronicle entry ${uid}.`,
            constant: false,
            selective: false,
            disable: false,
            order: 100 - uid,
            position: 0,
            depth: 4,
            probability: 100,
            useProbability: true,
            addMemo: true,
        };
    }
    return entries;
}

async function openSeededBook(app, { phone = false } = {}) {
    const account = await app.account({
        phone,
        contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
        configureSettings(saved) {
            saved.firstRun = false;
            saved.accountStorage = {
                ...saved.accountStorage,
                'NeconyanTutorialStatus.v1': 'skipped',
                WI_PerPage: '25',
            };
        },
    });
    if (phone) {
        await installIPhoneSafari(account.context, { standalone: false });
    }
    await account.post('/api/worldinfo/edit', {
        name: 'Harbour chronicle',
        data: { entries: buildEntries() },
    });
    const page = await account.open({ workspace: false });
    await page.locator('#preloader').waitFor({ state: 'detached', timeout: 90000 });
    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
    await page.locator('#neconyan-lorebook-library[data-lorebook-tour="true"]').waitFor({ state: 'attached' });
    await page.locator('.neconyan-lorebook-book-open').filter({ hasText: 'Harbour chronicle' }).click();
    await page.locator('#world_popup_entries_list .world_entry[uid="24"] button.inline-drawer-toggle').waitFor({ state: 'visible' });
    await page.locator('#WorldInfo[data-lorebook-tools="ready"]').waitFor({ state: 'attached' });
    if (phone) {
        await applyIOSOnlyCss(page);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.toastr?.remove?.());
    return { account, page };
}

async function scrollEntryToCenter(page, uid) {
    const scroller = page.locator('.scrollableInner').filter({ has: page.locator('#world_popup_entries_list') });
    const entry = page.locator(`#world_popup_entries_list .world_entry[uid="${uid}"]`);
    await entry.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await scroller.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const scrollTop = await scroller.evaluate(node => node.scrollTop);
    return { scroller, entry, scrollTop };
}

async function measureDesktopStickyGeometry(page) {
    return page.evaluate(() => {
        const list = document.getElementById('world_popup_entries_list');
        const scroller = list.closest('.scrollableInner');
        const pane = document.getElementById('world_popup_editor_pane');
        const header = document.getElementById('world_popup_editor_header');
        const tabs = document.querySelector('.neco-lore-entry-tabs');
        const workspace = document.getElementById('world_popup_workspace');
        return {
            scrollTop: scroller.scrollTop,
            scrollerRect: scroller.getBoundingClientRect().toJSON(),
            paneRect: pane.getBoundingClientRect().toJSON(),
            panePosition: getComputedStyle(pane).position,
            headerRect: header.getBoundingClientRect().toJSON(),
            tabsRect: tabs ? tabs.getBoundingClientRect().toJSON() : null,
            workspaceOverflow: workspace.scrollWidth - workspace.clientWidth,
        };
    });
}

for (const [runner, browserType] of [[test, 'chromium'], [webkitTest, 'webkit']]) {
    runner(`Lorebook desktop entry click holds scroll and sticks editor (${browserType})`, async ({ app }) => {
        test.setTimeout(180000);
        const { account, page } = await openSeededBook(app, { phone: false });

        const { scroller, entry: entry20, scrollTop: beforeScrollTop } = await scrollEntryToCenter(page, 20);
        expect(beforeScrollTop).toBeGreaterThan(500);

        // Measure when the editor opens, before a delayed tab can move its controls.
        await page.evaluate(() => {
            window.addEventListener('neconyan:lorebook-entry', () => {
                window.firstTabHeight = document.querySelector('.neco-lore-entry-tabs').getBoundingClientRect().height;
            }, { once: true });
        });
        const editButton20 = entry20.locator('button.inline-drawer-toggle');
        await editButton20.click();
        expect(await page.evaluate(() => window.firstTabHeight)).toBeGreaterThanOrEqual(44);
        await expect(entry20).toHaveClass(/world_entry_selected/);
        await expect(editButton20).toBeFocused();
        await expect(page.locator('#world_popup_editor_title')).toHaveText('Chronicle entry 20');
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 20');

        const host = page.locator('#world_popup_editor_host');
        const content20 = host.locator('textarea[name="content"]');
        await expect(content20).toBeVisible();

        const after20 = await measureDesktopStickyGeometry(page);
        expect(Math.abs(after20.scrollTop - beforeScrollTop)).toBeLessThanOrEqual(1);
        expect(after20.panePosition).toBe('sticky');
        expect(after20.paneRect.top).toBeGreaterThanOrEqual(after20.scrollerRect.top - 1);
        expect(after20.paneRect.bottom).toBeLessThanOrEqual(after20.scrollerRect.bottom + 1);
        expect(after20.paneRect.height).toBeGreaterThanOrEqual(300);
        expect(after20.headerRect.top).toBeGreaterThanOrEqual(after20.scrollerRect.top - 1);
        expect(after20.workspaceOverflow).toBeLessThanOrEqual(1);

        const entry20Rect = await entry20.evaluate(node => node.getBoundingClientRect().toJSON());
        expect(entry20Rect.bottom).toBeGreaterThan(after20.scrollerRect.top);
        expect(entry20Rect.top).toBeLessThan(after20.scrollerRect.bottom);

        // Toggle keyword input mode in-place and confirm icon glyph, tooltip, and scrollTop hold.
        const modeSwitch = host.locator('.keyprimary .switch_input_type_icon');
        const initialSwitchText = (await modeSwitch.textContent()).trim();
        const initialSwitchTitle = await modeSwitch.getAttribute('title');
        await expect(host.locator('textarea.keyprimarytextpole[name="key"]')).toBeVisible();
        await modeSwitch.click();
        await expect(host.locator('select.keyprimaryselect[name="key"] + .select2-container')).toBeVisible();
        const toggledModeSwitch = host.locator('.keyprimary .switch_input_type_icon');
        const toggledSwitchText = (await toggledModeSwitch.textContent()).trim();
        expect(toggledSwitchText).not.toBe(initialSwitchText);
        await expect(toggledModeSwitch).not.toHaveAttribute('title', initialSwitchTitle);
        expect(Math.abs((await scroller.evaluate(node => node.scrollTop)) - beforeScrollTop)).toBeLessThanOrEqual(1);
        await host.locator('.keyprimary .switch_input_type_icon').click();
        await expect(host.locator('textarea.keyprimarytextpole[name="key"]')).toBeVisible();

        // Open Advanced entry settings, scroll editor host down, then click entry #22's header.
        const advanced = host.locator('.neconyan-entry-advanced');
        await advanced.locator('summary').click();
        await expect(advanced).toHaveAttribute('open');
        await host.evaluate(node => {
            node.scrollTop = Math.max(120, Math.floor((node.scrollHeight - node.clientHeight) / 2));
        });
        expect(await host.evaluate(node => node.scrollTop)).toBeGreaterThan(0);

        const entry22 = page.locator('#world_popup_entries_list .world_entry[uid="22"]');
        const headerClickPoint = await entry22.locator('.inline-drawer-header').evaluate(header => {
            const rect = header.getBoundingClientRect();
            const candidates = [
                { x: rect.right - 4, y: rect.bottom - 4 },
                { x: rect.left + 4, y: rect.bottom - 4 },
                { x: rect.right - 4, y: rect.top + 4 },
                { x: rect.left + rect.width / 2, y: rect.bottom - 2 },
            ];
            for (const point of candidates) {
                const el = document.elementFromPoint(point.x, point.y);
                if (el && header.contains(el) && !el.closest('textarea, input, select, option, button, .menu_button, .killSwitch')) {
                    return point;
                }
            }
            return null;
        });
        expect(headerClickPoint).not.toBeNull();
        await page.mouse.click(headerClickPoint.x, headerClickPoint.y);
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 22');
        expect(Math.abs((await scroller.evaluate(node => node.scrollTop)) - beforeScrollTop)).toBeLessThanOrEqual(1);
        expect(await host.evaluate(node => node.scrollTop)).toBe(0);

        await host.locator('textarea[name="content"]').fill('Updated harbour chronicle entry 22.');
        await expect.poll(
            async () => (await account.post('/api/worldinfo/get', { name: 'Harbour chronicle' })).entries[22].content,
            { timeout: 15000 },
        ).toBe('Updated harbour chronicle entry 22.');

        // Wait for debounced entry tabs to populate, then open untitled entry #21 and edit primary keys live.
        const entryTabs = page.locator('.neco-lore-entry-tabs');
        await expect(entryTabs.locator('[role="tab"]')).toHaveCount(2);

        const entry21 = page.locator('#world_popup_entries_list .world_entry[uid="21"]');
        await entry21.locator('button.inline-drawer-toggle').click();
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 21');
        await expect(page.locator('#world_popup_editor_title')).toHaveText('Untitled entry');
        const keyInput21 = host.locator('textarea.keyprimarytextpole[name="key"]');
        await keyInput21.fill('harbour-lantern');
        await keyInput21.dispatchEvent('change');
        await expect(page.locator('#world_popup_editor_title')).toHaveText('harbour-lantern');
        await expect(entry21.locator('textarea[name="comment"]')).toHaveAttribute('placeholder', 'harbour-lantern');
        expect(Math.abs((await scroller.evaluate(node => node.scrollTop)) - beforeScrollTop)).toBeLessThanOrEqual(1);

        // Closing the desktop editor keeps scroll position and clears selection.
        await page.locator('#world_popup_editor_close').click();
        await expect(page.locator('#world_popup_entries_list .world_entry.world_entry_selected')).toHaveCount(0);
        expect(Math.abs((await scroller.evaluate(node => node.scrollTop)) - beforeScrollTop)).toBeLessThanOrEqual(1);

        // Re-open entry #20, open Advanced entry settings, and switch back to #22 via entry tabs.
        await editButton20.click();
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 20');
        await host.locator('.neconyan-entry-advanced summary').click();
        await expect(host.locator('.neconyan-entry-advanced')).toHaveAttribute('open');
        await expect(entryTabs.locator('[role="tab"]')).toHaveCount(3);

        const geom900 = await measureDesktopStickyGeometry(page);
        expect(geom900.tabsRect.height).toBeGreaterThanOrEqual(44);

        await entryTabs.locator('[role="tab"][data-uid="22"]').click();
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 22');
        expect(Math.abs((await scroller.evaluate(node => node.scrollTop)) - beforeScrollTop)).toBeLessThanOrEqual(1);

        // Verify sticky pane bounds and un-squashed tabs across 1280x720 and short 1280x520 viewports.
        for (const [width, height, minPaneHeight] of [[1280, 720, 300], [1280, 520, 200]]) {
            await page.setViewportSize({ width, height });
            await scroller.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const geom = await measureDesktopStickyGeometry(page);
            expect(geom.paneRect.top).toBeGreaterThanOrEqual(geom.scrollerRect.top - 1);
            expect(geom.paneRect.bottom).toBeLessThanOrEqual(geom.scrollerRect.bottom + 1);
            expect(geom.headerRect.top).toBeGreaterThanOrEqual(geom.scrollerRect.top - 1);
            expect(geom.tabsRect.height).toBeGreaterThanOrEqual(44);
            expect(geom.paneRect.height).toBeGreaterThanOrEqual(minPaneHeight);
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        await scrollEntryToCenter(page, 20);
        await editButton20.click();
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 20');

        // Same-page explicit jump (selectWorldInfoEntry(0, { scrollList: true })) reveals entry #0.
        await page.evaluate(async () => {
            const { selectWorldInfoEntry } = await import('/scripts/world-info.js');
            return selectWorldInfoEntry(0, { scrollList: true });
        });
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 0');
        await expect(page.locator('#world_popup_entries_list .world_entry[uid="0"]')).toBeInViewport();

        // Scroll back to entry #20 to test Focus mode and Popout mode.
        await scrollEntryToCenter(page, 20);
        await editButton20.click();
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 20');

        const focusButton = page.locator('.neco-lore-focus-button');
        const entriesColumn = page.locator('#world_popup_entries_column');
        const editorPane = page.locator('#world_popup_editor_pane');
        await focusButton.click();
        await expect(entriesColumn).toBeHidden();
        await expect(editorPane).not.toHaveCSS('position', 'sticky');

        await page.locator('#world_popup_editor_close').click();
        await expect(entriesColumn).toBeVisible();
        await expect(editorPane).toHaveCSS('position', 'sticky');

        await editButton20.click();
        await expect(entriesColumn).toBeHidden();
        await expect(editorPane).not.toHaveCSS('position', 'sticky');

        await focusButton.click();
        await expect(entriesColumn).toBeVisible();
        await expect(editorPane).toHaveCSS('position', 'sticky');

        // Popout mode moves pane to document.body (position: fixed), supports scrollList jump, and docks back cleanly.
        const popoutButton = page.locator('#world_popup_editor_popout');
        await popoutButton.click();
        expect(await editorPane.evaluate(node => node.parentElement === document.body)).toBe(true);
        await expect(editorPane).toHaveCSS('position', 'fixed');

        await page.evaluate(async () => {
            const { selectWorldInfoEntry } = await import('/scripts/world-info.js');
            return selectWorldInfoEntry(0, { scrollList: true });
        });
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 0');
        await expect(page.locator('#world_popup_entries_list .world_entry[uid="0"]')).toBeInViewport();

        await popoutButton.click();
        expect(await editorPane.evaluate(node => node.parentElement?.id)).toBe('world_popup_workspace');
        await expect(editorPane).toHaveCSS('position', 'sticky');

        // Cross-page fallback with WI_PerPage: 10.
        const sizeSelect = page.locator('#world_info_pagination select');
        await sizeSelect.selectOption('10');
        await expect(page.locator('#world_popup_entries_list .world_entry')).toHaveCount(10);

        await page.evaluate(async () => {
            const { selectWorldInfoEntry } = await import('/scripts/world-info.js');
            return selectWorldInfoEntry(15, { scrollList: true });
        });
        await expect(page.locator('#world_info_pagination .paginationjs-nav')).toHaveText('11-20 .. 25');
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 15');

        // Collapsed-folder fallback expands the folder and reveals the hidden entry.
        const entry15 = page.locator('#world_popup_entries_list .world_entry[uid="15"]');
        await entry15.locator('button[aria-label="Folder"]').click();
        const folderPopup = page.locator('dialog.popup:visible');
        await folderPopup.locator('input.text_pole').fill('Harbour');
        await folderPopup.getByRole('button', { name: 'Move entries' }).click();

        const harbourHeading = page.locator('#world_popup_entries_list .neco-entry-folder-heading[data-folder="Harbour"]');
        await expect(harbourHeading).toBeVisible();
        await harbourHeading.locator('button').first().click();
        await expect(entry15).toHaveClass(/neco-entry-folder-hidden/);
        await expect(entry15).toBeHidden();

        await page.evaluate(async () => {
            const { selectWorldInfoEntry } = await import('/scripts/world-info.js');
            return selectWorldInfoEntry(15, { scrollList: true });
        });
        await expect(page.locator('#world_popup_entries_list .neco-entry-folder-heading[data-folder="Harbour"] button').first()).toHaveAttribute('aria-expanded', 'true');
        await expect(entry15).toBeVisible();
        await expect(entry15).not.toHaveClass(/neco-entry-folder-hidden/);
        await expect(page.locator('#world_popup_editor_uid')).toHaveText('UID 15');

        expect(app.provider.calls).toHaveLength(0);
    });

    runner(`Lorebook phone inline drawer preserves scroll position (${browserType})`, async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openSeededBook(app, { phone: true });

        const { scroller, entry: entry20, scrollTop: beforeScrollTop } = await scrollEntryToCenter(page, 20);
        expect(beforeScrollTop).toBeGreaterThan(500);

        await entry20.locator('button.inline-drawer-toggle').tap();
        await expect.poll(
            () => entry20.locator('.inline-drawer-content').evaluate(el => !el.style.height && getComputedStyle(el).display !== 'none'),
            { timeout: 15000 },
        ).toBe(true);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

        const afterScrollTop = await scroller.evaluate(node => node.scrollTop);
        expect(Math.abs(afterScrollTop - beforeScrollTop)).toBeLessThanOrEqual(1);
        await expect(entry20.locator('textarea[name="content"]')).toBeVisible();
        await expect(page.locator('#world_popup_editor_pane')).toBeHidden();
        expect(app.provider.calls).toHaveLength(0);
    });
}
