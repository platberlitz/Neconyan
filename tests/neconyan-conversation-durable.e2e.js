/* global document, window, navigator, innerWidth, innerHeight, MutationObserver, localStorage, globalThis */
/* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect -- Each parameterised case has explicit boundary-specific assertions. */
import { expect } from '@playwright/test';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import { test, MODEL, send, noLateEffects, acknowledgeActiveSettings } from './neconyan-conversation-durable-fixture.js';

// Each case owns its server and data. Let release shards divide this large file.
test.describe.configure({ mode: 'parallel' });
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an explicitly opted-in disposable server.');
test.setTimeout(180000);

const isChimeCall = call => JSON.stringify(call.messages).includes('chiming in on a private group DM');

const speechCalls = app => app.provider.calls.filter(call => call.url.endsWith('/audio/speech'));
const SAVED_AUDIO_URL = /\/api\/jobs\/[^/]+\/audio\//;
const submitPresentationReply = account => account.post('/api/neconyan-conversation/reply/submit', {
    submissionKey: 'presentation-reply', timeZone: 'UTC',
    target: { avatar: account.avatar, personaId: account.personaId, branchId: 'main' },
});

async function warmSharedBrowserThumbnails(account) {
    // Image reads from the open tab can fill the destination account's cache
    // when its cookie changes, independently of the write being tested.
    for (const [type, file] of [['avatar', account.avatar], ['persona', 'user-default.png']]) {
        const thumbnail = await account.context.request.get(`/thumbnail?${new URLSearchParams({ type, file })}`);
        expect(thumbnail.ok()).toBe(true);
    }
}

async function holdFirstRequest(page, url, { pass = () => false, hold }) {
    // The page can repeat a read on its own: Dialogue Colors rereads its saved settings after a save.
    // Only the first request is held; the others go straight to the server, so no handler is still
    // polling account or job state when the test closes the page and the fixture disposes the context.
    let release;
    const finished = new Promise(resolve => { release = resolve; });
    let holding = false;
    await page.route(url, async route => {
        if (holding || pass(route)) return route.continue();
        holding = true;
        try { await hold(route); } finally { release(); }
    });
    // A promise returned from an async function is awaited by the caller, which would wait for the hold itself.
    return { finished };
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} ownership memory refresh updates its open panel and cannot undo a later clear`, async ({ app }) => {
        const account = await app.account({ phone });
        const page = await account.open();
        await page.locator('[data-sb-conversation-action="open-settings"]').click();
        const navigation = page.locator('[data-sb-conversation-settings-navigation]');
        if (await navigation.isVisible()) await navigation.selectOption('memory');
        else await page.locator('[data-sb-conversation-settings-section="memory"]').click();
        app.provider.mode.reply = { choices: [{ message: { content: 'Visible new memory.' } }] };
        await page.locator('[data-sb-conversation-action="refresh-memory"]').click();
        await expect(page.locator('#sb_conv_memory_summary')).toHaveValue('Visible new memory.');
        app.provider.mode.hold = MODEL;
        const response = page.waitForResponse(response => response.url().endsWith('/summary/submit'));
        await page.locator('[data-sb-conversation-action="refresh-memory"]').click();
        const accepted = await (await response).json();
        await expect.poll(() => app.provider.calls.length).toBe(2);
        page.once('dialog', dialog => dialog.accept());
        await page.locator('[data-sb-conversation-action="clear-memory"]').click();
        await expect(page.locator('#sb_conv_memory_summary')).toHaveValue('');
        await app.release();
        await account.settled(accepted.job.id, 'interrupted');
        expect((await account.branch()).memorySummary).toBe('');
        await expect(page.locator('#sb_conv_memory_summary')).toHaveValue('');
        expect(app.provider.calls).toHaveLength(2);
    });

    test(`${phone ? 'phone' : 'desktop'} ownership memory refresh finishes after closing its page and rejects old timer writes`, async ({ app, browser }) => {
        const account = await app.account({ phone });
        const page = await account.open();
        await page.locator('[data-sb-conversation-action="open-settings"]').click();
        const navigation = page.locator('[data-sb-conversation-settings-navigation]');
        if (await navigation.isVisible()) await navigation.selectOption('memory');
        else await page.locator('[data-sb-conversation-settings-section="memory"]').click();
        app.provider.mode.hold = MODEL;
        app.provider.mode.reply = { choices: [{ message: { content: 'Server-kept memory.' } }] };
        const response = page.waitForResponse(response => response.url().endsWith('/summary/submit'));
        await page.locator('[data-sb-conversation-action="refresh-memory"]').click();
        const accepted = await (await response).json();
        expect(accepted.job.type).toBe('conversation.summary');
        await expect.poll(() => app.provider.calls.length).toBe(1);
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await app.release();
        await account.settled(accepted.job.id);
        const branch = await account.branch();
        expect(branch.memorySummary).toBe('Server-kept memory.');
        expect(branch.memorySummaryThrough).toBe(branch.messages.at(-1).id);
        await account.changeStore(store => {
            const thread = store.characters[account.threadKey];
            thread.memorySummary = thread.branches.main.memorySummary = 'Stale automatic timer';
        });
        expect((await account.branch()).memorySummary).toBe('Server-kept memory.');
        const reopened = await account.open();
        await reopened.locator('[data-sb-conversation-action="open-settings"]').click();
        const select = reopened.locator('[data-sb-conversation-settings-navigation]');
        if (await select.isVisible()) await select.selectOption('memory');
        else await reopened.locator('[data-sb-conversation-settings-section="memory"]').click();
        await expect(reopened.locator('#sb_conv_memory_summary')).toHaveValue('Server-kept memory.');
        reopened.once('dialog', dialog => dialog.accept());
        await reopened.locator('[data-sb-conversation-action="clear-memory"]').click();
        await expect(reopened.locator('#sb_conv_memory_summary')).toHaveValue('');
        expect((await account.branch()).memorySummaryThrough).toBe(branch.messages.at(-1).id);
        expect(app.provider.calls).toHaveLength(1);
    });

    test(`${phone ? 'phone' : 'desktop'} ownership captures saved active settings and fires with every page closed`, async ({ app, browser }) => {
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open();
        await page.evaluate(async () => { await (await import('/script.js')).saveSettings(0, { returnResult: true }); });
        await expect.poll(async () => {
            const settings = JSON.parse((await account.post('/api/settings/get')).settings);
            const automation = (await account.store()).automation;
            return automation?.mode === 'server' && automation?.acknowledgement?.account === 'default-user'
                && automation?.acknowledgement?.settingsRevision === settings._settingsRevision;
        }, { timeout: 25000 }).toBe(true);
        expect((await account.store()).automation.timeZone).toBe(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone));
        expect(await page.evaluate(() => window.__sbConversationAutoWorkerIntervalId)).toBeUndefined();
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await account.changeStore(store => { store.reminders.push({ id: 'ownership-reminder', avatar: account.avatar, personaId: account.personaId,
            branchId: 'main', triggerAt: Date.now() - 1, text: 'Background saved connection', fired: false }); });
        await expect.poll(async () => (await account.store()).reminders.find(item => item.id === 'ownership-reminder')?.fired, { timeout: 60000 }).toBe(true);
        expect(app.provider.calls.filter(call => call.model === MODEL)).toHaveLength(1);
        expect(Object.keys((await account.store()).automation.acceptedOccurrences)).toHaveLength(2);
    });
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} a reply that fails says who and why once across two tabs and a reload`, async ({ app }) => {
        // A saved profile and the active connection notice an empty reply in different places.
        const account = await app.account({ phone, activeConnection: !phone });
        // A saved key of another provider, in no known format: only the account's own list can recognise it.
        const savedKey = 'plainwordsasasavedkey';
        await account.post('/api/secrets/write', { key: 'api_key_openrouter', value: savedKey });
        // Counted outside the pages, so a notice before or after the reload cannot be missed.
        const notices = [];
        await account.context.exposeFunction('noteReplyNotice', text => notices.push(text));
        await account.context.addInitScript(() => new MutationObserver(records => records.flatMap(record => [...record.addedNodes])
            .filter(node => node.classList?.contains('toast-error') && node.innerText.includes('Reply failed'))
            .forEach(node => window.noteReplyNotice(node.innerText))).observe(document, { childList: true, subtree: true }));
        await account.open();
        // The tab opened last sends: a new tab can still save settings, and the active connection of an older one is then refused.
        const page = await account.open();
        const told = [];
        const expectTold = async text => {
            told.push(expect.stringContaining(`Durable Nova could not finish the reply. ${text}`));
            await expect.poll(() => notices, { timeout: 60000 }).toEqual(told);
        };

        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: '' } }] };
        await send(page, 'Empty reply, please.');
        await expectTold('The model sent an empty reply. Try again, or choose another model in Connections.');

        app.provider.mode.httpError = { status: 500, body: { error: { message: `Invalid API key: gsk_abcdefghijklmnop1234, not ${savedKey}` } } };
        await send(page, 'And a refused one.');
        await expectTold('Invalid API key: [redacted], not [redacted]');
        await expect(page.locator('#toast-container .toast-error', { hasText: '[redacted]' })).toHaveCSS('opacity', '1');
        await page.screenshot({ path: test.info().outputPath('reply-failed.png') });

        await page.reload();
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        // Both tabs look for finished jobs again within 20 seconds.
        await page.waitForTimeout(22000);
        expect(notices).toEqual(told);
    });
}

test('ownership keeps failed reminders stopped until an explicit retry', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    await expect.poll(async () => (await account.store()).automation?.mode).toBe('server');
    await page.close();
    app.provider.mode.reply = null;
    app.provider.mode.fail = true;
    await account.changeStore(store => { store.reminders.push({ id: 'failed-reminder', avatar: account.avatar, personaId: account.personaId,
        branchId: 'main', triggerAt: Date.now() - 1, text: 'Try only when I ask', fired: false }); });
    let failed;
    await expect.poll(async () => {
        const { jobs } = await (await account.context.request.get('/api/jobs/list')).json();
        failed = jobs.find(job => job.type === 'conversation.reply' && job.intent?.automation?.kind === 'reminder');
        return failed?.state;
    }, { timeout: 60000 }).toBe('failed');
    expect(app.provider.calls).toHaveLength(1);
    await delay(65000);
    expect(app.provider.calls).toHaveLength(1);
    app.provider.mode.fail = false;
    app.provider.mode.reply = { choices: [{ message: { content: 'Retried reminder.' } }] };
    await account.post(`/api/jobs/${failed.id}/retry`);
    await account.settled(failed.id);
    expect((await account.store()).reminders.find(item => item.id === 'failed-reminder').fired).toBe(true);
    expect(app.provider.calls).toHaveLength(2);
});

