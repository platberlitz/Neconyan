/* global document, getComputedStyle, window */
import http from 'node:http';
import { expect } from '@playwright/test';
import { test as base } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, layoutProblems, openAccount, openWebKitAccount, press, screenshot, settle, useAccent,
} from './boxes-and-kitties-e2e-helpers.js';

// Workshop Audio from the player's side: upload sounds into the account Library, preview them with
// HTTP Range, point the Hall and a campaign at them, make a sound effect with a local stand-in for
// ElevenLabs, keep it, and delete files that are in use so the built-in sounds come back.
// Nothing here reaches the internet, and the key typed in the page never comes back in a reply.

const AI_KEY = 'sk-e2e-eleven-4410';
const CORE_HALL = 'music-core-hall-v1';

/** A short mono 16-bit PCM WAV every browser can decode. */
function makeWav(seconds, frequency) {
    const rate = 8000;
    const samples = Math.round(rate * seconds);
    const buffer = Buffer.alloc(44 + samples * 2);
    buffer.write('RIFF', 0, 'ascii');
    buffer.writeUInt32LE(36 + samples * 2, 4);
    buffer.write('WAVE', 8, 'ascii');
    buffer.write('fmt ', 12, 'ascii');
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(rate, 24);
    buffer.writeUInt32LE(rate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36, 'ascii');
    buffer.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i += 1) {
        buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * frequency * i / rate) * 6000), 44 + i * 2);
    }
    return buffer;
}

function startAiServer() {
    const requests = [];
    const server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            requests.push({ path: request.url, key: request.headers['xi-api-key'] || '', body: Buffer.concat(chunks).toString('utf8') });
            if (request.method === 'POST' && request.url.startsWith('/v1/sound-generation')) {
                setTimeout(() => {
                    response.writeHead(200, { 'Content-Type': 'audio/wav' });
                    response.end(makeWav(3, 660));
                }, 400);
                return;
            }
            response.writeHead(404, { 'Content-Type': 'application/json' });
            response.end('{"detail":"not here"}');
        });
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
        requests,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise(done => server.close(done)),
    })));
}

const test = base.extend({
    // eslint-disable-next-line no-empty-pattern
    aiServer: [async ({}, use) => {
        const server = await startAiServer();
        await use(server);
        await server.close();
    }, { scope: 'worker' }],
    initialServerOptions: async ({ aiServer }, use) => {
        await use({ env: { NECONYAN_BK_AUDIO_AI_TEST_BASE_URL: aiServer.baseUrl } });
    },
});

function watch(page) {
    const errors = [];
    const replies = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
        if (response.url().includes('/api/boxes-and-kitties/audio/') && /json/.test(response.headers()['content-type'] || '')) {
            replies.push(response.text().catch(() => ''));
        }
    });
    return { errors, replies };
}

async function openAudioTab(page, phone) {
    const workshop = page.locator(`${ROOT} .bk-workshop`);
    await expect(workshop).toBeVisible({ timeout: 30000 });
    await press(page, workshop.locator('.bk-ws-tabs [data-bk-tab="audio"]'), phone);
    const audio = workshop.locator('.bk-au');
    await expect(audio).toBeVisible({ timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-audio-stylesheet')?.sheet));
    await expect(audio.locator('.bk-au-body').first()).not.toContainText('Loading audio');
    return audio;
}

async function section(page, audio, id, phone) {
    const tab = audio.locator(`.bk-ws-scope-btn[data-bk-audio-tab='${id}']`);
    await press(page, tab, phone);
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
}

async function upload(page, audio, phone, label, file) {
    const chooser = page.waitForEvent('filechooser');
    await press(page, audio.locator('.bk-as-upload-row button').filter({ hasText: label }), phone);
    await (await chooser).setFiles(file);
    const card = audio.locator('li.bk-as-card').filter({ hasText: file.name.replace(/\.[a-z0-9]+$/, '') });
    await expect(card).toBeVisible({ timeout: 15000 });
    return card.getAttribute('data-bk-audio');
}

async function pick(page, audio, phone, slot, name) {
    await press(page, audio.locator(`.bk-ws-row[data-bk-slot='${slot}']`), phone);
    const option = audio.locator('li.bk-au-option > .bk-ws-row').filter({ hasText: name });
    await press(page, option, phone);
    await expect(option).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });
}

