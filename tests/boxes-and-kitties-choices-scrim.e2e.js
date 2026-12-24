/* global document, getComputedStyle */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, openStudioTab, press, settle, useAccent, useStyle, useTheme, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

const SHOTS = '/tmp/opencode/bk-final-polish-screens';
const MINT = 'rgba(110, 231, 183, 1)';
const PLUM = 'rgba(126, 34, 206, 1)';
const OVERLAY_LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'cinema-dock', 'casebook-column'];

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

/** Lowest contrast of choices labels and overlay screens, with translucent backdrops composited over both white and black. */
async function readReadableScreensContrast() {
    const { renderActBreak } = await import('/scripts/boxes-and-kitties/views/act-break.js');
    const { createWorkingCard } = await import('/scripts/boxes-and-kitties/components/working.js');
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
    const root = document.querySelector('#bk-root');
    const layout = root.dataset.bkLayout;
    const stopAt = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'nvl-overlay'].includes(layout)
        ? root.querySelector('.bk-left')
        : document.documentElement;
    const backdrops = el => {
        const layers = [];
        for (let node = el; node && node !== stopAt && node !== document.documentElement; node = node.parentElement) {
            const bg = rgba(getComputedStyle(node).backgroundColor);
            if (bg[3] > 0) layers.push(bg);
            if (bg[3] >= 0.999) break;
        }
        return layers;
    };
    const measure = (label, el) => {
        if (!el || !el.getClientRects().length || !el.textContent.trim()) return [];
        const layers = backdrops(el);
        const worst = [[255, 255, 255], [0, 0, 0]].map(base => {
            const bg = layers.reduceRight((under, layer) => over(layer, under), base);
            return ratio(over(rgba(getComputedStyle(el).color), bg), bg);
        });
        return [{ label, ratio: Math.round(Math.min(...worst) * 100) / 100 }];
    };

    const results = [
        ...measure('heading', root.querySelector('.bk-table-view .bk-choices > .bk-section-title')),
        ...measure('quiet line', root.querySelector('.bk-table-view .bk-choices > .bk-quiet')),
        ...measure('page counter', root.querySelector('.bk-table-view .bk-story-pager .bk-pager-counter')),
    ];

    const choices = root.querySelector('.bk-table-view .bk-choices');
    const pageBox = root.querySelector('.bk-table-view .bk-story-pager .bk-page') || root.querySelector('.bk-table-view .bk-manuscript');
    const cleanup = [];
    const mount = (parent, node) => {
        if (!parent || !node) return null;
        parent.appendChild(node);
        cleanup.push(node);
        return node;
    };

    try {
        const actNode = mount(choices, renderActBreak({
            state: {
                act: 2,
                sheet: { supplies: 3 },
                clocks: { doom: { now: 2, max: 6 }, objective: { now: 3, max: 3 } },
                party: null,
                advance: {
                    act: 2,
                    level: { level: 3, perks: [{ name: 'Steady Hands', sentence: 'Steady.' }] },
                    offers: [{ id: 'train-most', training: { notice: 5 } }, { id: 'hardy', maxHealth: 2, heal: 2 }],
                    restExtraSupplies: 1,
                },
            },
        }, { onAdvance: () => {} }));
        results.push(
            ...measure('act-break title', actNode?.querySelector('.bk-act-title')),
            ...measure('act-break level', actNode?.querySelector('.bk-act-level')),
            ...measure('act-break quiet', actNode?.querySelector('.bk-act-banner .bk-quiet')),
            ...measure('act-break section', actNode?.querySelector('.bk-section-title')),
            ...measure('act-break rest hint', actNode?.querySelector('.bk-rest .bk-quiet')),
        );

        const talk = document.createElement('div');
        talk.className = 'bk-talk';
        talk.innerHTML = [
            '<div class="bk-talk-log"><p class="bk-talk-act">You ask about the bell.</p></div>',
            '<p class="bk-talk-wait" role="status"><strong>Kestrel</strong><span>Thinking</span></p>',
            '<p class="bk-talk-end" role="status">Kestrel turns back to the rain.</p>',
        ].join('');
        mount(choices, talk);
        results.push(
            ...measure('talk act', talk.querySelector('.bk-talk-act')),
            ...measure('talk wait name', talk.querySelector('.bk-talk-wait strong')),
            ...measure('talk wait text', talk.querySelector('.bk-talk-wait span')),
            ...measure('talk end', talk.querySelector('.bk-talk-end')),
        );

        const working = createWorkingCard({ label: 'Beau is writing what happens next', detail: 'Weighing the Harbour Fog clock.' });
        mount(choices, working.element);
        results.push(
            ...measure('working label', working.element.querySelector('.bk-working-label')),
            ...measure('working detail', working.element.querySelector('.bk-working-detail')),
        );
        working.destroy();

        const paused = document.createElement('p');
        paused.className = 'bk-paused-reason';
        paused.textContent = 'The storyteller timed out before finishing the turn.';
        mount(choices, paused);
        const battleLoad = document.createElement('p');
        battleLoad.className = 'bk-quiet';
        battleLoad.setAttribute('role', 'status');
        battleLoad.textContent = 'Setting up the battle...';
        mount(choices, battleLoad);
        const reroll = document.createElement('div');
        reroll.className = 'bk-reroll-row';
        reroll.innerHTML = '<p class="bk-quiet bk-reroll-note">1 reroll left this act.</p>';
        mount(choices, reroll);
        const leads = document.createElement('div');
        leads.className = 'bk-lead-routes';
        leads.innerHTML = '<h3 class="bk-section-title">Follow a lead</h3><p class="bk-quiet">Unanswered clues wait at the drydock.</p>';
        mount(choices, leads);
        const enc = document.createElement('div');
        enc.className = 'bk-encounter';
        enc.innerHTML = '<h3 class="bk-section-title">Nearby trouble</h3><p class="bk-quiet">A lantern warden paces the catwalk.</p>';
        mount(choices, enc);
        results.push(
            ...measure('paused reason', paused),
            ...measure('battle loading', battleLoad),
            ...measure('reroll note', reroll.querySelector('.bk-reroll-note')),
            ...measure('lead heading', leads.querySelector('.bk-section-title')),
            ...measure('lead quiet', leads.querySelector('.bk-quiet')),
            ...measure('encounter heading', enc.querySelector('.bk-section-title')),
            ...measure('encounter quiet', enc.querySelector('.bk-quiet')),
        );

        const narration = document.createElement('div');
        narration.className = 'bk-narration';
        narration.innerHTML = '<p>Rain needles the copper eaves.</p>';
        mount(pageBox, narration);
        const unanswered = document.createElement('div');
        unanswered.className = 'bk-page-inner bk-opening bk-unanswered';
        unanswered.innerHTML = '<h2 class="bk-heading">Lanterns Over Brass</h2><p class="bk-quiet">The storyteller did not answer.</p>';
        mount(pageBox, unanswered);
        const shortfall = document.createElement('p');
        shortfall.className = 'bk-quiet bk-shortfall';
        shortfall.textContent = 'One section arrived short.';
        mount(pageBox, shortfall);
        const rollStrip = document.createElement('details');
        rollStrip.className = 'bk-roll-strip';
        rollStrip.innerHTML = '<summary class="bk-roll-sum"><span class="bk-roll-skill">Investigate</span><span class="bk-die">9</span><span class="bk-stamp">Partial</span><span class="bk-roll-fx">Objective +1</span></summary>';
        mount(pageBox, rollStrip);
        const part = document.createElement('div');
        part.className = 'bk-bubble';
        part.innerHTML = '<span class="bk-bubble-part">1/2</span><p class="bk-bubble-text">Beau leans over the chart.</p>';
        mount(pageBox, part);
        results.push(
            ...measure('narration', narration.querySelector('p')),
            ...measure('unanswered title', unanswered.querySelector('h2')),
            ...measure('unanswered quiet', unanswered.querySelector('.bk-quiet')),
            ...measure('shortfall', shortfall),
            ...measure('roll skill', rollStrip.querySelector('.bk-roll-skill')),
            ...measure('roll die', rollStrip.querySelector('.bk-die')),
            ...measure('roll fx', rollStrip.querySelector('.bk-roll-fx')),
            ...measure('bubble part', part.querySelector('.bk-bubble-part')),
        );
    } finally {
        for (const node of cleanup) node.remove();
    }

    return results;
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
                    const found = await page.evaluate(readReadableScreensContrast);
                    expect(found.length, `${layout} ${name} labels found`).toBeGreaterThan(15);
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
