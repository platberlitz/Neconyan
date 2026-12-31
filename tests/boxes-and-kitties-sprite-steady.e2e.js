/* global document, getComputedStyle, requestAnimationFrame, window */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, openWebKitAccount, press, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const SHOTS = '/tmp/opencode/bk-final-polish-screens';
const CAMPAIGN_GET = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;

// Head box and opaque width of each synthetic picture, as shares of the picture.
// The Game Master art copies the house Beau head box because core URLs use that box.
const ART = {
    gm: { headCx: 0.561, headBottom: 0.162, opaque: 0.6 },
    'npc-alpha': { headCx: 0.5, headBottom: 0.3, opaque: 1 },
    'npc-beta': { headCx: 0.5, headBottom: 0.29, opaque: 0.64 },
    'npc-gamma': { card: true },
};
const CAST = [
    { id: 'npc-alpha', name: 'Alder Bust' },
    { id: 'npc-beta', name: 'Birch Half' },
    { id: 'npc-gamma', name: 'Cedar Square' },
];
const SCRIPT = [
    'narrate', 'npc-alpha', 'npc-beta', 'narrate', 'npc-gamma',
    'npc-beta', 'narrate', 'npc-alpha', 'npc-gamma', 'narrate',
];

async function drawArt(page) {
    return page.evaluate(() => {
        const paint = (w, h, draw) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            draw(ctx, w, h);
            return c.toDataURL('image/png').split(',')[1];
        };
        const box = (ctx, w, h, x0, x1, y0, y1) => ctx.fillRect(w * x0, h * y0, w * (x1 - x0), h * (y1 - y0));
        return {
            gm: paint(256, 384, (ctx, w, h) => {
                ctx.fillStyle = '#c8873e';
                ctx.beginPath();
                ctx.ellipse(w * 0.561, h * 0.0915, w * 0.09, h * 0.0705, 0, 0, Math.PI * 2);
                ctx.fill();
                box(ctx, w, h, 0.52, 0.6, 0.15, 0.2);
                ctx.fillStyle = '#3f5a7a';
                box(ctx, w, h, 0.34, 0.78, 0.19, 0.6);
                box(ctx, w, h, 0.26, 0.34, 0.21, 0.52);
                box(ctx, w, h, 0.78, 0.86, 0.21, 0.52);
                box(ctx, w, h, 0.4, 0.52, 0.6, 0.98);
                box(ctx, w, h, 0.6, 0.72, 0.6, 0.98);
            }),
            'npc-alpha': paint(256, 384, (ctx, w, h) => {
                ctx.fillStyle = '#7b4f8f';
                ctx.beginPath();
                ctx.moveTo(w * 0.35, h * 0.1);
                ctx.lineTo(w * 0.65, h * 0.1);
                ctx.lineTo(w, h * 0.5);
                ctx.lineTo(w, h);
                ctx.lineTo(0, h);
                ctx.lineTo(0, h * 0.5);
                ctx.closePath();
                ctx.fill();
            }),
            'npc-beta': paint(256, 384, (ctx, w, h) => {
                ctx.fillStyle = '#5c8a4a';
                ctx.beginPath();
                ctx.ellipse(w * 0.5, h * 0.2, w * 0.14, h * 0.09, 0, 0, Math.PI * 2);
                ctx.fill();
                box(ctx, w, h, 0.44, 0.56, 0.28, 0.34);
                box(ctx, w, h, 0.18, 0.82, 0.33, 1);
            }),
            'npc-gamma': paint(256, 256, (ctx, w, h) => {
                ctx.fillStyle = '#d9c7a8';
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = '#8a4b2a';
                ctx.beginPath();
                ctx.arc(w * 0.5, h * 0.42, w * 0.22, 0, Math.PI * 2);
                ctx.fill();
            }),
        };
    });
}

