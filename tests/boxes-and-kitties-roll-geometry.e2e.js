/* global document, getComputedStyle, innerWidth, requestAnimationFrame */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, openAccount, openMode, openStudioTab, openWebKitAccount, press, screenshot, useAccent, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

const PRESETS = ['phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'storybook-folio', 'tactical-minimal'];
const ACCENTS = [['Default', null], ['Mint Glass', 'rgba(110, 231, 183, 1)'], ['Plum Wine', 'rgba(126, 34, 206, 1)']];
const CASES = [
    { roll: 56, outcome: 'PARTIAL SUCCESS' },
    { roll: 100, outcome: 'CRITICAL FAILURE' },
    { roll: 56, outcome: 'CRITICAL SUCCESS' },
    { roll: 100, outcome: 'FAILURE' },
    { roll: 7, outcome: 'SUCCESS' },
];
const SCREENS_DIR = process.env.NECONYAN_BK_SCREENS_DIR || '';

async function saveScreen(page, info, name) {
    if (!SCREENS_DIR) return screenshot(page, info, name);
    fs.mkdirSync(SCREENS_DIR, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(SCREENS_DIR, `${name}.png`) });
}

async function pickPreset(page, phone, preset) {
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
    // The lazy table side redraws the stage prop once loaded and would clear the probe injected below.
    await expect(page.locator(`${ROOT} .bk-sheet .bk-vt-card`).first()).toBeAttached({ timeout: 15000 });
    await settleCssTransitions(page);
}

// Puts the worst cases on screen with the real modules: every outcome stamp with a two-digit and a three-digit die,
// a surfaced status strip, an Inspect clue dock and a dialogue line from Beau with his full-body sprite.
function stage(page) {
    return page.evaluate(async cases => {
        const [{ tray }, { renderBubble }] = await Promise.all([
            import('/scripts/boxes-and-kitties/components/tray.js'),
            import('/scripts/boxes-and-kitties/components/bubble.js'),
        ]);
        const root = document.querySelector('#bk-root');
        const inner = root.querySelector('.bk-page[data-bk-active="true"] .bk-page-inner') || root.querySelector('.bk-page[data-bk-active="true"]');
        inner.querySelectorAll('.bk-tray, [data-bk-probe]').forEach(node => node.remove());
        const effects = [{ type: 'objective', value: 1 }, { type: 'doom', value: 1 }];
        const trays = cases.map((item, index) => {
            const node = tray({ n: 9000 + index, roll: item.roll, target: 45, skill: 'notice', outcome: item.outcome, effects }, {});
            node.dataset.bkProbe = 'tray';
            return node;
        });
        const bubble = renderBubble({
            tag: 'say', role: 'gm', expression: 'neutral', text: 'The receipts never lie, darling. People do.',
            speaker: { id: 'beau', name: 'Beau', portraitUrl: '/img/boxes-and-kitties/core/gm-beau-neutral.webp', isCatArt: true },
        });
        bubble.dataset.bkProbe = 'bubble';
        inner.prepend(...trays, bubble);

        const strip = root.querySelector('.bk-table-view > .bk-strip');
        strip.replaceChildren(...['Health 36 of 36', 'Doom 5 of 6', 'Ironcat: no rerolls'].map((text, index) => {
            const span = document.createElement('span');
            span.className = ['bk-strip-vitals', 'bk-strip-clock', 'bk-strip-reroll'][index];
            span.dataset.bkSurface = 'true';
            span.textContent = text;
            return span;
        }));
    }, CASES);
}

// Mount the probe after the injected trays and bubble have finished their layout refit: a story
// re-render redraws the campaign prop (none here), which clears a probe mounted too early.
function mountProbeDock(page) {
    return page.evaluate(async () => {
        const { mountStagePropDock } = await import('/scripts/boxes-and-kitties/components/stage-prop.js');
        const root = document.querySelector('#bk-root');
        const stageNode = root.querySelector('.bk-stage');
        stageNode.dataset.bkHasProp = 'true';
        mountStagePropDock({
            root,
            dock: stageNode.querySelector('.bk-prop-dock'),
            stage: stageNode,
            prop: { schema: 'bk.prop/1', id: 'probe-clue', kind: 'clue', skin: 'paper', title: 'Torn receipt', blocks: [{ tag: 'p', text: 'Paid in full, Thursday.' }] },
        });
    });
}

