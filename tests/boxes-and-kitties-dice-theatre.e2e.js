/* global document, getComputedStyle, innerHeight, innerWidth, localStorage, MutationObserver, requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, goToChoice, goToChoicesPage, openAccount, openMode, openStudioTab, openWebKitAccount, press, screenshot,
    useAccent, useTheme, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// The grand roll: two ten-sided dice that land on the number the server already rolled. The fixture's
// contexts reduce motion by default, so the tests that watch the dice ask for full motion.
const MOTION = { reducedMotion: 'no-preference' };
const PRESETS = ['phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'storybook-folio', 'tactical-minimal'];
const LOOKS = [
    ['Default light', 'Neconyan Calico', null],
    ['Default dark', 'Neconyan Calico Dark', null],
    ['Mint Glass light', 'Neconyan Calico', 'rgba(110, 231, 183, 1)'],
    ['Mint Glass dark', 'Neconyan Calico Dark', 'rgba(110, 231, 183, 1)'],
    ['Plum Wine light', 'Neconyan Calico', 'rgba(126, 34, 206, 1)'],
    ['Plum Wine dark', 'Neconyan Calico Dark', 'rgba(126, 34, 206, 1)'],
];
const PROBE = {
    turn: 9001, n: 9001, choiceId: 'probe', skill: 'sneak', roll: 42, target: 55, outcome: 'SUCCESS',
    check: {
        die: 'd100', rating: 40, modifiers: [{ source: 'band:easy', value: 15 }, { source: 'tier:alley-cat', value: 5 }, { source: 'status:poisoned', value: -5 }],
        target: 55, chance: 55, clamped: false, critTo: 3, failFrom: 98, margin: 13, dice: [42], kept: 0, edge: null,
    },
};

function errorsOf(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    return errors;
}

function requestsOf(page) {
    const urls = [];
    page.on('request', request => urls.push(request.url()));
    return urls;
}

// The offline template GM writes a turn in a few milliseconds, faster than any model. This holds the
// table's live 'state' updates and its campaign reads back for a while, as a model that takes a few
// seconds to write would.
const storyHolds = new WeakMap();
async function slowStory(page, ms) {
    if (!storyHolds.has(page)) {
        await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
            const hold = storyHolds.get(page) || 0;
            if (route.request().method() === 'GET' && hold > 0) await new Promise(resolve => setTimeout(resolve, hold));
            await route.continue().catch(() => {});
        });
    }
    storyHolds.set(page, ms);
    await page.evaluate(wait => {
        window.bkStoryDelayMs = wait;
        if (window.bkSlowStory) return;
        window.bkSlowStory = true;
        const Native = window.EventSource;
        window.EventSource = class extends Native {
            addEventListener(type, listener, options) {
                if (type !== 'state') return super.addEventListener(type, listener, options);
                return super.addEventListener(type, event => {
                    const hold = Number(window.bkStoryDelayMs) || 0;
                    if (hold > 0) setTimeout(() => listener.call(this, event), hold);
                    else listener.call(this, event);
                }, options);
            }
        };
    }, ms);
}

function chooseResponse(page) {
    return page.waitForResponse(response => /\/campaigns\/[^/]+\/choose$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST', { timeout: 30000 });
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
    await settleCssTransitions(page);
}

function scrollState(page) {
    return page.evaluate(() => ({
        page: document.documentElement.scrollHeight,
        wide: document.documentElement.scrollWidth > innerWidth + 1,
        root: document.querySelector('#bk-root')?.scrollHeight || 0,
    }));
}

// Geometry and contrast of whatever the panel shows now: dice numerals against their die faces,
// card text against what paints behind it, the Skip button's size and the panel inside the screen.
function inspectPanel(page) {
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
        const panel = document.querySelector('#bk-root .bk-theatre');
        if (!panel) return { problems: ['no panel'] };
        const card = panel.querySelector('.bk-dt-card').getBoundingClientRect();
        if (card.left < -0.5 || card.right > innerWidth + 0.5 || card.top < -0.5 || card.bottom > innerHeight + 0.5) {
            problems.push(`card ${Math.round(card.left)},${Math.round(card.top)} to ${Math.round(card.right)},${Math.round(card.bottom)} leaves the screen`);
        }
        const skip = panel.querySelector('.bk-dt-skip').getBoundingClientRect();
        if (skip.height < 44 || skip.width < 44) problems.push(`Skip is ${Math.round(skip.width)}x${Math.round(skip.height)}`);
        for (const die of panel.querySelectorAll('.bk-dt-die')) {
            const face = paint(getComputedStyle(die.querySelector('.bk-dt-body')).fill);
            const numeral = die.querySelector('.bk-dt-strip span:last-child');
            const value = ratio(over(paint(getComputedStyle(numeral).color), face), face);
            if (value < 4.5) problems.push(`${die.dataset.bkDie} die numeral ${value.toFixed(2)}`);
            const box = die.getBoundingClientRect();
            const glyphs = numeral.closest('.bk-dt-window').getBoundingClientRect();
            if (glyphs.left < box.left - 0.5 || glyphs.right > box.right + 0.5) problems.push(`${die.dataset.bkDie} numeral window leaves the die`);
        }
        for (const node of panel.querySelectorAll('.bk-dt-skill, .bk-dt-rating, .bk-dt-chips li, .bk-dt-target-n, .bk-dt-target-line, .bk-dt-total, .bk-dt-margin, .bk-final, .bk-dt-skip')) {
            if (!node.getClientRects().length) continue;
            const back = behind(node);
            const value = ratio(over(paint(getComputedStyle(node).color), back), back);
            if (value < 4.5) problems.push(`${node.className} text ${value.toFixed(2)}`);
        }
        return {
            problems,
            total: panel.querySelector('.bk-dt-total')?.textContent || '',
            margin: panel.querySelector('.bk-dt-margin')?.textContent || '',
            roll: panel.dataset.bkRoll,
        };
    });
}

// Opens the real theatre module on a probe check and cuts straight to its final frame. The frame
// stays up until the probe closes it (a skipped roll closes itself after half a second), and the
// fade-in finishes before anything is measured or photographed.
function probeTheatre(page, ruling = PROBE) {
    return page.evaluate(async probe => {
        const { playGrandRoll } = await import('/scripts/boxes-and-kitties/components/dice-theatre.js');
        window.bkProbeRoll?.close();
        const setTimer = window.setTimeout;
        window.setTimeout = (fn, ms, ...rest) => setTimer(fn, ms >= 500 ? 600000 : ms, ...rest);
        try {
            window.bkProbeRoll = playGrandRoll({ host: document.querySelector('#bk-root'), ruling: probe, names: {}, kittyless: false, cue: () => {} });
            window.bkProbeRoll.skip();
        } finally {
            window.setTimeout = setTimer;
        }
        await Promise.all(window.bkProbeRoll.panel.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
    }, ruling);
}

// Puts a turn with a check record into the current page through the real tray and roll card.
function probeCard(page) {
    return page.evaluate(async probe => {
        const [{ tray }] = await Promise.all([
            import('/scripts/boxes-and-kitties/components/tray.js'),
            import('/scripts/boxes-and-kitties/components/roll-card.js'),
        ]);
        const root = document.querySelector('#bk-root');
        const inner = root.querySelector('.bk-page[data-bk-active="true"] .bk-page-inner') || root.querySelector('.bk-page[data-bk-active="true"]') || root.querySelector('.bk-story');
        inner.querySelectorAll('[data-bk-probe]').forEach(node => node.remove());
        const node = tray({ ...probe, cardOpen: true }, {});
        node.dataset.bkProbe = 'card';
        inner.prepend(node);
        node.scrollIntoView({ block: 'nearest' });
        const card = node.querySelector('.bk-roll-card');
        const box = card.getBoundingClientRect();
        const problems = [];
        if (!card.getClientRects().length) problems.push('roll card hidden');
        if (box.left < -0.5 || box.right > innerWidth + 0.5) problems.push('roll card leaves the screen');
        if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('page scrolls sideways');
        return { problems, text: card.textContent };
    }, PROBE);
}

async function grandRoll(page, info, { phone, device }) {
    const errors = errorsOf(page);
    const requests = requestsOf(page);
    await openMode(page);
    await slowStory(page, 0);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-dice', 'grand-roll');
    await goToChoicesPage(page, phone);
    await slowStory(page, 4000);
    // The module and its sheet are fetched as soon as choices show, so choosing never waits on them.
    await expect.poll(() => requests.some(url => url.includes('/components/dice-theatre.js'))).toBe(true);
    await expect.poll(() => requests.some(url => url.includes('neconyan-boxes-and-kitties-play.css'))).toBe(true);
    const before = await scrollState(page);

    const answer = chooseResponse(page);
    await chooseBest(page, phone);
    const { ruling } = await (await answer).json();
    expect(ruling.check, 'the choose reply carries the check').toBeTruthy();
    expect(ruling.check.dice).toEqual([ruling.roll]);
    const panel = page.locator(`${ROOT} .bk-theatre`);
    await expect(panel).toBeVisible();
    const opened = Date.now();
    await expect(page.locator(`${ROOT} .bk-announce`)).toHaveText('Rolling');
    await expect(panel).toHaveAttribute('data-bk-roll', 'go');
    await page.waitForTimeout(650);
    await screenshot(page, info, `dice-theatre-${device}-tumble`);
    await expect.poll(() => inspectPanel(page).then(result => result.total), { timeout: 2000 }).toBe(String(ruling.roll).padStart(2, '0'));
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('#bk-root .bk-theatre .bk-stamp')).opacity),
        { timeout: 2000, intervals: [50] }).toBe('1');
    const landed = await inspectPanel(page);
    expect(landed.problems, `${device} landed panel`).toEqual([]);
    expect(landed.margin).toMatch(/^(Under by \d+|Right on the target|Over by \d+)$/);
    expect(await scrollState(page), `${device} the roll adds no scroll`).toEqual(before);
    await screenshot(page, info, `dice-theatre-${device}-landed`);
    await expect(panel.locator('.bk-dt-die .bk-dt-ear'), 'both dice have two cat ears').toHaveCount(4);
    await expect(panel).toHaveCount(0, { timeout: 5000 });
    const shown = Date.now() - opened;
    expect(shown, 'the result lingers about two seconds after the stamp').toBeGreaterThan(3000);
    expect(shown, 'the panel closes by itself within the 4.8 s hard stop').toBeLessThan(5000);

    // The strip and the announcer pick up once the dice are done.
    await expect(page.locator(`${ROOT} .bk-announce`)).toContainText(String(ruling.roll), { timeout: 30000 });
    const card = page.locator(`${ROOT} .bk-tray .bk-roll-card`).first();
    await expect(card).toHaveCount(1, { timeout: 30000 });
    await expect(card.locator('.bk-roll-face')).toHaveText(`Rolled ${String(ruling.roll).padStart(2, '0')}`);
    await expect(card.locator('.bk-roll-dice .bk-dt-ear')).toHaveCount(4);
    await expect(card.locator('.bk-roll-line')).toHaveText(`Roll ${ruling.check.target} or under`);

    // A tap cuts to the final frame, a second tap closes.
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
    const second = chooseResponse(page);
    await chooseBest(page, phone);
    const next = (await (await second).json()).ruling;
    await expect(panel).toBeVisible();
    await press(page, panel, phone);
    await expect(panel).toHaveAttribute('data-bk-roll', 'done');
    expect((await inspectPanel(page)).total).toBe(String(next.roll).padStart(2, '0'));
    await press(page, panel, phone);
    await expect(panel).toHaveCount(0);

    // The keyboard: Escape skips to the end and closes on the second press.
    if (!phone) {
        await waitForChoices(page);
        await goToChoicesPage(page, phone);
        const third = chooseResponse(page);
        await chooseBest(page, phone);
        await third;
        await expect(panel).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(panel).toHaveAttribute('data-bk-roll', 'done');
        await page.keyboard.press('Enter');
        await expect(panel).toHaveCount(0);
    }
    expect(errors).toEqual([]);
}

test('Chromium phone: the grand roll lands on the server roll, skips with a tap and leaves a roll card', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true, contextOptions: MOTION });
    await grandRoll(page, info, { phone: true, device: 'phone' });
});

test('Chromium desktop: the grand roll lands on the server roll, skips with a key and leaves a roll card', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false, contextOptions: MOTION });
    await grandRoll(page, info, { phone: false, device: 'desktop' });
});

async function stillCard(page, info, name, phone) {
    const requests = requestsOf(page);
    await goToChoicesPage(page, phone);
    const answer = chooseResponse(page);
    await chooseBest(page, phone);
    const { ruling } = await (await answer).json();
    const tray = page.locator(`${ROOT} .bk-tray`).filter({ has: page.locator('.bk-roll-card') }).first();
    await expect(tray).toHaveCount(1, { timeout: 30000 });
    expect(await page.locator(`${ROOT} .bk-theatre`).count()).toBe(0);
    expect(requests.some(url => url.includes('/components/dice-theatre.js')), 'the theatre never downloads').toBe(false);
    expect(await tray.locator('details').evaluate(node => node.open), 'our own roll leaves the strip closed until tapped').toBe(false);
    await press(page, tray.locator('summary'), phone);
    await expect(tray.locator('.bk-roll-card')).toBeVisible();
    await expect(tray.locator('.bk-roll-face')).toHaveText(`Rolled ${String(ruling.roll).padStart(2, '0')}`);
    const digits = String(ruling.roll % 100).padStart(2, '0');
    await expect(tray.locator('.bk-roll-dice .bk-dt-window'), 'two small cat-eared dice show the same roll').toHaveText([`${digits[0]}0`, digits[1]]);
    await expect(tray.locator('.bk-roll-dice .bk-dt-ear')).toHaveCount(4);
    const running = await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running'
        && document.querySelector('#bk-root .bk-tray')?.contains(animation.effect?.target)).length);
    expect(running, 'the roll card runs no animation').toBe(0);
    await tray.scrollIntoViewIfNeeded();
    await screenshot(page, info, name);
}

test('Chromium phone: Reduced Motion and Lite show a still roll card and never play the dice', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'standard' });
    await stillCard(page, info, 'dice-roll-card-phone-reduced-motion', true);

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(async () => {
        localStorage.setItem('neconyan:boxes-and-kitties:perf:v1', 'lite');
        await window.NeconyanShell.activateMode('roleplay');
    });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-perf', 'lite');
    await waitForChoices(page);
    await stillCard(page, info, 'dice-roll-card-phone-lite', true);
});

test('Chromium desktop: a theatre that will not load leaves the plain strip, with no error and no wait', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: false, contextOptions: MOTION });
    const errors = errorsOf(page);
    await page.route('**/components/dice-theatre.js*', route => route.abort());
    await openMode(page);
    await beginCampaign(page, { phone: false, tier: 'alley-cat', length: 'standard' });
    const answer = chooseResponse(page);
    await chooseBest(page, false);
    const { ruling } = await (await answer).json();
    await expect(page.locator(`${ROOT} .bk-tray .bk-roll-face`).first()).toHaveText(`Rolled ${String(ruling.roll).padStart(2, '0')}`, { timeout: 30000 });
    expect(await page.locator(`${ROOT} .bk-theatre`).count()).toBe(0);
    expect(errors).toEqual([]);
});

