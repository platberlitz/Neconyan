/* global document, getComputedStyle */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, openStudioTab, press, settle, useAccent, useStyle, useTheme, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

const SHOTS = '/tmp/opencode/bk-final-polish-screens';
const MINT = 'rgba(110, 231, 183, 1)';
const PLUM = 'rgba(126, 34, 206, 1)';
const OVERLAY_LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv'];

async function setKittyless(page, on) {
    await page.evaluate(flag => {
        if (flag) document.documentElement.dataset.sbKittyless = 'true';
        else delete document.documentElement.dataset.sbKittyless;
    }, on);
    await settle(page);
}

const LOOKS = [
    ['Calico Default', async page => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); }],
    ['Calico Dark', async page => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico Dark'); }],
    ['Calico Mint Glass', async page => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); await useAccent(page, MINT); }],
    ['Calico Plum Wine', async page => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico Dark'); await useAccent(page, PLUM); }],
    ['Windows 98', async page => { await setKittyless(page, false); await useStyle(page, 'windows-98'); await useTheme(page, 'Neconyan Calico'); }],
    ['Kittyless', async page => { await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); await setKittyless(page, true); }],
];

async function pickLayout(page, phone, preset) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'layout', phone);
    const target = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='${phone ? 'phone' : 'desktop'}']`);
    if (await target.getAttribute('aria-pressed') !== 'true') await press(page, target, phone);
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
    await card.scrollIntoViewIfNeeded();
    await press(page, card, phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
    await settleCssTransitions(page);
}

/** Lowest contrast of each choices label, with translucent backdrops composited over both white and black. */
function readScrimContrast() {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = value => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = 'rgb(0 0 0 / 0)';
        ctx.fillStyle = value;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        return a ? [r, g, b, a / 255] : [0, 0, 0, 0];
    };
    const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3]));
    const lum = rgb => {
        const [r, g, b] = rgb.map(c => {
            const s = c / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };
    const backdrops = el => {
        const layers = [];
        for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
            const bg = rgba(getComputedStyle(node).backgroundColor);
            if (bg[3] > 0) layers.push(bg);
            if (bg[3] >= 0.999) break;
        }
        return layers;
    };
    const root = document.querySelector('#bk-root');
    const targets = [
        ['heading', '.bk-table-view .bk-choices > .bk-section-title'],
        ['quiet line', '.bk-table-view .bk-choices > .bk-quiet'],
    ];
    if (root.dataset.bkLayout === 'phantom-stage') targets.push(['page counter', '.bk-table-view .bk-story-pager .bk-pager-counter']);
    return targets.flatMap(([label, selector]) => {
        const el = root.querySelector(selector);
        if (!el || !el.getClientRects().length || !el.textContent.trim()) return [];
        const layers = backdrops(el);
        const worst = [[255, 255, 255], [0, 0, 0]].map(base => {
            const bg = layers.reduceRight((under, layer) => over(layer, under), base);
            return ratio(over(rgba(getComputedStyle(el).color), bg), bg);
        });
        return [{ label, ratio: Math.round(Math.min(...worst) * 100) / 100 }];
    });
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';
    test(`choices labels over the stage stay readable in every look on ${device}`, async ({ app }) => {
        test.setTimeout(600000);
        fs.mkdirSync(SHOTS, { recursive: true });
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone });
        const problems = [];
        try {
            for (const layout of OVERLAY_LAYOUTS) {
                await pickLayout(page, phone, layout);
                for (const [name, apply] of LOOKS) {
                    await apply(page);
                    await settleCssTransitions(page);
                    const found = await page.evaluate(readScrimContrast);
                    expect(found.length, `${layout} ${name} labels found`).toBeGreaterThan(0);
                    for (const { label, ratio } of found) {
                        if (ratio < 4.5) problems.push(`${layout} ${name} ${label} ${ratio}`);
                    }
                    if (name === 'Calico Default' || name === 'Windows 98') {
                        await page.screenshot({ path: `${SHOTS}/choices-scrim-${device}-${layout}-${name.replace(/\s+/g, '-').toLowerCase()}.png` });
                    }
                }
            }
        } finally {
            await setKittyless(page, false);
            await useStyle(page, 'calico');
            await useTheme(page, 'Neconyan Calico');
        }
        expect(problems).toEqual([]);
    });
}
