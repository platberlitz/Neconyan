/* global document, window */
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { gunzipSync } from 'node:zlib';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 393, height: 852 };

/** Opens the app with its saves answered here, so a run never changes the server's settings. */
async function openApp(page, { power = {} } = {}) {
    expect(process.env.NECONYAN_TEST_BASE_URL, 'Use an explicit disposable preview').toBeTruthy();
    expect(process.env.NECONYAN_RELEASE_TEST_DISPOSABLE, 'Set NECONYAN_RELEASE_TEST_DISPOSABLE=1 for an explicitly disposable server').toBe('1');
    await page.route('**/api/settings/save', async route => {
        let bytes = route.request().postDataBuffer();
        if (route.request().headers()['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
        const settings = JSON.parse(bytes.toString());
        await route.fulfill({ json: { result: 'ok', version: Number(settings._version || 0) + 1, settingsRevision: Number(settings._settingsRevision || 0) + 1 } });
    });
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (typeof body.settings !== 'string') return route.fulfill({ response, json: body });
        const settings = JSON.parse(body.settings);
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanWorkspaceRailCollapsed.v1': 'false', 'NeconyanSimpleMode.v1': 'off', 'NeconyanTutorialStatus.v1': 'skipped' };
        settings.power_user = { ...settings.power_user, movingUI: true, movingUIState: {}, phone_sidebar_side: 'left', ...power };
        await route.fulfill({ response, json: { ...body, settings: JSON.stringify(settings) } });
    });
    await page.goto('/');
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready') && document.querySelector('.neco-page-menu'));
    await page.evaluate(() => window.NeconyanShell.closeWorkspace());
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard, #neconyan-tour-coachmark { display: none !important; }' });
}

