import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { providerSettings, instructSettings } from './fixtures/text-generation-baseline.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { acceptApplicationOperation, runOperation } = await import('../src/operations/jobs.js');
await import('../src/operations/quiet-generation.js');
const { readOperation } = await import('../src/operations/store.js');
const { initialiseRoleplayAccount, saveRoleplayAccount, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { readRoleplayChatLocked } = await import('../src/generation/roleplay-source.js');
const { rewriteControlEvidence, rewriteDigest } = await import('../public/scripts/story-rewrite-evidence.js');
const { getJob } = await import('../src/jobs/store.js');
const { providerStep } = await import('../src/jobs/artifacts.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const roots = [];
after(() => { cancelAutoSaves(); roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })); });

function prepared(owner = 'quiet') {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-generation-'));
    roots.push(parent);
    const root = path.join(parent, owner);
    fs.mkdirSync(root);
    const directories = { root };
    for (const name of ['worlds', 'characters', 'groups', 'chats', 'groupChats', 'openAI_Settings', 'textGen_Settings', 'instruct']) {
        directories[name] = path.join(root, name);
        fs.mkdirSync(directories[name]);
    }
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    const cardPath = path.join(directories.characters, 'nova.png');
    fs.writeFileSync(cardPath, writeCard(png, JSON.stringify({ name: 'Nova', description: 'An astronaut.' })));
    fs.mkdirSync(path.join(directories.chats, 'nova'));
    const chatPath = path.join(directories.chats, 'nova', 'scene.jsonl');
    fs.writeFileSync(chatPath, [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} },
        { name: 'Nova', mes: 'The moon garden grows roses.', is_user: false }].map(row => JSON.stringify(row)).join('\n'));
    const preset = JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), 'utf8'));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ name1: 'User', main_api: 'openai', max_context: 4096,
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] } },
        oai_settings: { ...preset, chat_completion_source: 'openai', openai_model: 'gpt-4o' } }));
    const base = { owner, directories };
    initialiseRoleplayAccount(base);
    const request = { user: { profile: { handle: owner }, directories } };
    const context = accepted => ({ ...base, job: getJob(directories, accepted.job.id), signal: new AbortController().signal, progress: async () => {} });
    return { base, request, context, cardPath, chatPath };
}

const body = (key, extra = {}) => ({ key, kind: 'quiet-generation', prompt: 'Choose a location for the scene.', profileId: 'saved',
    locator: { group: false, avatar: 'nova.png', chat: 'scene' }, ...extra });

async function rewriteBody(p, overrides = {}) {
    const { kind, ...input } = body('');
    delete input.key;
    const { instanceId, revision, rawHash } = withRoleplayAccount(p.base, null, lease => {
        const chat = readRoleplayChatLocked(lease, input.locator);
        if (chat.changed) saveRoleplayAccount(lease);
        return chat;
    });
    const settings = JSON.parse(fs.readFileSync(path.join(p.base.directories.root, 'settings.json')));
    const profile = settings.extension_settings.connectionManager.profiles[0];
    input.storyRewrite = { owner: p.base.owner, backend: 'openai', temperature: 0, controls: await rewriteControlEvidence(profile, null, null),
        page: [{ key: 'writer', position: 1, depth: 0, role: 'assistant', content: 'Aim for the violet horizon.' }],
        target: { index: 0, start: 4, end: 8, swipe: 0, selected: 'moon' }, source: { instanceId, revision, rawHash }, ...overrides };
    return { ...input, kind, key: await rewriteDigest(input) + '-' + randomUUID(), acknowledgement: { account: p.base.owner, settingsRevision: settings._settingsRevision ?? 0 } };
}

