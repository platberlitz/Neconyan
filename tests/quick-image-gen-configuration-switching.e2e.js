/* global document, window */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { resolveCharacterImageSettings } from '../public/scripts/extensions/quick-image-gen/lib/character-settings.js';

test.setTimeout(120000);

const manual = { useLastMessage: false, injectEnabled: false };
const scoped = ['prompt', 'style', 'negativePrompt', 'width', 'height', 'proxyRefImages'];
const selectFields = (record, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
const image = name => readFile(new URL(`../public/img/${name}.png`, import.meta.url));
const dataUrl = buffer => `data:image/png;base64,${buffer.toString('base64')}`;

async function openPanel(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'extensions'));
    await page.waitForFunction(() => window.NeconyanExtensions && document.querySelector('#qig-settings'));
    await page.evaluate(() => window.NeconyanExtensions.focusUnit('Quick Image Gen'));
    await expect(page.locator('#qig-prompt')).toBeVisible();
}

async function setup(app, { phone = false, records = [], roleplay = false, initial = {} } = {}) {
    const account = await app.account({ phone, seedConversation: false, configureSettings(saved) {
        saved.accountStorage['neconyanToolTourInvite.quick-image-gen'] = 'seen';
        const live = { ...records[0] };
        delete live.name;
        delete live.id;
        saved.extension_settings['quick-image-gen'] = {
            _syncCacheId: randomUUID(), setupWizardSeen: true, starterPresetsSeeded: true,
            useLLMPrompt: false, twoStepPrompt: false, appendQuality: false, useSTStyle: false,
            useWorldInfo: false, reviewBeforeGenerate: false, autoInsert: false, batchCount: 1,
            ...manual, ...live, ...initial, lastLoadedPresetId: records[0]?.id || '', _backupConfigurations: records,
        };
    } });
    const png = await image('ai4');
    const requests = [];
    await account.context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === app.url && !url.pathname.startsWith('/proxy/')) return route.continue();
        return route.abort();
    });
    await account.context.route('https://image.pollinations.ai/prompt/**', route => {
        const url = new URL(route.request().url());
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        requests.push({ prompt: decodeURIComponent(url.pathname.slice('/prompt/'.length)), ...Object.fromEntries(url.searchParams) });
        return route.fulfill({ headers, contentType: 'image/png', body: png });
    });
    const page = await account.open({ workspace: false });
    console.log(account.context.browser().version(), page.viewportSize());
    if (roleplay) {
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
    }
    await openPanel(page);
    return { page, account, requests, records: [...records], differences: new Map() };
}

async function state(page) {
    return page.evaluate(async () => {
        const live = (await import('/scripts/extensions.js')).extension_settings['quick-image-gen'];
        const input = id => document.getElementById('qig-' + id);
        const controls = {
            prompt: input('prompt').value, style: input('style').value, negativePrompt: input('negative').value,
            qualityTags: input('quality').value, appendQuality: input('append-quality').checked,
            width: Number(input('width').value), height: Number(input('height').value), aspect: input('aspect').value,
            provider: input('provider').value,
            source: document.querySelector('[name="qig-prompt-source"]:checked')?.value,
            lastLoadedPresetId: input('config-select').value, autoInsert: input('auto-insert').checked,
        };
        // Inactive provider controls are detached from the document.
        if (live.provider === 'civitai') {
            controls.civitaiModel = input('civitai-model').value;
            controls.civitaiKey = input('civitai-key').value;
        } else if (live.provider === 'pollinations') {
            controls.pollinationsModel = input('pollinations-model').value;
            controls.pollinationsKey = input('pollinations-key').value;
        } else if (live.provider === 'proxy') {
            controls.proxyModel = input('proxy-model').value;
            controls.proxyRefImages = [...input('proxy-refs').querySelectorAll('img')].map(img => img.src);
        }
        return { live, controls, local: JSON.parse(window.localStorage.getItem('qig_configurations') || '[]') };
    });
}

async function savedSettings(account) {
    return JSON.parse((await account.post('/api/settings/get')).settings).extension_settings['quick-image-gen'];
}

