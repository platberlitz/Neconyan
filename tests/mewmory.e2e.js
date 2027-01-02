/* global document, window */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { trackNavigationErrors } from './chat-scroll-regression-helpers.js';
import { M151_CROSSING } from './mewmory-provider.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ mode: 'default' });
test.setTimeout(300000);
// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_MEWMORY_TEST_DISPOSABLE !== '1', 'Use a disposable Neconyan server and the local Mewmory fixture provider.');

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/mewmory-gift.json', import.meta.url), 'utf8'));
const provider = process.env.MEWMORY_FIXTURE_URL || 'http://127.0.0.1:4491/v1';

for (const phone of [true, false]) {
    test.describe(`Used chip counts cue-matched promises (${phone ? 'phone' : 'desktop'})`, () => {
        test.use({ viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, hasTouch: phone });
        test('persists real reply receipts and opens their pinned event', async ({ page }) => {
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
            expect(await page.evaluate(() => window.navigator.maxTouchPoints > 0)).toBe(phone);
            await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async wizard => {
                await wizard.getByRole('button', { name: 'Skip', exact: true }).click();
            });
            const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
            if (await skipTour.isVisible()) await skipTour.click();
            await page.addStyleTag({ content: '#nn-update-toast,#toast-container { visibility: hidden; }' });
            const headers = await page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
            const post = async (url, data = {}) => {
                const response = await page.request.post(url, { headers, data });
                const body = await response.json();
                expect(response.ok(), JSON.stringify(body)).toBe(true);
                return body;
            };
            const original = (await post('/api/mewmory/config/get')).config;
            const config = structuredClone(original);
            Object.assign(config, { autoUpdate: false, autoHide: false, excludeHistory: false, writerTokenizer: 'cl100k_base',
                retrieval: { ...config.retrieval, mode: 'keyword', includePassages: false } });
            for (const role of Object.values(config.roles)) role.enabled = false;
            const source = 'At the station, Mara packed the brass compass in her bag.';
            const promise = 'Mara promised to return the keepsake to Ada at sunrise.';
            const pinnedId = 'memory:untyped-event';
            const promiseId = 'memory:untyped-pledge';
            const suffix = randomUUID().slice(0, 8);
            let avatar;
            try {
                await post('/api/mewmory/config/save', { config });
                const created = await page.request.post('/api/characters/create', { headers, data: {
                    ch_name: 'Mara chip ' + suffix, description: 'Mara is the station keeper.', first_mes: source,
                } });
                expect(created.ok()).toBe(true);
                avatar = await created.text();
                const cases = [];
                for (const mixed of [false, true]) {
                    const chat = `Recall chip ${mixed ? 'mixed' : 'pin'} ${suffix}`;
                    const locator = { avatar, chat, group: false };
                    const vacant = await page.request.post('/api/chats/get', { headers, data: { avatar_url: avatar, file_name: chat, allow_create: true } });
                    expect(vacant.ok()).toBe(true);
                    const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
                    const line = (mes, send_date) => ({ name: 'Mara', is_user: false, is_system: false, mes, send_date });
                    await post('/api/chats/save', { avatar_url: avatar, file_name: chat,
                        chat: [{ chat_metadata: {} }, line(source, '2026-01-01T12:00:00.000Z'),
                            ...(mixed ? [line(promise, '2026-01-01T12:01:00.000Z')] : [])],
                        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
                    let view = await post('/api/mewmory/inspect', { locator });
                    view = await post('/api/mewmory/enabled', { locator, revision: view.revision, enabled: true });
                    const eventSource = view.sources.find(item => item.type === 'chat' && item.eligible && item.sequence === 0 && item.text === source);
                    expect(eventSource).toBeTruthy();
                    const eventRef = { id: eventSource.id, revision: eventSource.revision };
                    const promiseSource = mixed ? view.sources.find(item => item.type === 'chat' && item.eligible && item.sequence === 1 && item.text === promise) : null;
                    if (mixed && !promiseSource) throw new Error('The saved promise source was not found.');
                    const promiseRef = promiseSource ? { id: promiseSource.id, revision: promiseSource.revision } : null;
                    view = await post('/api/mewmory/record/save', { locator, revision: view.revision,
                        record: { id: pinnedId, kind: 'event', text: source, pinned: true, evidenceStatus: 'established', refs: [eventRef] } });
                    if (mixed) await post('/api/mewmory/record/save', { locator, revision: view.revision,
                        record: { id: promiseId, kind: 'commitment', status: 'active', text: promise, triggerTerms: ['keepsake'], refs: [promiseRef] } });
                    cases.push({ mixed, locator, eventRef, promiseRef });
                }
                const openChat = async locator => page.evaluate(async ({ avatar, chat }) => {
                    const context = window.SillyTavern.getContext();
                    await context.getCharacters();
                    const index = context.characters.findIndex(character => character.avatar === avatar);
                    if (index < 0) throw new Error('Fixture character was not found.');
                    await context.selectCharacterById(index, { switchMenu: false });
                    await (await import('/script.js')).openCharacterChat(chat);
                    window.NeconyanShell.closeWorkspace();
                }, locator);
                await openChat(cases[0].locator);
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
                await page.locator('#main_api').selectOption('openai');
                await page.locator('#chat_completion_source').selectOption('custom');
                await page.locator('#custom_api_url_text').fill(provider);
                await page.locator('#custom_model_id').fill('mewmory-writer');
                await page.evaluate(async () => Object.assign((await import('/scripts/openai.js')).oai_settings,
                    { openai_max_context: 65536, openai_max_tokens: 200, stream_openai: true }));
                await page.locator('#api_button_openai').click();
                await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status)).not.toBe('no_connection');
                await page.evaluate(async () => {
                    await (await import('/script.js')).saveSettings();
                });
                for (const { mixed, locator, eventRef, promiseRef } of cases) {
                    await openChat(locator);
                    const beforeReply = await post('/api/mewmory/inspect', { locator });
                    const expectedSources = [{ ...eventRef, sequence: 0, text: source }, ...(promiseRef ? [{ ...promiseRef, sequence: 1, text: promise }] : [])];
                    for (const expected of expectedSources) {
                        const current = beforeReply.sources.find(item => item.id === expected.id);
                        expect(current).toMatchObject({ ...expected, type: 'chat', eligible: true });
                    }
                    await page.locator('#send_textarea').fill('Do you still have the keepsake in your bag?');
                    await page.locator('#send_but').click();
                    await expect(page.locator('#chat .mes .mes_text').last()).toContainText('Of course I kept it', { timeout: 45000 });
                    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press)).toBe(false);
                    const inspection = (await post('/api/mewmory/inspect', { locator })).recalls.at(-1);
                    const expectedIds = mixed ? [pinnedId, promiseId] : [pinnedId];
                    expect(inspection.retrieval.selected).toEqual(expect.arrayContaining(expectedIds));
                    expect(inspection.forcedIds).toEqual(expect.arrayContaining(expectedIds));
                    expect(inspection.cuePromiseIds).toEqual(mixed ? [promiseId] : []);
                    const saved = await post('/api/chats/get', { avatar_url: avatar, file_name: locator.chat });
                    const receipt = saved.at(-1).extra?.mewmoryRecall;
                    expect(receipt.records).toEqual(expect.arrayContaining(expectedIds));
                    expect(receipt.records).toHaveLength(expectedIds.length);
                    expect(receipt.promises ?? 0).toBe(mixed ? 1 : 0);
                    const expectedLabel = mixed ? 'Used 2 memories · 1 promise' : 'Used 1 memory';
                    await page.reload({ waitUntil: 'domcontentloaded' });
                    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
                    await openChat(locator);
                    const chip = page.locator('#chat .mes').last().locator('[data-mewmory-chip="used"]');
                    await expect(chip).toHaveText(expectedLabel);
                    const restored = await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra?.mewmoryRecall);
                    expect(restored).toEqual(receipt);
                    await chip.click();
                    const message = page.locator('#mewmory-message');
                    await expect(message.getByRole('heading', { name: 'Memories given to this reply' })).toBeVisible();
                    await expect(message.locator('.mewmory-record').filter({ hasText: source })).toHaveCount(1);
                    await expect(message.locator('.mewmory-record').filter({ hasText: promise })).toHaveCount(mixed ? 1 : 0);
                }
            } finally {
                const latest = (await post('/api/mewmory/config/get')).config;
                await post('/api/mewmory/config/save', { config: { ...original, revision: latest.revision } });
            }
        });
    });
}

