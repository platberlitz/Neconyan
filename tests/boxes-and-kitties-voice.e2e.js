/* global document, getComputedStyle, window */
import http from 'node:http';
import { expect } from '@playwright/test';
import { test as base } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, layoutProblems, openAccount, openWebKitAccount, press, screenshot, settle, useAccent,
} from './boxes-and-kitties-e2e-helpers.js';

// Per-speaker voices from the player's side: set up a voice service in Workshop -> Audio -> Voices
// with a local stand-in for ElevenLabs, give Bella her own voice, hear lines with Tap to speak,
// watch the music dip while a line is read, turn the page to stop it, and switch Off and Auto-speak
// from the Sound sheet. Nothing here reaches the internet, and the key never comes back in a reply.

const KEY = 'sk-e2e-voice-7731';
const BELLA_VOICE = 'mine-2';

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

const LINE = makeWav(8, 440);

function startVoiceServer() {
    const requests = [];
    const server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            const key = request.headers['xi-api-key'] || '';
            requests.push({ method: request.method, path: request.url, key, body: Buffer.concat(chunks).toString('utf8') });
            const reply = (status, data) => {
                response.writeHead(status, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(data));
            };
            if (key !== KEY) return reply(401, { detail: 'bad key' });
            if (request.method === 'GET' && request.url === '/v1/voices') {
                return reply(200, { voices: [{ voice_id: 'mine-1', name: 'Warm Lantern' }, { voice_id: BELLA_VOICE, name: 'Bright Bell' }] });
            }
            if (request.method === 'POST' && request.url.startsWith('/v1/text-to-speech/')) {
                setTimeout(() => {
                    response.writeHead(200, { 'Content-Type': 'audio/wav' });
                    response.end(LINE);
                }, 150);
                return;
            }
            reply(404, { detail: 'not here' });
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
    voiceServer: [async ({}, use) => {
        const server = await startVoiceServer();
        await use(server);
        await server.close();
    }, { scope: 'worker' }],
    initialServerOptions: async ({ voiceServer }, use) => {
        await use({ env: { NECONYAN_BK_AUDIO_AI_TEST_BASE_URL: voiceServer.baseUrl } });
    },
});

function watch(page) {
    const errors = [];
    const replies = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
        if (/\/api\/boxes-and-kitties\/(voices|voice|campaigns)/.test(response.url()) && /json/.test(response.headers()['content-type'] || '')) {
            replies.push(response.text().catch(() => ''));
        }
    });
    return { errors, replies };
}

const noKeyIn = replies => Promise.all(replies).then(texts => texts.filter(text => text.includes(KEY)));
const spoke = (server, voiceId) => server.requests.filter(r => r.method === 'POST' && r.path.startsWith(`/v1/text-to-speech/${voiceId}`)).length;

// Text at 4.5:1 against what is painted behind it, read through a canvas so color-mix() resolves as painted.
function contrast(page, selectors) {
    return page.evaluate(list => {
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
        const problems = [];
        let checked = 0;
        for (const selector of list) {
            for (const node of [...document.querySelectorAll(`#bk-root ${selector}`)].filter(n => n.getClientRects().length).slice(0, 4)) {
                const back = behind(node);
                const value = ratio(over(paint(getComputedStyle(node).color), back), back);
                checked += 1;
                if (value < 4.5) problems.push(`${selector} ${value.toFixed(2)}`);
            }
        }
        return { checked, problems };
    }, selectors);
}