// Collect every independent failure without printing credentials, references or settings.
function compare(fixture, step, source, actual, expected) {
    for (const [key, value] of Object.entries(expected)) {
        const field = source + '.' + key;
        if (!isDeepStrictEqual(actual?.[key], value) && !fixture.differences.has(field)) fixture.differences.set(field, step);
    }
}

async function check(fixture, step, recipe, aspect, { changed, card = {}, extra = {} } = {}) {
    const { account, page, records } = fixture;
    const { id, ...fields } = recipe;
    delete fields.name;
    const current = { ...fields, ...card, ...extra, lastLoadedPresetId: id, autoInsert: false };
    const base = selectFields(recipe, scoped);
    const inspect = (label, settings) => {
        compare(fixture, step, label, settings, current);
        compare(fixture, step, label + '.base', settings._charSettingsBaseState, base);
    };
    const inspectRecords = (label, store) => {
        compare(fixture, step, label, store, { length: records.length });
        for (const record of records) {
            const actual = store?.find(entry => entry.id === record.id);
            compare(fixture, step, label + '.' + record.name, actual, record);
            if (record.id !== changed) {
                compare(fixture, step, label + '.' + record.name, { unchanged: isDeepStrictEqual(actual, record) }, { unchanged: true });
            }
        }
    };
    const inspectPage = ({ live, controls, local }) => {
        inspect('live', live);
        inspectRecords('local', local);
        inspectRecords('backup', live._backupConfigurations);
        const panel = selectFields(current, Object.keys(controls));
        compare(fixture, step, 'panel', controls, { ...panel, source: recipe.useLastMessage ? 'chat' : 'manual', aspect });
    };
    const first = await state(page);
    inspectPage(first);
    // Wait for the actual selection and local record set to reach the account.
    // Do not report the old server copy during a pending write as a mismatch.
    let saved;
    await expect.poll(async () => {
        saved = await savedSettings(account);
        const expected = { ...selectFields(first.live, Object.keys(current)), lastLoadedPresetId: id,
            _backupConfigurations: first.local, _charSettingsBaseState: first.live._charSettingsBaseState };
        return Object.keys(expected).filter(key => !isDeepStrictEqual(saved[key], expected[key]));
    }, { message: step + ' reached the account', timeout: 10000 }).toEqual([]);
    inspectPage(await state(page));
    inspect('account', saved);
    inspectRecords('account.records', saved._backupConfigurations);
    compare(fixture, step, 'global', resolveCharacterImageSettings(saved, { kind: 'global' }), fields);
    if (changed) {
        // Pin the complete record, including provider options outside our edited subset.
        const index = records.findIndex(entry => entry.id === changed);
        const stored = first.local.find(entry => entry.id === changed);
        records[index] = { ...stored, ...records[index] };
    }
}

async function provider(page) {
    if (!await page.locator('#qig-section-provider-content').isVisible()) await page.locator('#qig-tab-provider').click();
}

async function size(page, width, height) {
    await provider(page);
    for (const [id, value] of [['width', width], ['height', height]]) {
        const field = page.locator('#qig-' + id);
        await field.fill(String(value));
        await field.blur();
    }
}

async function advanced(page) {
    if (!await page.locator('#qig-section-create-content').isVisible()) await page.locator('#qig-tab-prompting').click();
    if (!await page.locator('#qig-prompt-advanced-content').isVisible()) await page.locator('#qig-prompt-advanced-toggle').click();
}

async function confirm(page, name) {
    const dialog = page.locator('dialog[open]').filter({ has: page.locator('.qig-dialog-text') });
    if (name) await dialog.locator('.popup-input').fill(name);
    await dialog.locator('.popup-button-ok').click();
    await expect(dialog).toHaveCount(0);
}

async function reload(page) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.durableFixtureAppReady === true);
    await openPanel(page);
}

async function preview(page, layout, field) {
    const dir = process.env.QIG_SWITCH_SCREENSHOTS;
    if (!dir) return;
    await page.locator('#qig-' + field).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(dir, layout + '-' + field + '.png'), animations: 'disabled' });
    console.log(layout, field, await page.locator('#qig-prompt, #qig-config-select, #qig-style, #qig-width, #qig-height, #qig-aspect').evaluateAll(nodes => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        const { fontSize, padding, display } = window.getComputedStyle(node);
        return { id: node.id, x, y, width, height, fontSize, padding, display };
    })));
}