// Serves the four synthetic speakers, optionally 300 ms late, and rewrites the opening turn.
// Install it before the mode opens: the Hall shows a real GM picture the stage would reuse.
async function stageFixture(page, resident = '') {
    const art = Object.fromEntries(Object.entries(await drawArt(page)).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
    const control = { delay: 300 };
    const serve = key => async route => {
        if (control.delay) await new Promise(resolve => setTimeout(resolve, control.delay));
        await route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Cache-Control': 'max-age=3600' }, body: art[key] });
    };
    await page.route('**/img/boxes-and-kitties/core/gm-*.webp', serve('gm'));
    for (const { id } of CAST) await page.route(`**/img/boxes-and-kitties/core/${id}.webp`, serve(id));
    const gmUrl = '/img/boxes-and-kitties/core/gm-beau-resident.webp';
    const pcUrl = '/img/boxes-and-kitties/core/resident-persona.webp';
    if (resident) {
        await page.route(`**${pcUrl}`, serve('npc-beta'));
        const pending = new Promise(resolve => { control.release = resolve; });
        await page.route(`**${gmUrl}`, async route => {
            await pending;
            if (resident === 'failed') await route.fulfill({ status: 503 });
            else await serve('gm')(route);
        });
    }
    await page.route(STREAM, route => route.abort());
    await page.route(CAMPAIGN_GET, async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (!body?.state) return route.fulfill({ response, json: body });
        body.cast = { ...(body.cast || {}), members: CAST.map(c => ({ ...c, role: 'Witness', portraitUrl: `img/boxes-and-kitties/core/${c.id}.webp` })) };
        const lines = SCRIPT.map((who, i) => (who === 'narrate'
            ? { tag: 'narrate', text: `The lantern quay shifts under the tide, beat ${i + 1}.` }
            : { tag: 'say', speaker: who, expression: 'neutral', text: `"Hold the rope steady," line ${i + 1}.` }));
        body.state.turns = [{ n: 1, outcome: 'SUCCESS', narration: lines.map(l => l.text).join('\n\n'), lines }];
        if (resident) {
            body.state.kamige = { scene: { present: [] } };
            body.frozen.gm.sprites = { neutral: gmUrl.slice(1) };
            body.art = { ...body.art, actorSprites: { 'pc:neutral': pcUrl } };
            body.state.turns[0].lines = lines.slice(0, 1);
        }
        return route.fulfill({ response, json: body });
    });
    return control;
}

