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
const { providerStep, writeArtifact } = await import('../src/jobs/artifacts.js');
const { runChatProfile } = await import('../src/generation/service.js');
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

// The tests below run the real request builder and read the body that would reach the provider.
// This chat holds what can damage, bury or miss a background task: a rule that removes bracketed
// user text, a depth 0 note, post-history instructions, and lore and prompts with their own triggers.
const HOSTS = {
    chat: { main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' } },
    text: { main_api: 'textgenerationwebui', active_generation: { api: 'textgenerationwebui', source: 'llamacpp', model: 'fixture', serverUrl: 'http://127.0.0.1:6000' } },
};
const TASK = String.raw`[Describe the obsidian tower for {{char}} after: {{lastMessage}} Dice {{roll::1d1000000}}. Keep \{\{user\}\}.]`;
const FILLED = 'Describe the obsidian tower for Nova after: The moon garden grows roses\\. Dice (\\d+)\\. Keep \\{\\{user\\}\\}\\.';

function busyChat(owner, kind, { instruct = true, settings: extra = {}, profile } = {}) {
    const p = prepared(owner);
    const file = path.join(p.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    const controls = { ...settings.oai_settings, chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000/v1', custom_model: 'fixture', temp_openai: 0.42, openai_max_tokens: 1500 };
    controls.prompts.find(prompt => prompt.identifier === 'main').content = 'Main rules for {{char}}.';
    for (const trigger of ['quiet', 'normal']) {
        controls.prompts.push({ identifier: trigger + '-only', role: 'system', content: trigger + '-only prompt', injection_trigger: [trigger] });
        controls.prompt_order.find(row => String(row.character_id) === '100001').order.unshift({ identifier: trigger + '-only', enabled: true });
    }
    fs.writeFileSync(path.join(p.base.directories.worlds, 'Places.json'), JSON.stringify({ entries: Object.fromEntries([['quiet', 'Lore: black glass'], ['normal', 'Lore: for replies only']]
        .map(([trigger, content], uid) => [uid, { uid, key: ['obsidian tower'], keysecondary: [], content, comment: '', order: 100, position: 0, disable: false, probability: 100, triggers: [trigger] }])) }));
    fs.writeFileSync(p.chatPath, [{ user_name: 'User', character_name: 'Nova', chat_metadata: { note_prompt: 'Depth note', note_interval: 1, note_position: 1, note_depth: 0, note_role: 0 } },
        { name: 'User', mes: 'Where are we?', is_user: true }, { name: 'Nova', mes: 'The moon garden grows roses.', is_user: false }].map(row => JSON.stringify(row)).join('\n'));
    fs.writeFileSync(file, JSON.stringify({ ...settings, _settingsRevision: 5, ...HOSTS[kind], amount_gen: 1500, oai_settings: controls,
        textgenerationwebui_settings: { type: 'llamacpp', temp: 0.42 }, world_info_settings: { world_info: { globalSelect: ['Places'] } },
        power_user: { tokenizer: 1, experimental_macro_engine: true, custom_stopping_strings: '["HALT {{char}}"]', custom_stopping_strings_macro: true,
            context: { story_string: '{{system}} {{description}} {{loreBefore}} {{anchorAfter}}', story_string_position: 0 }, sysprompt: { enabled: true, content: 'Main rules for {{char}}.', post_history: 'Stay in character.' },
            instruct: { enabled: instruct, wrap: false, names_behavior: 'none', input_sequence: '<U>', input_suffix: '</U>', output_sequence: '<A>', output_suffix: '</A>', system_sequence: '<SYS>',
                system_suffix: '</SYS>', last_output_sequence: '<NEXT>', story_string_prefix: '<S>', story_string_suffix: '</S>', stop_sequence: '<STOP>', sequences_as_stop_strings: true } },
        extension_settings: { ...settings.extension_settings, ...(profile ? { connectionManager: { profiles: [profile] } } : {}),
            regex: [{ id: 'r', scriptName: 'No brackets', findRegex: '/\\[.*?\\]/gs', replaceString: '', placement: [1], promptOnly: true, markdownOnly: false, disabled: false, runOnEdit: true, trimStrings: [], minDepth: null, maxDepth: null, substituteRegex: 0 }] },
        ...extra }));
    const sent = [];
    return { ...p, sent, send: options => runChatProfile({ ...options, fetch: async (_url, request) => {
        if (request?.body) sent.push(JSON.parse(request.body));
        return new Response(JSON.stringify(kind === 'chat' ? { choices: [{ message: { content: 'Moon garden' } }] } : { content: 'Moon garden' }), { headers: { 'Content-Type': 'application/json' } });
    } }) };
}

const activeBody = (key, extra = {}) => body(key, { profileId: '', prompt: TASK, acknowledgement: { settingsRevision: 5 }, ...extra });
const promptText = request => request.prompt ?? request.messages.map(message => message.content).join('\n');

for (const [name, kind, instruct] of [['chat', 'chat', true], ['text', 'text', true], ['text without instruct', 'text', false]]) {
    test(`a background prompt on the active ${name} connection is sent once, whole and last`, async () => {
        const p = busyChat('active', kind, { instruct });
        const accepted = await acceptApplicationOperation(p.request, activeBody('one', { page: [
            { key: '1_memory', content: 'Summary text', position: 0, depth: 0, role: 'system' },
            { key: 'script_inject_a', content: 'Injected text', position: 1, depth: 0, role: 'user' }] }));
        // Saved before this fix. It was never sent, so a retry must not use it.
        writeArtifact(p.base.directories, accepted.job.id, 'quiet-capture', { messages: [{ role: 'user', content: 'Older capture' }], combinedPrompt: 'Older capture' });
        const tasks = [];
        await assert.rejects(runOperation(p.context(accepted), { generate: async options => {
            tasks.push(options.preparedText ?? options.messages.at(-1).content);
            throw new Error('The server stopped');
        } }), /server stopped/);
        await runOperation(p.context(accepted), { generate: p.send });
        assert.equal(readOperation(p.base, 'one').result.text, 'Moon garden');
        assert.equal(p.sent.length, 1);
        const [request] = p.sent;
        const text = promptText(request);
        for (const part of ['Main rules for Nova.', 'An astronaut.', 'Where are we?', 'Depth note', 'Lore: black glass', 'Summary text', 'Injected text', 'Describe the obsidian tower']) {
            assert.equal(text.split(part).length, 2, part);
        }
        assert.doesNotMatch(text, /for replies only|normal-only|Older capture/);
        if (kind === 'chat') {
            assert.match(text, /quiet-only prompt/);
            assert.equal(request.messages.at(-1).role, 'system');
            assert.match(request.messages.at(-1).content, new RegExp(`^\\[${FILLED}\\]$`));
            assert.equal(request.messages.at(-1).content, tasks[0]);
            assert.deepEqual(request.stop, ['HALT Nova']);
        } else {
            assert.match(text, /Stay in character\./);
            assert.match(text, new RegExp(instruct ? `<SYS>\\[${FILLED}\\]</SYS><A>$` : `\\n\\[${FILLED}\\]$`));
            assert.equal(text, tasks[0]);
            if (instruct) assert.equal(text.split('<S>').length, 2);
            assert.ok(request.stop.includes('HALT Nova') && request.stop.includes('<STOP>'));
        }
        assert.equal(request.temperature, 0.42);
        assert.equal(request.max_tokens, 1500);
    });
}

// /sys, /sysgen, /nar and /sendas used to save '' for a message that is not hidden.
for (const kind of ['chat', 'text']) test(`a background prompt on the ${kind} connection reads a command message saved with a blank is_system`, async () => {
    const p = busyChat('blank', kind);
    fs.appendFileSync(p.chatPath, '\n' + JSON.stringify({ name: 'Nova', mes: 'A comet crosses the dome.', is_user: false, is_system: '', extra: { api: 'manual', model: 'slash command' } }));
    const accepted = await acceptApplicationOperation(p.request, activeBody('blank', { prompt: 'Name the next place.' }));
    await runOperation(p.context(accepted), { generate: p.send });
    assert.equal(p.sent.length, 1);
    assert.equal(promptText(p.sent[0]).split('A comet crosses the dome.').length, 2);
});

test('a background prompt keeps a stated length, caps the saved one and falls back to 300', async () => {
    for (const kind of ['chat', 'text']) for (const [saved, stated, expected] of [[1500, 64, 64], [40000, undefined, 32768], [undefined, undefined, 300]]) {
        const p = busyChat('length', kind);
        const file = path.join(p.base.directories.root, 'settings.json');
        const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...settings, max_context: 100000, amount_gen: saved, oai_settings: { ...settings.oai_settings, openai_max_context: 100000, openai_max_tokens: saved } }));
        const accepted = await acceptApplicationOperation(p.request, activeBody('length', stated ? { maxTokens: stated } : {}));
        await runOperation(p.context(accepted), { generate: p.send });
        assert.equal(p.sent[0].max_tokens, expected);
    }
});