const box = (page, selector) => page.evaluate(selector => {
    const { left, top, width, height } = document.querySelector(selector).getBoundingClientRect();
    return [left, top, width, height].map(Math.round);
}, selector);
const openScratchpad = page => page.evaluate(async () => {
    await (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' });
});
const openNotes = page => page.evaluate(async () => {
    await (await import('/scripts/notebooks/notes-app.js')).openNotes();
});
async function choose(page, root, action) {
    await page.locator(`${root} .neco-window-menu-button`).first().click();
    await page.locator(`.neco-window-menu [data-window-action="${action}"]`).click();
}
async function drag(page, selector, x, y, { escape = false } = {}) {
    const from = await page.locator(selector).first().boundingBox();
    await page.mouse.move(from.x + 90, from.y + 12);
    await page.mouse.down();
    await page.mouse.move(from.x + 110, from.y + 40, { steps: 3 });
    await page.mouse.move(x, y, { steps: 6 });
    if (escape) await page.keyboard.press('Escape');
    await page.mouse.up();
}

test.describe('on a computer', () => {
    test.use({ viewport: DESKTOP });

    test('nothing moves until the user moves it', async ({ page }) => {
        await openApp(page);
        expect(await box(page, '#neconyan-workspace-rail')).toEqual([0, 0, 244, 900]);
        const [left, , width] = await box(page, '#sheld');
        expect([left, width]).toEqual([244, 1036]);
        await openScratchpad(page);
        expect((await box(page, '#neconyan-scratchpad')).filter((_, index) => index !== 1 && index !== 3)).toEqual([860, 420]);
        await expect(page.locator('body')).not.toHaveClass(/neco-docks-on/);
    });

    test('Companions docks, collapses and shares a side', async ({ page }) => {
        await openApp(page);
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel());
        const panel = '#ica--tracker-panel';
        await expect.poll(async () => (await box(page, panel))[0]).toBe(860);
        await choose(page, panel, 'left');
        await expect.poll(async () => (await box(page, panel))[0]).toBe(244);
        expect((await box(page, '#sheld'))[0]).toBe(664);
        await choose(page, panel, 'collapse');
        await expect.poll(async () => (await box(page, '#sheld'))[0]).toBe(288);
        await page.locator('.neco-dock-strip').click();
        await openScratchpad(page);
        await choose(page, '#neconyan-scratchpad', 'left');
        await expect.poll(async () => (await box(page, '#neconyan-scratchpad'))[0]).toBe(244);
        const [, top, , height] = await box(page, panel);
        expect((await box(page, '#neconyan-scratchpad'))[1]).toBeGreaterThanOrEqual(top + height);
        expect((await box(page, '#sheld'))[0]).toBe(664);
    });

    test('a docked Agents page stacks its filters and keeps its cards whole', async ({ page }) => {
        await openApp(page);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(page.locator('#ica--settings .ica--manage-nav')).toBeVisible();
        await choose(page, '#left-nav-panel', 'left');
        await expect.poll(async () => (await box(page, '#left-nav-panel'))[2]).toBe(480);
        const nav = await box(page, '#ica--settings .ica--manage-nav');
        const list = await box(page, '#ica--settings .ica--manage-content');
        expect(list[1]).toBeGreaterThanOrEqual(nav[1] + nav[3]);
        expect(list[2]).toBeGreaterThan(350);
        expect(list[0] + list[2]).toBeLessThanOrEqual(724);
    });

    test('the sidebar moves to the right and resizes by pointer and keyboard', async ({ page }) => {
        await openApp(page);
        await choose(page, '#neconyan-workspace-rail', 'right');
        expect(await box(page, '#neconyan-workspace-rail')).toEqual([1036, 0, 244, 900]);
        expect((await box(page, '#sheld'))[0]).toBe(0);
        const handle = page.locator('#neconyan-sidebar-resizer');
        await handle.focus();
        await page.keyboard.press('ArrowLeft');
        expect((await box(page, '#neconyan-workspace-rail'))[2]).toBe(276);
        const at = await handle.boundingBox();
        await page.mouse.move(at.x + 2, 500);
        await page.mouse.down();
        await page.mouse.move(at.x - 48, 500, { steps: 4 });
        await page.mouse.up();
        expect((await box(page, '#neconyan-workspace-rail'))[2]).toBe(326);
        await choose(page, '#neconyan-workspace-rail', 'reset');
        expect(await box(page, '#neconyan-workspace-rail')).toEqual([0, 0, 244, 900]);
    });

    test('a docked window follows the pointer while it is dragged', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        await choose(page, '.scratchpad-app', 'left');
        const [left, top] = await box(page, '.scratchpad-app');
        await page.mouse.move(left + 90, top + 14);
        await page.mouse.down();
        await page.mouse.move(left + 290, top + 114, { steps: 8 });
        expect((await box(page, '.scratchpad-app')).slice(0, 2)).toEqual([left + 200, top + 100]);
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect((await box(page, '.scratchpad-app')).slice(0, 2)).toEqual([left, top]);
    });

    test('the chosen side has the accent fill in Arrange windows', async ({ page }) => {
        await openApp(page);
        await choose(page, '#neconyan-workspace-rail', 'arrange');
        await expect(page.locator('.neco-arrange-button.is-accent')).toBeVisible();
        const colours = await page.evaluate(() => {
            const colour = selector => window.getComputedStyle(document.querySelector(selector)).backgroundColor;
            return [colour('.neco-arrange-sides [aria-pressed="true"]'), colour('.neco-arrange-button.is-accent')];
        });
        expect(colours[0]).toBe(colours[1]);
    });

    test('a narrow docked Notebooks keeps its header buttons whole', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        await choose(page, '.scratchpad-app', 'left');
        await openNotes(page);
        await choose(page, '#neconyan-notes', 'right');
        const clipped = await page.evaluate(() => [...document.querySelectorAll('.notes-header > button')]
            .filter(button => button.getClientRects().length && button.scrollWidth > button.clientWidth + 1)
            .map(button => button.className));
        expect(clipped).toEqual([]);
        await expect(page.locator('.notes-header').getByRole('button', { name: 'Back to chat' })).toBeVisible();
    });

    test('the game table stays clear of a sidebar on the right', async ({ page }) => {
        await openApp(page);
        await choose(page, '#neconyan-workspace-rail', 'right');
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator('#bk-root')).toBeVisible();
        await page.evaluate(() => document.body.classList.add('bk-at-table'));
        const [left, , width] = await box(page, '#bk-root');
        expect([left, width]).toEqual([0, 1036]);
    });

    test('windows share a side, collapse to a strip and never cover the chat', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        await choose(page, '#neconyan-scratchpad', 'left');
        expect((await box(page, '#neconyan-scratchpad'))[0]).toBe(244);
        expect((await box(page, '#sheld'))[0]).toBe(664);

        await openNotes(page);
        await choose(page, '#neconyan-notes', 'left');
        const [pad, notes, chat] = [await box(page, '#neconyan-scratchpad'), await box(page, '#neconyan-notes'), await box(page, '#sheld')];
        expect(notes[0]).toBe(pad[0]);
        const [upper, lower] = [pad, notes].sort((a, b) => a[1] - b[1]);
        expect(lower[1]).toBeGreaterThanOrEqual(upper[1] + upper[3]);
        expect(chat[0]).toBeGreaterThanOrEqual(pad[0] + pad[2]);
        expect(chat[2]).toBeGreaterThanOrEqual(360);

        await page.setViewportSize({ width: 1280, height: 480 });
        await expect(page.locator('.neco-dock-tabs [role="tab"]')).toHaveCount(2);
        await page.setViewportSize(DESKTOP);
        await expect(page.locator('.neco-dock-divider')).toHaveCount(1);

        await choose(page, '#neconyan-notes', 'collapse');
        await expect(page.locator('.neco-dock-strip')).toHaveCount(1);
        expect((await box(page, '.neco-dock-strip'))[2]).toBe(44);
        await page.locator('.neco-dock-strip').click();
        await expect(page.locator('.neco-dock-strip')).toHaveCount(0);
    });

    test('a header drag docks, floats or cancels', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        const header = '#neconyan-scratchpad .scratchpad-header';
        const before = await box(page, '#neconyan-scratchpad');
        await drag(page, header, 300, 400, { escape: true });
        expect(await box(page, '#neconyan-scratchpad')).toEqual(before);
        await drag(page, header, 300, 400);
        await expect(page.locator('#neconyan-scratchpad')).toHaveAttribute('data-neco-dock', 'left');
        await drag(page, header, 780, 200);
        await expect(page.locator('#neconyan-scratchpad')).toHaveAttribute('data-neco-dock', 'float');
        expect((await box(page, '#sheld'))[0]).toBe(244);
    });

    test('resetting puts everything back and Undo restores it', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        await choose(page, '#neconyan-scratchpad', 'left');
        await choose(page, '#neconyan-workspace-rail', 'arrange');
        await page.locator('.neco-arrange').getByRole('button', { name: 'Reset layout' }).click();
        await expect.poll(async () => (await box(page, '#neconyan-scratchpad'))[0]).toBe(860);
        await page.locator('.neco-layout-notice button').click();
        await expect.poll(async () => (await box(page, '#neconyan-scratchpad'))[0]).toBe(244);
    });

    test('a full page docks beside the chat', async ({ page }) => {
        await openApp(page);
        await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
        await choose(page, '#user-settings-block', 'right');
        const [left, , width] = await box(page, '#user-settings-block');
        expect([left, width]).toEqual([800, 480]);
        const chat = await box(page, '#sheld');
        expect(chat[0] + chat[2]).toBe(800);
        expect(await page.locator('#sheld').evaluate(element => window.getComputedStyle(element).contentVisibility)).toBe('visible');
        const details = await box(page, '#user-settings-block .sb-settings-detail');
        expect(details[2]).toBeGreaterThan(380);
        expect(details[0] + details[2]).toBeLessThanOrEqual(1280);
        const gapBelowTabs = () => page.evaluate(() => {
            const tabs = document.querySelector('#user-settings-block .sb-settings-tabs-nav').getBoundingClientRect();
            const content = document.querySelector('#user-settings-block .sb-settings-detail').getBoundingClientRect();
            return content.top - tabs.bottom;
        });
        expect(await gapBelowTabs()).toBeGreaterThanOrEqual(0);
        await page.locator('#user-settings-block .sb-settings-detail').evaluate(element => element.scrollIntoView({ block: 'end' }));
        expect(await gapBelowTabs()).toBeGreaterThanOrEqual(0);
        await choose(page, '#user-settings-block', 'reset');
        expect((await box(page, '#user-settings-block'))[2]).toBe(1036);
    });

    test('Characters docks from its own menu, pinned or not', async ({ page }) => {
        await openApp(page);
        await page.evaluate(() => window.NeconyanShell.openTab('characters', 'characters'));
        await choose(page, '#right-nav-panel', 'left');
        expect((await box(page, '#right-nav-panel')).filter((_, index) => index !== 1 && index !== 3)).toEqual([244, 480]);
        expect((await box(page, '#sheld'))[0]).toBe(724);
        await choose(page, '#right-nav-panel', 'reset');
        expect((await box(page, '#right-nav-panel'))[2]).toBe(1036);
        await page.locator('#sb_character_dock_toggle').click();
        await expect.poll(async () => (await box(page, '#right-nav-panel'))[2]).toBe(400);
        await choose(page, '#right-nav-panel', 'left');
        expect((await box(page, '#right-nav-panel'))[0]).toBe(244);
        const chat = await box(page, '#sheld');
        expect([chat[0], chat[0] + chat[2]]).toEqual([724, 1280]);
        await choose(page, '#right-nav-panel', 'reset');
        expect((await box(page, '#right-nav-panel'))[2]).toBe(400);
    });

    test('a saved layout and an older free position both load', async ({ page }) => {
        await openApp(page, { power: { movingUIState: {
            'neconyan-workspace-rail': { dock: 'right', size: 300 },
            floatingPrompt: { top: 120, left: 200, right: 500, bottom: 200, margin: 'unset', width: 500, height: 500 },
        }, movingUIViewport: null } });
        expect(await box(page, '#neconyan-workspace-rail')).toEqual([980, 0, 300, 900]);
        await expect(page.locator('#floatingPrompt')).not.toHaveAttribute('data-neco-dock');
    });
});

test.describe('on a phone', () => {
    test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

    test('windows have no menu for moving them', async ({ page }) => {
        await openApp(page);
        await openScratchpad(page);
        await expect(page.locator('.scratchpad-app')).toBeVisible();
        await expect(page.locator('.scratchpad-app .neco-window-menu-button')).toBeHidden();
    });

    for (const side of ['left', 'right']) {
        test(`the sidebar opens from the ${side}`, async ({ page }) => {
            await openApp(page, { power: { phone_sidebar_side: side } });
            const menu = await box(page, '#sb-hamburger');
            expect(menu[0] + menu[2] / 2 > PHONE.width / 2).toBe(side === 'right');
            await page.locator('#sb-hamburger').tap();
            await expect(page.locator('body')).toHaveClass(/neconyan-rail-drawer-open/);
            const [left, , width] = await box(page, '#neconyan-workspace-rail');
            expect(side === 'right' ? left + width : left).toBe(side === 'right' ? PHONE.width : 0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(PHONE.width);
        });
    }
});