for (const layout of ['desktop', 'phone']) {
    test(layout + ' CivitAI Update keeps the manual recipe after switching away, back and reloading', async ({ app }) => {
        const anime = { id: 'anime', name: 'Anime', provider: 'civitai', civitaiKey: randomUUID(), civitaiModel: 'urn:air:sdxl:checkpoint:civitai:716733@801501',
            prompt: 'A lantern at dusk', style: 'anime', width: 1088, height: 1920, useLastMessage: true, injectEnabled: false };
        const photo = { ...anime, id: 'photo', name: 'Photorealistic', civitaiModel: 'urn:air:sdxl:checkpoint:civitai:827184@2514310',
            prompt: 'A snowy mountain' };
        const fixture = await setup(app, { phone: layout === 'phone', records: [anime, photo] });
        const { page } = fixture;
        const select = page.locator('#qig-config-select');
        await check(fixture, 'initial', anime, '9:16');
        await select.selectOption(photo.id);
        await check(fixture, 'select photo', photo, '9:16');
        const edited = { ...photo, ...manual, prompt: 'A cute puppy playing in the snow', style: 'photorealistic', width: 1024, height: 1792 };
        await page.locator('.qig-prompt-source__option').filter({ hasText: 'Manual' }).click();
        await page.locator('#qig-prompt').fill(edited.prompt);
        await page.locator('#qig-style').selectOption(edited.style);
        await size(page, edited.width, edited.height);
        const before = await state(page);
        const fields = selectFields(edited, ['prompt', 'style', 'width', 'height', 'civitaiModel']);
        compare(fixture, 'before Update', 'panel', before.controls, { ...fields, source: 'manual', aspect: '9:16' });
        compare(fixture, 'before Update', 'live', before.live, { ...fields, ...manual });
        await preview(page, layout, 'aspect');
        await page.locator('#qig-config-update').click();
        await confirm(page);
        fixture.records[1] = edited;
        await check(fixture, 'Update', edited, '9:16', { changed: edited.id });
        await select.selectOption(anime.id);
        await check(fixture, 'return anime', anime, '9:16');
        await select.selectOption(photo.id);
        await check(fixture, 'return photo', edited, '9:16');
        await reload(page);
        await check(fixture, 'reload', edited, '9:16');
        await preview(page, layout, 'prompt');
        expect(Object.fromEntries(fixture.differences)).toEqual({});
    });
}

async function generate(fixture, step, recipe) {
    const { requests, page } = fixture;
    const index = requests.length;
    await page.locator('#qig-generate-btn').click();
    await expect(page.locator('#qig-result-img')).toBeVisible();
    expect(requests).toHaveLength(index + 1);
    const styled = recipe.style === 'anime'
        ? `anime style, anime artwork, 2D illustration, anime key visual, ${recipe.prompt}, sharp lineart, anime coloring, vibrant colors`
        : `watercolor painting, ${recipe.prompt}, soft edges, flowing colors`;
    compare(fixture, step, 'request', { hasQuality: requests[index].prompt.includes(recipe.qualityTags) }, { hasQuality: recipe.appendQuality });
    compare(fixture, step, 'request', requests[index], {
        prompt: recipe.appendQuality ? recipe.qualityTags + ', ' + styled : styled,
        negative: recipe.negativePrompt, width: String(recipe.width), height: String(recipe.height),
    });
    await page.locator('#qig-close-popup').click();
    await expect(page.locator('#qig-popup')).toBeHidden();
}

