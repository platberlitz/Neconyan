import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { captureRoleplaySource } = await import('../src/generation/roleplay-source.js');
const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureChatProfile } = await import('../src/generation/profiles.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { releaseJob, getJob, updateJob } = await import('../src/jobs/store.js');
const { providerStep } = await import('../src/jobs/artifacts.js');
const { roleplayHash } = await import('../src/roleplay-store.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { resolveCompanionText } = await import('../src/generation/companion-context.js');
after(cancelAutoSaves);

const AGENT_MACROS = 'cards=<{{group-cards}}> trackers=<{{tracker-state}}> lore=<{{active-lore}}> preset=<{{preset-prompts}}> '
    + 'notes=<{{continuity-notes}}> length=<{{lengthTarget}}> language=<{{targetLanguage}}>';

const tracker = { id: 'scene', name: 'Scene tracker', enabled: true, phase: 'post',
    postProcess: { enabled: true, type: 'extract', extractVariable: 'scene', extractPattern: '\\[SCENE[^\\]]*\\]' } };
const continuityCompanion = { id: 'audit', name: 'Continuity Companion', enabled: true, category: 'companion', execution: 'companion', phase: 'pre',
    sourceTemplateId: 'tpl-continuity-companion', prompt: 'AUDIT_REPLY', companion: { includeWorldInfo: false } };
const reader = { id: 'reader', name: 'Reader', enabled: true, category: 'companion', execution: 'companion', phase: 'pre',
    prompt: `READER ${AGENT_MACROS}`, settings: { lengthTarget: 'Two short lines', targetLanguage: 'Welsh' }, companion: { includeWorldInfo: false } };

test('a server Companion fills every Agent-only macro, including group cards, for a group reply', () => {
    const messages = [
        { name: 'Ari', is_user: true, mes: 'Hello, both of you.' },
        { name: 'Nova', is_user: false, mes: 'Hi.', extra: { inChatAgentCompanionResults: { audit: { status: 'done', content: 'NOTE_MARA_LOST_A_GLOVE' } } } },
        { name: 'Kit', is_user: false, mes: 'Newest reply.' },
    ];
    const options = {
        messages,
        records: [{ chat_metadata: { variables: { agent_scene: '[SCENE|Harbour|Night]' } } }],
        assistantName: 'Kit',
        macros: { names: { user: 'Ari', char: 'Kit' }, groupMembers: ['Nova', 'Kit'], variables: { local: {}, global: {} } },
        agents: [tracker, continuityCompanion, reader],
        generationType: 'normal',
        snapshot: { experimentalMacroEngine: false, groupCards: [
            { name: 'Nova', muted: false, fields: { description: 'NOVA_CARD for {{user}}' } },
            { name: 'Kit', muted: true, fields: { personality: 'KIT_CARD' } },
        ] },
        activeLore: 'LORE_THE_BELL_RINGS for {{char}}',
        presetPrompts: [{ name: 'House rules', content: 'PRESET_RULE_TEXT' }],
    };
    const prompt = resolveCompanionText(options, reader, reader.prompt);
    assert.doesNotMatch(prompt, /\{\{|\}\}/, prompt);
    assert.match(prompt, /<character name="Nova">\nDescription:\nNOVA_CARD for Ari\n<\/character>/);
    assert.match(prompt, /<character name="Kit" muted="true">/);
    assert.match(prompt, /trackers=<<tracker name="Scene tracker">\n\[SCENE\|Harbour\|Night\]\n<\/tracker>>/);
    assert.match(prompt, /lore=<LORE_THE_BELL_RINGS for Kit>/);
    assert.match(prompt, /preset=<<prompt name="House rules">\nPRESET_RULE_TEXT\n<\/prompt>>/);
    assert.match(prompt, /notes=<NOTE_MARA_LOST_A_GLOVE>/);
    assert.match(prompt, /length=<Two short lines> language=<Welsh>/);
});

test('a server Companion fills the group turn macros in both macro modes', () => {
    const agent = { ...reader, prompt: 'speakers=<{{speakers}}> next=<{{nextSpeaker}}> last=<{{isLastSpeaker}}> whisper=<{{whisperTargets}}>' };
    for (const experimentalMacroEngine of [true, false]) {
        const prompt = resolveCompanionText({ messages: [{ name: 'Kit', is_user: false, mes: 'Newest reply.' }], records: [{ chat_metadata: {} }],
            assistantName: 'Kit', macros: { names: { user: 'Ari', char: 'Kit' }, groupMembers: ['Nova', 'Kit'], variables: { local: {}, global: {} } },
            agents: [agent], generationType: 'normal',
            snapshot: { experimentalMacroEngine, groupTurn: { speakers: ['Nova', 'Kit'], index: 1, whisperTargets: ['Nova'] } } }, agent, agent.prompt);
        assert.equal(prompt, 'speakers=<Nova, Kit> next=<> last=<true> whisper=<Nova>');
    }
});

test('the bundled group Companions read a server Scene Director turn with every macro filled', () => {
    const templates = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
    const read = file => JSON.parse(fs.readFileSync(new URL(file, templates), 'utf8'));
    const turn = { speakers: ['Nova', 'Kit', 'Mira'], index: 1, whisperTargets: ['Nova'], directorReason: 'Kit holds the map.' };
    for (const experimentalMacroEngine of [true, false]) {
        const options = { messages: [{ name: 'Kit', is_user: false, mes: 'Kit unrolls the map.' }], records: [{ chat_metadata: {} }],
            assistantName: 'Kit', macros: { names: { user: 'Ari', char: 'Kit', groupNotMuted: 'Nova, Kit, Mira' }, groupMembers: ['Nova', 'Kit', 'Mira'],
                variables: { local: {}, global: {} } }, generationType: 'normal', snapshot: { experimentalMacroEngine, groupTurn: turn } };
        const recap = read('group-scene-recap-companion.json');
        const spotlight = read('group-spotlight-companion.json');
        options.agents = [recap, spotlight];
        const recapPrompt = resolveCompanionText(options, recap, recap.prompt);
        assert.doesNotMatch(recapPrompt, /\{\{|\}\}/, recapPrompt);
        for (const line of ['Speakers in order: Nova, Kit, Mira', 'Whispered to: Nova', 'Scene Director\'s reason: Kit holds the map.',
            'Last speaker reached: false', 'Up next when the turn stopped: Mira']) assert.ok(recapPrompt.includes(line), `${line}\n${recapPrompt}`);
        const spotlightPrompt = resolveCompanionText(options, spotlight, spotlight.prompt);
        assert.doesNotMatch(spotlightPrompt, /\{\{|\}\}/, spotlightPrompt);
        for (const line of ['Members: Nova, Kit, Mira', 'Spoke this turn: Nova, Kit, Mira', 'Whispered to: Nova', 'Scene Director\'s reason: Kit holds the map.']) {
            assert.ok(spotlightPrompt.includes(line), `${line}\n${spotlightPrompt}`);
        }
    }
});

const controls = { prompts: [{ identifier: 'main', role: 'system', system_prompt: true, content: '' },
    { identifier: 'houseRules', name: 'House rules', role: 'system', system_prompt: true, content: 'PRESET_RULE_TEXT' },
    { identifier: 'worldInfoBefore', marker: true, system_prompt: true }, { identifier: 'chatHistory', marker: true, system_prompt: true }],
prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'houseRules', enabled: true },
    { identifier: 'worldInfoBefore', enabled: true }, { identifier: 'chatHistory', enabled: true }] }] };