test('ownership refuses an old browser automatic append while retaining manual image captions', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    await expect.poll(async () => (await account.store()).automation?.mode).toBe('server');
    await page.close();
    const current = await account.post('/api/neconyan-conversation/store/get');
    const messages = current.store.characters[account.threadKey].branches.main.messages;
    messages.push({ id: 'old-auto', role: 'character', mes: 'Old browser automatic reply', extra: { conversation_mode_auto: true } });
    const rejected = await account.context.request.post('/api/neconyan-conversation/store/save', { headers: account.headers, data: current });
    expect(rejected.status()).toBe(409);
    expect((await account.branch()).messages.some(message => message.id === 'old-auto')).toBe(false);
    messages.at(-1).extra = { conversation_mode_image: true };
    await account.post('/api/neconyan-conversation/store/save', current);
    expect((await account.branch()).messages.at(-1).mes).toBe('Old browser automatic reply');
});

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} presentation claims play zero-page narration once across two tabs`, async ({ app, browser }) => {
        const account = await app.account({ phone, tts: true });
        const accepted = await submitPresentationReply(account);
        await account.settled(accepted.job.id);
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        const branch = await account.branch();
        expect(branch.unread).toBe(2);
        expect(Object.keys(branch.pendingPresentations)).toHaveLength(2);
        expect(speechCalls(app)).toHaveLength(2);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const claims = [];
        const audio = [];
        await account.context.route('**/presentation/claim', async route => { claims.push(route.request().postDataJSON()); await gate; await route.continue(); });
        account.context.on('response', response => { if (SAVED_AUDIO_URL.test(response.url())) audio.push(response); });
        const first = await account.open();
        const second = await account.open();
        release();
        await expect.poll(async () => (await first.evaluate(() => window.fixtureAudioPlays.length))
            + (await second.evaluate(() => window.fixtureAudioPlays.length)), { timeout: 30000 }).toBe(2);
        expect(audio).toHaveLength(2);
        expect(audio.every(response => response.status() === 200)).toBe(true);
        expect(claims.some(claim => claim.target.createdAt === branch.createdAt && claim.readThrough === branch.messages.at(-1).id)).toBe(true);
        expect((await account.branch()).unread).toBe(0);
        expect((await account.branch()).pendingPresentations).toBeUndefined();
        await first.close(); await second.close();
        const reopened = await account.open();
        expect(await reopened.evaluate(() => window.fixtureAudioPlays.length)).toBe(0);
        expect(audio).toHaveLength(2);
        expect(speechCalls(app)).toHaveLength(2);
    });

    test(`${phone ? 'phone' : 'desktop'} presentation retries a failed final claim automatically`, async ({ app }) => {
        const account = await app.account({ phone, tts: true });
        const page = await account.open();
        let failed = false;
        await page.route('**/presentation/claim', route => {
            if (route.request().postDataJSON().messageIds.length && !failed) {
                failed = true;
                return route.fulfill({ status: phone ? 503 : 409, contentType: 'application/json', body: JSON.stringify({ error: 'conversation_conflict', recoverable: true }) });
            }
            return route.continue();
        });
        const accepted = await submitPresentationReply(account);
        await account.settled(accepted.job.id);
        await expect.poll(() => page.evaluate(() => window.fixtureAudioPlays.length), { timeout: 45000 }).toBe(2);
        expect(failed).toBe(true);
        expect((await account.branch()).unread).toBe(0);
        expect((await account.branch()).pendingPresentations).toBeUndefined();
    });

    test(`${phone ? 'phone' : 'desktop'} presentation Stop covers the pending claim`, async ({ app }) => {
        const account = await app.account({ phone, tts: true });
        const page = await account.open();
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let waiting = false;
        let downloads = 0;
        await page.route('**/presentation/claim', async route => {
            if (route.request().postDataJSON().messageIds.length) { waiting = true; await gate; }
            await route.continue();
        });
        page.on('request', request => { if (SAVED_AUDIO_URL.test(request.url())) downloads++; });
        await submitPresentationReply(account);
        await expect.poll(() => waiting, { timeout: 35000 }).toBe(true);
        await page.evaluate(() => document.querySelector('#ttsExtensionMenuItem').click());
        release();
        await delay(1500);
        expect(downloads).toBe(0);
        expect(await page.evaluate(() => window.fixtureAudioPlays.length)).toBe(0);
    });

    test(`${phone ? 'phone' : 'desktop'} presentation retries a read-only acknowledgement without pending alerts`, async ({ app }) => {
        const account = await app.account({ phone });
        const accepted = await submitPresentationReply(account);
        await account.settled(accepted.job.id);
        const branch = await account.branch();
        // A different, non-viewing client consumes the alert without reading the thread.
        await account.post('/api/neconyan-conversation/presentation/claim', {
            target: { avatar: account.avatar, personaId: account.personaId, branchId: 'main', createdAt: branch.createdAt },
            messageIds: Object.keys(branch.pendingPresentations),
        });
        expect((await account.branch()).unread).toBe(2);
        expect((await account.branch()).pendingPresentations).toBeUndefined();
        let failReads = true;
        const reads = [];
        await account.context.route('**/presentation/claim', route => {
            const body = route.request().postDataJSON();
            if (!body.messageIds.length) {
                reads.push(body);
                if (failReads) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
            }
            return route.continue();
        });
        const page = await account.open();
        await delay(5000);
        expect(reads.length).toBeGreaterThan(0);
        expect((await account.branch()).unread).toBe(2);
        failReads = false;
        await expect.poll(async () => (await account.branch()).unread, { timeout: 45000 }).toBe(0);
        expect(reads.filter(body => body.readThrough === branch.messages.at(-1).id).length).toBeGreaterThan(1);
        await expect(page).not.toHaveTitle(/^\(\d+\)/);
        const writes = [];
        page.on('request', request => {
            if (request.method() === 'POST' && /\/(?:settings\/save|neconyan-conversation\/store\/save)$/.test(request.url())) writes.push(request.url());
        });
        await delay(25000);
        expect(writes).toEqual([]);
    });

    test(`${phone ? 'phone' : 'desktop'} presentation discovery leaves two idle tabs without settings writes`, async ({ app }) => {
        const account = await app.account({ phone });
        const first = await account.open();
        const second = await account.open();
        await delay(5000);
        const writes = [];
        account.context.on('request', request => {
            if (request.method() === 'POST' && /\/(?:settings\/save|neconyan-conversation\/store\/save)$/.test(request.url())) writes.push(request.url());
        });
        await delay(45000);
        expect(writes).toEqual([]);
        for (const page of [first, second]) await expect(page.locator('.popup')).not.toBeVisible();
    });

    for (const interruption of ['Stop', 'hidden page', 'thread change', 'message edit']) {
        test(`${phone ? 'phone' : 'desktop'} presentation cancels a held audio download on ${interruption}`, async ({ app }) => {
            const account = await app.account({ phone, tts: true });
            const other = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Durable Kit', first_mes: 'Hello.' } });
            const otherAvatar = await other.text();
            const page = await account.open();
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            const downloads = [];
            await page.route('**/api/jobs/*/audio/*', async route => {
                downloads.push(route.request().url());
                await gate;
                await route.continue().catch(() => {});
            });
            await submitPresentationReply(account);
            await expect.poll(() => downloads.length, { timeout: 35000 }).toBe(1);
            if (interruption === 'Stop') await page.evaluate(() => document.querySelector('#ttsExtensionMenuItem').click());
            else if (interruption === 'hidden page') await page.evaluate(() => {
                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                document.dispatchEvent(new Event('visibilitychange'));
            });
            else if (interruption === 'thread change') await page.evaluate(async avatar => { await (await import('/scripts/neconyan-conversation/chrome.js')).selectConversationThread(avatar); }, otherAvatar);
            else {
                await account.changeStore(store => { store.characters[account.threadKey].branches.main.messages.find(message => message.role !== 'user').mes = 'Edited during download'; });
                await page.evaluate(async () => { await (await import('/scripts/neconyan-conversation/store-sync.js')).refreshConversationStore(); });
            }
            release();
            await delay(1500);
            expect(await page.evaluate(() => window.fixtureAudioPlays.length)).toBe(0);
            expect(downloads).toHaveLength(1);
        });
    }
}

test('presentation leaves unknown speech interrupted after a server crash until explicit retry', async ({ app }) => {
    const account = await app.account({ tts: true });
    app.provider.mode.hold = 'tts-1';
    const accepted = await submitPresentationReply(account);
    await expect.poll(() => speechCalls(app).length, { timeout: 30000 }).toBe(1);
    await app.restart();
    await account.settled(accepted.job.id, 'interrupted');
    expect(speechCalls(app)).toHaveLength(1);
    expect((await account.branch()).messages.filter(message => message.role !== 'user')).toHaveLength(0);
    await app.release();
    await account.post(`/api/jobs/${accepted.job.id}/retry`);
    await account.settled(accepted.job.id);
    expect(speechCalls(app)).toHaveLength(3);
    expect(app.provider.calls.filter(call => call.model === MODEL)).toHaveLength(1);
    expect((await account.branch()).unread).toBe(2);
});

for (const failure of ['http', 'html']) {
    test(`presentation delivers text when speech returns ${failure} without serving invalid audio`, async ({ app }) => {
        const account = await app.account({ tts: true });
        app.provider.mode.audioFail = failure === 'http';
        app.provider.mode.audioType = failure === 'html' ? 'text/html' : 'audio/wav';
        const accepted = await submitPresentationReply(account);
        await account.settled(accepted.job.id);
        const branch = await account.branch();
        expect(branch.unread).toBe(2);
        expect(Object.values(branch.pendingPresentations).every(entry => entry.narration.status === 'failed')).toBe(true);
        const page = await account.open();
        expect(await page.evaluate(() => window.fixtureAudioPlays.length)).toBe(0);
        expect(speechCalls(app)).toHaveLength(2);
    });
}

async function chimeAccount(app, phone = false, image = false) {
    const account = await app.account({ phone, configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles.push({ ...saved.extension_settings.connectionManager.profiles[0],
            id: 'chime-profile', name: 'Chime profile', model: 'chime-model' });
    } });
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'A known DM partner.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const partner = await created.text();
    const current = await account.post('/api/neconyan-conversation/store/get');
    const thread = await account.post('/api/neconyan-conversation/thread/save', { avatar: partner, personaId: account.personaId, version: current.version, messages: [] });
    await account.changeStore(store => {
        Object.assign(store.characters[thread.threadKey].settings, { availability: 'offline', reply_delay_multiplier: 0 });
        Object.assign(store.characters[account.threadKey].settings, { multi_char_names: partner, multi_char: false, image_gen_enabled: image });
    });
    app.provider.mode.reply = body => ({ choices: [{ message: { content: isChimeCall(body)
        ? image ? '[selfie: context="A cheerful portrait"]' : 'The partner chime.' : 'The host reply.' } }] });
    return { account, partner };
}

for (const phone of [false, true]) for (const control of ['Send', 'Enter']) {
    test(`${phone ? 'phone' : 'desktop'} ${control} finishes a mentioned solo partner chime with zero pages`, async ({ app, browser }) => {
        const { account, partner } = await chimeAccount(app, phone);
        const page = await account.open();
        app.provider.mode.hold = [MODEL, 'chime-model'];
        await page.locator('#sb_conversation_input').fill('@Durable Kit, please join us.');
        const response = page.waitForResponse(value => value.url().endsWith('/reply/submit'));
        if (control === 'Enter') await page.locator('#sb_conversation_input').press('Enter');
        else await page.locator('#sb_conversation_send').click();
        const accepted = await (await response).json();
        expect(accepted.job.config.participantBindings[partner].profileId).toBe('durable');
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
        const chime = app.provider.calls.find(isChimeCall);
        expect(JSON.stringify(chime.messages)).toContain('Durable Nova');
        await app.release();
        await account.settled(accepted.job.id);
        const branch = await account.branch();
        const partners = branch.messages.filter(message => message.role === 'partner');
        expect(partners).toHaveLength(1);
        expect(partners[0].extra).toMatchObject({ partner_avatar: partner, conversation_mode_chime: true });
        expect(branch.sessionMarkers.sb_conv_last_chime_session_).toBe(String(branch.lastActivity));
        expect(branch.lastAutoMessageAt).toBeGreaterThan(0);
        const reopened = await account.open();
        await expect(reopened.locator(`.sb-conversation-message[data-message-id="${partners[0].id}"]`)).toHaveCount(1);
        expect(app.provider.calls).toHaveLength(2);
        await reopened.close();
    });
}

for (const condition of ['offline primary', 'autoresponder primary', 'explicit target', 'answered mention', 'unmentioned partner']) {
    test(`solo chime selection excludes an ${condition}`, async ({ app }) => {
        const { account, partner } = await chimeAccount(app);
        await account.changeStore(store => {
            const thread = store.characters[account.threadKey];
            // This case tests Send selection, not the later periodic mention policy.
            store.userStatus = 'offline';
            if (condition === 'offline primary') thread.settings.availability = 'offline';
            if (condition === 'autoresponder primary') thread.settings.availability = 'dnd';
            if (condition === 'explicit target') thread.branches.main.messages.push({ id: 'reply-host', role: 'character', name: 'Durable Nova', mes: 'Ask me.', timestamp: 1700000000001 });
            if (condition === 'answered mention') thread.branches.main.messages.push({ id: 'mention-before', role: 'user', mes: '@Durable Kit, hello.', timestamp: 1700000000001 },
                { id: 'answered-kit', role: 'partner', name: 'Durable Kit', mes: 'I answered.', timestamp: 1700000000002, extra: { partner_avatar: partner } });
        });
        const page = await account.open();
        if (condition === 'explicit target') {
            await page.locator('.sb-conversation-message[data-message-id="reply-host"] .sb-conversation-more-actions').click();
            await page.locator('[data-sb-conversation-action="reply-message"][data-message-id="reply-host"]').click();
        }
        const accepted = await send(page, ['answered mention', 'unmentioned partner'].includes(condition) ? 'Just speaking to the host.' : '@Durable Kit, hello.');
        await page.close();
        await account.settled(accepted.job.id);
        expect(app.provider.calls.filter(isChimeCall)).toHaveLength(0);
        expect(app.provider.calls).toHaveLength(['offline primary', 'autoresponder primary'].includes(condition) ? 0 : 1);
    });
}

test('an image-only partner chime records its session and survives restart without an automatic repeat', async ({ app }) => {
    const images = await app.images();
    const { account, partner } = await chimeAccount(app, false, true);
    const saved = JSON.parse((await account.post('/api/settings/get')).settings);
    saved.extension_settings['quick-image-gen'] = { provider: 'local', localUrl: images.url.replace(/\/v1$/, ''),
        localType: 'stable-diffusion', a1111Model: 'nova.safetensors', sampler: 'euler_a' };
    await account.post('/api/settings/save', saved);
    await account.changeStore(store => { store.characters[account.threadKey].settings.multi_char = true; });
    const page = await account.open();
    const accepted = await send(page, '@Durable Kit, please join us.');
    await page.close();
    await account.settled(accepted.job.id);
    const branch = await account.branch();
    const image = branch.messages.find(message => message.role === 'partner' && message.extra?.image_url);
    expect(image.extra).toMatchObject({ partner_avatar: partner, conversation_mode_chime: true, conversation_mode_image: true });
    expect(branch.sessionMarkers.sb_conv_last_chime_session_).toBe(String(branch.lastActivity));
    expect(branch.lastAutoMessageAt).toBeGreaterThan(0);
    expect(images.calls).toHaveLength(1);
    const current = await account.post('/api/neconyan-conversation/store/get');
    await account.post('/api/neconyan-conversation/automation/configure', { mode: 'server', timeZone: 'UTC', version: current.version });
    await app.restart();
    await delay(65000);
    expect(app.provider.calls).toHaveLength(2);
    expect(images.calls).toHaveLength(1);
    const reopened = await account.open();
    await expect(reopened.locator(`.sb-conversation-message[data-message-id="${image.id}"]`)).toHaveCount(1);
    expect(app.provider.calls).toHaveLength(2);
    await reopened.close();
});

test('a cancelled send chime never repeats as automatic work and leaves later reminders runnable after restart', async ({ app }) => {
    const { account } = await chimeAccount(app);
    const page = await account.open();
    app.provider.mode.hold = MODEL;
    const first = await send(page, '@Durable Kit, please answer.');
    await page.close();
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
    const root = await account.job(first.job.id);
    const children = await Promise.all(root.children.map(id => account.job(id)));
    const chime = children.find(child => child.intent.purpose === 'chime');
    await account.post(`/api/jobs/${chime.id}/cancel`);
    await app.release();
    await account.settled(first.job.id, 'cancelled');
    expect((await account.branch()).messages.filter(message => message.role === 'partner')).toHaveLength(0);
    const current = await account.post('/api/neconyan-conversation/store/get');
    await account.post('/api/neconyan-conversation/automation/configure', { mode: 'server', timeZone: 'UTC', version: current.version });
    await app.restart();
    // Observe two full scan intervals: ownership now prevents accepting a duplicate at all.
    await delay(65000);
    const jobs = (await (await account.context.request.get('/api/jobs/list', { headers: account.headers })).json()).jobs;
    expect(jobs.filter(job => job.type === 'conversation.reply' && job.id !== first.job.id)).toEqual([]);
    expect(Object.values((await account.store()).automation.acceptedOccurrences)).toContain(first.job.id);
    expect((await account.branch()).messages.filter(message => message.role === 'partner')).toHaveLength(0);
    expect(app.provider.calls).toHaveLength(2);
    expect(app.provider.calls.filter(isChimeCall)).toHaveLength(1);
    await account.changeStore(store => store.reminders.push({ id: 'after-refused-chime', avatar: account.avatar, personaId: account.personaId,
        groupId: '', branchId: 'main', triggerAt: Date.now() - 1, text: 'A later reminder still runs.', fired: false }));
    await app.restart();
    await expect.poll(async () => (await account.store()).reminders.find(reminder => reminder.id === 'after-refused-chime')?.fired,
        { timeout: 40000 }).toBe(true);
    expect(app.provider.calls).toHaveLength(3);
    expect(app.provider.calls.filter(isChimeCall)).toHaveLength(1);
});

test('distinct solo send batches retain their primary replies but own one partner chime', async ({ app }) => {
    const { account } = await chimeAccount(app);
    const page = await account.open();
    app.provider.mode.hold = [MODEL, 'chime-model'];
    const first = await send(page, '@Durable Kit, please answer.');
    await page.evaluate(async () => {
        (await import('/scripts/neconyan-conversation/context.js')).getConversationStore().settings.connection_profile = 'chime-profile';
    });
    const second = await send(page, '@Durable Kit, one more detail.');
    expect(second.job.id).not.toBe(first.job.id);
    await page.close();
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
    await app.release();
    await account.settled(first.job.id);
    await account.settled(second.job.id);
    expect(app.provider.calls.filter(isChimeCall)).toHaveLength(1);
    expect(app.provider.calls.filter(call => !isChimeCall(call))).toHaveLength(2);
    expect(app.provider.calls.find(isChimeCall).model).toBe(MODEL);
    expect(app.provider.calls.filter(call => !isChimeCall(call)).map(call => call.model).sort()).toEqual([MODEL, 'chime-model'].sort());
    expect((await account.branch()).messages.filter(message => message.role === 'partner')).toHaveLength(1);
    await app.restart();
    const reopened = await account.open();
    expect(app.provider.calls).toHaveLength(3);
    await reopened.close();
});

for (const textProfile of [false, true]) {
    test(`active ${textProfile ? 'text' : 'chat'} cleanup stop macros the server cannot run do not stop Send`, async ({ app }) => {
        const account = await app.account({ activeConnection: true, textProfile, configureSettings(saved) {
            Object.assign(saved.power_user, { experimental_macro_engine: true, custom_stopping_strings_macro: true,
                custom_stopping_strings: JSON.stringify([textProfile
                    ? '{{if .third}}{{input}}{{else}}{{if .second}}{{setvar::third::true}}{{else}}{{if .first}}{{setvar::second::true}}{{else}}{{setvar::first::true}}{{/if}}{{/if}}END{{/if}}'
                    : '{{if .seen}}{{input}}{{else}}{{setvar::seen::true}}END{{/if}}']) });
        } });
        const page = await account.open();
        if (textProfile) app.provider.mode.reply = { choices: [{ text: 'Sent.' }] };
        const sent = await send(page, 'Keep this draft.');
        await account.settled(sent.job.id);
        expect(app.provider.calls).toHaveLength(1);
        expect(app.provider.calls[0].body.stop).toContain('END');
    });
}

test('real Regenerate validates its replacement prompt rather than the unused existing assistant reply', async ({ app }) => {
    const account = await app.account({ activeConnection: true, textProfile: true, configureSettings(saved) {
        Object.assign(saved.power_user, { experimental_macro_engine: true });
        Object.assign(saved.power_user.instruct, { macro: true, output_suffix: '{{setvar::ban::,oops}}', sequences_as_stop_strings: false });
        Object.assign(saved.textgenerationwebui_settings, { send_banned_tokens: true, banned_tokens: '[1{{getvar::ban}}]' });
    } });
    await account.changeStore(store => store.characters[account.threadKey].branches.main.messages.push({
        id: 'replace-first', role: 'character', name: 'Durable Nova', mes: 'The first reply.', timestamp: 1700000000001,
    }));
    const page = await account.open();
    app.provider.mode.reply = { choices: [{ text: 'Valid replacement.' }] };
    const replacement = page.waitForResponse(value => value.url().endsWith('/rewrite/submit'));
    await page.locator('.sb-conversation-message[data-message-id="replace-first"] .sb-conversation-more-actions').click();
    await page.locator('[data-sb-conversation-action="regenerate-message"][data-message-id="replace-first"]').click();
    expect((await replacement).status()).toBe(202);
    await expect.poll(async () => (await account.branch()).messages.find(message => message.id === 'replace-first').mes).toBe('Valid replacement.');
    await page.locator('#sb_conversation_input').fill('A new reply must validate the assistant history.');
    const rejected = page.waitForResponse(value => value.url().endsWith('/binding/preflight') && value.status() === 409
        && value.request().postDataJSON().acknowledgement);
    await page.locator('#sb_conversation_send').click();
    await rejected;
    await expect(page.locator('#sb_conversation_input')).toHaveValue('A new reply must validate the assistant history.');
    expect(app.provider.calls).toHaveLength(1);
});

for (const afterAcceptance of [false, true]) {
    test(`permitted character transformations cannot change ${afterAcceptance ? 'after acceptance' : 'after preflight'}`, async ({ app }) => {
        const account = await app.account({ activeConnection: true });
        const saved = JSON.parse((await account.post('/api/settings/get')).settings);
        saved.extension_settings.character_allowed_regex = [account.avatar];
        await account.post('/api/settings/save', saved);
        const edit = async replacement => {
            const response = await account.context.request.post('/api/characters/edit-attribute', { headers: account.headers, data: {
                avatar_url: account.avatar, ch_name: 'Durable Nova', field: 'extensions',
                value: { regex_scripts: [{ findRegex: 'first', replaceString: replacement, placement: [2] }] },
            } });
            expect(response.ok()).toBe(true);
        };
        await edit('original');
        const page = await account.open();
        let payload;
        await page.route('**/api/neconyan-conversation/reply/submit', async route => {
            payload = route.request().postDataJSON();
            if (!afterAcceptance) await edit('replacement');
            await route.continue();
        });
        const responsePromise = page.waitForResponse(response => response.url().endsWith('/reply/submit'));
        await page.locator('#sb_conversation_input').fill('Keep the accepted character settings.');
        await page.locator('#sb_conversation_send').click();
        const response = await responsePromise;
        if (afterAcceptance) {
            expect(response.status()).toBe(202);
            const accepted = await response.json();
            await edit('replacement');
            const replay = await account.post('/api/neconyan-conversation/reply/submit', payload);
            expect(replay.job.id).toBe(accepted.job.id);
            await page.close();
            await account.settled(accepted.job.id, 'failed');
            expect((await account.branch()).messages.filter(message => message.role === 'user')).toHaveLength(2);
        } else {
            expect(response.status()).toBe(409);
            await expect(page.locator('#sb_conversation_input')).toHaveValue('Keep the accepted character settings.');
            expect((await account.branch()).messages).toHaveLength(1);
        }
        expect(app.provider.calls).toHaveLength(0);
    });
}

for (const change of ['profile', 'branch', 'edit', 'delete']) {
    test(`manual regeneration rejects a ${change} change during image preparation`, async ({ app }) => {
        const account = await app.account({ configureSettings(saved) {
            saved.oai_settings.media_inlining = true;
        } });
        // Conversation only shows and fetches saved user images, so upload the picture rather than pointing at an app asset.
        const image = await fs.readFile(new URL('../public/img/neconyan/sleeping-tiger-right.webp', import.meta.url));
        const uploaded = await account.post('/api/images/upload', { image: image.toString('base64'), format: 'webp', filename: 'manual-preparation' });
        const imageUrl = `/${uploaded.path.replace(/^\/+/, '')}?manual-preparation`;
        await account.changeStore(store => {
            const messages = store.characters[account.threadKey].branches.main.messages;
            messages[0].extra = { image_url: imageUrl, conversation_mode_image: true };
            messages.push({ id: 'manual-reply', role: 'character', name: 'Durable Nova', mes: 'Keep this original reply.', timestamp: 1700000000001 });
        });
        const page = await account.open();
        let release;
        const held = new Promise(resolve => { release = resolve; });
        let reached;
        const preparing = new Promise(resolve => { reached = resolve; });
        await page.route('**/*manual-preparation', async route => {
            if (route.request().resourceType() === 'fetch') { reached(); await held; }
            await route.continue();
        });
        const row = page.locator('.sb-conversation-message[data-message-id="manual-reply"]');
        await row.locator('.sb-conversation-more-actions').click();
        await page.locator('[data-sb-conversation-action="regenerate-message"][data-message-id="manual-reply"]').click();
        await preparing;
        if (change === 'profile') {
            const saved = JSON.parse((await account.post('/api/settings/get')).settings);
            saved.extension_settings.connectionManager.profiles[0].model = 'changed-during-preparation';
            await account.post('/api/settings/save', saved);
        } else await account.changeStore(store => {
            const branch = store.characters[account.threadKey].branches.main;
            if (change === 'branch') branch.createdAt = Number(branch.createdAt) + 1;
            if (change === 'edit') branch.messages[0].mes = 'Edited source.';
            if (change === 'delete') branch.messages.shift();
        });
        const rejected = page.waitForResponse(response => response.url().endsWith('/rewrite/submit'));
        release();
        expect((await rejected).status()).toBe(409);
        expect((await account.branch()).messages.find(message => message.id === 'manual-reply').mes).toBe('Keep this original reply.');
        expect(app.provider.calls).toHaveLength(0);
        await page.close();
    });
}

for (const changeImage of [false, true]) {
    test(`manual regeneration ${changeImage ? 'rejects a changed' : 'accepts a saved'} inline image with compact source anchors`, async ({ app }) => {
        const account = await app.account();
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
        const image = 'data:image/png;base64,' + Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]).toString('base64');
        await account.changeStore(store => {
            const messages = store.characters[account.threadKey].branches.main.messages;
            messages[0].extra = { image_url: image, conversation_mode_image: true };
            messages.push({ id: 'inline-reply', role: 'character', name: 'Durable Nova', mes: 'Keep the inline reply.', timestamp: 1700000000001 });
        });
        const page = await account.open();
        await page.evaluate(() => Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true }));
        app.provider.mode.reply = { choices: [{ message: { content: 'Saved inline image accepted.' } }] };
        await page.route('**/api/neconyan-conversation/rewrite/submit', async route => {
            const body = route.request().postDataJSON();
            expect(body.triggers.every(anchor => /^[a-f0-9]{64}$/.test(anchor.revisionHash) && !anchor.revision)).toBe(true);
            expect(JSON.stringify(body.triggers).length).toBeLessThan(512);
            if (changeImage) await account.changeStore(store => {
                store.characters[account.threadKey].branches.main.messages[0].extra.image_url = 'data:image/png;base64,' + png.toString('base64');
            });
            await route.continue();
        });
        const response = page.waitForResponse(value => value.url().endsWith('/rewrite/submit'));
        await page.locator('.sb-conversation-message[data-message-id="inline-reply"] .sb-conversation-more-actions').click();
        await page.locator('[data-sb-conversation-action="regenerate-message"][data-message-id="inline-reply"]').click();
        expect((await response).status()).toBe(changeImage ? 409 : 202);
        await expect.poll(async () => (await account.branch()).messages.find(message => message.id === 'inline-reply').mes)
            .toBe(changeImage ? 'Keep the inline reply.' : 'Saved inline image accepted.');
        expect(app.provider.calls).toHaveLength(changeImage ? 0 : 1);
        await page.close();
    });
}

test('page-owned raw Conversation generation is retired without a provider call', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    const result = await page.evaluate(async () => {
        const generation = await import('/scripts/neconyan-conversation/generation.js');
        return { exported: 'generateConversationRaw' in generation };
    });
    expect(result).toEqual({ exported: false });
    const response = await account.context.request.post('/api/neconyan-conversation/binding/generate', { headers: account.headers,
        data: { target: { avatar: account.avatar }, options: { prompt: 'Reply now.' } } });
    expect(response.status()).toBe(409);
    expect((await response.json()).code).toBe('NATIVE_OPERATION_REQUIRED');
    expect(app.provider.calls).toHaveLength(0);
    await page.close();
});

for (const changeBinding of [false, true]) {
    test(`group batching ${changeBinding ? 'separates changed bindings' : 'uses later mentions with captured bindings'}`, async ({ app, browser }) => {
        const account = await app.account({ configureSettings(saved) {
            saved.extension_settings.connectionManager.profiles.push({ ...saved.extension_settings.connectionManager.profiles[0],
                id: 'group-other', name: 'Other group profile', model: 'group-other' });
        } });
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
            data: { ch_name: 'Durable Kit', description: 'A second group member.', first_mes: 'Hello.' } });
        expect(created.ok()).toBe(true);
        const partner = await created.text();
        const current = await account.post('/api/neconyan-conversation/store/get');
        const { group } = await account.post('/api/neconyan-conversation/group/create', { version: current.version,
            personaId: account.personaId, members: [account.avatar, partner], name: 'Captured group',
            settings: { enabled: true, availability: 'online', reply_delay_multiplier: 0 } });
        const page = await account.open();
        await page.evaluate(async ({ avatar, partner, groupId }) => {
            const context = await import('/scripts/neconyan-conversation/context.js');
            for (const member of [avatar, partner]) Object.assign(context.getConversationThreadStore(member, { groupId, create: true }).settings,
                { enabled: true, availability: 'online', connection_profile: 'durable', reply_delay_multiplier: 0 });
            await (await import('/scripts/neconyan-conversation/chrome.js')).openConversationWorkspaceForAvatar(avatar, { groupId });
            if (!await (await import('/scripts/neconyan-conversation/store-sync.js')).flushConversationStore()) throw new Error('Group setup failed');
        }, { avatar: account.avatar, partner, groupId: group.id });
        app.provider.mode.hold = [MODEL, 'group-other'];
        app.provider.mode.reply = { choices: [{ message: { content: 'Captured group reply.' } }] };
        const first = await send(page, 'Please wait for my next message.');
        expect(Object.keys(first.job.config.participantBindings).sort()).toEqual([account.avatar, partner].sort());
        if (changeBinding) await page.evaluate(async () => {
            const context = await import('/scripts/neconyan-conversation/context.js');
            context.getConversationStore().settings.connection_profile = 'group-other';
        });
        const second = await send(page, '@Durable Nova and @Durable Kit, please both answer.');
        expect(second.job.id === first.job.id).toBe(!changeBinding);
        expect(second.job.config.participantBindings[partner].profileId).toBe(changeBinding ? 'group-other' : 'durable');
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBeGreaterThanOrEqual(2);
        await app.release();
        await account.settled(first.job.id);
        await account.settled(second.job.id);
        const firstRoot = await account.job(first.job.id);
        expect(firstRoot.children).toHaveLength(2);
        for (const id of firstRoot.children) expect((await account.job(id)).credentialRef.profileId).toBe('durable');
        const secondRoot = await account.job(second.job.id);
        if (changeBinding) {
            expect(secondRoot.children.length).toBeGreaterThanOrEqual(1);
            for (const id of secondRoot.children) expect((await account.job(id)).credentialRef.profileId).toBe('group-other');
        }
        expect(app.provider.calls).toHaveLength(2 + (changeBinding ? secondRoot.children.length : 0));
        expect(app.provider.calls.filter(call => call.model === 'group-other')).toHaveLength(changeBinding ? secondRoot.children.length : 0);
    });
}

for (const phone of [false, true]) {
    for (const count of [249, 250]) {
        test(`${phone ? 'phone' : 'desktop'} retention at ${count} preserves a multi-bubble send and native effects`, async ({ app, browser }) => {
            const restart = !phone && count === 250;
            const account = await app.account({ phone, settings: { reply_delay_multiplier: restart ? 300 : 0 } });
            const history = Array.from({ length: count }, (_, index) => ({ id: `history-${index}`, role: 'user', name: 'User', mes: `Earlier ${index}`, timestamp: 1700000000000 + index }));
            await account.changeStore(store => { store.characters[account.threadKey].branches.main.messages = history; });
            await account.post('/api/neconyan-conversation/summary/submit', {
                submissionKey: 'retention-memory-coverage', summary: 'Earlier history already summarised.',
                target: { avatar: account.avatar, personaId: account.personaId, branchId: 'main' },
                branchCreatedAt: (await account.branch()).createdAt,
            });
            app.provider.mode.reply = { choices: [{ message: { content: 'First. [reminder: 1h | Retention reminder]\n\n' + 'Remaining reply. '.repeat(40) } }] };
            const page = await account.open();
            const accepted = await send(page, 'First new input.\n\nSecond new input.');
            expect(accepted.userMessageIds).toHaveLength(2);
            await page.close();
            expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
            if (restart) {
                await expect.poll(async () => (await account.branch()).messages.filter(message => message.role === 'character').length, { timeout: 30000 }).toBe(1);
                await app.restart();
                expect(app.processes[0].signal).toBe('SIGKILL');
            }
            await account.settled(accepted.job.id);
            const branch = await account.branch();
            expect(branch.messages).toHaveLength(250);
            expect(branch.messages.slice(0, -4).map(message => message.id)).toEqual(history.slice(count - 246).map(message => message.id));
            expect(branch.messages.slice(-4, -2).map(message => message.mes)).toEqual(['First new input.', 'Second new input.']);
            expect((await account.store()).reminders).toHaveLength(1);
            expect(app.provider.calls).toHaveLength(1);
            const reopened = await account.open();
            expect((await account.branch()).messages).toEqual(branch.messages);
            expect(app.provider.calls).toHaveLength(1);
            await reopened.close();
        });
    }
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} reply line breaks become separate character messages while a user line break stays in one message`, async ({ app }) => {
        const account = await app.account({ phone, settings: { reply_delay_multiplier: 0 } });
        app.provider.mode.reply = { choices: [{ message: { content: 'First line.\n```js\nconst kept = 1;\nconst whole = 2;\n```\nThird line.' } }] };
        const page = await account.open();
        const accepted = await send(page, 'User line one.\nUser line two.');
        expect(accepted.userMessageIds).toHaveLength(1);
        await account.settled(accepted.job.id);
        const branch = await account.branch();
        const replies = branch.messages.slice(-4);
        expect(replies.map(message => [message.role, message.mes])).toEqual([
            ['user', 'User line one.\nUser line two.'],
            ['character', 'First line.'],
            ['character', '```js\nconst kept = 1;\nconst whole = 2;\n```'],
            ['character', 'Third line.'],
        ]);
        expect(replies.filter(message => message.role === 'character').every(message => message.name === replies[1].name)).toBe(true);
        const reopened = await account.open();
        for (const message of replies.slice(1)) {
            await expect(reopened.locator(`.sb-conversation-message[data-message-id="${message.id}"]`)).toHaveCount(1);
        }
        await expect(reopened.locator('.sb-conversation-message')).toHaveCount(branch.messages.length);
        expect((await account.branch()).messages).toEqual(branch.messages);
        await reopened.close();
    });
}

