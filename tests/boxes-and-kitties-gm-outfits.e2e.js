/* global document */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    findEncounter,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    press,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCREENS_DIR = process.env.NECONYAN_BK_OUTFITS_SCREENS_DIR || '';
const ART_MANIFEST = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'src/boxes-and-kitties/art/manifest-v1.json'), 'utf8'),
);
const STAGED_CYBERPUNK_ZIP = '/tmp/opencode/neconyan-bk-art-staging/release-v1.1.0/bk-art-genre-cyberpunk-v1.1.0.zip';

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) {
        crc ^= buffer[i];
        for (let b = 0; b < 8; b += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
        const crc = crc32(data);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        localParts.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuf);

        offset += local.length + nameBuf.length + data.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function loadCyberpunkChapterPack() {
    const manifestChapter = ART_MANIFEST.chapters.find(c => c.id === 'genre-cyberpunk');
    if (fs.existsSync(STAGED_CYBERPUNK_ZIP)) {
        const zipBytes = fs.readFileSync(STAGED_CYBERPUNK_ZIP);
        if (sha256(zipBytes) === manifestChapter.sha256) {
            return { archive: manifestChapter.archive, zipBytes, override: null };
        }
    }
    const sampleWebp = fs.readFileSync(path.join(REPO_ROOT, 'public/img/boxes-and-kitties/core/gm-beau-neutral.webp'));
    const zipEntries = [];
    const files = [];
    for (const fileSpec of manifestChapter.files) {
        zipEntries.push({ name: fileSpec.file, data: sampleWebp });
        files.push({ ...fileSpec, bytes: sampleWebp.length, sha256: sha256(sampleWebp) });
    }
    const zipBytes = buildStoredZip(zipEntries);
    return {
        archive: manifestChapter.archive,
        zipBytes,
        override: { bytes: zipBytes.length, sha256: sha256(zipBytes), files },
    };
}

async function startLocalServer(handler) {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

async function saveScreen(page, info, name) {
    await page.evaluate(() => document.fonts.ready);
    const dest = SCREENS_DIR ? path.join(SCREENS_DIR, `${name}.png`) : info.outputPath(`${name}.png`);
    if (SCREENS_DIR) fs.mkdirSync(SCREENS_DIR, { recursive: true });
    await page.screenshot({ path: dest });
}

let artServer;
let chapterOverrides = null;

test.beforeAll(async () => {
    const cyberPack = loadCyberpunkChapterPack();
    if (cyberPack.override) {
        chapterOverrides = { 'genre-cyberpunk': cyberPack.override };
    }
    const archives = new Map([[`/${cyberPack.archive}`, cyberPack.zipBytes]]);
    artServer = await startLocalServer((req, res) => {
        const cleanPath = (req.url || '/').split('?')[0];
        const zip = archives.get(cleanPath);
        if (!zip) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) });
        res.end(zip);
    });
});

test.afterAll(async () => {
    await artServer?.close();
});

