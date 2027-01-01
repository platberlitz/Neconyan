/* global document, window */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

test.setTimeout(120000);

const PHONE_CONTEXT = {
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
};

const DESKTOP_CONTEXT = {
    viewport: { width: 1280, height: 900 },
    isMobile: false,
    hasTouch: false,
    serviceWorkers: 'block',
};

async function openReadyHome(page) {
    await isolateSettingsSaves(page, settings => {
        settings.firstRun = false;
        settings.accountStorage = {
            ...settings.accountStorage,
            'NeconyanTutorialStatus.v1': 'skipped',
        };
    });
    await page.goto('/');
    const shortcut = page.locator('#sb-shortcut-right[data-sb-universal-search-trigger="true"]');
    await expect(shortcut).toBeVisible({ timeout: 60000 });
    await expect(page.locator('.neconyan-home-booting')).toHaveCount(0, { timeout: 60000 });
    await page.evaluate(() => {
        document.querySelector('#neconyan-tour-coachmark [data-tour-coach-skip]')?.click();
        for (const id of ['nn-update-toast', 'toast-container']) {
            const element = document.getElementById(id);
            if (element) element.style.display = 'none';
        }
    });
    return {
        shortcut,
        row: page.locator('#sb-topbar-search-row'),
        input: page.locator('#sb-universal-search-input'),
    };
}

// debounceAction() reads performance.now(); controlling only that clock during
// the rapid pair makes the <140 ms reopen deterministic regardless of CI speed.
async function installDebounceClock(page) {
    await page.evaluate(() => {
        const origNow = performance.now.bind(performance);
        let nowMs = Math.ceil(origNow()) + 1000;
        const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
        Object.defineProperty(performance, 'now', {
            configurable: true,
            writable: true,
            value: () => nowMs,
        });
        window.__sbDebounceClock = {
            advance(ms) {
                nowMs += ms;
                return nowMs;
            },
            restore() {
                if (descriptor) {
                    Object.defineProperty(performance, 'now', descriptor);
                } else {
                    delete performance.now;
                }
                delete window.__sbDebounceClock;
            },
        };
    });
}

async function advanceDebounceClock(page, ms) {
    await page.evaluate(delta => window.__sbDebounceClock?.advance(delta), ms);
}

async function restoreDebounceClock(page) {
    await page.evaluate(() => window.__sbDebounceClock?.restore());
}

async function tapAndHold(page, cdp, locator, holdMs) {
    const box = await locator.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    if (holdMs > 0) await page.waitForTimeout(holdMs);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('phone touch search shortcut', () => {
    test.use(PHONE_CONTEXT);

    test('top bar search stays open and focused after an unhurried phone tap', async ({ page, context }) => {
        const { shortcut, row, input } = await openReadyHome(page);
        const cdp = await context.newCDPSession(page);

        // A finger resting for 400 ms is an ordinary tap on a phone. Search used to
        // close itself (and drop the keyboard) when the click came more than 280 ms
        // after the press that opened it.
        await tapAndHold(page, cdp, shortcut, 400);
        await expect(row).toHaveClass(/\bis-open\b/);
        await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('sb-universal-search-input');
        await page.waitForTimeout(400);
        await expect(row).toHaveClass(/\bis-open\b/);
        await expect(input).toBeFocused();

        await tapAndHold(page, cdp, shortcut, 80);
        await expect(row).not.toHaveClass(/\bis-open\b/);
        await expect(input).not.toBeFocused();

        await tapAndHold(page, cdp, shortcut, 80);
        await expect(row).toHaveClass(/\bis-open\b/);
        await expect(input).toBeFocused();
        expect(await page.evaluate(() => window.getComputedStyle(document.getElementById('sb-topbar-search-row')).display)).not.toBe('none');
    });

    test('top bar search refocuses on rapid reopen inside debounce window and clears pending state', async ({ page, context }) => {
        const { shortcut, row, input } = await openReadyHome(page);
        const cdp = await context.newCDPSession(page);

        await installDebounceClock(page);
        try {
            // Slow tap opens and keeps focus.
            await tapAndHold(page, cdp, shortcut, 400);
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();

            // Close past the 140 ms debounce window, then reopen only 60 ms later on the debounce clock.
            await advanceDebounceClock(page, 200);
            await tapAndHold(page, cdp, shortcut, 80);
            await expect(row).not.toHaveClass(/\bis-open\b/);
            await expect(input).not.toBeFocused();

            await advanceDebounceClock(page, 60);
            await tapAndHold(page, cdp, shortcut, 80);
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();

            // Typing reaches the focused search box immediately.
            await page.keyboard.type('theme');
            await expect(input).toHaveValue('theme');

            // Keyboard Enter fires click without pointerdown; if pre-focus pending state leaked as true,
            // Enter would leave search stuck open instead of closing it.
            await advanceDebounceClock(page, 200);
            await shortcut.focus();
            await page.keyboard.press('Enter');
            await expect(row).not.toHaveClass(/\bis-open\b/);
            await expect(input).not.toBeFocused();

            // Keyboard Enter reopens and focuses search cleanly, and Escape closes it.
            await advanceDebounceClock(page, 200);
            await shortcut.focus();
            await page.keyboard.press('Enter');
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(row).not.toHaveClass(/\bis-open\b/);

            // Cancelled touch clears pending pre-focus so a following keyboard activation closes cleanly.
            const box = await shortcut.boundingBox();
            const x = box.x + box.width / 2;
            const y = box.y + box.height / 2;
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await expect(row).toHaveClass(/\bis-open\b/);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
            await advanceDebounceClock(page, 200);
            await shortcut.focus();
            await page.keyboard.press('Enter');
            await expect(row).not.toHaveClass(/\bis-open\b/);
        } finally {
            await restoreDebounceClock(page);
        }
    });
});

test.describe('desktop mouse and keyboard search shortcut', () => {
    test.use(DESKTOP_CONTEXT);

    test('top bar search handles normal click, rapid reopen, and keyboard toggle on desktop', async ({ page }) => {
        const { shortcut, row, input } = await openReadyHome(page);

        await installDebounceClock(page);
        try {
            // Normal desktop click opens and focuses the search input.
            await shortcut.click();
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();
            await page.keyboard.type('theme');
            await expect(input).toHaveValue('theme');

            // Close past the debounce window, then reopen only 60 ms later on the debounce clock.
            await advanceDebounceClock(page, 200);
            await shortcut.click();
            await expect(row).not.toHaveClass(/\bis-open\b/);
            await expect(input).not.toBeFocused();

            await advanceDebounceClock(page, 60);
            await shortcut.click();
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();
            await page.keyboard.type('settings');
            await expect(input).toHaveValue('settings');

            // Pending pre-focus was consumed by the rapid reopen click, so keyboard Enter closes cleanly.
            await advanceDebounceClock(page, 200);
            await shortcut.focus();
            await page.keyboard.press('Enter');
            await expect(row).not.toHaveClass(/\bis-open\b/);
            await expect(input).not.toBeFocused();

            // Keyboard Enter reopens and focuses search cleanly, and Escape closes it.
            await advanceDebounceClock(page, 200);
            await shortcut.focus();
            await page.keyboard.press('Enter');
            await expect(row).toHaveClass(/\bis-open\b/);
            await expect(input).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(row).not.toHaveClass(/\bis-open\b/);
        } finally {
            await restoreDebounceClock(page);
        }
    });
});
