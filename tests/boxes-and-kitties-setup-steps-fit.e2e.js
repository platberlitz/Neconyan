/* global document, getComputedStyle, innerWidth */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';

// Setup's row of six steps on a phone: every label stays clear of its pill's edges without the pills changing height or
// shape, at 393px and on a narrow 360px screen.

test('every Setup step label fits inside its pill on a phone', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    for (const [width, height, clear] of [[393, 852, 3.5], [360, 740, 0.5]]) {
        await page.setViewportSize({ width, height });
        await settle(page);
        await screenshot(page, info, `phone-setup-steps-${width}`);
        const steps = await page.evaluate(root => [...document.querySelectorAll(`${root} .bk-wizard-step`)].map(node => {
            const pill = node.getBoundingClientRect();
            const label = node.querySelector('.bk-wizard-label');
            const range = document.createRange();
            range.selectNodeContents(label);
            const text = range.getBoundingClientRect();
            const style = getComputedStyle(node);
            return {
                name: label.textContent, start: text.left - pill.left, end: pill.right - text.right, height: pill.height,
                lines: range.getClientRects().length, radius: style.borderTopLeftRadius, inside: pill.left >= 0 && pill.right <= innerWidth,
                clipped: label.scrollWidth > label.clientWidth + 1 || node.scrollWidth > node.clientWidth + 1,
            };
        }), ROOT);
        info.annotations.push({ type: `steps-${width}`, description: JSON.stringify(steps) });
        if (process.env.BK_FIT_LOG) console.log(width, JSON.stringify(steps));
        expect(steps).toHaveLength(6);
        for (const step of steps) {
            expect(Math.min(step.start, step.end), `${step.name} at ${width}px`).toBeGreaterThanOrEqual(clear);
            expect(step, `${step.name} at ${width}px`).toMatchObject({ inside: true, clipped: false, radius: '999px' });
            // Two lines of label under the number, as before the fit was loosened.
            expect(step.height).toBeCloseTo(59.3, 0);
        }
        expect(await layoutProblems(page)).toEqual([]);
    }
});
