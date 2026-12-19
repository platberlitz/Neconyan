import '../src/fetch-patch.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { generateSetupField, rememberDirectories, testing } from '../src/boxes-and-kitties/service.js';
import { SCHEMAS } from '../src/endpoints/boxes-and-kitties.js';
import { BK_OUTPUT_FLOOR } from '../src/boxes-and-kitties/run-step.js';
import { SETUP_FIELD_KEYS, checkSetupValue } from '../src/boxes-and-kitties/modules/setup-field.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const HANDLE = 'default-user';
const ACTIVE = Object.freeze({ account: HANDLE, settingsRevision: 4 });
const VALUES = Object.freeze({
    title: '',
    pitch: 'Lanterns go dark one by one along the harbour.',
    genre: 'mystery',
    setting: 'Liyue Harbour during Lantern Rite',
    objective: 'Find who is stealing the lanterns',
    people: 'Ganyu, secretary\nHu Tao, funeral director',
});

function setup(t, settings = { main_api: 'openai', active_generation: { api: 'openai' }, _settingsRevision: 4 }) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-setup-generate-'));
    const accountRoot = path.join(base, HANDLE);
    fs.mkdirSync(accountRoot, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify(settings));
    const directories = { root: accountRoot };
    rememberDirectories(accountRoot, directories);
    t.after(async () => {
        await testing.idle();
        testing.setNarrator(null);
        testing.setGenerationModules(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, directories };
}

function scripted(replies, calls = []) {
    testing.setNarrator({
        binding: { kind: 'active' },
        generate: async request => {
            calls.push(request);
            const reply = replies.shift();
            if (reply instanceof Error) throw reply;
            return { text: reply };
        },
    });
    return calls;
}

async function rejects(promise, status, code, pattern = null) {
    await assert.rejects(promise, error => {
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        if (pattern) assert.match(error.message, pattern);
        return true;
    });
}

test('Generate drafts one field from the others and never ends the request on the model', async t => {
    const { accountRoot, directories } = setup(t);
    const calls = scripted(['"value": "The Lantern Thief of Liyue"}']);
    const result = await generateSetupField(accountRoot, directories, { field: 'title', active: ACTIVE, values: VALUES }, HANDLE);
    assert.deepEqual(result, { field: 'title', value: 'The Lantern Thief of Liyue', source: 'model' });
    assert.equal(calls.length, 1);
    const [request] = calls;
    assert.ok(request.maxTokens >= BK_OUTPUT_FLOOR, `maxTokens ${request.maxTokens}`);
    assert.equal(request.messages.at(-1).role, 'user');
    const prompt = request.messages.map(message => message.content).join('\n');
    assert.match(prompt, /Draft the "title" field/);
    assert.match(prompt, /setting: Liyue Harbour during Lantern Rite/);
    assert.match(prompt, /people: Ganyu, secretary \/ Hu Tao, funeral director/);
});

test('id fields only accept an allowed option and lists keep the editor format', async t => {
    const { accountRoot, directories } = setup(t);
    scripted(['{"value": "romance"}', '{"value": "noir"}']);
    await rejects(
        generateSetupField(accountRoot, directories, { field: 'genre', active: ACTIVE, values: VALUES, options: ['mystery', 'heist'] }, HANDLE),
        502, 'generate_failed', /could not be used|genre:invalid/,
    );
    scripted(['{"value": "heist"}']);
    const picked = await generateSetupField(accountRoot, directories, { field: 'genre', active: ACTIVE, values: VALUES, options: ['mystery', 'heist'] }, HANDLE);
    assert.equal(picked.value, 'heist');
    scripted(['{"value": ["Yujing Terrace", "Wangsheng Parlour", "Chihu Rock"]}']);
    const places = await generateSetupField(accountRoot, directories, { field: 'places', active: ACTIVE, values: VALUES }, HANDLE);
    assert.equal(places.value, 'Yujing Terrace\nWangsheng Parlour\nChihu Rock');
    assert.equal(checkSetupValue('people', ['Xiangling, cook', 'Zhongli,  consultant', ', nobody']), 'Xiangling, cook\nZhongli, consultant');
    assert.equal(checkSetupValue('secondaryGenre', '', ['', 'heist']), '');
    assert.equal(checkSetupValue('title', 42), null);
});

test('a provider failure reaches the player as the real, sanitised reason', async t => {
    const { accountRoot, directories } = setup(t);
    const failure = Object.assign(new Error('HTTP 401: Invalid API key sk-abcdefghijklmnopqrstuvwx'), { status: 401 });
    scripted([failure, failure, failure, failure]);
    await assert.rejects(
        generateSetupField(accountRoot, directories, { field: 'pitch', active: ACTIVE, values: VALUES }, HANDLE),
        error => {
            assert.equal(error.code, 'generate_failed');
            assert.ok(error.status >= 502 && error.status <= 504);
            assert.match(error.message, /401/);
            assert.doesNotMatch(error.message, /sk-abcdefghijklmnop/);
            assert.ok(error.message.length <= 200);
            return true;
        },
    );
});

test('Generate refuses another account, a missing connection and a stale acknowledgement', async t => {
    const { accountRoot, directories } = setup(t);
    scripted(['{"value": "x"}']);
    await rejects(generateSetupField(accountRoot, directories, { field: 'title', active: { account: 'someone-else', settingsRevision: 4 }, values: VALUES }, HANDLE), 409, 'account_changed');
    testing.setNarrator(null);
    const generate = async () => ({ text: '{"value": "Lantern Rite"}' });
    testing.setGenerationModules({
        profiles: { captureGenerationBinding: () => ({ kind: 'active' }), resolveGenerationProfile: () => ({ backend: 'chat', preset: {} }), getChatProfileContextLimit: () => 32000 },
        service: { runChatProfile: generate },
        version: { getSettingsRevision: settings => settings._settingsRevision ?? 0 },
    });
    await rejects(generateSetupField(accountRoot, directories, { field: 'title', active: { account: HANDLE, settingsRevision: 3 }, values: VALUES }, HANDLE), 409, 'active_settings_ack_stale');
    const fresh = await generateSetupField(accountRoot, directories, { field: 'title', active: ACTIVE, values: VALUES }, HANDLE);
    assert.equal(fresh.value, 'Lantern Rite');

    const offline = setup(t, { main_api: 'openai', _settingsRevision: 4 });
    await rejects(generateSetupField(offline.accountRoot, offline.directories, { field: 'title', active: ACTIVE, values: VALUES }, HANDLE), 409, 'no_connection');
});

test('the route schema accepts the fourteen fields only', () => {
    assert.equal(SETUP_FIELD_KEYS.length, 14);
    const body = { field: 'notes', active: ACTIVE, values: Object.fromEntries(SETUP_FIELD_KEYS.map(key => [key, ''])) };
    assert.equal(SCHEMAS.generateField(body), body);
    assert.throws(() => SCHEMAS.generateField({ ...body, field: 'secret' }), /not valid/);
    assert.throws(() => SCHEMAS.generateField({ ...body, values: { other: 'x' } }), /not a field/);
    assert.throws(() => SCHEMAS.generateField({ field: 'title', values: {} }), /required/);
    assert.throws(() => SCHEMAS.generateField({ ...body, active: { account: HANDLE, settingsRevision: -1 } }), /not valid/);
});