function measure(page) {
    return page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => resolve();
            channel.port2.postMessage(null);
        }));
        const shown = node => Boolean(node && !node.hidden && node.getClientRects().length && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden');
        const box = node => node.getBoundingClientRect();
        const textBox = node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect();
        };
        const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const problems = [];
        const trays = [...document.querySelectorAll('#bk-root [data-bk-probe="tray"]')];
        if (trays.length !== 5) problems.push(`expected 5 probe strips, found ${trays.length}`);
        if (!document.querySelector('#bk-root [data-bk-probe="bubble"]')) problems.push('probe bubble missing');
        for (const node of trays) {
            const strip = node.querySelector('.bk-roll-strip');
            const label = node.dataset.bkOutcome;
            if (strip.open) problems.push(`${label} strip opened`);
            const s = box(strip);
            const die = node.querySelector('.bk-die');
            const stamp = node.querySelector('.bk-stamp');
            const fx = node.querySelector('.bk-roll-fx');
            const d = box(die);
            const dieText = textBox(die);
            if (s.left < -0.5 || s.right > innerWidth + 0.5) problems.push(`${label} strip leaves the screen ${Math.round(s.left)}..${Math.round(s.right)}`);
            if (dieText.left < d.left - 0.5 || dieText.right > d.right + 0.5) problems.push(`${label} die digits overflow`);
            for (let current = die.parentElement; current && current !== document.documentElement; current = current.parentElement) {
                if (getComputedStyle(current).overflowX === 'visible') continue;
                const c = box(current);
                if (d.left < c.left - 0.5 || d.right > c.right + 0.5) {
                    problems.push(`${label} die ${die.textContent} clipped by ${current.className || current.tagName}`);
                    break;
                }
            }
            if (d.left < -0.5) problems.push(`${label} die off the left edge`);
            const st = box(stamp);
            const style = getComputedStyle(stamp);
            const inset = { left: st.left + parseFloat(style.borderLeftWidth), right: st.right - parseFloat(style.borderRightWidth) };
            const glyphs = textBox(stamp);
            if (glyphs.left < inset.left - 0.5 || glyphs.right > inset.right + 0.5) {
                problems.push(`${label} stamp text ${Math.round(glyphs.left)}..${Math.round(glyphs.right)} outside its border ${Math.round(inset.left)}..${Math.round(inset.right)}`);
            }
            if (st.right > s.right + 0.5 || st.left < s.left - 0.5) problems.push(`${label} stamp outside the strip`);
            if (fx && shown(fx)) {
                const f = box(fx);
                if (f.width > 0 && overlap(st, f) > 1) problems.push(`${label} stamp collides with effects`);
                if (overlap(glyphs, f) > 1) problems.push(`${label} stamp letters run into effects`);
            }
        }
        const tableView = document.querySelector('#bk-root .bk-table-view');
        const strip = tableView.querySelector(':scope > .bk-strip');
        const items = {
            status: shown(strip) ? strip : null,
            header: tableView.querySelector(':scope > .bk-topbar'),
            title: [...document.querySelectorAll('#bk-root .bk-stage-plate')].find(shown) || null,
            inspect: [...document.querySelectorAll('#bk-root .bk-prop-inspect-btn')].find(shown) || null,
        };
        const pairs = [['status', 'header'], ['status', 'title'], ['status', 'inspect'], ['header', 'title'], ['header', 'inspect'], ['inspect', 'title']];
        for (const [a, b] of pairs) {
            if (!items[a] || !items[b]) continue;
            if (overlap(box(items[a]), box(items[b])) > 1) problems.push(`${a} overlaps ${b}`);
        }
        if (!items.inspect) problems.push('Inspect clue button missing');
        if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('page scrolls sideways');
        const media = document.querySelector('#bk-root [data-bk-probe="bubble"] .bk-bubble-media');
        return {
            problems,
            statusShown: Boolean(items.status),
            thumb: shown(media) ? { framing: media.dataset.bkFraming || '', zoom: Number(getComputedStyle(media).getPropertyValue('--bk-focal-zoom')) || 0 } : null,
        };
    });
}

