/* global document, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(300000);

/** Presses a switch and returns how far it strayed on screen in any painted frame of the next 1.5 s. */
async function pressAndMeasure(page, selector, phone) {
    const control = page.locator(selector);
    await control.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(500);
    await page.evaluate(selector => {
        const node = document.querySelector(selector);
        const start = node.getBoundingClientRect().top;
        const channel = new MessageChannel();
        let pressedAt = 0;
        let strayed = 0;
        node.addEventListener('click', () => { pressedAt = performance.now(); }, { once: true, capture: true });
        window.strayed = new Promise(resolve => {
            channel.port1.onmessage = () => {
                strayed = Math.max(strayed, Math.abs(node.getBoundingClientRect().top - start));
                if (pressedAt && performance.now() - pressedAt > 1500) return resolve(strayed);
                requestAnimationFrame(() => channel.port2.postMessage(0));
            };
            requestAnimationFrame(() => channel.port2.postMessage(0));
        });
    }, selector);
    const before = await control.isChecked();
    await (phone ? control.tap() : control.click());
    const strayed = await page.evaluate(() => window.strayed);
    await expect(control).toBeChecked({ checked: !before });
    return strayed;
}

for (const phone of [true, false]) {
    test(`${phone ? 'phone' : 'desktop'}: a switch that changes the page above it stays under the pointer`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard { display: none !important; }' });
        // The Compact Mode card rises 1px under the pointer by design. Without that, only scrolling and layout can move it.
        await page.addStyleTag({ content: '.sb-compact-mode-option { transform: none !important; }' });
        const unfoldAround = selector => page.locator(selector).evaluate(node => {
            for (let drawer = node.closest('.inline-drawer'); drawer; drawer = drawer.parentElement.closest('.inline-drawer')) {
                const content = drawer.querySelector('.inline-drawer-content');
                if (window.getComputedStyle(content).display === 'none') drawer.querySelector('.inline-drawer-toggle').click();
            }
        });

        await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
        const invitation = page.getByRole('button', { name: 'Not now', exact: true });
        if (await invitation.isVisible()) await invitation.click();
        await page.getByRole('tab', { name: 'Parameters', exact: false }).first().click();
        const reasoning = '#openai_show_thoughts';
        await unfoldAround(reasoning);
        await expect(page.locator(reasoning)).toBeVisible();
        for (const turn of ['first press', 'second press']) {
            expect(await pressAndMeasure(page, reasoning, phone), `reasoning, ${turn}`).toBeLessThanOrEqual(1);
        }

        await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
        await page.locator('.sb-settings-tab-btn[data-tab="layout"]').filter({ visible: true }).first().click();
        const compact = phone ? '#sb-mobile-compact-mode-input' : '#sb-desktop-compact-mode-input';
        await unfoldAround(compact);
        await expect(page.locator(compact)).toBeVisible();
        for (const turn of ['on', 'off']) {
            expect(await pressAndMeasure(page, compact, phone), `Compact Mode ${turn}`).toBeLessThanOrEqual(1);
        }
    });
}
