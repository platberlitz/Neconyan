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

// Phase 4 Wave 4B browser coverage:
// - M4.4 Quick Image Gen integration (unconfigured honest status + real mocked proxy QIG generation)
// - M4.5 Custom Sprite & Background Upload + Sprite & Background Studio (Setup, Table, Table Studio entry points)
// - M4.6 Phase 4 Asset Freeze in sealed Chronicle & 409 campaign_archived enforcement

test.describe.configure({ mode: 'serial' });

const SCREENS_DIR = process.env.NECONYAN_BK_M4B_SCREENS_DIR || '';

async function makeCustomLandscapePng() {
    const w = 640;
    const h = 360;
    const img = new Jimp({ width: w, height: h, color: 0x1b2440ff });
    const { data } = img.bitmap;
    for (let y = 0; y < h; y++) {
        const t = y / (h - 1);
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            // Warm dusk sky gradient
            let r = Math.round(28 + t * 88);
            let g = Math.round(36 + t * 52);
            let b = Math.round(68 + (1 - t) * 58);
            // Glowing lantern moon
            const dx = x - 460;
            const dy = y - 108;
            const d2 = dx * dx + dy * dy;
            if (d2 < 1225) {
                r = 248; g = 216; b = 136;
            } else if (d2 < 3600) {
                r = Math.min(255, r + 48);
                g = Math.min(255, g + 36);
            }
            // Silhouetted harbour roofline
            const roof = y > 248 + Math.round(14 * Math.sin(x / 34));
            if (roof) {
                r = 24; g = 28; b = 42;
                // Lit cottage windows
                if ((x % 64 > 22 && x % 64 < 38) && y > 276 && y < 306) {
                    r = 246; g = 188; b = 88;
                }
            }
            data[i] = r;
            data[i + 1] = g;
            data[i + 2] = b;
            data[i + 3] = 255;
        }
    }
    return img.getBuffer('image/png');
}

async function makeQigHarbourPng() {
    const w = 640;
    const h = 360;
    const img = new Jimp({ width: w, height: h, color: 0x103846ff });
    const { data } = img.bitmap;
    for (let y = 0; y < h; y++) {
        const t = y / (h - 1);
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            let r = Math.round(18 + t * 44);
            let g = Math.round(74 + t * 84);
            let b = Math.round(92 + (1 - t) * 52);
            // Lighthouse beam
            const beam = Math.abs((y - 120) - (x - 180) * 0.18) < 22 && x > 180;
            if (beam) {
                r = Math.min(255, r + 95);
                g = Math.min(255, g + 88);
                b = Math.min(255, b + 36);
            }
            // Sea horizon
            if (y > 240) {
                r = 16; g = 46; b = 64;
                if ((y % 12 < 3) && (x % 40 < 20)) {
                    r = 86; g = 152; b = 170;
                }
            }
            data[i] = r;
            data[i + 1] = g;
            data[i + 2] = b;
            data[i + 3] = 255;
        }
    }
    return img.getBuffer('image/png');
}

async function makeChromaCatSpritePng() {
    const w = 240;
    const h = 300;
    const img = new Jimp({ width: w, height: h, color: 0xff00ffff });
    const { data } = img.bitmap;
    const set = (x, y, r, g, b) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const i = (y * w + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    };
    // Cloak torso
    for (let y = 138; y < 276; y++) {
        const half = Math.round(38 + (y - 138) * 0.28);
        for (let x = 120 - half; x <= 120 + half; x++) {
            set(x, y, 56, 74, 118);
        }
    }
    // Scarf accent
    for (let y = 132; y < 154; y++) {
        for (let x = 80; x <= 160; x++) {
            set(x, y, 214, 122, 62);
        }
    }
    // Cat head
    for (let y = 58; y < 136; y++) {
        for (let x = 76; x <= 164; x++) {
            const dx = (x - 120) / 42;
            const dy = (y - 98) / 38;
            if (dx * dx + dy * dy <= 1) {
                set(x, y, 232, 184, 134);
            }
        }
    }
    // Cat ears
    for (let y = 32; y < 70; y++) {
        const span = Math.round((y - 32) * 0.55);
        for (let dx = -span; dx <= span; dx++) {
            set(92 + dx, y, 214, 154, 102);
            set(148 + dx, y, 214, 154, 102);
        }
    }
    // Eyes
    for (let y = 88; y < 102; y++) {
        for (let x = 98; x < 110; x++) set(x, y, 36, 46, 58);
        for (let x = 130; x < 142; x++) set(x, y, 36, 46, 58);
    }
    // Enclosed magenta interior pocket between arm and cloak to test pocket cut-out
    for (let y = 190; y < 224; y++) {
        for (let x = 148; x < 166; x++) {
            set(x, y, 255, 0, 255);
        }
    }
    return img.getBuffer('image/png');
}