for (const method of ['snapshot', 'folder', 'zip', 'reset then snapshot']) test(`restoring settings through ${method} invalidates a reply captured from newer history`, async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    expect((await account.context.request.post('/api/settings/make-snapshot', { headers: account.headers })).status()).toBe(204);
    const snapshots = await account.post('/api/settings/get-snapshots');
    const snapshot = snapshots.sort((a, b) => b.date - a.date)[0];
    expect(snapshot).toBeTruthy();
    const originalSettings = (await account.post('/api/settings/get')).settings;
    app.provider.mode.hold = MODEL;
    const accepted = await send(page, 'This newer input must not survive the backup restore.');
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
    await page.close();
    const before = await account.post('/api/neconyan-conversation/store/get');
    if (method === 'folder') {
        const source = path.join(app.directory, 'import');
        await fs.mkdir(source);
        await fs.writeFile(path.join(source, 'settings.json'), originalSettings);
        const imported = await account.post('/api/operations/submit', { key: 'fixture-folder-import', kind: 'account-import', mode: 'folder', path: source });
        await account.settled(imported.job.id);
    } else if (method === 'zip') {
        const archive = archiver('zip');
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        archive.append(originalSettings, { name: 'settings.json' });
        await archive.finalize();
        const response = await account.context.request.post('/api/operations/import-input', {
            headers: account.headers, multipart: { key: 'fixture-zip-source', avatar: { name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.concat(chunks) } },
        });
        expect(response.ok(), await response.text()).toBe(true);
        const imported = await account.post('/api/operations/submit', { key: 'fixture-zip-import', kind: 'account-import', mode: 'zip', inputId: (await response.json()).inputId });
        await account.settled(imported.job.id);
    } else {
        if (method === 'reset then snapshot') {
            expect((await account.context.request.post('/api/users/reset-settings', { headers: account.headers, data: { password: '' } })).status()).toBe(204);
            expect((await account.post('/api/neconyan-conversation/store/get')).version).toBeGreaterThan(before.version);
        }
        expect((await account.context.request.post('/api/settings/restore-snapshot', { headers: account.headers, data: { name: snapshot.name } })).status()).toBe(204);
    }
    const restored = await account.post('/api/neconyan-conversation/store/get');
    expect(restored.version).toBeGreaterThan(before.version);
    expect(restored.store.automation.mode).toBe('server');
    expect(restored.store.characters[account.threadKey].branches.main.messages.map(message => message.mes)).toEqual(['Original question.']);
    await app.release();
    await account.settled(accepted.job.id, 'interrupted');
    expect(await account.store()).toEqual(restored.store);
    expect(app.provider.calls).toHaveLength(1);
});