async function startSampler(page) {
    await page.evaluate(() => {
        const s = { action: 0, samples: [], on: true };
        window.__bkSteady = s;
        const pageIndex = () => [...document.querySelectorAll('#bk-root .bk-manuscript .bk-page')].findIndex(p => p.dataset.bkActive === 'true');
        const tick = () => {
            if (!s.on) return;
            const stage = document.querySelector('#bk-root .bk-stage')?.getBoundingClientRect();
            for (const slot of document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')) {
                const img = slot.querySelector('img.bk-actor-sprite');
                if (slot.hidden || slot.dataset.bkInitials || !img || getComputedStyle(slot).display === 'none') continue;
                // Layout box without the speaking `scale`, which is deliberate emphasis, not a jump.
                const box = slot.getBoundingClientRect();
                const shifted = getComputedStyle(img).translate;
                const [tx = 0, ty = 0] = !shifted || shifted === 'none' ? [] : shifted.split(' ').map(value => Number.parseFloat(value));
                const r = { left: box.left + img.offsetLeft + tx, top: box.top + img.offsetTop + ty, width: img.offsetWidth, height: img.offsetHeight };
                const glide = img.getAnimations().some(a => /translate|inset|left|top|width|height/.test(a.transitionProperty || '')
                    || a.effect?.getKeyframes().some(frame => 'translate' in frame));
                s.samples.push({
                    action: s.action, page: pageIndex(), slot: slot.classList.contains('bk-actor-secondary') ? 'secondary' : 'primary',
                    speaker: slot.dataset.bkSpeaker || '', src: img.getAttribute('src') || '', fit: slot.dataset.bkFit || '',
                    op: Number(getComputedStyle(slot).opacity) * Number(getComputedStyle(img).opacity), glide,
                    x: r.left, y: r.top, w: r.width, h: r.height, stageLeft: stage?.left || 0, stageW: stage?.width || 0, stageH: stage?.height || 0, sig: slot.dataset.bkFitSig || '', t: performance.now(),
                });
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

// Waits until every visible picture is fitted, fully shown and no longer animating.
async function settleStage(page) {
    await expect.poll(() => page.evaluate(() => {
        const slots = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')]
            .filter(slot => !slot.hidden && !slot.dataset.bkInitials && getComputedStyle(slot).display !== 'none' && slot.querySelector('img.bk-actor-sprite'));
        return slots.length > 0 && slots.every(slot => {
            const img = slot.querySelector('img.bk-actor-sprite');
            return slot.dataset.bkFit === 'head' && img.complete && img.naturalWidth > 0
                && getComputedStyle(slot).opacity === '1' && img.getAnimations().length === 0 && slot.getAnimations().length === 0;
        });
    }), { timeout: 15000 }).toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function readSettled(page) {
    return page.evaluate(() => {
        const pages = [...document.querySelectorAll('#bk-root .bk-manuscript .bk-page')];
        const active = pages.findIndex(p => p.dataset.bkActive === 'true');
        const stage = document.querySelector('#bk-root .bk-stage').getBoundingClientRect();
        const ms = document.querySelector('#bk-root .bk-manuscript').getBoundingClientRect();
        const root = document.querySelector('#bk-root');
        const initials = [...root.querySelectorAll('.bk-stage-actors .bk-actor-slot[data-bk-initials]')]
            .some(slot => !slot.hidden && slot.getClientRects().length > 0);
        const actors = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')]
            .filter(slot => !slot.hidden && !slot.dataset.bkInitials && getComputedStyle(slot).display !== 'none' && slot.querySelector('img.bk-actor-sprite'))
            .map(slot => {
                const r = slot.querySelector('img.bk-actor-sprite').getBoundingClientRect();
                return { speaker: slot.dataset.bkSpeaker, cutout: slot.dataset.bkCutout, x: r.left, y: r.top, w: r.width, h: r.height };
            });
        return {
            page: active, choices: pages[active]?.classList.contains('bk-page--choices') || false,
            layout: root.dataset.bkLayout, bias: root.dataset.bkSpriteBias, initials, stageLeft: stage.left, stageW: stage.width,
            msTop: ms.top, msLeft: ms.left, msRight: ms.right, actors,
        };
    });
}

async function act(page, run) {
    await page.evaluate(() => { window.__bkSteady.action += 1; });
    await run();
    await settleStage(page);
}

async function swipeTo(page, index) {
    await page.evaluate(target => {
        const track = document.querySelector('#bk-root .bk-manuscript .bk-pages');
        const el = document.querySelectorAll('#bk-root .bk-manuscript .bk-page')[target];
        if (!track || !el) return;
        // Only a swipe turns a page, so the scripted scroll moves a finger first.
        track.dispatchEvent(new Event('touchmove'));
        track.scrollLeft = el.offsetLeft;
        track.dispatchEvent(new Event('scroll'));
    }, index);
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-manuscript .bk-page')].findIndex(p => p.dataset.bkActive === 'true')), { timeout: 10000 }).toBe(index);
}

// Five Next, five Previous, then swipes; returns the settled stage after every turn.
async function walk(page, phone) {
    const settled = [];
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 5; i += 1) {
        await act(page, () => press(page, next, phone));
        settled.push(await readSettled(page));
    }
    for (let i = 0; i < 5; i += 1) {
        await act(page, () => press(page, prev, phone));
        settled.push(await readSettled(page));
    }
    for (const index of [2, 4, 1, 0]) {
        await act(page, () => swipeTo(page, index));
        settled.push(await readSettled(page));
    }
    return settled;
}

const artOf = speaker => ART[speaker] || ART.gm;

function frameProblems(samples) {
    const problems = [];
    const groups = new Map();
    const sigs = new Map();
    const moving = new Set();
    for (const s of samples) {
        if (s.op <= 0.05) continue;
        if (s.fit !== 'head') problems.push(`action ${s.action}: ${s.speaker} painted without a fit (${s.fit || 'none'})`);
        const turn = `${s.action}|${s.slot}|${s.speaker}|${s.src}`;
        if (s.glide) {
            moving.add(turn);
            continue;
        }
        const previous = sigs.get(turn);
        if (previous && previous.sig !== s.sig) {
            const withoutPair = sig => sig.split('|').filter((_, i) => i < 2 || i > 4).join('|');
            const pairChanged = withoutPair(previous.sig) === withoutPair(s.sig);
            const sameBox = ['x', 'y', 'w'].every(k => Math.abs(previous[k] - s[k]) <= 1);
            if (!pairChanged || (!moving.has(turn) && !sameBox)) problems.push(`${turn}: refit mid-turn ${previous.sig} -> ${s.sig}`);
        }
        moving.delete(turn);
        sigs.set(turn, s);
        const key = `${turn}|${s.sig}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(s);
    }
    for (const [key, list] of groups) {
        const span = k => Math.max(...list.map(s => s[k])) - Math.min(...list.map(s => s[k]));
        if (span('x') > 1) problems.push(`${key}: x drift ${span('x').toFixed(1)}px`);
        if (span('w') > 1) problems.push(`${key}: width drift ${span('w').toFixed(1)}px`);
        if (span('y') > 24) problems.push(`${key}: y drift ${span('y').toFixed(1)}px`);
        const steps = list.slice(1).map((s, i) => s.y - list[i].y);
        if (steps.some(d => d > 0.5) && steps.some(d => d < -0.5)) problems.push(`${key}: y moved both ways`);
    }
    return problems;
}

function settledProblems(settled, phone) {
    const problems = [];
    const seen = new Map();
    for (const stop of settled) {
        for (const a of stop.actors) {
            const key = `${stop.page}|${a.speaker}`;
            const was = seen.get(key);
            if (was && ['x', 'y', 'w'].some(k => Math.abs(was[k] - a[k]) > 1)) problems.push(`page ${stop.page} ${a.speaker}: revisit moved ${JSON.stringify({ was, now: a })}`);
            seen.set(key, a);
            const art = artOf(a.speaker);
            if (art.card || a.cutout === 'false') continue;
            const headBottom = a.y + art.headBottom * a.h;
            const overlaps = a.x < stop.msRight && a.x + a.w > stop.msLeft;
            if (!stop.choices && overlaps && headBottom > stop.msTop + 0.5) problems.push(`page ${stop.page} ${a.speaker}: head bottom ${headBottom.toFixed(1)} below dialogue top ${stop.msTop.toFixed(1)}`);
            if (phone && art.opaque * a.w > 0.86 * stop.stageW + 0.5) problems.push(`page ${stop.page} ${a.speaker}: opaque width ${(art.opaque * a.w).toFixed(1)} over 86% of ${stop.stageW}`);
            if (stop.layout === 'phantom-stage' && stop.actors.length === 1 && ['gm', 'npc-beta'].includes(a.speaker)) {
                // A visible initials badge leaves the primary picture on the shared stage mark.
                const mark = stop.initials ? 0.27 : stop.bias === 'centre' ? 0.5 : phone ? 0.38 : 0.2;
                const expected = (stop.bias === 'right' ? 1 - mark : mark) * stop.stageW;
                const at = a.x + art.headCx * a.w - stop.stageLeft;
                if (Math.abs(at - expected) > 0.02 * stop.stageW) problems.push(`page ${stop.page} ${a.speaker}: head centre ${at.toFixed(1)} vs ${expected.toFixed(1)}`);
            }
        }
    }
    return problems;
}

async function goToFirstPage(page, phone) {
    const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 14 && !(await prev.isDisabled()); i += 1) await press(page, prev, phone);
    await expect(prev).toBeDisabled();
}

async function runResidentCheck(page, control, phone, outcome) {
    try {
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
        await waitForChoices(page);
        await goToFirstPage(page, phone);
        // Folio stages both actors on Choices.
        await page.locator(ROOT).evaluate(root => { root.dataset.bkLayout = 'storybook-folio'; });
        const persona = page.locator(`${ROOT} .bk-actor-slot[data-bk-actor-id="pc"]`);
        await expect(persona).toHaveClass(/bk-actor-primary/);
        await settleStage(page);
        await page.evaluate(() => {
            const frames = [];
            const original = document.querySelector('#bk-root .bk-actor-slot[data-bk-actor-id="pc"] img');
            const recording = { frames, running: true };
            window.__bkResident = recording;
            const sample = () => {
                if (!recording.running) return;
                const slot = document.querySelector('#bk-root .bk-actor-slot[data-bk-actor-id="pc"]');
                const img = slot?.querySelector('img');
                const opacity = img ? Number(getComputedStyle(slot).opacity) * Number(getComputedStyle(img).opacity) : 0;
                const box = img?.getBoundingClientRect();
                frames.push({
                    side: slot?.classList.contains('bk-actor-secondary') ? 'secondary' : 'primary',
                    painted: img === original && img.complete && img.naturalWidth > 0 && Boolean(box?.width && box?.height) && opacity > 0.05,
                });
                requestAnimationFrame(sample);
            };
            sample();
        });
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page--choices[data-bk-active="true"]`)).toBeVisible();
        await expect(persona).toHaveClass(/bk-actor-secondary/);
        await expect.poll(() => page.evaluate(() => window.__bkResident.frames.filter(frame => frame.side === 'secondary').length)).toBeGreaterThan(1);
        const failure = outcome === 'failed' && page.waitForResponse(response =>
            response.url().endsWith('/gm-beau-resident.webp') && response.status() === 503);
        control.release();
        const gm = page.locator(`${ROOT} .bk-actor-slot[data-bk-actor-id="gm"]`);
        if (failure) {
            await failure;
            await expect(gm).toBeHidden();
            await expect(page.locator(`${ROOT} .bk-stage-crest`)).toBeVisible();
            await expect(persona).toHaveAttribute('data-bk-fit', 'head');
            const before = await page.evaluate(() => window.__bkResident.frames.length);
            await expect.poll(() => page.evaluate(() => window.__bkResident.frames.length)).toBeGreaterThan(before + 1);
        } else {
            await expect(gm).toHaveAttribute('data-bk-fit', 'head');
        }
        await goToFirstPage(page, phone);
        await expect(persona).toHaveClass(/bk-actor-primary/);
        await settleStage(page);
        await expect.poll(() => page.evaluate(() => window.__bkResident.frames.at(-1)?.side)).toBe('primary');
        const frames = await page.evaluate(() => {
            window.__bkResident.running = false;
            return window.__bkResident.frames;
        });
        expect(frames.filter(frame => !frame.painted), 'resident Persona stays painted in every sampled frame').toEqual([]);
    } finally {
        control.release();
    }
}

async function runSteadyCheck(page, control, { phone, tag }) {
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
    await waitForChoices(page);
    expect(await page.locator(`${ROOT} .bk-manuscript .bk-page`).count(), `${tag}: one page per line`).toBeGreaterThanOrEqual(SCRIPT.length);
    await goToFirstPage(page, phone);
    await settleStage(page);
    await startSampler(page);
    const delayed = await walk(page, phone);
    control.delay = 0;
    const cached = await walk(page, phone);
    const samples = await page.evaluate(() => {
        window.__bkSteady.on = false;
        return window.__bkSteady.samples;
    });
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(`${SHOTS}/sprite-steady-${tag}.json`, JSON.stringify(samples));
    await page.screenshot({ path: `${SHOTS}/sprite-steady-${tag}.png` });
    expect(samples.filter(s => s.op > 0.05).length, `${tag}: frames sampled`).toBeGreaterThan(20);
    const speakers = new Set(samples.map(s => s.speaker));
    for (const id of ['gm', ...CAST.map(c => c.id)]) expect(speakers.has(id), `${tag}: ${id} reached the stage`).toBe(true);
    expect(frameProblems(samples), `${tag}: every frame`).toEqual([]);
    expect(settledProblems([...delayed, ...cached], phone), `${tag}: settled boxes`).toEqual([]);
}

for (const phone of [true, false]) {
    const tag = phone ? 'chromium-phone' : 'chromium-desktop';
    test(`sprites hold steady across page turns (${tag})`, async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const control = await stageFixture(page);
        await openMode(page);
        await runSteadyCheck(page, control, { phone, tag });
    });
    test(`resident Persona stays painted when the GM ${phone ? 'loads late' : 'fails to load'} (${tag})`, async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const outcome = phone ? 'late' : 'failed';
        const control = await stageFixture(page, outcome);
        await openMode(page);
        await runResidentCheck(page, control, phone, outcome);
    });
}

for (const phone of [true, false]) {
    const tag = phone ? 'webkit-phone' : 'webkit-desktop';
    test(`sprites hold steady across page turns in real Linux WebKit (${tag})`, async ({ app }) => {
        test.setTimeout(420000);
        let control;
        const { browser, page } = await openWebKitAccount(app, { phone, beforeMode: async page => { control = await stageFixture(page); } });
        try {
            await runSteadyCheck(page, control, { phone, tag });
        } finally {
            await browser.close();
        }
    });
    test(`resident Persona stays painted when the GM ${phone ? 'fails to load' : 'loads late'} (${tag})`, async ({ app }) => {
        test.setTimeout(420000);
        let control;
        const outcome = phone ? 'failed' : 'late';
        const { browser, page } = await openWebKitAccount(app, { phone, beforeMode: async page => { control = await stageFixture(page, outcome); } });
        try {
            await runResidentCheck(page, control, phone, outcome);
        } finally {
            await browser.close();
        }
    });
}
