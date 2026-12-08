/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari } from './ios-safari-emulation.js';

/**
 * Full screen is an icon button to the right of the Sessions tab. It covers the whole screen,
 * hides the Scratchpad header and gives the messages the room the header used, without moving
 * the chat underneath or changing the saved layout.
 */
const TOGGLE = '.scratchpad-fullscreen-toggle';

function measureScratchpad() {
    const root = document.getElementById('neconyan-scratchpad');
    const rect = (element) => {
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
    };
    const lines = [...root.querySelectorAll('[role=tab]')].map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab.querySelector('span') ?? tab);
        return new Set([...range.getClientRects()].map(item => Math.round(item.top))).size;
    });
    return {
        root: rect(root),
        header: rect(root.querySelector('.scratchpad-header')),
        toggle: rect(root.querySelector('.scratchpad-fullscreen-toggle')),
        lastTab: rect(root.querySelector('[role=tablist]').lastElementChild),
        messages: rect(root.querySelector('.scratchpad-messages')),
        tablistRoles: [...root.querySelector('[role=tablist]').children].map(child => child.getAttribute('role')),
        lines,
        pressed: root.querySelector('.scratchpad-fullscreen-toggle').getAttribute('aria-pressed'),
        label: root.querySelector('.scratchpad-fullscreen-toggle').getAttribute('aria-label'),
        layoutButtonHidden: root.querySelector('.scratchpad-layout-toggle').hidden,
        beside: document.body.classList.contains('neconyan-scratchpad-beside'),
        sheldInert: document.getElementById('sheld').inert,
        sheldRight: getComputedStyle(document.getElementById('sheld')).right,
    };
}

function measureAccentFill() {
    const toggle = document.querySelector('.scratchpad-fullscreen-toggle');
    const tab = document.querySelector('.scratchpad-tab[aria-selected="true"]');
    const toggleStyle = getComputedStyle(toggle);
    const tabStyle = getComputedStyle(tab);
    return {
        matchesTab: toggleStyle.backgroundColor === tabStyle.backgroundColor && toggleStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
        inkMatchesTab: getComputedStyle(toggle.querySelector('i')).color === tabStyle.color,
    };
}

async function openScratchpad(page) {
    await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
    await expect(page.locator('.scratchpad-composer')).toBeEnabled();
}

for (const phone of [false, true]) {
    test(`Scratchpad full screen covers the screen on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(300000);
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {} });
        if (phone) await installIPhoneSafari(account.context, { standalone: true });
        const page = await account.open();
        await openScratchpad(page);
        const viewport = page.viewportSize();
        const toggle = page.locator(TOGGLE);
        await expect(toggle).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-label', 'Full screen');
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        // The button sits after the Sessions tab, outside the tab list, and is a square.
        const before = await page.evaluate(measureScratchpad);
        expect(before.tablistRoles).toEqual(['tab', 'tab', 'tab']);
        expect(before.lines).toEqual([1, 1, 1]);
        expect(before.toggle.x).toBeGreaterThanOrEqual(before.lastTab.x + before.lastTab.width);
        expect(before.root.x + before.root.width - (before.toggle.x + before.toggle.width)).toBeLessThanOrEqual(20);
        expect(Math.abs(before.toggle.width - before.toggle.height)).toBeLessThan(1);
        expect(Math.min(before.toggle.width, before.toggle.height)).toBeGreaterThanOrEqual(phone ? 44 : 36);
        expect(before.pressed).toBe('false');

        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await expect(toggle).toHaveAttribute('aria-label', phone ? 'Exit full screen' : 'Exit full screen (Escape)');
        const fullscreen = await page.evaluate(measureScratchpad);
        // The pressed button is a solid accent button, like the selected tab.
        await expect(toggle).toHaveClass(/menu_button_primary/);
        expect(await page.evaluate(measureAccentFill)).toEqual({ matchesTab: true, inkMatchesTab: true });
        // Edge to edge, header gone, and the messages take the header's room.
        expect(fullscreen.root).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
        expect(fullscreen.header.height).toBe(0);
        expect(fullscreen.messages.y).toBeLessThan(before.messages.y);
        expect(fullscreen.messages.height).toBeGreaterThan(before.messages.height);
        expect(fullscreen.messages.width).toBeGreaterThanOrEqual(before.messages.width);
        expect(fullscreen.lines).toEqual([1, 1, 1]);
        expect(fullscreen.layoutButtonHidden).toBe(true);
        // The chat underneath keeps its place and is not interactive.
        expect(fullscreen.beside).toBe(false);
        expect(fullscreen.sheldInert).toBe(true);
        expect(fullscreen.sheldRight).toBe('0px');
        const z = await page.locator('#neconyan-scratchpad').evaluate(root => getComputedStyle(root).zIndex);
        expect(Number(z)).toBeGreaterThanOrEqual(4000);

        // Escape in a menu closes the menu only.
        await page.locator('.scratchpad-compose-row .scratchpad-plus').click();
        await expect(page.locator('#scratchpad-compose-menu')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('#scratchpad-compose-menu')).toBeHidden();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');

        if (!phone) {
            // Escape with the plus button focused and its menu shut leaves full screen too.
            await expect(page.locator('.scratchpad-compose-row .scratchpad-plus')).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(toggle).toHaveAttribute('aria-pressed', 'false');
            await expect(toggle).toBeFocused();

            // From the message box as well.
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-pressed', 'true');
            await page.locator('.scratchpad-composer').focus();
            await page.keyboard.press('Escape');
            await expect(toggle).toHaveAttribute('aria-pressed', 'false');
            await expect(toggle).toBeFocused();
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        }
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await expect(toggle).toHaveAttribute('aria-label', 'Full screen');
        const after = await page.evaluate(measureScratchpad);
        expect(after.root).toEqual(before.root);
        expect(after.messages).toEqual(before.messages);
        expect(after.header).toEqual(before.header);
        expect(after.beside).toBe(before.beside);
        expect(after.sheldInert).toBe(before.sheldInert);
        expect(after.sheldRight).toBe(before.sheldRight);

        // Full screen lasts for one opening: closing and reopening starts beside the chat again.
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).hideScratchpad());
        await expect(page.locator('#neconyan-scratchpad')).toBeHidden();
        await openScratchpad(page);
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        expect((await page.evaluate(measureScratchpad)).root).toEqual(before.root);
    });
}

const SHELL_STYLES = ['windows-aero', 'windows-xp', 'windows-98', 'clean-minimal', 'macos-minimal', 'cozy-warm', 'hypr-glow', 'slate-flat', 'starlight-conservatory', 'sunken-reef'];

test('The pressed Scratchpad full screen button keeps the accent fill in every non-Calico Shell Style', async ({ app }) => {
    test.setTimeout(300000);
    const account = await app.account({ phone: false });
    const page = await account.open();
    await openScratchpad(page);
    const toggle = page.locator(TOGGLE);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    try {
        for (const style of SHELL_STYLES) {
            await page.evaluate(id => document.querySelector(`[data-sb-theme-option="${id}"]`).click(), style);
            await expect(page.locator('html')).toHaveAttribute('data-sb-theme', style);
            await expect.poll(() => page.evaluate(measureAccentFill), { message: style }).toEqual({ matchesTab: true, inkMatchesTab: true });
        }
    } finally {
        await page.evaluate(() => document.querySelector('[data-sb-theme-option="calico"]').click());
        await page.waitForTimeout(2500);
    }
});