for (const historyCatchUp of ['reply', 'wait']) {
    test(`M151 ${historyCatchUp} sends the original passage while review repair is held`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async wizard => {
            await wizard.getByRole('button', { name: 'Skip', exact: true }).click();
        });
        const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skipTour.isVisible()) await skipTour.click();
        const headers = await page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
        const post = async (url, data = {}) => {
            const response = await page.request.post(url, { headers, data });
            const body = await response.json();
            expect(response.ok(), JSON.stringify(body)).toBe(true);
            return body;
        };
        const fixtureUrl = provider.replace(/\/v1$/, '');
        const fixturePost = async (operation, data = {}) => {
            const response = await page.request.post(fixtureUrl + '/fixture/' + operation, { data });
            expect(response.ok()).toBe(true);
        };
        const fixtureCalls = async () => (await page.request.get(fixtureUrl + '/fixture/calls')).json();
        const start = (await fixtureCalls()).length;
        const calls = async phase => (await fixtureCalls()).slice(start).filter(call => call.mewmoryPhase === phase);
        const original = (await post('/api/mewmory/config/get')).config;
        const config = structuredClone(original);
        Object.assign(config, { autoUpdate: false, excludeHistory: false, autoHide: true, historyMode: 'messages',
            writerTokenizer: 'cl100k_base', historyCatchUp, recentMessages: 1, historyBatchMessages: 1, batchMessages: 12 });
        for (const role of Object.values(config.roles)) Object.assign(role, {
            enabled: false, profileId: '', endpoint: '', model: '', modelOverride: '', tokenizer: 'cl100k_base',
        });
        Object.assign(config.roles.extractor, { enabled: true, endpoint: provider, model: 'extractor',
            allowedData: ['chat', 'character', 'lore', 'memory', 'file'] });
        const suffix = randomUUID().slice(0, 8);
        const character = 'Crossing ' + suffix;
        const created = await page.request.post('/api/characters/create', { headers, data: {
            ch_name: character, description: 'The Crossing has an old lamp beside the gauge.',
            first_mes: M151_CROSSING.identity,
        } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        const chatName = 'M151 Crossing ' + suffix;
        const locator = { avatar, chat: chatName, group: false };
        const inspect = () => post('/api/mewmory/inspect', { locator });
        const vacant = await page.request.post('/api/chats/get', { headers,
            data: { avatar_url: avatar, file_name: chatName, allow_create: true } });
        expect(vacant.ok(), await vacant.text()).toBe(true);
        const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
        const messages = [M151_CROSSING.identity, M151_CROSSING.appearance, M151_CROSSING.event, 'What waits beyond the river?'];
        await post('/api/chats/save', { avatar_url: avatar, file_name: chatName,
            chat: [{ chat_metadata: {} }, ...messages.map((mes, index) => ({
                name: index < 3 ? character : 'Player', is_user: index === 3, is_system: false, mes,
                send_date: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
            }))],
            roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() },
        });
        await page.evaluate(async ({ avatar, chatName }) => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chatName);
        }, { avatar, chatName });
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
        await page.locator('#main_api').selectOption('openai');
        await page.locator('#chat_completion_source').selectOption('custom');
        await page.locator('#custom_api_url_text').fill(provider);
        await page.locator('#custom_model_id').fill('mewmory-writer');
        await page.evaluate(async () => Object.assign((await import('/scripts/openai.js')).oai_settings,
            { openai_max_context: 65536, openai_max_tokens: 512, stream_openai: true }));
        await page.locator('#api_button_openai').click();
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status)).not.toBe('no_connection');
        await page.evaluate(() => window.NeconyanShell.closeWorkspace());
        await fixturePost('hold', { model: 'extractor', phase: 'targeted_repair' });
        try {
            await post('/api/mewmory/config/save', { config: { ...config, autoUpdate: true } });
            const before = await inspect();
            await post('/api/mewmory/enabled', { locator, revision: before.revision, enabled: true });
            await post('/api/mewmory/process', { locator, all: true, background: true });
            await expect.poll(async () => (await calls('targeted_repair')).length, { timeout: 60000 }).toBe(1);
            const [repair] = await calls('targeted_repair');
            expect(repair.completedAt).toBeNull();
            const extractionInput = call => JSON.parse(call.messages.at(-1).content);
            const repairInput = extractionInput(repair);
            expect(repairInput.pendingClaims).toMatchObject([{
                id: 'entity:nayuta', entityId: 'npc:nayuta',
                claim: { field: 'appearance', value: M151_CROSSING.appearance },
            }]);
            expect(repairInput.commitmentChecks).toEqual([]);
            const ordinary = await inspect();
            expect(ordinary.health.pending).toBe(0);
            expect(ordinary.health.pendingReview).toBe(1);
            expect(ordinary.records.find(record => record.id === 'entity:nayuta')).toMatchObject({
                text: M151_CROSSING.identity, appearance: '',
            });
            const [pendingItem] = ordinary.health.pendingReviews;
            const appearanceSource = repairInput.sources.find(source => source.text === M151_CROSSING.appearance);
            expect(pendingItem.sourceRefs).toContainEqual({ id: appearanceSource.id, revision: appearanceSource.revision });
            expect(ordinary.records.some(record => record.id === 'event:crossing-lamp')).toBe(false);

            const checkpoint = await post('/api/mewmory/process', { locator, all: true, checkpoint: true });
            expect(checkpoint.health.checkpointPending).toBe(0);
            expect(checkpoint.health.pendingReviews).toMatchObject([{ id: pendingItem.id, attempts: 1 }]);
            const lamp = checkpoint.records.find(record => record.id === 'event:crossing-lamp');
            expect(lamp?.text).toBe(M151_CROSSING.event);
            expect(lamp?.refs).toHaveLength(1);
            const checkpointCalls = await calls('preservation_checkpoint');
            expect(checkpointCalls).toHaveLength(1);
            const chatRefs = input => input.sources.filter(source => source.type === 'chat').map(({ id, revision }) => ({ id, revision }));
            expect(chatRefs(extractionInput(checkpointCalls[0]))).toEqual(chatRefs(repairInput));
            expect(await calls('targeted_repair')).toHaveLength(1);

            const live = (await post('/api/mewmory/config/get')).config;
            await post('/api/mewmory/config/save', { config: { ...live, autoUpdate: false, excludeHistory: true } });
            await page.locator('#send_textarea').fill('Look for the path beyond the gauge.');
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes .mes_text').last()).toContainText('Of course I kept it', { timeout: 30000 });
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press)).toBe(false);
            const writer = (await fixtureCalls()).slice(start).findLast(call => call.model === 'mewmory-writer');
            expect(JSON.stringify(writer.messages)).toContain(M151_CROSSING.appearance);
            const saved = await post('/api/chats/get', { avatar_url: avatar, file_name: chatName });
            const held = saved.find(row => row.mes === M151_CROSSING.appearance);
            expect(held?.is_system).toBe(false);
            expect(held?.extra?.mewmoryKeepHidden).toBeUndefined();
            expect(await calls('targeted_repair')).toHaveLength(1);
            expect((await calls('targeted_repair'))[0].completedAt).toBeNull();

            if (historyCatchUp === 'wait') {
                await post('/api/mewmory/review/dismiss', { locator, id: pendingItem.id });
            }
            await fixturePost('release');
            await expect.poll(async () => (await calls('targeted_repair'))[0].completedAt).not.toBeNull();
            await expect.poll(async () => (await inspect()).health.pendingReview).toBe(0);
            const final = await inspect();
            expect(final.health.reviewOutcomes[0]).toMatchObject({
                id: pendingItem.id, status: historyCatchUp === 'wait' ? 'dismissed' : 'saved',
            });
            const nayuta = final.records.find(record => record.id === 'entity:nayuta');
            expect(nayuta).toMatchObject({ text: M151_CROSSING.identity, appearance: historyCatchUp === 'wait' ? '' : M151_CROSSING.appearance });
            if (historyCatchUp === 'reply') expect(nayuta.refs).toContainEqual({ id: appearanceSource.id, revision: appearanceSource.revision });
        } finally {
            await fixturePost('release');
            const latest = (await post('/api/mewmory/config/get')).config;
            await post('/api/mewmory/config/save', { config: { ...original, revision: latest.revision } });
        }
    });
}