test('desktop Save As and Update keep Pollinations settings independent in both selectors and image requests', async ({ app }) => {
    const pollinations = { provider: 'pollinations', pollinationsModel: '', pollinationsKey: '', ...manual };
    const fixture = await setup(app, { roleplay: true, initial: { ...pollinations, width: 512, height: 512, prompt: 'A lighthouse' } });
    const { page } = fixture;
    const a = { ...pollinations, name: 'Red kite', prompt: 'A kite at sunset', style: 'anime', width: 768, height: 512,
        negativePrompt: 'fog', qualityTags: 'fine detail', appendQuality: true };
    const b = { ...pollinations, name: 'Blue sky', prompt: 'A ship at noon', style: 'watercolor', width: 512, height: 768,
        negativePrompt: 'rain', qualityTags: 'pastel colours', appendQuality: false };
    const select = page.locator('#qig-config-select');
    const ratio = recipe => recipe === a ? '3:2' : '2:3';
    await provider(page);
    await page.locator('#qig-aspect').selectOption('16:9');
    compare(fixture, 'rounded 16:9', 'panel', (await state(page)).controls, { width: 896, height: 512, aspect: '16:9' });
    await size(page, 640, 512);
    compare(fixture, 'custom', 'panel', (await state(page)).controls, { width: 640, height: 512, aspect: '' });
    for (const recipe of [a, b]) {
        await page.locator('#qig-prompt').fill(recipe.prompt);
        await page.locator('#qig-style').selectOption(recipe.style);
        await advanced(page);
        await page.locator('#qig-negative').fill(recipe.negativePrompt);
        await page.locator('#qig-quality').fill(recipe.qualityTags);
        await page.locator('#qig-append-quality').setChecked(recipe.appendQuality);
        await provider(page);
        await page.locator('#qig-aspect').selectOption(ratio(recipe));
        await page.locator('#qig-config-save').click();
        await confirm(page, recipe.name);
        const option = select.locator('option').filter({ hasText: recipe.name });
        await expect(option).toBeAttached();
        recipe.id = await option.getAttribute('value');
        expect(recipe.id).toBeTruthy();
        fixture.records.push(recipe);
        await check(fixture, 'save ' + recipe.name, recipe, ratio(recipe), { changed: recipe.id });
    }
    expect(a.id).not.toBe(b.id);
    for (const method of ['select', 'menu']) {
        for (const recipe of [a, b]) {
            if (method === 'select') {
                await select.selectOption(recipe.id);
            } else {
                await page.evaluate(() => window.NeconyanShell.closeWorkspace());
                await page.locator('#qig-input-btn').click({ button: 'right' });
                await page.locator('#qig-palette-preset-menu [role=menuitem]').filter({ hasText: recipe.name }).click();
                await openPanel(page);
            }
            const step = method + ' ' + recipe.name;
            await check(fixture, step, recipe, ratio(recipe));
            await generate(fixture, step, recipe);
        }
    }
    const updated = { ...b, prompt: 'A ship in moonlight', qualityTags: 'gentle shadows', appendQuality: true };
    await page.locator('#qig-prompt').fill(updated.prompt);
    await advanced(page);
    await page.locator('#qig-quality').fill(updated.qualityTags);
    await page.locator('#qig-append-quality').check();
    await page.locator('#qig-config-update').click();
    await confirm(page);
    fixture.records[1] = updated;
    await check(fixture, 'Update', updated, '2:3', { changed: updated.id });
    await page.evaluate(() => window.NeconyanShell.closeWorkspace());
    await openPanel(page);
    await check(fixture, 'reopen', updated, '2:3');
    await reload(page);
    await check(fixture, 'reload', updated, '2:3');
    await generate(fixture, 'reload', updated);
    expect(Object.fromEntries(fixture.differences)).toEqual({});
});

test('desktop switching providers refreshes masked Pollinations inputs and preserves other provider settings', async ({ app }) => {
    const a = { id: 'first', name: 'First', ...manual, provider: 'pollinations', pollinationsModel: 'flux', pollinationsKey: randomUUID(), width: 512, height: 512 };
    const b = { ...a, id: 'second', name: 'Second', pollinationsModel: 'turbo', pollinationsKey: randomUUID() };
    const c = { id: 'third', name: 'Third', ...manual, provider: 'civitai', civitaiKey: randomUUID(),
        civitaiModel: 'urn:air:sdxl:checkpoint:civitai:716733@801501', width: 512, height: 512 };
    const fixture = await setup(app, { records: [a, b, c] });
    const { page } = fixture;
    await provider(page);
    await expect(page.locator('#qig-pollinations-key')).toHaveAttribute('type', 'password');
    for (const recipe of [b, c, a]) {
        await page.locator('#qig-config-select').selectOption(recipe.id);
        const extra = recipe === c ? selectFields(b, ['pollinationsModel', 'pollinationsKey'])
            : recipe === a ? selectFields(c, ['civitaiModel', 'civitaiKey']) : {};
        await check(fixture, recipe.name, recipe, '1:1', { extra });
    }
    expect(Object.fromEntries(fixture.differences)).toEqual({});
});