async function openVoices(page, phone) {
    const workshop = page.locator(`${ROOT} .bk-workshop`);
    await expect(workshop).toBeVisible({ timeout: 30000 });
    await press(page, workshop.locator('.bk-ws-tabs [data-bk-tab="audio"]'), phone);
    const audio = workshop.locator('.bk-au');
    await expect(audio).toBeVisible({ timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-audio-stylesheet')?.sheet));
    const tab = audio.locator('.bk-ws-scope-btn[data-bk-audio-tab=\'voices\']');
    await press(page, tab, phone);
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    const voices = audio.locator('.bk-voices');
    await expect(voices).toBeVisible({ timeout: 30000 });
    return voices;
}

async function setUpVoices(page, phone, info, prefix, server) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    const voices = await openVoices(page, phone);
    const service = voices.locator('select[aria-label="Voice service"]');
    await expect(service).toHaveValue('');
    await expect(voices.locator('.bk-voice-row')).toHaveCount(5);
    await expect(voices.locator('.bk-voice-row select').first()).toBeDisabled();

    await service.selectOption('elevenlabs');
    const key = voices.locator('input[aria-label="API key"]');
    await expect(key).toBeVisible();
    await key.fill(KEY);
    await press(page, voices.getByRole('button', { name: 'Save key' }), phone);
    await expect(voices).toContainText('A key is saved. It is never shown again.', { timeout: 15000 });
    await expect(voices.locator('input[aria-label="API key"]')).toHaveValue('');
    await expect(voices.getByRole('button', { name: 'Remove key' })).toBeVisible();

    // Bella gets her own voice; Beau stays on Automatic.
    const bella = voices.locator('.bk-voice-row[data-bk-voice-speaker="gm:bella"]');
    await expect(bella.locator('select option')).toHaveCount(3, { timeout: 15000 });
    const saved = page.waitForResponse(r => r.url().endsWith('/api/boxes-and-kitties/voices') && r.request().method() === 'PUT');
    await bella.locator('select').selectOption(BELLA_VOICE);
    expect((await saved).status()).toBe(200);
    await expect(voices.locator('.bk-voice-row[data-bk-voice-speaker="gm:bella"] select')).toHaveValue(BELLA_VOICE);
    await expect(voices.locator('.bk-voice-row[data-bk-voice-speaker="gm:beau"] select')).toHaveValue('');

    // Test voice plays Bella's sample through the server route.
    const before = spoke(server, BELLA_VOICE);
    await press(page, voices.locator('.bk-voice-row[data-bk-voice-speaker="gm:bella"]').getByRole('button', { name: 'Test voice' }), phone);
    await expect.poll(() => spoke(server, BELLA_VOICE), { timeout: 15000 }).toBeGreaterThan(before);

    // Phone rows: every control keeps a 44px target.
    const small = await voices.evaluate(node => [...node.querySelectorAll('button, select')]
        .filter(el => el.getClientRects().length)
        .map(el => el.getBoundingClientRect())
        .filter(box => box.height < 43.5).length);
    expect(small).toBe(0);
    await voices.locator('.bk-voice-row').first().scrollIntoViewIfNeeded();
    await screenshot(page, info, `${prefix}-workshop-voices`);
    expect(await layoutProblems(page)).toEqual([]);
    const ink = await contrast(page, ['.bk-voices .bk-button span', '.bk-voices .bk-voice-name', '.bk-voices .bk-ws-quiet']);
    expect(ink.checked).toBeGreaterThan(3);
    expect(ink.problems).toEqual([]);
    await press(page, page.locator(`${ROOT} .bk-workshop .bk-back`).filter({ visible: true }).first(), phone);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
}

// Linux WebKit runs the full app slowly, so its table run sets voices up through the server.
async function setUpVoicesOnServer(page) {
    const status = await page.evaluate(async ({ key, voiceId }) => {
        const { token } = await (await fetch('/csrf-token')).json();
        const response = await fetch('/api/boxes-and-kitties/voices', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ provider: 'elevenlabs', key, keyFor: 'elevenlabs', entries: { 'gm:bella': { provider: 'elevenlabs', voiceId, name: 'Bright Bell' } } }),
        });
        return response.status;
    }, { key: KEY, voiceId: BELLA_VOICE });
    expect(status).toBe(200);
}

const activeLines = page => page.locator(`${ROOT} .bk-pages > [data-bk-active='true'] .bk-bubble[data-bk-voice-line]`);