for (const device of ['phone', 'desktop']) {
    test(`GM Genre Outfits: Setup, Cyberpunk Table, Battle & Asset Studio on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';

        await app.stop('SIGTERM');
        const env = { NECONYAN_BK_ART_TEST_BASE_URL: artServer.url };
        if (chapterOverrides) env.NECONYAN_BK_ART_TEST_CHAPTERS_JSON = JSON.stringify(chapterOverrides);
        await app.start({ env });

        const { page } = await openAccount(app, { phone });
        await openMode(page);

        // 1. Setup: pick Cyberpunk ('neon-wake'), inspect Match GM outfit switch & uninstalled cue.
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        const neonCard = page.locator(`${ROOT} [data-bk-scenario='neon-wake']`);
        await neonCard.scrollIntoViewIfNeeded();
        await press(page, neonCard, phone);

        await goToSetupStep(page, 'gm', phone);
        const setupSwitch = page.locator('#bk-setup-match-gm-outfit');
        await expect(setupSwitch).toBeVisible();
        await expect(setupSwitch).toBeChecked();
        await expect(page.locator(`${ROOT} .bk-gm-outfit-hint`)).toContainText('Cyberpunk art pack');
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(`${ROOT} .bk-setup-gm-outfit`).scrollIntoViewIfNeeded();
        await saveScreen(page, info, `setup-gm-outfits-${device}`);

        // 2. Install genre-cyberpunk chapter via the live Art Packs endpoint.
        const installResult = await page.evaluate(async () => {
            const csrf = await fetch('/csrf-token').then(r => r.json());
            const res = await fetch('/api/boxes-and-kitties/art/packs/genre-cyberpunk/download', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.token },
                body: '{}',
            });
            return { status: res.status, body: await res.json() };
        });
        expect(installResult.status).toBe(200);
        expect(installResult.body?.pack?.installed).toBe(true);

        // Return to Hall and open Setup again so GM picker loads installed Cyberpunk previews.
        await press(page, page.locator(`${ROOT} .bk-setup .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await page.locator(`${ROOT} [data-bk-scenario='neon-wake']`).scrollIntoViewIfNeeded();
        await press(page, page.locator(`${ROOT} [data-bk-scenario='neon-wake']`), phone);

        await goToSetupStep(page, 'gm', phone);
        const beauPreviewSrc = await page.locator(`${ROOT} .bk-gm-card[data-bk-gm='beau'] img`).first().getAttribute('src');
        expect(beauPreviewSrc || '').toContain('gm-beau-cyberpunk-neutral');
        await expect(page.locator(`${ROOT} .bk-gm-outfit-hint`)).toContainText('Cyberpunk outfit');

        // Enable GM in the party so Beau fights beside us in Battle!
        await press(page, page.locator(`${ROOT} .bk-gm-story label`), phone);
        await expect(page.locator('#bk-setup-gm-story')).toBeChecked();

        // Fill character & begin campaign.
        await goToSetupStep(page, 'character', phone);
        const nameInput = page.locator(`${ROOT} #bk-setup-name`);
        if (await nameInput.isVisible()) {
            await nameInput.fill('Kira Vance');
        }
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator(`${ROOT} label[for='bk-setup-accept']`), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        // 3. Table stage: verify Cyberpunk GM sprite is loaded & healthy.
        await expect.poll(() => page.evaluate(() => {
            const stage = document.querySelector('#bk-root .bk-stage');
            const img = document.querySelector('#bk-root .bk-stage .bk-gm-face.is-shown')
                || document.querySelector('#bk-root .bk-stage .bk-gm-face');
            return {
                appearance: stage?.dataset?.bkGmAppearance || '',
                src: img?.getAttribute('src') || '',
                complete: Boolean(img?.complete),
                naturalWidth: img?.naturalWidth || 0,
            };
        }), { timeout: 15000 }).toMatchObject({
            appearance: expect.stringContaining('cyberpunk'),
            src: expect.stringContaining('gm-beau-cyberpunk-'),
            complete: true,
        });
        const stageWidth = await page.evaluate(() => {
            const img = document.querySelector('#bk-root .bk-stage .bk-gm-face.is-shown')
                || document.querySelector('#bk-root .bk-stage .bk-gm-face');
            return img?.naturalWidth || 0;
        });
        expect(stageWidth).toBeGreaterThan(0);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `table-cyberpunk-gm-${device}`);

        // 4. Asset Studio: open via Table Menu, verify outfit switch + Generate genre outfit button.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 30000 });

        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-as-tab`, { hasText: 'Sprites' }), phone);
        const gmNeutralSlot = page.locator(`${ROOT} .bk-asset-studio [data-bk-slot='gm:neutral']`);
        await expect(gmNeutralSlot).toBeVisible();
        await press(page, gmNeutralSlot, phone);

        const studioSwitch = page.locator('#bk-as-match-gm-outfit');
        await expect(studioSwitch).toBeVisible();
        await expect(studioSwitch).toBeChecked();
        await expect(page.locator(`${ROOT} .bk-as-gm-outfit`)).toContainText('Downloaded genre outfit');
        await expect(page.locator(`${ROOT} .bk-as-gm-outfit-gen`)).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(`${ROOT} .bk-as-gm-outfit`).scrollIntoViewIfNeeded();
        await saveScreen(page, info, `asset-studio-gm-outfit-${device}`);

        // Toggle Match GM outfit to genre OFF -> Classic outfit, then back ON -> Downloaded genre outfit.
        await press(page, page.locator(`${ROOT} label[for='bk-as-match-gm-outfit'], #bk-as-match-gm-outfit`).first(), phone);
        await expect(studioSwitch).not.toBeChecked({ timeout: 10000 });
        await expect(page.locator(`${ROOT} .bk-as-gm-outfit`)).toContainText('Classic outfit');

        await press(page, page.locator(`${ROOT} label[for='bk-as-match-gm-outfit'], #bk-as-match-gm-outfit`).first(), phone);
        await expect(studioSwitch).toBeChecked({ timeout: 10000 });
        await expect(page.locator(`${ROOT} .bk-as-gm-outfit`)).toContainText('Downloaded genre outfit');

        // Return to Table and enter Battle: verify Beau wears Cyberpunk combat sprite in battle!
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

        // 5. Battle: enter a fight and verify Beau wears Cyberpunk combat sprite in battle!
        const foundFight = await findEncounter(page, phone);
        expect(foundFight, 'Cyberpunk campaign offers a battle encounter').toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        await expect.poll(() => page.evaluate(() => {
            const imgs = [...document.querySelectorAll('#bk-root .bk-battle img')];
            const beauImg = imgs.find(el => (el.getAttribute('src') || '').includes('gm-beau-'));
            return {
                src: beauImg?.getAttribute('src') || '',
                complete: Boolean(beauImg?.complete),
                naturalWidth: beauImg?.naturalWidth || 0,
            };
        }), { timeout: 15000 }).toMatchObject({
            src: expect.stringContaining('gm-beau-cyberpunk-'),
            complete: true,
        });
        const battleGmCheck = await page.evaluate(() => {
            const imgs = [...document.querySelectorAll('#bk-root .bk-battle img')];
            const beauImg = imgs.find(el => (el.getAttribute('src') || '').includes('gm-beau-'));
            return {
                src: beauImg?.getAttribute('src') || '',
                naturalWidth: beauImg?.naturalWidth || 0,
            };
        });
        expect(battleGmCheck.src).not.toContain('core/gm-beau-neutral.webp');
        expect(battleGmCheck.naturalWidth).toBeGreaterThan(0);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => {
            document.querySelector('#bk-root .bk-arena, #bk-root .bk-battle-stage, #bk-root .bk-battle')?.scrollIntoView({ block: 'start' });
        });
        await saveScreen(page, info, `battle-cyberpunk-gm-${device}`);
    });
}
