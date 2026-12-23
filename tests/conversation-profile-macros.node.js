import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { write: writeCard } = await import('../src/character-card-parser.js');
const { acceptConversationSubmission, preflightConversationBindings, registerConversationReplyJob } = await import('../src/generation/conversation-jobs.js');
const { acceptConversationSummary, acceptConversationSchedule, registerConversationMaintenanceJobs } = await import('../src/generation/conversation-maintenance.js');
const { acceptConversationRewrite, registerConversationRewriteJobs } = await import('../src/generation/conversation-rewrite.js');
const { acceptConversationSelfie, registerConversationSelfieJobs } = await import('../src/generation/conversation-selfie.js');
const { prepareConversationTarget } = await import('../src/generation/conversation-effects.js');
const { captureChatProfile, captureGenerationBinding } = await import('../src/generation/profiles.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { createMacroEnvironment } = await import('../src/macros/index.js');
const { acceptJob, getJob } = await import('../src/jobs/store.js');
const { setDirectoriesResolver, testExports: { runJob } } = await import('../src/jobs/runner.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { getConversationMessageRevision } = await import('../public/scripts/neconyan-conversation/message-identity-utils.js');

const URL_BASE = 'http://127.0.0.1:5999';
const target = { avatar: 'Nova.png', groupId: '', personaId: '', branchId: 'main' };
// Expanded once the escaped braces read {{user}}; expanded twice they would read Sam.
const ESCAPED = '\\{\\{user\\}\\}';

function seed(t, { profile = 'chat', engine = true, instruct = true, card = {}, user = 'USERMSG {{upper::abc}} {{user}}', note = 'NOTE {{upper::abc}}',
    textApi = 'llamacpp', tokenizer, bannedTokens = '', pictureTool = false, stops, activeText = false, imageFilter, regex } = {}) {
    const f = fixture(t);
    t.after(() => cancelAutoSaves());
    const { directories, owner } = f.scope;
    directories.userImages = path.join(directories.root, 'user/images');
    fs.mkdirSync(directories.userImages, { recursive: true });
    fs.writeFileSync(path.join(directories.characters, 'Nova.png'), writeCard(png, JSON.stringify({ name: 'Nova',
        description: `CARD {{char}} knows {{user}}. ${ESCAPED} {{setvar::mood::calm}}`, personality: 'TRAIT {{user}}', ...card })));
    const messages = [
        { id: 'm1', role: 'user', name: 'Sam', mes: 'FIRST {{user}}', created_at: 1, extra: {} },
        { id: 'm2', role: 'character', name: 'Nova', mes: 'OLDREPLY {{user}} {{getvar::mood}}.', created_at: 2, extra: {} },
        { id: 'm3', role: 'user', name: 'Sam', mes: user, created_at: 3, extra: {} },
    ];
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({
        _version: 0, _settingsRevision: 7, name1: 'Sam', main_api: activeText ? 'textgenerationwebui' : 'openai', max_context: 8192,
        active_generation: activeText ? { api: 'textgenerationwebui', source: textApi, model: 'fixture', serverUrl: URL_BASE }
            : { api: 'openai', source: 'custom', model: 'fixture', serverUrl: URL_BASE },
        oai_settings: { chat_completion_source: 'custom', custom_url: URL_BASE, custom_model: 'fixture', openai_max_context: 8192, temp_openai: 1, top_p_openai: 1, n: 1 },
        textgenerationwebui_settings: { type: activeText ? textApi : 'llamacpp', dry_sequence_breakers: '[]', negative_prompt: '', banned_tokens: bannedTokens, global_banned_tokens: '', send_banned_tokens: true, logit_bias: [] },
        power_user: { tokenizer, experimental_macro_engine: engine, custom_stopping_strings: stops ?? '[]', custom_stopping_strings_macro: Boolean(stops), context: {}, instruct: { enabled: instruct, macro: true, wrap: true,
            input_sequence: '<U>', output_sequence: '<A>', system_sequence: '<S>', stop_sequence: '', names_behavior: 'none' } },
        extension_settings: {
            ...(regex && { regex }),
            connectionManager: { profiles: [{ id: 'chat', mode: 'cc', api: 'custom', model: 'fixture', 'api-url': URL_BASE },
                { id: 'text', mode: 'tc', api: textApi, model: 'fixture', 'api-url': URL_BASE, 'instruct-state': String(instruct) }] },
            'quick-image-gen': { provider: 'together', togetherKey: 'fixture', togetherModel: 'image-fixture', style: 'none', appendQuality: false, useSTStyle: false, functionTool: pictureTool, ...(imageFilter && { _backupActiveFilterPoolIdsGlobal: ['qig_pool_default_global'],
                _backupContextualFilters: [{ id: 'matched', enabled: true, matchMode: 'LLM', description: imageFilter, positive: 'details' }] }) },
            neconyan_conversation: { version: 1, settings: { connection_profile: profile, authors_note: note, image_gen_enabled: Boolean(imageFilter) }, automation: { mode: 'off', timeZone: 'UTC' },
                groups: [], reminders: [], legacyThreadPersonaAssignments: {},
                characters: { 'Nova.png': { settings: {}, activeBranchId: 'main', branches: { main: { id: 'main', name: 'Main', createdAt: 1, lastActivity: 3, messages } } } } },
        },
    }));
    setDirectoriesResolver(() => directories);
    const request = { user: { directories, profile: { handle: owner } } };
    const acknowledgement = { account: owner, settingsRevision: 7 };
    const triggers = messages.map(message => ({ messageId: message.id, revision: getConversationMessageRevision(message) }));
    return { directories, owner, request, acknowledgement, messages, triggers };
}

/** The real provider path up to the network, with each request body kept. */
function wire(reply = () => 'Fine.', tokenize = () => new Response('', { status: 404 })) {
    const bodies = [];
    const fetch = async (url, init) => {
        if (String(url).endsWith('/tokenize')) return tokenize();
        if (!init?.body) return Response.json({ data: [{ id: 'fixture' }] });
        bodies.push(JSON.parse(init.body));
        const message = reply(bodies.length);
        return Response.json(bodies.at(-1).messages ? { choices: [{ message: typeof message === 'string' ? { content: message } : message }] } : { content: message, choices: [{ text: message }] });
    };
    return { bodies, generate: options => runChatProfile({ ...options, stream: false, fetch }) };
}
const sent = body => body.prompt ?? body.messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');

async function finish(f, job) {
    await runJob(getJob(f.directories, job.id));
    for (const child of getJob(f.directories, job.id).children || []) await runJob(getJob(f.directories, child));
    const last = getJob(f.directories, (getJob(f.directories, job.id).children || []).at(-1) ?? job.id);
    assert.equal(last.state, 'completed', JSON.stringify(last.error));
}

async function reply(t, options, { f = seed(t, options), answer } = {}) {
    const provider = wire(answer, options.tokenize);
    registerConversationReplyJob({ generate: provider.generate, sleep: async () => {}, narrate: async () => null });
    const scope = { mode: 'reply', force: true, target, directive: 'DIRECTIVE {{user}}', timeZone: 'UTC' };
    await prepareConversationTarget(f.request, target);
    const bindingRequest = await preflightConversationBindings(f.request, { ...scope, acknowledgement: f.acknowledgement });
    const { job } = await acceptConversationSubmission(f.request, { ...scope, submissionKey: 'reply', bindingRequest });
    await finish(f, job);
    assert.equal(provider.bodies.length, 1);
    return provider.bodies[0];
}

// The system prompt names the clock, so the two runs are compared without it.
const withoutClock = messages => messages.map(message => ({ ...message, content: message.content.replace(/Current system time context: .*/, '') }));

for (const engine of [true, false]) test(`a reply on a saved Chat Completion profile sends the messages the active connection sends (${engine ? 'new' : 'legacy'} macro engine)`, async t => {
    // The legacy engine has no {{upper}}, and leaves escaped braces as typed.
    const options = engine ? {} : { engine, user: 'USERMSG {{user}}', note: 'NOTE {{char}} {{user}} {{user}}' };
    const saved = await reply(t, { ...options, profile: 'chat' });
    for (const line of [/OLDREPLY Sam/, /DIRECTIVE Sam/, ...(engine ? [/CARD Nova knows Sam\. \{\{user\}\}/, /NOTE ABC/, /USERMSG ABC Sam/]
        : [/CARD Nova knows Sam\. \\\{\\\{user\\\}\\\}/, /NOTE Nova Sam Sam/, /USERMSG Sam/])]) assert.match(sent(saved), line);
    const active = await reply(t, { ...options, profile: '' });
    assert.deepEqual(withoutClock(saved.messages), withoutClock(active.messages));
});

for (const instruct of [true, false]) test(`a reply on a saved Text Completion profile expands its messages once, instruct ${instruct ? 'on' : 'off'}`, async t => {
    const text = sent(await reply(t, { profile: 'text', instruct }));
    for (const line of [/CARD Nova knows Sam\. \{\{user\}\}/, /NOTE ABC/, /OLDREPLY Sam/, /USERMSG ABC Sam/, /DIRECTIVE Sam/]) assert.match(text, line);
    assert.equal(text.includes('<U>'), instruct);
});

test('a macro the server cannot run is sent as typed by saved profiles and the active connection', async t => {
    const user = 'USERMSG {{user}} {{lore::Kingdom::World}}';
    for (const profile of ['chat', 'text', '']) assert.match(sent(await reply(t, { profile, user })), /USERMSG Sam \{\{lore::Kingdom::World\}\}/, profile || 'active');
});

for (const engine of [true, false]) test(`the active connection handles macros the server cannot run as a saved profile does (${engine ? 'new' : 'legacy'} macro engine)`, async t => {
    const user = 'A{{input}}B {{isMobile}} C{{firstDisplayedMessageId}}D {{mesExamples}} E {{if isMobile}}MOBILE{{else}}NOT{{/if}} F {{if {{not::{{isMobile}}}}}}Y{{else}}N{{/if}}';
    const options = { engine, user, card: { data: { name: 'Nova', mes_example: '<START>\n{{char}}: hi' } } };
    const saved = await reply(t, { ...options, profile: 'chat' });
    const active = await reply(t, { ...options, profile: '' });
    assert.deepEqual(withoutClock(active.messages), withoutClock(saved.messages));
    if (engine) for (const body of [saved, active]) assert.ok(sent(body).includes('AB false CD {{mesExamples}} E NOT F Y'), sent(body));
});

const noted = prompt => ({ data: { name: 'Nova', creator_notes: 'CREATORNOTE', extensions: { depth_prompt: { prompt } } } });

for (const profile of ['chat', '']) {
    const connection = profile ? 'a saved profile' : 'the active connection';

    test(`with no override a reply on ${connection} sends the card's character note and no creator notes`, async t => {
        const text = sent(await reply(t, { profile, note: '', card: noted('CARDNOTE {{char}} {{char}} {{upper::abc}}') }));
        assert.ok(text.includes('Conversation author\'s note:\nCARDNOTE Nova Nova ABC'), text);
        assert.doesNotMatch(text, /CREATORNOTE/);
    });

    test(`a written Author's Note Override replaces the character note on ${connection}`, async t => {
        const text = sent(await reply(t, { profile, note: 'OVERRIDE', card: noted('CARDNOTE') }));
        assert.match(text, /Conversation author's note:\nOVERRIDE/);
        assert.doesNotMatch(text, /CARDNOTE|CREATORNOTE/);
    });

    test(`creator notes without a character note add no author's note on ${connection}`, async t => {
        const text = sent(await reply(t, { profile, note: '', card: { data: { name: 'Nova', creator_notes: 'CREATORNOTE' } } }));
        assert.doesNotMatch(text, /Conversation author's note|CREATORNOTE/);
    });

    test(`a lorebook macro in the character note is sent as typed on ${connection}`, async t => {
        const text = sent(await reply(t, { profile, note: '', card: noted('CARDNOTE {{lore::K::W}}') }));
        assert.ok(text.includes('CARDNOTE {{lore::K::W}}'), text);
    });
}

test('a custom stopping string with a macro the server cannot run does not stop an active connection reply', async t => {
    await reply(t, { profile: '', stops: '["{{lore::x}}"]' });
});

test('a macro the server cannot run in an AI-matched image filter does not stop an active connection reply', async t => {
    await reply(t, { profile: '', imageFilter: 'A scene with {{lore::a}}' });
});

// The card's description is refused on its own as well, so this does not depend on the character note being sent.
const bannedOnActive = { profile: '', activeText: true, textApi: 'generic', note: '', card: { description: 'CARD {{char}} {{banned::delve}}',
    data: { name: 'Nova', extensions: { depth_prompt: { prompt: 'CARDNOTE {{banned::delve}}' } } } } };

test('a word only a macro banned is skipped when the active text connection has no tokenizer', async t => {
    const body = await reply(t, bannedOnActive);
    assert.match(body.prompt, /CARD Nova/);
    assert.match(body.prompt, /CARDNOTE/);
    assert.doesNotMatch(body.prompt, /banned|delve|tokenizer/);
});

test('a word in the active connection ban list still fails without a tokenizer, even when a macro bans it too', async t => {
    await assert.rejects(reply(t, { ...bannedOnActive, bannedTokens: 'delve' }), /Choose a working saved tokenizer/);
});

for (const profile of ['chat', 'text']) test(`a built-in assistant on a saved ${profile} profile still reads macros as written`, async t => {
    const card = JSON.parse(fs.readFileSync(new URL('../default/content/assistants/miso-female/card.json', import.meta.url)));
    const text = sent(await reply(t, { profile, card, user: 'Replace Sam with {{user}} in my card.' }));
    assert.match(text, /Replace Sam with \{\{user\}\} in my card\./);
});

for (const profile of ['chat', 'text', '']) test(`summary, schedule, regeneration, polish and selfie requests expand on ${profile ? `a saved ${profile} profile` : 'the active connection'}`, async t => {
    const f = seed(t, { profile, user: 'USERMSG {{lore::a}}' });
    const { acknowledgement } = f;
    const schedule = JSON.stringify({ talkativeness: 40, inactivityThresholdMinutes: 90, days: { 0: [{ time: '08:00-12:00', activity: 'working', status: 'dnd' }] } });
    const provider = wire(count => count === 2 ? schedule : 'Fine.');
    registerConversationMaintenanceJobs({ generate: provider.generate });
    registerConversationRewriteJobs({ generate: provider.generate });
    registerConversationSelfieJobs({ generate: provider.generate, narrate: async () => null,
        fetchImpl: async () => Response.json({ data: [{ b64_json: png.toString('base64') }] }) });
    await finish(f, (await acceptConversationSummary(f.request, { submissionKey: 'summary', force: true, target, acknowledgement })).job);
    await finish(f, (await acceptConversationSchedule(f.request, { submissionKey: 'schedule', target, acknowledgement })).job);
    const scope = { target, branchCreatedAt: '1', speakerAvatar: 'Nova.png', triggers: f.triggers };
    // Newest first: a rewrite changes the revision of the message it rewrites.
    for (const [mode, prompt] of [['polish', 'Polish this message text:\n"OLDREPLY {{user}} {{lore::a}}"'], ['regenerate', [{ role: 'user', content: 'FIRST {{user}} {{lore::a}}' }]]]) {
        const branch = JSON.parse(fs.readFileSync(path.join(f.directories.root, 'settings.json'), 'utf8')).extension_settings.neconyan_conversation.characters['Nova.png'].branches.main;
        const body = { ...scope, triggers: branch.messages.slice(0, 2).map(message => ({ messageId: message.id, revision: getConversationMessageRevision(message) })),
            submissionKey: mode, mode, messageId: 'm2', options: { prompt, systemPrompt: 'EDITOR {{char}}', responseLength: 200 }, timeZone: 'UTC', acknowledgement };
        body.bindingRequest = await preflightConversationBindings(f.request, { ...body, bindingOnly: false });
        await finish(f, (await acceptConversationRewrite(f.request, body)).job);
    }
    const selfie = { target, branchCreatedAt: '1', speakerAvatar: 'Nova.png', triggers: [], submissionKey: 'selfie', context: 'SCENE {{user}} {{lore::a}}', acknowledgement };
    selfie.bindingRequest = await preflightConversationBindings(f.request, { ...selfie, bindingOnly: true });
    await finish(f, (await acceptConversationSelfie(f.request, selfie)).job);
    const expected = [['summary', /OLDREPLY Sam/], ['schedule', /CARD Nova knows Sam/], ['polish', /EDITOR Nova[\s\S]*OLDREPLY Sam/],
        ['regenerate', /EDITOR Nova[\s\S]*FIRST Sam/], ['selfie prompt', /SCENE Sam/], ['selfie caption', /SCENE Sam/]];
    assert.equal(provider.bodies.length, expected.length);
    for (const [index, [name, pattern]] of expected.entries()) {
        assert.match(sent(provider.bodies[index]), pattern, name);
        assert.doesNotMatch(sent(provider.bodies[index]), /\{\{(char|upper|getvar)/, name);
    }
});

const bindings = {
    chat: f => captureChatProfile(f.directories, 'chat'), text: f => captureChatProfile(f.directories, 'text'),
    active: f => captureGenerationBinding(f.directories, { kind: 'active' }, { settingsRevision: 7 }),
};
const names = { user: 'Sam', char: 'Nova' };

test('other callers on a saved profile still send their messages exactly as given', async t => {
    const f = seed(t, { instruct: false });
    const messages = [{ role: 'system', content: ` CARD {{char}} ${ESCAPED} ` }, { role: 'user', content: [{ type: 'text', text: '{{user}}' }] }, { role: 'user', content: '<USER> {{upper::abc}}' }];
    for (const kind of ['chat', 'text']) {
        const provider = wire();
        await provider.generate({ context: f, binding: bindings[kind](f), messages, maxTokens: 50, userName: 'Sam', characterName: 'Nova', macroEnvironment: createMacroEnvironment({ names }) });
        if (kind === 'chat') assert.deepEqual(provider.bodies[0].messages, messages);
        else assert.equal(provider.bodies[0].prompt, ` CARD {{char}} ${ESCAPED} \n\n{{user}}\n\n<USER> {{upper::abc}}`);
    }
});

test('pictures and tool calls keep their shape while their text expands once', async t => {
    const f = seed(t);
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,{{user}}' } };
    const call = { id: 'c1', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"{{user}}"}' } };
    const messages = [{ role: 'system', content: 'S {{char}}' }, { role: 'user', content: [{ type: 'text', text: 'T {{user}}' }, image] },
        { role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', tool_call_id: 'c1', content: 'Sent.' }];
    const original = structuredClone(messages);
    const provider = wire();
    await provider.generate({ context: f, binding: bindings.chat(f), messages, maxTokens: 50, userName: 'Sam', characterName: 'Nova', macroEnvironment: createMacroEnvironment({ names }), expandMacros: true });
    assert.deepEqual(provider.bodies[0].messages, [{ role: 'system', content: 'S Nova' }, { role: 'user', content: [{ type: 'text', text: 'T Sam' }, image] },
        { role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', tool_call_id: 'c1', content: 'Sent.' }]);
    assert.deepEqual(messages, original);
});

test('the active connection ignores the option instead of expanding a second time', async t => {
    const f = seed(t);
    const provider = wire();
    await provider.generate({ context: f, binding: bindings.active(f), messages: [{ role: 'user', content: ESCAPED }], maxTokens: 50, userName: 'Sam', characterName: 'Nova',
        macroEnvironment: createMacroEnvironment({ names }), expandMacros: true });
    assert.equal(provider.bodies[0].messages[0].content, '{{user}}');
});

test('model and token limit macros describe the saved profile', async t => {
    const f = seed(t);
    const provider = wire();
    await provider.generate({ context: f, binding: bindings.chat(f), messages: [{ role: 'user', content: '{{model}} {{maxContextTokens}} {{maxResponseTokens}}' }], maxTokens: 50,
        macroEnvironment: createMacroEnvironment({ names }), expandMacros: true });
    assert.equal(provider.bodies[0].messages[0].content, 'fixture 8192 50');
});

for (const kind of ['chat', 'text']) test(`a saved ${kind} step survives a restart and an update without rerolling or paying again`, async t => {
    const f = seed(t);
    const job = key => acceptJob(f.directories, { owner: f.owner, type: 'test.profile', submissionKey: key, intent: {} }).job;
    const options = accepted => ({ context: f, binding: bindings[kind](f), messages: [{ role: 'user', content: 'ROLL {{roll::1d1000000}} {{user}}' }], maxTokens: 50, userName: 'Sam', characterName: 'Nova',
        jobContext: { owner: f.owner, directories: f.directories, job: accepted, signal: new AbortController().signal } });
    const dispatch = provider => extra => provider.generate({ macroEnvironment: createMacroEnvironment({ names }), ...extra });

    // Stopped after preparation: the restart sends the text prepared the first time.
    const restarted = options(job('restart'));
    const provider = wire();
    await assert.rejects(dispatch(provider)({ ...restarted, expandMacros: true, onProviderStep: () => { throw new Error('Simulated exit'); } }), /Simulated exit/);
    assert.equal(provider.bodies.length, 0);
    await dispatch(provider)({ ...restarted, expandMacros: true, macroEnvironment: { evaluate: () => assert.fail('The prepared text is reused') } });
    assert.match(sent(provider.bodies[0]), /ROLL \d+ Sam/);

    // Paid before the update, which did not expand: the saved reply is returned.
    const updated = options(job('update'));
    await dispatch(provider)(updated);
    assert.match(sent(provider.bodies[1]), /ROLL \{\{roll/);
    assert.equal((await dispatch(provider)({ ...updated, expandMacros: true })).text, 'Fine.');
    assert.equal(provider.bodies.length, 2);
});

// A generic server with an unknown model has no tokenizer to split a banned word with.
const unsplittable = { profile: 'text', textApi: 'generic', card: { description: 'CARD {{char}} {{banned::delve}}' } };

test('a word only a macro banned is skipped when the saved text profile has no tokenizer', async t => {
    const body = await reply(t, unsplittable);
    assert.match(body.prompt, /CARD Nova/);
    assert.doesNotMatch(body.prompt, /banned|delve|tokenizer/);
    // A generic server is sent no ban fields at all, so llama.cpp with a broken tokenizer shows the word is left out.
    const broken = await reply(t, { ...unsplittable, textApi: 'llamacpp' });
    assert.doesNotMatch(broken.prompt, /banned|delve|tokenizer/);
    assert.deepEqual([broken.logit_bias, broken.banned_strings], [[], []]);
});

test('a word in the connection ban list still fails without a tokenizer, even when a macro bans it too', async t => {
    await assert.rejects(reply(t, { ...unsplittable, bannedTokens: 'delve' }), /Choose a working saved tokenizer/);
});

test('a word a macro banned is sent as a ban when the saved text profile can split it', async t => {
    const body = await reply(t, { ...unsplittable, textApi: 'llamacpp', tokenize: () => Response.json({ tokens: [7] }) });
    assert.deepEqual(body.logit_bias, [[7, false]]);
});

test('both rounds of a picture-tool reply on a saved Chat Completion profile match the active connection', async t => {
    const call = { id: 'c1', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"a cat for {{user}}"}' } };
    const rounds = async profile => {
        const f = seed(t, { profile, pictureTool: true });
        const provider = wire(count => count === 1 ? { content: 'WAIT {{user}}', tool_calls: [call] } : 'Fine.');
        registerConversationReplyJob({ generate: provider.generate, sleep: async () => {}, narrate: async () => null,
            imageToolsFor: async (_context, _binding, tools) => tools, generateImage: async () => ({ url: '/user/images/cat.png', prompt: 'a cat' }) });
        const scope = { mode: 'reply', force: true, target, directive: 'DIRECTIVE {{user}}', timeZone: 'UTC' };
        await prepareConversationTarget(f.request, target);
        const bindingRequest = await preflightConversationBindings(f.request, { ...scope, acknowledgement: f.acknowledgement });
        await finish(f, (await acceptConversationSubmission(f.request, { ...scope, submissionKey: 'reply', bindingRequest })).job);
        assert.equal(provider.bodies.length, 2);
        return provider.bodies.map(body => withoutClock(body.messages));
    };
    const saved = await rounds('chat');
    assert.match(JSON.stringify(saved[1]), /WAIT Sam/);
    assert.deepEqual(saved, await rounds(''));
});

test('a regex rule on AI output does not stop an active connection reply', async t => {
    const rule = (findRegex, replaceString) => ({ findRegex, replaceString, placement: [2] });
    for (const activeText of [false, true]) {
        const options = { profile: '', activeText, regex: [rule('/(Hello)/', '$1, {{user}}'), rule('/bye/', '{{setvar::x::1}}')] };
        const f = seed(t, options);
        await reply(t, options, { f, answer: () => 'Hello there, bye.' });
        const saved = JSON.parse(fs.readFileSync(path.join(f.directories.root, 'settings.json'), 'utf8'));
        assert.equal(saved.extension_settings.neconyan_conversation.characters['Nova.png'].branches.main.messages.at(-1).mes, 'Hello, Sam there, bye.');
    }
});


const WEEK = JSON.stringify({ talkativeness: 40, inactivityThresholdMinutes: 90, days: { 0: [{ time: '08:00-12:00', activity: 'working', status: 'dnd' }] } });
const outputRule = (findRegex, replaceString) => ({ findRegex, replaceString, placement: [2] });
const characterStore = f => JSON.parse(fs.readFileSync(path.join(f.directories.root, 'settings.json'), 'utf8'))
    .extension_settings.neconyan_conversation.characters['Nova.png'];

async function schedule(t, options, answer = WEEK) {
    const f = seed(t, options);
    const provider = wire(() => answer);
    registerConversationMaintenanceJobs({ generate: provider.generate });
    const { job } = await acceptConversationSchedule(f.request, { submissionKey: 'schedule', target, acknowledgement: f.acknowledgement });
    await finish(f, job);
    assert.equal(provider.bodies.length, 1);
    assert.equal(characterStore(f).schedule.days['0'][0].activity, 'working');
}

for (const activeText of [false, true]) test(`AI-output rules leave a weekly schedule alone on the active ${activeText ? 'Text' : 'Chat'} Completion connection`,
    t => schedule(t, { profile: '', activeText, regex: [outputRule('/"/g', '\u201d'), outputRule('/\\[[^\\]]*\\]/g', ''), outputRule('/working/g', 'resting')] }));

test('an AI-output rule that cannot be prepared does not refuse a weekly schedule', t => schedule(t, { profile: '', regex: [{ findRegex: '/x/', placement: [2] }] }));

// Some models write their thinking into the reply, braces and all.
const THOUGHT_FIRST = '<think>Format: {"days":{"0":[...]}}</think>\n' + WEEK;

test('inline thinking with braces does not break a weekly schedule while an AI-output rule removes it',
    t => schedule(t, { profile: '', regex: [outputRule('/<think>[\\s\\S]*?<\\/think>/gi', '')] }, THOUGHT_FIRST));

test('inline thinking with braces does not break a weekly schedule with no AI-output rule', t => schedule(t, { profile: '' }, THOUGHT_FIRST));

for (const activeText of [false, true]) test(`summaries and replies still get AI-output rules on the active ${activeText ? 'Text' : 'Chat'} Completion connection`, async t => {
    const options = { profile: '', activeText, regex: [outputRule('/Hello/g', 'Howdy')] };
    const f = seed(t, options);
    const provider = wire(() => 'Hello there.');
    registerConversationMaintenanceJobs({ generate: provider.generate });
    await finish(f, (await acceptConversationSummary(f.request, { submissionKey: 'summary', force: true, target, acknowledgement: f.acknowledgement })).job);
    assert.equal(characterStore(f).branches.main.memorySummary, 'Howdy there.');
    const g = seed(t, options);
    await reply(t, options, { f: g, answer: () => 'Hello there.' });
    assert.equal(characterStore(g).branches.main.messages.at(-1).mes, 'Howdy there.');
});