// Settings sections fold shut, and only Memory updates starts open.
async function openSection(workspace, key) {
    const fold = workspace.locator('#mewmory-settings-' + key);
    if (!await fold.evaluate(element => element.open)) await fold.locator('summary').first().click();
    await expect(fold).toHaveJSProperty('open', true);
}

async function checkKeyAutosave(page, workspace) {
    const apiKey = workspace.getByLabel('API key', { exact: true });
    const sentKeys = [];
    await page.route('**/api/mewmory/config/save', async route => {
        const key = route.request().postDataJSON().config.roles.extractor.apiKey;
        if (key) sentKeys.push(key);
        await route.continue();
    });
    const flush = () => page.evaluate(async () => (await import('/scripts/mewmory/config-autosave.js')).mewmoryConfigAutosave.flush());
    await apiKey.fill('fixture-key-');
    await flush();
    expect(sentKeys).toEqual([]);
    await page.evaluate(() => new Promise(resolve => {
        window.dispatchEvent(new Event('mewmory:updated'));
        window.requestAnimationFrame(() => window.requestAnimationFrame(resolve));
    }));
    await expect(apiKey).toHaveValue('fixture-key-');
    await expect(apiKey).toBeFocused();
    await apiKey.press('End');
    await apiKey.pressSequentially('complete');
    await apiKey.press('Tab');
    await flush();
    expect(sentKeys).toEqual(['fixture-key-complete']);
    await page.unroute('**/api/mewmory/config/save');
    await workspace.getByLabel('Remove the saved API key').check();
    await flush();
}

