/* global document, window, requestAnimationFrame, MutationObserver */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(300000);

for (const phone of [true, false]) {
    test(`${phone ? 'phone' : 'desktop'}: the regex list stays where it is when a script is turned on or off`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            settings.extension_settings.regex = Array.from({ length: 25 }, (_, index) => ({
                id: `rule-${index}`, scriptName: `Rule ${index}`, findRegex: `/zz${index}/g`, replaceString: '', trimStrings: [],
                placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0,
                minDepth: null, maxDepth: null,
            }));
        } });
        const page = await account.open({ workspace: false });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard { display: none !important; }' });
        await page.evaluate(() => window.NeconyanShell.openIncludedTool('regex'));
        const row = page.locator('#saved_regex_scripts [id="rule-20"]');
        await expect(row).toBeAttached();
        await row.evaluate(node => {
            for (let drawer = node.closest('.inline-drawer'); drawer; drawer = drawer.parentElement.closest('.inline-drawer')) {
                const content = drawer.querySelector('.inline-drawer-content');
                if (window.getComputedStyle(content).display === 'none') drawer.querySelector('.inline-drawer-toggle').click();
            }
        });
        await expect(row).toBeVisible();
        await page.waitForTimeout(1000);
        await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(500);

        // Anything on the page may ask for its layout as soon as the list changes. A half-drawn list then cuts the scroll short.
        await page.evaluate(() => {
            const list = document.querySelector('#saved_regex_scripts');
            new MutationObserver(() => list.closest('.sb-shell-panel-scroller').scrollTop).observe(list, { childList: true });
        });

        for (const disabled of [true, false]) {
            const top = await row.evaluate(node => node.getBoundingClientRect().top);
            await page.evaluate(() => {
                const first = document.getElementById('rule-20');
                const channel = new MessageChannel();
                const tops = [];
                let redrawnAt = 0;
                window.ruleTops = new Promise(resolve => {
                    channel.port1.onmessage = () => {
                        const now = document.getElementById('rule-20');
                        if (now !== first && !redrawnAt) redrawnAt = performance.now();
                        tops.push(now ? now.getBoundingClientRect().top : null);
                        if (redrawnAt && performance.now() - redrawnAt > 1200) return resolve(tops);
                        requestAnimationFrame(() => channel.port2.postMessage(0));
                    };
                    requestAnimationFrame(() => channel.port2.postMessage(0));
                });
            });
            const control = row.locator('label.checkbox');
            await (phone ? control.tap() : control.click());
            const tops = await page.evaluate(() => window.ruleTops);
            expect(tops).not.toContain(null);
            expect(Math.max(...tops.map(value => Math.abs(value - top)))).toBeLessThanOrEqual(1);
            await expect(row.locator('.disable_regex')).toBeChecked({ checked: disabled });
        }
    });
}