const track = page => page.locator(ROOT).getAttribute('data-bk-audio-track');

// Label text at 4.5:1 against what is painted behind it, read through a canvas so color-mix() resolves as painted.
function audioContrast(page) {
    return page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const paint = value => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = 'rgba(0, 0, 0, 0)';
            context.fillStyle = value;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
        };
        const over = (top, bottom) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
        const behind = node => {
            const chain = [];
            for (let current = node; current; current = current.parentElement) chain.unshift(current);
            return chain.reduce((back, current) => over(paint(getComputedStyle(current).backgroundColor), back), [255, 255, 255, 1]);
        };
        const lum = colour => {
            const [r, g, b] = colour.slice(0, 3).map(v => {
                const c = v / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a, b) => {
            const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        const selectors = ['.bk-ws-scope-btn[aria-pressed="true"]', '.bk-ws-row[aria-pressed="true"] strong', '.bk-au-play[aria-pressed="true"] span',
            '.menu_button_primary span', '.bk-button span', '.bk-ws-row strong', '.bk-badge', '.bk-ws-quiet', '.bk-ws-note'];
        const problems = [];
        let checked = 0;
        for (const selector of selectors) {
            for (const node of [...document.querySelectorAll(`#bk-root .bk-au ${selector}`)].filter(n => n.getClientRects().length).slice(0, 4)) {
                const back = behind(node);
                const value = ratio(over(paint(getComputedStyle(node).color), back), back);
                checked += 1;
                if (value < 4.5) problems.push(`${selector} ${value.toFixed(2)}`);
            }
        }
        return { checked, problems };
    });
}

