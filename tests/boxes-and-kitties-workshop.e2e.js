/* global document */
import '../src/fetch-patch.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect } from '@playwright/test';
import { Jimp } from '../src/jimp.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToSetupStep, layoutProblems, openAccount, openMode, press,
} from './boxes-and-kitties-e2e-helpers.js';

// Workshop end to end with a mock Quick Image Gen proxy: the Hall opens the
// Workshop, a house Game Master gets a Core 6 batch saved to the Library, the
// Art Packs tab lives inside it, Setup's Prepare cast & sprites returns with
// the draft intact, and Begin copies the Library set into the new campaign.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-wave1-workshop-screens';

async function spritePng() {
    const img = new Jimp({ width: 240, height: 300, color: 0xff00ffff });
    const { data } = img.bitmap;
    for (let y = 60; y < 290; y++) {
        for (let x = 70; x < 170; x++) {
            const i = (y * 240 + x) * 4;
            data[i] = 214; data[i + 1] = 150; data[i + 2] = 96; data[i + 3] = 255;
        }
    }
    return img.getBuffer('image/png');
}

async function startPainter(bytes) {
    const requests = [];
    const control = { delay: 0 };
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', async () => {
            if (control.delay) await new Promise(resolve => setTimeout(resolve, control.delay));
            let body = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
            requests.push(String(body.prompt || ''));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: bytes.toString('base64') }] }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}`, requests, control, close: () => new Promise(resolve => server.close(resolve)) };
}

function writeQig(dataRoot, url) {
    const file = path.join(dataRoot, 'default-user', 'settings.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* fresh */ }
    saved.extension_settings = {
        ...(saved.extension_settings || {}),
        'quick-image-gen': {
            enabled: true, provider: 'proxy', proxyUrl: `${url}/v1/images/generations`, proxyKey: 'bk-e2e-key',
            proxyModel: 'bk-mock-painter', proxyEndpointMode: 'images_generations', proxySse: 'off', size: '1024x1024',
        },
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), 'utf8');
}

async function shot(page, name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await settleCssTransitions(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

function smallControls(page) {
    return page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-workshop button, #bk-root .bk-workshop .bk-ws-search')]
        .filter(el => el.getClientRects().length && !el.closest('[hidden]') && !el.closest('.bk-art-packs'))
        .filter(el => el.getBoundingClientRect().height < 43.5)
        .map(el => `${el.className} ${Math.round(el.getBoundingClientRect().height)}`));
}

let painter;

test.beforeAll(async () => {
    painter = await startPainter(await spritePng());
});

test.afterAll(async () => {
    await painter?.close();
});

for (const device of ['phone', 'desktop']) {
    test(`Workshop: Library batch, Art Packs tab, Setup round trip and Begin copy on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        writeQig(app.dataRoot, painter.url);
        await openMode(page);

        // 1. Hall: Workshop replaced the Art Packs button.
        await expect(page.locator(`${ROOT} .bk-hall .bk-art-open`)).toHaveCount(0);
        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await expect(workshop.locator('.bk-ws-group[data-bk-group="gms"] .bk-ws-row')).toHaveCount(3);
        await expect(workshop.locator('.bk-ws-tabs [data-bk-tab="backgrounds"]')).toHaveCount(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await smallControls(page)).toEqual([]);
        // Every row picture (Persona, Game Masters, characters) paints at thumbnail size.
        await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-ws-group .bk-ws-thumb img')]
            .filter(img => !(img.complete && img.naturalWidth > 0 && Math.round(img.parentElement.getBoundingClientRect().width) === 44))
            .map(img => img.getAttribute('src'))), { timeout: 20000 }).toEqual([]);
        expect(await page.locator(`${ROOT} .bk-ws-group[data-bk-group="characters"] .bk-ws-thumb img`).count()).toBeGreaterThan(0);
        await shot(page, `workshop-list-${device}`);

        await workshop.locator('.bk-ws-search').fill('bella');
        await expect(workshop.locator('.bk-ws-row')).toHaveCount(1);
        const bella = workshop.locator('.bk-ws-row', { hasText: 'Bella' });
        await expect(bella.locator('.bk-ws-ready')).toHaveText('Default only');
        await press(page, bella, phone);

        // 2. Level 2: 14 anchored faces, Core 6 by default, All 14 one tap away.
        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person).toBeVisible();
        await expect(person.locator('.bk-ws-face')).toHaveCount(14);
        await expect(person.locator('.bk-ws-scope-btn[data-bk-scope="core"]')).toHaveAttribute('aria-pressed', 'true');
        const batch = person.locator('.bk-ws-batch-go');
        await expect(batch).toHaveText(/Batch generate expressions \(6\)/);
        await press(page, person.locator('.bk-ws-scope-btn[data-bk-scope="all"]'), phone);
        await expect(batch).toHaveText(/Batch generate expressions \(14\)/);
        await press(page, person.locator('.bk-ws-scope-btn[data-bk-scope="core"]'), phone);
        await expect(batch).toHaveText(/Batch generate expressions \(6\)/);
        // P1-54: one failed queue read keeps the batch on screen and polling carries on.
        let dropJobsRead = true;
        await page.route('**/api/boxes-and-kitties/workshop/jobs**', route => {
            if (!dropJobsRead) return route.continue();
            dropJobsRead = false;
            return route.abort();
        });
        await press(page, batch, phone);
        await expect.poll(() => person.locator('.bk-ws-face[data-bk-state="custom"]').count(), { timeout: 90000 }).toBe(6);
        expect(dropJobsRead).toBe(false);
        for (const face of ['neutral', 'pleased', 'worried', 'grim', 'smug', 'shocked']) {
            await expect(person.locator(`.bk-ws-face[data-bk-face="${face}"]`)).toHaveAttribute('data-bk-state', 'custom');
        }
        await expect(person.locator('.bk-ws-face[data-bk-face="laughing"]')).toHaveAttribute('data-bk-state', 'default');
        expect(painter.requests.length).toBeGreaterThanOrEqual(6);
        await expect.poll(() => page.evaluate(() => {
            const img = document.querySelector('#bk-root .bk-ws-stand-img');
            return Boolean(img?.complete && img.naturalWidth > 0 && /library\/assets\//.test(img.src));
        })).toBe(true);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await smallControls(page)).toEqual([]);
        await shot(page, `workshop-person-${device}`);
        await person.locator('.bk-ws-grid').scrollIntoViewIfNeeded();
        await shot(page, `workshop-expressions-${device}`);

        // 3. Art Packs is a tab inside the Workshop.
        await press(page, workshop.locator('.bk-ws-tabs .bk-art-open'), phone);
        await expect(workshop.locator('.bk-art-packs')).toBeVisible({ timeout: 30000 });
        await expect(workshop.locator('.bk-ws-tabs .bk-art-open')).toHaveAttribute('aria-selected', 'true');
        await expect(workshop.locator('.bk-art-head .bk-back')).toBeHidden();
        expect(await layoutProblems(page)).toEqual([]);
        await shot(page, `workshop-art-packs-${device}`);
        await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();

        // 4. Setup: Prepare cast & sprites returns with the draft intact.
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Draft Keeper');
        const prepare = page.locator(`${ROOT} .bk-setup .bk-asset-studio-open`);
        await expect(prepare).toHaveText(/Prepare cast & sprites/);
        await press(page, prepare, phone);
        await expect(workshop.locator('.bk-ws-row').first()).toBeVisible({ timeout: 30000 });
        await shot(page, `setup-prepare-cast-${device}`);
        await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await expect(page.locator('#bk-setup-name')).toHaveValue('Draft Keeper');
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='character']`)).toHaveAttribute('aria-current', 'step');
        await expect(page.locator('#bk-setup-name')).toBeInViewport();
        await shot(page, `setup-returned-${device}`);
        await press(page, page.locator(`${ROOT} .bk-setup .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();

        // 5. Begin copies the Library set into the new campaign.
        await beginCampaign(page, { phone, gm: 'bella', name: 'Pippa Briar' });
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await expect(workshop.locator('.bk-ws-scope-head')).toHaveText('This Campaign');
        await expect(workshop.locator('.bk-ws-tabs [data-bk-tab="backgrounds"]')).toBeVisible();
        const gmRow = workshop.locator('.bk-ws-row[data-bk-key="gm"]');
        await expect(gmRow.locator('.bk-ws-ready')).toHaveText('6/14');
        await expect(gmRow.locator('.bk-badge')).toHaveText('This campaign');
        await expect(workshop.locator('.bk-ws-row[data-bk-key="pc"]')).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await shot(page, `workshop-campaign-${device}`);
        await press(page, gmRow, phone);
        await expect(person.locator('.bk-ws-face[data-bk-face="neutral"]')).toHaveAttribute('data-bk-state', 'custom');
        await expect(person.locator('.bk-ws-use-set')).toBeVisible();
        await expect(person.locator('.bk-as-gm-outfit')).toBeVisible();
        await shot(page, `workshop-campaign-gm-${device}`);
        // P1-22: an open Adjust frame panel survives the queue's redraws with the same slider.
        painter.control.delay = 1500;
        await press(page, person.locator('.bk-ws-scope-btn[data-bk-scope="all"]'), phone);
        await press(page, person.locator('.bk-ws-batch-go'), phone);
        await expect(person.locator('.bk-ws-queue')).toBeVisible({ timeout: 30000 });
        await press(page, person.locator('.bk-ws-adjust > summary'), phone);
        await expect(person.locator('.bk-ws-adjust')).toHaveAttribute('open', '');
        await page.evaluate(() => {
            document.querySelector('#bk-root .bk-ws-adjust .bk-ws-frame').dataset.bkMark = 'kept';
            document.querySelector('#bk-root .bk-ws-person-head').dataset.bkMark = 'old';
        });
        await page.waitForTimeout(2000);
        await expect.poll(() => page.evaluate(() => !document.querySelector('#bk-root .bk-ws-person-head[data-bk-mark]')), { timeout: 15000 }).toBe(true);
        await expect(person.locator('.bk-ws-adjust[open] .bk-ws-frame[data-bk-mark="kept"]')).toHaveCount(1);
        await shot(page, `workshop-adjust-open-${device}`);
        if (await person.locator('.bk-ws-cancel').count()) await press(page, person.locator('.bk-ws-cancel'), phone);
        painter.control.delay = 0;
        // P0-05: the real button passes the route validator and reaches the image provider.
        const drawn = painter.requests.length;
        await press(page, person.locator('.bk-as-gm-outfit-gen'), phone);
        await expect(page.locator(`${ROOT} .bk-workshop .bk-announce`)).toHaveText(/Queued genre outfit generation/);
        await expect.poll(() => painter.requests.length, { timeout: 60000 }).toBeGreaterThan(drawn);
        expect(errors).toEqual([]);
    });
}