test('a lost first save of a new branch does not block the next real Send', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    await page.evaluate(async threadKey => {
        const { getConversationStore } = await import('/scripts/neconyan-conversation/context.js');
        const thread = getConversationStore().characters[threadKey];
        thread.branches.recovered = { ...structuredClone(thread.branches.main), id: 'recovered', createdAt: Date.now() + 1 };
        delete thread.branches.recovered.messageContentHash;
        delete thread.branches.recovered.messageEditRevision;
        thread.activeBranchId = 'recovered';
    }, account.threadKey);
    let dropped = false;
    await page.route('**/api/neconyan-conversation/store/save', async route => {
        if (dropped) return route.continue();
        const response = await route.fetch();
        if (response.status() === 409) return route.fulfill({ response });
        expect(response.ok(), await response.text()).toBe(true);
        dropped = true;
        await route.abort('failed');
    });
    expect(await page.evaluate(async () => {
        try { await (await import('/scripts/neconyan-conversation/store-sync.js')).persistConversationStoreNow(); }
        catch { return 'lost'; }
    })).toBe('lost');
    expect(dropped).toBe(true);
    expect((await account.store()).characters[account.threadKey].branches.recovered.messageContentHash).toMatch(/^[a-f0-9]{64}$/);
    const accepted = await send(page, 'Send after a lost branch save.');
    await page.close();
    await account.settled(accepted.job.id);
    expect((await account.branch('recovered')).messages.filter(message => message.mes === 'Send after a lost branch save.')).toHaveLength(1);
    expect(app.provider.calls).toHaveLength(1);
});