async function libraryAndAccount(page, phone, info, prefix) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    const audio = await openAudioTab(page, phone);
    await expect(audio.locator('.bk-ws-scope-btn[data-bk-audio-tab="library"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(audio.locator('.bk-ws-scope-btn[data-bk-audio-tab="campaign"]')).toHaveCount(0);
    await expect(audio).toContainText('OGG may not play on older iPhones. MP3 or M4A plays everywhere.');

    const lantern = await upload(page, audio, phone, 'Upload music', { name: 'Lantern Hall.wav', mimeType: 'audio/wav', buffer: makeWav(4, 220) });
    const rain = await upload(page, audio, phone, 'Upload music', { name: 'Rain Road.wav', mimeType: 'audio/wav', buffer: makeWav(4, 330) });
    await upload(page, audio, phone, 'Upload sound effect', { name: 'Bell.wav', mimeType: 'audio/wav', buffer: makeWav(1, 880) });
    await expect(audio.locator('[data-bk-usage]')).toContainText('3 of 400 sounds');

    // Preview: the file is served in ranges, and the shared player shows Stop while it plays.
    const ranged = await page.evaluate(async id => {
        const response = await fetch(`/api/boxes-and-kitties/audio/library/${id}`, { headers: { Range: 'bytes=0-15' } });
        return { status: response.status, range: response.headers.get('content-range'), type: response.headers.get('content-type'), size: (await response.arrayBuffer()).byteLength };
    }, lantern);
    expect(ranged).toEqual({ status: 206, range: expect.stringMatching(/^bytes 0-15\/\d+$/), type: 'audio/wav', size: 16 });
    const play = audio.locator(`li.bk-as-card[data-bk-audio='${lantern}'] .bk-au-play`);
    await press(page, play, phone);
    await expect(play).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
    await screenshot(page, info, `${prefix}-library`);
    expect(await layoutProblems(page)).toEqual([]);
    await press(page, play, phone);
    await expect(play).toHaveAttribute('aria-pressed', 'false');

    // Rename keeps the id.
    const bellCard = audio.locator('li.bk-as-card').filter({ hasText: 'Bell' });
    await press(page, bellCard.getByRole('button', { name: 'Rename' }), phone);
    await bellCard.getByLabel('New name').fill('Brass bell');
    await press(page, bellCard.getByRole('button', { name: 'Save name' }), phone);
    await expect(audio.locator('li.bk-as-card').filter({ hasText: 'Brass bell' })).toBeVisible();

    // All campaigns: the Hall plays my file instead of the built-in loop.
    await section(page, audio, 'account', phone);
    await pick(page, audio, phone, 'music:hall', 'Lantern Hall');
    await screenshot(page, info, `${prefix}-slot`);
    expect(await layoutProblems(page)).toEqual([]);
    await press(page, audio.getByRole('button', { name: 'All sounds' }), phone);
    const hallRow = audio.locator('.bk-ws-row[data-bk-slot="music:hall"]');
    await expect(hallRow.locator('.bk-badge')).toHaveText('My audio');
    await expect(hallRow).toContainText('Lantern Hall');
    await expect.poll(() => track(page), { timeout: 20000 }).toBe(lantern);
    await screenshot(page, info, `${prefix}-account`);
    expect(await layoutProblems(page)).toEqual([]);
    return { audio, lantern, rain };
}

async function makeWithAi(page, audio, phone, info, prefix, aiServer) {
    await section(page, audio, 'ai', phone);
    await audio.getByLabel('AI service').selectOption('elevenlabs-sfx');
    await audio.getByLabel('API key').fill(AI_KEY);
    await press(page, audio.getByRole('button', { name: 'Save key' }), phone);
    await expect(audio).toContainText('A key is saved.', { timeout: 15000 });
    await expect(audio.getByLabel('API key')).toHaveValue('');
    await audio.getByLabel('Describe the sound').fill('A brass bell rings twice in a stone hall');
    await screenshot(page, info, `${prefix}-ai-form`);
    expect(await layoutProblems(page)).toEqual([]);
    await press(page, audio.getByRole('button', { name: 'Make sound' }), phone);
    const card = audio.locator('.bk-as-card[data-bk-job="ready"]');
    await expect(card).toBeVisible({ timeout: 30000 });
    expect(aiServer.requests.at(-1)).toMatchObject({ path: expect.stringContaining('/v1/sound-generation'), key: AI_KEY });
    expect(aiServer.requests.at(-1).body).toContain('A brass bell rings twice');
    const preview = card.locator('.bk-au-play');
    await press(page, preview, phone);
    await expect(preview).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
    await screenshot(page, info, `${prefix}-ai-preview`);
    expect(await layoutProblems(page)).toEqual([]);
    await card.getByLabel('Name in your Library').fill('Twin bell');
    await card.getByLabel('Use it for').selectOption('dice-roll');
    await press(page, card.getByRole('button', { name: 'Keep in Library' }), phone);
    await expect(card).toHaveCount(0, { timeout: 15000 });
    const resolved = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/audio/assignments')).json()).resolved);
    expect(resolved.sfx['dice-roll']).toMatchObject({ type: 'library', source: 'ai', name: 'Twin bell', scope: 'account' });
}

async function deleteItem(page, audio, phone, name) {
    await section(page, audio, 'library', phone);
    const card = audio.locator('li.bk-as-card').filter({ hasText: name });
    await press(page, card.getByRole('button', { name: 'Delete' }), phone);
    await press(page, card.getByRole('button', { name: 'Delete' }), phone);
    await expect(card).toHaveCount(0, { timeout: 15000 });
}

async function checkAccents(page, audio, phone, info, prefix) {
    await section(page, audio, 'account', phone);
    await press(page, audio.locator('.bk-ws-row[data-bk-slot="sfx:dice-roll"]'), phone);
    for (const [name, rgba] of [['default', ''], ['mint', 'rgba(110,231,183,1)'], ['plum', 'rgba(126,34,206,1)']]) {
        if (rgba) await useAccent(page, rgba);
        const play = audio.locator('li.bk-au-option .bk-au-play').first();
        await press(page, play, phone);
        await expect(play).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
        await settle(page);
        const result = await audioContrast(page);
        expect(result.checked, name).toBeGreaterThan(8);
        expect(result.problems, name).toEqual([]);
        await screenshot(page, info, `${prefix}-accent-${name}`);
        await press(page, play, phone);
    }
}

function noKeyIn(replies) {
    return Promise.all(replies).then(texts => texts.filter(text => text.includes(AI_KEY)));
}

for (const phone of [true, false]) {
    test(`Chromium ${phone ? 'phone' : 'desktop'}: Library, account and campaign sounds, AI sound and deleted files`, async ({ app, aiServer }, info) => {
        test.setTimeout(360000);
        const prefix = `chromium-${phone ? 'phone' : 'desktop'}`;
        const { page } = await openAccount(app, { phone });
        const seen = watch(page);
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });

        const { audio, lantern, rain } = await libraryAndAccount(page, phone, info, prefix);
        await makeWithAi(page, audio, phone, info, prefix, aiServer);

        // Deleting the file the Hall uses brings the built-in loop back.
        await deleteItem(page, audio, phone, 'Lantern Hall');
        await expect.poll(() => track(page), { timeout: 20000 }).toBe(CORE_HALL);
        await section(page, audio, 'account', phone);
        await expect(audio.locator('.bk-ws-row[data-bk-slot="music:hall"] .bk-badge')).toHaveText('Default');
        expect(lantern).not.toBe(rain);

        // This campaign: the mood playing at the table switches to my file, only in this campaign.
        await press(page, page.locator(`${ROOT} .bk-back`).filter({ visible: true }).first(), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await beginCampaign(page, { phone, name: 'Wren Ashdown' });
        await expect.poll(() => page.locator(ROOT).getAttribute('data-bk-audio-mood'), { timeout: 20000 }).toMatch(/^(story|tension|battle|boss)$/);
        const mood = await page.locator(ROOT).getAttribute('data-bk-audio-mood');
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        const campaignAudio = await openAudioTab(page, phone);
        await section(page, campaignAudio, 'campaign', phone);
        await pick(page, campaignAudio, phone, `music:${mood}`, 'Rain Road');
        await press(page, campaignAudio.getByRole('button', { name: 'All sounds' }), phone);
        await expect(campaignAudio.locator(`.bk-ws-row[data-bk-slot='music:${mood}']`)).toContainText('This campaign');
        await screenshot(page, info, `${prefix}-campaign`);
        expect(await layoutProblems(page)).toEqual([]);
        await press(page, page.locator(`${ROOT} .bk-workshop .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table`).first()).toBeVisible({ timeout: 30000 });
        await expect.poll(() => track(page), { timeout: 20000 }).toBe(rain);

        // The campaign file deleted: the table quietly goes back to the built-in music.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        const again = await openAudioTab(page, phone);
        await deleteItem(page, again, phone, 'Rain Road');
        await checkAccents(page, again, phone, info, prefix);
        await press(page, page.locator(`${ROOT} .bk-workshop .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table`).first()).toBeVisible({ timeout: 30000 });
        await expect.poll(() => track(page), { timeout: 20000 }).toMatch(/^music-/);

        expect(await noKeyIn(seen.replies)).toEqual([]);
        expect(seen.errors).toEqual([]);
    });
}

test('Linux WebKit phone (inferred for iPhone): upload, preview, Hall sound, AI sound and fallback', async ({ app, aiServer }, info) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        const seen = watch(page);
        const { audio } = await libraryAndAccount(page, true, info, 'webkit-phone');
        await makeWithAi(page, audio, true, info, 'webkit-phone', aiServer);
        await deleteItem(page, audio, true, 'Lantern Hall');
        await expect.poll(() => track(page), { timeout: 30000 }).toBe(CORE_HALL);
        expect(await noKeyIn(seen.replies)).toEqual([]);
        expect(seen.errors).toEqual([]);
    } finally {
        await browser.close();
    }
});
