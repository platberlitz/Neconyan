/* global document, window */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test as base } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToSetupStep, layoutProblems, openAccount, openWebKitAccount, press, screenshot, settle, useAccent } from './boxes-and-kitties-e2e-helpers.js';

const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const PLAYLIST = '37i9dQZF1DXcBWIGoYBM5M';
const TRACK = '4uLU6hMCjMI75M1A2tKUQC';
const ACCESS = 'access-secret-4410';
const REFRESH = 'refresh-secret-7781';
const MINT = 'rgba(110,231,183,1)';
const EMBED_STAND_IN = '<!doctype html><title>Spotify</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:rgb(18,18,18);color:rgb(255,255,255);font:14px sans-serif">Spotify Embed stand-in</body>';

function startSpotify() {
    const requests = [];
    const mock = { challenge: '', premium: true };
    const devices = () => [{ id: 'kitchen-1', name: 'Kitchen speaker', type: 'Speaker', is_active: true, supports_volume: true, volume_percent: 70 }];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const url = new URL(req.url, 'http://mock');
            requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), text });
            const json = (status, value) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(value === undefined ? '' : JSON.stringify(value));
            };
            if (url.pathname === '/authorize') {
                mock.challenge = url.searchParams.get('code_challenge') ?? '';
                const back = new URL(url.searchParams.get('redirect_uri'));
                back.searchParams.set('code', 'good-code');
                back.searchParams.set('state', url.searchParams.get('state') ?? '');
                res.writeHead(302, { location: back.href });
                return res.end();
            }
            if (url.pathname === '/api/token') {
                const form = new URLSearchParams(text);
                if (form.get('grant_type') === 'authorization_code') {
                    const challenge = crypto.createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
                    if (form.get('code') !== 'good-code' || challenge !== mock.challenge || form.get('client_id') !== CLIENT_ID) return json(400, { error: 'invalid_grant' });
                }
                return json(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 });
            }
            if (req.headers.authorization !== `Bearer ${ACCESS}`) return json(401, { error: { status: 401 } });
            if (url.pathname === '/v1/me') return json(200, { display_name: 'Wren', product: mock.premium ? 'premium' : 'free' });
            if (url.pathname === '/v1/me/player/devices') return json(200, { devices: devices() });
            if (/^\/v1\/me\/player\/(play|pause|volume)$/.test(url.pathname)) return json(204);
            return json(404, { error: 'missing' });
        });
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve({
            requests,
            mock,
            baseUrl: `http://127.0.0.1:${server.address().port}`,
            close: () => new Promise(done => server.close(done)),
        }));
    });
}

const test = base.extend({
    // eslint-disable-next-line no-empty-pattern
    spotifyServer: [async ({}, use) => {
        const server = await startSpotify();
        await use(server);
        await server.close();
    }, { scope: 'worker' }],
    initialServerOptions: async ({ spotifyServer }, use) => {
        await use({ env: { NECONYAN_BK_SPOTIFY_TEST_BASE_URL: spotifyServer.baseUrl } });
    },
});