async function tapToSpeak(page, phone, info, prefix, server) {
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice', 'tap', { timeout: 20000 });
    await expect(activeLines(page).first()).toBeVisible({ timeout: 20000 });
    const speakers = await activeLines(page).evaluateAll(nodes => nodes.map(n => n.dataset.bkSpeakerKey));
    expect(speakers.length).toBeGreaterThan(0);

    // Bella's own lines use her voice; the first tap also wakes the sound system.
    const line = page.locator(`${ROOT} .bk-pages > [data-bk-active='true'] .bk-bubble[data-bk-voice-line][data-bk-speaker-key^='gm:bella']`).first();
    const target = (await line.count()) ? line : activeLines(page).first();
    const btn = target.locator(':scope > .bk-speak-btn');
    await expect(btn).toHaveAttribute('aria-label', 'Read this line aloud');
    const box = await btn.boundingBox();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
    const counter = await page.locator(`${ROOT} .bk-pager-counter`).first().textContent();
    const asked = spoke(server, BELLA_VOICE);
    await press(page, btn, phone);
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await expect(target).toHaveAttribute('data-bk-voice-state', 'speaking', { timeout: 15000 });
    await expect(btn).toHaveAttribute('aria-label', 'Stop reading');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice-duck', 'on');
    // Tapping the speaker never turns the page.
    await expect(page.locator(`${ROOT} .bk-pager-counter`).first()).toHaveText(counter);
    if (await line.count()) expect(spoke(server, BELLA_VOICE)).toBeGreaterThan(asked);
    await screenshot(page, info, `${prefix}-tap-to-speak`);
    expect(await layoutProblems(page)).toEqual([]);

    // Tapping again stops at once and the music comes back up.
    await press(page, btn, phone);
    await expect(target).toHaveAttribute('data-bk-voice-state', 'idle');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice-duck', 'off', { timeout: 5000 });

    // A page turn stops a line that is being read.
    await press(page, btn, phone);
    await expect(target).toHaveAttribute('data-bk-voice-state', 'speaking', { timeout: 15000 });
    // The active-page locator stops matching once the page turns, so mark the line itself.
    await target.evaluate(node => { node.dataset.e2eSpoken = 'true'; });
    const prev = page.locator(`${ROOT} .bk-pager-prev`).first();
    const turn = (await prev.isEnabled()) ? prev : page.locator(`${ROOT} .bk-pager-next`).first();
    await press(page, turn, phone);
    await expect(page.locator(`${ROOT} .bk-pager-counter`).first()).not.toHaveText(counter);
    await expect.poll(() => page.evaluate(() => {
        const node = document.querySelector('[data-e2e-spoken]');
        return !node || node.dataset.bkVoiceState === 'idle';
    }), { timeout: 2000 }).toBe(true);
    await expect(page.locator(`${ROOT} [data-bk-voice-state='speaking']`)).toHaveCount(0);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice-duck', 'off', { timeout: 5000 });
    // Turn back to the story page for the rest of the run.
    await press(page, turn === prev ? page.locator(`${ROOT} .bk-pager-next`).first() : prev, phone);
    await expect(page.locator(`${ROOT} .bk-pager-counter`).first()).toHaveText(counter);
    return speakers;
}

async function asides(page, phone) {
    // Every aside on the story pages carries its own speaker button.
    const boxes = page.locator(`${ROOT} .bk-pages .bk-aside-box .bk-bubble`);
    const total = await boxes.count();
    const withButton = await page.locator(`${ROOT} .bk-pages .bk-aside-box .bk-bubble > .bk-speak-btn`).count();
    expect(withButton).toBe(total);
    return { total, phone };
}

async function soundSheet(page, phone, info, prefix) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-sound-open`), phone);
    const sheet = page.locator(`${ROOT} dialog.bk-sound-sheet`);
    await expect(sheet).toBeVisible({ timeout: 15000 });
    const modes = sheet.locator('.bk-voice-modes');
    await expect(modes.locator('[data-bk-voice-mode=\'tap\']')).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });
    await modes.scrollIntoViewIfNeeded();
    await screenshot(page, info, `${prefix}-sound-voices`);
    const ink = await contrast(page, ['.bk-voice-mode span', '.bk-voice-mode[aria-pressed="true"] span']);
    expect(ink.problems).toEqual([]);

    // Off: the speaker buttons go away.
    await press(page, modes.locator('[data-bk-voice-mode=\'off\']'), phone);
    await expect(modes.locator('[data-bk-voice-mode=\'off\']')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice', 'off');
    await expect(page.locator(`${ROOT} .bk-speak-btn`)).toHaveCount(0);

    // Auto-speak: the page in view starts reading by itself.
    await press(page, modes.locator('[data-bk-voice-mode=\'auto\']'), phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice', 'auto');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden({ timeout: 10000 });
    await expect(page.locator(`${ROOT} .bk-pages > [data-bk-active='true'] [data-bk-voice-state='speaking']`)).toHaveCount(1, { timeout: 15000 });
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice-duck', 'on');

    // Back to Tap to speak for the rest of the run; switching stops nothing it should not.
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-sound-open`), phone);
    await press(page, sheet.locator('[data-bk-voice-mode=\'tap\']'), phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-voice', 'tap');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden({ timeout: 10000 });
}