function prepared(t, agents) {
    const f = fixture(t), directories = f.scope.directories;
    directories.worlds = path.join(directories.root, 'worlds');
    directories.inChatAgents = path.join(directories.root, 'InChatAgents');
    for (const directory of [directories.worlds, directories.inChatAgents]) fs.mkdirSync(directory, { recursive: true });
    f.records[0].chat_metadata = { ...f.records[0].chat_metadata, variables: { agent_scene: '[SCENE|Harbour|Night]' } };
    f.records[1].mes = 'Can you hear the evening-bell?';
    f.records[1].extra = {};
    f.records[2].extra = { inChatAgentCompanionResults: { audit: { status: 'done', content: 'NOTE_MARA_LOST_A_GLOVE' } } };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n') + '\n');
    fs.writeFileSync(path.join(directories.worlds, 'Bells.json'), JSON.stringify({ entries: { 1: { uid: 1, key: ['evening-bell'],
        content: 'THE_COMPANION_BELL_LORE', position: 0, order: 100, disable: false } } }));
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ name1: 'Ari',
        power_user: { sysprompt: { content: 'Saved system instructions' } },
        world_info_settings: { world_info: { globalSelect: ['Bells'] }, world_info_budget: 200 },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1' },
        extension_settings: { connectionManager: { profiles: [{ id: 'main', name: 'Saved Main', api: 'custom', model: 'fixture', 'api-url': 'http://127.0.0.1:18000/v1' }] },
            inChatAgents: { globalSettings: { enabled: true, connectionProfile: 'main', postMainInterceptShowMessageFirst: false } } } }));
    for (const agent of agents) fs.writeFileSync(path.join(directories.inChatAgents, `${agent.id}.json`), JSON.stringify(agent));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 4000, serverPrompt: true, trigger: 'normal' });
    const request = { binding: { kind: 'profile', ...captureChatProfile(directories, 'main') }, maxTokens: 32, characterName: 'Nova', worldInfo, serverPrompt: true, messages: [] };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'companion-macros', source, effect: 'append', request });
    releaseJob(directories, jobId);
    updateJob(directories, jobId, { state: 'running' });
    const context = () => ({ owner: f.scope.owner, directories, job: getJob(directories, jobId), signal: new AbortController().signal });
    return { run: options => runRoleplayReplyJob(context(), { contextLimit: () => 4096,
        promptBackend: () => ({ backend: 'chat', active: controls, profile: { model: 'fixture' }, source: 'custom' }), ...options }) };
}

