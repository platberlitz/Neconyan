/* eslint playwright/expect-expect: off -- Node assertions exercise server scans. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';
import { constructScopedTextPrompt, createRawPrompt } from '../public/scripts/generation-format.js';
import { scanWorldInfo, worldInfoScanWindow } from '../src/generation/world-info-scan.js';
import { activeRoleplayAuthorNote, assertWorldInfoDepthHistory, buildRoleplaySavedHistory, insertRoleplayChatSystem, insertRoleplayPostHistory, insertWorldInfoAuthorNote, insertWorldInfoDepth, insertWorldInfoExamples, insertWorldInfoOutlets } from '../src/generation/roleplay-prompt.js';
import { write as writeCard } from '../src/character-card-parser.js';

const { assertRoleplayWorldInfoCurrent, captureRoleplayWorldInfo, captureRoleplayWorldInfoForAgentScan, prepareRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureRoleplaySource, readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { admitRoleplayJob, applyRoleplayJobEffect } = await import('../src/roleplay-jobs.js');
const { getJob, releaseJob } = await import('../src/jobs/store.js');
const { readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { runRoleplayReplyJob: runReply } = await import('../src/generation/roleplay-execution.js');
const { registerHandler, setDirectoriesResolver, testExports: { runJob: runJobNow } } = await import('../src/jobs/runner.js');
const { resetRoleplayAccount, roleplayAccountStamp, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { writeAgentRecordLocked } = await import('../src/in-chat-agent-storage.js');
const { roleplayNativeHost } = await import('../src/endpoints/chats.js');
const { captureGenerationBinding } = await import('../src/generation/profiles.js');
const { runChatProfile } = await import('../src/generation/service.js');
const defaultChatPreset = JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), 'utf8'));

const blankChatControls = { prompts: [{ identifier: 'main', role: 'system', system_prompt: true, content: '' },
    { identifier: 'chatHistory', marker: true, system_prompt: true }], prompt_order: [{ character_id: 100001,
    order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }] };
const connectionCannotReceiveImages = 'This chat\'s connection cannot receive images. Set them to Show only or Use a description, or switch to a connection that accepts images.';
const runRoleplayReplyJob = (context, options = {}) => runReply(context, {
    contextLimit: () => 4096, promptBackend: () => ({ backend: 'chat', active: blankChatControls }), ...options,
});

const settings = { world_info_depth: 2, world_info_budget: 100, world_info_budget_cap: 0,
    world_info_recursive: true, world_info_min_activations: 0, world_info_case_sensitive: false,
    world_info_match_whole_words: false, world_info_use_group_scoring: false };
const entry = (uid, key, content, more = {}) => ({ world: 'Town', uid, hash: uid, key: [key],
    keysecondary: [], content, position: 0, probability: 100, useProbability: true, order: 10 - uid,
    decorators: [], ...more });
const scan = (entries, overrides = {}) => scanWorldInfo({ entries, chat: ['A cat runs'], metadata: {}, settings,
    maxContext: 100, countTokens: async text => text.length, ...overrides });

test('macro boundary settings respect disabled extensions and retain older accepted snapshots', t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { experimental_macro_engine: true },
        extension_settings: { disabledExtensions: ['third-party/MacroEnhanced'],
            MacroEnhanced: { compatExpressions: true, fixImportedSyntax: true } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200, serverPrompt: true });
    assert.deepEqual(snapshot.browserMacroSyntax, { compatExpressions: false, fixImportedSyntax: false });
    assert.doesNotThrow(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot));
    delete snapshot.macroPolicyVersion;
    delete snapshot.browserMacros;
    delete snapshot.browserMacroSyntax;
    assert.doesNotThrow(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot));
    snapshot.global.characterDescription = 'Changed';
    assert.throws(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('bound Chat Completion keeps its saved main prompt before protected history', () => {
    const history = [{ role: 'user', content: 'Question' }];
    const snapshot = { systemPrompt: '', global: { characterDescription: 'A harbour', characterPersonality: '',
        scenario: '', personaDescription: '' } };
    const controls = { prompts: [
        { identifier: 'main', role: 'system', system_prompt: true, content: 'Write {{char}} to {{user}}.' },
        { identifier: 'chatHistory', marker: true, system_prompt: true },
    ], prompt_order: [{ character_id: 100001, order: [
        { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true },
    ] }] };
    assert.deepEqual(insertRoleplayChatSystem(history, snapshot, { backend: 'chat', active: controls }, 'User', 'Nova'), [
        { role: 'system', content: 'Write Nova to User.' }, ...history,
    ]);
    assert.deepEqual(insertRoleplayChatSystem(history, { ...snapshot, systemPrompt: 'Saved rule' },
        { backend: 'chat', active: controls }, 'User', 'Nova')[0], { role: 'system', content: 'Saved rule' });
    assert.throws(() => insertRoleplayChatSystem(history, snapshot, { backend: 'chat', active: {
        ...controls, prompt_order: [{ character_id: 100001, order: [
            { identifier: 'main', enabled: true }, { identifier: 'unknown', enabled: true },
            { identifier: 'chatHistory', enabled: true },
        ] }],
    } }, 'User', 'Nova'), { code: 'ROLEPLAY_INVALID' });
});

test('the saved default Chat Completion order places character, persona and lore before history', () => {
    const snapshot = { systemPrompt: '', postHistory: { character: '' },
        global: { characterDescription: 'Lives by the sea', characterPersonality: 'Careful',
            scenario: 'At the harbour', personaDescription: 'A sailor' } };
    const history = [{ role: 'user', content: 'Question' }];
    const preset = { ...defaultChatPreset, prompts: defaultChatPreset.prompts.map(prompt => ({ ...prompt })),
        prompt_order: defaultChatPreset.prompt_order.map(order => ({ ...order, order: order.order.map(value => ({ ...value })) })) };
    assert.deepEqual(insertRoleplayChatSystem(history, snapshot, { backend: 'chat', preset },
        'Visitor', 'Nova', 'Before', 'After').map(message => message.content), [
        'Write Nova\'s next reply in a fictional chat between Nova and Visitor.',
        'Before', 'A sailor', 'Lives by the sea', 'Careful', 'At the harbour', 'After', 'Question',
    ]);
    preset.prompt_order[1].order.push({ identifier: 'unknown-extension', enabled: true });
    assert.throws(() => insertRoleplayChatSystem(history, snapshot, { backend: 'chat', preset },
        'Visitor', 'Nova', 'Before', 'After'), { code: 'ROLEPLAY_INVALID' });
    preset.prompt_order[1].order.pop();
    preset.prompt_order[1].order.find(value => value.identifier === 'charDescription').enabled = false;
    assert.equal(insertRoleplayChatSystem(history, snapshot, { backend: 'chat', preset }, 'Visitor', 'Nova', 'Before', 'After')
        .some(message => message.content === 'Lives by the sea'), false);
    assert.equal(insertRoleplayChatSystem(history, { ...snapshot, personaPosition: 9 }, { backend: 'chat', preset },
        'Visitor', 'Nova').some(message => message.content === 'A sailor'), false);
    assert.throws(() => insertRoleplayChatSystem(history, { ...snapshot, personaPosition: 4 }, { backend: 'chat', preset },
        'Visitor', 'Nova'), { code: 'ROLEPLAY_INVALID' });
    preset.wi_format = 'Lore: {0}';
    assert.ok(insertRoleplayChatSystem(history, snapshot, { backend: 'chat', preset }, 'Visitor', 'Nova', 'Before')
        .some(message => message.content === 'Lore: Before'));
});

test('saved Chat Completion post-history and example controls follow the active prompt order', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', mes_example: '<START>\nUser: Card example\nNova: Reply',
    })));
    const controls = { ...blankChatControls, prompts: [...blankChatControls.prompts,
        { identifier: 'dialogueExamples', marker: true, system_prompt: true },
        { identifier: 'jailbreak', role: 'system', system_prompt: true, content: 'Preset instruction for {{char}}',
            injection_trigger: ['swipe'] }], prompt_order: [{ character_id: 100001, order: [
        { identifier: 'main', enabled: true }, { identifier: 'dialogueExamples', enabled: false },
        { identifier: 'chatHistory', enabled: true }, { identifier: 'jailbreak', enabled: true },
    ] }] };
    const saved = { character: '', text: '', textEnabled: false };
    const history = [{ role: 'user', content: 'Question' }];
    assert.equal(insertRoleplayPostHistory(history, saved, 'chat', 'append', { preset: controls }), history);
    assert.deepEqual(insertRoleplayPostHistory(history, saved, 'chat', 'swipe', { preset: controls }, 'User', 'Nova'), [
        ...history, { role: 'system', content: 'Preset instruction for Nova' },
    ]);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'disabled-card-examples', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo: captureRoleplayWorldInfo(f.scope, account, source,
                { avatar: 'Nova.png', maxContext: 200 }) } });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { promptBackend: () => ({ backend: 'chat', preset: controls }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(message => message.content), ['Original', 'Answer']);
            return { text: 'Reply' };
        } });
});

test('a server-owned reply loads saved entry lists in prompt order and skips unavailable optional lore', async t => {
    const f = fixture(t);
    f.records[0].chat_metadata.world_info = 'Deleted Chat Book';
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    const town = path.join(f.scope.directories.worlds, 'Town.json');
    const savedTown = JSON.stringify({ entries: [
        { id: 41, keys: ['Original'], content: 'Before the history', enabled: true, position: 'before_char' },
    ] });
    fs.writeFileSync(town, savedTown);
    const malformed = path.join(f.scope.directories.worlds, 'Broken Persona Book.json');
    const invalid = path.join(f.scope.directories.worlds, 'Broken Extra Book.json');
    fs.writeFileSync(malformed, '{');
    fs.writeFileSync(invalid, '{"entries": null}');
    const settingsFile = path.join(f.scope.directories.root, 'settings.json');
    const savedSettings = JSON.stringify({
        power_user: { persona_description_lorebook: 'Broken Persona Book' },
        world_info_settings: { world_info: { globalSelect: ['Deleted Global Book', 'Town'],
            charLore: [{ name: 'Nova', extraBooks: ['Broken Extra Book'] }] }, world_info_budget: 100 },
    });
    fs.writeFileSync(settingsFile, savedSettings);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    assert.deepEqual(worldInfo.names, { global: ['Town'], chat: [], persona: [], character: [] });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'default-ordered-main', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        promptBackend: () => ({ backend: 'chat', preset: defaultChatPreset }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(message => message.content), [
                'Write Nova\'s next reply in a fictional chat between Nova and User.', 'Before the history',
                'Original', '[Start a new Chat]', 'Original', 'Answer',
            ]);
            return { text: 'Bound answer' };
        },
    });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Bound answer');
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), savedSettings);
    assert.equal(fs.readFileSync(town, 'utf8'), savedTown);
    assert.equal(fs.readFileSync(malformed, 'utf8'), '{');
    assert.equal(fs.readFileSync(invalid, 'utf8'), '{"entries": null}');
});

test('Chat Completion uses its saved prompt order even when a text story template is saved', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Text only: {{description}}', story_string_position: 0 } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'chat-not-text-story', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova',
            worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 }) } });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        promptBackend: () => ({ backend: 'chat', preset: defaultChatPreset }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(item => item.content), [
                'Write Nova\'s next reply in a fictional chat between Nova and User.', 'Original', '[Start a new Chat]', 'Original', 'Answer',
            ]);
            return { text: 'Bound answer' };
        },
    });
});

test('a server-owned reply sends the saved main prompt before protected history', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'bound-main', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const controls = { ...blankChatControls, prompts: [{ ...blankChatControls.prompts[0],
        content: 'Write {{char}} to {{user}}.' }, blankChatControls.prompts[1]] };
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { promptBackend: () => ({ backend: 'chat', active: controls }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(message => message.content), ['Write Nova to User.', 'Original', 'Answer']);
            return { text: 'Bound answer' };
        } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Bound answer');
});

test('saved post-history instructions follow the selected provider and continuation position', () => {
    const messages = [{ role: 'system', content: 'Story' }, { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Partial' }];
    const saved = { character: 'Character instruction', text: 'Global instruction', textEnabled: true };
    assert.deepEqual(insertRoleplayPostHistory(messages, saved, 'text', 'append').map(message => message.content),
        ['Story', 'Question', 'Partial', 'Character instruction']);
    assert.deepEqual(insertRoleplayPostHistory(messages, saved, 'text', 'continue').map(message => message.content),
        ['Story', 'Question', 'Character instruction', 'Partial']);
    assert.deepEqual(insertRoleplayPostHistory(messages, { ...saved, character: '' }, 'kobold', 'append').at(-1),
        { role: 'user', content: 'Global instruction' });
    assert.equal(insertRoleplayPostHistory(messages, { ...saved, textEnabled: false }, 'text', 'append'), messages);
    const controls = { prompt_order: [{ character_id: 100001, order: [
        { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true },
        { identifier: 'jailbreak', enabled: true },
    ] }], prompts: [{ identifier: 'jailbreak', role: 'system', system_prompt: true, content: '' }] };
    assert.deepEqual(insertRoleplayPostHistory(messages, saved, 'chat', 'append', { preset: controls }).at(-1),
        { role: 'system', content: 'Character instruction' });
    assert.throws(() => insertRoleplayPostHistory(messages, { ...saved, character: '{{unsafe}}' }, 'chat', 'append',
        { preset: controls }), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertRoleplayPostHistory(messages, saved, 'chat', 'append', { preset: {
        ...controls, prompts: [{ identifier: 'jailbreak', role: 'user' }],
    } }), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertRoleplayPostHistory(messages, saved, 'chat', 'append', { preset: {
        ...controls, prompt_order: [{ character_id: 100001, order: [
            { identifier: 'chatHistory', enabled: false }, { identifier: 'jailbreak', enabled: true },
        ] }],
    } }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(insertRoleplayPostHistory(messages, saved, 'chat', 'append', { preset: {
        ...controls, prompt_order: [{ character_id: 100001, order: [
            { identifier: 'chatHistory', enabled: true }, { identifier: 'jailbreak', enabled: false },
        ] }],
    } }), messages);
    assert.throws(() => insertRoleplayPostHistory(messages, saved, 'chat', 'append', { preset: {
        ...controls, prompt_order: [{ character_id: 100001, order: [
            { identifier: 'jailbreak', enabled: true }, { identifier: 'chatHistory', enabled: true },
        ] }],
    } }), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertRoleplayPostHistory(messages, saved, 'chat', 'append'), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertRoleplayPostHistory(messages, { ...saved, character: '{{unsafe}}' }, 'text', 'append'),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertRoleplayPostHistory([{ role: 'assistant', content: 'Partial' },
        { role: 'system', content: 'Depth lore' }], saved, 'text', 'continue'), { code: 'ROLEPLAY_INVALID' });
    assert.deepEqual(messages.map(message => message.content), ['Story', 'Question', 'Partial']);
});

test('group history keeps the selected Chat Completion speaker naming policy', () => {
    const records = [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} },
        { name: 'User', is_user: true, mes: 'Question' },
        { name: 'Nova', is_user: false, mes: 'Answer' }];
    const base = { group: true, userName: 'User', characterName: 'Nova' };
    assert.deepEqual(buildRoleplaySavedHistory(records, { ...base, namesBehavior: 0 }).map(message => message.content),
        ['Question', 'Nova: Answer']);
    assert.deepEqual(buildRoleplaySavedHistory(records, { ...base, namesBehavior: -1 }).map(message => message.content),
        ['Question', 'Answer']);
    assert.deepEqual(buildRoleplaySavedHistory(records, { ...base, namesBehavior: 2 }).map(message => message.content),
        ['User: Question', 'Nova: Answer']);
    records[0].user_name = 'Visitor';
    records[1].name = 'Visitor';
    assert.deepEqual(buildRoleplaySavedHistory(records, { group: true, characterName: 'Nova', namesBehavior: 0 })
        .map(message => message.content), ['Question', 'Nova: Answer']);
    assert.deepEqual(buildRoleplaySavedHistory(records, { ...base, namesBehavior: 1 }), [
        { role: 'user', content: 'Question', name: 'Visitor' },
        { role: 'assistant', content: 'Answer', name: 'Nova' },
    ]);
    records[1].name = 'Visitor, guest';
    assert.equal(buildRoleplaySavedHistory(records, { ...base, namesBehavior: 1 })[0].name, 'Visitor__guest');
    assert.deepEqual(buildRoleplaySavedHistory(records, { ...base, namesBehavior: 'provider' }), [
        { role: 'user', content: 'Question', name: 'Visitor, guest' },
        { role: 'assistant', content: 'Answer', name: 'Nova' },
    ]);
    records[1].name = 'User';
    assert.throws(() => buildRoleplaySavedHistory(records, base), { code: 'ROLEPLAY_INVALID' });
});

test('saved group names reach the native text and legacy prompt formatters exactly once', () => {
    const records = [{ user_name: 'Visitor', chat_metadata: {} },
        { name: 'Visitor', is_user: true, mes: 'Question' },
        { name: 'Nova', is_user: false, mes: 'Answer' }];
    const messages = buildRoleplaySavedHistory(records, { group: true, namesBehavior: 'provider' });
    const options = { name1: 'Visitor', name2: 'Nova', selectedGroup: true };
    assert.equal(createRawPrompt(structuredClone(messages), 'kobold', false, false, '', '', options),
        'Visitor: Question\nNova: Answer\n');
    const instruct = { enabled: true, names_behavior: 'always', input_sequence: '<user>', output_sequence: '<assistant>',
        input_suffix: '\n', output_suffix: '\n' };
    assert.match(constructScopedTextPrompt([...structuredClone(messages), { role: 'user', content: 'Next', name: 'Visitor' }],
        instruct, options), /Nova: Answer/);
});

test('a server-owned group reply uses its saved Chat Completion naming controls', async t => {
    const f = fixture(t, true);
    f.records[0].user_name = 'Visitor';
    f.records[1].name = 'Visitor';
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Story: {{description}}', story_string_position: 0 } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'group-speaker-policy', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo: snapshot } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { promptBackend: () => ({ backend: 'chat', preset: { ...blankChatControls, names_behavior: 0 } }),
        generate: async ({ messages, userName, beforeDispatch }) => {
            beforeDispatch();
            assert.equal(userName, 'Visitor');
            assert.deepEqual(messages.map(message => message.content), ['Original', 'Nova: Answer']);
            return { text: 'Group answer' };
        } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Group answer');
});

test('a server-owned group reply sends saved speaker names as provider fields', async t => {
    const f = fixture(t, true);
    f.records[0].user_name = 'Visitor';
    f.records[1].name = 'Visitor';
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ power_user: {
        context: { story_string: 'Story: {{description}}', story_string_position: 0 },
    } }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'group-name-field', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo: snapshot } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { promptBackend: () => ({ backend: 'chat', preset: { ...blankChatControls, names_behavior: 1 } }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages, [
                { role: 'user', content: 'Original', name: 'Visitor' },
                { role: 'assistant', content: 'Answer', name: 'Nova' },
            ]);
            return { text: 'Group answer' };
        } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Group answer');
});

test('a server-owned legacy group reply saves its complete speaker formatting before dispatch', async t => {
    const f = fixture(t, true);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ power_user: {
        context: { story_string: 'Story: {{description}}', story_string_position: 0 },
    } }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'group-provider-format', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo: snapshot } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { promptBackend: () => ({ backend: 'kobold' }),
        generate: async ({ messages, preparedText, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages, [
                { role: 'user', content: 'Original', name: 'User' },
                { role: 'assistant', content: 'Answer', name: 'Nova' },
            ]);
            assert.equal(preparedText, 'Story: Original\nUser: Original\nNova: Answer\nNova:');
            return { text: 'Group answer' };
        } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Group answer');
});

test('server-owned replies place saved post-history instructions according to the selected provider', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const settingsFile = path.join(f.scope.directories.root, 'settings.json');
    const save = () => fs.writeFileSync(settingsFile, JSON.stringify({ power_user: {
        prefer_character_jailbreak: true, sysprompt: { enabled: true, post_history: 'Global instruction' },
        context: { story_string: 'Character: {{description}}', story_string_position: 0 },
    } }));
    save();
    const cardPath = path.join(f.scope.directories.characters, 'Nova.png');
    fs.writeFileSync(cardPath, writeCard(png, JSON.stringify({ name: 'Nova', description: 'Original',
        data: { name: 'Nova', description: 'Original', post_history_instructions: 'Character instruction' } })));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    assert.deepEqual(snapshot.postHistory, { character: 'Character instruction', textEnabled: true, text: 'Global instruction' });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova', worldInfo: snapshot };
    const context = (key, input, acceptedSource = source) => {
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: key, effect: 'append', source: acceptedSource, request: input });
        releaseJob(f.scope.directories, jobId);
        return { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
            owner: f.scope.owner, signal: new AbortController().signal };
    };
    const text = context('text-post-history', request);
    await runRoleplayReplyJob(text, { promptBackend: () => ({ backend: 'text' }), generate: async ({ preparedText, beforeDispatch }) => {
        beforeDispatch();
        assert.equal(preparedText, 'Character: Original\nUser: Original\nNova: Answer\nUser: Character instruction');
        return { text: 'Following instruction' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Following instruction');

    const updatedSource = captureRoleplaySource(f.scope, { locator: f.locator });
    const chatRequest = { ...request, worldInfo: captureRoleplayWorldInfo(f.scope, account, updatedSource,
        { avatar: 'Nova.png', maxContext: 200 }) };
    const chat = context('chat-post-history', chatRequest, updatedSource);
    await assert.rejects(runRoleplayReplyJob(chat, {
        promptBackend: () => ({ backend: 'chat' }), generate: () => { throw Error('Provider called'); },
    }), { code: 'ROLEPLAY_INVALID' });
    const controls = { prompts: [...blankChatControls.prompts,
        { identifier: 'jailbreak', role: 'system', system_prompt: true, content: '' }],
    prompt_order: [{ character_id: 100001, order: [
        { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true },
        { identifier: 'jailbreak', enabled: true },
    ] }] };
    const allowed = context('chat-post-history-bound', chatRequest, updatedSource);
    await runRoleplayReplyJob(allowed, { promptBackend: () => ({ backend: 'chat', preset: controls }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(message => message.content), [
                'Original', 'Answer', 'Following instruction', 'Character instruction',
            ]);
            return { text: 'Following the saved order' };
        } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Following the saved order');
});

test('saved Author\'s Note surrounds selected lore only at its configured interval and position', () => {
    const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Original' }];
    const note = { prompt: 'Original note', interval: 2, position: 1, depth: 0, role: 0,
        userMessages: 2, scoped: { useChara: true, prompt: 'Character note', position: 1 } };
    assert.deepEqual(insertWorldInfoAuthorNote(messages, ['Top'], ['Bottom'], note, 1), [
        { role: 'system', content: 'Rules' }, { role: 'user', content: 'Original' },
        { role: 'system', content: 'Top\nCharacter note\nOriginal note\nBottom' },
    ]);
    assert.equal(insertWorldInfoAuthorNote(messages, ['Top'], ['Bottom'], { ...note, userMessages: 1 }, 1), messages);
    assert.equal(insertWorldInfoAuthorNote(messages, [], [], note, 1), messages);
    assert.throws(() => insertWorldInfoAuthorNote(messages, ['Top'], [], { ...note, role: '0' }, 1),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertWorldInfoAuthorNote(messages, ['Top'], [], { ...note, position: 0 }, 1),
        { code: 'ROLEPLAY_INVALID' });
    for (const [position, expected] of [[2, ['Top\nCharacter note\nOriginal note', 'Rules', 'Original']],
        [0, ['Rules', 'Top\nCharacter note\nOriginal note', 'Original']]]) {
        assert.deepEqual(insertWorldInfoAuthorNote(messages, ['Top'], [], { ...note, position }, 1, true)
            .map(message => message.content), expected);
    }
    assert.deepEqual(insertWorldInfoAuthorNote(messages, ['Top'], [], { ...note, position: 2, userMessages: 1 }, 1), messages);
});

test('named lore outlets render at their saved story template positions', () => {
    const snapshot = { storyTemplate: '{{#if description}}{{description}}\n{{/if}}{{outlet::harbour}}',
        storyPosition: 0, global: { characterDescription: 'A harbour' } };
    const history = [{ role: 'user', content: 'Original' }];
    const placed = insertWorldInfoOutlets(history, { harbour: ['Safe waters'] }, snapshot, 0, 'User', 'Nova');
    assert.deepEqual(placed, [{ role: 'system', content: 'A harbour\nSafe waters' }, ...history]);
    assert.deepEqual(history, [{ role: 'user', content: 'Original' }]);
    assert.throws(() => insertWorldInfoOutlets(history, { missing: ['Lost'] }, snapshot, 0, 'User', 'Nova'),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertWorldInfoOutlets([{ role: 'system', content: 'Unbound story' }, ...history],
        { harbour: ['Safe waters'] }, snapshot, 1, 'User', 'Nova'), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertWorldInfoOutlets(history, { harbour: ['Safe waters'] }, {
        ...snapshot, storyTemplate: '{{outlet::harbour}} {{lookup description "secret"}}',
    }, 0, 'User', 'Nova'), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertWorldInfoOutlets(history, { harbour: ['Safe waters'] }, {
        ...snapshot, storyTemplate: '{{outlet::harbour}} {{#each description}}{{this}}{{/each}}',
    }, 0, 'User', 'Nova'), { code: 'ROLEPLAY_INVALID' });
    assert.deepEqual(insertWorldInfoOutlets(history, { harbour: ['Safe waters'] }, {
        ...snapshot, storyTemplate: '{{wiBefore}} {{outlet::harbour}} {{wiAfter}}',
    }, 0, 'User', 'Nova', 'Earlier', 'Later'), [
        { role: 'system', content: 'Earlier Safe waters Later' }, ...history,
    ]);
    assert.throws(() => insertWorldInfoOutlets(history, { harbour: ['Safe waters'] }, snapshot,
        0, 'User', 'Nova', 'Missing placement'), { code: 'ROLEPLAY_INVALID' });
    assert.deepEqual(insertWorldInfoOutlets(history, {}, {
        ...snapshot, storyTemplate: '{{wiBefore}}\n{{description}}\n{{wiAfter}}',
    }, 0, 'User', 'Nova', 'Earlier', 'Later'), [
        { role: 'system', content: 'Earlier\nA harbour\nLater' }, ...history,
    ]);
});

test('server story system instructions come from the saved chat and card, not accepted text', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const settingsFile = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ power_user: { prefer_character_prompt: true,
        context: { story_string: '{{system}}\n{{description}}', story_string_position: 0 } } }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const cardPath = path.join(f.scope.directories.characters, 'Nova.png');
    fs.writeFileSync(cardPath, writeCard(png, JSON.stringify({ name: 'Nova', description: 'Original',
        data: { name: 'Nova', description: 'Original', system_prompt: 'Saved card rule' } })));
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const fromCard = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(fromCard.systemPrompt, 'Saved card rule');
    assert.equal(insertWorldInfoOutlets([], {}, fromCard, 0, 'User', 'Nova', '', '', true)[0].content,
        'Saved card rule\nOriginal');
    assert.throws(() => insertWorldInfoOutlets([], {}, { ...fromCard, storyTemplate: '{{system}} {{unsafe}}' },
        0, 'User', 'Nova', '', '', true), { code: 'ROLEPLAY_INVALID' });
    fs.writeFileSync(settingsFile, JSON.stringify({ power_user: { prefer_character_prompt: false,
        context: { story_string: '{{system}}\n{{description}}', story_string_position: 0 } } }));
    assert.equal(captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 }).systemPrompt, '');
    fs.writeFileSync(settingsFile, JSON.stringify({ power_user: { prefer_character_prompt: true,
        context: { story_string: '{{system}}\n{{description}}', story_string_position: 0 } } }));
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova', worldInfo: fromCard };
    const { jobId } = admitRoleplayJob(f.scope, account,
        { operationKey: 'bound-card-system', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Saved card rule', 'Original', 'Answer']);
        return { text: 'Following the card' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Following the card');
    const another = fixture(t);
    another.records[0].chat_metadata.system_prompt = 'Saved chat rule';
    fs.writeFileSync(another.filename, another.records.map(record => JSON.stringify(record)).join('\n'));
    const chatAccount = { accountId: another.scope.accountId, dataEpoch: another.scope.dataEpoch };
    const chatSource = captureRoleplaySource(another.scope, { locator: another.locator });
    assert.equal(captureRoleplayWorldInfo(another.scope, chatAccount, chatSource,
        { avatar: 'Nova.png', maxContext: 100 }).systemPrompt, 'Saved chat rule');
});

test('a bound reply uses the saved story outlet and retains its decision on replay', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'The harbour is safe', { world: undefined, hash: undefined,
            position: 7, outletName: 'harbour' }),
        2: entry(2, 'Original', 'Before the story', { position: 0 }),
        3: entry(3, 'Original', 'After the story', { position: 1 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: '{{wiBefore}}\nHarbour: {{outlet::harbour}}\n{{wiAfter}}', story_string_position: 0 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
        messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
        maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-outlet', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let calls = 0;
    const options = { generate: async ({ beforeDispatch, messages }) => {
        beforeDispatch();
        calls++;
        assert.deepEqual(messages.map(message => message.content), [
            'Before the story\nHarbour: The harbour is safe\nAfter the story', 'Original', 'Answer',
        ]);
        return { text: 'A safe answer' };
    } };
    await runRoleplayReplyJob(context, options);
    await runRoleplayReplyJob(context, options);
    assert.equal(calls, 1);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'A safe answer');
});

test('saved story lore without outlets follows its template and refuses missing placement', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Saved harbour', { position: 0, constant: true }),
    } }));
    const settingsFile = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({
        power_user: { context: { story_string: 'Bound: {{wiBefore}}', story_string_position: 0 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
        messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
        maxTokens: 32, characterName: 'Nova', worldInfo: captureRoleplayWorldInfo(f.scope, account, source,
            { avatar: 'Nova.png', maxContext: 200 }) };
    const first = admitRoleplayJob(f.scope, account, { operationKey: 'saved-story', effect: 'append', source, request });
    releaseJob(f.scope.directories, first.jobId);
    const context = jobId => ({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal });
    await runRoleplayReplyJob(context(first.jobId), { generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Bound: Saved harbour', 'Original', 'Answer']);
        return { text: 'Safe' };
    } });
    fs.writeFileSync(settingsFile, JSON.stringify({
        power_user: { context: { story_string: 'Bound but missing lore', story_string_position: 0 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const updatedSource = captureRoleplaySource(f.scope, { locator: f.locator });
    const refused = admitRoleplayJob(f.scope, account, { operationKey: 'missing-story-position', effect: 'append',
        source: updatedSource, request: { ...request,
            messages: [...request.messages, { role: 'assistant', content: 'Safe' }],
            worldInfo: captureRoleplayWorldInfo(f.scope, account, updatedSource, { avatar: 'Nova.png', maxContext: 200 }) } });
    releaseJob(f.scope.directories, refused.jobId);
    await assert.rejects(runRoleplayReplyJob(context(refused.jobId), {
        generate: () => { throw Error('Provider called'); },
    }), { code: 'ROLEPLAY_INVALID' });
});

test('a scan without selected entries does not call the per-pass hook', async () => {
    let calls = 0;
    const result = await scan([], { onScan: () => { calls++; } });
    assert.equal(calls, 0);
    assert.equal(result.iterations, 0);
});

test('a saved null timed window uses the same empty metadata as the browser', async () => {
    const result = await scan([entry(1, 'cat', 'Sticky lore', { sticky: 2 })], {
        metadata: { timedWorldInfo: null },
    });
    assert.equal(result.worldInfoBefore, 'Sticky lore');
    assert.equal(result.timedWorldInfo.sticky['Town.1'].end, 3);
});

test('saved depth injections preserve the system prefix and browser history order', () => {
    const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Reply' }, { role: 'user', content: 'Latest' }];
    const inserted = insertWorldInfoDepth(messages, [
        { depth: 0, role: 0, entries: ['After latest'] },
        { depth: 1, role: 1, entries: ['Before latest'] },
        { depth: 3, role: 2, entries: ['Before first'] },
    ], 1);
    assert.deepEqual(inserted.map(value => value.content), ['Rules', 'Before first', 'First', 'Reply',
        'Before latest', 'Latest', 'After latest']);
    assert.deepEqual(messages.map(value => value.content), ['Rules', 'First', 'Reply', 'Latest']);
    assert.throws(() => insertWorldInfoDepth(messages, [{ depth: 1, role: 5, entries: ['bad'] }], 1),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => insertWorldInfoDepth(messages, [{ depth: 1, role: '0', entries: ['lost'] }], 1),
        { code: 'ROLEPLAY_INVALID' });
});

test('saved card examples sit between before/after lore examples and ahead of protected history', () => {
    const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Original' }];
    const inserted = insertWorldInfoExamples(messages, [
        { position: 0, content: 'User: First\nNova: Before' },
        { position: 1, content: 'User: Last\nNova: After' },
    ], '<START>\nUser: Card\nNova: Sample', 1, 'User', 'Nova');
    assert.deepEqual(inserted.map(value => value.content), ['Rules', 'First', 'Before', 'Card', 'Sample',
        'Last', 'After', 'Original']);
    assert.deepEqual(inserted.slice(1, -1).map(value => value.name), ['example_user', 'example_assistant',
        'example_user', 'example_assistant', 'example_user', 'example_assistant']);
    assert.deepEqual(messages.map(value => value.content), ['Rules', 'Original']);
    assert.throws(() => insertWorldInfoExamples(messages, [{ position: 0, content: 'Hi' }], '', 3, 'User', 'Nova'),
        { code: 'ROLEPLAY_INVALID' });
});

test('depth placement refuses unhandled saved attachments and a fabricated empty history', t => {
    const f = fixture(t);
    assert.throws(() => assertWorldInfoDepthHistory(f.records, [{ role: 'user', content: 'Original' }], 0),
        { code: 'ROLEPLAY_INVALID' });
    f.records[1].extra = {};
    assert.throws(() => assertWorldInfoDepthHistory(f.records, [{ role: 'system', content: 'Forged' }], 1),
        { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('saved text files enter a bound prompt and changed files refuse before provider dispatch', async t => {
    const f = fixture(t);
    f.records[1].extra = { files: [{ url: '/user/files/note.txt', name: 'note.txt' }] };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.files = path.join(f.scope.directories.root, 'files');
    fs.mkdirSync(f.scope.directories.files);
    const attachment = path.join(f.scope.directories.files, 'note.txt');
    fs.writeFileSync(attachment, 'The saved note');
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    assert.equal(worldInfo.chat[1], 'User: The saved note\n\nOriginal');
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { attachments: worldInfo.attachments }).map(message => message.content),
        ['The saved note\n\nOriginal', 'Answer']);
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-text-file', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    fs.writeFileSync(attachment, 'Replaced note');
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw Error('Provider called'); } }),
        { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fs.writeFileSync(attachment, 'The saved note');
    await assert.rejects(runRoleplayReplyJob(context, { generate: async ({ beforeDispatch }) => {
        fs.writeFileSync(attachment, 'Changed after prompt preparation');
        beforeDispatch();
    } }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fs.writeFileSync(attachment, 'The saved note');
    await runRoleplayReplyJob(context, { generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['The saved note\n\nOriginal', 'Answer']);
        return { text: 'Reply with note' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Reply with note');
});

test('a bound text attachment refuses escaped and aliased account files', t => {
    for (const url of ['/user/files/%2e%2e%2fsource.txt', '/user/files/other%2fnote.txt',
        'https://outside.example/file.txt']) {
        const f = fixture(t);
        f.scope.directories.files = path.join(f.scope.directories.root, 'files');
        fs.mkdirSync(f.scope.directories.files);
        const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
        f.records[1].extra = { files: [{ url }] };
        fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
        assert.throws(() => captureRoleplayWorldInfo(f.scope, account, f.source(),
            { avatar: 'Nova.png', maxContext: 200 }), { code: 'ROLEPLAY_INVALID' });
    }
    const f = fixture(t);
    f.scope.directories.files = path.join(f.scope.directories.root, 'files');
    fs.mkdirSync(f.scope.directories.files);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    f.records[1].extra = { files: [{ url: '/user/files/alias.txt' }] };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.symlinkSync(f.filename, path.join(f.scope.directories.files, 'alias.txt'));
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account,
        captureRoleplaySource(f.scope, { locator: f.locator }), { avatar: 'Nova.png', maxContext: 200 }),
    { code: 'ROLEPLAY_STORE_DAMAGED' });
});

test('a saved account image reaches only a bound vision prompt and changed bytes refuse dispatch', async t => {
    const f = fixture(t);
    f.records[1].extra = { media: [{ url: '/user/images/Nova/one.png', type: 'image' }], inline_image: true };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, png);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 300 });
    const expected = { role: 'user', content: [{ type: 'text', text: 'Original' }, { type: 'image_url',
        image_url: { url: `data:image/png;base64,${png.toString('base64')}`, detail: 'auto' } }] };
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { images: worldInfo.images })[0], expected);
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'bound-image', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    const vision = { source: 'custom', active: { ...blankChatControls, media_inlining: true, inline_image_quality: 'auto' } };
    fs.writeFileSync(imagePath, Buffer.concat([png, Buffer.from('changed')]));
    await assert.rejects(runRoleplayReplyJob(context, { promptBackend: () => vision,
        generate: () => { throw Error('Provider called'); } }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fs.writeFileSync(imagePath, png);
    // GEN-S01: the refusal carries the image code and its imageIssue, so the page can offer the choice (the job keeps the code).
    await assert.rejects(runRoleplayReplyJob(context, { promptBackend: () => ({ ...vision,
        active: { media_inlining: false } }), generate: () => { throw Error('Provider called'); } }),
    { code: 'ROLEPLAY_IMAGE_INPUT', status: 409, message: connectionCannotReceiveImages,
        imageIssue: { reason: 'vision-unavailable', index: 0, mediaIndex: -1, actions: ['review', 'display-only', 'caption'] } });
    await assert.rejects(runRoleplayReplyJob(context, { promptBackend: () => vision,
        generate: async ({ beforeDispatch }) => { fs.writeFileSync(imagePath, Buffer.concat([png, Buffer.from('changed')])); beforeDispatch(); } }),
    { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fs.writeFileSync(imagePath, png);
    await runRoleplayReplyJob(context, { promptBackend: () => vision, generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages, [expected, { role: 'assistant', content: 'Answer' }]);
        return { text: 'Image reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Image reply');
});

// The job runner keeps only { message, code, status } of a failed reply, so the page learns that a failure is about an image from the code alone.
// tests/neconyan-roleplay-workflows.test.js feeds the page this same stored shape.
test('a reply job refused for a connection that cannot receive images keeps the image code, and other invalid failures keep theirs', async t => {
    const f = fixture(t);
    f.records[1].extra = { media: [{ url: '/user/images/Nova/one.png', type: 'image' }], inline_image: true };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, png);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 300 });
    let backend;
    registerHandler('roleplay.reply', context => runRoleplayReplyJob(context, { promptBackend: () => backend,
        generate: () => { throw Error('Provider called'); } }));
    setDirectoriesResolver(() => f.scope.directories);
    const storedFailure = async operationKey => {
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey, effect: 'append', source,
            request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
                maxTokens: 20, characterName: 'Nova', worldInfo } });
        releaseJob(f.scope.directories, jobId);
        await runJobNow(getJob(f.scope.directories, jobId));
        const saved = getJob(f.scope.directories, jobId);
        assert.equal(saved.state, 'failed');
        return saved.error;
    };
    backend = { source: 'custom', active: { ...blankChatControls, media_inlining: false } };
    assert.deepEqual(await storedFailure('no-vision'), { message: connectionCannotReceiveImages, code: 'ROLEPLAY_IMAGE_INPUT', status: 409 });
    // Any other invalid reply keeps the ordinary code, which the page shows as 'Reply failed'.
    backend = { source: 'custom', active: { ...blankChatControls, media_inlining: true, inline_image_quality: 'sharp' } };
    assert.deepEqual(await storedFailure('bad-detail'), { message: 'The saved image detail setting is invalid.', code: 'ROLEPLAY_INVALID', status: 409 });
});

test('a bound image refuses unsafe paths and links before a provider call', t => {
    for (const url of ['/user/images/%2e%2e/one.png', 'https://other.example/one.png',
        '/user/images/Nova/%2e%2e%2fone.png']) {
        const f = fixture(t);
        f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
        f.records[1].extra = { media: [{ url, type: 'image' }] };
        fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
        assert.throws(() => captureRoleplayWorldInfo(f.scope,
            { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
            { avatar: 'Nova.png', maxContext: 300 }), { code: 'ROLEPLAY_INVALID' });
    }
    const f = fixture(t);
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.symlinkSync(f.filename, imagePath);
    f.records[1].extra = { media: [{ url: '/user/images/Nova/one.png', type: 'image' }] };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    assert.throws(() => captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Nova.png', maxContext: 300 }), { code: 'ROLEPLAY_STORE_DAMAGED' });
});

test('a bound account image reaches the native Custom request with image budget reserved', async t => {
    const f = fixture(t);
    f.records[1].extra = { media: [{ url: '/user/images/Nova/one.png', type: 'image' }] };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, png);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ _settingsRevision: 1,
        main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'vision-fixture' },
        oai_settings: { ...blankChatControls, chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000',
            custom_model: 'vision-fixture', media_inlining: true, inline_image_quality: 'low', openai_max_context: 256 },
        power_user: { custom_stopping_strings: '[]' },
    }));
    const binding = captureGenerationBinding(f.scope.directories, { kind: 'active' }, { settingsRevision: 1 });
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 220 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'native-bound-image', effect: 'append', source,
        request: { binding, serverPrompt: true, messages: [], maxTokens: 24, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    let calls = 0;
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runReply(context, { contextLimit: undefined,
        generate: options => runChatProfile({ ...options, fetch: async (_url, request) => {
            // A Custom job first reads the endpoint's model list, which carries no prompt. Only chat requests count here.
            if (!request?.body) return new Response('{}', { status: 404 });
            calls++;
            const body = JSON.parse(request.body);
            assert.deepEqual(body.messages[0].content, [{ type: 'text', text: 'Original' }, { type: 'image_url',
                image_url: { url: `data:image/png;base64,${png.toString('base64')}`, detail: 'low' } }]);
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Saw the image' } }] }));
        } }),
    });
    assert.equal(calls, 1);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Saw the image');
});

for (const [group, allowed] of [[false, 'Elsewhere.png'], [false, 'Nova.png'], [true, 'Nova.png']]) {
    test(`native ${group ? 'group' : 'solo'} output uses captured character scope with ${allowed} transformations allowed`, async t => {
        const f = fixture(t, group);
        f.records[1].extra = {};
        fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
        fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
            name: 'Nova', description: 'Original', data: { extensions: { regex_scripts: [
                { findRegex: '/raw/g', replaceString: 'scoped', placement: [2], markdownOnly: false },
            ] } },
        })));
        fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ _settingsRevision: 1,
            main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
            oai_settings: { ...blankChatControls, chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000',
                custom_model: 'fixture', openai_max_context: 4096 },
            power_user: { custom_stopping_strings: '[]' },
            extension_settings: { character_allowed_regex: [allowed] },
        }));
        const binding = captureGenerationBinding(f.scope.directories, { kind: 'active' }, { settingsRevision: 1 });
        const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
        const source = f.source();
        const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 4000, serverPrompt: true });
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'native-character-regex', effect: 'append', source,
            request: { binding, serverPrompt: true, messages: [], maxTokens: 24, characterName: 'Nova', worldInfo } });
        releaseJob(f.scope.directories, jobId);
        let calls = 0;
        await runReply({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
            owner: f.scope.owner, signal: new AbortController().signal }, {
            generate: options => {
                assert.equal(options.macroEnvironment.extra.characterAvatar, 'Nova.png');
                assert.equal(options.macroEnvironment.extra.character.extensions.regex_scripts.length, 1);
                return runChatProfile({ ...options, fetch: async () => {
                    calls++;
                    return new Response(JSON.stringify({ choices: [{ message: { content: 'raw output' } }] }));
                } });
            },
        });
        assert.equal(calls, 1);
        assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, allowed === 'Nova.png' ? 'scoped output' : 'raw output');
    });
}

test('gallery selection skips unselected images and reserves image tokens before provider work', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records[2].extra = { media_display: 'gallery', media_index: 1, media: [
        { url: '/user/images/Nova/missing.png', type: 'image' },
        { url: '/user/images/Nova/one.png', type: 'image' },
    ] };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, png);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 70 });
    assert.equal(worldInfo.images.length, 1);
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'gallery-budget', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
            messages: [], maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    await assert.rejects(runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        contextLimit: () => 100,
        promptBackend: () => ({ source: 'custom', active: { media_inlining: true, inline_image_quality: 'low' } }),
        generate: () => { throw Error('Provider called'); },
    }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
});

test('saved display metadata does not block a protected text history', t => {
    const f = fixture(t);
    f.records[1].extra = { isSmallSys: false, token_count: 12 };
    f.records[2].extra = { token_count: 7 };
    assert.deepEqual(buildRoleplaySavedHistory(f.records), [
        { role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' },
    ]);
    f.records[2].extra.reasoning = 'A hidden thought';
    assert.deepEqual(buildRoleplaySavedHistory(f.records), [
        { role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' },
    ]);
    assert.throws(() => buildRoleplaySavedHistory(f.records, { reasoningInPrompt: true }), { code: 'ROLEPLAY_INVALID' });
    f.records[2].extra.reasoning_signature = 'model-bound signature';
    assert.throws(() => buildRoleplaySavedHistory(f.records), { code: 'ROLEPLAY_INVALID' });
});

test('saved reasoning is added from newest to oldest only within the saved prompt limit', t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records[2].extra = { reasoning: 'First thought' };
    f.records.push({ name: 'Nova', is_user: false, mes: 'Later', extra: { reasoning: 'Latest thought' } });
    const options = { reasoningInPrompt: true, reasoning: {
        prefix: '<think>', suffix: '</think>', separator: '\n', max_additions: 1,
    } };
    const messages = buildRoleplaySavedHistory(f.records, options);
    assert.deepEqual(messages.map(message => message.content), ['Original', 'Answer', '<think>Latest thought</think>\nLater']);
    assert.doesNotThrow(() => assertWorldInfoDepthHistory(f.records, messages, 0, options));
    f.records.at(-1).name = 'Another character';
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { ...options, characterName: 'Nova', group: true,
        userName: 'User', namesBehavior: 0 }).map(message => message.content),
    ['Original', 'Nova: <think>First thought</think>\nAnswer', 'Another character: Later']);
    f.records.at(-1).name = 'Nova';
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { ...options, reasoning: { ...options.reasoning, max_additions: 0 } })
        .map(message => message.content), ['Original', 'Answer', 'Later']);
    assert.throws(() => buildRoleplaySavedHistory(f.records, { ...options,
        reasoning: { ...options.reasoning, prefix: '{{unsafe}}' } }), { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => buildRoleplaySavedHistory(f.records, { ...options,
        regex: [{ placement: [6], findRegex: 'thought', replaceString: 'idea', promptOnly: true }] }),
    { code: 'ROLEPLAY_INVALID' });
});

test('a server-owned next turn formats saved reasoning when enabled', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records[2].extra = { reasoning: 'Private thought' };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { reasoning: { add_to_prompts: true, max_additions: 1,
            prefix: '<think>', suffix: '</think>', separator: '\n' } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova',
        worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 }) };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'enabled-prompt-reasoning', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Original', '<think>Private thought</think>\nAnswer']);
        return { text: 'Next reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Next reply');
});

test('server-owned prompts derive history from the protected chat and reject browser-prepared text', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Character: {{description}}', story_string_position: 0 } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
        maxTokens: 32, userName: 'User', characterName: 'Nova', worldInfo };
    const prepare = (operationKey, input) => {
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey, effect: 'append', source, request: input });
        releaseJob(f.scope.directories, jobId);
        return { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
            owner: f.scope.owner, signal: new AbortController().signal };
    };
    const forged = prepare('server-prompt-forged', { ...request, messages: [{ role: 'user', content: 'Forged' }] });
    await assert.rejects(runRoleplayReplyJob(forged, { generate: () => { throw Error('Provider called'); } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.deepEqual(buildRoleplaySavedHistory(readRoleplayChat(f.scope, f.locator).records), [
        { role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' },
    ]);
    const accepted = prepare('server-prompt-bound', request);
    await runRoleplayReplyJob(accepted, { generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Original', 'Answer']);
        return { text: 'Bound reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Bound reply');
});

test('completed saved tool calls preserve their calls and results in bound Custom prompts', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records.splice(2, 0, { name: 'System', is_system: true, is_user: false, mes: 'Tool calls',
        extra: { isSmallSys: true, api: 'custom', model: 'tool-model', tool_invocations: [
            { id: 'call-1', name: 'lookup', parameters: '{"term":"sea"}', result: 'Calm seas' },
            { id: 'call-2', name: 'weather', parameters: '{}', result: 'Clear' },
        ] } });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 300 });
    const material = { backend: 'chat', source: 'custom', profile: { model: 'tool-model' },
        active: { ...blankChatControls, function_calling: true, custom_prompt_post_processing: '' } };
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' }), [
        { role: 'user', content: 'Original' },
        { role: 'assistant', tool_calls: [
            { id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{"term":"sea"}' } },
            { id: 'call-2', type: 'function', function: { name: 'weather', arguments: '{}' } },
        ] },
        { role: 'tool', tool_call_id: 'call-1', content: 'Calm seas' },
        { role: 'tool', tool_call_id: 'call-2', content: 'Clear' },
        { role: 'assistant', content: 'Answer' },
    ]);
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-tool-history', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { promptBackend: () => ({ ...material,
        active: { function_calling: false } }), generate: () => { throw Error('Provider called'); } }),
    { code: 'ROLEPLAY_INVALID' });
    await runRoleplayReplyJob(context, { promptBackend: () => ({ ...material, profile: { model: 'different-model' } }), generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
        assert.equal(messages[1].tool_calls[0].function.name, 'lookup');
        assert.equal(messages[3].tool_call_id, 'call-2');
        return { text: 'New reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'New reply');
});

test('saved browser image tool history with an empty reasoning marker keeps its picture and calls', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records.splice(2, 0,
        { name: 'Nova', is_user: false, is_system: false, send_date: '2026-01-01T00:00:00.000Z', mes: 'Generated image',
            extra: { media: [{ url: '/user/images/Nova/one.png', type: 'image', title: 'Harbour sketch', source: 'generated' }],
                media_display: 'gallery', media_index: 0, inline_image: true } },
        { name: 'System', is_system: true, is_user: false, mes: 'Tool calls',
            extra: { isSmallSys: true, api: 'custom', model: 'tool-model', reasoning: '', tool_invocations: [
                { id: 'call-picture', name: 'generate_image', parameters: '{"prompt":"harbour"}',
                    result: 'The picture is now shown in the chat with this reply.' },
            ] } });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.userImages = path.join(f.scope.directories.root, 'user', 'images');
    const imagePath = path.join(f.scope.directories.userImages, 'Nova', 'one.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, png);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 400 });
    const historyOptions = { images: worldInfo.images, toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' };
    const history = buildRoleplaySavedHistory(f.records, historyOptions);
    assert.equal(history[0].content, 'Original');
    assert.equal(history[1].content[0].text, 'Generated image');
    assert.equal(history[1].content[1].image_url.url, `data:image/png;base64,${png.toString('base64')}`);
    assert.equal(history[2].tool_calls[0].function.name, 'generate_image');
    assert.equal(history[3].tool_call_id, 'call-picture');
    assert.equal(history[4].content, 'Answer');
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-image-tool-history', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const material = { backend: 'chat', source: 'custom', profile: { model: 'tool-model' },
        active: { ...blankChatControls, function_calling: true, media_inlining: true } };
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { promptBackend: () => ({ ...material,
        active: { ...material.active, function_calling: false } }), generate: () => { throw Error('Provider called'); } }),
    { code: 'ROLEPLAY_INVALID' });
    await runRoleplayReplyJob(context, { promptBackend: () => material, generate: async ({ messages, beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'assistant', 'tool', 'assistant']);
        assert.equal(messages[0].content, 'Original');
        assert.equal(messages[1].content[1].type, 'image_url');
        assert.equal(messages[2].tool_calls[0].function.name, 'generate_image');
        assert.equal(messages[3].content, 'The picture is now shown in the chat with this reply.');
        return { text: 'New reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'New reply');
});

test('saved tool history refuses malformed or unsigned calls before provider work', t => {
    const f = fixture(t);
    f.records[1].extra = {};
    const tool = { name: 'System', is_system: true, is_user: false, mes: 'Tool calls',
        extra: { isSmallSys: true, api: 'custom', model: 'tool-model', tool_invocations: [
            { id: 'call-1', name: 'lookup', parameters: '{}', result: 'safe', signature: 'signed' },
        ] } };
    f.records.splice(2, 0, tool);
    assert.throws(() => buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' }),
        { code: 'ROLEPLAY_INVALID' });
    delete tool.extra.tool_invocations[0].signature;
    tool.extra.tool_invocations[0].id = '__proto__';
    assert.deepEqual(buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' })[2].tool_call_id,
        '__proto__');
    tool.extra.tool_invocations.push({ ...tool.extra.tool_invocations[0] });
    assert.throws(() => buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' }),
        { code: 'ROLEPLAY_INVALID' });
    tool.extra.tool_invocations.pop();
    tool.extra.reasoning = { hidden: true };
    assert.throws(() => buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' }),
        { code: 'ROLEPLAY_INVALID' });
    tool.extra.reasoning = '';
    tool.extra.extra_field = true;
    assert.throws(() => buildRoleplaySavedHistory(f.records, { toolHistory: true, toolSource: 'custom', toolModel: 'tool-model' }),
        { code: 'ROLEPLAY_INVALID' });
});

test('context trimming keeps a saved tool call together with every result', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records[1].mes = 'Old context '.repeat(80);
    f.records.splice(2, 0, { name: 'System', is_system: true, is_user: false, mes: 'Tool calls',
        extra: { isSmallSys: true, api: 'custom', model: 'tool-model', tool_invocations: [
            { id: 'call-1', name: 'lookup', parameters: '{}', result: 'Calm seas' },
        ] } });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 120 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'trim-tool-history', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { contextLimit: () => 140,
        promptBackend: () => ({ backend: 'chat', source: 'custom', profile: { model: 'tool-model' },
            active: { ...blankChatControls, function_calling: true, custom_prompt_post_processing: '' } }),
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(item => item.role), ['assistant', 'tool', 'assistant']);
            assert.equal(messages[0].tool_calls[0].id, messages[1].tool_call_id);
            return { text: 'Reply' };
        },
    });
});

test('the native Custom request receives saved tool calls and their linked results', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    f.records.splice(2, 0, { name: 'System', is_system: true, is_user: false, mes: 'Tool calls',
        extra: { isSmallSys: true, api: 'custom', model: 'tool-model', tool_invocations: [
            { id: 'call-1', name: 'lookup', parameters: '{}', result: 'Calm seas' },
        ] } });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ _settingsRevision: 1,
        main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'tool-model' },
        oai_settings: { ...blankChatControls, chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000',
            custom_model: 'tool-model', function_calling: true, openai_max_context: 512 },
        power_user: { custom_stopping_strings: '[]' },
    }));
    const binding = captureGenerationBinding(f.scope.directories, { kind: 'active' }, { settingsRevision: 1 });
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 400 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'native-tool-history', effect: 'append', source,
        request: { binding, serverPrompt: true, messages: [], maxTokens: 24, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    let calls = 0;
    await runReply({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { contextLimit: undefined,
        generate: options => runChatProfile({ ...options, fetch: async (_url, request) => {
            calls++;
            const { messages } = JSON.parse(request.body);
            assert.deepEqual(messages.map(item => item.role), ['user', 'assistant', 'tool', 'assistant']);
            assert.deepEqual(messages[1].tool_calls, [{ id: 'call-1', type: 'function',
                function: { name: 'lookup', arguments: '{}' } }]);
            assert.equal(messages[2].tool_call_id, 'call-1');
            assert.equal(messages[2].content, 'Calm seas');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Safe return' } }] }));
        } }),
    });
    assert.equal(calls, 1);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Safe return');
});

test('server-owned prompts refuse unsupported saved media before paying a provider', async t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'server-prompt-media', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    await assert.rejects(runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId),
        directories: f.scope.directories, owner: f.scope.owner, signal: new AbortController().signal },
    { generate: () => { throw Error('Provider called'); } }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
});

test('server-owned prompts use protected history when no story template is saved', async t => {
    const f = fixture(t);
    f.records[1].extra = { isSmallSys: false, token_count: 12 };
    f.records[2].extra = { token_count: 7 };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova',
        worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 }) };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'plain-server-history', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            assert.deepEqual(messages, [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }]);
            return { text: 'Bound reply' };
        },
    });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Bound reply');
});

test('a saved reply with disabled prompt reasoning can be used on the next server-owned turn', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Character: {{description}}', story_string_position: 0 },
            reasoning: { add_to_prompts: false } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const context = (key, source) => {
        const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
            messages: [], maxTokens: 20, characterName: 'Nova',
            worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 }) };
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: key, effect: 'append', source, request });
        releaseJob(f.scope.directories, jobId);
        return { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
            owner: f.scope.owner, signal: new AbortController().signal };
    };
    await runRoleplayReplyJob(context('first-reasoning', captureRoleplaySource(f.scope, { locator: f.locator })), {
        generate: async ({ beforeDispatch }) => { beforeDispatch(); return { text: 'First reply', response: { thinking: 'Private note' } }; },
    });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).extra.reasoning, 'Private note');
    await runRoleplayReplyJob(context('second-reasoning', captureRoleplaySource(f.scope, { locator: f.locator })), {
        generate: async ({ beforeDispatch, messages }) => {
            beforeDispatch();
            assert.deepEqual(messages.map(item => item.content), ['Original', 'Answer', 'First reply']);
            return { text: 'Second reply' };
        },
    });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Second reply');
});

test('a fresh protected chat uses its saved story and refuses an empty prompt', async t => {
    const f = fixture(t);
    f.records.splice(1);
    fs.writeFileSync(f.filename, JSON.stringify(f.records[0]));
    assert.deepEqual(buildRoleplaySavedHistory(readRoleplayChat(f.scope, f.locator).records), []);
    const settingsFile = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({
        power_user: { context: { story_string: 'Character: {{description}}', story_string_position: 0 } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova',
        worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 }) };
    const prepare = (key, input) => {
        const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: key, effect: 'append', source, request: input });
        releaseJob(f.scope.directories, jobId);
        return { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
            owner: f.scope.owner, signal: new AbortController().signal };
    };
    fs.writeFileSync(settingsFile, '{}');
    const blank = prepare('empty-server-prompt', { ...request,
        worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 }) });
    await assert.rejects(runRoleplayReplyJob(blank, { promptBackend: () => ({ backend: 'text' }),
        generate: () => { throw Error('Provider called'); } }),
    { code: 'ROLEPLAY_INVALID' });
    fs.writeFileSync(settingsFile, JSON.stringify({
        power_user: { context: { story_string: 'Character: {{description}}', story_string_position: 0 } },
    }));
    const context = prepare('fresh-server-prompt', request);
    await runRoleplayReplyJob(context, { promptBackend: () => ({ backend: 'text' }), generate: async ({ preparedText, beforeDispatch }) => {
        beforeDispatch();
        assert.equal(preparedText, 'Character: Original\n');
        return { text: 'First reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'First reply');
});

test('server-owned prompts trim old saved history and rebuild lore depth within the bound context', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    for (let index = 0; index < 24; index++) {
        f.records.push({ name: 'User', is_user: true, mes: `Old message ${index} with repeated words to fill the prompt.` });
    }
    f.records.push({ name: 'Nova', is_user: false, mes: 'Most recent answer' });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Most recent', 'Saved depth lore', { position: 4, depth: 0 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Character: {{description}}', story_string_position: 0 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true,
        messages: [], maxTokens: 20, characterName: 'Nova', userName: 'User',
        worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 80 }) };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'trim-saved-history', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { contextLimit: () => 100, promptBackend: () => ({ backend: 'text' }), generate: async ({ messages, preparedText, beforeDispatch }) => {
        beforeDispatch();
        assert.ok(preparedText.startsWith('Character: Original\n'));
        assert.ok(preparedText.endsWith('Nova: Most recent answer\nSaved depth lore'));
        assert.equal(messages.at(-1).content, 'Most recent answer');
        assert.ok(messages.length < f.records.length);
        assert.ok(!messages.some(message => message.content.startsWith('Old message 0')));
        return { text: 'Bound reply' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Bound reply');
});

test('server selection recurses on saved text and places entries with a bounded budget', async () => {
    const result = await scan([entry(1, 'cat', 'The moon is bright'), entry(2, 'moon', 'A gate opens')]);
    assert.deepEqual(result.activated.map(value => value.uid), [1, 2]);
    assert.equal(result.worldInfoBefore, 'A gate opens\nThe moon is bright');
    assert.equal(result.iterations, 3);
});

test('saved World Info hook records retain every pass and the final activation', async () => {
    const entries = [entry(1, 'cat', 'The moon is bright'), entry(2, 'moon', 'A gate opens')];
    const result = await scan(entries, { onScan: hook => { if (hook.state.loopCount === 2) hook.state.next = 0; } });
    assert.equal(result.hookEvents.entriesLoaded, undefined);
    assert.deepEqual(result.hookEvents.scanPasses.map(pass => [pass.state.current, pass.state.next,
        pass.successful.map(value => value.uid), pass.activated.map(value => value.uid)]), [
        [1, 2, [1], [1]], [2, 0, [2], [1, 2]],
    ]);
    assert.deepEqual(result.hookEvents.activated, result.activated);
    assert.equal(result.hookEvents.scanPasses[1].drawCount, result.draws.length);
});

test('a scan hook cannot forge pass identity or exceed the bounded saved hook record', async () => {
    await assert.rejects(scan([entry(1, 'cat', 'Selected')], { onScan: hook => { hook.state.loopCount = 99; } }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Selected')], { onScan: hook => { hook.state.current = 99; } }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Selected')], { onScan: hook => { hook.new.all.length = 0; } }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Selected')], { onScan: hook => { hook.new.successful.length = 0; } }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Selected', { comment: 'x'.repeat(2 * 1024 * 1024) })]),
        { code: 'ROLEPLAY_INVALID' });
});

test('a bound job saves immutable scan passes and activation before any paid call, then reuses them', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'The moon is bright', { world: undefined, hash: undefined }),
        2: entry(2, 'moon', 'A gate opens', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-world-info-hooks', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, maxTokens: 32, characterName: 'Nova',
            messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }], historyStart: 0,
            worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 }) } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let scans = 0;
    const options = { worldInfoHooks: { onScan: () => { scans++; } }, generate: () => {
        throw Error('Provider unavailable');
    } };
    await assert.rejects(runRoleplayReplyJob(context, options), /Provider unavailable/);
    const saved = readArtifact(f.scope.directories, jobId, 'roleplay-world-info');
    assert.equal(saved.hookEvents.entriesLoaded.bookHashes.Town.length, 64);
    assert.deepEqual(saved.hookEvents.scanPasses[0].successful.map(value => value.uid), [1]);
    assert.deepEqual(saved.hookEvents.activated.map(value => value.uid), [1, 2]);
    const once = scans;
    await runRoleplayReplyJob(context, { ...options, generate: async ({ beforeDispatch }) => {
        beforeDispatch();
        assert.deepEqual(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), saved);
        return { text: 'Reply' };
    } });
    assert.equal(scans, once);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Reply');
});

test('a saved scan without a complete hook record cannot dispatch paid work', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: { uid: 1, key: ['Original'], content: 'The harbour is safe.', position: 0, probability: 100 },
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'damaged-hook-record', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, maxTokens: 32, characterName: 'Nova',
            messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }], historyStart: 0,
            worldInfo: captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 }) } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let called = false;
    const saved = await prepareRoleplayWorldInfo(f.scope, context.job.intent.request.worldInfo);
    let rescanned = 0;
    writeArtifact(f.scope.directories, jobId, 'roleplay-world-info', null);
    await assert.rejects(runRoleplayReplyJob(context, { worldInfoHooks: { onScan: () => { rescanned++; } },
        generate: () => { called = true; } }), { code: 'ROLEPLAY_RECOVERY_REQUIRED' });
    assert.equal(rescanned, 0);
    assert.equal(called, false);
    writeArtifact(f.scope.directories, jobId, 'roleplay-world-info', { ...saved, hookEvents: null });
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { called = true; } }),
        { code: 'ROLEPLAY_RECOVERY_REQUIRED' });
    assert.equal(called, false);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
    saved.hookEvents.scanPasses[0].drawCount = saved.draws.length + 1;
    writeArtifact(f.scope.directories, jobId, 'roleplay-world-info', saved);
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { called = true; } }),
        { code: 'ROLEPLAY_RECOVERY_REQUIRED' });
    assert.equal(called, false);
    saved.hookEvents.scanPasses[0].drawCount = saved.draws.length;
    saved.hookEvents.scanPasses[0].successful = [];
    writeArtifact(f.scope.directories, jobId, 'roleplay-world-info', saved);
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { called = true; } }),
        { code: 'ROLEPLAY_RECOVERY_REQUIRED' });
    assert.equal(called, false);
});

test('an activated automation is identified before a bound provider can run', async () => {
    const result = await scan([entry(1, 'cat', 'Execute this', { automationId: 'quick-reply-1' })]);
    assert.equal(result.activated[0].automationId, 'quick-reply-1');
});

test('probability, group choices and timed cooldowns use repeatable draws', async () => {
    const entries = [entry(1, 'cat', 'First', { group: 'one', groupWeight: 1, probability: 50 }),
        entry(2, 'cat', 'Second', { group: 'one', groupWeight: 3, cooldown: 3 })];
    const options = { random: () => 0.75, metadata: { timedWorldInfo: { sticky: {}, cooldown: {} } } };
    const selected = await scan(entries, options);
    assert.deepEqual(selected.activated.map(value => value.uid), [2]);
    assert.deepEqual(await scan(entries, options), selected);
    const blocked = await scan(entries, { ...options, random: () => 0.2, metadata: { timedWorldInfo: { sticky: {}, cooldown: {
        'Town.2': { hash: 2, start: 1, end: 4, protected: true },
    } } } });
    assert.deepEqual(blocked.activated.map(value => value.uid), [1]);
    assert.equal(blocked.draws.length, 1);
});

test('group scoring counts secondary hits only for the browser positive selection logic', async () => {
    const first = entry(1, 'cat', 'Primary only', { group: 'choice', keysecondary: ['runs'], selectiveLogic: 2 });
    const second = entry(2, 'cat', 'Positive secondary', { group: 'choice', keysecondary: ['runs'], selectiveLogic: 0 });
    const result = await scan([first, second], { settings: { ...settings, world_info_use_group_scoring: true } });
    assert.deepEqual(result.activated.map(value => value.uid), [2]);
});

test('group scoring ignores blank secondary keys before comparing complete matches', async () => {
    const first = entry(1, 'cat', 'One', { group: 'choice', keysecondary: ['{{blank}}', 'runs'], selectiveLogic: 3 });
    const second = entry(2, 'cat', 'Two', { group: 'choice', keysecondary: ['runs'], selectiveLogic: 2 });
    const result = await scan([first, second], { settings: { ...settings, world_info_use_group_scoring: true },
        substitute: key => key === '{{blank}}' ? '' : key });
    assert.deepEqual(result.activated.map(value => value.uid), [1]);
});

test('group scoring gives no weight to an entry with only blank primary keys', async () => {
    const blank = entry(1, 'cat', 'Blank primary', { group: 'choice', key: ['{{blank}}'],
        keysecondary: ['runs'], selectiveLogic: 0, constant: true });
    const matching = entry(2, 'cat', 'Matching primary', { group: 'choice' });
    const result = await scan([blank, matching], { settings: { ...settings, world_info_use_group_scoring: true },
        substitute: key => key === '{{blank}}' ? '' : key });
    assert.deepEqual(result.activated.map(value => value.uid), [2]);
});

test('group scoring treats a malformed primary key list as no keys', async () => {
    const malformed = entry(1, 'cat', 'Malformed', { group: 'choice', key: 'cat', constant: true });
    const matching = entry(2, 'cat', 'Matching', { group: 'choice' });
    const result = await scan([malformed, matching], { settings: { ...settings, world_info_use_group_scoring: true } });
    assert.deepEqual(result.activated.map(value => value.uid), [2]);
});

test('a malformed trigger field does not act as a browser generation trigger filter', async () => {
    const result = await scan([entry(1, 'cat', 'Kept', { triggers: 'swipe' })], { global: { trigger: 'normal' } });
    assert.deepEqual(result.activated.map(value => value.uid), [1]);
});

test('the scan hook can change the next state and budget before any provider call', async () => {
    let calls = 0;
    const result = await scan([entry(1, 'cat', 'Present')], { onScan: async hook => {
        calls++;
        hook.state.next = 0;
    } });
    assert.equal(calls, 1);
    assert.equal(result.iterations, 1);
});

test('scan hooks and random choices cannot escape bounded saved decision states', async () => {
    await assert.rejects(scan([entry(1, 'cat', 'Present', { probability: 50 })], { random: () => NaN }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Present')], { onScan: hook => { hook.state.next = 99; } }),
        { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot expand its budget or recursive text beyond the saved context limit', async () => {
    const entries = [entry(1, 'cat', 'Present'), entry(2, 'Present', 'Long '.repeat(100))];
    await assert.rejects(scan(entries, { onScan: hook => { hook.budget.current = 10000; } }),
        { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entries[0]], { onScan: hook => { hook.activated.text = 'Unbudgeted '.repeat(100); } }),
        { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot replace its saved activation set with an unselected entry', async () => {
    const selected = entry(1, 'cat', 'Selected');
    const foreign = entry(2, 'cat', 'Unsaved');
    await assert.rejects(scan([selected], { onScan: hook => { hook.activated.entries.add(foreign); } }),
        { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot change an accepted entry after its token budget was checked', async () => {
    await assert.rejects(scan([entry(1, 'cat', 'Short')], { onScan: hook => {
        if (hook.new.successful.length) hook.new.successful[0].content = 'Unbudgeted '.repeat(100);
    } }), { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot invent a timed effect outside a recorded activation', async () => {
    await assert.rejects(scan([entry(1, 'cat', 'Short')], { onScan: hook => {
        hook.timedEffects.metadata.sticky['Town.1'] = { hash: 1, start: 2, end: 200, protected: true };
    } }), { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot bypass a saved cooldown during a later pass', async () => {
    const blocked = entry(2, 'cat', 'Blocked', { cooldown: 3 });
    await assert.rejects(scan([entry(1, 'cat', 'Selected'), blocked], {
        metadata: { timedWorldInfo: { cooldown: { 'Town.2': { hash: 2, start: 1, end: 4, protected: true } } } },
        onScan: hook => { hook.timedEffects.active.cooldown.clear(); },
    }), { code: 'ROLEPLAY_INVALID' });
});

test('a scan hook cannot invent delayed recursion levels or move the saved level', async () => {
    const delayed = entry(2, 'cat', 'Later', { delayUntilRecursion: 2 });
    await assert.rejects(scan([entry(1, 'cat', 'Selected'), delayed], { onScan: hook => {
        hook.recursionDelay.availableLevels.push(999);
    } }), { code: 'ROLEPLAY_INVALID' });
    await assert.rejects(scan([entry(1, 'cat', 'Selected'), delayed], { onScan: hook => {
        hook.recursionDelay.currentLevel = 999;
    } }), { code: 'ROLEPLAY_INVALID' });
});

test('the account captures saved books and refuses a changed book before the provider runs', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    const filename = path.join(f.scope.directories.worlds, 'Town.json');
    const book = { entries: { 7: entry(7, 'Original', 'The harbour is safe', { world: undefined, hash: undefined }) } };
    fs.writeFileSync(filename, JSON.stringify(book));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_depth: 2, world_info_budget: 100,
            world_info_recursive: true },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope, { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch },
        f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(snapshot.bookHashes.Town.length, 64);
    const first = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.deepEqual(first.activated.map(value => value.uid), [7]);
    assert.equal(first.worldInfoBefore, 'The harbour is safe');
    assert.deepEqual(await prepareRoleplayWorldInfo(f.scope, snapshot), first);
    book.entries[7].content = 'Other harbour';
    fs.writeFileSync(filename, JSON.stringify(book));
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('dialogue colour counts saved while a reply streams keep the post-reply Agent check current', t => {
    const f = fixture(t);
    const file = path.join(f.scope.directories.root, 'settings.json');
    const write = colours => fs.writeFileSync(file, JSON.stringify({ _settingsRevision: 1,
        power_user: { auto_continue: { enabled: false } },
        extension_settings: { 'dialogue-colors': colours, other: { kept: true } } }));
    write({ sequence: 2, colorData: { nova: { colors: { nova: { dialogueCount: 1 } } } } });
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    write({ sequence: 4, colorData: { nova: { colors: { nova: { dialogueCount: 3 } } } } });
    assert.doesNotThrow(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot));
    fs.writeFileSync(file, JSON.stringify({ _settingsRevision: 2, power_user: { auto_continue: { enabled: true } },
        extension_settings: { 'dialogue-colors': {}, other: { kept: true } } }));
    assert.throws(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('a saved lore book cannot follow an alias or exchange its physical identity after admission', t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    const filename = path.join(f.scope.directories.worlds, 'Town.json');
    const contents = JSON.stringify({ entries: { 1: entry(1, 'Original', 'Bound lore') } });
    fs.writeFileSync(filename, contents);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    fs.renameSync(filename, `${filename}.old`);
    fs.writeFileSync(filename, contents);
    assert.throws(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fs.unlinkSync(filename);
    fs.symlinkSync(`${filename}.old`, filename);
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account, source,
        { avatar: 'Nova.png', maxContext: 100 }), { code: 'ROLEPLAY_SOURCE_DAMAGED' });
    fs.unlinkSync(`${filename}.old`);
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account, source,
        { avatar: 'Nova.png', maxContext: 100 }), { code: 'ROLEPLAY_SOURCE_DAMAGED' });
});

test('a book becoming available or unavailable cannot change an accepted reply', async t => {
    const f = fixture(t);
    const worlds = f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(worlds);
    const filename = path.join(worlds, 'Town.json');
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const capture = () => captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const withoutBook = capture();
    assert.deepEqual(withoutBook.names.global, []);
    assert.deepEqual(captureRoleplayWorldInfoForAgentScan(f.scope, withoutBook).names.global, []);

    fs.writeFileSync(filename, JSON.stringify({ entries: { 1: entry(1, 'Original', 'Restored lore') } }));
    assert.throws(() => assertRoleplayWorldInfoCurrent(f.scope, withoutBook), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.throws(() => captureRoleplayWorldInfoForAgentScan(f.scope, withoutBook), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    const withBook = capture();
    assert.equal((await prepareRoleplayWorldInfo(f.scope, withBook)).worldInfoBefore, 'Restored lore');

    fs.writeFileSync(filename, '{');
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, withBook), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.deepEqual(capture().names.global, []);
});

test('lore macros cannot reach entries this card filters or excludes', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Shown', 'Shown lore', { comment: 'Shown', world: undefined, hash: undefined }),
        2: entry(2, 'Excluded', 'Excluded lore', { comment: 'Excluded', world: undefined, hash: undefined }),
        3: entry(3, 'Filtered', 'Filtered lore', { comment: 'Filtered', world: undefined, hash: undefined,
            characterFilter: { names: ['Nova'], isExclude: true, tags: [] } }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'], cardEntryExclusions: { version: 1,
            cards: [{ avatar: 'Nova.png', entries: [{ book: 'Town', uid: '2', title: 'Excluded' }] }] } } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 200 });
    assert.deepEqual(snapshot.worldInfoPolicy.excludedEntries, ['["Town","2"]']);
    const worldInfo = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.deepEqual(worldInfo.boundLore.map(item => item.title), ['Shown']);
    const { createRoleplayLoreMacros } = await import('../src/generation/roleplay-lore-macros.js');
    const macros = createRoleplayLoreMacros(worldInfo, snapshot);
    const call = (name, ...args) => macros[name].handler({ unnamedArgs: args, resolve: value => value });
    assert.equal(call('lore', 'Shown'), 'Shown lore');
    assert.equal(call('lore', 'Excluded'), '');
    assert.equal(call('lore', '2'), '');
    assert.equal(call('loreexists', 'Filtered'), 'false');
});

test('production lore activation macros read only this job’s saved selection, including on replay', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        7: entry(7, 'Original', 'The harbour is safe', { comment: 'Harbour', world: undefined, hash: undefined }),
        8: entry(8, 'Elsewhere', 'Inactive lore', { comment: 'Other', world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { experimental_macro_engine: true },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'production-lore-macros', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let calls = 0;
    const options = { generate: async ({ beforeDispatch, macroEnvironment }) => {
        beforeDispatch();
        assert.equal(macroEnvironment.evaluate('{{loreactive}}'), 'Harbour');
        assert.equal(macroEnvironment.evaluate('{{loreactive::;}}'), 'Harbour');
        assert.equal(macroEnvironment.evaluate('{{lorecount}}'), '1');
        assert.equal(macroEnvironment.evaluate('{{lorecount::bound}}'), '2');
        assert.equal(macroEnvironment.evaluate('{{lorebooks}}'), 'Town');
        assert.equal(macroEnvironment.evaluate('{{loreentries}}'), 'Harbour, Other');
        assert.equal(macroEnvironment.evaluate('{{loreentries::Town::;}}'), 'Harbour;Other');
        assert.equal(macroEnvironment.evaluate('{{loreentries::Missing}}'), '');
        assert.equal(macroEnvironment.evaluate('{{lore::Harbour}}'), 'The harbour is safe');
        assert.equal(macroEnvironment.evaluate('{{wi::7::Town}}'), 'The harbour is safe');
        assert.equal(macroEnvironment.evaluate('{{lorekeys::Harbour}}'), 'Original');
        assert.equal(macroEnvironment.evaluate('{{loreexists::Other}}'), 'true');
        assert.equal(macroEnvironment.evaluate('{{loreexists::Absent}}'), 'false');
        assert.equal(macroEnvironment.evaluate('{{lorefield::Harbour::content}}'), 'The harbour is safe');
        assert.equal(macroEnvironment.evaluate('{{lorefield::Harbour::uid}}'), '7');
        assert.equal(macroEnvironment.evaluate('{{lorefield::Harbour::__proto__}}'), '');
        assert.equal(macroEnvironment.evaluate('{{lorepick::Town}}'), 'Inactive lore');
        assert.equal(macroEnvironment.evaluate('{{loretokens}}'), String(Math.ceil('The harbour is safe'.length / 4)));
        assert.equal(macroEnvironment.evaluate('{{loretokens::bound}}'),
            String(Math.ceil('The harbour is safe\nInactive lore'.length / 4)));
        if (++calls === 1) throw Error('Provider unavailable');
        return { text: 'Saved reply' };
    } };
    await assert.rejects(runRoleplayReplyJob(context, options), /Provider unavailable/);
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info').activeLore[0].title, 'Harbour');
    await runRoleplayReplyJob(context, options);
    assert.equal(calls, 2);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Saved reply');
    const nextSource = captureRoleplaySource(f.scope, { locator: f.locator });
    const nextWorldInfo = captureRoleplayWorldInfo(f.scope, account, nextSource, { avatar: 'Nova.png', maxContext: 200 });
    const next = admitRoleplayJob(f.scope, account, { operationKey: 'next-lore-macros', effect: 'append', source: nextSource,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 32, characterName: 'Nova', worldInfo: nextWorldInfo } });
    releaseJob(f.scope.directories, next.jobId);
    await runRoleplayReplyJob({ ...context, job: getJob(f.scope.directories, next.jobId) }, {
        generate: async ({ beforeDispatch, macroEnvironment }) => {
            beforeDispatch();
            assert.equal(macroEnvironment.evaluate('{{loreactive}}'), '');
            assert.equal(macroEnvironment.evaluate('{{lorecount}}'), '0');
            assert.equal(macroEnvironment.evaluate('{{lorecount::bound}}'), '2');
            return { text: 'Next reply' };
        },
    });
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info').activeLore[0].title, 'Harbour');
});

test('disabled MacroEnhanced aliases cannot activate server lore macros', t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { experimental_macro_engine: true },
        extension_settings: { disabledExtensions: ['MacroEnhanced'] },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(snapshot.enhancedLoreMacros, false);
});

test('saved books and outlets named like object properties keep their own content', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, '__proto__.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Prototype lore', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['__proto__'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(Object.hasOwn(snapshot.bookHashes, '__proto__'), true);
    assert.equal((await prepareRoleplayWorldInfo(f.scope, snapshot)).worldInfoBefore, 'Prototype lore');
    const outlet = await scan([entry(2, 'cat', 'Outlet lore', { position: 7, outletName: 'constructor' })]);
    assert.deepEqual(outlet.outletEntries.constructor, ['Outlet lore']);
});

test('an entries-loaded hook cannot add a book entry outside the saved selection', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'cat', 'Allowed', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot, { onEntriesLoaded: lore => {
        lore.globalLore.push(entry(2, 'cat', 'Not in the saved book'));
    } }), { code: 'ROLEPLAY_INVALID' });
});

test('a scan refuses book edits made while an asynchronous hook is running', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    const filename = path.join(f.scope.directories.worlds, 'Town.json');
    const book = { entries: { 1: entry(1, 'Original', 'Saved lore', { world: undefined, hash: undefined }) } };
    fs.writeFileSync(filename, JSON.stringify(book));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot, { onScan: async () => {
        book.entries[1].content = 'Changed during hook';
        fs.writeFileSync(filename, JSON.stringify(book));
    } }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('a saved scan refuses changed settings or a reset before reading new account books', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {} }));
    const filename = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify({ world_info_settings: { world_info: { globalSelect: ['Town'] } } }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    fs.writeFileSync(filename, JSON.stringify({ world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_depth: 3 } }));
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    resetRoleplayAccount(f.scope, account, 'reset');
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_ACCOUNT_CHANGED' });
});

test('a settings change with no lorebooks reports reply settings rather than World Info', t => {
    const f = fixture(t);
    const filename = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify({ active_character: 'Nova.png' }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(Object.values(snapshot.names).flat(), []);
    fs.writeFileSync(filename, JSON.stringify({ active_character: 'Another.png' }));
    assert.throws(() => assertRoleplayWorldInfoCurrent(f.scope, snapshot), {
        code: 'ROLEPLAY_SOURCE_CHANGED', message: 'The saved reply settings changed after the request was accepted.',
    });
});

test('a fabricated scan input cannot replace saved chat or lore controls before dispatch', async t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    const fabricated = structuredClone(snapshot);
    fabricated.chat = ['Invented keyword'];
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, fabricated), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    fabricated.chat = snapshot.chat;
    fabricated.global.personaDescription = 'Invented persona';
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, fabricated), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('saved default name inclusion activates speaker keys before provider work', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'User:', 'The user speaks', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.ok(snapshot.chat.some(line => line.startsWith('User:')));
    const selected = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.equal(selected.worldInfoBefore, 'The user speaks');
});

test('ordinary hidden system messages do not trigger saved World Info', async t => {
    const f = fixture(t);
    f.records.push({ name: 'System', is_user: false, is_system: true, mes: 'Hidden keyword' });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Hidden keyword', 'Unexpected lore', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.ok(snapshot.chat.every(text => !text.includes('Hidden keyword')));
    assert.equal((await prepareRoleplayWorldInfo(f.scope, snapshot)).activated.length, 0);
});

test('a saved swipe trigger selects only swipe lore and remains bound to that effect', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Swipe lore', { world: undefined, hash: undefined, triggers: ['swipe'] }),
        2: entry(2, 'Original', 'Normal lore', { world: undefined, hash: undefined, triggers: ['normal'] }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const swipe = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100, trigger: 'swipe' });
    assert.equal((await prepareRoleplayWorldInfo(f.scope, swipe)).worldInfoBefore, 'Swipe lore');
    assert.equal((await prepareRoleplayWorldInfo(f.scope, captureRoleplayWorldInfo(f.scope, account, source,
        { avatar: 'Nova.png', maxContext: 100 }))).worldInfoBefore, 'Normal lore');
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account, source,
        { avatar: 'Nova.png', maxContext: 100, trigger: 'quiet' }), { code: 'ROLEPLAY_INVALID' });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, messages: [{ role: 'user', content: 'Original' }],
        maxTokens: 32, characterName: 'Nova', worldInfo: swipe };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'wrong-trigger', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw Error('Provider called'); } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), undefined);
});

test('a saved scan from another admitted trigger cannot replace this job’s lore', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Normal lore', { triggers: ['normal'] }),
        2: entry(2, 'Original', 'Swipe lore', { triggers: ['swipe'] }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const normal = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const swipe = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100, trigger: 'swipe' });
    const wrong = await prepareRoleplayWorldInfo(f.scope, swipe);
    assert.equal(wrong.worldInfoBefore, 'Swipe lore');
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'wrong-scan-artifact', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, maxTokens: 32, characterName: 'Nova',
            worldInfo: normal, historyStart: 0, messages: [{ role: 'user', content: 'Original' },
                { role: 'assistant', content: 'Answer' }] } });
    releaseJob(f.scope.directories, jobId);
    writeArtifact(f.scope.directories, jobId, 'roleplay-world-info', wrong);
    let calls = 0;
    await assert.rejects(runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        generate: async () => { calls++; return { text: 'Wrong lore' }; },
    }), { code: 'ROLEPLAY_RECOVERY_REQUIRED' });
    assert.equal(calls, 0);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
});

test('a caller cannot enlarge the saved lore context beyond the bound provider limit', async t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 40 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'oversized-lore-context', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, messages: [{ role: 'user', content: 'Original' }],
            maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let calls = 0;
    await assert.rejects(runRoleplayReplyJob(context, { contextLimit: () => 64,
        generate: () => { calls++; return { text: 'Unexpected reply' }; } }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(calls, 0);
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), undefined);
});

test('the response allowance is reserved before selecting any World Info', async t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 60 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'response-budget-lore', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, messages: [{ role: 'user', content: 'Original' }],
            maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    await assert.rejects(runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { contextLimit: () => 80,
        generate: () => { throw Error('Provider called'); } }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), undefined);
});

test('active provider context is checked without trusting the accepted lore limit', async t => {
    const f = fixture(t);
    const saved = { _settingsRevision: 1, main_api: 'kobold', max_context: 64,
        active_generation: { api: 'kobold' }, kai_settings: { api_server: 'http://127.0.0.1:6000', preset_settings: 'gui' } };
    const filename = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify(saved));
    const binding = captureGenerationBinding(f.scope.directories, { kind: 'active' }, { settingsRevision: 1 });
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'bound-provider-limit', effect: 'append', source,
        request: { binding, messages: [{ role: 'user', content: 'Original' }], maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    let calls = 0;
    await assert.rejects(runReply({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        generate: () => { calls++; return { text: 'Unexpected reply' }; },
    }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(calls, 0);
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), undefined);
});

test('saved World Info prompt transformations apply before the scan is saved', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'The old harbour', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
        extension_settings: { regex: [{ findRegex: '/old/g', replaceString: 'new', placement: [5],
            promptOnly: true, markdownOnly: false }] },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    const selected = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.equal(selected.worldInfoBefore, 'The new harbour');
});

test('a saved World Info transformation cannot expand lore beyond the context limit', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'short', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
        extension_settings: { regex: [{ findRegex: '/short/g', replaceString: 'long '.repeat(200), placement: [5],
            promptOnly: true, markdownOnly: false }] },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_INVALID' });
});

test('a macro-dependent World Info transformation refuses before dispatch', async t => {
    const f = fixture(t);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'The old harbour', { world: undefined, hash: undefined }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
        extension_settings: { regex: [{ findRegex: '/old/g', replaceString: '{{user}}', placement: [5],
            promptOnly: true, markdownOnly: false }] },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_INVALID' });
});

test('saved persona, card notes and character tags decide activation without browser state', async t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', creator_notes: 'The sentinel', data: { name: 'Nova', creator_notes: 'The sentinel',
            extensions: { depth_prompt: { prompt: 'The beacon' } } },
    })));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'The visitor', 'Persona lore', { matchPersonaDescription: true }),
        2: entry(2, 'The sentinel', 'Notes lore', { matchCreatorNotes: true }),
        3: entry(3, 'The beacon', 'Depth lore', { matchCharacterDepthPrompt: true }),
        4: entry(4, 'Original', 'Filtered lore', { characterFilter: { tags: ['absent'], isExclude: false } }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { persona_description: 'The visitor' },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const snapshot = captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(snapshot.global.personaDescription, 'The visitor');
    assert.equal(snapshot.global.creatorNotes, 'The sentinel');
    assert.equal(snapshot.global.characterDepthPrompt, 'The beacon');
    const result = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.deepEqual(result.activated.map(value => value.uid), [1, 2, 3]);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { persona_description: 'The visitor', persona_description_position: 9 },
        extension_settings: { note: { allowWIScan: false, default: 'The tidekeeper', defaultInterval: 1 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    const disabled = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(disabled.global.inject, []);
    assert.deepEqual((await prepareRoleplayWorldInfo(f.scope, disabled)).activated.map(value => value.uid), [1, 2, 3]);
});

test('saved scan-eligible persona, character depth and Author\'s Note prompts activate lore without match flags', async t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', data: { name: 'Nova', extensions: { depth_prompt: { prompt: 'The beacon' } } },
    })));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'The visitor', 'Persona lore'),
        2: entry(2, 'The beacon', 'Depth lore'),
        3: entry(3, 'The tidekeeper', 'Note lore'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { persona_description: 'The visitor', persona_description_position: 4 },
        extension_settings: { note: { allowWIScan: 1, default: 'The tidekeeper', defaultInterval: 1 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Nova.png', maxContext: 100 });
    const result = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.deepEqual(result.activated.map(value => value.uid), [1, 2, 3]);
});

test('a chat-locked persona selects its own saved description and lorebook, not the last active persona', async t => {
    const f = fixture(t);
    f.records[0].chat_metadata.persona = 'locked.png';
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.avatars = path.join(f.scope.directories.root, 'User Avatars');
    fs.mkdirSync(f.scope.directories.avatars);
    fs.writeFileSync(path.join(f.scope.directories.avatars, 'locked.png'), png);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Locked.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Locked book'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Wrong.json'), JSON.stringify({ entries: {
        2: entry(2, 'Original', 'Wrong book'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        user_avatar: 'other.png',
        power_user: { persona_description: 'Stale description', persona_description_position: 4,
            persona_description_lorebook: 'Wrong', personas: { 'locked.png': 'Visitor' },
            persona_descriptions: { 'locked.png': { description: 'The locked astronomer', position: 4,
                lorebook: 'Locked', appendices: [{ id: 'stars', name: 'Star Notes', description: 'The star chart' }],
                activeAppendices: { 'Nova.png': ['stars'] } } } },
        world_info_settings: { world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(snapshot.names.persona, ['Locked']);
    assert.equal(snapshot.global.personaDescription, 'The locked astronomer\n\n(Star Notes)\nThe star chart');
    assert.deepEqual(snapshot.global.inject, ['The locked astronomer\n\n(Star Notes)\nThe star chart']);
    assert.deepEqual((await prepareRoleplayWorldInfo(f.scope, snapshot)).activated.map(value => value.uid), [1]);
    fs.writeFileSync(path.join(f.scope.directories.avatars, 'replacement.tmp'), png);
    fs.renameSync(path.join(f.scope.directories.avatars, 'replacement.tmp'),
        path.join(f.scope.directories.avatars, 'locked.png'));
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, snapshot), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('a saved character connection wins over the default persona and ambiguous connections refuse', async t => {
    const f = fixture(t);
    f.scope.directories.avatars = path.join(f.scope.directories.root, 'User Avatars');
    fs.mkdirSync(f.scope.directories.avatars);
    for (const name of ['connected.png', 'default.png']) fs.writeFileSync(path.join(f.scope.directories.avatars, name), png);
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Connected.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Connected lore'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Default.json'), JSON.stringify({ entries: {
        2: entry(2, 'Original', 'Default lore'),
    } }));
    const power = { default_persona: 'default.png', persona_descriptions: {
        'connected.png': { description: 'Connected user', lorebook: 'Connected', connections: [{ id: 'Nova.png' }] },
        'default.png': { description: 'Default user', lorebook: 'Default' },
    } };
    const settings = { power_user: power, world_info_settings: { world_info_budget: 100 } };
    const filename = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify(settings));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const connected = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(connected.names.persona, ['Connected']);
    assert.equal(connected.global.personaDescription, 'Connected user');
    assert.deepEqual((await prepareRoleplayWorldInfo(f.scope, connected)).activated.map(value => value.uid), [1]);
    power.persona_descriptions['connected.png'].connections = [];
    fs.writeFileSync(filename, JSON.stringify(settings));
    await assert.rejects(prepareRoleplayWorldInfo(f.scope, connected), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    const fallback = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(fallback.names.persona, ['Default']);
    power.persona_descriptions['connected.png'].connections = [{ id: 'Nova.png' }];
    power.persona_descriptions['default.png'].connections = [{ id: 'Nova.png' }];
    power.persona_allow_multi_connections = true;
    fs.writeFileSync(filename, JSON.stringify(settings));
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account, source,
        { avatar: 'Nova.png', maxContext: 100 }), { code: 'ROLEPLAY_INVALID' });
});

test('a group scan includes the selected member depth prompt but excludes disabled companions', async t => {
    const f = fixture(t, true);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', data: { name: 'Nova', extensions: { depth_prompt: { prompt: 'The beacon' } } },
    })));
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Other.png'), writeCard(png, JSON.stringify({
        name: 'Other', data: { name: 'Other', extensions: { depth_prompt: { prompt: 'The locked gate' } } },
    })));
    fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'), JSON.stringify({
        id: 'group', members: ['Nova.png', 'Other.png'], disabled_members: ['Nova.png', 'Other.png'],
        chats: ['Source', 'New'], generation_mode: 1,
    }));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'The beacon', 'Speaker lore'),
        2: entry(2, 'The locked gate', 'Disabled companion lore'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        extension_settings: { note: { allowWIScan: true } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(snapshot.global.inject, ['The beacon']);
    assert.deepEqual((await prepareRoleplayWorldInfo(f.scope, snapshot)).activated.map(value => value.uid), [1]);
});

function swapGroupFixture(t, cards) {
    const f = fixture(t, true);
    for (const [name, extensions] of Object.entries(cards)) {
        fs.writeFileSync(path.join(f.scope.directories.characters, `${name}.png`), writeCard(png, JSON.stringify({
            name, data: { name, extensions },
        })));
    }
    fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'), JSON.stringify({
        id: 'group', members: Object.keys(cards).map(name => `${name}.png`), disabled_members: ['Muted.png'],
        chats: ['Source', 'New'], generation_mode: 0,
    }));
    f.records[0].chat_metadata = { group_scene: { away: ['Away.png'] } };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    return f;
}

test('group swap mode scans every present, unmuted member\'s Character\'s Note beside the speaker\'s', async t => {
    const f = swapGroupFixture(t, {
        Nova: { depth_prompt: { prompt: 'The beacon' } },
        Other: { depth_prompt: { prompt: 'The locked gate', depth: 2, role: 'user' } },
        Away: { depth_prompt: { prompt: 'The far shore' } },
        Muted: { depth_prompt: { prompt: 'The quiet bell' } },
    });
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'The beacon', 'Speaker lore'), 2: entry(2, 'The locked gate', 'Companion lore'),
        3: entry(3, 'The far shore', 'Away lore'), 4: entry(4, 'The quiet bell', 'Muted lore'),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        extension_settings: { note: { allowWIScan: true } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Nova.png', maxContext: 100 });
    assert.deepEqual(snapshot.global.inject, ['The beacon', 'The locked gate']);
    assert.deepEqual(snapshot.memberDepthPrompts, [{ name: 'Other', prompts: [{ prompt: 'The locked gate', depth: 2, role: 'user' }] }]);
    assert.deepEqual((await prepareRoleplayWorldInfo(f.scope, snapshot)).activated.map(value => value.uid).sort(), [1, 2]);
    // The away member speaking still brings their own note.
    const awaySpeaker = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(),
        { avatar: 'Away.png', maxContext: 100 });
    assert.deepEqual(awaySpeaker.global.inject, ['The far shore', 'The beacon', 'The locked gate']);
});

test('group character lorebooks come from every present, unmuted member', t => {
    const f = swapGroupFixture(t, {
        Nova: { world: 'Nova book' }, Other: { world: 'Other book' }, Away: { world: 'Away book' }, Muted: { world: 'Muted book' },
    });
    for (const name of ['Nova book', 'Other book', 'Other extra', 'Away book', 'Muted book', 'Shared']) {
        fs.writeFileSync(path.join(f.scope.directories.worlds, `${name}.json`), JSON.stringify({ entries: {} }));
    }
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Shared'], charLore: [
            { name: 'Other', extraBooks: ['Other extra', 'Shared'] }, { name: 'Muted', extraBooks: ['Muted extra'] },
        ] } },
    }));
    const capture = avatar => captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch }, f.source(), { avatar, maxContext: 100 });
    assert.deepEqual(capture('Nova.png').names.character, ['Nova book', 'Other book', 'Other extra']);
    assert.deepEqual(capture('Other.png').names.character, ['Other book', 'Other extra', 'Nova book']);
    assert.deepEqual(capture('Muted.png').names.character, ['Muted book', 'Nova book', 'Other book', 'Other extra']);
});

test('group snapshots carry member cards only when an Agent prompt asks for {{group-cards}}', async t => {
    const f = fixture(t, true);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', data: { name: 'Nova', description: 'A pilot', personality: 'Blunt' },
    })));
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Other.png'), writeCard(png, JSON.stringify({
        name: 'Other', data: { name: 'Other', description: 'A medic', scenario: 'On the ship' },
    })));
    fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'), JSON.stringify({
        id: 'group', members: ['Nova.png', 'Other.png'], disabled_members: ['Other.png'], chats: ['Source', 'New'], generation_mode: 0,
    }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        extension_settings: { inChatAgents: { globalSettings: { enabled: true } } },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const capture = () => captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100, serverPrompt: true });
    const writeAgent = prompt => withRoleplayAccount(f.scope, roleplayAccountStamp(f.scope), lease => writeAgentRecordLocked(lease, 'agent',
        { id: 'authenticity', enabled: true, phase: 'post', prompt, postProcess: { enabled: false, promptTransformEnabled: true } }));
    writeAgent('Check {{char}}');
    assert.equal(capture().groupCards, undefined);
    writeAgent('Cast:\n{{group-cards}}');
    assert.deepEqual(capture().groupCards, [
        { name: 'Nova', muted: false, fields: { description: 'A pilot', personality: 'Blunt', scenario: '' } },
        { name: 'Other', muted: true, fields: { description: 'A medic', personality: '', scenario: 'On the ship' } },
    ]);
});

test('the worker saves scan decisions before a provider call and closes timed effects with the reply', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        7: entry(7, 'Original', 'The harbour is safe', { hash: undefined, world: undefined, sticky: 2 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_depth: 2, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, messages: [{ role: 'user', content: 'Forged' }],
        historyStart: 0, maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'lore', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let hooks = 0;
    let calls = 0;
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw Error('Provider called'); } }),
        { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.ok(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'));
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
    const valid = { ...request, messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }] };
    const admitted = admitRoleplayJob(f.scope, account, { operationKey: 'lore-bound', effect: 'append', source, request: valid });
    releaseJob(f.scope.directories, admitted.jobId);
    const boundContext = { ...context, job: getJob(f.scope.directories, admitted.jobId) };
    const options = { worldInfoHooks: { onScan: async () => { hooks++; } },
        generate: async ({ beforeDispatch, messages }) => {
            beforeDispatch();
            assert.equal(readArtifact(f.scope.directories, admitted.jobId, 'roleplay-world-info').activated[0].uid, 7);
            assert.deepEqual(messages[0], { role: 'system', content: 'The harbour is safe' });
            assert.equal(valid.messages[0].content, 'Original');
            if (++calls === 1) throw new Error('Provider never reached');
            return { text: 'The answer' };
        } };
    await assert.rejects(runRoleplayReplyJob(boundContext, options), /Provider never reached/);
    await runRoleplayReplyJob(boundContext, options);
    assert.equal(hooks, 2);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'The answer');
    assert.equal(readRoleplayChat(f.scope, f.locator).records[0].chat_metadata.timedWorldInfo.sticky['Town.7'].end, 4);
});

test('a saved scan cannot dispatch after its book changes between attempts', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    const filename = path.join(f.scope.directories.worlds, 'Town.json');
    const book = { entries: { 1: entry(1, 'Original', 'Saved lore', { world: undefined, hash: undefined }) } };
    fs.writeFileSync(filename, JSON.stringify(book));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'changed-after-scan', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, maxTokens: 32, characterName: 'Nova',
            historyStart: 0, messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }], worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw Error('Provider unavailable'); } }),
        /Provider unavailable/);
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info').worldInfoBefore, 'Saved lore');
    book.entries[1].content = 'Changed lore';
    fs.writeFileSync(filename, JSON.stringify(book));
    let calls = 0;
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { calls++; return { text: 'Wrong' }; } }),
        { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(calls, 0);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
    book.entries[1].content = 'Saved lore';
    fs.writeFileSync(filename, JSON.stringify(book));
    const admitted = admitRoleplayJob(f.scope, account, { operationKey: 'changed-before-dispatch', effect: 'append', source,
        request: context.job.intent.request });
    releaseJob(f.scope.directories, admitted.jobId);
    await assert.rejects(runRoleplayReplyJob({ ...context, job: getJob(f.scope.directories, admitted.jobId) }, {
        generate: ({ beforeDispatch }) => {
            book.entries[1].content = 'Changed before dispatch';
            fs.writeFileSync(filename, JSON.stringify(book));
            beforeDispatch();
            calls++;
            return { text: 'Wrong' };
        },
    }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(calls, 0);
});

test('a saved World Info selection cannot name another chat in a paid Roleplay job', async t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' },
        messages: [{ role: 'user', content: 'Original' }], maxTokens: 32, characterName: 'Nova',
        worldInfo: { account, source: { ...source, locator: { ...source.locator, chat: 'Other' } },
            avatar: 'Nova.png' } };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'foreign-lore', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw Error('Provider called'); } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.equal(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'), undefined);
});

test('a group World Info selection cannot borrow a character outside its saved members', async t => {
    const f = fixture(t, true);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Outside.png'), writeCard(png, JSON.stringify({
        name: 'Outside', description: 'A different group member',
    })));
    assert.throws(() => captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Outside.png', maxContext: 100 }),
        { code: 'ROLEPLAY_INVALID' });
});

test('a bound reply places saved card and lore examples before history without repeating provider work', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', mes_example: '<START>\nUser: Card\nNova: Sample',
    })));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'User: Before\nNova: First', { world: undefined, hash: undefined, position: 5 }),
        2: entry(2, 'Original', 'User: After\nNova: Last', { world: undefined, hash: undefined, position: 6 }),
        3: entry(3, 'Original', 'Nearby', { world: undefined, hash: undefined, position: 4, depth: 0 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 1,
        messages: [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Original' },
            { role: 'assistant', content: 'Answer' }], maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-examples', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    let calls = 0;
    const options = { generate: async ({ beforeDispatch, messages }) => {
        beforeDispatch();
        calls++;
        assert.deepEqual(messages.map(value => value.content), ['Rules', 'Before', 'First', 'Card', 'Sample',
            'After', 'Last', 'Original', 'Answer', 'Nearby']);
        return { text: 'Saved answer' };
    } };
    await runRoleplayReplyJob(context, options);
    await runRoleplayReplyJob(context, options);
    assert.equal(calls, 1);
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Saved answer');
});

test('an admitted reply places World Info around the saved active Author\'s Note', async t => {
    const f = fixture(t);
    f.records[0].chat_metadata = { note_prompt: 'Saved note', note_interval: 1, note_position: 1,
        note_depth: 0, note_role: 0 };
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Above', { position: 2 }),
        2: entry(2, 'Original', 'Below', { position: 3 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
        messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
        maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-note', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { generate: async ({ beforeDispatch, messages }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Original', 'Answer', 'Above\nSaved note\nBelow']);
        return { text: 'Noted' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Noted');
});

test('an admitted reply places saved Author\'s Note lore before its bound story', async t => {
    const f = fixture(t);
    f.records[0].chat_metadata = { note_prompt: 'Saved note', note_interval: 1, note_position: 2,
        note_depth: 0, note_role: 0 };
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'Above', { position: 2 }),
        2: entry(2, 'Original', 'Below', { position: 3 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        power_user: { context: { story_string: 'Story: {{description}}', story_string_position: 0 } },
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 200 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
        messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
        maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'saved-note-before-story', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await runRoleplayReplyJob(context, { generate: async ({ beforeDispatch, messages }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(message => message.content), ['Above\nSaved note\nBelow', 'Story: Original', 'Original', 'Answer']);
        return { text: 'Noted' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Noted');
});

test('example blocks that exhaust the bound prompt limit refuse before paid work', async t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', mes_example: '<START>\nUser: ' + Array.from({ length: 500 }, (_, i) => `card${i}`).join(' '),
    })));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'User: Short', { world: undefined, hash: undefined, position: 5 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'example-overflow', effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
            messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
            maxTokens: 32, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    await assert.rejects(runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, { contextLimit: () => 132,
        generate: () => { throw Error('Provider called'); } }), { code: 'ROLEPLAY_INVALID' });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
});

test('unsupported insertion positions refuse before provider dispatch and before changing the chat', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'A note', { position: 4, depth: 2 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100 });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, messages: [{ role: 'user', content: 'Original' }],
        maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'depth', effect: 'append', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { generate: () => { throw new Error('Provider called'); } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.ok(readArtifact(f.scope.directories, jobId, 'roleplay-world-info'));
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length);
    const bound = { ...request, historyStart: 0, messages: [{ role: 'user', content: 'Original' },
        { role: 'assistant', content: 'Answer' }] };
    const forged = admitRoleplayJob(f.scope, account, { operationKey: 'depth-forged', effect: 'append', source,
        request: { ...bound, messages: [{ role: 'user', content: 'Forged' }] } });
    releaseJob(f.scope.directories, forged.jobId);
    await assert.rejects(runRoleplayReplyJob({ ...context, job: getJob(f.scope.directories, forged.jobId) },
        { generate: () => { throw Error('Provider called'); } }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    const admitted = admitRoleplayJob(f.scope, account, { operationKey: 'depth-bound', effect: 'append', source, request: bound });
    releaseJob(f.scope.directories, admitted.jobId);
    const next = { ...context, job: getJob(f.scope.directories, admitted.jobId) };
    await runRoleplayReplyJob(next, { generate: async ({ beforeDispatch, messages }) => {
        beforeDispatch();
        assert.deepEqual(messages.map(value => value.content), ['A note', 'Original', 'Answer']);
        return { text: 'Answer' };
    } });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.at(-1).mes, 'Answer');
});

test('a saved timed window refuses delivery after the chat grows while the provider was away', async t => {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'Original', 'A note', { sticky: 2 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator, message: 0 });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 100, trigger: 'swipe' });
    const request = { binding: { profileId: 'saved', fingerprint: 'bound' }, historyStart: 0,
        messages: [{ role: 'user', content: 'Original' }, { role: 'assistant', content: 'Answer' }],
        maxTokens: 32, characterName: 'Nova', worldInfo };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'timed-swipe', effect: 'swipe', source, request });
    releaseJob(f.scope.directories, jobId);
    const context = { job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(context, { generate: async () => { throw Error('outcome unknown'); } }), /outcome unknown/);
    const saved = readArtifact(f.scope.directories, jobId, 'roleplay-world-info');
    assert.equal(saved.chatLength, 2);
    const { commitSingleChatWrite } = await import('../src/roleplay-lifecycle.js');
    const { captureRoleplayStorageSource } = await import('../src/generation/roleplay-source.js');
    commitSingleChatWrite(f.scope, { operationKey: 'unrelated', sourceKind: 'storage', mode: 'update',
        source: captureRoleplayStorageSource(f.scope, f.locator),
        records: [...readRoleplayChat(f.scope, f.locator).records, { name: 'User', is_user: true, mes: 'Later' }],
        backup: { deferBackup: true } }, roleplayNativeHost);
    assert.throws(() => applyRoleplayJobEffect(f.scope, account, { operationKey: 'timed-swipe', jobId,
        output: { text: 'Later swipe', timedWorldInfo: saved.timedWorldInfo,
            timedBaseline: saved.timedBaseline, timedChatLength: saved.chatLength } }, roleplayNativeHost), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(readRoleplayChat(f.scope, f.locator).records.length, f.records.length + 1);
});

test('server replies use the saved character profile and persona Author\'s Note', t => {
    const f = fixture(t);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const note = {
        chara: [{ name: 'individual:Nova', useChara: true, prompt: 'Calm pacing.', position: 1, perPersona: true,
            activeProfile: 'calm', personaProfiles: { 'sam.png': 'chaos' }, profiles: [
                { id: 'calm', name: 'Calm', prompt: 'Calm pacing.', position: 1 },
                { id: 'chaos', name: 'Chaos', prompt: 'Everything explodes.', position: 2 },
            ] }],
        persona: { 'sam.png': { useNote: true, prompt: 'Sam speaks formally.', position: 1 } },
    };
    const capture = settings => {
        fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify(settings));
        return captureRoleplayWorldInfo(f.scope, account, f.source(), { avatar: 'Nova.png', maxContext: 100 }).authorNote;
    };

    // The browser saves the note as individual:Nova, without the file extension.
    const sam = capture({ user_avatar: 'sam.png', extension_settings: { note: { ...note, default: 'Chat note' } } });
    assert.deepEqual(sam.scoped, { useChara: true, notes: [{ prompt: 'Everything explodes.', position: 2 }] });
    assert.deepEqual(sam.persona, { useNote: true, prompt: 'Sam speaks formally.', position: 1 });
    assert.equal(activeRoleplayAuthorNote(sam), 'Sam speaks formally.\nChat note\nEverything explodes.');

    const alex = capture({ user_avatar: 'alex.png', extension_settings: { note: { ...note, default: 'Chat note' } } });
    assert.equal(alex.persona, null);
    assert.equal(activeRoleplayAuthorNote(alex), 'Chat note');

    // Several ticked notes are all sent, in list order, around the chat note.
    const [chara] = note.chara;
    const mixed = { ...chara, activeProfiles: ['calm'], personaActiveProfiles: { 'sam.png': ['chaos', 'calm'] } };
    const samMix = capture({ user_avatar: 'sam.png', extension_settings: { note: { ...note, chara: [mixed], default: 'Chat note' } } });
    assert.deepEqual(samMix.scoped.notes, [{ prompt: 'Calm pacing.', position: 1 }, { prompt: 'Everything explodes.', position: 2 }]);
    assert.equal(activeRoleplayAuthorNote(samMix), 'Calm pacing.\nSam speaks formally.\nChat note\nEverything explodes.');
    const noneTicked = capture({ user_avatar: 'alex.png', extension_settings: { note: { ...note, chara: [{ ...mixed, activeProfiles: [] }], default: 'Chat note' } } });
    assert.equal(activeRoleplayAuthorNote(noneTicked), 'Chat note');

    const libraries = { ...mixed, personaNoteLibraries: { 'sam.png': {
        profiles: [
            { id: 'calm', name: 'Sam tone', prompt: 'Sam stays curious.', position: 1 },
            { id: 'own', name: 'Sam setting', prompt: 'Sam lives by the sea.', position: 2 },
        ], activeProfile: 'calm', activeProfiles: ['calm', 'own'],
    } } };
    const settingsFor = (avatar, characterNote = libraries) => ({ user_avatar: avatar,
        extension_settings: { note: { ...note, chara: [characterNote], default: 'Chat note' } } });
    const samLibrary = capture(settingsFor('sam.png'));
    assert.equal(activeRoleplayAuthorNote(samLibrary), 'Sam stays curious.\nSam speaks formally.\nChat note\nSam lives by the sea.');
    assert.equal(activeRoleplayAuthorNote(capture(settingsFor('alex.png'))), 'Chat note');
    assert.equal(activeRoleplayAuthorNote(capture(settingsFor('sam.png', { ...libraries, perPersona: false }))),
        'Calm pacing.\nSam speaks formally.\nChat note');
    libraries.personaNoteLibraries['sam.png'].activeProfiles = [];
    assert.equal(activeRoleplayAuthorNote(capture(settingsFor('sam.png'))), 'Sam speaks formally.\nChat note');
    assert.equal(activeRoleplayAuthorNote(samLibrary), 'Sam stays curious.\nSam speaks formally.\nChat note\nSam lives by the sea.');

    // Replies captured before mixing hold a single character note.
    assert.equal(activeRoleplayAuthorNote({ ...sam, scoped: { useChara: true, prompt: 'Old note', position: 1 } }),
        'Old note\nSam speaks formally.\nChat note');

    assert.throws(() => capture({ user_avatar: 'sam.png', extension_settings: { note: { ...note, persona: [] } } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => activeRoleplayAuthorNote({ ...sam, persona: { useNote: true, prompt: 'x', position: 7 } }),
        { code: 'ROLEPLAY_INVALID' });
    assert.throws(() => activeRoleplayAuthorNote({ ...samMix, scoped: { useChara: true, notes: [{ prompt: 'x', position: 7 }] } }),
        { code: 'ROLEPLAY_INVALID' });
});

test('server group replies fall back to legacy group character Author\'s Notes when chat metadata has none', t => {
    const f = fixture(t, true);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({
        name: 'Nova', data: { name: 'Nova' },
    })));
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Other.png'), writeCard(png, JSON.stringify({
        name: 'Other', data: { name: 'Other' },
    })));
    fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'), JSON.stringify({
        id: 'group', members: ['Nova.png', 'Other.png'], disabled_members: [], chats: ['Source', 'New'], generation_mode: 0,
    }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        user_avatar: 'sam.png',
        extension_settings: {
            note: {
                default: 'Default group note.',
                chara: [{ name: 'group:group:Other', useChara: true, prompt: 'Legacy group character note.', position: 1 }],
                persona: { 'sam.png': { useNote: true, prompt: 'Sam group persona note.', position: 2 } },
            },
        },
    }));
    const snapshot = captureRoleplayWorldInfo(f.scope,
        { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch },
        f.source(),
        { avatar: 'Nova.png', maxContext: 100 });
    assert.equal(activeRoleplayAuthorNote(snapshot.authorNote), 'Legacy group character note.\nDefault group note.\nSam group persona note.');
});

test('server group replies add each present, unmuted member\'s own Author\'s Note for the equipped persona', t => {
    const f = swapGroupFixture(t, { Nova: {}, Other: {}, Away: {}, Muted: {} });
    f.records[0].chat_metadata.note_chara = { useChara: true, prompt: 'Group note.', position: 1 };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const own = (name, prompt, position = 2) => ({ name: `individual:${name}`, useChara: true, prompt, position });
    const chara = [
        own('Nova', 'Nova own note.'),
        { ...own('Other', 'Other shared note.'), perPersona: true, personaNoteLibraries: { 'sam.png': {
            profiles: [{ id: 'sam', name: 'Sam', prompt: 'Other note for Sam.', position: 0 }],
            activeProfile: 'sam', activeProfiles: ['sam'],
        } } },
        own('Away', 'Away own note.'),
        own('Muted', 'Muted own note.'),
    ];
    const capture = avatar => {
        fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
            user_avatar: avatar, extension_settings: { note: { default: 'Chat note.', chara } },
        }));
        return captureRoleplayWorldInfo(f.scope, { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch },
            f.source(), { avatar: 'Nova.png', maxContext: 100 }).authorNote;
    };

    const sam = capture('sam.png');
    assert.deepEqual(sam.scoped, { useChara: true, notes: [
        { prompt: 'Group note.', position: 1 },
        { prompt: 'Nova own note.', position: 2 },
        { prompt: 'Other note for Sam.', position: 0 },
    ] });
    assert.equal(activeRoleplayAuthorNote(sam), 'Group note.\nOther note for Sam.\nNova own note.');
    // Another persona never borrows Sam's collection, and Other's per-persona note stays empty for them.
    assert.equal(activeRoleplayAuthorNote(capture('alex.png')), 'Group note.\nChat note.\nNova own note.');
});

test('a long saved chat keeps only the scanned window while timed lore counts every message', async t => {
    const f = fixture(t);
    const filler = 'x'.repeat(2048);
    const messages = Array.from({ length: 1600 }, (_, index) => ({ name: index % 2 ? 'Nova' : 'User', is_user: index % 2 === 0,
        mes: `${index === 1599 ? 'The harbour bell rings. ' : ''}${filler}` }));
    fs.writeFileSync(f.filename, [f.records[0], ...messages].map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
        1: entry(1, 'harbour', 'Late harbour lore', { delay: 1500 }),
        2: entry(2, 'lighthouse', 'Deep lore', { scanDepth: 5 }),
    } }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 4000 });
    assert.equal(snapshot.chat.length, 5);
    assert.equal(snapshot.chatLength, 1600);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 2 * 1024 * 1024);
    const prepared = await prepareRoleplayWorldInfo(f.scope, snapshot);
    assert.deepEqual(prepared.activated.map(value => value.uid), [1]);
    const history = messages.map(message => `${message.name}: ${message.mes}`).reverse();
    const fromHistory = await prepareRoleplayWorldInfo(f.scope, snapshot, { promptChat: history });
    assert.deepEqual(fromHistory.activated.map(value => value.uid), [1]);
    assert.equal(fromHistory.chatLength, 1600);
});

test('the scan window covers the deepest entry and stays inside the scanner limit', () => {
    assert.equal(worldInfoScanWindow([], { world_info_depth: 2 }), 2);
    assert.equal(worldInfoScanWindow([{ scanDepth: 7 }, { scanDepth: null }], { world_info_depth: 2 }), 7);
    assert.equal(worldInfoScanWindow([{ scanDepth: 5000 }], { world_info_depth: 2 }), 1000);
    assert.equal(worldInfoScanWindow([], { world_info_depth: 2, world_info_min_activations: 1, world_info_min_activations_depth_max: 40 }), 40);
    assert.equal(worldInfoScanWindow([], { world_info_depth: 2, world_info_min_activations: 1 }), 1000);
    assert.equal(worldInfoScanWindow([], { world_info_depth: 'bad' }), 1000);
});

test('timed lore counts the full chat length when the scanned history is shorter', async () => {
    const delayed = [entry(1, 'cat', 'Delayed lore', { delay: 3 })];
    assert.equal((await scan(delayed)).worldInfoBefore, '');
    const result = await scan(delayed, { chatLength: 3 });
    assert.equal(result.worldInfoBefore, 'Delayed lore');
    assert.equal(result.chatLength, 3);
    await assert.rejects(scan(delayed, { chatLength: 0 }), { code: 'ROLEPLAY_INVALID' });
});

test('saved thinking blocks and call signatures go back only to the model and API format that wrote them', () => {
    const connection = { source: 'custom', model: 'claude-sonnet-5-6', format: 'claude' };
    const fields = { thinking_blocks: [{ type: 'thinking', thinking: 'Plan', signature: 's1' }], extra_content: { google: { thought_signature: 's2' } } };
    const call = { id: 'c1', name: 'look_up', parameters: '{}', result: 'north', reasoning_replay: { v: 1, ...connection, fields } };
    const user = { name: 'User', is_user: true, mes: 'Which way?', extra: {} };
    const turn = { name: 'System', is_user: false, is_system: true, mes: '', extra: { isSmallSys: true, tool_invocations: [call], api: 'custom', model: connection.model } };
    const assistant = (target, records = [{}, user, turn]) => buildRoleplaySavedHistory(records, { toolHistory: true, signaturePolicy: { include: true, ...target } })
        .find(message => message.tool_calls);
    const sent = assistant(connection);
    assert.deepEqual(sent.thinking_blocks, fields.thinking_blocks);
    assert.deepEqual(sent.tool_calls[0].extra_content, fields.extra_content);
    for (const target of [{ ...connection, model: 'claude-opus-5-6' }, { ...connection, format: 'chat' }, { ...connection, source: 'claude', format: '' }]) {
        assert.doesNotMatch(JSON.stringify(assistant(target)), /s1|s2/);
    }
    assert.doesNotMatch(JSON.stringify(assistant(connection, [{}, user, turn, user])), /s1|s2/, 'an earlier turn needs no signatures');
});