test('a saved Selection includes quiet-only slots and the writer prompt while ordinary quiet jobs retain their existing trigger', async () => {
    const p = prepared();
    const file = path.join(p.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file));
    const controls = settings.oai_settings;
    for (const trigger of ['quiet', 'normal']) {
        const identifier = trigger + '-only';
        controls.prompts.push({ identifier, role: 'system', content: identifier + '-copper', injection_trigger: [trigger] });
        controls.prompt_order.find(row => String(row.character_id) === '100001').order.unshift({ identifier, enabled: true });
    }
    fs.writeFileSync(file, JSON.stringify(settings));
    for (const guarded of [false, true]) {
        const input = guarded ? await rewriteBody(p) : body('ordinary');
        const accepted = await acceptApplicationOperation(p.request, input);
        await runOperation(p.context(accepted), { generate: async options => {
            await options.beforeDispatch();
            const text = options.messages.map(message => message.content).join('\n');
            assert.match(text, guarded ? /quiet-only-copper/ : /normal-only-copper/);
            assert.doesNotMatch(text, guarded ? /normal-only-copper/ : /quiet-only-copper/);
            if (guarded) {
                assert.equal(options.binding.temperature, 0);
                assert.match(text, /Aim for the violet horizon/);
                assert.deepEqual(options.messages.at(-1), { role: 'system', content: input.prompt });
            }
            return { text: 'Violet' };
        } });
        assert.equal(readOperation(p.base, input.key).result.text, 'Violet');
    }
});

test('Selection rejects wrong retained keys, stale controls, ownership and changed targets before admission, and source edits before egress', async () => {
    const p = prepared();
    const input = await rewriteBody(p);
    for (const key of ['', randomUUID(), input.key.slice(0, -1) + '!']) {
        await assert.rejects(acceptApplicationOperation(p.request, { ...input, key }), /key/i);
    }
    await assert.rejects(acceptApplicationOperation(p.request, { ...input, prompt: 'Different task' }), /key/i);
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p, { owner: 'other' })), /account/);
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p, { controls: 'old' })), /preset changed/);
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p, { target: { ...input.storyRewrite.target, swipe: 1 } })), /passage changed/);
    await assert.rejects(acceptApplicationOperation(p.request, { ...input, acknowledgement: { account: p.base.owner, settingsRevision: 9 } }),
        error => error.code === 'active_settings_ack_required' && error.notAccepted === true);
    const accepted = await acceptApplicationOperation(p.request, input);
    fs.writeFileSync(p.chatPath, fs.readFileSync(p.chatPath, 'utf8').replace('grows roses', 'grows tulips'));
    let calls = 0;
    await assert.rejects(runOperation(p.context(accepted), { generate: async options => {
        await options.beforeDispatch();
        calls++;
        return { text: 'Wrong source' };
    } }), /changed|saved|modified/i);
    assert.equal(calls, 0);
});

test('a text Selection binds the inherited instruct content and refuses a missing named template', async () => {
    const p = prepared();
    const file = path.join(p.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file));
    settings.textgenerationwebui_settings = { ...providerSettings, banned_tokens: '', global_banned_tokens: '', logit_bias: [] };
    settings.power_user = { instruct: { ...instructSettings, enabled: true } };
    const profile = { id: 'saved', mode: 'tc', api: 'ooba', model: 'fixture', 'api-url': 'http://127.0.0.1:5000/v1', exclude: ['instruct'] };
    settings.extension_settings.connectionManager.profiles = [profile];
    fs.writeFileSync(file, JSON.stringify(settings));
    const controls = await rewriteControlEvidence(profile, null, settings.power_user.instruct);
    const input = await rewriteBody(p, { backend: 'textgenerationwebui', controls });
    const accepted = await acceptApplicationOperation(p.request, input);
    assert.equal(accepted.record.state, 'accepted');
    settings.power_user.instruct.input_sequence = 'CHANGED_SEQUENCE';
    fs.writeFileSync(file, JSON.stringify(settings));
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p, { backend: 'textgenerationwebui', controls })), /preset changed/);
    delete profile.exclude;
    profile.instruct = 'Missing template';
    fs.writeFileSync(file, JSON.stringify(settings));
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p, { backend: 'textgenerationwebui', controls })), /template|preset/i);
});