test('startup migration survives a native reply completed after the downloaded baseline', async ({ app }) => {
    const account = await app.account();
    const sending = await account.open();
    app.provider.mode.hold = MODEL;
    const accepted = await send(sending);
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
    await sending.close();
    await account.changeStore(store => { store.localStorageMigrated = false; });
    const page = await account.context.newPage();
    await page.addInitScript(() => {
        localStorage.setItem('sb_conv_thread_migrated.png', JSON.stringify([{ id: 'migrated-user', role: 'user', mes: 'Unsaved local migration.', timestamp: 1700000000000 }]));
        window.addEventListener('neconyan:ready', () => { window.migrationStartupReady = true; }, { once: true });
    });
    const startupRead = await holdFirstRequest(page, '**/api/settings/get', {
        // Section reads do not gate startup.
        pass: route => Boolean(route.request().postDataJSON()?.sections),
        async hold(route) {
            const response = await route.fetch();
            await app.release();
            await account.settled(accepted.job.id);
            await route.fulfill({ response });
        },
    });
    await page.goto('/');
    await page.waitForFunction(() => window.migrationStartupReady);
    expect(await page.evaluate(async () => (await import('/scripts/neconyan-conversation/store-sync.js')).flushConversationStore())).toBe(true);
    const saved = await account.store();
    expect(saved.characters[account.threadKey].branches.main.messages.filter(message => message.role === 'character')).toHaveLength(2);
    const allMessages = Object.values(saved.characters).flatMap(thread => Object.values(thread.branches || {}).flatMap(branch => branch.messages || []));
    expect(allMessages.filter(message => message.mes === 'Unsaved local migration.')).toHaveLength(1);
    await startupRead.finished;
    await page.close();
    expect(app.provider.calls).toHaveLength(1);
});

test('a replacement branch cannot join or repair the previous branch batch without a browser anchor', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    let payload;
    await page.route('**/reply/submit', route => {
        payload = route.request().postDataJSON();
        delete payload.branchCreatedAt;
        return route.continue({ postData: JSON.stringify(payload) });
    });
    const old = await send(page, 'Old branch input.');
    await page.close();
    await account.changeStore(store => {
        const branch = store.characters[account.threadKey].branches.main;
        branch.createdAt = 'replacement-identity';
        branch.messages = [];
    });
    expect((await account.context.request.post('/api/neconyan-conversation/reply/submit', { headers: account.headers, data: payload })).status()).toBe(409);
    const fresh = await account.open();
    const accepted = await send(fresh, 'New branch input.');
    expect(accepted.job.id).not.toBe(old.job.id);
    await fresh.close();
    await account.settled(old.job.id, 'failed');
    await account.settled(accepted.job.id);
    expect((await account.branch()).messages.filter(message => message.role === 'user').map(message => message.mes)).toEqual(['New branch input.']);
    expect(app.provider.calls).toHaveLength(1);
});

test('legacy repeated messages survive concurrent native additions and unrelated local edits', async ({ app }) => {
    const account = await app.account();
    const file = path.join(app.directory, 'data/default-user/settings.json');
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    const branch = saved.extension_settings.neconyan_conversation.characters[account.threadKey].branches.main;
    branch.messages = [{ role: 'user', mes: 'Repeated legacy message.' }, { role: 'user', mes: 'Repeated legacy message.' }];
    delete branch.messageEditRevision;
    delete branch.messageContentHash;
    await fs.writeFile(file, JSON.stringify(saved));
    const page = await account.context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    // Let both startup save debounces settle before the exact-version external write.
    let settledVersion = (await account.post('/api/neconyan-conversation/store/get')).version;
    await expect.poll(async () => {
        await delay(1500);
        const next = (await account.post('/api/neconyan-conversation/store/get')).version;
        const unchanged = next === settledVersion;
        settledVersion = next;
        return unchanged;
    }, { timeout: 20000 }).toBe(true);
    await page.evaluate(async () => {
        const { getConversationStore } = await import('/scripts/neconyan-conversation/context.js');
        getConversationStore().settings.custom_instructions = 'Keep this local edit.';
    });
    const current = await account.post('/api/neconyan-conversation/store/get');
    expect(current.version).toBe(settledVersion);
    await account.post('/api/neconyan-conversation/message/append', { avatar: account.avatar, personaId: account.personaId, version: current.version,
        message: { id: 'native-addition', role: 'character', name: 'Nova', mes: 'New server message.' } });
    expect(await page.evaluate(async () => {
        const sync = await import('/scripts/neconyan-conversation/store-sync.js');
        await sync.refreshConversationStore();
        await sync.refreshConversationStore();
        return sync.flushConversationStore();
    })).toBe(true);
    const result = await account.store();
    expect(result.settings.custom_instructions).toBe('Keep this local edit.');
    expect(result.characters[account.threadKey].branches.main.messages.map(message => message.mes)).toEqual(['Repeated legacy message.', 'Repeated legacy message.', 'New server message.']);
    await page.close();
    const reopened = await account.open();
    expect((await account.branch()).messages.map(message => message.mes)).toEqual(['Repeated legacy message.', 'Repeated legacy message.', 'New server message.']);
    await reopened.close();
});

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} message menus and pet controls remain accessible`, async ({ app }) => {
        const account = await app.account({ phone });
        await account.changeStore(store => {
            store.characters[account.threadKey].branches.main.messages.push({ id: 'cat-character', role: 'character', name: 'Durable Nova', mes: 'Hello.', timestamp: Date.now() });
        });
        const page = await account.open();
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const animals = page.locator('#sb_conversation_timeline .neconyan-message-sleeper');
        await expect(animals).toHaveCount(2);
        for (const animal of await animals.all()) {
            await expect(animal).toHaveAttribute('role', 'button');
            await expect(animal).toHaveAttribute('tabindex', '0');
            await expect(animal).toHaveAttribute('aria-label', 'Pet sleeping cat');
            const original = await animal.getAttribute('src');
            await animal.evaluate(img => {
                img.__petLog = [];
                new MutationObserver(() => img.__petLog.push(img.src)).observe(img, { attributes: true, attributeFilter: ['src'] });
            });
            const twitched = () => animal.evaluate(img => img.__petLog.splice(0).some(src => src.includes('-twitch.webp')));
            if (phone) await animal.tap({ position: { x: 48, y: 25 } });
            else await animal.click({ position: { x: 48, y: 25 } });
            await expect.poll(twitched).toBe(true);
            await expect(animal).toHaveAttribute('src', original);
            for (const key of ['Enter', 'Space']) {
                await animal.press(key);
                await expect.poll(twitched).toBe(true);
                await expect(animal).toHaveAttribute('src', original);
            }
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await animal.press('Enter');
            await delay(300);
            expect(await twitched()).toBe(false);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
        }
        for (const menu of await page.locator('#sb_conversation_timeline .sb-conversation-more-actions').all()) {
            await menu.click();
            await expect(menu).toHaveAttribute('aria-expanded', 'true');
            await menu.click();
            await expect(menu).toHaveAttribute('aria-expanded', 'false');
            await menu.press('Enter');
            await expect(menu).toHaveAttribute('aria-expanded', 'true');
            await menu.press('Space');
            await expect(menu).toHaveAttribute('aria-expanded', 'false');
        }
    });
    for (const { control, textProfile, activeConnection } of ['Send', 'Enter', 'Ask for reply', 'Branch from here'].flatMap(control => [false, true].flatMap(textProfile => [false, true].map(activeConnection => ({ control, textProfile, activeConnection }))))) {
        test(`${phone ? 'phone' : 'desktop'} ${activeConnection ? 'active ' + (textProfile ? 'text ' : 'chat ') : textProfile ? 'saved text ' : ''}${control}: zero-page completion and repeat-safe reopening`, async ({ app, browser }, info) => {
            const account = await app.account({ phone, textProfile, activeConnection, configureSettings(saved) {
                // Installing bundled assistants can change the active character while this fixture starts.
                saved.accountStorage = { ...saved.accountStorage, 'NeconyanAssistantSeed.v1': 'done' };
            } });
            await account.context.addInitScript(() => {
                window.addEventListener('neconyan:ready', () => { window.durableAppReady = true; }, { once: true });
            });
            const page = await account.open();
            await page.waitForFunction(() => window.durableAppReady === true);
            if (activeConnection) await acknowledgeActiveSettings(page);
            app.provider.mode.hold = textProfile ? 'text-writer' : MODEL;
            const original = await account.branch('main');
            if (control === 'Ask for reply') await page.locator('#sb_conversation_toggle_tools').click();
            if (control === 'Branch from here') {
                const menu = page.locator('.sb-conversation-message[data-message-id="seed-user"] .sb-conversation-more-actions');
                // Startup notices can still cover the first message on a slow machine; the check is about the button itself.
                await page.evaluate(() => window.toastr?.remove());
                const hit = await menu.evaluate(button => {
                    const rect = button.getBoundingClientRect();
                    return { width: rect.width, height: rect.height, reachable: [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]].every(([x, y]) =>
                        button.contains(document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y))) };
                });
                expect(hit).toEqual({ width: 44, height: 44, reachable: true });
                await menu.click();
            }
            const response = page.waitForResponse(response => response.url().endsWith('/reply/submit'));
            if (control === 'Send') {
                await page.locator('#sb_conversation_input').fill('Durable question.');
                await page.locator('#sb_conversation_send').click();
            } else if (control === 'Enter') {
                await page.locator('#sb_conversation_input').fill('Durable question.');
                await page.locator('#sb_conversation_input').press('Shift+Enter');
                expect(app.provider.calls).toHaveLength(0);
                await page.locator('#sb_conversation_input').press('Enter');
            } else if (control === 'Ask for reply') {
                await page.locator('[data-sb-conversation-action="force-response"]').click();
            } else {
                await page.locator('[data-sb-conversation-action="branch-from-message"]').click();
            }
            const acceptedResponse = await response;
            expect(acceptedResponse.ok(), await acceptedResponse.text()).toBe(true);
            const accepted = await acceptedResponse.json();
            if (activeConnection) expect(accepted.job.config.participantBindings[account.avatar].kind).toBe('active');
            if (['Send', 'Enter'].includes(control)) {
                expect(accepted.inputDurable).toBe(true);
                await expect(page.locator('#sb_conversation_input')).toHaveValue('');
            }
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
            if (textProfile) {
                expect(app.provider.calls[0].prompt).toContain('<user>');
                expect(app.provider.calls[0].prompt).toContain('<assistant>');
                expect(app.provider.calls[0].prompt).toContain('Original question.');
                expect(accepted.job.config.participantBindings[account.avatar].backend).toBe('text');
            }
            const geometry = await page.locator('#sb_conversation_send').evaluate(element => ({
                width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height,
                touch: navigator.maxTouchPoints, viewport: { width: innerWidth, height: innerHeight },
                overflow: document.documentElement.scrollWidth > innerWidth,
            }));
            await info.attach('geometry', { body: JSON.stringify(geometry), contentType: 'application/json' });
            expect(geometry.overflow).toBe(false);
            if (phone) {
                expect(geometry.touch).toBeGreaterThan(0);
                expect(geometry.width).toBeGreaterThanOrEqual(44);
                expect(geometry.height).toBeGreaterThanOrEqual(44);
            }
            await info.attach('before-closing', { body: await page.screenshot(), contentType: 'image/png' });
            await page.close();
            expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
            await app.release();
            await account.settled(accepted.job.id);
            const branch = await account.branch();
            expect(branch.messages.filter(message => message.role === 'character').map(message => message.mes)).toEqual(['Durable first reply.', 'Durable second reply.']);
            expect((await account.store()).reminders.filter(reminder => reminder.reason === 'Durable reminder' || reminder.message === 'Durable reminder' || reminder.text === 'Durable reminder')).toHaveLength(1);
            expect((await account.store()).runtimeStatusOverrides[`${account.personaId}\u001f${account.avatar}`]).toMatchObject({ status: 'dnd', activity: 'fixture rest' });
            if (control === 'Branch from here') {
                expect(branch.id).not.toBe('main');
                expect((await account.branch('main')).messages).toEqual(original.messages);
            }
            const reopened = await account.open();
            for (const message of branch.messages.filter(message => message.role === 'character')) {
                await expect(reopened.locator(`#sb_conversation_timeline .sb-conversation-message[data-message-id="${message.id}"]`)).toHaveCount(1);
            }
            expect((await account.branch()).messages).toEqual(branch.messages);
            expect(app.provider.calls).toHaveLength(1);
            await info.attach('after-reopening', { body: await reopened.screenshot(), contentType: 'image/png' });
            await info.attach('saved-branch', { body: JSON.stringify(branch), contentType: 'application/json' });
        });
    }
}