test('native Mewmory setup, backfill, source inspection, correction, recall and writing work on desktop and mobile', async ({ page }, info) => {
    page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const { errors, navigate } = trackNavigationErrors(page);
    await navigate(() => page.goto('/', { waitUntil: 'domcontentloaded' }));
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible()) await skipTour.click();
    await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
    await info.attach('frontend-assets', {
        body: Buffer.from(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('script[src]')].map(script => script.src)))),
        contentType: 'application/json',
    });
    let headers = await page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
    const post = async (route, data = {}) => {
        const response = await page.request.post(route, { headers, data });
        const body = await response.json();
        expect(response.ok(), JSON.stringify(body)).toBe(true);
        return body;
    };
    const suffix = Date.now();
    const created = await page.request.post('/api/characters/create', { headers, data: {
        ch_name: 'Mara Mewmory ' + suffix, description: 'Mara is an archivist with silver eyes and ink-stained fingers.',
        first_mes: fixture.messages[0].mes, mes_example: 'Mara: "Do not make a fuss."',
    } });
    expect(created.ok()).toBe(true);
    const avatar = await created.text();
    const chatName = 'Mewmory gift ' + suffix;
    const locator = { avatar, chat: chatName, group: false };
    const bookName = 'Mewmory lore ' + suffix;
    await page.request.post('/api/worldinfo/edit', { headers, data: { name: bookName, data: { entries: {
        0: { uid: 0, key: ['not-an-active-chat-keyword'], comment: 'True names', content: fixture.lore[0].text, disable: false },
        1: { uid: 1, key: ['gift'], comment: 'Disabled secret', content: fixture.lore[1].text, disable: true },
    } } } });
    const vacant = await page.request.post('/api/chats/get', { headers, data: { avatar_url: avatar, file_name: chatName, allow_create: true } });
    expect(vacant.ok(), await vacant.text()).toBe(true);
    const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
    await post('/api/chats/save', {
        avatar_url: avatar, file_name: chatName,
        chat: [{ chat_metadata: { world_info: bookName } }, ...fixture.messages],
        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() },
    });
    await page.evaluate(async ({ avatar, chatName }) => {
        const app = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await app.openCharacterChat(chatName);
    }, { avatar, chatName });
    const configResult = await post('/api/mewmory/config/get');
    const config = configResult.config;
    config.autoUpdate = false;
    config.excludeHistory = true;
    config.batchMessages = 3;
    config.writerTokenizer = 'cl100k_base';
    for (const role of Object.values(config.roles)) {
        Object.assign(role, { enabled: false, endpoint: '', model: '', profileId: '', modelOverride: '', tokenizer: 'auto' });
    }
    await post('/api/mewmory/config/save', { config });
    await page.evaluate(async endpoint => {
        const { extension_settings } = await import('/scripts/extensions.js');
        const manager = extension_settings.connectionManager;
        manager.profiles = manager.profiles.filter(profile => !profile.id.startsWith('mewmory-test-'));
        for (const name of ['extractor', 'pawspective', 'embedding', 'selector', 'fallback']) {
            manager.profiles.push({ id: 'mewmory-test-' + name, name: 'Mewmory test ' + name, api: 'custom',
                mode: 'cc', 'api-url': endpoint, ...(name === 'embedding' ? {} : { model: name }) });
        }
        await (await import('/script.js')).saveSettings();
    }, provider);
    const workspace = page.locator('#mewmory-workspace');
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="mewmory"]').click();
    await expect(workspace.getByRole('tab', { name: 'Now', exact: true })).toBeVisible();
    await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
    const modelsFold = workspace.locator('#mewmory-settings-models');
    const modelsSummary = modelsFold.locator('summary');
    await expect(workspace.locator('.mewmory-heading .mewmory-status')).not.toHaveAttribute('data-state', 'busy');
    await expect(modelsFold).toHaveJSProperty('open', false);
    const point = await modelsSummary.evaluate(summary => {
        summary.scrollIntoView({ block: 'center', behavior: 'instant' });
        const { x, y, width, height } = summary.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    try {
        // A background update may arrive during a real press, not just between clicks.
        await page.evaluate(() => new Promise(resolve => {
            window.dispatchEvent(new Event('mewmory:updated'));
            window.requestAnimationFrame(() => window.requestAnimationFrame(resolve));
        }));
    } finally {
        await page.mouse.up();
    }
    await expect(modelsFold).toHaveJSProperty('open', true);
    await checkKeyAutosave(page, workspace);
    const settingsStatus = workspace.locator('#mewmory-settings-status');
    for (const name of ['extractor', 'pawspective', 'selector', 'fallback']) {
        await workspace.getByRole('group', { name: 'Model role to set up' }).locator('#mewmory-role-' + name).click();
        await workspace.getByLabel('Enable this role', { exact: true }).check();
        await workspace.getByLabel('Connection profile', { exact: true }).selectOption('mewmory-test-' + name);
        await expect(workspace.getByLabel('Tokenizer for this role')).toHaveValue('auto');
        await expect(workspace.getByLabel('Request timeout, seconds', { exact: true })).toHaveValue('300');
        await expect(settingsStatus).toHaveText('Configuration saved.');
        expect((await post('/api/mewmory/config/get')).config.roles[name].enabled).toBe(true);
    }
    const beforeInvalidRole = (await post('/api/mewmory/config/get')).config;
    await workspace.getByRole('group', { name: 'Model role to set up' }).locator('#mewmory-role-embedding').click();
    await workspace.getByLabel('Enable this role', { exact: true }).check();
    await workspace.getByLabel('Connection profile', { exact: true }).selectOption('mewmory-test-embedding');
    await expect(settingsStatus).toContainText('Not saved: Embeddings:');
    await expect(settingsStatus).toContainText('no saved model');
    expect((await post('/api/mewmory/config/get')).config.revision).toBe(beforeInvalidRole.revision);
    expect((await post('/api/mewmory/config/get')).config.roles.embedding.enabled).toBe(false);
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(settingsStatus).toContainText('Not saved: Embeddings:');
    await workspace.getByRole('tab', { name: 'Now', exact: true }).click();
    await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
    await expect(settingsStatus).toContainText('Not saved: Embeddings:');
    await workspace.getByRole('group', { name: 'Model role to set up' }).locator('#mewmory-role-embedding').click();
    await expect(workspace.getByLabel('Enable this role', { exact: true })).toBeChecked();
    await workspace.getByLabel('Model', { exact: true }).fill('text-embedding-3-small');
    await expect(settingsStatus).toHaveText('Configuration saved.');
    await expect(workspace.getByText(/Auto uses gpt-3.5-turbo/)).toBeVisible();
    const savedEmbeddingConfig = (await post('/api/mewmory/config/get')).config;
    expect(savedEmbeddingConfig.revision).toBeGreaterThan(beforeInvalidRole.revision);
    expect(savedEmbeddingConfig.roles.embedding).toMatchObject({ model: 'text-embedding-3-small', autoTokenizer: 'gpt-3.5-turbo' });
    await navigate(() => page.reload({ waitUntil: 'domcontentloaded' }));
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    headers = await page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
    await page.evaluate(async ({ avatar, chatName }) => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await (await import('/script.js')).openCharacterChat(chatName);
        window.NeconyanShell.openTab('left', 'mewmory');
    }, { avatar, chatName });
    await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
    await workspace.getByRole('group', { name: 'Model role to set up' }).locator('#mewmory-role-embedding').click();
    await expect(workspace.getByLabel('Model', { exact: true })).toHaveValue('text-embedding-3-small');
    await expect(workspace.getByLabel('Enable this role', { exact: true })).toBeChecked();
    await expect(settingsStatus).toHaveText('Configuration saved.');
    const external = (await post('/api/mewmory/config/get')).config;
    external.batchMessages = 4;
    const changed = await post('/api/mewmory/config/save', { config: external });
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(workspace.getByLabel('Maximum messages per memory request')).toHaveValue('4');
    await workspace.getByLabel('Maximum messages per memory request').fill('0');
    changed.config.memoryTokens += 1;
    await post('/api/mewmory/config/save', { config: changed.config });
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(workspace.getByLabel('Maximum messages per memory request')).toHaveValue('0');
    await expect(settingsStatus).toContainText('Settings were saved elsewhere');
    await workspace.getByRole('button', { name: 'Discard unsaved settings', exact: true }).click();
    await expect(workspace.getByLabel('Maximum messages per memory request')).toHaveValue('4');
    await workspace.getByLabel('Maximum messages per memory request').fill('3');
    await expect(settingsStatus).toHaveText('Configuration saved.');
    await workspace.getByLabel('Use Mewmory in this chat').check();
    await workspace.getByRole('tab', { name: 'Now', exact: true }).click();
    await workspace.getByRole('button', { name: 'Update now', exact: true }).click();
    await expect.poll(async () => (await post('/api/mewmory/inspect', { locator })).health.pending, { timeout: 60000 }).toBe(0);
    // The status card answers 'is it working?' from every tab, not only from Settings.
    const overview = workspace.locator('.mewmory-overview');
    await expect(overview.locator('.mewmory-stat').filter({ hasText: 'Waiting' })).toContainText('0 messages');
    await expect(overview.getByRole('progressbar', { name: 'Messages remembered' })).toBeVisible();
    await expect.poll(() => overview.getByRole('progressbar', { name: 'Messages remembered' }).evaluate(bar => bar.value === bar.max)).toBe(true);
    await workspace.getByRole('tab', { name: 'Pawspective', exact: true }).click();
    await expect(overview).toBeVisible();
    await expect(workspace.getByText('Her objection has softened after learning the purchase date. This does not establish complete trust.', { exact: true })).toBeVisible();
    await expect(workspace.getByText('"I do not need pity." She grips the imaginary armchair.', { exact: true })).toBeVisible();
    await workspace.getByRole('button', { name: 'Message 3 · revision 1', exact: true }).first().click();
    await expect(workspace.locator('.mewmory-source-text')).toHaveText(fixture.messages[2].mes);
    await workspace.getByRole('button', { name: 'Close source', exact: true }).click();
    const originalInterview = workspace.locator('.mewmory-record').filter({ hasText: '"I do not need pity." She grips the imaginary armchair.' });
    await originalInterview.getByRole('button', { name: 'Edit', exact: true }).click();
    await workspace.getByLabel('Answer 1', { exact: true }).fill('Author correction: she remains guarded without gripping the armchair.');
    await workspace.getByRole('button', { name: 'Save memory', exact: true }).click();
    await expect(workspace.locator('#mewmory-editor')).toHaveCount(0);
    await workspace.getByRole('tab', { name: 'Now', exact: true }).click();
    await workspace.getByRole('button', { name: 'Update now', exact: true }).click();
    await expect.poll(async () => (await post('/api/mewmory/inspect', { locator })).health.pending, { timeout: 60000 }).toBe(0);
    const corrected = await post('/api/mewmory/inspect', { locator, kind: 'interview' });
    expect(corrected.records.some(record => record.authorOverride && record.interview[0].answer.startsWith('Author correction:'))).toBe(true);
    await workspace.getByRole('button', { name: 'Preview memories', exact: true }).click();
    await expect(workspace.locator('.mewmory-prompt')).toContainText('Her objection has softened');
    await expect(workspace.locator('.mewmory-prompt')).not.toContainText('INSPECT ONLY');
    await expect(workspace.locator('.mewmory-prompt')).not.toContainText('SEARCH ONLY');
    await workspace.getByRole('tab', { name: 'Recall', exact: true }).click();
    await expect(workspace.getByText(/INSPECT ONLY:/)).toBeVisible();
    const recalled = (await post('/api/mewmory/inspect', { locator })).recalls.at(-1);
    const picked = workspace.locator('.mewmory-section').filter({ has: page.getByRole('heading', { name: 'Picked', exact: true }) });
    expect(recalled.selections.length).toBeGreaterThan(0);
    for (const entry of recalled.selections) {
        const candidate = recalled.candidates.find(candidate => candidate.id === entry.recordId);
        expect(candidate.text.length).toBeGreaterThan(0);
        await expect(picked.locator('.mewmory-prose').filter({ hasText: candidate.text }).first()).toBeVisible();
    }
    await picked.getByRole('heading', { name: 'Picked', exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }));
    await expect(picked.getByRole('heading', { name: 'Picked', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('mewmory-recall-desktop.png') });
    await page.setViewportSize({ width: 393, height: 852 });
    await expect(picked.locator('.mewmory-prose').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(394);
    await picked.getByRole('heading', { name: 'Picked', exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }));
    await expect(picked.getByRole('heading', { name: 'Picked', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('mewmory-recall-phone.png') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await workspace.getByRole('tab', { name: 'Archive', exact: true }).click();
    await workspace.getByLabel('Search memories and original messages').fill('true name');
    await workspace.getByRole('button', { name: 'Search archive', exact: true }).click();
    await expect(workspace.getByText(fixture.lore[0].text, { exact: false })).toBeVisible();
    await expect(workspace.getByText('DISABLED:', { exact: false })).toHaveCount(0);
    await expect(workspace.locator('.mewmory-tab-hint')).toHaveText('Search everything Mewmory has remembered, plus the original messages. A match here is not necessarily used in a reply.');
    // Search results come before the stored memory list, so a search answers first.
    const archiveHeadings = await workspace.locator('#mewmory-pane-archive .mewmory-section h4').allTextContents();
    expect(archiveHeadings.indexOf('Ranked archive matches')).toBeGreaterThanOrEqual(0);
    expect(archiveHeadings.indexOf('Ranked archive matches')).toBeLessThan(archiveHeadings.indexOf('Memories'));
    await workspace.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(workspace.getByRole('heading', { name: 'Ranked archive matches', exact: true })).toHaveCount(0);
    await expect(workspace.getByLabel('Search memories and original messages')).toHaveValue('');

    const touch = await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    for (const width of [393, 320]) {
        await page.setViewportSize({ width, height: 852 });
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
        await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
        await workspace.getByRole('group', { name: 'Model role to set up' }).locator('#mewmory-role-extractor').click();
        await expect(workspace.getByLabel('Connection profile', { exact: true })).toHaveValue('mewmory-test-extractor');
        await workspace.getByLabel('Tokenizer for this role').selectOption('cl100k_base');
        await expect(settingsStatus).toHaveText('Configuration saved.');
        expect((await post('/api/mewmory/config/get')).config.roles.extractor.tokenizer).toBe('cl100k_base');
        await workspace.getByLabel('Tokenizer for this role').selectOption('auto');
        await expect(settingsStatus).toHaveText('Configuration saved.');
        expect((await post('/api/mewmory/config/get')).config.roles.extractor.tokenizer).toBe('auto');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
        const tokenizer = workspace.getByLabel('Tokenizer for this role');
        await expect(tokenizer).toBeVisible();
        // A save can rebuild Settings between Playwright resolving a locator
        // and evaluating it. Query and measure the live DOM in one callback.
        const { inputBoxes, tokenizerControls } = await page.evaluate(() => {
            const root = document.getElementById('mewmory-workspace');
            const inputBoxes = [...root.querySelectorAll('input:not([type="checkbox"])')]
                .filter(element => element.checkVisibility?.({ visibilityProperty: true })
                    ?? (element.getClientRects().length > 0 && window.getComputedStyle(element).visibility === 'visible'))
                .map(element => {
                    const { x, width } = element.getBoundingClientRect();
                    return { x, width };
                });
            const tokenizerControls = [...root.querySelectorAll('select[id="mewmory-field-tokenizer-extractor"]')].map(element => ({
                fontSize: window.getComputedStyle(element).fontSize,
                height: element.getBoundingClientRect().height,
                touchPoints: window.navigator.maxTouchPoints,
            }));
            return { inputBoxes, tokenizerControls };
        });
        expect(inputBoxes.length).toBeGreaterThan(0);
        for (const box of inputBoxes) {
            expect(box.x).toBeGreaterThanOrEqual(-1);
            expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
        }
        expect(tokenizerControls).toHaveLength(1);
        expect(tokenizerControls[0].height).toBeGreaterThanOrEqual(44);
        await info.attach('mewmory-controls-' + width, {
            body: Buffer.from(JSON.stringify(tokenizerControls[0])), contentType: 'application/json',
        });
        await workspace.getByRole('tab', { name: 'Pawspective', exact: true }).click();
        await page.screenshot({ path: info.outputPath('mewmory-mobile-' + width + '.png') });
    }

    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch.detach();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
    await page.locator('#main_api').selectOption('openai');
    await page.locator('#chat_completion_source').selectOption('custom');
    await page.locator('#custom_api_url_text').fill(provider);
    await page.locator('#custom_model_id').fill('mewmory-writer');
    await page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        Object.assign(oai_settings, { openai_max_context: 65536, openai_max_tokens: 512, stream_openai: true });
    });
    await page.locator('#api_button_openai').click();
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status)).not.toBe('no_connection');
    await page.evaluate(() => window.NeconyanShell.closeWorkspace());
    const fixtureUrl = provider.replace(/\/v1$/, '');
    const providerCalls = async () => (await page.request.get(fixtureUrl + '/fixture/calls')).json();
    const sendWhileMemoryBusy = async (message, label, heldRole) => {
        const before = await providerCalls();
        const extractions = before.filter(call => call.model === 'extractor').length;
        const replies = before.filter(call => call.model === 'mewmory-writer').length;
        const recalls = before.filter(call => call.model === heldRole).length;
        const inspections = (await post('/api/mewmory/inspect', { locator })).recalls.map(item => item.id);
        await page.request.post(fixtureUrl + '/fixture/hold', { data: { model: ['extractor', heldRole] } });
        try {
            await page.evaluate(async () => {
                const memory = await import('/scripts/mewmory/index.js');
                void memory.processMewmory({ checkpoint: true });
            });
            await expect.poll(async () => (await providerCalls()).filter(call => call.model === 'extractor').length).toBe(extractions + 1);
            const sentAt = Date.now();
            await page.locator('#send_textarea').fill(message);
            await page.locator('#send_but').click();
            await expect.poll(async () => (await providerCalls()).filter(call => call.model === 'mewmory-writer').length, { timeout: 30000 }).toBe(replies + 1);
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(false);
            await expect(page.locator('#chat .mes').last()).toContainText('Of course I kept it.');
            await page.locator('#chat .mes').last().scrollIntoViewIfNeeded();
            await expect(page.locator('#chat .mes').last()).toBeInViewport();
            await expect.poll(async () => (await providerCalls()).filter(call => call.model === heldRole).length).toBe(recalls + 1);
            const pending = await providerCalls();
            expect(pending.findLast(call => call.model === heldRole).completedAt).toBeNull();
            const writer = pending.findLast(call => call.model === 'mewmory-writer');
            // Server Roleplay replies are not streamed to the provider, so dispatch time is the start signal.
            expect(writer.startedAt).toBeGreaterThanOrEqual(sentAt);
            await info.attach('parallel-recall-' + label, { body: JSON.stringify({
                heldRole, sendToDispatchMs: writer.startedAt - sentAt,
                visibleReplyWhileRecallHeld: true,
            }), contentType: 'application/json' });
            const during = await post('/api/mewmory/inspect', { locator });
            expect(during.health.jobs.at(-1).status).toBe('processing');
            await page.screenshot({ path: info.outputPath('mewmory-overlap-' + label + '.png') });
        } finally {
            await page.request.post(fixtureUrl + '/fixture/release', { data: {} });
        }
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/mewmory/index.js')).mewmory.busy)).toBe(false);
        await expect.poll(async () => (await post('/api/mewmory/inspect', { locator })).recalls
            .some(item => item.background && item.status === 'complete' && !inspections.includes(item.id))).toBe(true);
        const after = await post('/api/mewmory/inspect', { locator });
        expect(after.health.jobs.at(-1).status).toBe('complete');
        expect(after.recalls.length).toBeGreaterThan(0);
        expect(after.health.pending).toBeGreaterThan(0);
    };
    await sendWhileMemoryBusy('You really kept the gift?', 'desktop', 'selector');
    const overlapTouch = await page.context().newCDPSession(page);
    await overlapTouch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.setViewportSize({ width: 393, height: 852 });
    await sendWhileMemoryBusy('And you still have the receipt?', 'phone', 'text-embedding-3-small');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(394);
    // The slim default still scales up through the real Bottom bar size preference.
    await expect(page.locator('#send_but')).toHaveCSS('height', '38px');
    for (const [size, height] of [[150, '44px'], [100, '38px']]) {
        await page.locator('#sb-bottom-bar-scale-input').evaluate((input, size) => {
            input.value = String(size);
            for (const event of ['input', 'change', 'mouseup']) input.dispatchEvent(new Event(event, { bubbles: true }));
        }, size);
        await expect(page.locator('#send_but')).toHaveCSS('height', height);
        await expect(page.locator('#send_but')).toHaveCSS('width', height);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(394);
    }
    await overlapTouch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await overlapTouch.detach();
    await page.setViewportSize({ width: 1280, height: 900 });
    const calls = await (await page.request.get(provider.replace(/\/v1$/, '') + '/fixture/calls')).json();
    const writer = calls.findLast(call => call.model === 'mewmory-writer');
    expect(writer).toBeTruthy();
    const writingPrompt = JSON.stringify(writer.messages);
    expect(writingPrompt).toContain('Mewmory: character references');
    expect(writingPrompt).toContain('Her objection has softened');
    expect(writingPrompt).not.toContain('INSPECT ONLY');
    expect(writingPrompt).not.toContain('SEARCH ONLY');
    const saved = await post('/api/chats/get', { avatar_url: avatar, file_name: chatName });
    expect(saved.slice(1, 8).map(message => message.mes)).toEqual(fixture.messages.map(message => message.mes));
    expect(JSON.stringify(saved)).not.toContain('Mewmory: recalled story context');
    expect(JSON.stringify(saved)).not.toContain('Mewmory: character references');
    const callsBeforeOverflow = calls.filter(call => call.model === 'mewmory-writer').length;
    const capacityError = await page.evaluate(async () => {
        const app = await import('/script.js');
        const { oai_settings } = await import('/scripts/openai.js');
        Object.assign(oai_settings, { openai_max_context: 256, openai_max_tokens: 128 });
        try {
            await app.Generate('normal', { suppressUserMessage: true });
            return '';
        } catch (error) {
            return error.message;
        } finally {
            Object.assign(oai_settings, { openai_max_context: 65536, openai_max_tokens: 512 });
        }
    });
    expect(capacityError).not.toBe('');
    const afterOverflow = await (await page.request.get(provider.replace(/\/v1$/, '') + '/fixture/calls')).json();
    expect(afterOverflow.filter(call => call.model === 'mewmory-writer').length).toBe(callsBeforeOverflow);
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
    await page.locator('#main_api').selectOption('textgenerationwebui');
    await page.evaluate(async endpoint => {
        const textgen = await import('/scripts/textgen-settings.js');
        Object.assign(textgen.textgenerationwebui_settings, { type: 'ooba', streaming: false, bypass_status_check: true });
        textgen.textgenerationwebui_settings.server_urls.ooba = endpoint;
        const context = document.getElementById('max_context');
        context.value = '65536';
        context.dispatchEvent(new Event('input', { bubbles: true }));
        const { power_user } = await import('/scripts/power-user.js');
        power_user.tokenizer = 1;
        await textgen.getStatusTextgen();
        await (await import('/script.js')).Generate('normal', { suppressUserMessage: true });
    }, provider);
    const textCalls = await (await page.request.get(provider.replace(/\/v1$/, '') + '/fixture/calls')).json();
    const textWriter = textCalls.findLast(call => call.model === 'text-writer');
    expect(textWriter).toBeTruthy();
    expect(textWriter.prompt).toContain('Mewmory: character references');
    expect(textWriter.prompt).toContain('Character: Mara');
    expect(textWriter.prompt).not.toContain('INSPECT ONLY');
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="mewmory"]').click();
    await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
    await openSection(workspace, 'upkeep');
    const rebuild = workspace.getByRole('button', { name: 'Rebuild meaning search', exact: true });
    await expect(rebuild).toBeEnabled();
    await page.request.post(fixtureUrl + '/fixture/hold', { data: { model: 'text-embedding-3-small' } });
    let indexJob;
    try {
        const accepted = page.waitForResponse(response => response.url().endsWith('/api/mewmory/index'));
        await rebuild.click();
        indexJob = (await (await accepted).json()).job;
        expect(indexJob.id).toBeTruthy();
        await page.goto('about:blank');
    } finally {
        await page.request.post(fixtureUrl + '/fixture/release', { data: {} });
    }
    // Inspect saved completion without reopening the application.
    await expect.poll(async () => (await (await page.request.get('/api/jobs/' + indexJob.id, { headers })).json()).job.state,
        { timeout: 30000 }).toBe('completed');
    expect((await post('/api/mewmory/inspect', { locator })).health.indexPending).toBe(false);
    const automatic = (await post('/api/mewmory/config/get')).config;
    automatic.autoUpdate = true;
    await post('/api/mewmory/config/save', { config: automatic });
    // No browser event or processing request: the server discovers pending saved messages.
    await page.goto('about:blank');
    await expect.poll(async () => (await post('/api/mewmory/inspect', { locator })).health.checkpointPending, { timeout: 60000 }).toBe(0);
    expect(errors).toEqual([]);
});