function paid(label, callback) {
    return async options => {
        const key = roleplayHash({ label, step: options.stepNamespace ?? '', messages: options.messages });
        options.onProviderStep?.(`provider:${key}`);
        return providerStep(options.jobContext, key, async () => {
            await options.beforeDispatch?.();
            return typeof callback === 'function' ? callback(options) : { text: callback };
        });
    };
}

test('no raw Agent macro reaches the model from a server Companion reply', async t => {
    const f = prepared(t, [tracker, continuityCompanion, reader]);
    const prompts = new Map();
    await f.run({ generate: paid('main', 'Main reply'), generateAgent: paid('companions', ({ messages }) => {
        const prompt = messages.map(message => String(message.content)).join('\n');
        if (prompt.includes('READER')) prompts.set('reader', prompt);
        return { text: 'Companion note' };
    }) });
    const prompt = prompts.get('reader');
    assert.ok(prompt, 'the Companion asked the model');
    assert.doesNotMatch(prompt, /\{\{[^}]*\}\}/, prompt);
    assert.match(prompt, /cards=<>/, 'a solo chat has no group cards');
    assert.match(prompt, /trackers=<<tracker name="Scene tracker">\n\[SCENE\|Harbour\|Night\]\n<\/tracker>>/);
    assert.match(prompt, /lore=<[^>]*THE_COMPANION_BELL_LORE/);
    assert.match(prompt, /preset=<<prompt name="House rules">\nPRESET_RULE_TEXT\n<\/prompt>>/);
    assert.match(prompt, /notes=<NOTE_MARA_LOST_A_GLOVE>/);
    assert.match(prompt, /length=<Two short lines> language=<Welsh>/);
});