test('draft survives a lost accepted response and retries the identical submission', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    app.provider.mode.hold = MODEL;
    const input = page.locator('#sb_conversation_input');
    const send = page.locator('#sb_conversation_send');
    // The first request and the app's own three resends all lose their answer,
    // so only the taps below can reach the server again.
    const lostAttempts = 1 + 3;
    const submissions = [];
    let first;
    await page.route('**/reply/submit', async route => {
        submissions.push(route.request().postDataJSON());
        await expect(input).toHaveValue('Keep this draft.');
        // While a submission is in flight a tap would be ignored, so Send must say so.
        await expect(send).toBeDisabled();
        if (submissions.length > 1 && submissions.length <= lostAttempts) {
            await route.abort('failed');
            return;
        }
        if (submissions.length === lostAttempts + 1) {
            await route.fulfill({ status: 429, json: { error: 'rate_limited' } });
            return;
        }
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBe(true);
        const accepted = await response.json();
        expect(accepted.inputDurable).toBe(true);
        expect((await account.branch()).messages.filter(message => accepted.userMessageIds.includes(message.id))).toHaveLength(1);
        if (!first) { first = accepted; await route.abort('failed'); }
        else { expect(accepted.job.id).toBe(first.job.id); await route.fulfill({ response }); }
    });
    await input.fill('Keep this draft.');
    await send.click();
    // The resends wait 0, 1 and 2 seconds before giving up on confirmation.
    await expect(page.locator('#toast-container .toast-error', { hasText: 'Reply not confirmed' })).toBeVisible({ timeout: 15000 });
    expect(submissions).toHaveLength(lostAttempts);
    await expect(input).toHaveValue('Keep this draft.');
    await expect(send).toBeEnabled();
    const limited = page.waitForResponse(response => response.url().endsWith('/reply/submit') && response.status() === 429);
    await send.click();
    await limited;
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
    await page.evaluate(async () => {
        const { extension_settings } = await import('/scripts/extensions.js');
        extension_settings.connectionManager.profiles[0].model = 'changed-after-acceptance';
        if (!await (await import('/script.js')).saveSettings(0, { returnResult: true })) throw new Error('Settings were not saved');
    });
    await expect(input).toHaveValue('Keep this draft.');
    await expect(send).toBeEnabled();
    await send.click();
    await expect(input).toHaveValue('');
    expect(submissions).toHaveLength(lostAttempts + 2);
    for (const submission of submissions) expect(submission).toEqual(submissions[0]);
    await app.release();
    await account.settled(first.job.id);
    expect(app.provider.calls).toHaveLength(1);
    expect((await account.branch()).messages.filter(message => message.mes === 'Keep this draft.')).toHaveLength(1);
});

test('an automatic resend recovers a lost accepted submission without another tap', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    app.provider.mode.hold = MODEL;
    const input = page.locator('#sb_conversation_input');
    const send = page.locator('#sb_conversation_send');
    const submissions = [];
    let first;
    await page.route('**/reply/submit', async route => {
        submissions.push(route.request().postDataJSON());
        await expect(input).toHaveValue('Recover this draft.');
        await expect(send).toBeDisabled();
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBe(true);
        const accepted = await response.json();
        expect(accepted.inputDurable).toBe(true);
        if (!first) { first = accepted; await route.abort('failed'); }
        else { expect(accepted.job.id).toBe(first.job.id); await route.fulfill({ response }); }
    });
    await input.fill('Recover this draft.');
    await send.click();
    await expect(input).toHaveValue('');
    await expect(send).toBeEnabled();
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual(submissions[0]);
    await expect(page.locator('#toast-container .toast-error')).toHaveCount(0);
    await app.release();
    await account.settled(first.job.id);
    expect(app.provider.calls).toHaveLength(1);
    expect((await account.branch()).messages.filter(message => message.mes === 'Recover this draft.')).toHaveLength(1);
});

for (const boundary of ['solo chat', 'group chat', 'group metadata']) {
    test(`native aside ${boundary} save rejects a shared-browser account switch before writing`, async ({ app }) => {
        const first = await app.account({ settings: { roleplay_reactions: true } });
        await first.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
        const second = await app.account({ handle: 'second-user' });
        const group = boundary === 'solo chat' ? null : await first.post('/api/groups/create', {
            name: 'Private group', members: [first.avatar], conversation_settings: { enabled: true, roleplay_reactions: true },
        });
        const page = await first.open();
        const source = await page.evaluate(async ({ avatar, group }) => {
            const context = window.SillyTavern.getContext();
            const chrome = await import('/scripts/neconyan-conversation/chrome.js');
            chrome.setConversationInterfaceActive(false);
            if (group) {
                const groups = await import('/scripts/group-chats.js');
                await groups.getGroups();
                await groups.openGroupById(group.id);
            } else {
                await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
            }
            chrome.disableConversationModeForCurrentCharacter();
            if (group) {
                const conversation = await import('/scripts/neconyan-conversation/context.js');
                Object.assign(conversation.getConversationThreadStore(avatar, { groupId: group.id, create: true }).settings,
                    { enabled: true, roleplay_reactions: true, availability: 'online' });
            }
            window.SillyTavern.getContext().chat.push({ is_user: true, name: 'User', mes: 'Private aside source.', send_date: Date.now() });
            chrome.setConversationInterfaceActive(false);
            await (await import('/script.js')).saveChatConditional({ throwOnError: true });
            return {
                messageIndex: window.SillyTavern.getContext().chat.length - 1,
                settings: (await import('/scripts/neconyan-conversation/settings-store.js')).getSettings(avatar, { groupId: group?.id || '' }),
            };
        }, { avatar: first.avatar, group });
        expect(source.settings.enabled).toBe(true);
        expect(source.settings.roleplay_reactions).toBe(true);
        const destination = path.join(app.directory, 'data', 'second-user');
        await warmSharedBrowserThumbnails(second);
        const before = (await fs.readdir(destination, { recursive: true })).sort();
        const effects = await second.effects();
        const endpoint = boundary === 'solo chat' ? '/api/chats/save' : boundary === 'group chat' ? '/api/chats/group/save' : '/api/groups/edit';
        await page.route('**' + endpoint, async route => {
            expect(route.request().headers()['x-neconyan-account']).toBe('default-user');
            await first.post('/api/users/login', { handle: 'second-user', password: '' });
            await route.continue();
        });
        const response = page.waitForResponse(response => response.url().endsWith(endpoint));
        // The page reports the rendered message; the save it insists on first is
        // the boundary a shared browser can cross, so the event must die there.
        const triggered = page.evaluate(async ({ kind, messageIndex }) => {
            const aside = await import('/scripts/neconyan-conversation/auto-engine.js');
            return aside.submitConversationAsideEvent(kind, messageIndex);
        }, { kind: group ? 'mention' : 'rendered', messageIndex: source.messageIndex });
        const rejected = await response;
        expect(rejected.status()).toBe(409);
        expect(await rejected.json()).toEqual(boundary === 'group metadata'
            ? { error: 'account_changed' } : { error: 'account_changed', code: 'ROLEPLAY_ACCOUNT_CHANGED' });
        expect(await triggered).toBeNull();
        expect((await fs.readdir(destination, { recursive: true })).sort()).toEqual(before);
        expect(await second.effects()).toEqual(effects);
        expect(app.provider.calls).toHaveLength(0);
    });
}

for (const boundary of ['preparing', 'generating']) {
    test(`HTTP cancellation while ${boundary} prevents late effects`, async ({ app }) => {
        const account = await app.account();
        const page = await account.open();
        app.provider.mode.hold = MODEL;
        const accepted = await send(page);
        if (boundary === 'generating') await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
        else expect((await account.job(accepted.job.id)).stage).toBe('preparing');
        await account.post(`/api/jobs/${accepted.job.id}/cancel`);
        await page.close();
        await app.release();
        await account.settled(accepted.job.id, 'cancelled');
        const before = await account.effects();
        expect(before.branch.messages.filter(message => message.role === 'character')).toHaveLength(0);
        await noLateEffects(account, before);
        expect(app.provider.calls).toHaveLength(boundary === 'generating' ? 1 : 0);
    });
}