test('desktop config switch and reload keep PixAI LoRA rows and a Nanobanana custom model', async ({ app }) => {
    const pixai = { id: 'pixai35', name: 'PixAI 3.5', provider: 'pixai', pixaiKey: randomUUID(),
        pixaiModel: '2084181602237314823', pixaiMode: 'ultra', pixaiPromptHelper: 'low',
        pixaiLoras: '1234567890123456789:0.8, https://pixai.art/model/9876543210987654321/1234567890123456788',
        ...manual };
    const nano = { id: 'nanoproxy', name: 'Nano proxy', provider: 'nanobanana', nanobananaKey: '',
        nanobananaProxyUrl: 'https://proxy.example.com', nanobananaProxyKey: randomUUID(),
        nanobananaModel: 'proxy/vendor-custom-model', ...manual };
    const fixture = await setup(app, { records: [pixai, nano] });
    const { page, account } = fixture;
    const rows = page.locator('#qig-pixai-loras .qig-lora-row');
    await provider(page);
    await expect(page.locator('#qig-pixai-model')).toHaveValue(pixai.pixaiModel);
    await expect(page.locator('#qig-pixai-mode')).toHaveValue('ultra');
    await expect(rows).toHaveCount(2);
    expect(await rows.locator('[data-lora-field="version"]').evaluateAll(nodes => nodes.map(node => node.value)))
        .toEqual(['1234567890123456789', 'https://pixai.art/model/9876543210987654321/1234567890123456788']);
    expect(await rows.locator('[data-lora-field="weight"]').evaluateAll(nodes => nodes.map(node => node.value)))
        .toEqual(['0.8', '1']);

    await page.locator('#qig-config-select').selectOption(nano.id);
    await expect.poll(async () => (await state(page)).live.lastLoadedPresetId).toBe(nano.id);
    await expect(page.locator('#qig-nanobanana-model')).toHaveValue('custom');
    await expect(page.locator('#qig-nanobanana-custom-model-wrap')).toBeVisible();
    await expect(page.locator('#qig-nanobanana-custom-model')).toHaveValue('proxy/vendor-custom-model');

    await page.locator('#qig-config-select').selectOption(pixai.id);
    await expect.poll(async () => (await state(page)).live.lastLoadedPresetId).toBe(pixai.id);
    await expect(rows).toHaveCount(2);
    await reload(page);
    await provider(page);
    await expect(page.locator('#qig-pixai-model')).toHaveValue(pixai.pixaiModel);
    await expect(rows).toHaveCount(2);
    await page.locator('#qig-config-select').selectOption(nano.id);
    await expect.poll(async () => (await state(page)).live.lastLoadedPresetId).toBe(nano.id);
    await expect(page.locator('#qig-nanobanana-custom-model-wrap')).toBeVisible();
    await expect(page.locator('#qig-nanobanana-custom-model')).toHaveValue('proxy/vendor-custom-model');
    const saved = await savedSettings(account);
    expect(saved._backupConfigurations.find(record => record.id === pixai.id).pixaiLoras).toBe(pixai.pixaiLoras);
    expect(saved._backupConfigurations.find(record => record.id === nano.id).nanobananaModel).toBe(nano.nanobananaModel);
});

async function createChat(account, name) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const source = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(source.ok(), await source.text()).toBe(true);
    const vacancy = JSON.parse(source.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, mes: `The tide turns in ${name}.`, extra: {} },
    ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
}

async function openChat(page, avatar, chat) {
    const selection = await page.evaluate(async ({ avatar, chat }) => {
        const core = await import('/script.js');
        await core.openCharacterChat(chat, { avatar });
        return { chat: core.getCurrentChatId(), avatar: core.characters[core.this_chid]?.avatar };
    }, { avatar, chat });
    expect(selection).toEqual({ chat, avatar });
}

