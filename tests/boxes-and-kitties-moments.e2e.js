/* global document, getComputedStyle, localStorage, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { beginCampaign, contrastProblems, openAccount, openMode, press, ROOT, screenshot, useAccent } from './boxes-and-kitties-e2e-helpers.js';
import { saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// A drawn special moment on the real table: the picture fills the stage in place of the
// sprites, and the sprites come back for good once the player goes back to the scene.
// The picture is a fixture drawn on a canvas; no image provider is called.
const VIDEOS = process.env.NECONYAN_BK_MOMENT_VIDEOS || '';
const PICTURE = { width: 960, height: 640 };
// Off-centre faces close to the top, with the hands below them.
const DETAILS = [
    { name: 'left face', x: 112, y: 96, rx: 54, ry: 52, colour: '#e9e1f2' },
    { name: 'right face', x: 630, y: 88, rx: 58, ry: 56, colour: '#ffd7a8' },
    { name: 'joined hands', x: 370, y: 390, rx: 130, ry: 24, colour: '#fcba98' },
];

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));
const onlyCampaign = app => fs.readdirSync(campaignsDir(campaignRoot(app))).find(name => !name.startsWith('.'));

async function fixturePicture(page) {
    const data = await page.evaluate(({ width, height, details }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        const sky = ctx.createLinearGradient(0, 0, 0, height);
        sky.addColorStop(0, '#f6c28b');
        sky.addColorStop(1, '#6d4b7a');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#2d2438';
        ctx.fillRect(0, 480, width, height - 480);
        for (const { x, y, rx, ry, colour } of details) {
            ctx.fillStyle = colour;
            ctx.beginPath();
            ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
            ctx.fill();
        }
        return canvas.toDataURL('image/png').split(',')[1];
    }, { ...PICTURE, details: DETAILS });
    return Buffer.from(data, 'base64');
}

function stageMoment(app, bytes) {
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = loadCampaign(root, id);
    const n = loaded.state.turn;
    const gm = loaded.campaign.frozen.gm.displayName;
    commitEvents(root, id, loaded.state, [
        { type: 'table.changed', turn: n, data: { table: { moments: true } } },
        { type: 'turn.narrated', turn: n, data: { turn: n, narration: `The lamps come up. ${gm} throws his arms around you, laughing.`, source: 'template' } },
    ], { campaign: loaded.campaign });
    saveCampaignAsset(root, id, { prefix: 'qig', kind: 'background', source: 'qig', bytes, ...PICTURE, label: 'A hug', moment: { key: `t${n}-hug`, kind: 'hug' } });
    return { id, key: `t${n}-hug` };
}

async function reopenTable(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
}

function measure(page) {
    return page.evaluate(() => {
        const root = document.getElementById('bk-root');
        const stage = root.querySelector('.bk-stage');
        const figure = root.querySelector('.bk-moment');
        const back = root.querySelector('.bk-moment-back');
        const art = root.querySelector('.bk-moment-art');
        const box = node => { const r = node?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null; };
        const actors = root.querySelector('.bk-stage-actors');
        return {
            on: stage.dataset.bkMoment === 'on',
            figure: box(figure),
            stage: box(stage),
            back: box(back),
            loaded: Boolean(art?.complete && art.naturalWidth),
            alt: art?.getAttribute('alt') ?? null,
            actors: actors ? getComputedStyle(actors).visibility : null,
            spritesShown: [...root.querySelectorAll('.bk-stage .bk-actor-slot:not([hidden])')].filter(slot => getComputedStyle(slot).visibility === 'visible').length,
            animation: figure ? getComputedStyle(figure).animationName : null,
            backHit: back ? (() => { const r = back.getBoundingClientRect(); return back.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })() : false,
        };
    });
}

async function expectMomentFraming(page) {
    const figure = page.locator(`${ROOT} .bk-moment`);
    const framing = await figure.evaluate((node, details) => {
        const art = node.querySelector('.bk-moment-art');
        const caption = node.querySelector('.bk-moment-caption');
        const bounds = art.getBoundingClientRect();
        const style = getComputedStyle(art);
        const scale = Math.min(bounds.width / art.naturalWidth, bounds.height / art.naturalHeight);
        const left = bounds.left + (bounds.width - art.naturalWidth * scale) / 2;
        const clipped = details.filter(({ x, y, rx, ry }) =>
            [[x, y], [x - rx, y], [x + rx, y], [x, y - ry], [x, y + ry]]
                .some(([px, py]) => document.elementFromPoint(left + px * scale, bounds.top + py * scale) !== art));
        return {
            fit: style.objectFit,
            position: style.objectPosition,
            separation: bounds.top - caption.getBoundingClientRect().bottom,
            pictureHeight: Math.round(art.naturalHeight * scale),
            clipped: clipped.map(detail => detail.name),
            overflow: Math.max(node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth),
        };
    }, DETAILS);
    expect(framing.fit).toBe('contain');
    expect(framing.position).toBe('50% 0%');
    expect(framing.separation).toBeGreaterThanOrEqual(0);
    expect(framing.pictureHeight).toBeGreaterThan(100);
    expect(framing.clipped, 'both faces and the gesture remain visible and uncovered').toEqual([]);
    expect(framing.overflow).toBeLessThanOrEqual(1);
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';
    test(`${label}: a drawn moment fills the stage, then the sprites come back for good`, async ({ app }, info) => {
        test.setTimeout(200000);
        const size = phone ? { width: 393, height: 852 } : { width: 1280, height: 900 };
        const { page } = await openAccount(app, {
            phone,
            contextOptions: { reducedMotion: 'no-preference', ...(VIDEOS ? { recordVideo: { dir: VIDEOS, size } } : {}) },
        });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await openMode(page);
        await beginCampaign(page, { phone });
        await expect(page.locator(`${ROOT} .bk-moment`)).toHaveCount(0);
        const sprites = (await measure(page)).spritesShown;
        expect(sprites, 'the stage starts with its sprites').toBeGreaterThan(0);
        await screenshot(page, info, `bk-moment-${label}-before`);

        const { key } = stageMoment(app, await fixturePicture(page));
        // Read the newly arrived picture into the open table without calling a provider.
        await page.evaluate(() => window.dispatchEvent(new window.Event('online')));
        await expect(page.locator(`${ROOT} .bk-stage[data-bk-moment='on']`)).toBeVisible({ timeout: 30000 });
        await page.waitForTimeout(500);
        const shown = await measure(page);
        expect(shown.loaded).toBe(true);
        expect(shown.alt).toBe('A hug');
        expect(shown.actors, 'no separate sprites while the picture shows').toBe('hidden');
        expect(shown.spritesShown).toBe(0);
        expect(shown.animation).toBe('bk-moment-in');
        for (const side of ['left', 'top', 'right', 'bottom']) expect(Math.abs(shown.figure[side] - shown.stage[side])).toBeLessThanOrEqual(1);
        expect(shown.back.height).toBeGreaterThanOrEqual(44);
        expect(shown.back.right).toBeLessThanOrEqual(shown.stage.right + 1);
        expect(shown.back.top, 'the way back sits at the top of the stage, clear of the text box').toBeGreaterThanOrEqual(shown.stage.top);
        expect(shown.back.top - shown.stage.top).toBeLessThanOrEqual(24);
        expect(shown.backHit, 'nothing covers the way back').toBe(true);
        await expectMomentFraming(page);
        await screenshot(page, info, `bk-moment-${label}-shown`);
        for (const [name, rgba] of [['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)'], ['default', 'rgba(217,119,6,1)']]) {
            await useAccent(page, rgba);
            expect(await contrastProblems(page, { text: [`${ROOT} .bk-moment-back`, `${ROOT} .bk-moment-title`] }), `${name} accent`).toEqual([]);
        }

        await press(page, page.locator(`${ROOT} .bk-moment-back`), phone);
        await expect(page.locator(`${ROOT} .bk-moment`)).toHaveCount(0);
        const after = await measure(page);
        expect(after.on).toBe(false);
        expect(after.actors).toBe('visible');
        expect(after.spritesShown).toBe(sprites);
        expect(await page.evaluate(id => localStorage.getItem(`bk-moment-seen:${id}`), onlyCampaign(app))).toBe(key);
        await screenshot(page, info, `bk-moment-${label}-back`);

        // Opening the table again does not bring the same picture back.
        await reopenTable(page, phone);
        await page.waitForTimeout(1500);
        await expect(page.locator(`${ROOT} .bk-moment`)).toHaveCount(0);
        expect((await measure(page)).spritesShown).toBe(sprites);

        // With reduced motion the picture still shows, without the fade.
        await page.evaluate(id => localStorage.removeItem(`bk-moment-seen:${id}`), onlyCampaign(app));
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await reopenTable(page, phone);
        await expect(page.locator(`${ROOT} .bk-stage[data-bk-moment='on']`)).toBeVisible({ timeout: 30000 });
        expect((await measure(page)).animation).toBe('none');
        await expectMomentFraming(page);
        expect(errors).toEqual([]);
    });
}
