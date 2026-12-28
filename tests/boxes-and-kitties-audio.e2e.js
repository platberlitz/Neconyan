/* global document, window */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { CHAPTER_MAP } from '../src/boxes-and-kitties/art/manifest.js';
import { AUDIO_CHAPTER_MAP } from '../src/boxes-and-kitties/audio/manifest.js';
import { test as base } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, layoutProblems, openAccount, openStudioTab, openWebKitAccount, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { audioChapterFiles, buildPackFixture, makeWebpBytes, startPackServer } from './boxes-and-kitties-pack-fixtures.js';

// Sound and optional packs from the player's side: the Hall offers the optional packs once, the
// Packs tab downloads every pack from a local stand-in for GitHub with pause, resume and a retry
// after a failure, Credits and licences names every installed track, and the table keeps a
// one-tap Mute, a Sound sheet and a Sound tab in Table Studio. Nothing here reaches the internet.

const FANTASY = 'audio-music-fantasy';
const HORROR = 'audio-music-horror';
const SLOW_FILE_BYTES = 48 * 1024;
const OPTIONAL_PACK_COUNT = CHAPTER_MAP.size + AUDIO_CHAPTER_MAP.size;

function buildFixtures() {
    const routes = new Map();
    const art = {};
    const audio = {};
    for (const [id, chapter] of CHAPTER_MAP) {
        const files = chapter.files.map((entry, index) => ({ file: entry.file, id: entry.id, data: makeWebpBytes(100 + index) }));
        const fixture = buildPackFixture(chapter, files);
        routes.set(`/${fixture.spec.archive}`, fixture.zip);
        art[id] = fixture.spec;
    }
    let seed = 1;
    for (const [id, chapter] of AUDIO_CHAPTER_MAP) {
        const size = id === FANTASY ? index => SLOW_FILE_BYTES + index : index => 64 + index;
        const fixture = buildPackFixture(chapter, audioChapterFiles(chapter, seed, size));
        seed += 100;
        routes.set(`/${fixture.spec.archive}`, fixture.zip);
        audio[id] = fixture.spec;
    }
    return { routes, art, audio };
}

const test = base.extend({
    // eslint-disable-next-line no-empty-pattern
    packServer: [async ({}, use) => {
        const fixtures = buildFixtures();
        const server = await startPackServer(fixtures.routes);
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-audio-e2e-'));
        const artFile = path.join(folder, 'art-chapters.json');
        const audioFile = path.join(folder, 'audio-chapters.json');
        fs.writeFileSync(artFile, JSON.stringify(fixtures.art));
        fs.writeFileSync(audioFile, JSON.stringify(fixtures.audio));
        const archive = id => `/${fixtures.audio[id].archive}`;
        await use({ server, artFile, audioFile, archive });
        await server.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }, { scope: 'worker' }],
    initialServerOptions: async ({ packServer }, use) => {
        packServer.server.behave(packServer.archive(FANTASY), null);
        packServer.server.behave(packServer.archive(HORROR), null);
        packServer.server.requests.length = 0;
        await use({
            env: {
                NECONYAN_BK_ART_TEST_BASE_URL: packServer.server.baseUrl,
                NECONYAN_BK_ART_TEST_CHAPTERS_JSON: packServer.artFile,
                NECONYAN_BK_AUDIO_TEST_BASE_URL: packServer.server.baseUrl,
                NECONYAN_BK_AUDIO_TEST_CHAPTERS_JSON: packServer.audioFile,
            },
        });
    },
});

function watchErrors(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    return errors;
}