test('desktop global edits survive opening another chat of the same character without changing the named record', async ({ app }) => {
    const a = { ...manual, provider: 'pollinations', id: 'first', name: 'First', prompt: 'The sea', width: 512, height: 512 };
    const b = { ...a, id: 'second', name: 'Second', prompt: 'A garden', width: 768 };
    const fixture = await setup(app, { roleplay: true, records: [a, b] });
    const { page, account } = fixture;
    await createChat(account, 'First chat');
    await createChat(account, 'Second chat');
    await openChat(page, account.avatar, 'First chat');
    await openPanel(page);
    await page.locator('#qig-config-select').selectOption(b.id);
    await check(fixture, 'select', b, '3:2');
    const edited = { ...b, prompt: 'A garden in bloom' };
    await page.locator('#qig-prompt').fill(edited.prompt);
    expect((await state(page)).live.prompt).toBe(edited.prompt);
    await openChat(page, account.avatar, 'Second chat');
    await openPanel(page);
    await check(fixture, 'second chat', edited, '3:2');
    expect(Object.fromEntries(fixture.differences)).toEqual({});
});

test('desktop Update with a character override stores only global settings and references', async ({ app }) => {
    const a = { ...manual, id: 'first', name: 'First', provider: 'proxy', proxyModel: 'alpha', prompt: 'The sea', negativePrompt: 'birds',
        qualityTags: 'blue', style: 'anime', width: 512, height: 512, proxyRefImageMode: 'inline_or_url', proxyRefImages: [dataUrl(await image('icon-64x64'))] };
    const b = { ...a, id: 'second', name: 'Second', proxyModel: 'beta', prompt: 'A garden', negativePrompt: 'weeds', qualityTags: 'green',
        style: 'watercolor', width: 768, height: 512, proxyRefImages: [dataUrl(await image('icon-96x96'))] };
    const file = await image('icon-128x128');
    const card = { prompt: 'A mountain', negativePrompt: 'trees', style: 'photorealistic', width: 640, height: 960, proxyRefImages: [dataUrl(file)] };
    const fixture = await setup(app, { roleplay: true, records: [a, b] });
    const { page, account } = fixture;
    await page.locator('#qig-prompt').fill(card.prompt);
    await page.locator('#qig-style').selectOption(card.style);
    await advanced(page);
    await page.locator('#qig-negative').fill(card.negativePrompt);
    await size(page, card.width, card.height);
    await page.locator('#qig-proxy-refs button').click();
    await page.locator('#qig-proxy-ref-input').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: file });
    await expect(page.locator('#qig-proxy-refs img')).toHaveCount(1);
    await page.locator('#qig-tab-context').click();
    await page.locator('#qig-save-char-btn').click();
    await expect(page.locator('#qig-reset-char-btn')).toBeEnabled();
    const key = 'card:' + account.avatar.toLowerCase();
    const expected = { _backupCharSettings: { [key]: selectFields(card, scoped.slice(0, 5)) },
        _backupCharRefImages: { [key]: { proxyRefImages: card.proxyRefImages } } };
    compare(fixture, 'save card', 'character', await savedSettings(account), expected);
    await page.locator('#qig-config-select').selectOption(b.id);
    await expect.poll(async () => (await state(page)).live.lastLoadedPresetId).toBe(b.id);
    await check(fixture, 'select', b, '2:3', { card });
    const edited = { ...b, qualityTags: 'vivid' };
    await advanced(page);
    await page.locator('#qig-quality').fill(edited.qualityTags);
    await page.locator('#qig-config-update').click();
    await confirm(page);
    fixture.records[1] = edited;
    await check(fixture, 'Update', edited, '2:3', { card, changed: edited.id });
    compare(fixture, 'Update', 'character', await savedSettings(account), expected);
    await page.locator('#qig-tab-context').click();
    await page.locator('#qig-reset-char-btn').click();
    await confirm(page);
    await expect(page.locator('#qig-reset-char-btn')).toBeDisabled();
    await check(fixture, 'reset', edited, '3:2');
    expect(Object.fromEntries(fixture.differences)).toEqual({});
});