for (const action of ['cancel', 'restart']) {
    test(`partial delivery ${action} preserves committed effects without repeating the provider`, async ({ app, browser }) => {
        const account = await app.account({ settings: { reply_delay_multiplier: 300 } });
        const second = 'Remaining delivery. '.repeat(40).trim();
        app.provider.mode.reply.choices[0].message.content = `First. [reminder: 1h | First effect]\n\n${second} [reminder: 2h | Second effect]`;
        const page = await account.open();
        const accepted = await send(page);
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await expect.poll(async () => (await account.store()).reminders.map(item => item.text), { timeout: 30000 }).toEqual(['First effect']);
        const before = await account.effects();
        expect(before.branch.messages.filter(item => item.role === 'character').map(item => item.mes)).toEqual(['First.']);
        const root = await account.job(accepted.job.id);
        expect((await account.job(root.children[0])).resume).toBe('delivery');
        if (action === 'cancel') {
            await account.post(`/api/jobs/${root.id}/cancel`);
            await account.settled(root.id, 'cancelled');
            // Stop keeps prose already returned by the provider, but does not
            // execute the command embedded in the as-yet undelivered bubble.
            const stopped = await account.effects();
            expect(stopped.branch.messages.slice(0, before.branch.messages.length)).toEqual(before.branch.messages);
            expect(stopped.branch.messages.slice(before.branch.messages.length)).toEqual([
                expect.objectContaining({ role: 'character', mes: second }),
            ]);
            expect(stopped.reminders).toEqual(before.reminders);
            expect(stopped.runtimeStatusOverrides).toEqual(before.runtimeStatusOverrides);
            await delay(11200);
            expect(await account.effects()).toEqual(stopped);
        } else {
            await app.restart();
            expect(app.processes[0].signal).toBe('SIGKILL');
            await account.settled(root.id);
            expect((await account.branch()).messages.filter(item => item.role === 'character').map(item => item.mes)).toEqual(['First.', second]);
            expect((await account.store()).reminders.map(item => item.text)).toEqual(['First effect', 'Second effect']);
        }
        const saved = await account.effects();
        await account.open();
        expect(await account.effects()).toEqual(saved);
        expect(app.provider.calls).toHaveLength(1);
    });
}

test('a newer draft survives delayed acknowledgement of an older accepted draft', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let accepted;
    await page.route('**/reply/submit', async route => {
        const response = await route.fetch();
        accepted = await response.json();
        await gate;
        await route.fulfill({ response });
    });
    await page.locator('#sb_conversation_input').fill('Accepted old draft.');
    await page.locator('#sb_conversation_send').click();
    try {
        await expect.poll(() => accepted?.inputDurable).toBe(true);
        await expect(page.locator('#sb_conversation_input')).toHaveValue('Accepted old draft.');
        await page.locator('#sb_conversation_input').fill('New unsent draft.');
    } finally { release(); }
    await expect(page.locator('#sb_conversation_send')).toBeEnabled();
    await expect(page.locator('#sb_conversation_input')).toHaveValue('New unsent draft.');
    await account.settled(accepted.job.id);
    expect((await account.branch()).messages.filter(item => item.role === 'user').map(item => item.mes)).toEqual(['Original question.', 'Accepted old draft.']);
});

test('a missing saved binding rejects Send without consuming the draft', async ({ app }) => {
    const account = await app.account({ settings: { connection_profile: 'missing-profile' } });
    const page = await account.open();
    const before = await account.effects();
    await page.locator('#sb_conversation_input').fill('Do not lose this.');
    let submissions = 0;
    page.on('request', request => { if (request.url().endsWith('/reply/submit') || request.url().endsWith('/upload')) submissions++; });
    const response = page.waitForResponse(response => response.url().endsWith('/binding/preflight'));
    await page.locator('#sb_conversation_send').click();
    expect((await response).ok()).toBe(false);
    await expect(page.locator('#sb_conversation_send')).toBeEnabled();
    await expect(page.locator('#sb_conversation_input')).toHaveValue('Do not lose this.');
    expect(await account.effects()).toEqual(before);
    expect(app.provider.calls).toHaveLength(0);
    expect(submissions).toBe(0);
});

for (const invalid of ['invalid token IDs', 'missing Ollama model', 'incomplete Azure settings', 'literal bias braces', 'expanded invalid token IDs', 'assistant suffix token IDs']) {
    test(`active preflight rejects ${invalid} before uploading or accepting input`, async ({ app }) => {
        const account = await app.account({ activeConnection: true, textProfile: invalid !== 'incomplete Azure settings', configureSettings(saved) {
            if (invalid === 'invalid token IDs') {
                saved.textgenerationwebui_settings.send_banned_tokens = true;
                saved.textgenerationwebui_settings.banned_tokens = '[oops]';
            }
            if (invalid === 'missing Ollama model') {
                saved.textgenerationwebui_settings.type = 'ollama';
                saved.textgenerationwebui_settings.ollama_model = '';
            }
            if (invalid === 'incomplete Azure settings') Object.assign(saved.oai_settings, {
                chat_completion_source: 'azure_openai', azure_openai_model: 'saved', azure_base_url: 'http://127.0.0.1:6000',
                azure_deployment_name: '', azure_api_version: '2024-02-01',
            });
            if (invalid === 'literal bias braces') saved.textgenerationwebui_settings.logit_bias = [{ text: '[{{user}}]', value: 0 }];
            if (invalid === 'expanded invalid token IDs') {
                saved.extension_settings.variables = { global: { invalidBan: '[oops]' } };
                Object.assign(saved.textgenerationwebui_settings, { send_banned_tokens: true, banned_tokens: '{{getglobalvar::invalidBan}}' });
            }
            if (invalid === 'assistant suffix token IDs') {
                saved.power_user.experimental_macro_engine = true;
                Object.assign(saved.power_user.instruct, { macro: true, output_suffix: '{{setvar::ban::[oops]}}' });
                Object.assign(saved.textgenerationwebui_settings, { send_banned_tokens: true, banned_tokens: '{{getvar::ban}}' });
            }
        } });
        if (invalid === 'assistant suffix token IDs') await account.changeStore(store => {
            store.characters[account.threadKey].branches.main.messages.push({ id: 'previous-assistant', role: 'character', mes: 'A previous answer.', timestamp: 1700000000001 });
        });
        const page = await account.open();
        const before = await account.effects();
        const writes = [];
        page.on('request', request => { if (/\/reply\/submit$|\/upload$/.test(request.url())) writes.push(request.url()); });
        const draft = 'Keep this attachment.';
        await page.locator('#sb_conversation_input').fill(draft);
        await page.locator('#sb_conversation_file_input').setInputFiles({ name: 'retained.txt', mimeType: 'text/plain', buffer: Buffer.from('private attachment') });
        const rejected = page.waitForResponse(async response => response.url().endsWith('/binding/preflight') && !response.ok()
            && (await response.json()).error !== 'active_settings_ack_required');
        await page.locator('#sb_conversation_send').click();
        expect((await rejected).status()).toBe(409);
        await expect(page.locator('#sb_conversation_send')).toBeEnabled();
        await expect(page.locator('#sb_conversation_input')).toHaveValue(draft);
        expect(await page.locator('#sb_conversation_file_input').evaluate(input => input.files.length)).toBe(1);
        expect(writes).toEqual([]);
        expect(await account.effects()).toEqual(before);
        expect(app.provider.calls).toHaveLength(0);
    });
}

test('manual preflight follows prefill-first macro order', async ({ app }) => {
    const account = await app.account({ activeConnection: true, textProfile: true, configureSettings(saved) {
        saved.power_user.experimental_macro_engine = true;
        Object.assign(saved.textgenerationwebui_settings, { send_banned_tokens: true, banned_tokens: '[1{{getvar::ban}}]' });
    } });
    const page = await account.open();
    const status = await page.evaluate(async avatar => {
        try {
            await (await import('/scripts/neconyan-conversation/generation.js')).captureConversationTextBinding({ avatar }, {
                prompt: '{{if .flag}}{{setvar::ban::,oops}}{{/if}}', prefill: '{{setvar::flag::true}}', responseLength: 73,
            });
        } catch (error) { return error.status; }
    }, account.avatar);
    expect(status).toBe(409);
    expect(app.provider.calls).toHaveLength(0);
});

test('failed store acknowledgement prevents submission and preserves the draft', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    let submissions = 0;
    page.on('request', request => { if (request.url().endsWith('/reply/submit')) submissions++; });
    await page.route('**/api/neconyan-conversation/store/save', route => route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
    await page.locator('#sb_conversation_input').fill('Keep after failed save.');
    const failed = page.waitForResponse(response => response.url().endsWith('/store/save') && response.status() === 503);
    await page.locator('#sb_conversation_send').click();
    await failed;
    await expect(page.locator('#sb_conversation_send')).toBeEnabled();
    await expect(page.locator('#sb_conversation_input')).toHaveValue('Keep after failed save.');
    expect(submissions).toBe(0);
    expect(app.provider.calls).toHaveLength(0);
});

for (const change of ['edit', 'delete', 'replace branch', 'delete destination', 'append']) {
    test(`held generation ${change} respects the captured source and destination`, async ({ app }) => {
        const account = await app.account();
        const page = await account.open();
        app.provider.mode.hold = MODEL;
        const accepted = await send(page);
        await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
        await page.close();
        await account.changeStore(store => {
            const branch = store.characters[account.threadKey].branches.main;
            if (change === 'edit') branch.messages[0].mes = 'Edited source.';
            else if (change === 'delete') branch.messages.splice(0, 1);
            else if (change === 'replace branch') branch.createdAt = String(Date.now() + 1000);
            else if (change === 'delete destination') delete store.characters[account.threadKey];
            else branch.messages.push({ id: 'later-user', role: 'user', name: 'User', mes: 'Later append.', timestamp: Date.now() });
        });
        const before = await account.effects();
        await app.release();
        await account.settled(accepted.job.id, change === 'append' ? 'completed' : 'interrupted');
        if (change === 'append') {
            expect((await account.branch()).messages.filter(item => item.role === 'character')).toHaveLength(2);
            expect((await account.branch()).messages.some(item => item.id === 'later-user')).toBe(true);
        } else expect(await account.effects()).toEqual(before);
        expect(app.provider.calls).toHaveLength(1);
    });
}

test('an unrelated save from a stale tab retains native replies and effect receipts', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    app.provider.mode.hold = MODEL;
    const accepted = await send(page);
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
    await page.close();
    const stale = await account.open();
    const snapshot = await account.post('/api/neconyan-conversation/store/get');
    await stale.route('**/api/neconyan-conversation/store/get', route => route.fulfill({ json: snapshot }));
    await app.release();
    await account.settled(accepted.job.id);
    const saved = await account.effects();
    const localMessages = await stale.evaluate(async key => {
        const { extension_settings } = await import('/scripts/extensions.js');
        return extension_settings.neconyan_conversation.characters[key].branches.main.messages;
    }, account.threadKey);
    expect(localMessages.some(item => item.role === 'character')).toBe(false);
    const request = stale.waitForRequest(request => request.url().endsWith('/api/settings/save'));
    const preference = await stale.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.confirm_message_delete = !power_user.confirm_message_delete;
        await (await import('/script.js')).saveSettings();
        return power_user.confirm_message_delete;
    });
    expect((await request).postDataJSON()._conversationOmitted).toBe(true);
    expect(JSON.parse((await account.post('/api/settings/get')).settings).power_user.confirm_message_delete).toBe(preference);
    expect(await account.effects()).toEqual(saved);
    await stale.unroute('**/api/neconyan-conversation/store/get');
    await stale.evaluate(async () => {
        const sync = await import('/scripts/neconyan-conversation/store-sync.js');
        await sync.refreshConversationStore();
        if (!await sync.flushConversationStore()) throw new Error('Refresh/save failed');
    });
    expect(await account.effects()).toEqual(saved);
});

test('two real accounts isolate overlapping submission keys, prompts, results and cancellation', async ({ app }) => {
    const first = await app.account();
    await first.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
    const second = await app.account({ handle: 'second-user' });
    const a = await first.open();
    const b = await second.open();
    for (const page of [a, b]) {
        await page.route('**/reply/submit', route => route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), submissionKey: 'same-account-test-key' }) }));
    }
    app.provider.mode.hold = MODEL;
    const acceptedA = await send(a, 'Account A question.');
    const acceptedB = await send(b, 'Account B question.');
    expect(acceptedA.job.id).not.toBe(acceptedB.job.id);
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
    for (const [account, other] of [[first, acceptedB], [second, acceptedA]]) {
        const listed = await (await account.context.request.get('/api/jobs/list')).json();
        expect(listed.jobs.some(job => job.id === other.job.id)).toBe(false);
        for (const suffix of ['', '/result']) expect((await account.context.request.get(`/api/jobs/${other.job.id}${suffix}`)).status()).toBe(404);
        expect((await account.context.request.post(`/api/jobs/${other.job.id}/cancel`, { headers: account.headers, data: {} })).status()).toBe(404);
    }
    const prompts = app.provider.calls.map(call => JSON.stringify(call.messages));
    expect(prompts.filter(text => text.includes('Account A question.') && !text.includes('Account B question.'))).toHaveLength(1);
    expect(prompts.filter(text => text.includes('Account B question.') && !text.includes('Account A question.'))).toHaveLength(1);
    await first.post(`/api/jobs/${acceptedA.job.id}/cancel`);
    await a.close();
    await b.close();
    await app.release();
    await first.settled(acceptedA.job.id, 'cancelled');
    await second.settled(acceptedB.job.id);
    expect((await first.branch()).messages.filter(item => item.role === 'character')).toHaveLength(0);
    expect((await second.branch()).messages.filter(item => item.role === 'character')).toHaveLength(2);
});