async function sweep(page, info, { phone, device }) {
    await openMode(page);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
    const failures = [];
    for (const preset of PRESETS) {
        await pickPreset(page, phone, preset);
        const card = await probeCard(page);
        if (card.problems.length) failures.push(`${preset} card: ${card.problems.join(', ')}`);
        await screenshot(page, info, `dice-roll-card-${device}-${preset}`);
        await probeTheatre(page);
        await settleCssTransitions(page);
        const result = await inspectPanel(page);
        if (result.problems.length) failures.push(`${preset} theatre: ${result.problems.join(', ')}`);
        if (result.total !== '42') failures.push(`${preset} theatre shows ${result.total}`);
        await screenshot(page, info, `dice-theatre-${device}-${preset}`);
        await page.evaluate(() => window.bkProbeRoll.close());
    }
    for (const [name, theme, accent] of LOOKS) {
        await useTheme(page, theme);
        if (accent) await useAccent(page, accent);
        for (const ruling of [PROBE, { ...PROBE, roll: 2, outcome: 'CRITICAL SUCCESS', check: { ...PROBE.check, margin: 53, dice: [2] } },
            { ...PROBE, roll: 99, outcome: 'CRITICAL FAILURE', check: { ...PROBE.check, margin: -44, dice: [99] } }]) {
            await probeTheatre(page, ruling);
            await settleCssTransitions(page);
            const result = await inspectPanel(page);
            if (result.problems.length) failures.push(`${name} ${ruling.outcome}: ${result.problems.join(', ')}`);
            if (ruling === PROBE) await screenshot(page, info, `dice-theatre-${device}-${name.toLowerCase().replace(/\s+/g, '-')}`);
            await page.evaluate(() => window.bkProbeRoll.close());
        }
        if (accent) await useAccent(page, null);
    }
    await useTheme(page, 'Neconyan Calico');
    expect(failures).toEqual([]);
}

