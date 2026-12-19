/* global document, window */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, press, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Phase 4 Wave 4A browser coverage:
// - M4.1 Downloadable Art Packs manager + downloaded scene art on Table
// - M4.2 Read-only Lorebook attachment in Setup + Journal/Sheet hits
// - M4.3 Pre-generation Web Search toggle in Setup + collapsible citations on Table/Journal

test.describe.configure({ mode: 'serial' });

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCREENS_DIR = process.env.NECONYAN_BK_M4A_SCREENS_DIR || '';
const ART_MANIFEST = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'src/boxes-and-kitties/art/manifest-v1.json'), 'utf8'),
);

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
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        localParts.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuf);

        offset += local.length + nameBuf.length + data.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeMockChapterPack(chapterId) {
    const manifestChapter = ART_MANIFEST.chapters.find(c => c.id === chapterId);
    const sampleWebp = fs.readFileSync(path.join(REPO_ROOT, 'public/img/boxes-and-kitties/core/bg-cm-tea-shop.webp'));
    const zipEntries = [];
    const files = [];
    for (const fileSpec of manifestChapter.files) {
        zipEntries.push({ name: fileSpec.file, data: sampleWebp });
        files.push({
            ...fileSpec,
            bytes: sampleWebp.length,
            sha256: sha256(sampleWebp),
        });
    }
    const zipBytes = buildStoredZip(zipEntries);
    return {
        archive: manifestChapter.archive,
        zipBytes,
        override: {
            bytes: zipBytes.length,
            sha256: sha256(zipBytes),
            files,
        },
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

function createStorytellerMock(seenPrompts) {
    return body => {
        const prompt = (body.messages || []).map(m => String(m?.content || '')).join('\n');
        seenPrompts.push(prompt);
        let content;
        if (/Open the story\./.test(prompt)) {
            content = 'Rain taps against the leaded panes of the Brass Teapot as Mrs. Pidgeon lowers the silver strainer and slides a folded telegram across the oak counter.';
        } else if (/Narrate this turn:/.test(prompt)) {
            content = 'The kettle whistles low while you inspect the wax seal, uncovering a smudge of harbour chalk beneath the ribbon.';
        } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
            content = '- The tea shop bell chimes as rain gathers at the sill.\n- The clue under the counter points toward the harbour bell.\n- The next choice lies open before you.';
        } else {
            content = '{}';
        }
        return {
            id: `bk-m4a-${seenPrompts.length}`,
            object: 'chat.completion',
            model: body.model || 'conversation-fixture',
            choices: [{
                index: 0,
                message: { role: 'assistant', content },
                finish_reason: 'stop',
            }],
        };
    };
}

let artServer;
let searchServer;
let chapterOverrides;
let searchQueries = [];

test.beforeAll(async () => {
    const cozyPack = makeMockChapterPack('genre-cosy-mystery');
    const gothicPack = makeMockChapterPack('genre-gothic-horror');
    chapterOverrides = {
        'genre-cosy-mystery': cozyPack.override,
        'genre-gothic-horror': gothicPack.override,
    };
    const archives = new Map([
        [`/${cozyPack.archive}`, cozyPack.zipBytes],
        [`/${gothicPack.archive}`, gothicPack.zipBytes],
    ]);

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

    searchServer = await startLocalServer((req, res) => {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        searchQueries.push(parsed.searchParams.get('q') || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            results: [
                {
                    title: 'Georgian Tea Room Etiquette',
                    url: 'https://example.org/georgian-tea-room',
                    content: 'Loose-leaf Assam was steeped in warmed stoneware pots and served with silver strainers.',
                },
                {
                    title: 'Coastal Bell Towers of Devon',
                    url: 'https://example.org/devon-bell-towers',
                    content: 'Harbour parish bells sounded fog warnings in three-beat intervals.',
                },
            ],
        }));
    });
});

test.afterAll(async () => {
    await artServer?.close();
    await searchServer?.close();
});