async function accents(page, phone, info, prefix) {
    for (const [name, rgba] of [['default', ''], ['mint', 'rgba(110,231,183,1)'], ['plum', 'rgba(126,34,206,1)']]) {
        if (rgba) await useAccent(page, rgba);
        await settle(page);
        // Let the line Auto-speak started finish first, so the tap starts a new one.
        await expect(page.locator(`${ROOT} [data-bk-voice-state='speaking']`)).toHaveCount(0, { timeout: 20000 });
        const btn = activeLines(page).first().locator(':scope > .bk-speak-btn');
        await press(page, btn, phone);
        await expect(btn).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });
        const fill = await btn.locator('i').evaluate(node => {
            const style = getComputedStyle(node);
            return { color: style.color, background: style.backgroundColor };
        });
        expect(fill.background).not.toBe('rgba(0, 0, 0, 0)');
        const ink = await contrast(page, ['.bk-speak-btn[aria-pressed="true"] i']);
        expect(ink.checked).toBe(1);
        expect(ink.problems, name).toEqual([]);
        await screenshot(page, info, `${prefix}-accent-${name}`);
        await press(page, btn, phone);
        await expect(btn).toHaveAttribute('aria-pressed', 'false');
    }
}

for (const phone of [true, false]) {
    test(`Chromium ${phone ? 'phone' : 'desktop'}: per-speaker voices, Tap to speak, ducking, page turns and Voices modes`, async ({ app, voiceServer }, info) => {
        test.setTimeout(360000);
        const prefix = `chromium-${phone ? 'phone' : 'desktop'}`;
        const { page } = await openAccount(app, { phone });
        const seen = watch(page);
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });

        await setUpVoices(page, phone, info, prefix, voiceServer);
        await beginCampaign(page, { phone, name: 'Wren Ashdown', gm: 'bella' });
        await tapToSpeak(page, phone, info, prefix, voiceServer);
        await asides(page, phone);
        await soundSheet(page, phone, info, prefix);
        await accents(page, phone, info, prefix);

        expect(voiceServer.requests.every(r => r.key === KEY || r.method === 'GET')).toBe(true);
        expect(await noKeyIn(seen.replies)).toEqual([]);
        expect(seen.errors).toEqual([]);
    });
}

test('Linux WebKit phone (inferred for iPhone): Workshop Voices setup and Test voice', async ({ app, voiceServer }, info) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        const seen = watch(page);
        await setUpVoices(page, true, info, 'webkit-phone', voiceServer);
        expect(await noKeyIn(seen.replies)).toEqual([]);
        expect(seen.errors).toEqual([]);
    } finally {
        await browser.close();
    }
});

test('Linux WebKit phone (inferred for iPhone): Tap to speak and page-turn stop', async ({ app, voiceServer }, info) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    page.setDefaultTimeout(60000);
    try {
        const seen = watch(page);
        await setUpVoicesOnServer(page);
        // Same New game path as the WebKit sound suite; Bella's own voice is pinned in Chromium.
        await beginCampaign(page, { phone: true, name: 'Wren Ashdown' });
        await tapToSpeak(page, true, info, 'webkit-phone', voiceServer);
        expect(await noKeyIn(seen.replies)).toEqual([]);
        expect(seen.errors).toEqual([]);
    } finally {
        await browser.close();
    }
});
