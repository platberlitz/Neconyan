/* global document */
import '../src/fetch-patch.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect } from '@playwright/test';
import { Jimp } from '../src/jimp.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press } from './boxes-and-kitties-e2e-helpers.js';

// Workshop Clear all and Select... with a mock Quick Image Gen proxy: a House
// Game Master's Library set is drawn, then a selection is redrawn after a cost
// warning, a partly failed clear keeps the failed face selected, and Clear all
// empties only that set after naming it and counting the pictures.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-workshop-select-screens';
const CORE = ['neutral', 'pleased', 'worried', 'grim', 'smug', 'shocked'];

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
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            let body = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
            requests.push(String(body.prompt || ''));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: bytes.toString('base64') }] }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise(resolve => server.close(resolve)) };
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
    return page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-workshop button')]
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
    test(`Workshop: Select... redraws and clears a selection, Clear all empties one set on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        writeQig(app.dataRoot, painter.url);
        await openMode(page);

        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await workshop.locator('.bk-ws-search').fill('bella');
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Bella' }), phone);
        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person.locator('.bk-ws-face')).toHaveCount(14);
        const tile = face => person.locator(`.bk-ws-face[data-bk-face="${face}"]`);
        const custom = () => person.locator('.bk-ws-face[data-bk-state="custom"]').count();
        const announce = page.locator(`${ROOT} .bk-workshop .bk-announce`);
        const popup = page.locator('dialog.popup').last();
        const ok = () => press(page, popup.locator('.popup-button-ok'), phone);

        // Nothing drawn yet: Clear all has nothing to clear.
        await expect(person.locator('.bk-ws-select')).toBeVisible();
        await expect(person.locator('.bk-ws-clear-all')).toBeDisabled();
        await press(page, person.locator('.bk-ws-batch-go'), phone);
        await expect.poll(custom, { timeout: 90000 }).toBe(6);
        await expect(person.locator('.bk-ws-clear-all')).toBeEnabled();
        expect(await layoutProblems(page)).toEqual([]);
        expect(await smallControls(page)).toEqual([]);
        await person.locator('.bk-ws-pick').scrollIntoViewIfNeeded();
        await shot(page, `workshop-select-idle-${device}`);

        // Select... swaps the single-face row and the batch row for the selection bar.
        await press(page, person.locator('.bk-ws-select'), phone);
        const count = person.locator('.bk-ws-pick-count');
        await expect(count).toHaveText('0 selected');
        await expect(person.locator('.bk-ws-batch')).toHaveCount(0);
        await expect(person.locator('.bk-ws-face-actions')).toHaveCount(0);
        await expect(person.locator('.bk-ws-clear-picked')).toBeDisabled();
        await expect(person.locator('.bk-ws-redo-picked')).toBeDisabled();
        await press(page, tile('grim'), phone);
        await press(page, tile('smug'), phone);
        await expect(count).toHaveText('2 selected');
        await expect(tile('grim')).toHaveAttribute('aria-pressed', 'true');
        await expect(tile('smug')).toHaveAttribute('aria-pressed', 'true');
        await expect(tile('neutral')).toHaveAttribute('aria-pressed', 'false');
        await expect(tile('grim').locator('.bk-ws-face-state')).toHaveText('Selected');
        await expect(tile('neutral').locator('.bk-ws-face-state')).toHaveText('Custom');
        await press(page, tile('smug'), phone);
        await expect(count).toHaveText('1 selected');
        await press(page, tile('smug'), phone);
        await expect(count).toHaveText('2 selected');
        expect(await layoutProblems(page)).toEqual([]);
        expect(await smallControls(page)).toEqual([]);
        await person.locator('.bk-ws-pick').evaluate(el => el.scrollIntoView({ block: 'start' }));
        await shot(page, `workshop-select-picked-${device}`);

        // Redo selected warns about cost first; Cancel asks for nothing.
        const before = painter.requests.length;
        await press(page, person.locator('.bk-ws-redo-picked'), phone);
        await expect(popup.locator('.bk-confirm h3')).toHaveText('Redraw 2 pictures of Bella?');
        await expect(popup.locator('.bk-confirm p')).toContainText('may charge for each picture');
        await expect(popup.locator('.bk-confirm p')).toContainText('2 new pictures');
        await expect(popup.locator('.bk-confirm p')).toContainText('stays until its new one is ready');
        await shot(page, `workshop-select-redo-confirm-${device}`);
        await press(page, popup.locator('.popup-button-cancel'), phone);
        await expect(count).toHaveText('2 selected');
        expect(painter.requests.length).toBe(before);
        await press(page, person.locator('.bk-ws-redo-picked'), phone);
        await ok();
        await expect(person.locator('.bk-ws-select')).toBeVisible();
        await expect.poll(() => painter.requests.length, { timeout: 90000 }).toBe(before + 2);
        await expect.poll(custom, { timeout: 90000 }).toBe(6);
        await expect(person.locator('.bk-ws-face[data-bk-state="drawing"], .bk-ws-face[data-bk-state="queued"], .bk-ws-face[data-bk-state="saving"]')).toHaveCount(0, { timeout: 60000 });

        // A clear that fails for one face keeps that face selected and says so.
        await press(page, person.locator('.bk-ws-select'), phone);
        await press(page, tile('neutral'), phone);
        await press(page, tile('pleased'), phone);
        let sent = null;
        await page.route('**/api/boxes-and-kitties/workshop/clear', async route => {
            sent = route.request().postDataJSON();
            const response = await route.fetch({ postData: JSON.stringify({ ...sent, expressions: ['neutral'] }) });
            const json = await response.json();
            await route.fulfill({ response, json: { ...json, ok: false, failed: ['pleased'] } });
        }, { times: 1 });
        await press(page, person.locator('.bk-ws-clear-picked'), phone);
        await expect(popup.locator('.bk-confirm h3')).toHaveText('Clear 2 pictures of Bella?');
        await expect(popup.locator('.bk-confirm p')).toContainText('the Default sprite set in your Library');
        await expect(popup.locator('.bk-confirm p')).toContainText('Other people and other sprite sets stay as they are.');
        await shot(page, `workshop-select-clear-confirm-${device}`);
        await ok();
        await expect(announce).toHaveText(/1 picture could not be cleared and stay selected/);
        expect(sent.expressions).toEqual(['neutral', 'pleased']);
        await expect(tile('neutral')).toHaveAttribute('data-bk-state', 'default');
        await expect(tile('pleased')).toHaveAttribute('data-bk-state', 'custom');
        await expect(count).toHaveText('1 selected');
        await expect(tile('pleased')).toHaveAttribute('aria-pressed', 'true');
        await expect(tile('pleased').locator('.bk-ws-face-state')).toHaveText('Selected');
        await person.locator('.bk-ws-pick').evaluate(el => el.scrollIntoView({ block: 'start' }));
        await shot(page, `workshop-select-partial-${device}`);

        // Trying again clears the face that stayed selected and ends Select...
        await press(page, person.locator('.bk-ws-clear-picked'), phone);
        await expect(popup.locator('.bk-confirm h3')).toHaveText('Clear 1 picture of Bella?');
        await ok();
        await expect(tile('pleased')).toHaveAttribute('data-bk-state', 'default');
        await expect(person.locator('.bk-ws-select')).toBeVisible();
        await expect(person.locator('.bk-ws-pick-count')).toHaveCount(0);

        // Clear all names the set and counts only what is there.
        await press(page, person.locator('.bk-ws-clear-all'), phone);
        await expect(popup.locator('.bk-confirm h3')).toHaveText('Clear 4 pictures of Bella?');
        await ok();
        await expect(announce).toHaveText('Cleared 4 pictures of Bella.');
        await expect.poll(custom).toBe(0);
        for (const face of CORE) await expect(tile(face)).toHaveAttribute('data-bk-state', 'default');
        await expect(person.locator('.bk-ws-clear-all')).toBeDisabled();
        await expect(person.locator('.bk-ws-batch-go')).toHaveText(/Batch generate expressions \(6\)/);
        expect(await layoutProblems(page)).toEqual([]);
        await person.locator('.bk-ws-pick').scrollIntoViewIfNeeded();
        await shot(page, `workshop-select-cleared-${device}`);
        expect(errors).toEqual([]);
    });
}