test('page prompts the server cannot place are refused before any work is accepted', async () => {
    const p = busyChat('page', 'chat');
    await assert.rejects(acceptApplicationOperation(p.request, activeBody('page', { page: [{ key: 'a', content: 'x {{user}}', position: 1, depth: 0, role: 'system' }] })), /macro/);
});

// A saved profile and a story rewrite are formatted by the model call, so what it is handed must not change.
for (const name of ['chat background', 'text background', 'chat rewrite', 'text rewrite']) test(`a saved profile keeps its ${name} request options`, async () => {
    const [kind, shape] = name.split(' ');
    const profile = kind === 'chat' ? { id: 'saved', api: 'custom', model: 'fixture', 'api-url': 'http://127.0.0.1:6000/v1', preset: 'Profile' }
        : { id: 'saved', mode: 'tc', api: 'llamacpp', model: 'fixture', 'api-url': 'http://127.0.0.1:6000', exclude: ['instruct'] };
    const p = busyChat('profile', kind, { profile });
    const settings = JSON.parse(fs.readFileSync(path.join(p.base.directories.root, 'settings.json')));
    fs.writeFileSync(path.join(p.base.directories.openAI_Settings, 'Profile.json'), JSON.stringify(settings.oai_settings));
    const input = shape === 'background' ? body('profile', { prompt: 'Describe the obsidian tower.' })
        : await rewriteBody(p, { backend: kind === 'chat' ? 'openai' : 'textgenerationwebui', target: { index: 1, start: 4, end: 8, swipe: 0, selected: 'moon' },
            controls: await rewriteControlEvidence(profile, kind === 'chat' ? settings.oai_settings : null, kind === 'chat' ? null : settings.power_user.instruct) });
    const accepted = await acceptApplicationOperation(p.request, input);
    let call;
    await runOperation(p.context(accepted), { generate: options => { call = options; return p.send(options); } });
    assert.equal(p.sent.length, 1);
    assert.deepEqual(call.rawOptions, { includePreset: true, includeInstruct: kind === 'chat' });
    assert.equal(call.maxTokens, 300);
    assert.equal(call.preparedMessages, undefined);
    assert.equal(call.preparedText, undefined);
    if (kind === 'chat') {
        assert.ok(call.messages.length > 1);
        assert.deepEqual(call.messages.at(-1), { role: 'system', content: input.prompt });
        assert.equal(call.messages.filter(message => message.content === input.prompt).length, 1);
    } else {
        assert.deepEqual(call.messages.map(message => message.role), ['user']);
        assert.equal(call.messages[0].content.split(input.prompt).length, 2);
    }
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