test('Chromium phone: the roll card and the dice stay on screen and readable in every layout and accent', async ({ app }, info) => {
    test.setTimeout(600000);
    const { page } = await openAccount(app, { phone: true, contextOptions: MOTION });
    await sweep(page, info, { phone: true, device: 'phone' });
});

test('Chromium desktop: the roll card and the dice stay on screen and readable in every layout and accent', async ({ app }, info) => {
    test.setTimeout(600000);
    const { page } = await openAccount(app, { phone: false, contextOptions: MOTION });
    await sweep(page, info, { phone: false, device: 'desktop' });
});

// Linux WebKit, inferred for iPhone Safari: the tumble starts on its first painted frame, not part way through.
test('WebKit phone: the dice tumble from their first frame and land on the server roll', async ({ app }, info) => {
    test.setTimeout(600000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        await slowStory(page, 0);
        await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'standard' });
        await goToChoicesPage(page, true);
        await slowStory(page, 4000);
        await page.evaluate(() => {
            window.bkFirstFrame = -3;
            const watch = new MutationObserver(() => {
                const panel = document.querySelector('#bk-root .bk-theatre[data-bk-roll="go"]');
                if (!panel || window.bkFirstFrame !== -3) return;
                window.bkFirstFrame = -2;
                requestAnimationFrame(() => {
                    const animation = panel.querySelector('.bk-dt-die')?.getAnimations()[0];
                    window.bkFirstFrame = animation ? Number(animation.currentTime) : -1;
                });
            });
            watch.observe(document.querySelector('#bk-root'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-bk-roll'] });
        });
        const answer = chooseResponse(page);
        await chooseBest(page, true);
        const { ruling } = await (await answer).json();
        await expect.poll(() => page.evaluate(() => window.bkFirstFrame), { timeout: 10000 }).toBeGreaterThan(-2);
        const first = await page.evaluate(() => window.bkFirstFrame);
        expect(first, 'the die has a running tumble').toBeGreaterThanOrEqual(0);
        expect(first, 'the first frame starts at the beginning').toBeLessThan(50);
        await expect.poll(() => inspectPanel(page).then(result => result.total), { timeout: 4000 }).toBe(String(ruling.roll).padStart(2, '0'));
        await screenshot(page, info, 'dice-theatre-webkit-phone-landed');
        await expect(page.locator(`${ROOT} .bk-theatre`)).toHaveCount(0, { timeout: 6000 });
    } finally {
        await browser.close();
    }
});