/** Page errors plus every Boxes & Kitties JSON reply, to prove no Spotify token reaches the browser. */
function watch(page) {
    const errors = [];
    const replies = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    page.on('response', response => {
        // Live campaign streams never finish, so only whole JSON replies are read.
        if (!/\/api\/(boxes-and-kitties|secrets)\//.test(response.url()) || !/json/.test(response.headers()['content-type'] || '')) return;
        replies.push(response.text().catch(() => ''));
    });
    return {
        errors,
        async leaked() {
            const texts = await Promise.all(replies);
            return texts.filter(text => text.includes(ACCESS) || text.includes(REFRESH)).length;
        },
    };
}

async function standInEmbed(context) {
    await context.route('https://open.spotify.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: EMBED_STAND_IN }));
}

async function dismissOptional(page, phone) {
    const later = page.locator(`${ROOT} .bk-optional-prompt .bk-optional-later`);
    if (await later.isVisible().catch(() => false)) await press(page, later, phone);
}

async function openSpotifyTab(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    const workshop = page.locator(`${ROOT} .bk-workshop`);
    await expect(workshop).toBeVisible();
    await press(page, workshop.locator('.bk-ws-tabs [data-bk-tab="audio"]'), phone);
    await expect(workshop.locator('.bk-au')).toBeVisible();
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-audio-stylesheet')?.sheet));
    const tab = workshop.locator('.bk-ws-scope-btn[data-bk-audio-tab=\'spotify\']');
    await press(page, tab, phone);
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    const panel = workshop.locator('[data-bk-spotify-workshop]');
    await expect(panel).toBeVisible();
    return panel;
}

async function backToHall(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop .bk-back`).filter({ visible: true }).first(), phone);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
}

async function saveClientId(page, panel, phone) {
    await panel.locator('#bk-spotify-client').fill(CLIENT_ID);
    await press(page, panel.getByRole('button', { name: 'Save Client ID' }), phone);
    await expect(panel.locator('[data-bk-spotify-state="disconnected"]')).toBeVisible();
    await expect(panel.locator('[data-bk-spotify-redirect]')).toHaveText(`${new URL(page.url()).origin}/api/boxes-and-kitties/spotify/callback`);
}

async function mapMood(page, panel, mood, link, phone) {
    const row = panel.locator('li.bk-spotify-slot').filter({ has: page.locator(`[data-bk-spotify-link="${mood}"]`) });
    await row.locator(`[data-bk-spotify-link="${mood}"]`).fill(link);
    await press(page, row.getByRole('button', { name: 'Save link' }), phone);
    await expect(row.getByRole('button', { name: 'Remove link' })).toBeVisible();
}

async function bigEnough(page, selector) {
    return page.evaluate(scope => [...document.querySelectorAll(`${scope} :is(button, select, input, a.menu_button)`)]
        .filter(node => node.getClientRects().length > 0 && node.type !== 'hidden')
        .map(node => ({ label: node.textContent.trim() || node.getAttribute('aria-label') || node.id, height: node.getBoundingClientRect().height }))
        .filter(item => item.height < 43.5), selector);
}

function profilesWithModes(saved, providerUrl) {
    const manager = saved.extension_settings.connectionManager;
    const durable = manager.profiles.find(item => item.id === 'durable') ?? { api: 'custom', mode: 'cc', 'api-url': providerUrl };
    manager.profiles.push(
        { ...durable, id: 'flat', name: 'Flat profile', model: 'flat-writer', 'prompt-post-processing': 'single' },
        { ...durable, id: 'strict', name: 'Strict profile', model: 'strict-writer', 'prompt-post-processing': 'strict' },
    );
}

async function openSurprise(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-scn-gallery .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
    const panel = page.locator(`${ROOT} .bk-scn-gallery .bk-srp`);
    await expect(panel).toBeVisible();
    return panel;
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';

    test(`Chromium ${label}: Spotify connects with PKCE, plays moods on a Connect device and falls back to the Embed card`, async ({ app, spotifyServer }, info) => {
        test.setTimeout(420000);
        spotifyServer.mock.premium = true;
        const { page } = await openAccount(app, { phone });
        await standInEmbed(page.context());
        const seen = watch(page);
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await dismissOptional(page, phone);

        const panel = await openSpotifyTab(page, phone);
        await expect(panel.locator('[data-bk-spotify-state="not-configured"]')).toBeVisible();
        await saveClientId(page, panel, phone);

        const popupPromise = page.context().waitForEvent('page');
        await press(page, panel.getByRole('button', { name: 'Connect Spotify' }), phone);
        const popup = await popupPromise;
        await expect(popup.locator('body')).toContainText('Spotify is connected. You can go back to Boxes & Kitties.', { timeout: 30000 });
        expect(await popup.content()).not.toContain('good-code');
        await popup.close();
        await page.bringToFront();
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(panel.locator('[data-bk-spotify-state="ready"]')).toBeVisible({ timeout: 15000 });
        await expect(panel.locator('[data-bk-spotify-device="kitchen-1"]')).toBeVisible();

        await mapMood(page, panel, 'hall', `https://open.spotify.com/intl-de/playlist/${PLAYLIST}?si=abc`, phone);
        await mapMood(page, panel, 'story', `spotify:track:${TRACK}`, phone);
        const wrong = panel.locator('li.bk-spotify-slot').filter({ has: page.locator('[data-bk-spotify-link="battle"]') });
        await wrong.locator('[data-bk-spotify-link="battle"]').fill('https://example.com/playlist/abc');
        await press(page, wrong.getByRole('button', { name: 'Save link' }), phone);
        await expect(page.locator(ROOT)).toContainText('Paste a Spotify track, playlist or album link.');
        expect(await layoutProblems(page)).toEqual([]);
        expect(await bigEnough(page, `${ROOT} [data-bk-spotify-workshop]`)).toEqual([]);
        const top = () => page.evaluate(() => {
            document.activeElement?.blur?.();
            document.querySelector('#bk-spotify-client')?.scrollIntoView({ block: 'start' });
        });
        await top();
        await screenshot(page, info, `workshop-spotify-${label}`);

        await useAccent(page, MINT);
        await settle(page);
        await top();
        await screenshot(page, info, `workshop-spotify-mint-${label}`);
        expect(await layoutProblems(page)).toEqual([]);

        // Back in the hall the hall mood plays the linked playlist on the Connect device.
        await backToHall(page, phone);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-spotify', 'playing', { timeout: 20000 });
        const play = spotifyServer.requests.findLast(item => item.path === '/v1/me/player/play');
        expect(JSON.parse(play.text)).toEqual({ context_uri: `spotify:playlist:${PLAYLIST}` });
        expect(play.query.device_id).toBe('kitchen-1');

        // A voice line lowers Spotify to 40% and puts it back afterwards.
        await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkVoiceDuck = 'on'; });
        await expect.poll(() => spotifyServer.requests.filter(item => item.path === '/v1/me/player/volume').at(-1)?.query.volume_percent).toBe('40');
        await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkVoiceDuck = 'off'; });
        await expect.poll(() => spotifyServer.requests.filter(item => item.path === '/v1/me/player/volume').at(-1)?.query.volume_percent, { timeout: 10000 }).toBe('70');

        // At the table the story mood switches Spotify to the linked track.
        await beginCampaign(page, { phone, name: 'Wren Ashdown', gm: 'bella' });
        await expect.poll(() => spotifyServer.requests.findLast(item => item.path === '/v1/me/player/play')?.text, { timeout: 20000 })
            .toBe(JSON.stringify({ uris: [`spotify:track:${TRACK}`] }));
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-spotify', 'playing');
        const sheet = page.locator(`${ROOT} dialog.bk-sound-sheet`);
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-sound-open`), phone);
        await expect(sheet.locator('[data-bk-spotify-card]')).toContainText('Playing your Spotify link on Kitchen speaker.');
        expect(await bigEnough(page, `${ROOT} [data-bk-spotify-card]`)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);

        // Spotify signed out elsewhere: the status check notices and the
        // default music takes over without breaking the turn.
        const gone = await page.evaluate(async () => {
            const { token } = await (await fetch('/csrf-token')).json();
            const reply = await fetch('/api/boxes-and-kitties/spotify/disconnect', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: '{}' });
            return reply.json();
        });
        expect(gone).toEqual({ connected: false });
        const secrets = await fs.readFile(path.join(app.dataRoot, 'default-user', 'secrets.json'), 'utf8').catch(() => '');
        expect(secrets).not.toContain(REFRESH);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-spotify', 'disconnected', { timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-announce`).filter({ hasText: 'Spotify is not connected. Playing the default music instead.' })).toHaveCount(1);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-audio-track', /^music-/);

        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-sound-open`), phone);
        const card = sheet.locator('[data-bk-spotify-card]');
        await expect(card).toContainText('Spotify: Spotify link');
        await expect(card.locator('a.bk-spotify-open')).toHaveAttribute('href', `https://open.spotify.com/track/${TRACK}`);
        await press(page, card.getByRole('button', { name: 'Play here instead' }), phone);
        const frame = card.locator('iframe.bk-spotify-embed');
        await expect(frame).toHaveAttribute('src', `https://open.spotify.com/embed/track/${TRACK}`);
        await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
        await expect(page.frameLocator(`${ROOT} iframe.bk-spotify-embed`).locator('body')).toContainText('Spotify Embed stand-in');
        await expect(card).toContainText('Without Spotify Premium, Neconyan cannot start or change Spotify for you.');
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-spotify', 'embed');
        expect(await layoutProblems(page)).toEqual([]);
        await card.getByRole('button', { name: 'Use default music instead' }).scrollIntoViewIfNeeded();
        await screenshot(page, info, `sound-sheet-spotify-embed-${label}`);
        await press(page, card.getByRole('button', { name: 'Use default music instead' }), phone);
        await expect(frame).toHaveCount(0);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-spotify', 'fallback');
        await page.keyboard.press('Escape');

        expect(await seen.leaked()).toBe(0);
        expect(seen.errors).toEqual([]);
    });

    test(`Chromium ${label}: Surprise Me uses its own connection profile and runs Single user message with Merge`, async ({ app }, info) => {
        test.setTimeout(360000);
        const { page } = await openAccount(app, { phone, configureSettings: saved => profilesWithModes(saved, app.provider.url) });
        const seen = watch(page);
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await dismissOptional(page, phone);

        const panel = await openSurprise(page, phone);
        const select = panel.locator('[data-bk-surprise-profile]');
        const note = panel.locator('[data-bk-merge-note]');
        await expect(select.locator('option[value=""]')).toHaveText('Same as scenario prep model');
        await expect(note).toBeHidden();
        await select.selectOption('profile:strict');
        await expect(note).toBeHidden();
        await select.selectOption('profile:flat');
        await expect(note).toHaveText('Boxes & Kitties runs this profile with Merge so story instructions stay intact.');
        await expect(note).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `surprise-profile-merge-${label}`);

        const answers = [];
        page.on('response', response => {
            if (/\/api\/boxes-and-kitties\/drafts(\/[^/]+(\/surprise)?)?$/.test(new URL(response.url()).pathname)) answers.push(response.json().catch(() => null));
        });
        await press(page, panel.locator('.bk-srp-draw'), phone);
        await expect(panel.locator('.bk-srp-card')).toBeVisible({ timeout: 60000 });
        await Promise.all(answers);
        // The choice is saved to the account, and the job reads it from there.
        const account = await page.evaluate(async () => (await fetch('/api/boxes-and-kitties/settings')).json());
        expect(account.values.surpriseProfile).toEqual({ kind: 'profile', profileId: 'flat' });

        const calls = await (await fetch(`${app.provider.url.replace(/\/v1$/, '')}/fixture/calls`)).json();
        const flat = calls.filter(call => call.model === 'flat-writer');
        expect(flat.length).toBeGreaterThan(0);
        for (const call of flat) {
            expect(call.messages.some(message => message.role === 'system')).toBe(true);
            expect(call.messages.at(-1).role).toBe('user');
            expect(call.tools ?? call.body?.tools ?? []).toEqual([]);
        }
        const saved = JSON.parse(await fs.readFile(path.join(app.dataRoot, 'default-user', 'settings.json'), 'utf8'));
        const profiles = saved.extension_settings.connectionManager.profiles;
        expect(profiles.find(item => item.id === 'flat')['prompt-post-processing']).toBe('single');
        expect(saved.extension_settings.connectionManager.selectedProfile ?? null).not.toBe('flat');

        // The Storyteller picker shows the same honest note for that profile.
        await goToSetupStep(page, 'gm', phone);
        const storyteller = page.locator(`${ROOT} .bk-setup-storyteller`);
        await storyteller.locator('[data-bk-storyteller="select"]').selectOption('profile:flat');
        await expect(storyteller.locator('[data-bk-merge-note]')).toBeVisible();
        await screenshot(page, info, `storyteller-merge-note-${label}`);
        await storyteller.locator('[data-bk-storyteller="select"]').selectOption('profile:strict');
        await expect(storyteller.locator('[data-bk-merge-note]')).toBeHidden();
        expect(seen.errors).toEqual([]);
    });
}