async function hallPrompt(page, phone, info, prefix, { dismiss }) {
    const prompt = page.locator(`${ROOT} .bk-optional-prompt`);
    await expect(prompt).toBeVisible({ timeout: 30000 });
    await expect(prompt.locator('.bk-optional-text')).toContainText('Optional pictures, sprites and music are available');
    await screenshot(page, info, `${prefix}-hall-prompt`);
    expect(await layoutProblems(page)).toEqual([]);
    if (!dismiss) {
        await press(page, prompt.locator('.bk-optional-go'), phone);
        await expect(page.locator(`${ROOT} .bk-art-packs`)).toBeVisible({ timeout: 30000 });
        return;
    }
    await press(page, prompt.locator('.bk-optional-later'), phone);
    await expect(prompt).toHaveCount(0);
    // Not now is remembered: the Hall drawn again stays quiet.
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    await expect(page.locator(`${ROOT} .bk-workshop`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-back`).filter({ visible: true }).first(), phone);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await expect(page.locator(`${ROOT} .bk-optional-prompt`)).toHaveCount(0);
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='packs']`), phone);
    await expect(page.locator(`${ROOT} .bk-art-packs`)).toBeVisible({ timeout: 30000 });
}

async function downloadEverything(page, phone, info, prefix, packServer) {
    const panel = page.locator(`${ROOT} .bk-dl`);
    await expect(panel.locator('[data-bk-dl-summary]')).toContainText(`${OPTIONAL_PACK_COUNT} packs not installed`, { timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-audio-stylesheet')?.sheet));
    await screenshot(page, info, `${prefix}-packs-download-all`);
    expect(await layoutProblems(page)).toEqual([]);

    packServer.server.behave(packServer.archive(FANTASY), { slowChunk: 4096, slowDelayMs: 60 });
    packServer.server.behave(packServer.archive(HORROR), { status: 503 });
    await press(page, panel.locator('.bk-dl-start'), phone);
    await expect(panel.locator('.bk-dl-confirm')).toContainText('Packs you already have are skipped.');
    await expect(panel.locator('[data-bk-dl-disk]')).toHaveAttribute('data-bk-dl-disk', 'ok');
    await press(page, panel.locator('.bk-dl-go'), phone);

    await expect(panel.locator('[data-bk-dl-current]')).toContainText('Music: fantasy', { timeout: 60000 });
    await expect(panel.locator('[data-bk-dl-count]')).toContainText(` of ${OPTIONAL_PACK_COUNT} packs`);
    await screenshot(page, info, `${prefix}-packs-progress`);
    await press(page, panel.locator('.bk-dl-pause'), phone);
    await expect(panel).toHaveAttribute('data-bk-download-all', 'paused', { timeout: 15000 });
    await expect(panel.locator('[data-bk-dl-current]')).toContainText('Paused');

    packServer.server.behave(packServer.archive(FANTASY), null);
    await press(page, panel.locator('.bk-dl-resume'), phone);
    await expect(panel.locator('[data-bk-dl-result]')).toHaveAttribute('data-bk-dl-result', 'failed', { timeout: 60000 });
    await expect(panel.locator('.bk-dl-done')).toContainText('Could not reach GitHub');
    const resumed = packServer.server.requests.filter(request => request.path === packServer.archive(FANTASY));
    expect(resumed.some(request => /^bytes=\d+-$/.test(request.range || ''))).toBe(true);

    packServer.server.behave(packServer.archive(HORROR), null);
    await expect(panel.locator('.bk-dl-retry')).toHaveText('Retry failed (1)');
    await press(page, panel.locator('.bk-dl-retry'), phone);
    await expect(panel.locator('[data-bk-dl-result]')).toHaveAttribute('data-bk-dl-result', 'done', { timeout: 60000 });
    await expect(panel.locator('[data-bk-dl-result]')).toHaveText('All optional packs are installed.');
    await expect(page.locator(`${ROOT} .bk-audio-card[data-bk-audio-chapter='${HORROR}']`)).toHaveAttribute('data-bk-installed', 'true', { timeout: 15000 });
    await expect(page.locator(`${ROOT} .bk-art-card[data-bk-art-chapter='gm']`)).toHaveAttribute('data-bk-installed', 'true');

    const credits = page.locator(`${ROOT} #bk-credits`);
    await expect(credits.locator('.bk-credits-licence[data-bk-licence="CC-BY-4.0"]')).toBeVisible({ timeout: 15000 });
    const firstBy = credits.locator('.bk-credit[data-bk-licence="CC-BY-4.0"]').first();
    await firstBy.evaluate(node => { node.closest('details').open = true; });
    await firstBy.scrollIntoViewIfNeeded();
    await expect(firstBy.locator('.bk-credit-meta')).toContainText('CC BY 4.0');
    await expect(firstBy.locator('.bk-credit-source')).toHaveAttribute('href', /^https:\/\//);
    await screenshot(page, info, `${prefix}-packs-credits`);
    expect(await layoutProblems(page)).toEqual([]);
}

async function tableSound(page, phone, info, prefix, { chromium, fromPacks = true }) {
    if (fromPacks) {
        await press(page, page.locator(`${ROOT} .bk-back`).filter({ visible: true }).first(), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-optional-prompt`)).toHaveCount(0);
    }
    await beginCampaign(page, { phone });
    await waitForChoices(page);

    const mute = page.locator(`${ROOT} .bk-topbar .bk-mute`);
    await expect(mute).toBeVisible();
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    if (chromium) await expect(page.locator(ROOT)).toHaveAttribute('data-bk-audio', 'on');
    await press(page, mute, phone);
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await expect(mute).toHaveAttribute('aria-label', 'Unmute sound');
    if (chromium) await expect(page.locator(ROOT)).toHaveAttribute('data-bk-audio', 'muted');
    await press(page, mute, phone);
    await expect(mute).toHaveAttribute('aria-pressed', 'false');

    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-sound-open`), phone);
    const sheet = page.locator(`${ROOT} dialog.bk-sound-sheet`);
    await expect(sheet).toBeVisible({ timeout: 15000 });
    await expect(sheet.locator('.bk-sound-range')).toHaveCount(3);
    await expect(sheet.locator('[data-bk-sound-now]')).not.toHaveText('');
    if (chromium) await expect(sheet.locator('.bk-sound-credit')).toContainText('By ');
    await screenshot(page, info, `${prefix}-sound-drawer`);
    expect(await layoutProblems(page)).toEqual([]);
    await press(page, sheet.locator('.bk-sound-close'), phone);
    await expect(sheet).toBeHidden();

    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'sound', phone);
    const controls = page.locator(`${ROOT} .bk-studio-sound-host .bk-sound-controls`);
    await expect(controls).toBeVisible({ timeout: 15000 });
    await expect(controls.locator('[data-bk-sound-toggle="musicEnabled"]')).toBeChecked();
    await screenshot(page, info, `${prefix}-studio-sound`);
    expect(await layoutProblems(page)).toEqual([]);
}

for (const phone of [true, false]) {
    test(`Chromium ${phone ? 'phone' : 'desktop'}: Hall prompt, Download all, credits and table sound`, async ({ app, packServer }, info) => {
        test.setTimeout(300000);
        const prefix = `chromium-${phone ? 'phone' : 'desktop'}`;
        const { page } = await openAccount(app, { phone });
        const errors = watchErrors(page);
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await hallPrompt(page, phone, info, prefix, { dismiss: phone });
        // The first tap in the Hall unlocks sound and starts the bundled Hall loop.
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-audio', 'on', { timeout: 15000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-audio-track', 'music-core-hall-v1');
        await downloadEverything(page, phone, info, prefix, packServer);
        await tableSound(page, phone, info, prefix, { chromium: true });
        expect(errors).toEqual([]);
    });
}

// Linux WebKit runs the full app slowly, so the Packs flow and the table flow get a fresh server each.
test('Linux WebKit phone (inferred for iPhone): Hall prompt, Download all and credits', async ({ app, packServer }, info) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        const errors = watchErrors(page);
        await hallPrompt(page, true, info, 'webkit-phone', { dismiss: false });
        await downloadEverything(page, true, info, 'webkit-phone', packServer);
        expect(errors).toEqual([]);
    } finally {
        await browser.close();
    }
});

test('Linux WebKit phone (inferred for iPhone): Mute, Sound sheet and Table Studio Sound tab', async ({ app }, info) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        const errors = watchErrors(page);
        await tableSound(page, true, info, 'webkit-phone', { chromium: false, fromPacks: false });
        expect(errors).toEqual([]);
    } finally {
        await browser.close();
    }
});