// Edge and Setback on the grand roll: two pairs of dice, the kept one marked. An Edge comes from the
// lucky die in the bag (keep the lower); a Setback is primed the way a failed lead route primes it
// (keep the higher) and reaches the cards through a reroll.
const LUCK_DIE = { key: 'die-1', name: 'Lucky bone die', tags: ['consumable', 'luck'], uses: 1, consumable: 'luck-die', damaged: false };

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));

function onlyCampaign(app) {
    const ids = fs.readdirSync(campaignsDir(campaignRoot(app)), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

// Writes events from the test process, as play would, then opens the table again.
async function commitAndReopen(app, page, phone, events) {
    await waitForChoices(page);
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = loadCampaign(root, id);
    expect(loaded.state.adventure, 'new campaigns play with the adventure rules').toBeTruthy();
    await commitEvents(root, id, loaded.state, events(loaded.state), { campaign: loaded.campaign });
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

// Chooses the likeliest card that rolls a check.
async function chooseCheck(page, phone) {
    await goToChoicesPage(page, phone);
    const index = await page.evaluate(() => {
        let best = -1;
        let odds = -1;
        [...document.querySelectorAll('#bk-root .bk-plaques .bk-plaque')].forEach((plaque, i) => {
            if (plaque.disabled || plaque.dataset.bkRisk === 'deadly' || !plaque.getClientRects().length || !plaque.querySelector('.bk-odds-formula')) return;
            const value = parseInt(plaque.querySelector('.bk-odds-exact')?.textContent || '0', 10) || 0;
            if (value > odds) { odds = value; best = i; }
        });
        return best;
    });
    expect(index, 'a card that rolls a check').toBeGreaterThanOrEqual(0);
    const check = page.locator(`${ROOT} .bk-plaques .bk-plaque`).nth(index);
    await goToChoice(page, check, phone);
    await press(page, check, phone);
}

async function pairedRoll(page, info, { phone, device, kind }) {
    await slowStory(page, 4000);
    const answer = chooseResponse(page);
    await chooseCheck(page, phone);
    const { ruling } = await (await answer).json();
    const { dice, kept, edge } = ruling.check;
    expect(edge).toBe(kind);
    expect(dice).toHaveLength(2);
    const want = kind === 'edge' ? Math.min(...dice) : Math.max(...dice);
    expect(dice[kept], `${kind} keeps the ${kind === 'edge' ? 'lower' : 'higher'} die`).toBe(want);
    expect(ruling.roll).toBe(want);
    const panel = page.locator(`${ROOT} .bk-theatre`);
    await expect(panel).toBeVisible();
    await press(page, panel, phone);
    await expect(panel).toHaveAttribute('data-bk-roll', 'done');
    await settleCssTransitions(page);
    const pairs = await panel.locator('.bk-dt-pair').evaluateAll(nodes => nodes.map(node => ({
        value: Number(node.dataset.bkValue),
        kept: node.dataset.bkKept,
        dice: node.querySelectorAll('.bk-dt-die').length,
        shown: node.getClientRects().length > 0,
        opacity: Number(getComputedStyle(node).opacity),
    })));
    expect(pairs.map(pair => [pair.value, pair.kept])).toEqual(dice.map((value, i) => [value, String(i === kept)]));
    for (const pair of pairs) {
        expect(pair.shown, 'both pairs are on screen').toBe(true);
        expect(pair.dice, 'each pair is a tens and a units die').toBe(2);
    }
    expect(pairs[kept].opacity).toBe(1);
    expect(pairs[1 - kept].opacity, 'the set-aside pair is dimmed').toBeLessThan(1);
    await expect(panel.locator('.bk-dt-chips li', { hasText: kind === 'edge' ? 'Edge: keep the lower' : 'Setback: keep the higher' })).toHaveCount(1);
    await expect(panel.locator('.bk-dt-total')).toHaveText(String(want).padStart(2, '0'));
    const result = await inspectPanel(page);
    expect(result.problems, `${device} ${kind} panel`).toEqual([]);
    await screenshot(page, info, `dice-${kind}-pair-${device}`);
    await press(page, panel, phone);
    await expect(panel).toHaveCount(0);
    await slowStory(page, 0);
    await waitForChoices(page);
}

async function edgeAndSetback(app, info, { phone, device }) {
    const { page } = await openAccount(app, { phone, contextOptions: MOTION });
    const errors = errorsOf(page);
    await openMode(page);
    await slowStory(page, 0);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-dice', 'grand-roll');

    // Edge: the lucky die from the bag, used free of a turn, re-seals the cards with a second die.
    await commitAndReopen(app, page, phone, () => [{ type: 'effects.applied', data: { effects: [{ type: 'item.add', item: LUCK_DIE }] } }]);
    if (phone) await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='items']`), phone);
    await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='${LUCK_DIE.key}']`), phone);
    await press(page, page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='use']`), phone);
    await expect(page.locator(`${ROOT} .bk-bag-notice`)).toHaveAttribute('data-bk-tone', 'done', { timeout: 15000 });
    await expect.poll(async () => (loadCampaign(campaignRoot(app), onlyCampaign(app)).state.choices.offered || []).some(card => card.edge === 'edge')).toBe(true);
    if (phone) await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='story']`), phone);
    await pairedRoll(page, info, { phone, device, kind: 'edge' });

    // Setback: primed as a failed lead route primes it, then a reroll deals cards sealed with it.
    await commitAndReopen(app, page, phone, state => [{ type: 'puzzle.setback', turn: state.turn, data: { id: 'pz-1', step: 's2', turn: state.turn } }]);
    await goToChoicesPage(page, phone);
    await press(page, page.locator(`${ROOT} .bk-reroll`), phone);
    await expect.poll(async () => {
        const state = loadCampaign(campaignRoot(app), onlyCampaign(app)).state;
        return state.phase === 'awaiting-choice' && (state.choices.offered || []).some(card => card.edge === 'setback');
    }, { timeout: 30000 }).toBe(true);
    await waitForChoices(page);
    await pairedRoll(page, info, { phone, device, kind: 'setback' });
    expect(errors).toEqual([]);
}

test('Chromium phone: an Edge pair keeps the lower die and a Setback pair the higher on the grand roll', async ({ app }, info) => {
    test.setTimeout(300000);
    await edgeAndSetback(app, info, { phone: true, device: 'phone' });
});

test('Chromium desktop: an Edge pair keeps the lower die and a Setback pair the higher on the grand roll', async ({ app }, info) => {
    test.setTimeout(300000);
    await edgeAndSetback(app, info, { phone: false, device: 'desktop' });
});