test('attachment-only Send keeps its file until accepted and includes extracted text in the saved request', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    const input = page.locator('#sb_conversation_file_input');
    await input.setInputFiles({ name: 'durable-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Exclusive attachment fixture text.') });
    let accepted;
    await page.route('**/reply/submit', async route => {
        expect(await input.evaluate(element => element.files.length)).toBe(1);
        const response = await route.fetch();
        accepted = await response.json();
        expect(accepted.inputDurable).toBe(true);
        expect(await input.evaluate(element => element.files.length)).toBe(1);
        await route.fulfill({ response });
    });
    await page.locator('#sb_conversation_send').click();
    await expect.poll(() => input.evaluate(element => element.files.length)).toBe(0);
    await page.close();
    await account.settled(accepted.job.id);
    expect(JSON.stringify(app.provider.calls[0].messages)).toContain('Exclusive attachment fixture text.');
    const attachment = (await account.branch()).messages.find(item => accepted.userMessageIds.includes(item.id));
    expect(JSON.stringify(attachment.extra)).toContain('durable-note');
});

test('native image delivery saves a real image with zero pages and reopening does not regenerate it', async ({ app, browser }) => {
    const images = await app.images();
    const account = await app.account({ settings: { image_gen_enabled: true }, configureSettings(saved) {
        saved.extension_settings['quick-image-gen'] = { provider: 'local', localUrl: images.url.replace(/\/v1$/, ''),
            localType: 'stable-diffusion', a1111Model: 'nova.safetensors', sampler: 'euler_a' };
    } });
    app.provider.mode.reply.choices[0].message.content = 'Here you are. [selfie: context="A cheerful portrait"]';
    app.provider.mode.hold = MODEL;
    const page = await account.open();
    const accepted = await send(page, 'A cheerful greeting.');
    await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
    await page.close();
    expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
    await app.release();
    await account.settled(accepted.job.id);
    const messages = (await account.branch()).messages;
    const pictures = messages.filter(item => item.extra?.conversation_mode_image);
    expect(pictures).toHaveLength(1);
    const image = await account.context.request.get(pictures[0].extra.image_url);
    expect(image.ok()).toBe(true);
    expect((await image.body()).subarray(1, 4).toString()).toBe('PNG');
    const reopened = await account.open();
    const visible = reopened.locator(`.sb-conversation-message[data-message-id="${pictures[0].id}"] img`).filter({ visible: true });
    expect(await visible.evaluateAll(elements => elements.some(img => img.complete && img.naturalWidth === 1))).toBe(true);
    expect((await account.branch()).messages).toEqual(messages);
    expect(app.provider.calls).toHaveLength(1);
    expect(images.calls).toHaveLength(1);
});

for (const target of ['trigger', 'reply target']) {
    for (const change of ['edit', 'delete']) {
        test(`before acceptance ${change} of the ${target} refuses the captured request`, async ({ app }) => {
            const account = await app.account();
            if (target === 'reply target') await account.changeStore(store => {
                store.characters[account.threadKey].branches.main.messages.push({ id: 'reply-target', role: 'character', name: 'Durable Nova', mes: 'Reply to me.', timestamp: Date.now() });
            });
            const page = await account.open();
            if (target === 'trigger') await page.locator('#sb_conversation_toggle_tools').click();
            else {
                await page.locator('.sb-conversation-message[data-message-id="reply-target"] .sb-conversation-more-actions').click();
                await page.locator('[data-sb-conversation-action="reply-message"][data-message-id="reply-target"]').click();
                await page.locator('#sb_conversation_input').fill('Keep this targeted draft.');
            }
            let before;
            await page.route('**/reply/submit', async route => {
                await account.changeStore(store => {
                    const messages = store.characters[account.threadKey].branches.main.messages;
                    const index = messages.findIndex(item => item.id === (target === 'trigger' ? 'seed-user' : 'reply-target'));
                    if (change === 'edit') messages[index].mes = 'Edited before acceptance.';
                    else messages.splice(index, 1);
                });
                before = await account.effects();
                await route.continue();
            });
            const response = page.waitForResponse(response => response.url().endsWith('/reply/submit'));
            await page.locator(target === 'trigger' ? '[data-sb-conversation-action="force-response"]' : '#sb_conversation_send').click();
            expect((await response).status()).toBe(409);
            await expect(page.locator('#sb_conversation_send')).toBeEnabled();
            if (target === 'reply target') await expect(page.locator('#sb_conversation_input')).toHaveValue('Keep this targeted draft.');
            expect(await account.effects()).toEqual(before);
            expect(app.provider.calls).toHaveLength(0);
        });
    }
}

test('startup retains the settings owner when the shared browser changes account before profile loading', async ({ app }) => {
    const first = await app.account();
    await first.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
    const second = await app.account({ handle: 'second-user' });
    const beforeA = await first.post('/api/neconyan-conversation/store/get');
    const beforeB = await second.post('/api/neconyan-conversation/store/get');
    expect(beforeA.version).toBe(beforeB.version);
    const page = await first.context.newPage();
    const startupRead = await holdFirstRequest(page, '**/api/settings/get', {
        async hold(route) {
            const response = await route.fetch();
            expect((await response.json()).inChatAgentAccount).toBe('default-user');
            await first.post('/api/users/login', { handle: 'second-user', password: '' });
            await route.fulfill({ response });
        },
    });
    await page.goto('/');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/user.js')).getCurrentUserHandle())).toBe('second-user');
    const outcomes = await page.evaluate(async () => {
        const sync = await import('/scripts/neconyan-conversation/store-sync.js');
        return Promise.all([sync.flushConversationStore, sync.refreshConversationStore].map(async operation => {
            try { await operation(); return 'accepted'; } catch (error) { return error.message; }
        }));
    });
    expect(outcomes).toEqual(['account_changed', 'account_changed']);
    expect(await second.post('/api/neconyan-conversation/store/get')).toEqual(beforeB);
    await startupRead.finished;
    await page.close();
    await first.post('/api/users/login', { handle: 'default-user', password: '' });
    expect(await first.post('/api/neconyan-conversation/store/get')).toEqual(beforeA);
    expect(app.provider.calls).toHaveLength(0);
});

test('a stale page cannot submit into another account after its shared browser signs in again', async ({ app }) => {
    const first = await app.account();
    await first.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
    const second = await app.account({ handle: 'second-user' });
    const page = await first.open();
    const original = await first.store();
    await second.changeStore(store => { store.characters = structuredClone(original.characters); });
    const before = await second.effects();
    const jobsBefore = await (await second.context.request.get('/api/jobs/list')).json();
    await page.route('**/reply/submit', async route => {
        expect(route.request().headers()['x-neconyan-account']).toBe('default-user');
        await first.post('/api/users/login', { handle: 'second-user', password: '' });
        await route.continue();
    });
    app.provider.mode.hold = MODEL;
    await page.locator('#sb_conversation_input').fill('Private account A draft.');
    const response = page.waitForResponse(response => response.url().endsWith('/reply/submit'));
    await page.locator('#sb_conversation_send').click();
    const rejected = await response;
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).error).toBe('account_changed');
    await expect(page.locator('#sb_conversation_send')).toBeEnabled();
    await expect(page.locator('#sb_conversation_input')).toHaveValue('Private account A draft.');
    expect(await second.effects()).toEqual(before);
    const failures = await page.evaluate(async () => {
        const jobs = await import('/scripts/jobs.js');
        const outcomes = [];
        for (const call of [() => jobs.listJobs(), () => jobs.getJob('missing'), () => jobs.cancelJob('missing')]) {
            try { await call(); outcomes.push('accepted'); }
            catch (error) { outcomes.push({ status: error.status, message: error.message }); }
        }
        return outcomes;
    });
    expect(failures).toEqual(Array(3).fill({ status: 409, message: 'account_changed' }));
    await page.evaluate(() => document.getElementById('account_button').click());
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/user.js')).getCurrentUserHandle())).toBe('second-user');
    const storeFailures = await page.evaluate(async () => {
        const sync = await import('/scripts/neconyan-conversation/store-sync.js');
        const outcomes = [];
        for (const operation of [sync.flushConversationStore, sync.refreshConversationStore]) {
            try { await operation(); outcomes.push('accepted'); }
            catch (error) { outcomes.push(error.message); }
        }
        return outcomes;
    });
    expect(storeFailures).toEqual(['account_changed', 'account_changed']);
    expect(await second.effects()).toEqual(before);
    expect(await (await second.context.request.get('/api/jobs/list')).json()).toEqual(jobsBefore);
    expect(app.provider.calls).toHaveLength(0);
});

for (const media of [false, true]) {
    test(`${media ? 'image' : 'text'} attachment upload rejects a shared-browser account switch before writing`, async ({ app }) => {
        const first = await app.account();
        await first.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
        const second = await app.account({ handle: 'second-user' });
        const page = await first.open();
        const destination = path.join(app.directory, 'data', 'second-user');
        await warmSharedBrowserThumbnails(second);
        const before = (await fs.readdir(destination, { recursive: true })).sort();
        const endpoint = media ? '/api/images/upload' : '/api/files/upload';
        await page.route('**' + endpoint, async route => {
            expect(route.request().headers()['x-neconyan-account']).toBe('default-user');
            await first.post('/api/users/login', { handle: 'second-user', password: '' });
            await route.continue();
        });
        await page.locator('#sb_conversation_input').fill('Private attachment draft.');
        await page.locator('#sb_conversation_file_input').setInputFiles({
            name: media ? 'private.png' : 'private.txt', mimeType: media ? 'image/png' : 'text/plain',
            buffer: media ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64') : Buffer.from('Private account A file'),
        });
        const response = page.waitForResponse(response => response.url().endsWith(endpoint));
        await page.locator('#sb_conversation_send').click();
        const rejected = await response;
        expect(rejected.status()).toBe(409);
        expect(await rejected.json()).toEqual({ error: 'account_changed' });
        await expect(page.locator('#sb_conversation_send')).toBeEnabled();
        await expect(page.locator('#sb_conversation_input')).toHaveValue('Private attachment draft.');
        expect(await page.locator('#sb_conversation_file_input').evaluate(input => input.files.length)).toBe(1);
        expect((await fs.readdir(destination, { recursive: true })).sort()).toEqual(before);
        expect((await second.branch()).messages).toHaveLength(1);
        expect(app.provider.calls).toHaveLength(0);
    });
}

for (const boundary of ['preparing', 'generating']) {
    test(`real process restart while ${boundary} preserves accepted work without repeating an uncertain call`, async ({ app, browser }) => {
        const account = await app.account();
        const page = await account.open();
        app.provider.mode.hold = MODEL;
        const accepted = await send(page);
        if (boundary === 'generating') await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
        await page.close();
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        await app.restart();
        expect(app.processes).toHaveLength(2);
        expect(app.processes[0].signal).toBe('SIGKILL');
        expect(app.processes[1].pid).not.toBe(app.processes[0].pid);
        await app.release();
        await account.settled(accepted.job.id, boundary === 'generating' ? 'interrupted' : 'completed');
        expect(app.provider.calls).toHaveLength(1);
        const branch = await account.branch();
        expect(branch.messages.filter(message => message.mes === 'Durable question.')).toHaveLength(1);
        expect(branch.messages.filter(message => message.role === 'character')).toHaveLength(boundary === 'generating' ? 0 : 2);
        await account.open();
        expect((await account.branch()).messages).toEqual(branch.messages);
        expect(app.provider.calls).toHaveLength(1);
    });
}