// Text and stamp borders on every injected strip, measured against what paints behind them.
function labelContrast(page) {
    return page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const paint = value => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = 'rgba(0, 0, 0, 0)';
            context.fillStyle = value;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
        };
        const over = (top, bottom) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
        const behind = node => {
            const chain = [];
            for (let current = node; current; current = current.parentElement) chain.unshift(current);
            return chain.reduce((base, current) => over(paint(getComputedStyle(current).backgroundColor), base), [255, 255, 255, 1]);
        };
        const luminance = colour => {
            const [r, g, b] = colour.slice(0, 3).map(value => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a, b) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        const problems = [];
        const nodes = [...document.querySelectorAll('#bk-root [data-bk-probe="tray"] :is(.bk-die, .bk-roll-skill, .bk-stamp, .bk-roll-fx), #bk-root .bk-table-view > .bk-strip > [data-bk-surface="true"]')];
        for (const node of nodes) {
            if (!node.getClientRects().length) continue;
            const back = behind(node);
            const value = ratio(over(paint(getComputedStyle(node).color), back), back);
            const owner = node.closest('[data-bk-outcome]')?.dataset.bkOutcome || 'status';
            if (value < 4.5) problems.push(`${owner} ${node.className} text ${value.toFixed(2)}`);
            if (node.classList.contains('bk-stamp')) {
                const parentBack = behind(node.parentElement);
                const border = ratio(over(paint(getComputedStyle(node).borderTopColor), parentBack), parentBack);
                if (border < 3) problems.push(`${owner} stamp border ${border.toFixed(2)}`);
            }
        }
        return problems;
    });
}

async function sweep(page, info, { phone, device }) {
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
    let checked = 0;
    for (const preset of PRESETS) {
        await pickPreset(page, phone, preset);
        for (const [accentName, rgba] of ACCENTS) {
            if (rgba) await useAccent(page, rgba);
            // First injection lets the story refit once for its newly loaded portrait; the probe is
            // injected again after that settle and the dock mounts once the page stops redrawing.
            await stage(page);
            await settleCssTransitions(page);
            await stage(page);
            await settleCssTransitions(page);
            await mountProbeDock(page);
            const result = await measure(page);
            expect(result.problems, `${device} ${preset} ${accentName} geometry`).toEqual([]);
            // Desktop keeps vitals in the top bar and the sheet, so the surfaced strip is a phone row only.
            if (phone) expect(result.statusShown, `${device} ${preset} surfaced status shown`).toBe(true);
            expect(await labelContrast(page), `${device} ${preset} ${accentName} label contrast`).toEqual([]);
            if (accentName === 'Default') {
                if (result.thumb) {
                    await expect.poll(async () => (await measure(page)).thumb?.framing, { message: `${device} ${preset} Beau thumbnail framing` }).toBe('face');
                    expect((await measure(page)).thumb.zoom, `${device} ${preset} Beau thumbnail zoom`).toBeGreaterThanOrEqual(1.5);
                }
                await page.locator(`${ROOT} [data-bk-probe="tray"]`).first().scrollIntoViewIfNeeded();
                await saveScreen(page, info, `roll-geometry-${device}-${preset}`);
            }
        }
        await useAccent(page, null);
        checked += 1;
    }
    return checked;
}

test('Chromium phone: roll strips, status, clue and portraits stay clear in every layout', async ({ app }, info) => {
    test.setTimeout(600000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    expect(await sweep(page, info, { phone: true, device: 'phone' })).toBe(PRESETS.length);
});

test('Chromium desktop: roll strips, status, clue and portraits stay clear in every layout', async ({ app }, info) => {
    test.setTimeout(600000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    expect(await sweep(page, info, { phone: false, device: 'desktop' })).toBe(PRESETS.length);
});

test('WebKit phone: roll strips, status, clue and portraits stay clear in every layout', async ({ app }, info) => {
    test.setTimeout(900000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        expect(await sweep(page, info, { phone: true, device: 'webkit-phone' })).toBe(PRESETS.length);
    } finally {
        await browser.close();
    }
});
