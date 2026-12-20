/* global document, getComputedStyle, innerHeight, matchMedia, requestAnimationFrame */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, openStudioTab, openWebKitAccount, openMode, press, showStudioPreview } from './boxes-and-kitties-e2e-helpers.js';

// The Table Studio preview must stay on top of the scrolling controls: the layout miniatures and
// preset cards used to paint over the sticky preview on phones while the Layout tab scrolled.
const SHOTS = '/tmp/opencode/bk-final-polish-screens';

async function openStudio(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-studio-stylesheet')?.sheet || document.querySelector('link[href*="neconyan-boxes-and-kitties-studio.css"]')?.sheet));
    await openStudioTab(page, 'layout', phone);
    await showStudioPreview(page, phone);
    await expect(page.locator(`${ROOT} .bk-studio-preview .bk-studio-stage-frame`)).toBeVisible();
}

// Scrolls the page's scroller to a share of its range and returns every preview point that some
// other element paints over.
function coveredPoints(page, share) {
    return page.evaluate(async at => {
        const phone = matchMedia('(max-width: 768px)').matches;
        const scroller = phone ? document.querySelector('#bk-root .bk-studio-controls') : document.querySelector('#bk-root');
        scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) * at);
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const holder = document.querySelector('#bk-root .bk-studio-preview-holder');
        const box = document.querySelector('#bk-root .bk-studio-preview').getBoundingClientRect();
        const top = Math.max(box.top, 0);
        const bottom = Math.min(box.bottom, innerHeight);
        const problems = [];
        for (const fy of [0.15, 0.5, 0.85]) {
            for (const fx of [0.15, 0.5, 0.85]) {
                const x = box.left + box.width * fx;
                const y = top + (bottom - top) * fy;
                const hit = document.elementFromPoint(x, y);
                if (!hit || !holder.contains(hit)) problems.push(`${Math.round(x)},${Math.round(y)} -> ${hit?.className || hit?.tagName || 'nothing'}`);
            }
        }
        return {
            problems,
            scrolled: scroller.scrollTop,
            range: scroller.scrollHeight - scroller.clientHeight,
            rootScroll: document.querySelector('#bk-root').scrollTop,
            visible: bottom - top,
        };
    }, share);
}

async function checkStacking(page, phone, tag) {
    await openStudio(page, phone);
    fs.mkdirSync(SHOTS, { recursive: true });
    for (const share of [0, 0.5, 1]) {
        const result = await coveredPoints(page, share);
        expect(result.problems, `${tag} at ${share}`).toEqual([]);
        expect(result.visible).toBeGreaterThan(80);
        if (phone) {
            // The controls are the only scroll pane on phones; the page itself stays still.
            expect(result.range).toBeGreaterThan(200);
            expect(result.rootScroll).toBe(0);
        }
        await page.screenshot({ path: `${SHOTS}/studio-stacking-${tag}-${share * 100}.png` });
    }
    if (!phone) return;
    // A focused Notes textarea must be reachable above the keyboard; the preview steps aside.
    await openStudioTab(page, 'notes', phone);
    const area = page.locator(`${ROOT} .bk-studio-panel[data-bk-studio-panel='notes'] textarea`).first();
    await expect(area).toBeVisible();
    await area.focus();
    const fit = await page.evaluate(async () => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const pane = document.querySelector('#bk-root .bk-studio-controls').getBoundingClientRect();
        const field = document.activeElement.getBoundingClientRect();
        return {
            holder: getComputedStyle(document.querySelector('#bk-root .bk-studio-preview-holder')).display,
            inside: field.top >= pane.top - 1 && field.top < pane.bottom,
        };
    });
    expect(fit.holder).toBe('none');
    expect(fit.inside).toBe(true);
    await page.screenshot({ path: `${SHOTS}/studio-stacking-${tag}-notes.png` });
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`Table Studio preview stays above the scrolling controls in Chromium on ${device}`, async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await checkStacking(page, phone, `chromium-${device}`);
    });

    test(`Table Studio preview stays above the scrolling controls in WebKit on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const { browser, page } = await openWebKitAccount(app, { phone });
        try {
            await checkStacking(page, phone, `webkit-${device}`);
        } finally {
            await browser.close();
        }
    });
}