async function startMockImageServer(bgPng, spritePng) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let body = {};
            try { body = JSON.parse(raw); } catch { /* ignore */ }
            requests.push({ url: req.url, prompt: body.prompt || '' });
            const isSprite = /character sprite|chroma-key|waist-up/i.test(body.prompt || '');
            const bytes = isSprite ? spritePng : bgPng;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                created: Math.floor(Date.now() / 1000),
                data: [{ b64_json: bytes.toString('base64') }],
            }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

async function saveScreen(page, info, name) {
    await page.evaluate(() => document.fonts.ready);
    const dest = SCREENS_DIR ? path.join(SCREENS_DIR, `${name}.png`) : info.outputPath(`${name}.png`);
    if (SCREENS_DIR) fs.mkdirSync(SCREENS_DIR, { recursive: true });
    await page.screenshot({ path: dest });
}

async function writeQigProxyConfig(dataRoot, proxyUrl) {
    const settingsPath = path.join(dataRoot, 'default-user', 'settings.json');
    let parsed = {};
    try {
        parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch { /* fresh */ }
    parsed.extension_settings = {
        ...(parsed.extension_settings || {}),
        'quick-image-gen': {
            enabled: true,
            provider: 'proxy',
            proxyUrl: `${proxyUrl}/v1/images/generations`,
            proxyKey: 'bk-e2e-key',
            proxyModel: 'bk-mock-painter',
            proxyEndpointMode: 'images_generations',
            proxySse: 'off',
            size: '1024x1024',
        },
    };
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(parsed, null, 2), 'utf8');
}

function assertCleanTapTargets(page, enabled = true) {
    if (!enabled) return Promise.resolve([]);
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const bad = [];
        if (!root) return ['no #bk-root'];
        const controls = root.querySelectorAll('button, select, input[type="range"], label.bk-as-check, label.bk-btn');
        for (const el of controls) {
            if (!el.getClientRects().length || el.hidden || el.closest('[hidden]')) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) continue;
            if (rect.height < 43.5) {
                bad.push(`${el.tagName.toLowerCase()}.${el.className || ''} height=${Math.round(rect.height)}`);
            }
        }
        return bad;
    });
}

let mockImageServer;
let customBgPng;
let qigBgPng;
let customSpritePng;

test.beforeAll(async () => {
    customBgPng = await makeCustomLandscapePng();
    qigBgPng = await makeQigHarbourPng();
    customSpritePng = await makeChromaCatSpritePng();
    mockImageServer = await startMockImageServer(qigBgPng, customSpritePng);
});

test.afterAll(async () => {
    await mockImageServer?.close();
});