for (const device of ['phone', 'desktop']) {
    test(`Phase 4A: Art Packs, Lorebooks, and Web Search on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const seenPrompts = [];
        searchQueries = [];

        // Restart the disposable server with local mock pack & loopback search env enabled.
        await app.stop('SIGTERM');
        await app.start({
            env: {
                NECONYAN_BK_ART_TEST_BASE_URL: artServer.url,
                NECONYAN_BK_ART_TEST_CHAPTERS_JSON: JSON.stringify(chapterOverrides),
                NECONYAN_BK_WEB_SEARCH_TEST_ALLOW_PRIVATE: '1',
            },
        });

        app.provider.mode.reply = createStorytellerMock(seenPrompts);

        // Seed a read-only Neconyan Lorebook and Scratchpad Web Search config for default-user.
        const userDir = path.join(app.dataRoot, 'default-user');
        const worldsDir = path.join(userDir, 'worlds');
        const scratchpadDir = path.join(userDir, 'scratchpad');
        fs.mkdirSync(worldsDir, { recursive: true });
        fs.mkdirSync(scratchpadDir, { recursive: true });

        fs.writeFileSync(path.join(worldsDir, 'Ashford Almanac.json'), JSON.stringify({
            entries: {
                0: {
                    uid: 0,
                    key: [],
                    comment: 'Ashford Bell Charter',
                    content: 'Every parish tea house in Ashford keeps an emergency tin of Ceylon leaf for harbour watchmen.',
                    constant: true,
                    disable: false,
                    order: 100,
                },
                1: {
                    uid: 1,
                    key: ['tea', 'lantern', 'shop', 'harbour', 'bell'],
                    comment: 'Brass Teapot Rumours',
                    content: 'Smugglers once passed notes wrapped inside tea-tin wax seals along the lower quay.',
                    constant: false,
                    disable: false,
                    order: 90,
                },
            },
        }, null, 2));

        fs.writeFileSync(path.join(scratchpadDir, 'web-search.json'), JSON.stringify({
            version: 1,
            revision: 1,
            provider: 'searxng',
            searxngUrl: searchServer.url,
            customUrl: '',
            customHeader: '',
            results: 4,
        }, null, 2));

        const { page } = await openAccount(app, { phone, activeConnection: true });
        await openMode(page);

        // 1. M4.1 - Art Packs Manager: open from Hall, download Cosy Mystery pack, verify status & layout
        const workshopBtn = page.locator(`${ROOT} .bk-workshop-open`);
        await expect(workshopBtn).toBeVisible();
        await press(page, workshopBtn, phone);
        const artBtn = page.locator(`${ROOT} .bk-workshop .bk-art-open`);
        await expect(artBtn).toBeVisible({ timeout: 15000 });
        await press(page, artBtn, phone);
        await expect(page.locator(`${ROOT} .bk-art-packs`)).toBeVisible({ timeout: 15000 });
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);

        const cozyCard = page.locator(`${ROOT} .bk-art-card[data-bk-art-chapter='genre-cosy-mystery']`);
        await cozyCard.scrollIntoViewIfNeeded();
        const dlBtn = cozyCard.locator('.bk-art-download');
        await expect(dlBtn).toBeVisible();
        await press(page, dlBtn, phone);
        await expect(cozyCard).toHaveAttribute('data-bk-installed', 'true', { timeout: 20000 });
        await expect(cozyCard.locator('.bk-art-remove')).toBeVisible();
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4a-art-packs-${device}`);

        // Navigate back to Hall -> New game (Setup)
        await press(page, page.locator(`${ROOT} .bk-ws-head .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();

        // Pick the Cosy Mystery scenario so downloaded art pack powers the Table backdrop
        const cozyScenario = page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='murder-at-wren-cottage']`);
        await cozyScenario.scrollIntoViewIfNeeded();
        await press(page, cozyScenario, phone);
        await expect(cozyScenario).toHaveAttribute('aria-checked', 'true');

        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Mina Kettle');
        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);

        // 2. M4.2 - Lorebook attachment in Setup (read-only picker + Pawthfinder option)
        await openSetupExtra(page, 'lore', phone);
        const lorePicker = page.locator(`${ROOT} .bk-lore-picker`);
        await lorePicker.scrollIntoViewIfNeeded();
        await expect(lorePicker).toBeVisible();
        const ashfordCheck = lorePicker.locator('input[data-bk-lore-book="Ashford Almanac"]');
        await expect(ashfordCheck).toBeVisible();
        await press(page, ashfordCheck, phone);
        await expect(ashfordCheck).toBeChecked();

        const pfCheck = page.locator('#bk-setup-lore-pathfinder');
        if (!(await pfCheck.isChecked())) {
            await press(page, pfCheck, phone);
        }
        await expect(pfCheck).toBeChecked();

        // 3. M4.3 - Web Search toggle in Setup (off by default -> select Always)
        await openSetupExtra(page, 'web', phone);
        const webPicker = page.locator(`${ROOT} .bk-web-search-picker`);
        await webPicker.scrollIntoViewIfNeeded();
        await expect(webPicker).toBeVisible();
        await expect(webPicker.locator('.bk-web-status')).toContainText(/SearXNG|ready/i);
        const offOpt = webPicker.locator('.bk-option[data-bk-group="webSearch"][data-bk-option="off"]');
        await expect(offOpt).toHaveAttribute('aria-checked', 'true');
        const alwaysOpt = webPicker.locator('.bk-option[data-bk-group="webSearch"][data-bk-option="always"]');
        await press(page, alwaysOpt, phone);
        await expect(alwaysOpt).toHaveAttribute('aria-checked', 'true');

        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4a-setup-lore-web-${device}`);

        // Accept terms and begin campaign
        await goToSetupStep(page, 'terms', phone);
        const acceptBox = page.locator('#bk-setup-accept');
        await acceptBox.scrollIntoViewIfNeeded();
        await press(page, acceptBox, phone);
        const beginBtn = page.locator(`${ROOT} .bk-begin`);
        await expect(beginBtn).toBeEnabled();
        await press(page, beginBtn, phone);

        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);
        await settleCssTransitions(page);

        // Verify downloaded scene background art rendered cleanly on Table
        const plate = page.locator(`${ROOT} .bk-plate`);
        await expect(plate).toHaveAttribute('data-bk-has-art', 'true', { timeout: 15000 });
        const stageBg = page.locator(`${ROOT} .bk-stage-bg`);
        await expect.poll(() => stageBg.evaluate(img => img.complete && img.naturalWidth > 0), { timeout: 15000 }).toBe(true);

        // Verify Storyteller received BOTH <world_lore trust="untrusted"> and <web_search_results trust="untrusted">
        expect(seenPrompts.some(p => p.includes('<world_lore trust="untrusted">'))).toBe(true);
        expect(seenPrompts.some(p => p.includes('<web_search_results trust="untrusted">'))).toBe(true);
        expect(searchQueries.length).toBeGreaterThanOrEqual(1);

        // Verify collapsible Web Search citations in the Table turn/opening
        const webCitations = page.locator(`${ROOT} .bk-web-citations`).first();
        await webCitations.scrollIntoViewIfNeeded();
        await expect(webCitations).toBeVisible({ timeout: 15000 });
        await press(page, webCitations.locator('summary'), phone);
        await expect(webCitations).toContainText('Georgian Tea Room Etiquette');
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => window.scrollTo(0, 0));
        await saveScreen(page, info, `m4a-table-art-citations-${device}`);

        // Verify Lorebook hits & Web Search citations in Journal + attached books in Sheet
        if (phone) {
            const notesTab = page.locator(`${ROOT} .bk-tabs button`).filter({ hasText: /Journal|Notes/i }).first();
            if (await notesTab.count()) await press(page, notesTab, phone);
        }
        const journalLore = page.locator(`${ROOT} .bk-journal-lore`);
        await journalLore.scrollIntoViewIfNeeded();
        await expect(journalLore).toBeVisible({ timeout: 15000 });
        await expect(journalLore).toContainText('Ashford Bell Charter');

        const journalWeb = page.locator(`${ROOT} .bk-journal-web`);
        await expect(journalWeb).toBeVisible();
        await press(page, journalWeb.locator('summary'), phone);
        await expect(journalWeb).toContainText('Georgian Tea Room Etiquette');

        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await saveScreen(page, info, `m4a-journal-lore-web-${device}`);
    });
}
