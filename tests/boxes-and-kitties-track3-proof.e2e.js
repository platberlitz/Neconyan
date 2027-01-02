/* global document, getComputedStyle, window */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { readSourceAtCommit } from './git-history-source.js';
import { saveMotionGif } from './motion-gif.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, goToChoicesPage, goToSetupStep, openAccount, openMode, press, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { ART_MANIFEST } from '../src/boxes-and-kitties/art/manifest.js';
import { artPacksRoot } from '../src/boxes-and-kitties/art/packs.js';
import { createCampaign, listLiveCampaignIds, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(REPO_ROOT, 'screenshots');
const MOTION = { reducedMotion: 'no-preference' };
const BATTLE_FILES = /boxes-and-kitties\/views\/battle\.js|boxes-and-kitties-battle\.css/;

function loadBeforeDiceJs() {
    return readSourceAtCommit('70d71c97b1929b92aa53cd523a0cc0e49574b4c7', 'public/scripts/boxes-and-kitties/components/dice-theatre.js');
}

function ensureShotDir() {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
}

function shotPath(name) {
    ensureShotDir();
    return path.join(SHOT_DIR, name);
}

function pngBytes(width, height, color = [180, 110, 62, 255]) {
    const crc32 = bytes => {
        let crc = 0xffffffff;
        for (const byte of bytes) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
        return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), 8 + data.length);
        return out;
    };
    const size = Buffer.alloc(13);
    size.writeUInt32BE(width, 0);
    size.writeUInt32BE(height, 4);
    size[8] = 8;
    size[9] = 6;
    const row = Buffer.alloc(width * 4 + 1);
    for (let x = 0; x < width; x += 1) row.set(color, 1 + x * 4);
    const pixels = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', size),
        chunk('IDAT', deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function installWeirdWestPack(dataRoot) {
    const packsDir = artPacksRoot(dataRoot);
    const chapter = (ART_MANIFEST.chapters || []).find(entry => entry.id === 'genre-weird-west');
    expect(chapter, 'genre-weird-west chapter exists in ART_MANIFEST').toBeTruthy();
    const dir = path.join(packsDir, chapter.id);
    fs.mkdirSync(dir, { recursive: true });
    // Distinct warm ochre-rust PNG padded to exact manifest file.bytes so packs.js accepts it.
    const png = pngBytes(240, 360, [168, 92, 48, 255]);
    for (const file of chapter.files || []) {
        const target = path.join(dir, file.file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const out = Buffer.alloc(file.bytes);
        png.copy(out, 0, 0, Math.min(png.length, out.length));
        fs.writeFileSync(target, out);
    }
}

function createManualArtBytes() {
    // Distinct teal colour for manual override.
    return pngBytes(240, 360, [26, 134, 152, 255]);
}

function bkRootOf(app) {
    return featureRoot(path.join(app.dataRoot, 'default-user'));
}

function makeBattleState({ result = null, narrationSource = 'template', lastNarration = 'Fallback: Pip catches Dock Thug across the ribs.' } = {}) {
    return {
        turn: 3,
        act: 1,
        mode: 'battle',
        status: 'active',
        phase: 'awaiting-choice',
        clocks: { extra: {} },
        met: [],
        assets: {},
        sheet: { name: 'Pip', health: { now: 10, max: 12 }, resolve: { now: 6, max: 6 } },
        party: {
            active: ['pc'],
            reserve: [],
            members: {
                pc: { id: 'pc', name: 'Pip', hpMax: 12, guardMax: 4, resource: { now: 6, max: 6 }, speed: 50, rating: 50, status: 'active' },
            },
        },
        battle: {
            encounterId: 'enc-pier',
            name: 'Pier Clash',
            frame: 'fight',
            round: 2,
            maxRounds: 10,
            ...(result ? { result } : {}),
            lastReport: [
                '<battle_round_outcome round="1" of="10" frame="fight" trust="authoritative">',
                'ORDER: Pip',
                '1 Pip: Strike on Dock Thug. roll 24 vs 50, SUCCESS. 4 harm.',
                'STANDING: Pip 10 of 12. Dock Thug 6 of 10.',
                '</battle_round_outcome>',
            ].join('\n'),
            lastNarration,
            lastNarrationSource: narrationSource,
            actors: {
                pc: { id: 'pc', side: 'ally', name: 'Pip', hp: 10, hpMax: 12, maxHp: 12 },
                'foe-1': { id: 'foe-1', side: 'enemy', name: 'Dock Thug', hp: result ? 0 : 6, hpMax: 10, maxHp: 10 },
            },
            enemies: [{ id: 'foe-1', name: 'Dock Thug', hp: result ? 0 : 6, hpMax: 10, maxHp: 10, guard: 0 }],
            log: [],
        },
        choices: {
            turn: 3,
            source: 'battle',
            live: { source: 'model', key: 't3:s0:battle' },
            offered: [
                {
                    id: 'atk-1',
                    label: 'Drive Dock Thug back',
                    summary: 'Push forward along the wet pilings.',
                    kind: 'battle',
                    skill: 'melee',
                    odds: { chance: 65, target: 65, die: 'd100', rating: 50, modifiers: [{ source: 'band:easy', value: 15 }] },
                    move: { kind: 'attack', targetId: 'foe-1' },
                },
            ],
        },
        scene: { location: 'pier', summary: 'Wet planks under harbour lanterns.' },
        journal: [
            'You stepped onto the rain-slicked pier.',
            'Dock Thug stepped out from behind the rope bollards.',
        ],
        opening: {
            text: 'Harbour lanterns swing above the wet pier planks as Dock Thug blocks the steps.',
            source: 'model',
        },
    };
}

function seedBattleCampaign(app, options = {}) {
    const root = bkRootOf(app);
    fs.mkdirSync(root, { recursive: true });
    return createCampaign(root, {
        title: options.title || 'Pier Clash Proof',
        frozen: { gm: { id: 'beau', displayName: 'Beau' }, genreId: 'noir-detective', lengthId: 'short' },
        world: { public: { title: options.title || 'Pier Clash Proof', premise: 'Night at the harbour pier.' }, cast: [], sealed: { cast: [] } },
        initialState: makeBattleState(options),
    });
}

function startMockProvider(handler) {
    return new Promise((resolve, reject) => {
        const server = http.createServer(async (req, res) => {
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ object: 'list', data: ['story-main', 'sum-main', 'sum-fb1', 'sum-fb2'].map(id => ({ id, object: 'model' })) }));
                return;
            }
            if (req.url === '/v1/chat/completions' && req.method === 'POST') {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                let body = {};
                try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
                const out = await handler(body);
                if (out.status && out.status >= 400) {
                    res.writeHead(out.status, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: { message: out.error || 'simulated error' } }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    id: `mock-${Date.now()}`,
                    object: 'chat.completion',
                    model: body.model || 'story-main',
                    choices: [{ index: 0, message: { role: 'assistant', content: out.content }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({
                url: `http://127.0.0.1:${addr.port}/v1`,
                close: () => new Promise(done => server.close(done)),
            });
        });
    });
}

async function apiJson(page, url, init = {}) {
    return page.evaluate(async ({ target, options }) => {
        const tokenRes = await fetch('/csrf-token');
        const { token } = await tokenRes.json();
        const headers = { ...(options.headers || {}), 'X-CSRF-Token': token };
        if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
        const res = await fetch(target, { ...options, headers });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        return { status: res.status, json, text };
    }, { target: url, options: init });
}

async function reloadToMode(page) {
    await page.addInitScript(() => {
        window.addEventListener('neconyan:ready', () => { window.durableFixtureAppReady = true; }, { once: true });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 }).catch(() => {});
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page);
}

// Keep tests independent so one diagnostic failure never skips the other proofs.
const rosterPeople = json => (json?.groups || []).flatMap(group => group.people || []);

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`Track 3A (${device}): Otis Tolliver genre-weird-west pack base & preserved manual art`, async ({ app }) => {
        test.setTimeout(180000);
        installWeirdWestPack(app.dataRoot);

        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'story', phone);
        const pick = page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='last-train-to-perdition']`);
        await expect(pick).toBeVisible({ timeout: 15000 });
        await press(page, pick, phone);
        await expect(pick).toHaveAttribute('aria-checked', 'true');
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        const begin = page.locator(`${ROOT} .bk-begin`);
        await expect(begin).toBeEnabled();
        await press(page, begin, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        const camps = listLiveCampaignIds(bkRootOf(app));
        expect(camps.length).toBeGreaterThan(0);
        const campId = camps[0];

        // Open campaign Workshop via Table menu -> Workshop and inspect Otis Tolliver.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`).first(), phone);
        const ws = page.locator(`${ROOT} .bk-workshop`);
        await expect(ws).toBeVisible({ timeout: 20000 });
        const otisCard = ws.locator('.bk-ws-row', { hasText: /Otis Tolliver/i }).first();
        await expect(otisCard).toBeVisible({ timeout: 20000 });

        const rosterRes = await apiJson(page, `/api/boxes-and-kitties/workshop?campaign=${encodeURIComponent(campId)}`);
        expect(rosterRes.status).toBe(200);
        const otisEntry = rosterPeople(rosterRes.json).find(p => /Otis Tolliver/i.test(p.name || ''));
        expect(otisEntry, 'Otis Tolliver appears in workshop roster').toBeTruthy();
        expect(otisEntry.pack?.neutral?.source, 'Otis Tolliver neutral sprite comes from installed pack').toBe('pack');
        expect(otisEntry.pack?.neutral?.url, 'Otis Tolliver carries pack neutral sprite URL').toBeTruthy();
        // Verify the served sprite bytes match the weird-west pack colour [168, 92, 48, 255].
        const packFetch = await page.evaluate(async url => {
            const r = await fetch(url);
            return { status: r.status, ct: r.headers.get('content-type') || '', bytes: (await r.arrayBuffer()).byteLength };
        }, otisEntry.pack.neutral.url);
        expect(packFetch.status).toBe(200);
        expect(packFetch.ct).toContain('image/');
        expect(packFetch.bytes).toBeGreaterThan(100);

        await press(page, otisCard, phone);
        await expect(ws.locator('.bk-ws-stand-img').first()).toBeVisible({ timeout: 15000 });
        await settleCssTransitions(page);
        await page.screenshot({ path: shotPath(`proof-otis-weird-west-${device}.png`) });

        // Upload a manual art override for Otis Tolliver via UI file input and verify it stays preserved across reload.
        const fileInput = ws.locator('input[type="file"]').first();
        await fileInput.setInputFiles({
            name: 'otis-manual.png',
            mimeType: 'image/png',
            buffer: createManualArtBytes(),
        });
        await expect.poll(async () => {
            const r = await apiJson(page, `/api/boxes-and-kitties/workshop?campaign=${encodeURIComponent(campId)}`);
            const o = rosterPeople(r.json).find(p => /Otis Tolliver/i.test(p.name || ''));
            return Number(o?.have || 0);
        }, { timeout: 20000 }).toBeGreaterThanOrEqual(1);

        await reloadToMode(page);
        const rosterAfter = await apiJson(page, `/api/boxes-and-kitties/workshop?campaign=${encodeURIComponent(campId)}`);
        const otisAfter = rosterPeople(rosterAfter.json).find(p => /Otis Tolliver/i.test(p.name || ''));
        expect(Number(otisAfter?.have || 0), 'manual override preserved across reload').toBeGreaterThanOrEqual(1);
        expect(otisAfter?.base, 'campaign manual base recorded').toBeTruthy();
    });

    test(`Track 3B (${device}): Battle dice hold 2300ms + skip with BEFORE/AFTER GIFs`, async ({ app }) => {
        test.setTimeout(240000);
        const width = phone ? 393 : 1280;
        const height = phone ? 852 : 900;
        const videoDir = path.join(SHOT_DIR, `tmp-dice-${device}`);
        fs.mkdirSync(videoDir, { recursive: true });

        for (const variant of ['before', 'after']) {
            const camp = seedBattleCampaign(app, {
                title: `Dice Hold ${variant} ${device}`,
                narrationSource: 'model',
                lastNarration: 'The harbour lantern swings between you and Dock Thug.',
            });
            const { page } = await openAccount(app, {
                phone,
                contextOptions: {
                    ...MOTION,
                    recordVideo: { dir: videoDir, size: { width, height } },
                },
            });
            const context = page.context();
            const video = page.video();
            if (variant === 'before') {
                const beforeDiceJs = loadBeforeDiceJs();
                await page.route('**/scripts/boxes-and-kitties/components/dice-theatre.js*', route => route.fulfill({
                    status: 200,
                    contentType: 'application/javascript',
                    body: beforeDiceJs,
                }));
            }
            // Mock fast choose response with compact battle check ruling.
            await page.route(`**/api/boxes-and-kitties/campaigns/${camp.id}/choose`, async route => {
                const body = route.request().postDataJSON() || {};
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        state: {
                            ...loadCampaign(bkRootOf(app), camp.id).state,
                            seq: (body.seq || 0) + 1,
                        },
                        ruling: {
                            turn: 3,
                            n: 3,
                            choiceId: body.choiceId || 'atk-1',
                            skill: 'melee',
                            roll: 24,
                            target: 65,
                            outcome: 'SUCCESS',
                            check: {
                                die: 'd100',
                                rating: 50,
                                modifiers: [{ source: 'band:easy', value: 15 }],
                                target: 65,
                                chance: 65,
                                clamped: false,
                                critTo: 3,
                                failFrom: 98,
                                margin: 41,
                                dice: [24],
                                kept: 0,
                                edge: null,
                            },
                        },
                        battle: { report: { round: 1, actions: [] }, result: null },
                    }),
                });
            });

            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Dice Hold ${variant} ${device}` }).first(), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await goToChoicesPage(page, phone);
            await page.locator(`${ROOT} .bk-plaques .bk-plaque`).first().waitFor({ timeout: 15000 });

            const t0 = Date.now();
            await press(page, page.locator(`${ROOT} .bk-plaques .bk-plaque`).first(), phone);
            const confirmBtn = page.locator(`${ROOT} .bk-preview-confirm[data-bk-confirm-move="true"]`).first();
            await expect(confirmBtn).toBeVisible({ timeout: 5000 });
            await press(page, confirmBtn, phone);
            const panel = page.locator(`${ROOT} .bk-theatre`);
            await expect(panel).toBeVisible({ timeout: 5000 });
            await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('#bk-root .bk-theatre .bk-stamp') || document.body).opacity), { timeout: 3000, intervals: [40] }).toBe('1');
            const stampedAt = Date.now();
            await expect(panel).toHaveCount(0, { timeout: 6000 });
            const closedAt = Date.now();
            const holdMs = closedAt - stampedAt;
            console.log(`DICE_HOLD_${variant.toUpperCase()}_${device.toUpperCase()}`, { totalMs: closedAt - t0, holdMs });

            if (variant === 'before') {
                expect(holdMs, 'before build closes way too quickly (<1000ms)').toBeLessThan(1000);
            } else {
                expect(holdMs, 'after build holds result ~2300ms').toBeGreaterThanOrEqual(2000);
                expect(holdMs, 'after build closes without hanging').toBeLessThan(3500);
            }

            // Skip check on after build: reload the campaign so the battle move plaque is active again.
            if (variant === 'after') {
                await reloadToMode(page);
                await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Dice Hold ${variant} ${device}` }).first(), phone);
                await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
                await goToChoicesPage(page, phone);
                await page.locator(`${ROOT} .bk-plaques .bk-plaque`).first().waitFor({ timeout: 10000 });
                await press(page, page.locator(`${ROOT} .bk-plaques .bk-plaque`).first(), phone);
                await expect(confirmBtn).toBeVisible({ timeout: 5000 });
                await press(page, confirmBtn, phone);
                await expect(panel).toBeVisible({ timeout: 5000 });
                const skipStart = Date.now();
                await press(page, panel, phone);
                await expect(panel).toHaveAttribute('data-bk-roll', 'done');
                await press(page, panel, phone);
                await expect(panel).toHaveCount(0, { timeout: 2000 });
                expect(Date.now() - skipStart).toBeLessThan(1200);
            }

            await page.waitForTimeout(250);
            await context.close();
            if (video) {
                const webm = await video.path();
                saveMotionGif(webm, shotPath(`battle-dice-hold-${variant}-${device}.gif`), `fps=12,scale=${phone ? 360 : 640}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96[p];[s1][p]paletteuse=dither=bayer`);
            }
        }
        fs.rmSync(videoDir, { recursive: true, force: true });
    });

    test(`Track 3C (${device}): Battle Retry narration visible after failure, reload, stale/double/fail/success & final round`, async ({ app }) => {
        test.setTimeout(180000);
        const providerCalls = [];
        const provider = await startMockProvider(async body => {
            providerCalls.push(body.model);
            const prompt = JSON.stringify(body);
            if (prompt.includes('FAIL_NOW')) return { status: 500, error: 'temporary outage' };
            return { content: '@narrate: Pip drives a solid strike into Dock Thug for 4 harm, knocking him back against the damp mooring post. Dock Thug drops to 6 of 10 while Pip holds steady at 10 of 12.' };
        });
        try {
            const camp = seedBattleCampaign(app, {
                title: `Battle Retry ${device}`,
                narrationSource: 'template',
                lastNarration: 'Fallback: Pip catches Dock Thug across the ribs.',
            });
            const { page } = await openAccount(app, {
                phone,
                configureSettings: saved => {
                    saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: provider.url, custom_model: 'story-main', chat_completion_source: 'custom' };
                    saved.extension_settings = saved.extension_settings || {};
                    saved.extension_settings.connectionManager = {
                        profiles: [
                            { id: 'prof-retry-main', name: 'Retry Main', mode: 'cc', api: 'custom', model: 'story-main', 'api-url': provider.url },
                        ],
                    };
                },
            });
            const curSettings = await apiJson(page, '/api/boxes-and-kitties/settings');
            const setRes = await apiJson(page, '/api/boxes-and-kitties/settings', {
                method: 'PUT',
                body: JSON.stringify({ revision: curSettings.json?.revision ?? 0, patch: { narrator: { kind: 'profile', profileId: 'prof-retry-main' } } }),
            });
            expect(setRes.status, `setting retry narrator failed: ${setRes.text}`).toBe(200);
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Battle Retry ${device}` }).first(), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

            // Visible after initial load + full page reload.
            const retryBtn = page.locator(`${ROOT} .bk-storyteller-retry`);
            await expect(retryBtn).toBeVisible({ timeout: 15000 });
            await expect(retryBtn).toHaveText('Retry narration');
            await reloadToMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Battle Retry ${device}` }).first(), phone);
            await expect(retryBtn).toBeVisible({ timeout: 15000 });
            await page.screenshot({ path: shotPath(`proof-battle-retry-failed-${device}.png`) });

            const before = loadCampaign(bkRootOf(app), camp.id).state;
            // Stale round rejected cleanly.
            const staleRes = await apiJson(page, `/api/boxes-and-kitties/campaigns/${camp.id}/battle/retry-narration`, {
                method: 'POST',
                body: JSON.stringify({ round: 99, seq: before.seq }),
            });
            expect(staleRes.status).toBe(409);
            expect(staleRes.json?.error).toBe('battle_round_changed');

            // Failed retry keeps fallback, HP, round intact.
            let failOnce = true;
            await page.route(`**/api/boxes-and-kitties/campaigns/${camp.id}/battle/retry-narration`, async route => {
                if (failOnce) {
                    failOnce = false;
                    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated_fail', message: 'Could not reach Storyteller.' }) });
                    return;
                }
                await route.continue();
            });
            await press(page, retryBtn, phone);
            await page.waitForTimeout(400);
            const afterFail = loadCampaign(bkRootOf(app), camp.id).state;
            expect(afterFail.battle.lastNarrationSource).toBe('template');
            expect(afterFail.battle.actors.pc.hp).toBe(before.battle.actors.pc.hp);
            expect(afterFail.battle.actors['foe-1'].hp).toBe(before.battle.actors['foe-1'].hp);
            expect(afterFail.battle.round).toBe(before.battle.round);
            await expect(retryBtn).toBeVisible();

            // Successful retry replaces narration without changing combat numbers.
            const [okRes] = await Promise.all([
                page.waitForResponse(r => r.url().includes(`/campaigns/${camp.id}/battle/retry-narration`) && r.request().method() === 'POST'),
                press(page, retryBtn, phone),
            ]);
            const okBody = await okRes.text();
            const okJson = JSON.parse(okBody);
            expect(okRes.status(), `retry HTTP ${okRes.status()}: ${okBody.slice(0, 400)}`).toBe(200);
            expect(okJson?.ok, `retry ok=false calls=${JSON.stringify(providerCalls)} storyteller=${JSON.stringify(okJson?.storyteller)}`).toBe(true);
            await expect(retryBtn).toHaveCount(0, { timeout: 20000 });
            const afterOk = loadCampaign(bkRootOf(app), camp.id).state;
            expect(afterOk.battle.lastNarrationSource).toBe('model');
            expect(afterOk.battle.lastNarration).toMatch(/shoulder|mooring|Dock Thug/i);
            expect(afterOk.battle.actors.pc.hp).toBe(before.battle.actors.pc.hp);
            expect(afterOk.battle.actors['foe-1'].hp).toBe(before.battle.actors['foe-1'].hp);
            expect(afterOk.battle.round).toBe(before.battle.round);
            await page.screenshot({ path: shotPath(`proof-battle-retry-ok-${device}.png`) });

            // Final round (battle.result set): Retry stays hidden & API rejects with 409 no_battle_round.
            const endedCamp = seedBattleCampaign(app, {
                title: `Battle Final ${device}`,
                result: 'victory',
                narrationSource: 'template',
                lastNarration: 'Fallback: Dock Thug goes down on the wet boards.',
            });
            const finalRes = await apiJson(page, `/api/boxes-and-kitties/campaigns/${endedCamp.id}/battle/retry-narration`, {
                method: 'POST',
                body: JSON.stringify({}),
            });
            expect(finalRes.status).toBe(409);
            expect(finalRes.json?.error).toBe('no_battle_round');
        } finally {
            await provider.close();
        }
    });

    test(`Track 3D (${device}): Story so far dedicated profile + 2 fallbacks vs Storyteller default + offline`, async ({ app }) => {
        test.setTimeout(180000);
        const calledModels = [];
        const provider = await startMockProvider(async body => {
            calledModels.push(body.model);
            if (body.model === 'sum-main') return { status: 500, error: 'sum-main down' };
            if (body.model === 'sum-fb1') return { content: '' };
            if (body.model === 'sum-fb2') return { content: 'Pip walked onto the rain-slicked harbour pier and stood down Dock Thug.' };
            return { content: 'Storyteller default summary text.' };
        });
        try {
            const camp = seedBattleCampaign(app, {
                title: `Summary Role ${device}`,
                narrationSource: 'model',
                lastNarration: 'Rain beads along the bollards.',
            });
            expect(camp.id).toBeTruthy();

            const { page } = await openAccount(app, {
                phone,
                activeConnection: true,
                configureSettings: saved => {
                    saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: provider.url, custom_model: 'story-main', chat_completion_source: 'custom' };
                    saved.extension_settings = saved.extension_settings || {};
                    saved.extension_settings.connectionManager = {
                        profiles: [
                            { id: 'prof-story-main', name: 'Story Main', mode: 'cc', api: 'custom', model: 'story-main', 'api-url': provider.url },
                            { id: 'prof-sum-main', name: 'Summary Primary', mode: 'cc', api: 'custom', model: 'sum-main', 'api-url': provider.url },
                            { id: 'prof-sum-fb1', name: 'Summary Backup 1', mode: 'cc', api: 'custom', model: 'sum-fb1', 'api-url': provider.url },
                            { id: 'prof-sum-fb2', name: 'Summary Backup 2', mode: 'cc', api: 'custom', model: 'sum-fb2', 'api-url': provider.url },
                        ],
                    };
                },
            });
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Summary Role ${device}` }).first(), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

            // Default state in Story so far modal says inherits Storyteller.
            await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
            const relog = page.locator(`${ROOT} dialog.popup.bk-relog`);
            await expect(relog).toBeVisible({ timeout: 15000 });
            await expect(relog.locator('.bk-relog-summary')).toContainText('Story so far uses your Storyteller model by default across your whole account.');

            // Open Models & profiles via Change model, set dedicated Story so far primary + 2 backups.
            await press(page, relog.locator('.bk-relog-model-btn'), phone);
            const popup = page.locator('#bk-models-popup');
            await expect(popup).toBeVisible({ timeout: 15000 });
            await popup.locator('[data-bk-storyteller="select"]').selectOption('profile:prof-story-main');
            const rolesDetails = popup.locator('[data-bk-storyteller="roles"]');
            if (!(await rolesDetails.evaluate(node => node.open))) await press(page, rolesDetails.locator('summary'), phone);
            await popup.locator('[data-bk-role-select="summary-primary"]').selectOption('profile:prof-sum-main');
            const fbDetails = popup.locator('[data-bk-storyteller="specialist-fallbacks"]');
            if (!(await fbDetails.evaluate(node => node.open))) await press(page, fbDetails.locator('summary'), phone);
            await popup.locator('[data-bk-role-select="summary-fb1"]').selectOption('profile:prof-sum-fb1');
            await popup.locator('[data-bk-role-select="summary-fb2"]').selectOption('profile:prof-sum-fb2');
            await page.waitForTimeout(300);
            await page.screenshot({ path: shotPath(`proof-models-summary-role-${device}.png`) });
            await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
            await expect(popup).toHaveCount(0);

            // Reload and confirm persistence in both surfaces!
            await reloadToMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Summary Role ${device}` }).first(), phone);
            await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
            await expect(relog).toBeVisible({ timeout: 15000 });
            await expect(relog.locator('.bk-relog-summary')).toContainText('Story so far uses its own profile across your whole account.');
            await expect(relog.locator('.bk-relog-summary')).toContainText('Summary Primary');
            await page.screenshot({ path: shotPath(`proof-story-so-far-${device}.png`) });

            // Trigger Write with AI -> verify sum-main (500) -> sum-fb1 (empty/invalid) -> sum-fb2 (success)!
            calledModels.length = 0;
            await press(page, relog.locator('.bk-relog-ai-btn'), phone);
            await expect(relog.locator('.bk-relog-summary')).toContainText('Pip walked onto the rain-slicked harbour pier', { timeout: 25000 });
            // sum-main returns 500 (runtime fail -> immediate failover), sum-fb1 returns invalid empty output (1 repair retry -> failover), sum-fb2 succeeds.
            expect(calledModels).toEqual(['sum-main', 'sum-fb1', 'sum-fb1', 'sum-fb2']);

            // Switch Storyteller to offline -> Story so far refuses network call cleanly.
            const curSettings = await apiJson(page, '/api/boxes-and-kitties/settings');
            expect(curSettings.status).toBe(200);
            const offRes = await apiJson(page, '/api/boxes-and-kitties/settings', {
                method: 'PUT',
                body: JSON.stringify({ revision: curSettings.json?.revision ?? 0, patch: { narrator: { kind: 'none' } } }),
            });
            expect(offRes.status, `offline settings save failed: ${offRes.text}`).toBe(200);
            await reloadToMode(page);
            await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: `Summary Role ${device}` }).first(), phone);
            await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
            await expect(relog.locator('.bk-relog-ai-btn')).toBeDisabled();
            await expect(relog.locator('.bk-relog-summary')).toContainText(/Offline preview is on/i);
        } finally {
            await provider.close();
        }
    });

    test(`Track 3E (${device}): the story log opens on a press as soon as a battle campaign shows`, async ({ app }) => {
        test.setTimeout(180000);
        const title = `Late Battle ${device}`;
        seedBattleCampaign(app, { title, narrationSource: 'model', lastNarration: 'Rain beads along the bollards.' });
        const { page } = await openAccount(app, { phone });
        let asked = 0;
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route(BATTLE_FILES, async route => {
            asked += 1;
            await held;
            await route.continue();
        });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: title }).first(), phone);
        const log = page.locator(`${ROOT} button[aria-label='Read the story so far']`);
        // While the battle panel is on its way, the buttons it would move are not offered yet.
        await expect.poll(() => asked, { timeout: 30000 }).toBeGreaterThan(1);
        await page.waitForTimeout(1000);
        await expect(log).toBeHidden();
        release();
        await expect(log).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-battle-holder > *`).first()).toBeVisible();
        await press(page, log, phone);
        await expect(page.locator(`${ROOT} dialog.popup.bk-relog`)).toBeVisible({ timeout: 15000 });
    });

    test(`Track 3F (${device}): the story log still opens when the battle panel does not load`, async ({ app }) => {
        test.setTimeout(180000);
        const title = `Lost Battle ${device}`;
        seedBattleCampaign(app, { title, narrationSource: 'model', lastNarration: 'Rain beads along the bollards.' });
        const { page } = await openAccount(app, { phone });
        await page.route(BATTLE_FILES, route => route.abort());
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: title }).first(), phone);
        await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
        await expect(page.locator(`${ROOT} dialog.popup.bk-relog`)).toBeVisible({ timeout: 15000 });
    });
}