test('Linux WebKit phone (inferred for iPhone): Spotify connects by pasting the return address and Surprise Me shows the Merge note', async ({ app, spotifyServer }, info) => {
    test.setTimeout(480000);
    spotifyServer.mock.premium = true;
    const { browser, context, page } = await openWebKitAccount(app, { phone: true, configureSettings: saved => profilesWithModes(saved, app.provider.url) });
    try {
        page.setDefaultTimeout(60000);
        const seen = watch(page);
        let authorise = '';
        await context.route(/\/authorize\?/, route => {
            authorise = route.request().url();
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Spotify</title><p>Spotify sign-in stand-in</p>' });
        });
        await dismissOptional(page, true);
        const panel = await openSpotifyTab(page, true);
        await saveClientId(page, panel, true);
        await press(page, panel.getByRole('button', { name: 'Connect Spotify' }), true);
        await expect.poll(() => authorise).not.toBe('');
        for (const other of context.pages()) if (other !== page) await other.close();
        const signIn = await fetch(authorise, { redirect: 'manual' });
        const address = signIn.headers.get('location');
        expect(address).toContain('/api/boxes-and-kitties/spotify/callback?code=good-code');
        await panel.getByLabel('Paste the return address here').fill(address);
        await press(page, panel.getByRole('button', { name: 'Finish connecting' }), true);
        await expect(panel.locator('[data-bk-spotify-state="ready"]')).toBeVisible({ timeout: 20000 });
        await screenshot(page, info, 'workshop-spotify-webkit-phone');
        await press(page, panel.getByRole('button', { name: 'Disconnect Spotify' }), true);
        await expect(panel.locator('[data-bk-spotify-state="disconnected"]')).toBeVisible();
        await backToHall(page, true);

        const surprise = await openSurprise(page, true);
        await surprise.locator('[data-bk-surprise-profile]').selectOption('profile:flat');
        await expect(surprise.locator('[data-bk-merge-note]')).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, 'surprise-profile-merge-webkit-phone');
        expect(await seen.leaked()).toBe(0);
        expect(seen.errors).toEqual([]);
    } finally {
        await browser.close();
    }
});