for (const device of ['phone', 'desktop']) {
    test(`Phase 4B: Sprite & Background Studio, custom uploads, mocked QIG & Chronicle freeze on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        mockImageServer.requests.length = 0;

        // Fresh profiles save Quick Image Gen with its keyless default provider, which is ready to use,
        // so turn it off to check the honest 'not available' note.
        const { page } = await openAccount(app, {
            phone,
            activeConnection: false,
            configureSettings: saved => {
                saved.extension_settings = { ...(saved.extension_settings || {}), 'quick-image-gen': { enabled: false } };
            },
        });
        const pageErrors = [];
        const consoleErrors = [];
        page.on('pageerror', err => pageErrors.push(String(err)));
        page.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(`${msg.text()} ${msg.location()?.url || ''}`.trim());
        });

        await openMode(page);

        // 1. Entry point from Setup + honest unconfigured QIG status (never opens #qig-setup-wizard)
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Draft Keeper');
        const setupStudioBtn = page.locator(`${ROOT} .bk-setup .bk-asset-studio-open`);
        await expect(setupStudioBtn).toBeVisible();
        await expect(setupStudioBtn).toContainText('Prepare cast & sprites');
        await press(page, setupStudioBtn, phone);
        await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-row`).first()).toBeVisible({ timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-note`).first()).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`)).toHaveCount(0);
        await expect(page.locator('#qig-setup-wizard')).toHaveCount(0);
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await assertCleanTapTargets(page, phone)).toEqual([]);

        // Return to Setup with the draft intact -> Back to Hall -> start a fresh campaign
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await expect(page.locator('#bk-setup-name')).toHaveValue('Draft Keeper');
        await press(page, page.locator(`${ROOT} .bk-setup .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();

        await beginCampaign(page, { phone, name: 'Bramble Moss', tier: 'alley-cat', length: 'short' });

        // 2. Open Sprite & Background Studio from Table menu
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await expect(page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 15000 });

        // Upload a custom scene background on the Backgrounds tab
        await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`), phone);
        await press(page, page.locator(`${ROOT} .bk-as-tab[data-bk-source='upload']`), phone);
        await page.locator(`${ROOT} .bk-as-file-input`).setInputFiles({
            name: 'lantern-dusk.png',
            mimeType: 'image/png',
            buffer: customBgPng,
        });
        await expect(page.locator(`${ROOT} .bk-as-upload-submit`)).toBeEnabled();
        // Adjust focal sliders before saving
        const focalXSlider = page.locator(`${ROOT} .bk-as-range[aria-label="Horizontal framing percentage"]`);
        const focalYSlider = page.locator(`${ROOT} .bk-as-range[aria-label="Vertical framing percentage"]`);
        await focalXSlider.fill('62');
        await focalXSlider.dispatchEvent('input');
        await focalYSlider.fill('38');
        await focalYSlider.dispatchEvent('input');
        await press(page, page.locator(`${ROOT} .bk-as-upload-submit`), phone);
        await expect(page.locator(`${ROOT} .bk-as-card[data-bk-assigned='true']`)).toBeVisible({ timeout: 20000 });
        await expect.poll(() => page.evaluate(() => {
            const imgs = [...document.querySelectorAll('#bk-root .bk-as-frame-bg')];
            return imgs.length === 2 && imgs.every(img => img.src.includes('/api/boxes-and-kitties/campaigns/') && img.complete && img.naturalWidth > 0);
        })).toBe(true);
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await assertCleanTapTargets(page, phone)).toEqual([]);
        await saveScreen(page, info, `m4b-studio-bg-${device}`);

        // 3. Switch to Sprites, open the Game Master and upload a chroma-key sprite (cut out automatically)
        await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='sprites']`), phone);
        await press(page, page.locator(`${ROOT} .bk-ws-row[data-bk-key='gm']`), phone);
        await expect(page.locator(`${ROOT} .bk-ws-person[data-bk-key='gm']`)).toBeVisible({ timeout: 15000 });
        await page.locator(`${ROOT} .bk-ws-person .bk-as-file-input`).setInputFiles({
            name: 'bramble-gm.png',
            mimeType: 'image/png',
            buffer: customSpritePng,
        });
        await expect(page.locator(`${ROOT} .bk-ws-face[data-bk-face='neutral']`)).toHaveAttribute('data-bk-state', 'custom', { timeout: 20000 });
        await expect.poll(() => page.evaluate(() => {
            const img = document.querySelector('#bk-root .bk-ws-stand-img');
            return Boolean(img && img.src.includes('/api/boxes-and-kitties/campaigns/') && img.complete && img.naturalWidth > 0);
        })).toBe(true);
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await assertCleanTapTargets(page, phone)).toEqual([]);
        await saveScreen(page, info, `m4b-studio-sprite-${device}`);

        // 4. Return to Table and verify custom background + cut-out sprite render live
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });
        await expect.poll(() => page.evaluate(() => {
            const bg = document.querySelector('#bk-root .bk-stage-bg');
            const gm = document.querySelector('#bk-root .bk-gm-face:not([hidden])');
            return {
                bgLoaded: Boolean(bg && bg.src.includes('/api/boxes-and-kitties/campaigns/') && bg.complete && bg.naturalWidth > 0),
                gmLoaded: Boolean(gm && gm.src.includes('/api/boxes-and-kitties/campaigns/') && gm.complete && gm.naturalWidth > 0),
            };
        }), { timeout: 15000 }).toEqual({ bgLoaded: true, gmLoaded: true });
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4b-table-custom-${device}`);

        // Grab campaignId from the rendered asset URL for archived 409 check later
        const campaignId = await page.evaluate(() => {
            const bg = document.querySelector('#bk-root .bk-stage-bg');
            const match = bg?.src?.match(/\/campaigns\/([a-z2-7]{20})\/assets\//);
            return match ? match[1] : null;
        });
        expect(campaignId).toBeTruthy();

        // 5. Configure real local mock QIG proxy, open Studio from Table Studio, and generate a QIG scene background
        await writeQigProxyConfig(app.dataRoot, mockImageServer.url);
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
        await press(page, page.locator(`${ROOT} .bk-studio .bk-asset-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 15000 });

        await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`), phone);
        await press(page, page.locator(`${ROOT} .bk-as-tab[data-bk-source='qig']`), phone);
        await expect(page.locator(`${ROOT} .bk-as-status-card`)).toHaveAttribute('data-bk-ready', 'true', { timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-as-qig-generate`)).toBeEnabled();
        await page.locator(`${ROOT} .bk-as-textarea:not(#bk-as-art-instructions)`).fill('Misty harbour lighthouse beam over dark teal waves');
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4b-studio-qig-${device}`);

        const [genRes] = await Promise.all([
            page.waitForResponse(res => res.url().includes('/assets/generate') && res.request().method() === 'POST', { timeout: 20000 }),
            press(page, page.locator(`${ROOT} .bk-as-qig-generate`), phone),
        ]);
        const genBody = await genRes.json().catch(() => ({}));
        expect([201, 202], JSON.stringify(genBody)).toContain(genRes.status());
        await expect.poll(() => mockImageServer.requests.length, { timeout: 20000 }).toBeGreaterThan(0);
        await expect(page.locator(`${ROOT} .bk-as-card`)).toHaveCount(2, { timeout: 20000 });
        await expect(page.locator(`${ROOT} .bk-as-card[data-bk-assigned='true']`)).toContainText(/Quick Image Gen/i);

        // Return via Table Studio -> Table
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
        await press(page, page.locator(`${ROOT} .bk-studio .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });

        // 6. End campaign (Forfeit) -> Open Chronicle -> verify frozen artwork renders read-only
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-forfeit`), phone);
        const confirmBtn = page.locator('dialog.popup .popup-button-ok');
        await expect(confirmBtn).toBeVisible({ timeout: 10000 });
        await press(page, confirmBtn, phone);

        await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-ending-actions button`).first(), phone);
        await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 15000 });
        await expect.poll(() => page.evaluate(() => {
            const bg = document.querySelector('#bk-root .bk-chronicle-art-bg');
            const thumbs = [...document.querySelectorAll('#bk-root .bk-chronicle-art-thumb')];
            return {
                bgLoaded: Boolean(bg && bg.src.includes('/api/boxes-and-kitties/campaigns/') && bg.complete && bg.naturalWidth > 0),
                thumbCount: thumbs.length,
                thumbsLoaded: thumbs.length > 0 && thumbs.every(img => img.complete && img.naturalWidth > 0),
            };
        }), { timeout: 15000 }).toEqual({ bgLoaded: true, thumbCount: 1, thumbsLoaded: true });
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4b-chronicle-art-${device}`);

        // Verify archived campaign rejects any new asset mutation with 409 campaign_archived
        const csrfToken = await page.evaluate(async () => {
            const res = await fetch('/csrf-token');
            const body = await res.json();
            return body.token;
        });
        const archivedRes = await page.request.post(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(campaignId)}/assets/upload`, {
            headers: { 'X-CSRF-Token': csrfToken },
            data: { kind: 'background', data: 'data:image/png;base64,iVBORw0KGgo=' },
        });
        const archivedBody = await archivedRes.json().catch(() => ({}));
        expect({ status: archivedRes.status(), error: archivedBody.error }).toEqual({ status: 409, error: 'campaign_archived' });

        expect(pageErrors).toEqual([]);
        expect(consoleErrors).toEqual([]);
    });
}