test('an unhidden compacted neighbour cannot reach the saved rewrite compiler', async () => {
    const p = prepared();
    fs.appendFileSync(p.chatPath, '\n' + JSON.stringify({ name: 'Nova', mes: 'Writer-only original.', is_system: false, extra: { story_mode: { compacted: true } } }));
    await assert.rejects(acceptApplicationOperation(p.request, await rewriteBody(p)), /compacted passage was unhidden/);
});

test('a background prompt runs from the saved chat after the page closes and is never sent twice', async () => {
    const p = prepared();
    const accepted = await acceptApplicationOperation(p.request, body('quiet'));
    fs.rmSync(p.cardPath);
    let calls = 0;
    const generate = async options => {
        calls++;
        const text = options.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n');
        assert.match(text, /An astronaut\./);
        assert.match(text, /The moon garden grows roses\./);
        assert.deepEqual(options.messages.at(-1), { role: 'system', content: 'Choose a location for the scene.' });
        return { text: 'Moon garden' };
    };
    await runOperation(p.context(accepted), { generate });
    assert.equal(readOperation(p.base, 'quiet').result.text, 'Moon garden');
    fs.rmSync(path.join(p.base.directories.root, 'jobs/index.json'));
    const again = await acceptApplicationOperation(p.request, body('quiet'));
    assert.equal(again.job, null);
    assert.equal(again.record.state, 'completed');
    assert.equal(calls, 1);
});

test('an unknown model result is not sent again', async () => {
    const p = prepared();
    const accepted = await acceptApplicationOperation(p.request, body('unknown'));
    let calls = 0;
    const generate = options => providerStep(options.jobContext, options.stepNamespace, async () => { calls++; throw new Error('connection lost'); });
    await assert.rejects(runOperation(p.context(accepted), { generate }), /connection lost/);
    await assert.rejects(runOperation(p.context(accepted), { generate }), /unknown/i);
    assert.equal(calls, 1);
});

test('a background prompt is accepted on the active Chat Completion connection', async () => {
    const p = prepared('active');
    const file = path.join(p.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...settings, _settingsRevision: 5,
        active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { ...settings.oai_settings, chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000/v1', custom_model: 'fixture' } }));
    const accepted = await acceptApplicationOperation(p.request, body('active', { profileId: '', acknowledgement: { settingsRevision: 5 } }));
    assert.equal(accepted.job.state, 'queued');
    await runOperation(p.context(accepted), { generate: async () => ({ text: 'Moon garden' }) });
    assert.equal(readOperation(p.base, 'active').result.text, 'Moon garden');
});

test('group chats and missing prompts are refused before any work is accepted', async () => {
    const p = prepared();
    await assert.rejects(acceptApplicationOperation(p.request, body('group', { locator: { group: true, chat: 'scene' } })), /solo chat/);
    await assert.rejects(acceptApplicationOperation(p.request, body('empty', { prompt: '  ' })), /prompt/);
    assert.equal(readOperation(p.base, 'group'), null);
});

test('definite upstream 529 refusal marks quiet-generation refused while PROVIDER_OUTCOME_UNKNOWN stays accepted', async () => {
    const p = prepared('quiet-refusal');
    const refusedAccepted = await acceptApplicationOperation(p.request, body('quiet-529'));
    await assert.rejects(
        runOperation(p.context(refusedAccepted), {
            generate: async () => { throw Object.assign(new Error('Provider overloaded'), { status: 502, providerStatus: 529 }); },
        }),
        error => error.operationRefused === true,
    );
    assert.equal(readOperation(p.base, 'quiet-529').state, 'refused');

    const unknownAccepted = await acceptApplicationOperation(p.request, body('quiet-unknown-503'));
    await assert.rejects(
        runOperation(p.context(unknownAccepted), {
            generate: async () => { throw Object.assign(new Error('The result from the AI service is unknown.'), { status: 503, code: 'PROVIDER_OUTCOME_UNKNOWN' }); },
        }),
        error => error.code === 'PROVIDER_OUTCOME_UNKNOWN' && error.operationRefused !== true,
    );
    assert.equal(readOperation(p.base, 'quiet-unknown-503').state, 'accepted');
});
