/* global document, getComputedStyle, requestAnimationFrame, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// Changing the campaign length mid-campaign must leave custom art on the stage: same files, same slots, same pictures.
const UPLOADS = [
    { kind: 'background', slot: 'scene', label: 'Test harbour', colour: '#2f6f8f', width: 640, height: 360 },
    { kind: 'sprite', slot: 'gm:neutral', label: 'Test host', colour: '#8f2f6f', width: 320, height: 480 },
    { kind: 'sprite', slot: 'pc:neutral', label: 'Test hero', colour: '#2f8f4f', width: 320, height: 480 },
];
const MUTATING = /\/api\/boxes-and-kitties\/campaigns\/[^/]+\/(assets\/(upload|jobs|qig|generate)|art|qig)/;

function errorsOf(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    return errors;
}

function onlyCampaign(app) {
    const root = featureRoot(path.join(app.dataRoot, 'default-user'));
    const ids = fs.readdirSync(campaignsDir(root), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

function upload(page, id, item) {
    return page.evaluate(async ({ id, item }) => {
        const canvas = document.createElement('canvas');
        canvas.width = item.width;
        canvas.height = item.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = item.colour;
        if (item.kind === 'background') ctx.fillRect(0, 0, item.width, item.height);
        else {
            ctx.beginPath();
            ctx.arc(item.width / 2, item.height * 0.3, item.width * 0.18, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillRect(item.width * 0.28, item.height * 0.45, item.width * 0.44, item.height * 0.5);
        }
        const { token } = await (await fetch('/csrf-token')).json();
        const res = await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/assets/upload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ kind: item.kind, slot: item.slot, label: item.label, mime: 'image/png', data: canvas.toDataURL('image/png'), cutout: false }),
        });
        return res.status;
    }, { id, item });
}

// What the server holds: slot bindings plus each saved file's id and hash.
function savedArt(page, id) {
    return page.evaluate(async id => {
        const body = await (await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/assets`)).json();
        const slots = Object.fromEntries(Object.entries(body.slots || {}).sort(([a], [b]) => a.localeCompare(b)));
        const assets = (body.assets || []).map(asset => `${asset.id}:${asset.sha256}:${asset.bytes}`).sort();
        return { slots, assets };
    }, id);
}

// Records every change to the pictures on the stage and the active page, one sample per frame.
function startSampler(page) {
    return page.evaluate(() => {
        const visible = node => Boolean(node && !node.hidden && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
        const shot = () => {
            const root = document.querySelector('#bk-root');
            const bg = root?.querySelector('img.bk-stage-bg');
            const scope = [root?.querySelector('.bk-stage'), root?.querySelector('.bk-page[data-bk-active="true"]')].filter(Boolean);
            const pictures = scope.flatMap(node => [...node.querySelectorAll('img')])
                .filter(visible)
                .map(img => img.getAttribute('src') || '')
                .sort();
            const initials = scope.flatMap(node => [...node.querySelectorAll('.bk-monogram, .bk-bubble-monogram')])
                .filter(visible).map(node => node.textContent.trim());
            return JSON.stringify({ bg: visible(bg) ? bg.getAttribute('src') : null, pictures, initials });
        };
        const samples = [shot()];
        window.__bkArtSamples = samples;
        window.__bkArtStop = false;
        const tick = () => {
            if (window.__bkArtStop) return;
            const now = shot();
            if (now !== samples[samples.length - 1]) samples.push(now);
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        return samples[0];
    });
}

function stopSampler(page) {
    return page.evaluate(() => { window.__bkArtStop = true; return window.__bkArtSamples.map(text => JSON.parse(text)); });
}

async function reopenTable(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

async function chooseLength(page, scope, value) {
    const select = page.locator(`${scope} [data-bk-field="campaign.length"] select`);
    await expect(select).toBeEnabled();
    await select.selectOption(value);
    await expect(select).toHaveValue(value);
    await expect(select).toBeEnabled();
}

for (const phone of [true, false]) {
    for (const drawing of [false, true]) {
        const label = `${phone ? 'phone' : 'desktop'}${drawing ? '-drawing' : ''}`;

        test(`changing the campaign length keeps custom art on the stage (${label})`, async ({ app }, info) => {
            test.setTimeout(240000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            await openMode(page);
            await beginCampaign(page, { phone, length: 'standard' });
            const id = onlyCampaign(app);
            for (const item of UPLOADS) expect(await upload(page, id, item)).toBe(201);

            if (drawing) {
                // Auto art in flight, with slow picture and poll responses, the way a busy Quick Image Gen run looks.
                const jobs = { pendingCount: 1, activeCount: 1, queuedCount: 0, autoUsed: 1, autoLimit: 4, autoRemaining: 3 };
                await page.route(`**/api/boxes-and-kitties/campaigns/${id}`, async route => {
                    if (route.request().method() !== 'GET') return route.continue();
                    await new Promise(resolve => setTimeout(resolve, 1200));
                    const response = await route.fetch();
                    const body = await response.json();
                    await route.fulfill({ response, json: { ...body, artJobs: { ...(body.artJobs || {}), ...jobs } } });
                });
                await page.route(`**/api/boxes-and-kitties/campaigns/${id}/assets/*`, async route => {
                    if (route.request().method() !== 'GET') return route.continue();
                    await new Promise(resolve => setTimeout(resolve, 1200));
                    return route.continue();
                });
            }
            await reopenTable(page, phone);
            await goToChoicesPage(page, phone);
            const before = await savedArt(page, id);
            expect(Object.keys(before.slots)).toEqual(expect.arrayContaining(['gm:neutral', 'pc:neutral']));
            expect(before.assets).toHaveLength(UPLOADS.length);
            await expect.poll(() => page.evaluate(() => {
                const bg = document.querySelector('#bk-root img.bk-stage-bg');
                return Boolean(bg && !bg.hidden && bg.complete && bg.naturalWidth && /\/assets\//.test(bg.getAttribute('src') || ''));
            }), { timeout: 15000 }).toBe(true);
            await screenshot(page, info, `bk-length-art-start-${label}`);

            const requests = [];
            page.on('request', request => {
                if (request.method() !== 'GET' && MUTATING.test(request.url())) requests.push(`${request.method()} ${request.url()}`);
            });
            const baseline = JSON.parse(await startSampler(page));
            expect(baseline.bg).toMatch(/\/assets\//);
            expect(baseline.pictures.filter(src => /\/assets\//.test(src)).length).toBeGreaterThanOrEqual(2);

            // Models & profiles on the table: shorter, then longer.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-menu-models`), phone);
            const popup = '#bk-models-popup';
            await expect(page.locator(popup)).toBeVisible({ timeout: 15000 });
            await chooseLength(page, popup, 'short');
            const during = await savedArt(page, id);
            await chooseLength(page, popup, 'long');
            await page.waitForTimeout(drawing ? 3000 : 1500);
            await screenshot(page, info, `bk-length-art-popup-${label}`);
            await page.keyboard.press('Escape');
            await expect(page.locator(popup)).toHaveCount(0, { timeout: 10000 });
            await page.waitForTimeout(drawing ? 3000 : 1500);
            const samples = await stopSampler(page);
            await screenshot(page, info, `bk-length-art-after-${label}`);
            expect(samples, 'stage pictures while saving the length from Models & profiles').toEqual([baseline]);

            // Table Studio's length control, then back to the table.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
            await openStudioTab(page, 'notes', phone);
            await chooseLength(page, ROOT, 'short');
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            await goToChoicesPage(page, phone);
            await expect.poll(async () => JSON.parse(await startSampler(page)), { timeout: 15000 }).toEqual(baseline);
            await stopSampler(page);

            // A reload shows the same pictures, and nothing was saved, swapped or drawn again.
            await page.reload();
            // Home finishes booting before the mode opens, or it takes the screen back.
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready') && !document.querySelector('.neconyan-home-booting'), undefined, { timeout: 60000 });
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            await goToChoicesPage(page, phone);
            await expect.poll(async () => JSON.parse(await startSampler(page)), { timeout: 15000 }).toEqual(baseline);
            await stopSampler(page);
            const after = await savedArt(page, id);
            expect(during).toEqual(before);
            expect(after).toEqual(before);
            expect(requests).toEqual([]);
            expect(errors).toEqual([]);
        });
    }
}