for (const width of [1280, 393]) {
    test(`native new chats and branches keep the selected Mewmory scope at ${width}px`, async ({ page }, info) => {
        page.setDefaultTimeout(20000);
        await page.setViewportSize({ width, height: width === 393 ? 852 : 900 });
        const touch = await page.context().newCDPSession(page);
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: width === 393 });
        const { errors, navigate } = trackNavigationErrors(page);
        await navigate(() => page.goto('/', { waitUntil: 'domcontentloaded' }));
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skipTour.isVisible()) await skipTour.click();
        const headers = await page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
        const post = async (url, data = {}) => {
            const response = await page.request.post(url, { headers, data });
            const body = await response.json();
            expect(response.ok(), JSON.stringify(body)).toBe(true);
            return body;
        };
        const config = (await post('/api/mewmory/config/get')).config;
        Object.assign(config, { autoUpdate: false, excludeHistory: false, writerTokenizer: 'cl100k_base' });
        for (const role of Object.values(config.roles)) Object.assign(role, {
            enabled: false, profileId: '', endpoint: '', model: '', modelOverride: '', tokenizer: 'cl100k_base',
        });
        Object.assign(config.roles.selector, { enabled: true, endpoint: provider, model: 'selector' });
        await post('/api/mewmory/config/save', { config });
        const marker = 'Mara promised to keep the brass bookmark.';
        const created = await page.request.post('/api/characters/create', { headers, data: {
            ch_name: `Mara scope ${width} ${Date.now()}`, description: 'Mara is an archivist with silver eyes.', first_mes: marker,
        } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        await page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, avatar);
        const scope = () => page.evaluate(async () => {
            const { getMewmoryLocator, mewmory } = await import('/scripts/mewmory/index.js');
            return { selected: getMewmoryLocator()?.chat, chat: mewmory.view?.locator.chat,
                group: mewmory.view?.locator.group, enabled: mewmory.view?.enabled,
                records: mewmory.view?.recordCount, branchId: mewmory.view?.branchId, error: mewmory.error };
        });
        const workspace = page.locator('#mewmory-workspace');
        const heading = workspace.locator('.mewmory-scope');
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
        await expect(workspace.getByLabel('Use Mewmory in this chat')).toBeVisible();
        const parent = await scope();
        await expect(heading).toHaveText(parent.selected);
        await workspace.getByLabel('Use Mewmory in this chat').check();
        await expect.poll(scope).toMatchObject({ chat: parent.selected, enabled: true, error: '' });
        await page.evaluate(async marker => {
            const { changeMewmory, mewmory } = await import('/scripts/mewmory/index.js');
            const source = mewmory.view.sources.find(source => source.type === 'chat');
            await changeMewmory('record/save', { record: { id: 'event:branch-bookmark', kind: 'event',
                text: marker, subjectIds: ['bookmark'], refs: [{ id: source.id, revision: source.revision }],
                evidenceStatus: 'established', pinned: true } });
        }, marker);
        await page.evaluate(() => window.NeconyanShell.closeWorkspace());
        await page.locator('#chat .mes').first().getByRole('button', { name: 'More message actions', exact: true }).click();
        await page.locator('#chat .mes').first().locator('.mes_create_branch').click();
        await expect.poll(async () => (await scope()).selected).not.toBe(parent.selected);
        const branch = (await scope()).selected;
        await expect.poll(scope).toMatchObject({ chat: branch, enabled: true, records: 1, error: '' });
        expect((await scope()).branchId).not.toBe(parent.branchId);

        // The first reply must inherit memory even though its Mewmory panel has never opened.
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
        await page.locator('#main_api').selectOption('openai');
        await page.locator('#chat_completion_source').selectOption('custom');
        await page.locator('#custom_api_url_text').fill(provider);
        await page.locator('#custom_model_id').fill('mewmory-writer');
        await page.evaluate(async () => Object.assign((await import('/scripts/openai.js')).oai_settings,
            { openai_max_context: 65536, openai_max_tokens: 512, stream_openai: true }));
        await page.locator('#api_button_openai').click();
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status)).not.toBe('no_connection');
        await page.evaluate(() => window.NeconyanShell.closeWorkspace());
        await page.locator('#send_textarea').fill('Did you keep the bookmark?');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes .mes_text').last()).toContainText('Of course I kept it', { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press)).toBe(false);
        const calls = await (await page.request.get(provider.replace(/\/v1$/, '') + '/fixture/calls')).json();
        const prompt = JSON.stringify(calls.findLast(call => call.model === 'mewmory-writer').messages);
        expect(prompt).toContain('Mewmory: recalled story context');
        expect(prompt).toContain(marker);
        const storyUnavailable = route => route.fulfill({ status: 503, json: { error: 'The recap is temporarily unavailable.' } });
        await page.route('**/api/mewmory/story', storyUnavailable);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
        await expect(heading).toHaveText(branch);
        await expect(workspace.getByLabel('Use Mewmory in this chat')).toBeChecked();
        await workspace.getByRole('tab', { name: 'Story', exact: true }).click();
        const recap = workspace.locator('#mewmory-story-recap');
        await expect(recap).toContainText('The recap is temporarily unavailable.');
        await page.unroute('**/api/mewmory/story', storyUnavailable);
        await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(recap).toContainText(marker);

        const asked = Promise.withResolvers();
        const finishAsk = Promise.withResolvers();
        const oldAsk = async route => {
            asked.resolve();
            await finishAsk.promise;
            await route.fulfill({ json: { question: 'Did Mara keep it?', answer: 'Answer for the old chat.', citations: [] } });
        };
        await page.route('**/api/mewmory/ask', oldAsk);
        const ask = workspace.locator('#mewmory-ask');
        try {
            await ask.getByLabel('Your question').fill('Did Mara keep it?');
            await ask.getByRole('button', { name: 'Ask', exact: true }).click();
            await asked.promise;
            await page.evaluate(async name => (await import('/script.js')).openCharacterChat(name), parent.selected);
            await expect(heading).toHaveText(parent.selected);
            await expect(ask.getByLabel('Your question')).toHaveValue('');
            const finished = page.waitForResponse(response => response.url().endsWith('/api/mewmory/ask'));
            finishAsk.resolve();
            await (await finished).finished();
            // Flush the panel after the old response has been consumed, without changing tabs.
            await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
            await expect(recap).toContainText(marker);
            await expect(ask).not.toContainText(/Answer for the old chat|The active chat changed/);
        } finally {
            finishAsk.resolve();
            await page.unroute('**/api/mewmory/ask', oldAsk);
        }
        await page.evaluate(async name => (await import('/script.js')).openCharacterChat(name), branch);
        await expect.poll(scope).toMatchObject({ chat: branch, enabled: true });

        // Deliver an old inspection after native new-chat navigation has completed.
        const held = Promise.withResolvers();
        const release = Promise.withResolvers();
        let delayed = false;
        const delayPreviousChat = async route => {
            if (!delayed && route.request().postDataJSON().locator.chat === branch) {
                delayed = true;
                const response = await route.fetch();
                held.resolve();
                await release.promise;
                await route.fulfill({ response });
            } else await route.continue();
        };
        await page.route('**/api/mewmory/inspect', delayPreviousChat);
        await page.evaluate(async () => {
            window.mewmoryHeldRefresh = (await import('/scripts/mewmory/index.js')).refreshMewmory();
        });
        await held.promise;
        await page.evaluate(async () => (await import('/script.js')).doNewChat());
        const fresh = (await scope()).selected;
        expect(fresh).not.toBe(branch);
        await expect(heading).toHaveText(fresh);
        await expect.poll(scope).toMatchObject({ chat: fresh, enabled: false, records: 0, error: '' });
        release.resolve();
        await page.evaluate(() => window.mewmoryHeldRefresh);
        await page.unroute('**/api/mewmory/inspect', delayPreviousChat);
        await expect(heading).toHaveText(fresh);
        await expect(workspace.getByLabel('Use Mewmory in this chat')).not.toBeChecked();

        await page.evaluate(async avatar => {
            await (await import('/scripts/neconyan-conversation/chrome.js')).openConversationWorkspaceForAvatar(avatar);
        }, avatar);
        await expect.poll(async () => (await scope()).selected).toBeUndefined();
        await page.evaluate(async () => {
            await (await import('/scripts/neconyan-conversation/chrome.js')).disableConversationModeForCurrentCharacter();
        });
        await expect.poll(scope).toMatchObject({ selected: fresh, chat: fresh, enabled: false, error: '' });
        await page.evaluate(() => window.NeconyanShell.closeWorkspace());
        await page.evaluate(() => document.getElementById('option_start_new_chat').click());
        await page.locator('.popup-button-ok').click();
        await expect.poll(async () => (await scope()).selected).not.toBe(fresh);
        const closedPanelChat = (await scope()).selected;
        await expect.poll(scope).toMatchObject({ chat: closedPanelChat, enabled: false, error: '' });

        const group = await post('/api/groups/create', {
            name: `Mewmory group ${Date.now()}`, members: [avatar], chat_id: '', chats: [],
        });
        await page.evaluate(async id => {
            const groups = await import('/scripts/group-chats.js');
            await groups.getGroups();
            await groups.openGroupById(id, { switchMenu: false });
        }, group.id);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
        await expect.poll(scope).toMatchObject({ group: true, enabled: false, error: '' });
        const groupParent = (await scope()).selected;
        await expect(heading).toHaveText(groupParent);
        await workspace.getByLabel('Use Mewmory in this chat').check();
        await expect.poll(scope).toMatchObject({ enabled: true });
        await page.evaluate(async () => (await import('/scripts/bookmarks.js')).branchChat(0));
        await expect.poll(async () => (await scope()).selected).not.toBe(groupParent);
        const groupBranch = (await scope()).selected;
        await expect.poll(scope).toMatchObject({ chat: groupBranch, group: true, enabled: true, error: '' });
        await expect(heading).toHaveText(groupBranch);
        await page.evaluate(async () => (await import('/script.js')).doNewChat());
        await expect.poll(async () => (await scope()).selected).not.toBe(groupBranch);
        const groupFresh = (await scope()).selected;
        await expect.poll(scope).toMatchObject({ chat: groupFresh, group: true, enabled: false, error: '' });
        await expect(heading).toHaveText(groupFresh);
        const geometry = await workspace.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return { width: rect.width, right: rect.right, scrollWidth: document.documentElement.scrollWidth,
                fontSize: window.getComputedStyle(element).fontSize, touchPoints: window.navigator.maxTouchPoints };
        });
        expect(geometry.scrollWidth).toBeLessThanOrEqual(width + 1);
        expect(geometry.right).toBeLessThanOrEqual(width + 1);
        expect(geometry.width).toBeGreaterThan(0);
        await info.attach('native-selection-layout', { body: Buffer.from(JSON.stringify(geometry)), contentType: 'application/json' });
        await info.attach('native-selection', { body: await page.screenshot(), contentType: 'image/png' });
        await touch.detach();
        expect(errors).toEqual([]);
    });
}
