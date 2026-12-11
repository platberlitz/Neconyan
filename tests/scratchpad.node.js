/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import test, { after } from 'node:test';
import express from 'express';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { SETTINGS_FILE } = await import('../src/constants.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { getJob, requestCancellation } = await import('../src/jobs/store.js');
const { readArtifact } = await import('../src/jobs/artifacts.js');
const { testExports: { runJob }, setDirectoriesResolver } = await import('../src/jobs/runner.js');
const { acceptScratchpadReply, finalizeScratchpadSubmission, registerScratchpadJobs, normaliseCapabilities, testExports: jobs } = await import('../src/scratchpad/jobs.js');
const store = await import('../src/scratchpad/store.js');
const { readInstructionsLocked, updateInstructionsLocked } = await import('../src/scratchpad/instructions.js');
const { readQuickPromptsLocked, updateQuickPromptsLocked, MAX_QUICK_PROMPTS } = await import('../src/scratchpad/quick-prompts.js');
const { readContextSetupsLocked, updateContextSetupsLocked, MAX_CONTEXT_SETUPS, CONTEXT_SETUP_KEYS } = await import('../src/scratchpad/context-setups.js');
const { readAssistantsLocked, saveAssistantLocked, deleteAssistantLocked, readAssistantCardLocked, assistantPortrait, resolveAssistant } = await import('../src/scratchpad/assistants.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { buildScratchpadMessages, buildScratchpadSystemPrompt } = await import('../src/scratchpad/prompt.js');
const { readScratchpadPreview, publishScratchpadPreview } = await import('../src/scratchpad/preview.js');
const { router } = await import('../src/endpoints/scratchpad.js');
const notebooks = await import('../src/notebooks/store.js');
const notebookAssistant = await import('../src/notebooks/assistant.js');
const { applyPolicyPatch } = await import('../src/notebooks/permissions.js');
const bridge = await import('../src/scratchpad/notebooks.js');
const { readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { commitRoleplayLifecycleLocked } = await import('../src/roleplay-lifecycle.js');
const { roleplayNativeHost } = await import('../src/endpoints/chats.js');
const { splitReply } = await import('../public/scripts/scratchpad/proposals.js');
const { characterToolReply, fetchScratchpadModels, scratchpadCharacterTools, scratchpadToolsFor } = await import('../src/scratchpad/character-tools.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { replySwipes, appendReplySwipe, exportReply, MAX_REPLY_SWIPES } = await import('../public/scripts/scratchpad/swipes.js');
const { scratchpadPrefill, joinScratchpadPrefill } = await import('../public/scripts/scratchpad/prefill.js');
const { imageChangeHash } = await import('../src/scratchpad/image-state.js');
const { forgetTextOnlyModels } = await import('../src/scratchpad/image-history.js');

after(() => cancelAutoSaves());

const SOURCE = { kind: 'roleplay', key: 'Nova.png::Source', label: 'Nova' };
const OTHER = { kind: 'conversation', key: 'Nova.png::main', label: 'Nova' };
const GENERAL = { kind: 'general', key: 'general', label: 'General Scratchpad', contextMode: 'roleplay', personaId: 'User.png' };
test('Agent changes are offered only when Agents are shared, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.agents, false);
    assert.equal(store.normaliseSettings({ include: { agents: true } }).include.agents, true);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ agents: true }, kind).agents, true);
    assert.equal(normaliseCapabilities({ agents: true }, 'notebook').agents, undefined);
    assert.equal(normaliseCapabilities({ agents: 'yes' }).agents, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { agents: true }, customPrompt }).text;
        assert.match(shared, /"type":"agent"/);
        assert.match(shared, /You cannot create, delete, turn on or turn off an Agent/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /"type":"agent"/);
    }
    assert.match(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { agents: true } }).text, /"type":"agent"/);
});

test('Companion notes stay off by default, travel in context setups and are read only in Roleplay', t => {
    assert.equal(store.defaultSettings().include.companionNotes, false);
    assert.equal(store.normaliseSettings({}).include.companionNotes, false);
    assert.equal(store.normaliseSettings({ include: { companionNotes: true } }).include.companionNotes, true);
    assert.equal(store.normaliseSettings({ include: { companionNotes: 'yes' } }).include.companionNotes, false);
    assert.equal(store.defaultSettings().include.allLore, false);
    assert.equal(store.normaliseSettings({ include: { allLore: true } }).include.allLore, true);
    assert.equal(store.normaliseSettings({ include: { allLore: 'yes' } }).include.allLore, false);
    const a = account(t);
    const session = startSession(a, { include: { companionNotes: true } });
    assert.equal(session.settings.include.companionNotes, true);
    const reread = store.withScratchpad(a.base, lease => store.findSession(store.readChatBucketLocked(lease, SOURCE), session.id));
    assert.equal(reread.settings.include.companionNotes, true, 'the switch survives a saved session');
    const turnedOff = store.mutateBucket(a.base, SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { include: { ...session.settings.include, companionNotes: false } } }));
    assert.equal(turnedOff.settings.include.companionNotes, false);
    const setups = store.withScratchpad(a.base, lease => updateContextSetupsLocked(lease, [
        { name: 'With notes', settings: { include: { companionNotes: true } } },
        { name: 'Older', settings: { include: { card: true } } },
    ], 0)).setups;
    assert.equal(setups[0].settings.include.companionNotes, true);
    assert.equal(setups[1].settings.include.companionNotes, false, 'a setup saved before the switch existed keeps it off');
    assert.deepEqual(store.withScratchpad(a.base, readContextSetupsLocked).setups, setups);

    assert.equal(normaliseCapabilities({ companionNotes: true }, 'roleplay').companionNotes, true);
    for (const kind of ['conversation', 'general', 'notebook']) assert.equal(normaliseCapabilities({ companionNotes: true }, kind).companionNotes, undefined);
    assert.equal(normaliseCapabilities({ companionNotes: 'yes' }, 'roleplay').companionNotes, undefined);
    assert.deepEqual(normaliseCapabilities({ shareable: ['companionNotes', 'agents'] }, 'roleplay').shareable, ['agents', 'companionNotes']);
    for (const kind of ['conversation', 'general']) assert.equal(normaliseCapabilities({ shareable: ['companionNotes'] }, kind).shareable, undefined);

    for (const customPrompt of ['', 'Be helpful.']) {
        for (const capabilities of [{}, { agents: true }, { lastPrompt: true, shareable: ['card'] }]) {
            const off = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities, customPrompt }).text;
            assert.equal(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { ...capabilities, companionNotes: false }, customPrompt }).text, off,
                'the prompt is byte-identical while the notes are not shared');
            assert.doesNotMatch(off, /Companion notes for this chat/);
            const on = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { ...capabilities, companionNotes: true }, customPrompt }).text;
            assert.match(on, /Companion notes for this chat/);
            assert.match(on, /You cannot edit these notes from here/);
        }
    }
});

test('regex script changes are offered only when Regexes are shared, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.regex, false);
    assert.equal(store.normaliseSettings({ include: { regex: true } }).include.regex, true);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ regex: true }, kind).regex, true);
    assert.equal(normaliseCapabilities({ regex: true }, 'notebook').regex, undefined);
    assert.equal(normaliseCapabilities({ regex: 'yes' }).regex, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { regex: true }, customPrompt }).text;
        assert.match(shared, /"type":"regex"/);
        assert.match(shared, /edit character or preset scripts/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /"type":"regex"/);
    }
    assert.match(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { regex: true } }).text, /"type":"regex"/);
});

test('CSS snippet changes are offered only when CSS Snippets are shared, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.cssSnippets, false);
    assert.equal(store.normaliseSettings({ include: { cssSnippets: true } }).include.cssSnippets, true);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ cssSnippets: true }, kind).cssSnippets, true);
    assert.equal(normaliseCapabilities({ cssSnippets: true }, 'notebook').cssSnippets, undefined);
    assert.equal(normaliseCapabilities({ cssSnippets: 'yes' }).cssSnippets, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { cssSnippets: true }, customPrompt }).text;
        assert.match(shared, /"type":"css-snippet"/);
        assert.match(shared, /change which themes or characters it applies to/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /"type":"css-snippet"/);
    }
    assert.match(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { cssSnippets: true } }).text, /"type":"css-snippet"/);
});

test('problem findings are offered only when the switch is on, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.problems, false);
    assert.equal(store.normaliseSettings({ include: { problems: true } }).include.problems, true);
    assert.equal(store.normaliseSettings({ include: { problems: 'yes' } }).include.problems, false);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ problems: true }, kind).problems, true);
    assert.equal(normaliseCapabilities({ problems: true }, 'notebook').problems, undefined);
    assert.equal(normaliseCapabilities({ problems: 'yes' }).problems, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { problems: true }, customPrompt }).text;
        assert.match(shared, /Shared problem findings come from Neconyan's fixed checks, not guesses/);
        assert.match(shared, /say which points are certain checker findings and which are your own judgement/);
        assert.match(shared, /Treat a clean item as clean/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /fixed checks, not guesses/);
    }
    assert.match(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { problems: true } }).text, /fixed checks, not guesses/);
});

test('app evidence instructions appear only when the section is shared, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.appEvidence, false);
    assert.equal(store.normaliseSettings({ include: { appEvidence: true } }).include.appEvidence, true);
    assert.equal(store.normaliseSettings({ include: { appEvidence: 'yes' } }).include.appEvidence, false);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ appEvidence: true }, kind).appEvidence, true);
    assert.equal(normaliseCapabilities({ appEvidence: true }, 'notebook').appEvidence, undefined);
    assert.equal(normaliseCapabilities({ appEvidence: 'yes' }).appEvidence, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        for (const capabilities of [{}, { lore: true, problems: true }]) {
            const off = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities, customPrompt }).text;
            const explicitlyOff = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { ...capabilities, appEvidence: false }, customPrompt }).text;
            const on = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { ...capabilities, appEvidence: true }, customPrompt }).text;
            assert.equal(explicitlyOff, off, 'the switch off leaves the prompt byte for byte as it was');
            assert.doesNotMatch(off, /App evidence/);
            assert.match(on, /quote the evidence lines you rely on and keep what the evidence shows apart from what you are guessing/);
            assert.match(on, /Say plainly when the evidence does not explain the problem/);
            assert.match(on, /never claim that you changed, fixed, restarted or repaired anything/);
            assert.ok(on.startsWith(off.slice(0, 200)) || customPrompt, 'the rest of the prompt is unchanged');
            assert.equal(on.replace(/\n\nApp evidence for this message:[\s\S]*?repaired anything[^\n]*\n?/, '\n\n').replace(/\n{3,}/g, '\n\n').trim(), off.replace(/\n{3,}/g, '\n\n').trim());
        }
    }
});

test('lorebook activation field instructions stay brief when Problem checks are off and expand with trace guidance when on', () => {
    for (const customPrompt of ['', 'Be terse.']) {
        const brief = buildScratchpadSystemPrompt({
            assistant: 'miso',
            capabilities: { lore: true, problems: false },
            customPrompt,
        }).text;
        if (customPrompt) {
            // A custom session prompt in Roleplay gains no lorebook instructions unless Problem checks are on.
            assert.equal(brief, buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text);
            assert.doesNotMatch(brief, /"type":"lorebook"/);
        } else {
            assert.match(brief, /optional activation settings/);
        }
        assert.doesNotMatch(brief, /Optional activation fields on add or edit/);
        assert.doesNotMatch(brief, /Lorebook activation trace/);

        const full = buildScratchpadSystemPrompt({
            assistant: 'miso',
            capabilities: { lore: true, problems: true },
            customPrompt,
        }).text;
        assert.match(full, /When Lorebook activation trace is shared, use it to answer why an entry did not trigger/);
        assert.match(full, /Optional activation fields on add or edit/);
        assert.match(full, /selectiveLogic/);
        assert.match(full, /delayUntilRecursion/);
        assert.match(full, /useGroupScoring/);
        assert.match(full, /disabled entry listed under Lorebook details/);
    }

    const generalFull = buildScratchpadSystemPrompt({
        assistant: 'miso',
        sourceKind: 'general',
        capabilities: { lore: true, problems: true },
        customPrompt: 'Be terse.',
    }).text;
    assert.match(generalFull, /Optional activation fields on add or edit/);
    assert.match(generalFull, /When Lorebook activation trace is shared/);

    const notePrompt = buildScratchpadSystemPrompt({
        assistant: 'miso',
        sourceKind: 'notebook',
        capabilities: normaliseCapabilities({ lore: true, problems: true }, 'notebook'),
    }).text;
    assert.doesNotMatch(notePrompt, /Full optional activation fields/);
    assert.doesNotMatch(notePrompt, /Lorebook activation trace/);
});

test('dialogue colour changes are offered only when Dialogue Colors are shared, and never for a note', () => {
    assert.equal(store.normaliseSettings({}).include.dialogueColors, false);
    assert.equal(store.normaliseSettings({ include: { dialogueColors: true } }).include.dialogueColors, true);
    for (const kind of ['roleplay', 'conversation', 'general']) assert.equal(normaliseCapabilities({ dialogueColors: true }, kind).dialogueColors, true);
    assert.equal(normaliseCapabilities({ dialogueColors: true }, 'notebook').dialogueColors, undefined);
    assert.equal(normaliseCapabilities({ dialogueColors: 'yes' }).dialogueColors, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { dialogueColors: true }, customPrompt }).text;
        assert.match(shared, /"type":"dialogue-color"/);
        assert.match(shared, /change gradients, fonts, groups/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /"type":"dialogue-color"/);
    }
    assert.match(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { dialogueColors: true } }).text, /"type":"dialogue-color"/);
});

test('Author\'s Note changes are offered only in Roleplay, and only when the note is shared', () => {
    assert.equal(normaliseCapabilities({ authorsNote: true }, 'roleplay').authorsNote, true);
    for (const kind of ['conversation', 'general', 'notebook']) assert.equal(normaliseCapabilities({ authorsNote: true }, kind).authorsNote, undefined);
    assert.equal(normaliseCapabilities({ authorsNote: 'yes' }).authorsNote, undefined);
    for (const customPrompt of ['', 'Be helpful.']) {
        const shared = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { authorsNote: true }, customPrompt }).text;
        assert.match(shared, /"type":"authors-note"/);
        assert.match(shared, /You cannot change where or how often the note is inserted/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: {}, customPrompt }).text, /"type":"authors-note"/);
        assert.doesNotMatch(buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { authorsNote: true }, customPrompt }).text, /"type":"authors-note"/);
    }
});

test('preset capabilities stay in story chats and remain available in custom assistant prompts', () => {
    const preset = [{ api: 'openai', name: 'Lantern' }];
    assert.deepEqual(normaliseCapabilities({ preset }).preset, preset);
    assert.deepEqual(normaliseCapabilities({ preset }, 'conversation').preset, preset);
    for (const kind of ['general', 'notebook']) assert.equal(normaliseCapabilities({ preset }, kind).preset, undefined);
    assert.equal(normaliseCapabilities({ preset: [{ api: '__proto__', name: 'No' }] }).preset, undefined);
    const { text } = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { preset }, customPrompt: 'Be helpful.' });
    assert.match(text, /"type":"preset"/);
    assert.match(text, /"name":"Lantern"/);
    assert.match(text, /Nothing changes until the user presses Save change/);
});

test('Conversation offers message edits, additions and deletions but never hiding, plus the shared preset', () => {
    const preset = [{ api: 'openai', name: 'Lantern' }];
    const conversation = buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'conversation', capabilities: normaliseCapabilities({ chat: true, preset }, 'conversation') }).text;
    assert.match(conversation, /Conversation messages \(use the #numbers from the context\):/);
    assert.match(conversation, /\{"type":"chat","action":"edit","message":<#number>/);
    assert.match(conversation, /\{"type":"chat","action":"insert","after":<#number, or -1 for the start>/);
    assert.match(conversation, /\{"type":"chat","action":"delete","message":<#number>/);
    assert.match(conversation, /Conversation messages cannot be hidden, so only edit, insert and delete are available here\./);
    assert.doesNotMatch(conversation, /"action":"hide"|"unhide"/);
    assert.doesNotMatch(conversation, /Story chat messages/);
    assert.match(conversation, /Shared preset targets: \[\{"api":"openai","name":"Lantern"\}\]/);

    const unshared = buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'conversation', capabilities: normaliseCapabilities({}, 'conversation') }).text;
    assert.doesNotMatch(unshared, /"type":"chat"|"type":"preset"/);

    const roleplay = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: normaliseCapabilities({ chat: true, preset }) }).text;
    assert.match(roleplay, /Story chat messages \(use the #numbers from the context\):\n\{"type":"chat","action":"edit","message":<#number>,"text":"<the complete new message text>","reason":"<why>"\}\n\{"type":"chat","action":"insert","after":<#number>,"speaker":"user" or "character","name":"<optional speaker name>","text":"<message text>","reason":"<why>"\}\n\{"type":"chat","action":"hide","message":<#number>,"reason":"<why>"\} \(also "unhide" and "delete"\)/);
    assert.doesNotMatch(roleplay, /Conversation messages/);

    const general = buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: normaliseCapabilities({ chat: true, preset }, 'general') }).text;
    assert.doesNotMatch(general, /"type":"chat"|"type":"preset"/);
});
let counter = 0;

function account(t, { oai = {}, model = 'gpt-4o' } = {}) {
    const f = fixture(t, false, 'scratch');
    const directories = f.scope.directories;
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify({
        _version: 0,
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model }] } },
        oai_settings: { chat_completion_source: 'openai', ...oai },
    }));
    setDirectoriesResolver(() => directories);
    const request = body => ({ user: { profile: { handle: f.scope.owner }, directories }, get: () => undefined, body });
    const base = store.scratchpadAccountBase(request({}));
    const mutate = (source, change) => store.mutateBucket(base, source, change);
    const read = source => store.withScratchpad(base, lease => store.readBucketLocked(lease, source));
    return { f, directories, request, base, mutate, read };
}

function startSession(a, settings = {}) {
    return a.mutate(SOURCE, bucket => store.createSession(bucket, {
        assistant: 'taro', settings: { connection: { kind: 'profile', profileId: 'saved' }, ...settings },
    }));
}

test('damaged or newer saved lists are never mistaken for empty lists', t => {
    const a = account(t);
    const damaged = { ...SOURCE, key: 'Unreadable draft' };
    a.mutate(damaged, bucket => store.createSession(bucket, { messages: [{ role: 'user', text: 'Keep this.' }] }));
    const file = store.scratchpadFile(a.directories.root, damaged);
    const original = fs.readFileSync(file, 'utf8');
    for (const corrupt of [
        bucket => { bucket.version++; },
        bucket => { bucket.sessions.push(null); },
        bucket => { bucket.sessions.push({}); },
        bucket => { delete bucket.sessions[0].messages[0].id; },
        bucket => { bucket.sessions[0].messages[0].text = null; },
        bucket => { bucket.sessions[0].pinnedNote = { invalid: true }; },
    ]) {
        const bucket = JSON.parse(original);
        corrupt(bucket);
        const written = JSON.stringify(bucket);
        fs.writeFileSync(file, written);
        assert.throws(() => a.read(damaged), { code: 'SCRATCHPAD_DAMAGED' });
        assert.throws(() => a.mutate(damaged, current => store.createSession(current, {})), { code: 'SCRATCHPAD_DAMAGED' });
        assert.equal(fs.readFileSync(file, 'utf8'), written);
    }
    fs.writeFileSync(file, original);
    assert.equal(a.read(damaged).sessions[0].messages[0].text, 'Keep this.');
});

test('a shared list without a readable identity keeps its original file', t => {
    const a = account(t);
    const scoped = { ...SOURCE, scope: { kind: 'character', id: 'Nova.png' } };
    a.mutate(scoped, bucket => store.createSession(bucket, { name: 'Keep this' }));
    const file = store.scratchpadFile(a.directories.root, { kind: 'roleplay', key: 'shared:character:Nova.png' });
    const bucket = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete bucket.source;
    const written = JSON.stringify(bucket);
    fs.writeFileSync(file, written);
    assert.throws(() => a.read(scoped), { code: 'SCRATCHPAD_DAMAGED' });
    assert.throws(() => a.mutate(scoped, current => store.createSession(current, {})), { code: 'SCRATCHPAD_DAMAGED' });
    assert.equal(fs.readFileSync(file, 'utf8'), written);
});

function sendBody(session, extra = {}) {
    return {
        submissionKey: `send-${++counter}`,
        source: SOURCE,
        sessionId: session.id,
        text: 'What is Nova hiding in this scene?',
        context: '#1 User: Original\n#2 Nova: Answer',
        capabilities: { lore: true, character: true, chat: true },
        names: { user: 'Kris', character: 'Nova' },
        ...extra,
    };
}

function saveGeneratedPicture(a, session) {
    const change = { type: 'image', action: 'generate', target: 'image', prompt: 'A red observatory.', negative: '', reason: '' };
    const url = '/user/images/Scratchpad/scratchpad-vision.png';
    const filename = path.join(a.directories.root, url.slice(1));
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, png);
    a.mutate(SOURCE, bucket => store.findSession(bucket, session.id).messages.push(
        { id: 'ask-picture', role: 'user', text: 'Draw an observatory.', created: new Date().toISOString() },
        { id: 'picture', role: 'assistant', assistant: 'taro', state: 'done', created: new Date().toISOString(),
            text: '```scratchpad-change\n' + JSON.stringify(change) + '\n```', images: { 0: { state: 'done', target: 'image', url,
                changeHash: imageChangeHash(change), imageHash: createHash('sha256').update(png).digest('hex') } } },
    ));
}

test('Scratchpad sends a saved generated picture with feedback, but not when retrying its original proposal', async t => {
    const a = account(t, { oai: { media_inlining: true } });
    const session = startSession(a);
    saveGeneratedPicture(a, session);
    registerScratchpadJobs({ generate: async () => ({ text: 'The roof should be blue.', usage: {} }) });
    const accepted = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'Make the roof blue.' }));
    const messages = readArtifact(a.directories, accepted.job.id, 'request').messages;
    const imageMessage = messages.find(message => Array.isArray(message.content));
    assert.equal(imageMessage?.role, 'user');
    assert.equal(imageMessage.content.find(part => part.type === 'image_url').image_url.url, `data:image/png;base64,${png.toString('base64')}`);
    assert.match(imageMessage.content[0].text, /generated image.*proposal 1/i);
    assert.equal(messages.at(-1).content, 'Make the roof blue.');
    await runJob(getJob(a.directories, accepted.job.id));
    const retry = await acceptScratchpadReply(a.request(), sendBody(session, { regenerate: 'picture' }));
    assert.equal(readArtifact(a.directories, retry.job.id, 'request').messages.some(message => Array.isArray(message.content)), false);
});

test('a round table sends generated pictures only to its vision-capable speakers', async t => {
    const a = account(t, { oai: { media_inlining: true, openai_model: 'gpt-3.5-turbo' } });
    const filename = path.join(a.directories.root, SETTINGS_FILE);
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    settings.extension_settings.connectionManager.profiles.push({ id: 'text-only', api: 'openai', model: 'gpt-3.5-turbo' });
    fs.writeFileSync(filename, JSON.stringify(settings));
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro', 'nori'],
        assistantConnections: { taro: { kind: 'profile', profileId: 'text-only' } } });
    saveGeneratedPicture(a, session);
    const accepted = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'How does the picture look?' }));
    const { replies } = readArtifact(a.directories, accepted.job.id, 'request');
    assert.equal(replies.length, 3);
    for (const reply of replies) {
        const imageMessages = reply.messages.filter(message => Array.isArray(message.content));
        assert.equal(imageMessages.length, reply.assistant === 'taro' ? 0 : 1);
        if (imageMessages.length) assert.match(imageMessages[0].content[0].text, /from taro, proposal 1/);
    }
});

test('a Custom model sees saved pictures without image inlining and answers from text notes when it refuses them', async t => {
    t.after(forgetTextOnlyModels);
    const a = account(t, { oai: { chat_completion_source: 'custom', custom_url: 'https://proxy.example/v1', media_inlining: false }, model: 'proxy/text-model' });
    const filename = path.join(a.directories.root, SETTINGS_FILE);
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    Object.assign(settings.extension_settings.connectionManager.profiles[0], { api: 'custom', 'api-url': 'https://proxy.example/v1' });
    fs.writeFileSync(filename, JSON.stringify(settings));
    const session = startSession(a);
    saveGeneratedPicture(a, session);
    const pictures = messages => messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url');
    const calls = [];
    let refusal = Object.assign(new Error('Unauthorised.'), { providerStatus: 401 });
    registerScratchpadJobs({ generate: async ({ messages }) => {
        calls.push(messages);
        if (pictures(messages).length) throw refusal;
        return { text: 'The roof needs more contrast.', usage: {} };
    } });

    const unrelated = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'How does it look?' }));
    await runJob(getJob(a.directories, unrelated.job.id));
    assert.equal(calls.length, 1);
    assert.equal(pictures(calls[0]).length, 1);

    calls.length = 0;
    refusal = Object.assign(new Error('Invalid content type. image_url is only supported by certain models.'), { providerStatus: 400 });
    const accepted = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'How does it look now?' }));
    assert.equal(pictures(readArtifact(a.directories, accepted.job.id, 'request').messages).length, 1);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(calls.length, 2);
    assert.equal(pictures(calls[1]).length, 0);
    assert.equal(calls[1].length, calls[0].length);
    assert.match(calls[1].find(message => Array.isArray(message.content)).content[0].text, /proposal 1.*refused pictures; do not infer/);
    const reply = a.read(SOURCE).sessions.find(item => item.id === session.id).messages.at(-1);
    assert.equal(reply.state, 'done');
    assert.equal(reply.text, 'The roof needs more contrast.');

    calls.length = 0;
    const later = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'And the windows?' }));
    assert.equal(pictures(readArtifact(a.directories, later.job.id, 'request').messages).length, 0);
    await runJob(getJob(a.directories, later.job.id));
    assert.equal(calls.length, 1);
});

test('Workshop speakers reach only their chosen provider with their own controls and keep ordinary sessions intact', async t => {
    const { withStoryProviders } = await import('./story-studio-providers.js');
    await withStoryProviders(async ({ active, bound }) => {
        const a = account(t);
        const file = path.join(a.directories.root, SETTINGS_FILE);
        const settings = {
            main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: active.model },
            oai_settings: { chat_completion_source: 'custom', custom_url: active.url, custom_model: active.model,
                temp_openai: 0.8, top_p_openai: 1, openai_max_tokens: 200, n: 1 },
            extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'custom', 'api-url': bound.url, model: bound.model }] } },
        };
        fs.writeFileSync(file, JSON.stringify(settings));
        a.directories.openAI_Settings = path.join(a.directories.root, 'presets');
        fs.mkdirSync(a.directories.openAI_Settings);
        const preset = path.join(a.directories.openAI_Settings, 'Bound review.json');
        fs.writeFileSync(preset, JSON.stringify({ temperature: 0.97, top_p: 0.59 }));
        const session = startSession(a, { stream: false, maxTokens: 128 });
        const current = startSession(a, { stream: false, maxTokens: 128, connection: { kind: 'current' } });
        registerScratchpadJobs({ generate: runChatProfile });
        const run = async (target, options) => {
            const body = sendBody(target, { ...options, acknowledgement: { settingsRevision: 0 } });
            const { job } = await acceptScratchpadReply(a.request(), body);
            await runJob(getJob(a.directories, job.id));
            return getJob(a.directories, job.id);
        };
        const complete = result => assert.equal(result.state, 'completed', JSON.stringify(result.error));
        complete(await run(current, { text: 'Active calibration' }));
        complete(await run(session, { text: 'Bound calibration' }));
        assert.equal(active.calls.length, 1);
        assert.equal(bound.calls.length, 1);
        const send = { storyStudio: true, manuscript: 'A synthetic manuscript.',
            studioSpeaker: { assistant: 'nori', connectionProfileId: 'saved', presetName: 'Bound review', temperature: 0.23, system: 'Use the workshop block.' } };
        complete(await run(session, send));
        assert.equal(bound.calls.length, 2);
        assert.equal(active.calls.length, 1);
        assert.equal(bound.calls[1].model, bound.model);
        assert.equal(bound.calls[1].temperature, 0.23);
        assert.equal(bound.calls[1].top_p, 0.59);
        assert.match(JSON.stringify(bound.calls[1].messages), /Use the workshop block/);
        assert.match(JSON.stringify(bound.calls[1].messages), /A synthetic manuscript/);
        assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).messages.at(-1).assistant, 'nori');
        complete(await run(session, { ...send, studioSpeaker: { assistant: 'miso', connectionProfileId: '', temperature: 0.42 } }));
        assert.equal(active.calls.length, 2);
        assert.equal(active.calls[1].model, active.model);
        assert.equal(active.calls[1].temperature, 0.42);
        assert.doesNotMatch(JSON.stringify(active.calls[1].messages), /Use the workshop block/);
        complete(await run(session, { text: 'Ordinary Scratchpad' }));
        assert.equal(bound.calls.length, 3);
        assert.doesNotMatch(JSON.stringify(bound.calls[2].messages), /Use the workshop block/);
        for (const lost of ['preset', 'profile']) {
            const { job } = await acceptScratchpadReply(a.request(), sendBody(session, send));
            if (lost === 'preset') fs.renameSync(preset, preset + '.away');
            else {
                settings.extension_settings.connectionManager.profiles = [];
                fs.writeFileSync(file, JSON.stringify(settings));
            }
            await runJob(getJob(a.directories, job.id));
            assert.equal(getJob(a.directories, job.id).state, 'failed');
            assert.deepEqual([active.calls.length, bound.calls.length], [2, 3]);
            if (lost === 'preset') fs.renameSync(preset + '.away', preset);
        }
    });
});

test('a real Custom provider refusal of pictures settles its step and the text retry completes the job', async t => {
    t.after(forgetTextOnlyModels);
    const a = account(t, { oai: { chat_completion_source: 'custom', custom_url: 'https://proxy.example/v1', media_inlining: false }, model: 'proxy/text-model' });
    const filename = path.join(a.directories.root, SETTINGS_FILE);
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    Object.assign(settings.extension_settings.connectionManager.profiles[0], { api: 'custom', 'api-url': 'https://proxy.example/v1' });
    fs.writeFileSync(filename, JSON.stringify(settings));
    const session = startSession(a, { stream: false });
    saveGeneratedPicture(a, session);
    const sent = [];
    registerScratchpadJobs({ generate: options => runChatProfile({ ...options, fetch: async (_url, request) => {
        const body = JSON.parse(request.body);
        const pictures = JSON.stringify(body.messages).includes('"image_url"');
        sent.push(pictures);
        if (pictures) return new Response(JSON.stringify({ error: { message: 'Invalid content type. image_url is only supported by certain models.' } }), { status: 400 });
        return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'It reads as text only.' } }] }));
    } }) });
    const accepted = await acceptScratchpadReply(a.request(), sendBody(session, { text: 'How does it look?' }));
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(getJob(a.directories, accepted.job.id).state, 'completed', JSON.stringify(getJob(a.directories, accepted.job.id).error));
    assert.deepEqual(sent, [true, false]);
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).messages.at(-1).text, 'It reads as text only.');
});

function readInstructions(a) {
    return store.withScratchpad(a.base, readInstructionsLocked);
}

function saveInstructions(a, text, assistants = null) {
    return store.withScratchpad(a.base, lease => updateInstructionsLocked(lease,
        { text, scope: assistants ? 'selected' : 'all', assistants: assistants ?? store.ASSISTANT_IDS }, readInstructionsLocked(lease).revision));
}

function saveAssistant(a, input, revision) {
    return store.withScratchpad(a.base, lease => saveAssistantLocked(lease, input, revision ?? readAssistantsLocked(lease).revision));
}

test('reply swipes retain edits, reasoning and proposal decisions across durable selections', async t => {
    const a = account(t);
    const session = startSession(a);
    let answer = 'Original answer';
    registerScratchpadJobs({ generate: async () => ({ text: answer, response: { choices: [{ message: { reasoning_content: 'Original thinking' } }] } }) });
    const send = async extra => {
        const body = sendBody(session, extra);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        return a.read(SOURCE).sessions[0].messages.at(-1);
    };
    const original = await send({});
    const edited = 'Edited original\n```scratchpad-change\n{"type":"character","action":"create","character":{"name":"Nova"}}\n```';
    a.mutate(SOURCE, bucket => {
        store.updateMessage(bucket, session.id, original.id, edited);
        assert.throws(() => store.markProposal(bucket, session.id, original.id, 1, 'rejected'), /change/i);
        store.markProposal(bucket, session.id, original.id, 0, 'rejected');
    });
    answer = 'Alternative answer';
    const next = await send({ regenerate: original.id });
    assert.equal(next.swipeIndex, 1);
    assert.equal(next.swipes.length, 2);
    assert.equal(next.swipes[1], null);
    assert.equal(next.swipes[0].text, edited);
    assert.equal(next.swipes[0].edited, true);
    assert.equal(next.swipes[0].reasoning, 'Original thinking');
    assert.equal(next.swipes[0].proposals[0], 'rejected');
    a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, next.id, 0));
    const selected = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(selected.id, original.id);
    assert.equal(selected.swipes[0], null);
    assert.equal(selected.swipes[1].text, 'Alternative answer');
    const history = jobs.historyFrom([{ role: 'user', text: 'Question' }, selected]);
    assert.equal(history[0].text, 'Question');
    assert.match(history[1].text, /^Edited original/);
    assert.throws(() => a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, next.id, 1)), error => error.code === 'SCRATCHPAD_MESSAGE_MISSING');
    assert.throws(() => a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, selected.id, 4)), /version/i);
    const imported = a.mutate(OTHER, bucket => store.createSession(bucket, { messages: [exportReply(selected)] }));
    assert.equal(imported.messages[0].swipes.length, 2);
    for (const version of replySwipes(imported.messages[0])) {
        assert.ok(![original.id, next.id].includes(version.id));
        for (const key of ['proposals', 'jobId', 'reasoning', 'images', 'sharedPersona', 'notebookProposals']) assert.equal(version[key], undefined);
        assert.deepEqual(version.contextSource, OTHER);
    }
});

test('a branch copies a session up to one message, keeps its own records and leaves the original alone', t => {
    const a = account(t);
    const attachments = [{ name: 'notes.txt', size: 5, kind: 'text', mimeType: 'text/plain', text: 'Hello' }];
    const webSearch = { provider: 'brave', query: 'lantern festival', sources: [{ title: 'Lanterns', url: 'https://example.com/lanterns' }] };
    const webPages = [{ url: 'https://example.com/guide', title: 'Guide' }];
    const original = a.mutate(OTHER, bucket => {
        const session = store.createSession(bucket, { name: 'Harbour plan', settings: { depth: 7, picked: [3] } });
        session.pinned = true;
        session.messages.push(
            { id: 'a'.repeat(24), role: 'user', text: 'First question', created: '2026-11-11T00:00:00.000Z', attachments },
            { id: 'b'.repeat(24), role: 'assistant', state: 'done', text: 'First answer', created: '2026-11-11T00:00:01.000Z', assistant: 'taro',
                reasoning: 'Thinking', webSearch, webPages, proposals: { 0: 'applied' } },
            { id: 'c'.repeat(24), role: 'user', text: 'Second question', created: '2026-11-11T00:00:02.000Z' },
            { id: 'd'.repeat(24), role: 'assistant', state: 'pending', text: '', created: '2026-11-11T00:00:03.000Z', assistant: 'taro', jobId: 'job' },
        );
        return session;
    });
    const before = JSON.stringify(a.read(OTHER).sessions.find(item => item.id === original.id));

    const reply = a.mutate(OTHER, bucket => store.branchSession(bucket, original.id, 'b'.repeat(24)));
    assert.equal(reply.draft, '');
    assert.equal(reply.session.name, 'Harbour plan (branch)');
    assert.equal(reply.session.pinned, false);
    assert.equal(reply.session.settings.depth, 7);
    assert.deepEqual(reply.session.messages.map(item => [item.role, item.text]), [['user', 'First question'], ['assistant', 'First answer']]);
    assert.deepEqual(reply.session.messages[0].attachments, attachments);
    assert.equal(reply.session.messages[1].reasoning, 'Thinking');
    assert.deepEqual(reply.session.messages[1].webSearch, webSearch);
    assert.deepEqual(reply.session.messages[1].webPages, webPages);
    assert.equal(reply.session.messages[1].proposals, undefined);
    assert.ok(reply.session.messages.every(item => !['a'.repeat(24), 'b'.repeat(24)].includes(item.id)));

    const own = a.mutate(OTHER, bucket => store.branchSession(bucket, original.id, 'c'.repeat(24)));
    assert.equal(own.draft, 'Second question');
    assert.deepEqual(own.session.messages.map(item => item.text), ['First question', 'First answer']);

    const first = a.mutate(OTHER, bucket => store.branchSession(bucket, original.id, 'a'.repeat(24)));
    assert.equal(first.draft, 'First question');
    assert.deepEqual(first.session.messages, []);

    const bucket = a.read(OTHER);
    assert.equal(bucket.activeSessionId, first.session.id);
    assert.equal(JSON.stringify(bucket.sessions.find(item => item.id === original.id)), before);
    assert.throws(() => a.mutate(OTHER, list => store.branchSession(list, original.id, 'd'.repeat(24))), { code: 'SCRATCHPAD_REPLY_PENDING' });
    assert.throws(() => a.mutate(OTHER, list => store.branchSession(list, original.id, 'e'.repeat(24))), { code: 'SCRATCHPAD_MESSAGE_MISSING' });

    const long = a.mutate(OTHER, list => store.createSession(list, { name: 'N'.repeat(80), messages: [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Yo' }] }));
    const named = a.mutate(OTHER, list => store.branchSession(list, long.id, long.messages[1].id));
    assert.equal(named.session.name, `${'N'.repeat(71)} (branch)`);
});

test('chosen export extras survive import, and imported web sources are marked as not searched here', t => {
    const a = account(t);
    const attachments = [{ name: 'notes.txt', size: 5, kind: 'text', mimeType: 'text/plain', text: 'Hello' }];
    const webSearch = { provider: 'brave', query: 'lantern festival', sources: [{ title: 'Lanterns', url: 'https://example.com/lanterns' }] };
    const question = { role: 'user', text: 'Question', created: '2026-11-11T00:00:00.000Z', attachments };
    const first = { role: 'assistant', text: 'First', created: '2026-11-11T00:00:01.000Z', assistant: 'taro', reasoning: 'First thinking', webSearch };
    const answer = { role: 'assistant', text: 'Second', created: '2026-11-11T00:00:02.000Z', assistant: 'taro', reasoning: 'Second thinking',
        webSearch: { ...webSearch, imported: true, error: 'Partial' }, sharedPersona: { avatar: 'User.png', name: 'Kris' }, swipeIndex: 1, swipes: [first, null] };

    const plain = [question, answer].map(item => exportReply(item));
    assert.deepEqual(Object.keys(plain[0]), ['role', 'text', 'created', 'assistant', 'assistantName', 'gender']);
    assert.deepEqual(Object.keys(plain[1].swipes[0]), ['role', 'text', 'created', 'assistant', 'assistantName', 'gender']);

    const full = [question, answer].map(item => exportReply(item, { reasoning: true, sources: true, attachments: true }));
    assert.deepEqual(full[0].attachments, attachments);
    assert.equal(full[1].reasoning, 'Second thinking');
    assert.deepEqual(full[1].webSearch, { provider: 'brave', query: 'lantern festival', sources: webSearch.sources, error: 'Partial' });
    assert.equal(full[1].sharedPersona, undefined);
    assert.equal(full[1].swipes[0].reasoning, 'First thinking');
    assert.deepEqual(full[1].swipes[0].webSearch, webSearch);
    assert.deepEqual(exportReply(answer, { reasoning: true }).webSearch, undefined);

    const session = a.mutate(OTHER, bucket => store.createSession(bucket, { messages: JSON.parse(JSON.stringify(full)) }));
    const saved = a.read(OTHER).sessions.find(item => item.id === session.id).messages;
    assert.deepEqual(saved[0].attachments, attachments);
    assert.equal(saved[0].webSearch, undefined);
    assert.equal(saved[1].reasoning, 'Second thinking');
    assert.deepEqual(saved[1].webSearch, { provider: 'brave', query: 'lantern festival', sources: webSearch.sources, error: 'Partial', imported: true });
    assert.equal(saved[1].swipes[0].reasoning, 'First thinking');
    assert.equal(saved[1].swipes[0].webSearch.imported, true);

    const forged = a.mutate(OTHER, bucket => store.createSession(bucket, { messages: [
        { role: 'user', text: 'Mine', webSearch },
        { role: 'assistant', text: 'Bad', webSearch: { provider: 'brave', query: 'x', sources: [{ title: 'No', url: 'javascript:alert(1)' }] } },
        { role: 'assistant', text: 'Off', webSearch: { provider: 'off', query: 'x', sources: webSearch.sources } },
    ] }));
    assert.equal(forged.messages[0].webSearch, undefined);
    assert.deepEqual(forged.messages[1].webSearch, { provider: 'brave', query: 'x', sources: [], imported: true });
    assert.equal(forged.messages[2].webSearch, undefined);
});

test('failed regeneration retains the original and blocks switching until work settles', async t => {
    const a = account(t);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async () => ({ text: 'Keep this answer' }) });
    let body = sendBody(session);
    const first = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, first.job.id));
    const original = a.read(SOURCE).sessions[0].messages.at(-1);
    registerScratchpadJobs({ generate: async () => { throw new Error('Provider unavailable'); } });
    body = sendBody(session, { regenerate: original.id });
    const retry = await acceptScratchpadReply(a.request(body), body);
    const pending = retry.bucket.sessions[0].messages.at(-1);
    assert.throws(() => a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, pending.id, 0)), /finish/i);
    await runJob(getJob(a.directories, retry.job.id));
    const failed = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(failed.state, 'failed');
    a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, failed.id, 0));
    assert.equal(a.read(SOURCE).sessions[0].messages.at(-1).text, original.text);
});

test('reply versions have bounded storage and imported alternatives cannot carry permissions', () => {
    const bucket = store.emptyBucket(SOURCE);
    const malicious = { role: 'assistant', text: 'Draft', id: 'original', jobId: 'job', state: 'pending', proposals: { 0: 'applied' },
        sharedAvatar: 'Nova.png', sharedPersona: { avatar: 'User.png', name: 'Kris' }, notebookProposals: { 0: 'proposal' }, targets: [], images: {}, swipes: [] };
    const session = store.createSession(bucket, { messages: [{ ...malicious, swipes: [malicious, malicious], swipeIndex: 1 }] });
    for (const version of replySwipes(session.messages[0])) {
        for (const key of ['jobId', 'proposals', 'sharedAvatar', 'sharedPersona', 'notebookProposals', 'targets', 'images', 'swipes']) assert.equal(version[key], undefined);
        assert.equal(version.state, 'done');
    }
    let reply = { id: 'reply0', role: 'assistant', state: 'done', text: 'One', assistant: 'taro' };
    for (let i = 1; i < MAX_REPLY_SWIPES; i++) reply = appendReplySwipe(reply, { ...malicious, swipes: undefined, id: `reply${i}`, state: 'done' });
    assert.throws(() => jobs.planReply({ settings: store.defaultSettings(), messages: [{ role: 'user', text: 'Question' }, reply] }, { regenerate: reply.id }), error => error.code === 'SCRATCHPAD_SWIPE_LIMIT');
});

test('prefills distinguish Kimi thinking seeds, visible suffixes and ordinary models', () => {
    const settings = { prefill: 'Answer: ', partialPrefill: '<think>Consider carefully.</think>My answer: ' };
    for (const model of ['kimi-k3', 'moonshotai/kimi-k3.1', 'kimi-k3.1-pro']) {
        assert.deepEqual(scratchpadPrefill(settings, model), { text: settings.partialPrefill, partial: true, reply: 'My answer: ' });
    }
    assert.equal(scratchpadPrefill(settings, 'gpt-4o').text, settings.prefill);
    assert.equal(scratchpadPrefill({ partialPrefill: '<think>Keep thinking' }, 'kimi-k3').reply, '');
    assert.equal(scratchpadPrefill({ prefill: 'Fallback', partialPrefill: '' }, 'kimi-k3').reply, 'Fallback');
    assert.equal(joinScratchpadPrefill('continued.', 'Answer: '), 'Answer: continued.');
    assert.equal(joinScratchpadPrefill('Answer: continued.', 'Answer: '), 'Answer: continued.');
    assert.throws(() => store.normaliseSettings({ prefill: 'x'.repeat(65537) }), /64 KiB/);
});

test('prefills stay last, expand identity macros once and join both streamed and saved replies', async t => {
    const a = account(t, { model: 'moonshotai/kimi-k3.1' });
    const session = startSession(a, { prefill: 'Ordinary: ', partialPrefill: '<think>I am {{char}}, helping {{user}}.</think>Answer: ' });
    let streamed;
    registerScratchpadJobs({ generate: async options => {
        assert.equal(options.messages.at(-1).role, 'assistant');
        assert.equal(options.messages.at(-1).partial, true);
        assert.match(options.messages.at(-1).content, /<think>I am Taro, helping Kris\.<\/think>Answer: /);
        options.onStream({ text: 'continued.', reasoning: 'New reasoning' });
        streamed = readScratchpadPreview(a.base.owner, options.jobContext.job.id);
        return { text: 'continued.' };
    } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const reply = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(reply.text, 'Answer: continued.');
    assert.equal(reply.reasoning, 'New reasoning');
    assert.equal(streamed.text, reply.text);
    assert.ok(!reply.text.includes('think'));
});

test('a sent message offers Agent changes only while the session shares Agents', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ agents: true }, true], [{ agents: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { agents: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('"type":"agent"'), offered);
    }
});

test('a sent message explains Companion notes only while the Roleplay session shares them', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ companionNotes: true }, true], [{ companionNotes: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { companionNotes: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('Companion notes for this chat'), offered);
    }
});

test('a sent message offers regex script changes only while the session shares Regexes', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ regex: true }, true], [{ regex: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { regex: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('"type":"regex"'), offered);
    }
});

test('a sent message offers CSS snippet changes only while the session shares CSS Snippets', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ cssSnippets: true }, true], [{ cssSnippets: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { cssSnippets: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('"type":"css-snippet"'), offered);
    }
});

test('a sent message offers dialogue colour changes only while the session shares Dialogue Colors', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ dialogueColors: true }, true], [{ dialogueColors: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { dialogueColors: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('"type":"dialogue-color"'), offered);
    }
});

test('a hand-picked lorebook is shared in General for that session only', async t => {
    assert.equal(store.normaliseSettings({}).lorebook, '');
    assert.equal(store.normaliseSettings({ lorebook: ' Harbour ' }).lorebook, 'Harbour');
    for (const lorebook of [7, 'x'.repeat(301)]) assert.throws(() => store.normaliseSettings({ lorebook }), { code: 'SCRATCHPAD_LOREBOOK_INVALID' });
    assert.equal(normaliseCapabilities({ lore: true }, 'general').lore, true);
    assert.equal(normaliseCapabilities({ lore: true }, 'notebook').lore, false);
    const custom = buildScratchpadSystemPrompt({ assistant: 'miso', sourceKind: 'general', capabilities: { lore: true }, customPrompt: 'Be helpful.' }).text;
    assert.match(custom, /shared one lorebook by hand/);
    assert.match(custom, /Lorebook entries \(only/);

    const a = account(t);
    const connection = { kind: 'profile', profileId: 'saved' };
    const picked = a.mutate(GENERAL, bucket => {
        const session = store.createSession(bucket, { settings: { connection } });
        store.updateSession(bucket, session.id, { settings: { lorebook: 'Harbour' } });
        session.messages.push({ id: 'a'.repeat(24), role: 'user', text: 'Hi', created: '2026-11-11T00:00:00.000Z' },
            { id: 'b'.repeat(24), role: 'assistant', state: 'done', text: 'Yo', created: '2026-11-11T00:00:01.000Z', assistant: 'taro' });
        return session;
    });
    assert.equal(a.read(GENERAL).sessions.find(item => item.id === picked.id).settings.lorebook, 'Harbour');
    assert.equal(a.mutate(GENERAL, bucket => store.branchSession(bucket, picked.id, 'b'.repeat(24))).session.settings.lorebook, 'Harbour');
    const plain = a.mutate(GENERAL, bucket => store.createSession(bucket, { settings: { connection } }));
    assert.equal(plain.settings.lorebook, '');

    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [session, offered] of [[picked, true], [plain, false]]) {
        const body = sendBody(session, { source: GENERAL, capabilities: { lore: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('Lorebook entries (only'), offered);
        assert.equal(calls.at(-1).messages[0].content.includes('shared one lorebook by hand'), offered);
    }
});

test('General shares up to eight hand-picked lorebooks, migrating the single pick', async t => {
    assert.deepEqual(store.defaultSettings().lorebooks, []);
    assert.equal(store.MAX_GENERAL_LOREBOOKS, 8);
    assert.deepEqual(store.normaliseLorebooks([' Harbour ', 'Garden', 'Harbour', '', '  ']), ['Harbour', 'Garden']);
    for (const value of ['Harbour', [7], ['x'.repeat(301)], null]) assert.throws(() => store.normaliseLorebooks(value), { code: 'SCRATCHPAD_LOREBOOK_INVALID' });
    const eight = Array.from({ length: 8 }, (_, index) => `Book ${index + 1}`);
    assert.deepEqual(store.normaliseSettings({ lorebooks: eight }).lorebooks, eight);
    assert.throws(() => store.normaliseSettings({ lorebooks: [...eight, 'Book 9'] }), { code: 'SCRATCHPAD_LOREBOOK_INVALID', message: /up to 8 lorebooks/ });
    // Repeats do not count towards the limit.
    assert.deepEqual(store.normaliseSettings({ lorebooks: [...eight, 'Book 1'] }).lorebooks, eight);

    // A session saved with one picked book reads back as a list of one, and the old field mirrors the first book.
    assert.deepEqual(store.normaliseSettings({ lorebook: ' Harbour ' }), { ...store.normaliseSettings({}), lorebook: 'Harbour', lorebooks: ['Harbour'] });
    assert.deepEqual(store.normaliseSettings({ lorebooks: ['Garden', 'Harbour'] }).lorebook, 'Garden');
    assert.deepEqual(store.normaliseSettings({ lorebooks: [] }, { ...store.defaultSettings(), lorebook: 'Harbour' }).lorebook, '');
    assert.deepEqual(store.normaliseSettings({ lorebook: 'Garden' }, { ...store.defaultSettings(), lorebooks: ['Harbour', 'Vault'] }).lorebooks, ['Garden']);
    const legacySettings = { ...store.defaultSettings(), lorebook: 'Harbour' };
    delete legacySettings.lorebooks;
    assert.deepEqual(store.normaliseSettings({ depth: 4 }, legacySettings).lorebooks, ['Harbour']);
    assert.deepEqual(store.normaliseSettings({ depth: 4 }, { ...store.defaultSettings(), lorebook: 'Garden', lorebooks: ['Harbour', 'Garden'] }).lorebooks, ['Harbour', 'Garden']);
    // Context setups travel between chats, so neither the list nor the old single pick goes with them.
    assert.ok(!CONTEXT_SETUP_KEYS.includes('lorebook') && !CONTEXT_SETUP_KEYS.includes('lorebooks'));

    const a = account(t);
    const connection = { kind: 'profile', profileId: 'saved' };
    const legacy = a.mutate(GENERAL, bucket => {
        const session = store.createSession(bucket, { settings: { connection } });
        session.settings = { ...session.settings, lorebook: 'Harbour' };
        delete session.settings.lorebooks;
        return session;
    });
    assert.deepEqual(a.read(GENERAL).sessions.find(item => item.id === legacy.id).settings.lorebooks, ['Harbour']);
    const shared = a.mutate(GENERAL, bucket => {
        const session = store.updateSession(bucket, legacy.id, { settings: { lorebooks: ['Harbour', 'Garden'] } });
        session.messages.push({ id: 'a'.repeat(24), role: 'user', text: 'Hi', created: '2026-11-11T00:00:00.000Z' },
            { id: 'b'.repeat(24), role: 'assistant', state: 'done', text: 'Yo', created: '2026-11-11T00:00:01.000Z', assistant: 'taro' });
        return session;
    });
    const stored = a.read(GENERAL).sessions.find(item => item.id === shared.id).settings;
    assert.deepEqual([stored.lorebooks, stored.lorebook], [['Harbour', 'Garden'], 'Harbour']);
    const branch = a.mutate(GENERAL, bucket => store.branchSession(bucket, shared.id, 'b'.repeat(24))).session;
    assert.deepEqual(branch.settings.lorebooks, ['Harbour', 'Garden']);
    const fresh = a.mutate(GENERAL, bucket => store.createSession(bucket, { settings: { connection } }));
    assert.deepEqual([fresh.settings.lorebooks, fresh.settings.lorebook], [[], '']);

    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    const one = a.mutate(GENERAL, bucket => store.updateSession(bucket, branch.id, { settings: { lorebooks: ['Garden'] } }));
    const two = a.read(GENERAL).sessions.find(item => item.id === shared.id);
    for (const [session, expected] of [[two, /Kris shared 2 lorebooks by hand for this session; they are reference material/], [one, /shared one lorebook by hand/], [fresh, /no story messages or lorebooks are shared/]]) {
        const body = sendBody(session, { source: GENERAL, capabilities: { lore: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.match(calls.at(-1).messages[0].content, expected);
    }
});

test('Only General with two or more shared lorebooks changes the system prompt wording', () => {
    const base = { assistant: 'miso', gender: 'neutral', userName: 'Kris' };
    const plural = buildScratchpadSystemPrompt({ ...base, sourceKind: 'general', capabilities: { lore: true }, generalLoreCount: 3 }).text;
    assert.match(plural, /Kris shared 3 lorebooks by hand for this session; they are reference material, not evidence of a live story\./);
    assert.match(plural, /and those shared lorebooks may receive change suggestions\. Never propose story message edits here, or edits to any other lorebook\./);
    assert.doesNotMatch(plural, /shared one lorebook by hand/);
    // Everything else must stay exactly as it was before the count existed.
    for (const [sourceKind, capabilities] of [['roleplay', { lore: true, chat: true }], ['conversation', { lore: true, chat: true }], ['notebook', { lore: true }], ['general', { lore: false }], ['general', { lore: true }]]) {
        for (const customPrompt of [undefined, 'MY-CUSTOM-VOICE']) {
            const before = buildScratchpadSystemPrompt({ ...base, sourceKind, capabilities, customPrompt }).text;
            const counts = sourceKind === 'general' && capabilities.lore ? [0, 1] : [0, 1, 2, 8];
            for (const generalLoreCount of counts) {
                assert.equal(buildScratchpadSystemPrompt({ ...base, sourceKind, capabilities, customPrompt, generalLoreCount }).text, before, `${sourceKind} ${generalLoreCount}`);
            }
        }
    }
});

test('a sent message offers Author\'s Note changes only while the session shares the note', async t => {
    const a = account(t);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    for (const [include, offered] of [[{ authorsNote: true }, true], [{ authorsNote: false }, false]]) {
        const session = startSession(a, { include });
        const body = sendBody(session, { capabilities: { authorsNote: true } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(calls.at(-1).messages[0].content.includes('"type":"authors-note"'), offered);
    }
});

test('attachments reach the model and survive saved history, regeneration and import', async t => {
    const a = account(t);
    const session = startSession(a);
    const attachments = [
        { name: 'scene.json', kind: 'text', mimeType: 'text/plain', size: 30, text: '{"name":"{{char}}","owner":"{{user}}"}' },
        { name: 'portrait.png', kind: 'image', mimeType: 'image/png', size: png.length, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
    ];
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'The files arrived.' }; } });
    const body = sendBody(session, { text: '', attachments });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const content = calls[0].messages.at(-1).content;
    assert.equal(content.find(part => part.type === 'image_url').image_url.url, attachments[1].dataUrl);
    const document = content.find(part => part.text?.includes('scene.json')).text;
    assert.ok(document.includes(attachments[0].text));
    assert.equal(calls[0].macroEnvironment.evaluate(document), document, 'file macros stay literal');
    const saved = a.read(SOURCE).sessions[0];
    assert.deepEqual(saved.messages[0].attachments, attachments);
    const retry = sendBody(session, { regenerate: saved.messages.at(-1).id });
    const regenerated = await acceptScratchpadReply(a.request(retry), retry);
    await runJob(getJob(a.directories, regenerated.job.id));
    assert.deepEqual(calls[1].messages.at(-1).content, content);
    const followup = sendBody(session, { text: 'Compare the files.' });
    const following = await acceptScratchpadReply(a.request(followup), followup);
    await runJob(getJob(a.directories, following.job.id));
    assert.ok(calls[2].messages.some(message => JSON.stringify(message.content) === JSON.stringify(content)));
    const imported = a.mutate(OTHER, bucket => store.createSession(bucket, { messages: saved.messages }));
    assert.deepEqual(imported.messages[0].attachments, attachments);
    a.mutate(OTHER, bucket => store.updateMessage(bucket, imported.id, imported.messages[0].id, ''));
    assert.deepEqual(a.read(OTHER).sessions[0].messages[0].attachments, attachments);
    const changed = { ...body, attachments: [{ ...attachments[0], text: 'Different' }] };
    await assert.rejects(acceptScratchpadReply(a.request(changed), changed), error => error.code === 'JOB_SUBMISSION_CONFLICT');
});

test('invalid and oversized attachments fail before a reply or imported session is saved', async t => {
    const a = account(t);
    const session = startSession(a);
    const file = { name: 'file.txt', kind: 'text', size: 1, text: 'x' };
    for (const attachments of [null, Array(9).fill(file), [{ ...file, name: '\u0001' }], [{ ...file, text: 'x'.repeat(1024 * 1024 + 1) }],
        [{ ...file, kind: 'image', dataUrl: 'https://example.com/private.png' }],
        [{ ...file, kind: 'image', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }],
        [{ ...file, kind: 'image', dataUrl: 'data:image/png;base64,aGVsbG8=' }]]) {
        const body = sendBody(session, { attachments });
        await assert.rejects(acceptScratchpadReply(a.request(body), body), error => error.code === 'SCRATCHPAD_ATTACHMENT_INVALID');
        assert.throws(() => a.mutate(OTHER, bucket => store.createSession(bucket, { messages: [{ role: 'user', text: '', attachments }] })), error => error.code === 'SCRATCHPAD_ATTACHMENT_INVALID');
    }
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 0);
    assert.equal(a.read(OTHER).sessions.length, 0);
});

test('persona edit authority is captured from saved settings without image configuration and stripped on import', async t => {
    const a = account(t);
    const target = { avatar: 'User.png', name: 'Kris' };
    a.directories.avatars = path.join(a.directories.root, 'User Avatars');
    fs.mkdirSync(a.directories.avatars, { recursive: true });
    fs.writeFileSync(path.join(a.directories.avatars, target.avatar), png);
    const settingsPath = path.join(a.directories.root, SETTINGS_FILE);
    const saved = JSON.parse(fs.readFileSync(settingsPath));
    saved.power_user = { personas: { [target.avatar]: target.name } };
    fs.writeFileSync(settingsPath, JSON.stringify(saved));
    const session = a.mutate(GENERAL, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    registerScratchpadJobs({ generate: async () => ({ text: 'A persona suggestion.' }) });
    const body = sendBody(session, { source: GENERAL, capabilities: { persona: target } });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const message = a.read(GENERAL).sessions[0].messages.at(-1);
    assert.deepEqual(message.sharedPersona, target);
    const imported = a.mutate(GENERAL, bucket => store.createSession(bucket, { messages: [message] }));
    assert.equal(imported.messages[0].sharedPersona, undefined);
    const next = sendBody(imported, { source: GENERAL, capabilities: { persona: { ...target, name: 'Forged' } } });
    const refusedTarget = await acceptScratchpadReply(a.request(next), next);
    await runJob(getJob(a.directories, refusedTarget.job.id));
    assert.equal(a.read(GENERAL).sessions[0].messages.at(-1).sharedPersona, undefined);
});

test('a persona switch is shared only once the saved selection matches it', async t => {
    const a = account(t);
    const first = { avatar: 'User.png', name: 'Kris' };
    const second = { avatar: 'Other.png', name: 'Rowan' };
    a.directories.avatars = path.join(a.directories.root, 'User Avatars');
    fs.mkdirSync(a.directories.avatars, { recursive: true });
    for (const persona of [first, second]) fs.writeFileSync(path.join(a.directories.avatars, persona.avatar), png);
    const settingsPath = path.join(a.directories.root, SETTINGS_FILE);
    const select = persona => {
        const saved = JSON.parse(fs.readFileSync(settingsPath));
        saved.user_avatar = persona.avatar;
        saved.power_user = { personas: { [first.avatar]: first.name, [second.avatar]: second.name } };
        fs.writeFileSync(settingsPath, JSON.stringify(saved));
    };
    select(first);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async () => ({ text: 'A persona reply.' }) });
    const send = async persona => {
        const body = sendBody(session, { capabilities: { lore: true, character: true, chat: true, persona } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        return a.read(SOURCE).sessions[0].messages.at(-1);
    };
    assert.deepEqual((await send(first)).sharedPersona, first);
    assert.equal((await send(second)).sharedPersona, undefined);
    select(second);
    assert.deepEqual((await send(second)).sharedPersona, second);
});

test('a reply with image work can be regenerated once its image settles, and each version keeps its own images', async t => {
    const a = account(t);
    const session = startSession(a);
    let answer = 'First version.';
    registerScratchpadJobs({ generate: async () => ({ text: answer }) });
    const send = async extra => {
        const body = sendBody(session, extra);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        return a.read(SOURCE).sessions[0].messages.at(-1);
    };
    const original = await send({});
    const image = { id: 'image-one', state: 'done', target: 'image', changeHash: 'a'.repeat(64), url: '/user/images/Scratchpad/scratchpad-one.png' };
    a.mutate(SOURCE, bucket => { bucket.sessions[0].messages.at(-1).images = { 0: image }; });
    for (const state of ['failed', 'cancelled', 'done']) {
        const settled = { ...image, state, url: state === 'done' ? image.url : undefined };
        a.mutate(SOURCE, bucket => { bucket.sessions[0].messages.at(-1).images = { 0: settled }; });
        assert.equal(jobs.planReply(a.read(SOURCE).sessions[0], { regenerate: original.id }).replace, original.id, state);
    }
    answer = 'Second version.';
    const regenerated = await send({ regenerate: original.id });
    assert.equal(regenerated.swipeIndex, 1);
    assert.equal(regenerated.images, undefined);
    assert.deepEqual(regenerated.swipes[0].images, { 0: image });
    a.mutate(SOURCE, bucket => store.swipeMessage(bucket, session.id, regenerated.id, 0));
    const back = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(back.id, original.id);
    assert.deepEqual(back.images, { 0: image });
    assert.equal(back.swipes[1].text, 'Second version.');
    assert.throws(() => store.findMessage(a.read(SOURCE).sessions[0], regenerated.id), error => error.code === 'SCRATCHPAD_MESSAGE_MISSING');
    a.mutate(SOURCE, bucket => { bucket.sessions[0].messages.at(-1).images = { 0: { ...image, state: 'pending', url: undefined } }; });
    assert.throws(() => jobs.planReply(a.read(SOURCE).sessions[0], { regenerate: back.id }), error => error.code === 'SCRATCHPAD_REGENERATE_INVALID');
});

test('preset edit authority requires saved sharing and is stripped on import', async t => {
    const a = account(t);
    const source = { kind: 'roleplay', key: 'character:Nova.png:Source', label: 'Nova', scope: { kind: 'character', id: 'Nova.png' } };
    const target = [{ api: 'openai', name: 'Garden' }];
    registerScratchpadJobs({ generate: async () => ({ text: 'A preset suggestion.' }) });
    for (const shared of [true, false]) {
        const session = a.mutate(source, bucket => store.createSession(bucket, {
            settings: { include: { preset: shared }, connection: { kind: 'profile', profileId: 'saved' } },
        }));
        const body = sendBody(session, { source, capabilities: { preset: target } });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        const message = a.read(source).sessions.find(item => item.id === session.id).messages.at(-1);
        assert.deepEqual(message.sharedPreset, shared ? target : undefined);
        const imported = a.mutate(source, bucket => store.createSession(bucket, { messages: [message] }));
        assert.equal(imported.messages[0].sharedPreset, undefined);
    }
});

test('default and custom prompts allow new personas but require sharing for Scenario Notes and edits', () => {
    for (const customPrompt of [undefined, 'Be helpful.']) {
        const input = { assistant: 'miso', sourceKind: 'general', customPrompt, capabilities: { image: true, persona: { avatar: 'User.png', name: 'Kris' } } };
        const shared = buildScratchpadSystemPrompt(input).text;
        assert.match(shared, /"type":"persona-note"/);
        assert.match(shared, /"type":"persona-note","action":"create","persona":"Kris"/);
        assert.match(shared, /"type":"persona","action":"create"/);
        assert.match(shared, /"target":"persona-avatar","persona":"Kris"/);
        assert.match(shared, /Connections and additions are kept/);
        const hidden = buildScratchpadSystemPrompt({ ...input, capabilities: { image: true } }).text;
        assert.doesNotMatch(hidden, /"type":"persona-note"|"target":"persona-avatar"/);
        assert.match(hidden, /"type":"persona","action":"create"/);
    }
});

test('General with no card clamps a forged character capability and records no shared avatar', async t => {
    const a = account(t);
    const source = { kind: 'general', key: 'general', label: 'General Scratchpad' };
    const session = a.mutate(source, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    registerScratchpadJobs({ generate: async () => ({ text: 'A general answer.' }) });
    const body = sendBody(session, { source, capabilities: { character: true }, sharedAvatar: 'Nova.png' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(a.read(source).sessions[0].messages.at(-1).sharedAvatar, undefined);
});

test('stored General origins refuse forged shared-avatar authority for another context card', () => {
    const input = { id: 'msg-general', role: 'assistant', text: 'A suggestion.', contextSource: { kind: 'general', key: 'general', avatar: 'Nova.png' }, sharedAvatar: 'Kit.png' };
    assert.equal(store.testExports.normaliseMessage(input, { allowInternalKeys: true }).sharedAvatar, undefined);
    assert.equal(store.testExports.normaliseMessage({ ...input, sharedAvatar: 'Nova.png' }, { allowInternalKeys: true }).sharedAvatar, 'Nova.png');
});

test('chat message origins and imported origins omit storage scope while retaining exact chat identity', async t => {
    const a = account(t);
    const source = { kind: 'roleplay', key: 'character:Nova.png:Source', label: 'Nova', scope: { kind: 'character', id: 'Nova.png' } };
    const session = a.mutate(source, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    registerScratchpadJobs({ generate: async () => ({ text: 'A scoped answer.' }) });
    const body = sendBody(session, { source });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    for (const message of a.read(source).sessions[0].messages) {
        assert.equal(message.contextSource.scope, undefined);
        assert.equal(message.contextSource.key, source.key);
    }
    const imported = a.mutate(source, bucket => store.createSession(bucket, { messages: [{ role: 'assistant', text: 'Imported.' }] }));
    assert.equal(imported.messages[0].contextSource.scope, undefined);
    assert.equal(imported.messages[0].contextSource.key, source.key);
});

test('a custom prompt saved from General defaults does not duplicate its context notice', () => {
    const options = { assistant: 'miso', sourceKind: 'general', userName: 'User', capabilities: {} };
    const defaults = buildScratchpadSystemPrompt(options).text;
    const saved = buildScratchpadSystemPrompt({ ...options, customPrompt: defaults }).text;
    assert.equal(saved.match(/No story chat is open/g)?.length, 1);
});

test('an ordinary text reply survives an invalid shared image target', async t => {
    const a = account(t);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async () => ({ text: 'A plain answer.' }) });
    // A very long name is shortened and a malformed avatar is dropped, so neither fails the send.
    const body = sendBody(session, { targets: [{ avatar: 'Nova.png', name: 'N'.repeat(500) }, { avatar: '../bad.png', name: 'Bad' }] });
    const request = jobs.normaliseReplyRequest(body);
    assert.deepEqual(request.targets, [{ avatar: 'Nova.png', name: 'N'.repeat(200) }]);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
});

test('General sources strictly validate their one storage key and optional context', () => {
    assert.deepEqual(store.normaliseSource({ ...GENERAL, avatar: 'Nova.png', unexpected: 'ignored' }), { ...GENERAL, avatar: 'Nova.png' });
    for (const changed of [{ key: 'other' }, { key: 'shared:character:Nova.png' }, { scope: { kind: 'character', id: 'Nova.png' } },
        { legacyKey: 'character:Nova.png:chat' }, { avatar: '../Nova.png' }, { avatar: 'Nova.txt' }, { avatar: 'N\n.png' },
        { avatar: 'n'.repeat(256) + '.png' }, { contextMode: 'home' }, { personaId: '../User.png' }, { personaId: 'u'.repeat(257) }]) {
        assert.throws(() => store.normaliseSource({ ...GENERAL, ...changed }), { code: 'SCRATCHPAD_SOURCE_INVALID' });
        assert.throws(() => store.normaliseSource({ ...GENERAL, ...changed }, { allowInternalKeys: true }), { code: 'SCRATCHPAD_SOURCE_INVALID' });
    }
});

test('General keeps one account-owned list, context origins and ordinary session limits and cleanup', t => {
    const a = account(t), b = account(t);
    const selected = { ...GENERAL, avatar: 'Nova.png' };
    const session = a.mutate(selected, bucket => store.createSession(bucket, { name: 'General ideas', messages: [{ role: 'user', text: 'An idea.' }] }));
    assert.equal(a.read(GENERAL).sessions[0].id, session.id);
    assert.deepEqual(a.read(GENERAL).sessions[0].messages[0].contextSource, selected);
    assert.equal(b.read(GENERAL).sessions.length, 0);
    const file = JSON.parse(fs.readFileSync(store.scratchpadFile(a.directories.root, GENERAL), 'utf8'));
    assert.deepEqual(file.source, { kind: 'general', key: 'general', label: 'General Scratchpad' });
    a.mutate(GENERAL, bucket => {
        for (let i = 1; i < store.MAX_SESSIONS; i++) store.createSession(bucket);
        bucket.sessions.forEach((item, index) => { item.updated = new Date(1700000000000 - index * 1000).toISOString(); });
        assert.throws(() => store.createSession(bucket), { code: 'SCRATCHPAD_SESSION_LIMIT' });
    });
    store.withScratchpad(a.base, lease => store.updateCleanupLocked(lease, { enabled: true, keep: 1 }));
    a.mutate(GENERAL, () => {});
    assert.equal(a.read(GENERAL).sessions.length, 1);
    assert.equal(b.read(GENERAL).cleanup.enabled, false);
});

test('Scratchpad explains the complete existing-character field contract', () => {
    const result = buildScratchpadSystemPrompt({ assistant: 'miso', gender: 'neutral', sourceKind: 'general', userName: 'Kris', capabilities: { character: true } });
    for (const field of ['character_version', 'group_only_greetings', 'extensions.depth_prompt.prompt', 'extensions.depth_prompt.depth', 'extensions.depth_prompt.role', 'extensions.talkativeness', 'extensions.fav', 'extensions.world']) {
        assert.ok(result.text.includes(field), `Missing ${field}`);
    }
    assert.match(result.text, /without moving its file or chats/);
});

test('General prompts and custom prompts describe no story, disable chat changes and offer lore changes only for a hand-shared book', () => {
    const shared = buildScratchpadSystemPrompt({ assistant: 'miso', gender: 'neutral', sourceKind: 'general', userName: 'Kris',
        capabilities: { chat: true, lore: true } }).text;
    assert.match(shared, /shared one lorebook by hand/);
    assert.match(shared, /Lorebook entries \(only/);
    assert.doesNotMatch(shared, /Story chat messages \(use|Never propose story message or lorebook edits here/);
    for (const customPrompt of [undefined, 'MY-CUSTOM-VOICE']) {
        const result = buildScratchpadSystemPrompt({ assistant: 'miso', gender: 'neutral', sourceKind: 'general', userName: 'Kris',
            customPrompt, capabilities: { chat: true } });
        assert.match(result.text, /General Scratchpad/);
        assert.match(result.text, /No story chat is open/);
        assert.doesNotMatch(result.text, /Story chat messages \(use|Lorebook entries \(only|shared one lorebook by hand/);
        if (customPrompt) assert.ok(result.text.startsWith(customPrompt));
        assert.match(result.text, /create-character|new character/i);
    }
    const messages = buildScratchpadMessages({ system: 'System', context: 'No chat.', history: [], text: 'Help.' });
    assert.equal(messages[2].content, 'I have read the shared context. What would you like to work on?');
});

for (const roundTable of [false, true]) {
    test(`General replies complete and reopen without chat files, round table=${roundTable}`, async t => {
        const a = account(t);
        fs.rmSync(a.directories.chats, { recursive: true, force: true });
        const source = { ...GENERAL, avatar: 'Nova.png' };
        const session = a.mutate(source, bucket => store.createSession(bucket, { settings: { roundTable, connection: { kind: 'profile', profileId: 'saved' } } }));
        const seen = [];
        registerScratchpadJobs({ generate: async options => { seen.push(options); return { text: 'General answer.' }; } });
        const body = sendBody(session, { source, context: 'General Scratchpad: no story chat is open.', text: 'Help me decide.' });
        const input = jobs.normaliseReplyRequest(body);
        assert.equal(input.capabilities.chat, false);
        assert.deepEqual(input.capabilities.members, []);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        assert.equal(seen.length, roundTable ? 3 : 1);
        assert.ok(seen.every(options => options.binding.kind === 'profile' && options.messages[0].content.includes('General Scratchpad')));
        assert.ok(seen.every(options => !options.messages[0].content.includes('Lorebook entries (only')));
        const saved = a.read(GENERAL).sessions[0];
        const reply = saved.messages.at(-1);
        assert.deepEqual(reply.contextSource, source);
        assert.equal(reply.sharedAvatar, 'Nova.png');
        assert.equal(reply.state, 'done');
        for (const changed of [{ avatar: 'Kit.png' }, { personaId: 'Other.png' }, { contextMode: 'conversation' }]) {
            await assert.rejects(acceptScratchpadReply(a.request({}), sendBody(session, { source: { ...source, ...changed }, regenerate: reply.id })), { code: 'SCRATCHPAD_REGENERATE_INVALID' });
        }
        const again = await acceptScratchpadReply(a.request({}), sendBody(session, { source, regenerate: reply.id }));
        await runJob(getJob(a.directories, again.job.id));
        assert.equal(a.read(GENERAL).sessions[0].messages.length, saved.messages.length);
    });
}

test('General cancellation remains in its original list and a new context may start a new message', async t => {
    const a = account(t);
    const session = a.mutate(GENERAL, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    const accepted = await acceptScratchpadReply(a.request({}), sendBody(session, { source: GENERAL }));
    requestCancellation(a.directories, accepted.job.id, { reason: 'user' });
    const projected = store.projectPending(a.read(GENERAL), id => getJob(a.directories, id));
    assert.equal(projected.sessions[0].messages.at(-1).state, 'failed');
    assert.equal(a.read(SOURCE).sessions.length, 0);
    const changed = { ...GENERAL, personaId: 'Other.png' };
    const next = await acceptScratchpadReply(a.request({}), sendBody(session, { source: changed }));
    registerScratchpadJobs({ generate: async () => ({ text: 'New context.' }) });
    await runJob(getJob(a.directories, next.job.id));
    assert.equal(a.read(GENERAL).sessions[0].messages.at(-1).contextSource.personaId, 'Other.png');
});

test('General uses a saved Text Completion profile and builds the real provider prompt without a chat file', async t => {
    const a = account(t);
    fs.rmSync(a.directories.chats, { recursive: true, force: true });
    const filename = path.join(a.directories.root, SETTINGS_FILE);
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    settings.extension_settings.connectionManager.profiles = [{ id: 'text', api: 'llamacpp', mode: 'tc', 'api-url': 'http://127.0.0.1:6000' }];
    settings.textgenerationwebui_settings = { type: 'llamacpp', banned_tokens: '', global_banned_tokens: '', dry_sequence_breakers: '[]' };
    settings.power_user = { instruct: { enabled: false }, custom_stopping_strings: '[]' };
    settings.max_context = 8192;
    fs.writeFileSync(filename, JSON.stringify(settings));
    const session = a.mutate(GENERAL, bucket => store.createSession(bucket, { settings: { prefill: 'Answer: ', maxTokens: 256, stream: false, connection: { kind: 'profile', profileId: 'text' } } }));
    let calls = 0;
    registerScratchpadJobs({ generate: options => runChatProfile({ ...options, fetch: async (_url, request) => {
        calls++;
        const body = JSON.parse(request.body);
        assert.match(body.prompt, /General Scratchpad/);
        assert.match(body.prompt, /No story chat is open/);
        assert.match(body.prompt, /TEXT-GENERAL-QUESTION/);
        assert.ok(body.prompt.endsWith('Answer: '), 'the text connection continues the prefill');
        assert.equal(body.n_predict, 256);
        return new Response(JSON.stringify({ choices: [{ text: 'General TC answer.' }] }));
    } }) });
    const body = sendBody(session, { source: GENERAL, text: 'TEXT-GENERAL-QUESTION', context: 'General Scratchpad: no story chat is open.' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(getJob(a.directories, accepted.job.id).state, 'completed', JSON.stringify(getJob(a.directories, accepted.job.id).error));
    assert.equal(calls, 1);
    assert.equal(a.read(GENERAL).sessions[0].messages.at(-1).text, 'Answer: General TC answer.');
});

test('assistant libraries are account-owned, validate profiles and reject stale saves without losing edits', t => {
    const a = account(t), b = account(t);
    const saved = saveAssistant(a, { name: 'Jun', personality: 'Patient and direct.', avatar: '' });
    assert.match(saved.assistant.id, /^assistant_[a-f0-9]{24}$/);
    assert.equal(store.withScratchpad(b.base, readAssistantsLocked).assistants.length, 0);
    assert.throws(() => saveAssistant(a, { ...saved.assistant, personality: 'Stale' }, 0), error => error.status === 409);
    for (const input of [{ name: '', personality: 'Valid' }, { name: 'Jun', personality: '' },
        { name: 'Jun', personality: '字'.repeat(22000) }, { name: 'Jun', personality: 'Valid', avatar: 'data:image/svg+xml;base64,AAAA' }]) {
        assert.throws(() => saveAssistant(a, input), error => error.code === 'SCRATCHPAD_ASSISTANT_INVALID');
    }
    assert.throws(() => resolveAssistant({ assistants: [] }, saved.assistant.id), /unavailable/);
    assert.equal(store.withScratchpad(a.base, readAssistantsLocked).assistants[0].personality, 'Patient and direct.');
    const file = path.join(a.directories.root, 'scratchpad', 'assistants.json');
    fs.writeFileSync(file, '{broken');
    assert.throws(() => saveAssistant(a, saved.assistant), error => error.code === 'SCRATCHPAD_ASSISTANTS_DAMAGED');
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('character-card assistants copy characterisation and a metadata-free portrait without changing the card', async t => {
    const a = account(t);
    const filename = path.join(a.directories.characters, 'Nova.png');
    const before = fs.readFileSync(filename);
    const card = store.withScratchpad(a.base, lease => readAssistantCardLocked(lease, 'Nova.png'));
    assert.equal(card.profile.name, 'Nova');
    const avatar = await assistantPortrait(card.bytes);
    assert.match(avatar, /^data:image\/jpeg;base64,/);
    const saved = saveAssistant(a, { ...card.profile, avatar });
    assert.ok(saved.assistant.personality.trim());
    assert.deepEqual(fs.readFileSync(filename), before);
    assert.throws(() => store.withScratchpad(a.base, lease => readAssistantCardLocked(lease, '../Nova.png')));
    await assert.rejects(assistantPortrait(Buffer.from('not an image')), /could not be read/);
});

test('long character cards are shortened to fit an assistant instead of being refused', t => {
    const a = account(t);
    fs.writeFileSync(path.join(a.directories.characters, 'Long.png'), writeCard(png, JSON.stringify({
        name: `${'N'.repeat(79)}😀 tail`, description: '字'.repeat(30000), mes_example: 'e'.repeat(70000),
    })));
    const card = store.withScratchpad(a.base, lease => readAssistantCardLocked(lease, 'Long.png'));
    assert.equal(card.profile.name, 'N'.repeat(79));
    assert.ok(Buffer.byteLength(card.profile.personality) <= 64000);
    assert.ok(card.profile.personality.length > 21000);
    assert.doesNotMatch(card.profile.personality, /\uFFFD/);
    assert.equal(card.profile.examples.length, 64000);
    assert.equal(saveAssistant(a, card.profile).assistant.name, 'N'.repeat(79));
});

test('deleting a library assistant needs the current revision and leaves session copies usable', t => {
    const a = account(t);
    const { assistant, library } = saveAssistant(a, { name: 'Jun', personality: 'Patient and direct.' });
    const remove = (id, revision) => store.withScratchpad(a.base, lease => deleteAssistantLocked(lease, id, revision));
    assert.throws(() => remove(assistant.id, library.revision - 1), error => error.status === 409);
    assert.throws(() => remove('miso', library.revision), error => error.status === 404);
    assert.throws(() => remove('assistant_222222222222222222222222', library.revision), error => error.status === 404);
    const deleted = remove(assistant.id, library.revision);
    assert.equal(deleted.library.assistants.length, 0);
    assert.equal(deleted.library.revision, library.revision + 1);
    assert.equal(store.withScratchpad(a.base, readAssistantsLocked).assistants.length, 0);
    assert.equal(resolveAssistant(deleted.library, assistant.id, { [assistant.id]: assistant }).personality, 'Patient and direct.');
    assert.throws(() => resolveAssistant(deleted.library, assistant.id), /unavailable/);
});

test('custom assistants keep their accepted personality, names, round-table history and portable session copies', async t => {
    const a = account(t);
    const { assistant } = saveAssistant(a, { name: 'Jun', personality: 'ORIGINAL-VOICE. Call {{user}} by name.', examples: '{{char}}: Let us check.' });
    const session = a.mutate(SOURCE, bucket => store.createSession(bucket, {
        assistant: assistant.id, settings: { assistants: { [assistant.id]: assistant }, roundTable: true, participants: ['taro', assistant.id],
            assistantConnections: { [assistant.id]: { kind: 'profile', profileId: 'saved' }, taro: { kind: 'profile', profileId: 'saved' } } },
    }));
    assert.equal(session.name, 'Jun\'s notes');
    saveInstructions(a, 'JUN-ONLY', [assistant.id]);
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push({ name: options.characterName, messages: options.messages }); return { text: 'Saved answer.' }; } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    saveAssistant(a, { ...assistant, name: 'June', personality: 'EDITED-VOICE' });
    await runJob(getJob(a.directories, accepted.job.id));
    const original = prompts.find(item => item.name === 'Jun').messages[0].content;
    assert.match(original, /ORIGINAL-VOICE/);
    assert.match(original, /Call Kris by name/);
    assert.match(original, /Jun: Let us check/);
    assert.match(original, /JUN-ONLY/);
    assert.match(original, /round table with Taro, Jun/);
    assert.doesNotMatch(original, /one of the three Neconyan assistants|EDITED-VOICE/);
    const next = sendBody(session);
    const second = await acceptScratchpadReply(a.request(next), next);
    await runJob(getJob(a.directories, second.job.id));
    assert.match(prompts.find(item => item.name === 'June').messages[0].content, /EDITED-VOICE/);
    assert.ok(prompts.filter(item => item.name === 'Taro').at(-1).messages.some(item => item.content.includes('[Earlier reply from Jun in Scratchpad]')));
    const persisted = a.read(SOURCE).sessions[0];
    assert.equal(persisted.messages.find(item => item.assistant === assistant.id).assistantName, 'Jun');
    assert.equal(persisted.settings.assistants[assistant.id].name, 'June');
    const b = account(t);
    const imported = b.mutate(SOURCE, bucket => store.createSession(bucket, persisted));
    const importedBody = sendBody(imported);
    const copy = await acceptScratchpadReply(b.request(importedBody), importedBody);
    await runJob(getJob(b.directories, copy.job.id));
    assert.equal(prompts.at(-1).name, 'June');
    assert.equal(store.withScratchpad(b.base, readAssistantsLocked).assistants.length, 0);
    assert.throws(() => store.normaliseSettings({ participants: ['miso', 'taro', 'nori', assistant.id] }), /up to three/);
});

test('global instructions are account-owned, bounded and protected against stale saves or damaged files', t => {
    const a = account(t);
    const b = account(t);
    assert.equal(readInstructions(a).text, '');
    const saved = saveInstructions(a, 'Use short paragraphs.\r\nKeep my wording.', ['nori']);
    assert.deepEqual(readInstructions(a), saved);
    assert.equal(readInstructions(b).text, '');
    const update = (input, revision = saved.revision) => store.withScratchpad(a.base, lease => updateInstructionsLocked(lease, input, revision));
    assert.throws(() => update({ ...saved, text: 'Stale' }, 0), error => error.code === 'SCRATCHPAD_INSTRUCTIONS_CHANGED');
    assert.throws(() => update({ ...saved, assistants: [] }), /Choose at least one/);
    assert.throws(() => update({ ...saved, assistants: ['unknown'] }), /Choose all assistants/);
    assert.throws(() => update({ ...saved, text: '字'.repeat(22000) }), error => error.status === 413);
    assert.throws(() => update({ ...saved, text: null }), error => error.status === 400);
    assert.deepEqual(readInstructions(a), saved);
    const filename = path.join(a.directories.root, 'scratchpad', 'global-instructions.json');
    fs.writeFileSync(filename, '{broken');
    assert.throws(() => saveInstructions(a, 'Do not overwrite'), error => error.code === 'SCRATCHPAD_INSTRUCTIONS_DAMAGED');
    assert.equal(fs.readFileSync(filename, 'utf8'), '{broken');
});

test('saved quick prompts are account-owned, ordered, bounded and protected against stale saves or damaged files', t => {
    const a = account(t);
    const b = account(t);
    const read = who => store.withScratchpad(who.base, readQuickPromptsLocked);
    const update = (prompts, revision) => store.withScratchpad(a.base, lease => updateQuickPromptsLocked(lease, prompts, revision));
    assert.deepEqual(read(a), { version: 1, revision: 0, prompts: [] });
    const saved = update([{ label: '  Recap   the scene ', text: 'Recap.\r\nKeep names.', extra: 'dropped' }, { label: 'Next beat', text: 'Suggest the next beat.' }], 0);
    assert.deepEqual(saved.prompts, [{ label: 'Recap the scene', text: 'Recap.\r\nKeep names.' }, { label: 'Next beat', text: 'Suggest the next beat.' }]);
    assert.deepEqual(read(a), saved);
    assert.deepEqual(read(b).prompts, [], 'another account sees none of them');
    const reordered = update([...saved.prompts].reverse(), saved.revision);
    assert.deepEqual(reordered.prompts.map(prompt => prompt.label), ['Next beat', 'Recap the scene']);
    assert.equal(reordered.revision, 2);
    assert.throws(() => update([], saved.revision), error => error.code === 'SCRATCHPAD_QUICK_PROMPTS_CHANGED' && error.status === 409);
    const prompt = { label: 'One', text: 'Text' };
    assert.throws(() => update(Array(MAX_QUICK_PROMPTS + 1).fill(prompt), 2), error => error.code === 'SCRATCHPAD_QUICK_PROMPTS_FULL');
    assert.throws(() => update([{ label: '字'.repeat(41), text: 'Text' }], 2), /no longer than 40 characters/);
    assert.throws(() => update([{ label: 'One', text: '字'.repeat(2700) }], 2), error => error.status === 413);
    for (const invalid of [null, 'text', [null], [{ label: 'One' }], [{ label: ' ', text: 'Text' }], [{ label: 'One', text: ' \n' }]]) {
        assert.throws(() => update(invalid, 2), error => error.code === 'SCRATCHPAD_QUICK_PROMPTS_INVALID');
    }
    assert.deepEqual(read(a), reordered);
    assert.equal(update(Array(MAX_QUICK_PROMPTS).fill({ label: '字'.repeat(40), text: 'Text' }), 2).prompts.length, MAX_QUICK_PROMPTS);
    assert.deepEqual(update([], 3).prompts, []);
    const filename = path.join(a.directories.root, 'scratchpad', 'quick-prompts.json');
    fs.writeFileSync(filename, '{broken');
    assert.throws(() => update([prompt], 4), error => error.code === 'SCRATCHPAD_QUICK_PROMPTS_DAMAGED');
    assert.equal(fs.readFileSync(filename, 'utf8'), '{broken');
});

test('saved context setups keep only portable choices, are account-owned and protected against stale saves or damaged files', t => {
    const a = account(t);
    const b = account(t);
    const read = who => store.withScratchpad(who.base, readContextSetupsLocked);
    const update = (setups, revision) => store.withScratchpad(a.base, lease => updateContextSetupsLocked(lease, setups, revision));
    assert.deepEqual(read(a), { version: 1, revision: 0, setups: [] });
    const saved = update([{
        name: '  Lean   read ',
        extra: 'dropped',
        settings: {
            depth: 4, include: { card: false, preset: true, lastPrompt: true, unknown: true }, maxTokens: 512, stream: false, webSearch: true, readLinks: true, prefill: 'Ideas:',
            picked: ['m1'], loreOverrides: { 'Book:1': 'always' }, connection: { kind: 'profile', profileId: 'saved' }, roundTable: true, notes: [],
            feedbackTone: 'harsher', assistantTones: { taro: 'critical' },
        },
    }], 0);
    assert.deepEqual(saved.setups, [{
        name: 'Lean read',
        settings: {
            depth: 4, include: { card: false, persona: true, authorsNote: true, lore: true, preset: true, hidden: false, agents: false, regex: false, cssSnippets: false, dialogueColors: false, mewmory: false, problems: false, appEvidence: false, appSource: false, lastPrompt: true, companionNotes: false, allLore: false },
            maxTokens: 512, stream: false, webSearch: true, readLinks: true, prefill: 'Ideas:', partialPrefill: '', feedbackTone: 'harsher', compareConnection: null,
        },
    }], 'the shared feedback tone travels, per-assistant tones stay with their session, and compare stays off unless the setup chose it');
    assert.deepEqual(Object.keys(saved.setups[0].settings), [...CONTEXT_SETUP_KEYS]);
    assert.deepEqual(read(a), saved);
    assert.deepEqual(read(b).setups, [], 'another account sees none of them');
    assert.throws(() => update([], 0), error => error.code === 'SCRATCHPAD_CONTEXT_SETUPS_CHANGED' && error.status === 409);
    const setup = { name: 'One', settings: {} };
    assert.throws(() => update(Array.from({ length: MAX_CONTEXT_SETUPS + 1 }, (_, index) => ({ ...setup, name: `Setup ${index}` })), 1),
        error => error.code === 'SCRATCHPAD_CONTEXT_SETUPS_FULL');
    assert.throws(() => update([{ name: '字'.repeat(41), settings: {} }], 1), /no longer than 40 characters/);
    assert.throws(() => update([setup, { name: ' one ', settings: {} }], 1), /cannot share a name/);
    for (const invalid of [null, 'text', [null], [{ name: 'One' }], [{ name: ' ', settings: {} }], [{ name: 'One', settings: [] }]]) {
        assert.throws(() => update(invalid, 1), error => error.code === 'SCRATCHPAD_CONTEXT_SETUPS_INVALID');
    }
    assert.throws(() => update([{ name: 'One', settings: { prefill: 5 } }], 1), error => error.code === 'SCRATCHPAD_PREFILL_INVALID');
    assert.deepEqual(read(a), saved);
    const session = startSession(a, { picked: ['keep'], roundTable: true });
    const applied = store.mutateBucket(a.base, SOURCE, bucket => store.updateSession(bucket, session.id, { settings: saved.setups[0].settings }));
    assert.equal(applied.settings.depth, 4);
    assert.equal(applied.settings.include.card, false);
    assert.deepEqual(applied.settings.picked, ['keep'], 'applying a setup leaves the session\'s own picks alone');
    assert.equal(applied.settings.roundTable, true);
    assert.equal(applied.settings.feedbackTone, 'harsher');
    const older = update([{ name: 'Older', settings: { depth: 6 } }], 1);
    assert.equal(Object.hasOwn(older.setups[0].settings, 'feedbackTone'), false, 'a setup saved without a tone carries none');
    const kept = store.mutateBucket(a.base, SOURCE, bucket => store.updateSession(bucket, session.id, { settings: older.setups[0].settings }));
    assert.equal(kept.settings.feedbackTone, 'harsher', 'applying an older setup leaves the session\'s tone alone');
    assert.deepEqual(update([], 2).setups, []);
    const filename = path.join(a.directories.root, 'scratchpad', 'context-setups.json');
    fs.writeFileSync(filename, '{broken');
    assert.throws(() => update([setup], 3), error => error.code === 'SCRATCHPAD_CONTEXT_SETUPS_DAMAGED');
    assert.equal(fs.readFileSync(filename, 'utf8'), '{broken');
});

test('global instructions select each round-table speaker and accepted replies keep their captured instructions', async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro', 'nori'], assistantPrompts: { taro: 'Custom Taro prompt.' } });
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push({ name: options.characterName, text: options.messages[0].content }); return { text: 'A reply.' }; } });
    saveInstructions(a, 'GLOBAL-ONE', ['taro', 'nori']);
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    saveInstructions(a, 'GLOBAL-TWO');
    const retry = await acceptScratchpadReply(a.request(body), body);
    assert.equal(retry.job.id, accepted.job.id);
    assert.equal(retry.created, false);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(prompts.length, 3);
    for (const prompt of prompts) {
        assert.equal(prompt.text.includes('GLOBAL-ONE'), prompt.name !== 'Miso');
        assert.equal(prompt.text.includes('GLOBAL-TWO'), false);
    }
    assert.match(prompts.find(prompt => prompt.name === 'Taro').text, /^Custom Taro prompt\./);
    const next = sendBody(session);
    const all = await acceptScratchpadReply(a.request(next), next);
    await runJob(getJob(a.directories, all.job.id));
    assert.ok(prompts.slice(3).every(prompt => prompt.text.includes('GLOBAL-TWO')));
    // Regeneration follows the original speaker, even after the active assistant changes.
    const taroReply = a.read(SOURCE).sessions[0].messages.filter(message => message.assistant === 'taro').at(-1);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { assistant: 'miso' }));
    saveInstructions(a, 'TARO-ONLY', ['taro']);
    const regenerated = sendBody(session, { text: undefined, regenerate: taroReply.id });
    const replacement = await acceptScratchpadReply(a.request(regenerated), regenerated);
    await runJob(getJob(a.directories, replacement.job.id));
    assert.equal(prompts.at(-1).name, 'Taro');
    assert.match(prompts.at(-1).text, /TARO-ONLY/);
    const versions = replySwipes(a.read(SOURCE).sessions[0].messages.filter(message => message.assistant === 'taro').at(-1));
    assert.deepEqual(versions.map(message => message.assistant), ['taro', 'taro']);
    assert.equal(versions[0].id, taroReply.id);
});

test('global instructions reach existing and new sessions across source kinds and blank text disables them', async t => {
    const a = account(t);
    const old = startSession(a);
    saveInstructions(a, 'EVERYWHERE');
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push(options.messages[0].content); return { text: 'A reply.' }; } });
    for (const source of [SOURCE, OTHER, { kind: 'notebook', key: 'note-global-test', label: 'Note' }]) {
        const session = source === SOURCE ? old : a.mutate(source, bucket => store.createSession(bucket, { assistant: 'miso', settings: old.settings }));
        const body = sendBody(session, { source });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.match(prompts.at(-1), /EVERYWHERE/);
        assert.equal(JSON.stringify(a.read(source)).includes('EVERYWHERE'), false, 'global text is not copied into session data');
    }
    saveInstructions(a, '  \n');
    const body = sendBody(old);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.doesNotMatch(prompts.at(-1), /global Scratchpad instructions|EVERYWHERE/);
});

test('changing global instructions during preparation rejects the send before messages are added', async t => {
    const a = account(t);
    const session = startSession(a);
    saveInstructions(a, 'Before');
    const body = sendBody(session);
    const sending = acceptScratchpadReply(a.request(body), body);
    saveInstructions(a, 'After');
    await assert.rejects(sending, error => error.code === 'SCRATCHPAD_INSTRUCTIONS_CHANGED');
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 0);
});

test('a reply accepted with the old filename still settles after a protected chat rename', async t => {
    const a = account(t);
    const id = readRoleplayChat(a.f.scope, a.f.locator).instanceId;
    const legacy = { kind: 'roleplay', key: `character:${a.f.locator.avatar}:${a.f.locator.chat}`, label: 'Old chat' };
    const session = a.mutate(legacy, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    registerScratchpadJobs({ generate: async () => ({ text: 'This unfinished reply was kept.' }) });
    const body = sendBody(session, { source: legacy });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    store.withScratchpad(a.base, lease => commitRoleplayLifecycleLocked(lease, { operationKey: 'rename-with-old-job', action: 'chat-rename',
        intent: { chat: 'Renamed' }, steps: [{ op: 'move', kind: 'chat', locator: a.f.locator, destination: { ...a.f.locator, chat: 'Renamed' } }] }, roleplayNativeHost));
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
    const source = { kind: 'roleplay', key: `roleplay:${id}`, legacyKey: `character:${a.f.locator.avatar}:Renamed`, label: 'Renamed' };
    const messages = a.read(source).sessions[0].messages;
    assert.equal(messages[1].state, 'done');
    assert.equal(messages[1].text, 'This unfinished reply was kept.');
    assert.equal(a.read(legacy).sessions[0].messages[1].id, messages[1].id);
});

test('a Bun request-only abort releases Scratchpad preview checks without cancelling its reply', async t => {
    const a = account(t);
    const accepted = await acceptScratchpadReply(a.request({}), sendBody(startSession(a)));
    const request = Object.assign(new EventEmitter(), a.request({}), { params: { id: accepted.job.id } });
    const writes = [];
    const response = Object.assign(new EventEmitter(), {
        set: () => response, flushHeaders() {}, write: value => writes.push(value), end() { this.writableEnded = true; },
    });
    const timers = new Set();
    const clearInterval = globalThis.clearInterval;
    t.mock.method(globalThis, 'setInterval', callback => { timers.add(callback); return callback; });
    t.mock.method(globalThis, 'clearInterval', timer => { if (!timers.delete(timer)) clearInterval(timer); });
    try {
        router.stack.find(layer => layer.route?.path === '/preview/:id').route.stack[0].handle(request, response);
        assert.equal(timers.size, 1);
        request.emit('aborted');
        assert.equal(timers.size, 0);
        const before = writes.length;
        publishScratchpadPreview(a.base.owner, accepted.job.id, { stage: 'generating', text: 'Still working' });
        await new Promise(resolve => setTimeout(resolve, 80));
        assert.equal(writes.length, before);
        assert.equal(getJob(a.directories, accepted.job.id).cancellation.requested, false);
        response.emit('finish');
    } finally { response.emit('close'); }
});

test('a reply runs as a server job, streams a preview and settles into the saved session', async t => {
    const a = account(t);
    const session = startSession(a);
    let seen;
    registerScratchpadJobs({ generate: async options => {
        seen = options;
        options.onStream({ text: 'Nova is', reasoning: 'thinking' });
        assert.equal(readScratchpadPreview(a.f.scope.owner, options.jobContext.job.id).text, 'Nova is');
        options.onStream({ text: 'Nova is hiding' });
        assert.equal(readScratchpadPreview(a.f.scope.owner, options.jobContext.job.id).reasoning, 'thinking', 'text-only chunks keep the thinking preview');
        return { text: '  Nova is hiding the letter.  ', response: { choices: [{ message: { reasoning_content: 'thought it through' } }] } };
    } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    assert.equal(accepted.created, true);
    const pending = accepted.bucket.sessions[0].messages;
    assert.deepEqual(pending.map(message => [message.role, message.state ?? null]), [['user', null], ['assistant', 'pending']]);

    const again = await acceptScratchpadReply(a.request(body), body);
    assert.equal(again.created, false);
    assert.equal(again.job.id, accepted.job.id, 'a retried send returns the same job instead of sending twice');
    await assert.rejects(acceptScratchpadReply(a.request(sendBody(session)), sendBody(session)), error => error.code === 'SCRATCHPAD_REPLY_PENDING');

    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
    const [user, reply] = a.read(SOURCE).sessions[0].messages;
    assert.equal(user.text, 'What is Nova hiding in this scene?');
    assert.ok(user.token_count > 0, 'the sent message keeps its own token count');
    assert.equal(reply.state, 'done');
    assert.equal(reply.text, 'Nova is hiding the letter.');
    assert.equal(reply.reasoning, 'thought it through');
    assert.ok(reply.token_count > 0);
    assert.ok(reply.reasoning_tokens > 0);
    assert.equal(reply.assistant, 'taro');
    assert.equal(seen.binding.kind, 'profile');
    assert.equal(seen.stream, true);
    assert.equal(seen.maxTokens, 32000, 'new sessions send the new reply limit to the model');
    assert.equal(seen.preparedMessages, true);
    assert.equal(seen.characterName, 'Taro');
    assert.equal(seen.macroEnvironment.extra.characterScope, 'none', 'Scratchpad never speaks as a chat character, so character output rules are skipped');
    assert.match(seen.messages[0].content, /You are Taro/);
    assert.match(seen.messages[1].content, /<story_context>\n#1 User: Original/);
    assert.equal(seen.messages.at(-1).content, 'What is Nova hiding in this scene?');
    assert.deepEqual(readArtifact(a.directories, accepted.job.id, 'result'), { replyId: reply.id, sessionId: session.id });
});

for (const stream of [true, false]) {
    test(`long answers and thinking survive saving and reopening with streaming=${stream}`, async t => {
        const a = account(t);
        const session = startSession(a, { stream });
        const text = 'A complete paragraph. '.repeat(6000) + 'The final answer sentence.';
        const reasoning = 'Checking another detail. '.repeat(8000) + 'The final thinking sentence.';
        assert.ok(Buffer.byteLength(text) > 64 * 1024);
        assert.ok(Buffer.byteLength(reasoning) > 64 * 1024);
        registerScratchpadJobs({ generate: async options => {
            assert.equal(options.stream, stream);
            if (stream) options.onStream({ text, reasoning });
            return { text, response: { choices: [{ message: { content: text, reasoning_content: reasoning } }] } };
        } });
        const body = sendBody(session);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        const reply = a.read(SOURCE).sessions[0].messages.at(-1);
        assert.equal(reply.text, text);
        assert.equal(reply.reasoning, reasoning);
        assert.equal(reply.state, 'done');
    });
}

for (const roundTable of [false, true]) {
    test(`streaming off is captured for every accepted reply, round table=${roundTable}`, async t => {
        const a = account(t);
        const session = startSession(a, { stream: false, roundTable });
        assert.equal(a.read(SOURCE).sessions[0].settings.stream, false);
        let calls = 0;
        registerScratchpadJobs({ generate: async options => {
            calls++;
            assert.equal(options.stream, false);
            options.onStream({ text: 'Do not show a partial reply.', reasoning: 'Private until finished.' });
            const preview = readScratchpadPreview(a.f.scope.owner, options.jobContext.job.id);
            for (const reply of preview.replies ? Object.values(preview.replies) : [preview]) {
                if (reply.stage === 'generating') assert.equal(reply.text + reply.reasoning, '');
            }
            return { text: 'Finished reply.', response: { choices: [{ message: { reasoning_content: 'Finished thinking.' } }] } };
        } });
        const body = sendBody(session);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { stream: true } }));
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        assert.equal(calls, roundTable ? 3 : 1);
        for (const reply of a.read(SOURCE).sessions[0].messages.filter(message => message.role === 'assistant')) {
            assert.equal(reply.text, 'Finished reply.');
            assert.equal(reply.reasoning, 'Finished thinking.');
        }
    });
}

test('streaming defaults on and a saved choice survives unrelated settings and new sessions', t => {
    const a = account(t);
    assert.equal(store.normaliseSettings({}).stream, true);
    assert.equal(store.normaliseSettings({ stream: 'false' }).stream, true);
    const session = startSession(a, { stream: false });
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { depth: 3 } }));
    assert.equal(a.read(SOURCE).sessions[0].settings.stream, false);
    const next = a.mutate(SOURCE, bucket => store.createSession(bucket));
    assert.equal(next.settings.stream, false);
});

test('sharing the current preset starts off, is saved when chosen and carries to new sessions', t => {
    assert.equal(store.defaultSettings().include.preset, false);
    assert.equal(store.normaliseSettings({ include: { card: false } }).include.preset, false);
    assert.equal(store.normaliseSettings({ include: { preset: 'true' } }).include.preset, false);
    const a = account(t);
    const session = startSession(a, {});
    assert.equal(session.settings.include.preset, false);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { include: { preset: true } } }));
    const saved = a.read(SOURCE).sessions[0].settings.include;
    assert.equal(saved.preset, true);
    assert.equal(saved.card, true);
    const next = a.mutate(SOURCE, bucket => store.createSession(bucket));
    assert.equal(next.settings.include.preset, true);
});

test('the reply limit defaults to 32000 without replacing saved limits', t => {
    assert.equal(store.normaliseSettings({}).maxTokens, 32000);
    assert.equal(store.normaliseSettings({ maxTokens: 'invalid' }).maxTokens, 32000);
    const saved = { ...store.defaultSettings(), maxTokens: 16000, depth: 3 };
    for (const invalid of ['invalid', '', '  ', null]) {
        assert.equal(store.normaliseSettings({ maxTokens: invalid }, saved).maxTokens, 16000, 'an invalid limit keeps the saved value');
        assert.equal(store.normaliseSettings({ depth: invalid }, saved).depth, 3, 'an invalid depth keeps the saved value');
    }
    const a = account(t);
    const session = startSession(a, { maxTokens: 16000 });
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { stream: false } }));
    assert.equal(a.read(SOURCE).sessions[0].settings.maxTokens, 16000);
    assert.equal(a.mutate(SOURCE, bucket => store.createSession(bucket)).settings.maxTokens, 16000);
});

test('the web search switch starts off, is saved and carries to new sessions', t => {
    assert.equal(store.normaliseSettings({}).webSearch, false);
    const a = account(t);
    const session = startSession(a, { webSearch: true });
    assert.equal(a.read(SOURCE).sessions[0].settings.webSearch, true);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { webSearch: false } }));
    assert.equal(a.read(SOURCE).sessions[0].settings.webSearch, false);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { webSearch: true } }));
    assert.equal(a.mutate(SOURCE, bucket => store.createSession(bucket)).settings.webSearch, true);
});

test('long replies fit with room to spare and a full Scratchpad file explains what to do', t => {
    const a = account(t);
    const session = startSession(a);
    const long = 'x'.repeat(store.MAX_MESSAGE_BYTES);
    a.mutate(SOURCE, bucket => {
        const target = bucket.sessions.find(item => item.id === session.id);
        for (let index = 0; index < 6; index++) {
            target.messages.push({ id: `long-${index}`, role: 'assistant', assistant: 'taro', state: 'done', text: long, reasoning: long, created: new Date().toISOString() });
        }
    });
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 6);
    assert.throws(() => a.mutate(SOURCE, bucket => {
        const target = bucket.sessions.find(item => item.id === session.id);
        for (let index = 6; index < 10; index++) {
            target.messages.push({ id: `long-${index}`, role: 'assistant', assistant: 'taro', state: 'done', text: long, reasoning: long, created: new Date().toISOString() });
        }
    }), error => error.code === 'SCRATCHPAD_STORAGE_FULL' && error.status === 413 && /Delete old sessions/.test(error.message)
        && /automatic cleanup/.test(error.message));
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 6);
});

function datedSessions(a, count) {
    const ids = [];
    for (let index = 0; index < count; index++) ids.push(a.mutate(SOURCE, bucket => store.createSession(bucket)).id);
    a.mutate(SOURCE, bucket => {
        for (const session of bucket.sessions) session.updated = `2026-01-${String(ids.indexOf(session.id) + 1).padStart(2, '0')}T00:00:00.000Z`;
    });
    return ids;
}

test('automatic cleanup is off by default and keeps a sensible number of sessions', () => {
    assert.deepEqual(store.normaliseCleanup(undefined), { enabled: false, keep: 10 });
    assert.deepEqual(store.normaliseCleanup({ enabled: 'yes', keep: 'many' }), { enabled: false, keep: 10 });
    assert.equal(store.normaliseCleanup({ keep: 0 }).keep, 1);
    assert.equal(store.normaliseCleanup({ keep: 999 }).keep, store.MAX_SESSIONS);
    assert.deepEqual(store.normaliseCleanup({ keep: 4 }, { enabled: true, keep: 7 }), { enabled: true, keep: 4 });
});

test('cleanup is shared by existing and future chats and notes, but not other accounts', t => {
    const a = account(t), b = account(t);
    datedSessions(a, 4);
    const stale = a.read(SOURCE);
    a.mutate(OTHER, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: 2 }));
    const cleanup = JSON.parse(fs.readFileSync(path.join(a.directories.root, 'scratchpad', 'cleanup.json'), 'utf8'));
    assert.deepEqual(cleanup, { version: 1, shared: true, enabled: true, keep: 2 });
    assert.equal(fs.existsSync(store.scratchpadFile(a.directories.root, OTHER)), false);
    for (const source of [SOURCE, OTHER, { kind: 'notebook', key: 'note-1' }, { ...SOURCE, key: 'future-chat' }]) {
        assert.deepEqual(a.read(source).cleanup, { enabled: true, keep: 2 });
    }
    assert.deepEqual(b.read(SOURCE).cleanup, store.defaultCleanup());
    // Reading another chat does not delete anything. Its next save uses the shared choice,
    // even if that caller retained an older bucket (as a background operation might).
    assert.equal(a.read(SOURCE).sessions.length, 4);
    store.withScratchpad(a.base, lease => store.writeBucketLocked(lease, stale));
    assert.equal(a.read(SOURCE).sessions.length, 2);
    assert.equal(JSON.parse(fs.readFileSync(store.scratchpadFile(a.directories.root, SOURCE))).cleanup, undefined);
    a.mutate(OTHER, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: false }));
    a.mutate(SOURCE, bucket => store.createSession(bucket));
    assert.equal(a.read(SOURCE).sessions.length, 3);
    assert.deepEqual(a.read(SOURCE).cleanup, { enabled: false, keep: 2 });
});

test('legacy per-chat cleanup cannot enable or override the shared choice', t => {
    const a = account(t);
    datedSessions(a, 4);
    const filename = store.scratchpadFile(a.directories.root, SOURCE);
    const legacy = JSON.parse(fs.readFileSync(filename));
    legacy.cleanup = { enabled: true, keep: 1 };
    fs.writeFileSync(filename, JSON.stringify(legacy));
    assert.deepEqual(a.read(SOURCE).cleanup, store.defaultCleanup());
    a.mutate(SOURCE, () => {});
    assert.equal(a.read(SOURCE).sessions.length, 4);
    a.mutate(OTHER, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: 3 }));
    fs.writeFileSync(filename, JSON.stringify(legacy));
    assert.deepEqual(a.read(SOURCE).cleanup, { enabled: true, keep: 3 });
    a.mutate(SOURCE, () => {});
    assert.equal(a.read(SOURCE).sessions.length, 3);
});

test('a stale bucket cannot re-enable cleanup after another chat disables it', t => {
    const a = account(t);
    datedSessions(a, 4);
    a.mutate(OTHER, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: 1 }));
    const stale = a.read(SOURCE);
    a.mutate(OTHER, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: false }));
    store.withScratchpad(a.base, lease => store.writeBucketLocked(lease, stale));
    assert.equal(a.read(SOURCE).sessions.length, 4);
    assert.deepEqual(a.read(SOURCE).cleanup, { enabled: false, keep: 1 });
});

test('damaged shared cleanup settings are kept rather than replaced or applied', t => {
    const a = account(t);
    datedSessions(a, 3);
    const filename = path.join(a.directories.root, 'scratchpad', 'cleanup.json');
    for (const damaged of ['{', '{"version":2,"enabled":true,"keep":1}', '{"version":3,"enabled":true,"keep":1}', '{"version":1,"enabled":true,"keep":0}']) {
        fs.writeFileSync(filename, damaged);
        assert.throws(() => a.read(SOURCE), error => error.code === 'SCRATCHPAD_CLEANUP_DAMAGED');
        assert.throws(() => store.withScratchpad(a.base, lease => store.updateCleanupLocked(lease, { enabled: false })),
            error => error.code === 'SCRATCHPAD_CLEANUP_DAMAGED');
        assert.equal(fs.readFileSync(filename, 'utf8'), damaged);
    }
    fs.unlinkSync(filename);
    assert.equal(a.read(SOURCE).sessions.length, 3);
});

test('automatic cleanup keeps the newest sessions and never the open one', t => {
    const a = account(t);
    const ids = datedSessions(a, 5);
    a.mutate(SOURCE, bucket => store.activateSession(bucket, ids[0]));
    assert.equal(a.read(SOURCE).sessions.length, 5);
    a.mutate(SOURCE, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: 3 }));
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id).sort(), [ids[0], ids[3], ids[4]].sort());
    a.mutate(SOURCE, (bucket, lease) => store.updateCleanupLocked(lease, { keep: 1 }));
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id).sort(), [ids[0], ids[4]].sort());
    const saved = a.read(SOURCE);
    assert.deepEqual(saved.cleanup, { enabled: true, keep: 1 });
});

test('automatic cleanup never deletes a session with a reply in progress', t => {
    const a = account(t);
    const ids = datedSessions(a, 3);
    a.mutate(SOURCE, (bucket, lease) => {
        bucket.sessions.find(session => session.id === ids[0]).messages.push({ id: 'waiting', role: 'assistant', state: 'pending', jobId: 'job-1', text: '' });
        store.updateCleanupLocked(lease, { enabled: true, keep: 1 });
    });
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id).sort(), [ids[0], ids[2]].sort());
});

test('pinned sessions survive automatic cleanup, temporary sessions cannot be pinned and pinning is not use', t => {
    const a = account(t);
    const ids = datedSessions(a, 4);
    const before = a.read(SOURCE).sessions.find(session => session.id === ids[0]).updated;
    a.mutate(SOURCE, bucket => store.updateSession(bucket, ids[0], { pinned: true }));
    const pinned = a.read(SOURCE).sessions.find(session => session.id === ids[0]);
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.updated, before, 'pinning does not make an old session look recent');
    a.mutate(SOURCE, bucket => store.activateSession(bucket, ids[3]));
    a.mutate(SOURCE, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: 1 }));
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id).sort(), [ids[0], ids[3]].sort());
    a.mutate(SOURCE, bucket => store.updateSession(bucket, ids[0], { pinned: false }));
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id), [ids[3]], 'an unpinned session is ordinary again');

    const temporary = a.mutate(SOURCE, bucket => store.createSession(bucket, { temporary: true, pinned: true }));
    assert.equal(temporary.pinned, false, 'new and imported sessions start unpinned');
    assert.throws(() => a.mutate(SOURCE, bucket => store.updateSession(bucket, temporary.id, { pinned: true })), error => error.code === 'SCRATCHPAD_PIN_TEMPORARY');
    const kept = a.mutate(SOURCE, bucket => store.createSession(bucket));
    a.mutate(SOURCE, bucket => store.updateSession(bucket, kept.id, { pinned: true }));
    a.mutate(SOURCE, bucket => store.updateSession(bucket, kept.id, { temporary: true }));
    assert.equal(a.read(SOURCE).sessions.find(session => session.id === kept.id).pinned, false, 'a session made temporary loses its pin');
    assert.equal(store.normaliseBucket({ version: 1, sessions: [{ id: 'old', messages: [] }] }, SOURCE).sessions[0].pinned, false);
});

test('a session takes its name from the first message unless the owner named it', async t => {
    const a = account(t);
    assert.equal(store.titleFromMessage('  \n**Why** does   the _lighthouse_ keeper lie?\nSecond line'), 'Why does the lighthouse keeper lie?');
    assert.equal(store.titleFromMessage('Compare the three endings we discussed for the harbour chapter and pick one'), 'Compare the three endings we discussed for the…');
    assert.equal(store.titleFromMessage('x'.repeat(80)), `${'x'.repeat(48)}…`);
    assert.equal(store.titleFromMessage('```js\nconst a = 1;\n```'), 'const a = 1;');
    assert.equal(store.titleFromMessage('  \n '), '');

    const session = startSession(a);
    const first = sendBody(session, { text: 'Who knows about the letter?' });
    await acceptScratchpadReply(a.request(first), first);
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).name, 'Who knows about the letter?');
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).automaticName, true);

    const named = a.mutate(SOURCE, bucket => store.createSession(bucket, { name: 'My plan' }));
    const second = sendBody(named, { text: 'This must not rename it.' });
    await acceptScratchpadReply(a.request(second), second);
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === named.id).name, 'My plan');

    const bucket = store.emptyBucket(SOURCE);
    const later = store.createSession(bucket);
    later.messages.push({ id: 'q', role: 'user', text: 'Earlier question' });
    store.nameFromFirstMessage(later, 'A later message');
    assert.equal(later.name, 'Miso\'s notes', 'only the first message names a session');
});

test('automatic cleanup makes room for a new session at the session limit', t => {
    const a = account(t);
    datedSessions(a, store.MAX_SESSIONS);
    assert.throws(() => a.mutate(SOURCE, bucket => store.createSession(bucket)), error => error.code === 'SCRATCHPAD_SESSION_LIMIT');
    a.mutate(SOURCE, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true, keep: store.MAX_SESSIONS }));
    const created = a.mutate(SOURCE, bucket => store.createSession(bucket));
    const saved = a.read(SOURCE);
    assert.equal(saved.sessions.length, store.MAX_SESSIONS);
    assert.equal(saved.activeSessionId, created.id);
});

test('with automatic cleanup on, a full Scratchpad file drops its oldest sessions instead of failing', t => {
    const a = account(t);
    const [oldest, newest] = datedSessions(a, 2);
    const long = 'x'.repeat(store.MAX_MESSAGE_BYTES);
    const fill = (id, from, to) => a.mutate(SOURCE, bucket => {
        const target = bucket.sessions.find(item => item.id === id);
        for (let index = from; index < to; index++) {
            target.messages.push({ id: `long-${index}`, role: 'assistant', assistant: 'taro', state: 'done', text: long, reasoning: long, created: new Date().toISOString() });
        }
    });
    fill(oldest, 0, 6);
    a.mutate(SOURCE, (bucket, lease) => store.updateCleanupLocked(lease, { enabled: true }));
    fill(newest, 6, 10);
    const saved = a.read(SOURCE);
    assert.deepEqual(saved.sessions.map(session => session.id), [newest]);
    assert.equal(saved.sessions[0].messages.length, 4);
    assert.throws(() => fill(newest, 10, 20), error => error.code === 'SCRATCHPAD_STORAGE_FULL' && /open session/.test(error.message));
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 4);
});

test('edited replies keep the long reply limit while typed messages keep the short one', () => {
    const bucket = { sessions: [{ id: 's1', messages: [
        { id: 'u1', role: 'user', text: 'question' },
        { id: 'r1', role: 'assistant', assistant: 'taro', state: 'done', text: 'answer' },
    ] }] };
    assert.equal(store.updateMessage(bucket, 's1', 'r1', 'z'.repeat(store.MAX_INPUT_BYTES + 1)).text.length, store.MAX_INPUT_BYTES + 1);
    assert.throws(() => store.updateMessage(bucket, 's1', 'u1', 'z'.repeat(store.MAX_INPUT_BYTES + 1)), error => error.code === 'SCRATCHPAD_TEXT_TOO_LARGE');
    assert.equal(store.updateMessage(bucket, 's1', 'u1', 'z'.repeat(store.MAX_INPUT_BYTES)).text.length, store.MAX_INPUT_BYTES);
});

test('edited messages keep a fresh token count instead of losing it', () => {
    const bucket = { sessions: [{ id: 's1', messages: [
        { id: 'u1', role: 'user', text: 'question', token_count: 1 },
        { id: 'r1', role: 'assistant', assistant: 'taro', state: 'done', text: 'answer', token_count: 1, reasoning_tokens: 7 },
    ] }] };
    assert.equal(store.updateMessage(bucket, 's1', 'u1', 'a longer question', { tokenCount: 3 }).token_count, 3);
    const reply = store.updateMessage(bucket, 's1', 'r1', 'a longer answer', { tokenCount: 4 });
    assert.equal(reply.token_count, 4);
    assert.equal(reply.reasoning_tokens, 7, 'editing the answer leaves the thinking count alone');
    assert.equal('token_count' in store.updateMessage(bucket, 's1', 'u1', 'no count'), false, 'a failed count drops the stale number');
    const normalised = store.testExports.normaliseMessage({ id: 'u2', role: 'user', text: 'hi', token_count: 2 });
    assert.equal(normalised.token_count, 2, 'user messages keep their count when saved');
});

test('finished thinking is retained across provider formats when streaming is off', () => {
    const cases = [
        ['claude', { content: [{ type: 'thinking', thinking: 'Consider the scene.' }, { type: 'text', text: 'Answer.' }] }],
        ['makersuite', { responseContent: { parts: [{ thought: true, text: 'Consider the scene.' }, { text: 'Answer.' }] } }],
        ['mistralai', { choices: [{ message: { content: [{ thinking: [{ text: 'Consider the scene.' }] }] } }] }],
        ['custom', { choices: [{ message: { reasoning_content: 'Consider the scene.' } }] }],
    ];
    for (const [source, response] of cases) assert.equal(jobs.reasoningFrom({ response, generation: { backend: 'chat', source } }), 'Consider the scene.');
    assert.equal(jobs.reasoningFrom({ response: { thinking: 'Consider the scene.' }, generation: { backend: 'text', source: 'ollama' } }), 'Consider the scene.');
});

function sharedNote(a) {
    return store.withScratchpad(a.base, lease => {
        const notebookId = notebooks.ensureDefaultNotebookLocked(lease).id;
        const created = notebooks.createNoteLocked(lease, { notebookId, title: 'Plan', text: 'A saved idea.', operationId: `fixture-note-${++counter}` });
        notebooks.writePoliciesLocked(lease, notebookId, applyPolicyPatch(notebooks.readPoliciesLocked(lease, notebookId), { assistant: 'edit' }));
        return { notebookId, noteId: created.noteId, revision: created.revision };
    });
}

for (const roundTable of [false, true]) {
    test(`native character calls become durable review cards, round table=${roundTable}`, async t => {
        const a = account(t, { oai: { function_calling: true } });
        const session = startSession(a, { roundTable, assistantPrompts: { taro: 'Be a concise editor.' } });
        const before = fs.readdirSync(a.directories.characters);
        let generated = 0;
        registerScratchpadJobs({ generate: async options => {
            generated++;
            assert.equal(options.generationType, 'quiet', 'tools must not turn a side request into a main chat turn');
            assert.deepEqual(options.functionTools.map(tool => tool.function.name), ['Neconyan_Assistant_CreateCharacter']);
            assert.match(options.messages[0].content, /Nothing|does not save/);
            return { text: '', response: { choices: [{ message: { tool_calls: [{ id: 'create-card', type: 'function', function: {
                name: 'Neconyan_Assistant_CreateCharacter', arguments: JSON.stringify({ character: { name: options.characterName + ' draft',
                    description: 'Keeps a journal.\n```text\nAn excerpt.\n```', first_mes: '{{char}} smiles at {{user}}.' },
                characterNote: '[curious;]', alternateGreetings: ['An alternate greeting.'] }),
            } }] } }] } };
        } });
        const body = sendBody(session, { capabilities: {}, context: '' });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        const replies = a.read(SOURCE).sessions[0].messages.filter(message => message.role === 'assistant');
        assert.equal(replies.length, roundTable ? 3 : 1);
        for (const reply of replies) {
            assert.equal(reply.state, 'done');
            const parts = splitReply(reply.text);
            assert.equal(parts.length, 1);
            assert.equal(parts[0].error, '');
            assert.equal(parts[0].change.action, 'create');
            assert.match(parts[0].change.character.description, /```text/);
            assert.equal(parts[0].change.character.first_mes, '{{char}} smiles at {{user}}.');
            assert.deepEqual(parts[0].change.alternateGreetings, ['An alternate greeting.']);
        }
        assert.deepEqual(fs.readdirSync(a.directories.characters), before, 'the owner has not saved a review yet');
        await jobs.runScratchpadReply({ directories: a.directories, job: getJob(a.directories, accepted.job.id) }, { generate: () => { throw new Error('Must not regenerate'); } });
        assert.equal(generated, replies.length);
        assert.deepEqual(a.read(SOURCE).sessions[0].messages.filter(message => message.role === 'assistant'), replies);
    });
}

for (const [label, options] of [
    ['function calling is off', { oai: { function_calling: false } }],
    ['the model only takes tools through the Responses API', { oai: { function_calling: true }, model: 'gpt-6-astra' }],
    ['prompt post-processing strips tools', { oai: { function_calling: true, custom_prompt_post_processing: 'single' } }],
]) {
    test(`Scratchpad asks for a text draft instead of sending tools when ${label}`, async t => {
        const a = account(t, options);
        const session = startSession(a);
        let seen;
        registerScratchpadJobs({ generate: async request => {
            seen = request;
            return { text: 'Plain answer.' };
        } });
        const body = sendBody(session);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        assert.deepEqual(seen.functionTools, []);
        assert.equal(seen.generationType, 'quiet');
        assert.match(seen.messages[0].content, /Without function tools, write the same draft in a scratchpad-change fenced JSON block/);
        assert.equal(a.read(SOURCE).sessions[0].messages[1].text, 'Plain answer.');
    });
}

test('character tool support uses the catalogue for each saved connection', async t => {
    const a = account(t);
    const body = sendBody(startSession(a));
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const context = { owner: a.f.scope.owner, directories: a.directories, job: accepted.job };
    const tools = scratchpadCharacterTools();
    const model = 'fixture/model';
    const lookups = [];
    async function offered(id, endpoint, artifactName) {
        return scratchpadToolsFor(context, { profileId: id }, tools, {
            artifactName,
            resolveProfile: () => ({ source: 'openrouter', backend: 'chat', active: { function_calling: true }, profile: { id, model, 'api-url': endpoint } }),
            fetchModels: async ({ material }) => {
                lookups.push([material.profile.id, material.profile['api-url']]);
                return [{ id: model, supported_parameters: id === 'first' && !endpoint ? ['tools'] : [] }];
            },
        });
    }
    assert.deepEqual(await offered('first', '', 'first-catalogue'), tools);
    assert.deepEqual(await offered('first', '', 'same-catalogue'), tools);
    assert.deepEqual(await offered('second', '', 'second-catalogue'), []);
    assert.deepEqual(await offered('first', 'https://fixture.invalid', 'updated-endpoint-catalogue'), []);
    assert.deepEqual(lookups, [['first', ''], ['second', ''], ['first', 'https://fixture.invalid']]);
});

test('ordinary Scratchpad replies and tool-free rehearsals receive the same catalogue reader', async t => {
    const a = account(t, { oai: { function_calling: true } });
    const session = startSession(a);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'A reply.' }; } });
    for (const rehearsal of [false, true]) {
        const body = sendBody(session, { rehearsal });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
    }
    assert.equal(calls.length, 2);
    assert.ok(calls[0].functionTools.length);
    assert.deepEqual(calls[1].functionTools, []);
    for (const call of calls) assert.equal(call.fetchReasoningModels, fetchScratchpadModels);
});

test('Scratchpad retries an empty tool catalogue and reuses its full records for reasoning', async t => {
    const a = account(t);
    const body = sendBody(startSession(a));
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const context = { owner: a.f.scope.owner, directories: a.directories, job: accepted.job };
    const model = 'fixture/retry';
    const material = { source: 'nanogpt', active: { function_calling: true }, profile: { id: 'nano', model } };
    const tools = scratchpadCharacterTools();
    const declared = [{ id: model, reasoning_efforts: ['high', 'max'] }];
    let count = 0;
    const fetchModels = async () => ++count === 1 ? [] : declared;
    const offered = () => scratchpadToolsFor(context, { profileId: 'nano' }, tools, { resolveProfile: () => material, fetchModels });
    assert.deepEqual(await offered(), []);
    assert.equal(count, 1);
    assert.deepEqual(await offered(), tools);
    assert.equal(count, 2);
    assert.deepEqual(await fetchScratchpadModels({ context, material }, fetchModels), declared);
    assert.equal(count, 2);
});

test('the same Scratchpad connection identity in different account roots gets separate reasoning declarations', async t => {
    const accounts = [account(t), account(t)];
    assert.equal(accounts[0].f.scope.owner, accounts[1].f.scope.owner);
    assert.notEqual(accounts[0].directories.root, accounts[1].directories.root);
    const model = 'fixture/account-specific';
    const material = { source: 'nanogpt', profile: { id: 'nano', model, 'secret-id': 'selected', 'api-url': 'https://fixture.invalid' } };
    const counts = [0, 0];
    const efforts = [['none', 'high'], ['high']];
    for (let pass = 0; pass < 2; pass++) {
        for (const [index, a] of accounts.entries()) {
            const context = { owner: a.f.scope.owner, directories: a.directories };
            const records = await fetchScratchpadModels({ context, material }, async () => {
                counts[index]++;
                return [{ id: model, reasoning_efforts: efforts[index] }];
            });
            assert.deepEqual(records, [{ id: model, reasoning_efforts: efforts[index] }]);
        }
    }
    assert.deepEqual(counts, [1, 1]);
});

test('character tools normalise provider formats and reject unsupported or malformed calls', () => {
    const tools = scratchpadCharacterTools();
    const name = tools[0].function.name;
    const args = { character: { name: 'Nova' } };
    for (const response of [
        { output: [{ type: 'function_call', call_id: 'call', name, arguments: JSON.stringify(args) }] },
        { content: [{ type: 'tool_use', id: 'call', name, input: args }] },
        { candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] },
    ]) {
        assert.equal(splitReply(characterToolReply({ response }, tools).text)[0].change.character.name, 'Nova');
        assert.throws(() => characterToolReply({ response }, []), /unregistered/);
    }
    const response = argumentsText => ({ response: { output: [{ type: 'function_call', call_id: 'call', name, arguments: argumentsText }] } });
    assert.throws(() => characterToolReply(response('{'), tools), /not JSON/);
    const kept = characterToolReply({ ...response('{"character":{"name":"../bad"}}'), text: 'Here is my idea.' }, tools);
    assert.match(kept.text, /^Here is my idea\.\n\nA character draft could not be used: .*path separators/, 'one bad draft keeps the reply text');
    assert.equal(splitReply(kept.text).some(part => part.change), false);
    assert.match(characterToolReply(response('{"character":{"name":"Nova","extensions":{}}}'), tools).text, /Invalid character field/);
    assert.deepEqual(characterToolReply({ text: 'Ordinary reply.' }, []), { text: 'Ordinary reply.', hasTools: false });
    const atCapacity = characterToolReply({ ...response(JSON.stringify(args)), text: 'Draft notes.\n' + '```scratchpad-change\n{}\n```\n'.repeat(24) }, tools);
    assert.equal(splitReply(atCapacity.text).filter(part => part.type === 'change').length, 24);
    assert.match(atCapacity.text, /Character drafts left out: 1/);
    assert.match(atCapacity.text, /^Draft notes\./);
});

test('Scratchpad native character replies recover only unambiguous creation aliases', () => {
    const tools = scratchpadCharacterTools();
    const name = tools[0].function.name;
    const reply = args => characterToolReply({ text: 'A draft for review.', response: { output: [
        { type: 'function_call', call_id: 'compatibility', name, arguments: JSON.stringify(args) },
    ] } }, tools);
    const characterNote = '  Keep this note.\n';
    const alternateGreetings = ['  Keep this greeting.\n', 'A second greeting.'];
    for (const key of ['alternateGreetings', 'alternate_greetings']) {
        const args = { character: { name: 'New Nova', characterNote, [key]: alternateGreetings } };
        const before = structuredClone(args);
        const result = reply(args);
        assert.equal(result.hasTools, true);
        assert.match(result.text, /^A draft for review\./);
        const change = splitReply(result.text).find(part => part.type === 'change');
        assert.equal(change.error, '');
        assert.deepEqual(change.change, { type: 'character', action: 'create', character: { name: 'New Nova' },
            characterNote, alternateGreetings, avatarPrompt: '', reason: '' });
        assert.deepEqual(args, before);
    }
    for (const extra of [{ characterNote: 'Conflicting.' }, { characterNote: false },
        { alternateGreetings: ['Conflicting.'] }, { alternate_greetings: ['Conflicting.'] },
        { alternate_greetings: ['G'.repeat(100001)] }, { avatarPrompt: 'Do not generate.' }, { extensions: {} }]) {
        const result = reply({ character: { name: 'New Nova', ...extra }, characterNote, alternateGreetings });
        assert.equal(result.hasTools, true);
        assert.match(result.text, /A draft for review\.[\s\S]*A character draft could not be used:/);
        assert.equal(splitReply(result.text).some(part => part.change), false);
    }
});

test('server-built note context reaches the provider and finished suggestions register one shared review without saving', async t => {
    const a = account(t);
    const note = sharedNote(a);
    const session = startSession(a, { notes: [{ notebookId: note.notebookId, noteId: note.noteId }], assistantPrompts: { taro: 'Be brief.' } });
    let seen;
    const suggestion = { type: 'notebook', action: 'append-note', args: { notebookId: note.notebookId, noteId: note.noteId, expectedRevision: note.revision, markdown: 'Another idea.' } };
    registerScratchpadJobs({ generate: async options => {
        seen = options.messages;
        return { text: `Useful advice.\n\`\`\`scratchpad-change\n${JSON.stringify(suggestion)}\n\`\`\`` };
    } });
    const body = sendBody(session, { notebookContext: 'Forged note text.', capabilities: { notebook: false } });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.match(seen[0].content, /^Be brief\./);
    assert.match(seen[0].content, /edit-note-selection/);
    assert.match(seen.find(message => message.content.startsWith('<notebook_context>')).content, /A saved idea\./);
    assert.ok(!JSON.stringify(seen).includes('Forged note text.'));
    const reply = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(reply.state, 'done');
    assert.match(reply.notebookProposals[0].id, /^p_[a-f0-9]{24}$/);
    store.withScratchpad(a.base, lease => {
        assert.equal(notebooks.readNoteLocked(lease, note).entry.text, 'A saved idea.');
        assert.equal(notebookAssistant.listProposalsLocked(lease).length, 1);
    });
});

for (const file of ['policies.json', 'manifest.json']) {
    test(`a damaged notebook ${file} keeps the finished reply, and Review reports the damage until it is repaired`, async t => {
        const a = account(t);
        const note = sharedNote(a);
        const session = startSession(a, { notes: [{ notebookId: note.notebookId, noteId: note.noteId }] });
        const control = path.join(a.directories.root, 'notebook-control', note.notebookId, file);
        const intact = fs.readFileSync(control);
        const warn = t.mock.method(console, 'warn', () => {});
        const suggestion = { type: 'notebook', action: 'append-note', args: { notebookId: note.notebookId, noteId: note.noteId, expectedRevision: note.revision, markdown: 'Another idea.' } };
        const text = `Useful advice.\n\`\`\`scratchpad-change\n${JSON.stringify(suggestion)}\n\`\`\``;
        registerScratchpadJobs({ generate: async () => {
            fs.writeFileSync(control, '{ not json');
            return { text };
        } });
        const body = sendBody(session);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        assert.equal(getJob(a.directories, accepted.job.id).state, 'completed');
        const reply = a.read(SOURCE).sessions[0].messages.at(-1);
        assert.equal(reply.state, 'done');
        assert.equal(reply.text, text);
        assert.equal(reply.error, undefined);
        assert.equal(reply.notebookProposals, undefined);
        assert.ok(warn.mock.calls.some(call => call.arguments.includes('NOTEBOOK_CONTROL_DAMAGED')), 'the skipped suggestion is logged');
        const review = () => store.withScratchpad(a.base, lease => bridge.prepareNotebookProposalLocked(lease, SOURCE, { sessionId: session.id, messageId: reply.id, index: 0 }));
        assert.throws(review, error => error.code === 'NOTEBOOK_CONTROL_DAMAGED');
        fs.writeFileSync(control, intact);
        assert.match(review().proposalId, /^p_[a-f0-9]{24}$/);
    });
}

for (const kind of ['text', 'permissions']) {
    test(`a note ${kind} change during send refuses the outdated snapshot before any provider call`, async t => {
        const a = account(t);
        const note = sharedNote(a);
        const session = startSession(a, { notes: [{ notebookId: note.notebookId, noteId: note.noteId }] });
        let calls = 0;
        registerScratchpadJobs({ generate: async () => { calls++; return { text: 'Never sent.' }; } });
        const body = sendBody(session);
        const sending = acceptScratchpadReply(a.request(body), body);
        store.withScratchpad(a.base, lease => {
            if (kind === 'text') notebooks.updateNoteLocked(lease, { ...note, expectedRevision: note.revision, operationId: `fixture-note-${++counter}`, changes: [{ type: 'append', markdown: 'Owner edit.' }] });
            else notebooks.writePoliciesLocked(lease, note.notebookId, applyPolicyPatch(notebooks.readPoliciesLocked(lease, note.notebookId), { assistant: 'none' }));
        });
        await assert.rejects(sending, error => error.code === 'SCRATCHPAD_NOTES_CHANGED');
        assert.equal(calls, 0);
        assert.equal(a.read(SOURCE).sessions[0].messages.length, 0);
    });
}

test('custom assistant prompts persist independently, reach the provider and reset to defaults', async t => {
    const a = account(t);
    const session = startSession(a, { assistantPrompts: { taro: 'Answer as a concise editor.', miso: 'Offer three ideas.' } });
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push(options.messages[0].content); return { text: 'A reply.' }; } });
    const body = sendBody(session, { help: 'Application reference.' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.match(prompts[0], /^Answer as a concise editor\./);
    assert.match(prompts[0], /Application reference\./);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { assistantPrompts: { taro: null } } }));
    assert.deepEqual(a.read(SOURCE).sessions[0].settings.assistantPrompts, { miso: 'Offer three ideas.' });
    const next = sendBody(session);
    const reset = await acceptScratchpadReply(a.request(next), next);
    await runJob(getJob(a.directories, reset.job.id));
    assert.match(prompts[1], /You are Taro/);
    assert.doesNotMatch(prompts[1], /concise editor/);
    assert.throws(() => store.normaliseSettings({ assistantPrompts: { miso: ' ' } }), /Write a prompt/);
    assert.throws(() => store.normaliseSettings({ assistantPrompts: { miso: '字'.repeat(22000) } }), /Write a prompt/);
});

test('feedback tone defaults to Neutral, validates, and lets one assistant override the shared tone', () => {
    const defaults = store.normaliseSettings({});
    assert.equal(defaults.feedbackTone, 'neutral');
    assert.deepEqual(defaults.assistantTones, {});
    const saved = store.normaliseSettings({ feedbackTone: 'harsher', assistantTones: { miso: 'nicer', taro: 'critical' } });
    assert.equal(saved.feedbackTone, 'harsher');
    assert.deepEqual(saved.assistantTones, { miso: 'nicer', taro: 'critical' });
    const cleared = store.normaliseSettings({ assistantTones: { miso: null } }, saved);
    assert.deepEqual(cleared.assistantTones, { taro: 'critical' }, 'null hands the assistant back to the shared tone');
    assert.deepEqual(saved.assistantTones, { miso: 'nicer', taro: 'critical' }, 'normalising leaves the previous settings alone');
    for (const invalid of [{ feedbackTone: 'brutal' }, { feedbackTone: 3 }, { assistantTones: { miso: 'mean' } }]) {
        assert.throws(() => store.normaliseSettings(invalid), { code: 'SCRATCHPAD_TONE_INVALID' });
    }
});

test('feedback tone is added after any prompt, Neutral adds nothing and each voice keeps its own flavour', () => {
    const base = { assistant: 'taro', gender: 'male', userName: 'Kris' };
    const plain = buildScratchpadSystemPrompt(base).text;
    assert.equal(buildScratchpadSystemPrompt({ ...base, feedbackTone: 'neutral' }).text, plain, 'Neutral leaves the prompt exactly as it was');
    assert.doesNotMatch(plain, /Feedback tone:/);
    const critical = buildScratchpadSystemPrompt({ ...base, feedbackTone: 'critical' }).text;
    assert.match(critical, /Feedback tone: Unreasonably critical\./);
    assert.match(critical, /every comma/);
    assert.match(critical, /real, usable fix/);
    assert.match(critical, /leave Kris's worth, identity, body and feelings alone/);
    assert.match(critical, /drop the act and answer kindly/);
    assert.ok(critical.indexOf('Feedback tone:') < critical.indexOf('For this reply, be Taro throughout'), 'the closing voice reminder still comes last');
    const miso = buildScratchpadSystemPrompt({ assistant: 'miso', gender: 'female', feedbackTone: 'harsher' }).text;
    assert.match(miso, /Feedback tone: Harsher\./);
    assert.match(miso, /recognisably Miso's/);
    assert.doesNotMatch(miso, /every comma/, 'Taro\'s flavour stays with Taro');
    const nicer = buildScratchpadSystemPrompt({ assistant: 'nori', gender: 'female', feedbackTone: 'nicer' }).text;
    assert.match(nicer, /Feedback tone: Nicer\./);
    assert.match(nicer, /Stay honest/);
    const custom = buildScratchpadSystemPrompt({ ...base, customPrompt: 'Answer as a concise editor.', feedbackTone: 'nicer' }).text;
    assert.match(custom, /^Answer as a concise editor\./);
    assert.match(custom, /Feedback tone: Nicer\./, 'a saved custom prompt still follows the slider');
    for (const text of [critical, miso, nicer, custom]) assert.doesNotMatch(text.slice(text.indexOf('Feedback tone:')), /\u2014/);
});

test('each round-table speaker is judged with its own resolved tone, and rehearsals keep none', async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro', 'nori'], feedbackTone: 'harsher', assistantTones: { miso: 'nicer', taro: 'critical' } });
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push({ name: options.characterName, text: options.messages[0].content }); return { text: 'A reply.' }; } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const tone = name => prompts.find(prompt => prompt.name === name).text.match(/Feedback tone: ([^.]+)\./)?.[1];
    assert.equal(tone('Miso'), 'Nicer');
    assert.equal(tone('Taro'), 'Unreasonably critical');
    assert.equal(tone('Nori'), 'Harsher', 'an assistant without its own tone follows the shared one');
    const rehearsal = sendBody(session, { rehearsal: true });
    const rehearsed = await acceptScratchpadReply(a.request(rehearsal), rehearsal);
    await runJob(getJob(a.directories, rehearsed.job.id));
    assert.ok(prompts.length > 3);
    assert.ok(prompts.slice(3).every(prompt => !prompt.text.includes('Feedback tone:')), 'story prose drafted in a rehearsal is not judged');
});

test('any reply to one of your messages can be regenerated, seeing only the turns before it', async t => {
    const a = account(t);
    const session = startSession(a);
    const replies = ['First answer.', 'Second answer.', 'Better second answer.', 'Better first answer.'];
    const prompts = [];
    registerScratchpadJobs({ generate: async options => {
        prompts.push(options.messages.slice(3).map(message => `${message.role}:${message.content}`));
        return { text: replies.shift() };
    } });
    for (const text of ['One?', 'Two?']) {
        const body = sendBody(session, { text });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
    }
    const before = a.read(SOURCE).sessions[0].messages;
    const retry = async id => {
        const body = sendBody(session, { text: undefined, regenerate: id });
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        return a.read(SOURCE).sessions[0].messages;
    };
    let after = await retry(before[3].id);
    assert.deepEqual(after.map(message => message.text), ['One?', 'First answer.', 'Two?', 'Better second answer.']);
    assert.equal(after[3].id === before[3].id, false);
    assert.deepEqual(prompts.at(-1), ['user:One?', 'assistant:First answer.', 'user:Two?']);

    after = await retry(before[1].id);
    assert.deepEqual(after.map(message => message.text), ['One?', 'Better first answer.', 'Two?', 'Better second answer.']);
    assert.deepEqual(after[1].swipes.map(swipe => swipe?.text ?? null), ['First answer.', null]);
    assert.deepEqual(after.slice(2), a.read(SOURCE).sessions[0].messages.slice(2));
    assert.equal(after[2].id, before[2].id);
    assert.deepEqual(prompts.at(-1), ['user:One?']);

    const orphan = { id: 'orphan', role: 'assistant', state: 'done', text: 'No question came first.' };
    assert.throws(() => jobs.planReply({ settings: store.defaultSettings(), messages: [orphan, { id: 'q', role: 'user', text: 'Later?' }] }, { regenerate: 'orphan' }),
        error => error.code === 'SCRATCHPAD_REGENERATE_INVALID');
    assert.throws(() => jobs.planReply({ settings: store.defaultSettings(), messages: [{ id: 'q', role: 'user', text: 'Later?' }] }, { regenerate: 'q' }),
        error => error.code === 'SCRATCHPAD_REGENERATE_INVALID');
});

test('empty Send answers the last unanswered user message, preserving its identity and attachments', async t => {
    const a = account(t);
    const session = startSession(a);
    const prompts = [];
    registerScratchpadJobs({ generate: async options => {
        prompts.push(options.messages);
        return { text: 'A fresh answer.' };
    } });
    const body = sendBody(session, { attachments: [{ kind: 'text', name: 'garden.txt', size: 17, text: 'The gate is open.' }] });
    const first = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, first.job.id));
    const before = a.read(SOURCE).sessions[0].messages;
    a.mutate(SOURCE, bucket => store.deleteMessage(bucket, session.id, before[1].id));
    const next = sendBody(session, { text: '', replyTo: before[0].id });
    const accepted = await acceptScratchpadReply(a.request(next), next);
    const duplicate = await acceptScratchpadReply(a.request(next), next);
    assert.equal(duplicate.job.id, accepted.job.id);
    await runJob(getJob(a.directories, accepted.job.id));
    const after = a.read(SOURCE).sessions[0].messages;
    assert.equal(after.length, 2);
    assert.deepEqual(after[0], before[0]);
    assert.equal(after[1].text, 'A fresh answer.');
    assert.deepEqual(prompts[1], prompts[0]);
    const stale = sendBody(session, { text: '', replyTo: before[0].id });
    await assert.rejects(acceptScratchpadReply(a.request(stale), stale), error => error.code === 'SCRATCHPAD_REPLY_TO_INVALID');
});

test('answering an existing user message rejects stale contexts and conflicting send modes', () => {
    const user = { id: 'question', role: 'user', text: 'A question', contextSource: GENERAL };
    const session = { assistant: 'miso', settings: store.defaultSettings(), messages: [user] };
    const request = { source: GENERAL, replyTo: user.id, text: '', attachments: [] };
    assert.equal(jobs.planReply(session, request).prompt, user.text);
    for (const messages of [[], [{ ...user, id: 'different' }], [user, { role: 'assistant', text: 'Answered', state: 'done' }]]) {
        assert.throws(() => jobs.planReply({ ...session, messages }, request), error => error.code === 'SCRATCHPAD_REPLY_TO_INVALID');
    }
    assert.throws(() => jobs.planReply(session, { ...request, source: { ...GENERAL, personaId: 'Other.png' } }), error => error.code === 'SCRATCHPAD_REPLY_TO_INVALID');
    for (const extra of [{ text: 'New question' }, { regenerate: 'reply' }, { discuss: true }, { rehearsal: true }, { attachments: [{ kind: 'text', name: 'note.txt', size: 8, text: 'New text' }] }]) {
        assert.throws(() => jobs.normaliseReplyRequest(sendBody({ id: 'session' }, { text: '', replyTo: 'question', ...extra })), error => error.code === 'SCRATCHPAD_REPLY_TO_INVALID');
    }
});

test('answering an existing user message keeps attachments, rehearsal mode and round-table selection', () => {
    const attachment = { kind: 'text', name: 'garden.txt', size: 17, text: 'The gate is open.' };
    const user = { id: 'question', role: 'user', text: '', attachments: [attachment], rehearsal: true };
    const earlier = [{ id: 'earlier-user', role: 'user', text: 'An earlier question' }, { id: 'earlier-reply', role: 'assistant', state: 'done', text: 'An earlier answer' }];
    const settings = { ...store.defaultSettings(), roundTable: true, participants: ['miso', 'taro'], randomReply: false };
    const session = { assistant: 'miso', settings, messages: [...earlier, user] };
    const request = { source: SOURCE, replyTo: user.id, text: '', attachments: [] };
    const plan = jobs.planReply(session, request);
    assert.equal(plan.userMessageId, user.id);
    assert.equal(plan.prompt, '');
    assert.equal(plan.rehearsal, true);
    assert.deepEqual(plan.attachments, [attachment]);
    assert.equal(plan.history.length, 2);
    assert.deepEqual(plan.assistants, ['miso', 'taro']);
    assert.deepEqual(jobs.planReply({ ...session, settings: { ...settings, randomReply: true } }, request, () => 1).assistants, ['taro']);
    assert.throws(() => jobs.planReply(session, { ...request, source: { kind: 'notebook', key: 'note' } }), error => error.code === 'SCRATCHPAD_REHEARSAL_INVALID');
});

test('shared sessions keep pending replies and retries tied to their original chat', async t => {
    const a = account(t);
    const source = { kind: 'roleplay', key: 'character:Nova.png:Source', scope: { kind: 'character', id: 'Nova.png' } };
    const other = { ...source, key: 'character:Nova.png:Other' };
    const session = a.mutate(source, bucket => store.createSession(bucket, { settings: { connection: { kind: 'profile', profileId: 'saved' } } }));
    registerScratchpadJobs({ generate: async () => ({ text: 'A shared answer.' }) });
    const body = sendBody(session, { source });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    assert.equal(a.read(other).sessions[0].messages.at(-1).state, 'pending');
    await runJob(getJob(a.directories, accepted.job.id));
    const reply = a.read(other).sessions[0].messages.at(-1);
    assert.equal(reply.text, 'A shared answer.');
    const wrongChat = sendBody(session, { source: other, text: undefined, regenerate: reply.id });
    await assert.rejects(acceptScratchpadReply(a.request(wrongChat), wrongChat), { code: 'SCRATCHPAD_REGENERATE_INVALID' });
    const original = sendBody(session, { source, text: undefined, regenerate: reply.id });
    const retry = await acceptScratchpadReply(a.request(original), original);
    await runJob(getJob(a.directories, retry.job.id));
    assert.equal(a.read(other).sessions[0].messages.filter(message => message.role === 'assistant').length, 1);
});

test('a failed or stopped reply is saved as failed and no longer blocks the session', async t => {
    const a = account(t);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async () => { throw Object.assign(new Error('Provider said no.'), { status: 400 }); } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const failed = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error, 'Provider said no.');

    registerScratchpadJobs({ generate: async () => ({ text: 'never runs' }) });
    const queued = sendBody(session, { text: 'Second try' });
    const second = await acceptScratchpadReply(a.request(queued), queued);
    requestCancellation(a.directories, second.job.id, { reason: 'test' });
    const projected = store.projectPending(a.read(SOURCE), id => getJob(a.directories, id)).sessions[0].messages.at(-1);
    assert.deepEqual([projected.state, projected.error], ['failed', 'Stopped.']);
    const third = sendBody(session, { text: 'Third try' });
    const resumed = await acceptScratchpadReply(a.request(third), third);
    assert.equal(resumed.created, true, 'a cancelled reply is settled instead of blocking the next message');
});

test('sessions are kept per source chat and temporary sessions disappear when another opens', async t => {
    const a = account(t);
    const kept = startSession(a);
    const temporary = a.mutate(SOURCE, bucket => store.createSession(bucket, { assistant: 'nori', temporary: true }));
    assert.equal(a.read(SOURCE).sessions.length, 2);
    a.mutate(SOURCE, bucket => store.activateSession(bucket, kept.id));
    assert.deepEqual(a.read(SOURCE).sessions.map(session => session.id), [kept.id]);
    assert.notEqual(temporary.id, kept.id);
    assert.equal(a.read(OTHER).sessions.length, 0, 'another chat starts with an empty Scratchpad');
    a.mutate(OTHER, bucket => store.createSession(bucket, { assistant: 'miso' }));
    assert.equal(a.read(OTHER).sessions[0].assistant, 'miso');
    assert.equal(a.read(SOURCE).sessions[0].assistant, 'taro');
    assert.notEqual(store.scratchpadFile(a.directories.root, SOURCE), store.scratchpadFile(a.directories.root, OTHER));
    a.mutate(SOURCE, bucket => store.updateSession(bucket, kept.id, { settings: { maxTokens: 4096 } }));
    assert.equal(a.read(SOURCE).sessions[0].settings.maxTokens, 4096, 'a saved reply limit is not replaced by a new default');
});

test('empty sessions follow the chosen assistant without overwriting custom or established names', t => {
    const a = account(t);
    const session = startSession(a);
    const switchTo = assistant => a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { assistant }));
    switchTo('nori');
    assert.equal(a.read(SOURCE).sessions[0].name, 'Nori\'s notes');
    switchTo('taro');
    assert.equal(a.read(SOURCE).sessions[0].name, 'Taro\'s notes');
    const other = a.mutate(SOURCE, bucket => store.createSession(bucket, { assistant: 'nori' }));
    switchTo('nori');
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).name, 'Nori\'s notes 2');
    switchTo('nori');
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).name, 'Nori\'s notes 2');
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { name: 'Miso\'s notes' }));
    switchTo('taro');
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).name, 'Miso\'s notes', 'an explicitly chosen name stays even if it resembles a default');
    a.mutate(SOURCE, bucket => {
        store.findSession(bucket, other.id).messages.push({ id: 'question', role: 'user', text: 'An established discussion.' });
        store.updateSession(bucket, other.id, { assistant: 'miso' });
    });
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === other.id).name, 'Nori\'s notes');
});

test('legacy empty sessions recognise generated names and preserve custom names', () => {
    const bucket = store.normaliseBucket({ version: 1, sessions: [
        { id: 'legacy', assistant: 'taro', name: 'Miso\'s notes 2', messages: [] },
        { id: 'custom', assistant: 'taro', name: 'My plan', messages: [] },
    ] }, SOURCE);
    store.updateSession(bucket, 'legacy', { assistant: 'nori' });
    store.updateSession(bucket, 'custom', { assistant: 'nori' });
    assert.equal(bucket.sessions[0].name, 'Nori\'s notes');
    assert.equal(bucket.sessions[1].name, 'My plan');
});

test('Conversation uses its saved chat connection without changing the session default', async t => {
    const a = account(t);
    const session = a.mutate(OTHER, bucket => store.createSession(bucket, { assistant: 'miso' }));
    const body = sendBody(session, { source: OTHER, chatProfileId: 'saved' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    assert.equal(accepted.job.credentialRef.kind, 'profile');
    assert.equal(accepted.job.credentialRef.profileId, 'saved');
    assert.equal(a.read(OTHER).sessions[0].settings.connection.kind, 'current');
});

test('each assistant keeps its own connection when switching speakers and starting another session', async t => {
    const a = account(t);
    const file = path.join(a.directories.root, SETTINGS_FILE);
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.extension_settings.connectionManager.profiles.push({ id: 'other', api: 'openai', model: 'gpt-4o-mini' });
    fs.writeFileSync(file, JSON.stringify(settings));
    const session = startSession(a);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { assistantConnections: { miso: { kind: 'profile', profileId: 'other' } } } }));
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { assistantConnections: { nori: { kind: 'current' } } } }));
    assert.equal(store.assistantConnection(a.read(SOURCE).sessions[0].settings, 'taro').profileId, 'saved', 'existing session choices remain the fallback');
    const used = [];
    registerScratchpadJobs({ generate: async options => {
        used.push([options.characterName, options.binding.profileId]);
        return { text: 'A reply.' };
    } });
    for (const assistant of ['miso', 'taro', 'miso']) {
        a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { assistant }));
        const body = sendBody(session);
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
    }
    assert.deepEqual(used, [['Miso', 'other'], ['Taro', 'saved'], ['Miso', 'other']]);
    const inherited = a.mutate(SOURCE, bucket => store.createSession(bucket, { assistant: 'nori' }));
    assert.deepEqual(inherited.settings.assistantConnections, { miso: { kind: 'profile', profileId: 'other' }, nori: { kind: 'current' } });
});

test('changing session settings while a send is prepared refuses the stale request', async t => {
    const a = account(t);
    const session = startSession(a);
    const body = sendBody(session);
    const sending = acceptScratchpadReply(a.request(body), body);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { depth: 0 } }));
    await assert.rejects(sending, error => error.code === 'SCRATCHPAD_CHANGED');
    assert.equal(a.read(SOURCE).sessions[0].messages.length, 0);
});

test('round tables run all selected assistants together, keep successful replies and retry only the chosen speaker', { timeout: 10000 }, async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro', 'nori'] });
    const started = Promise.withResolvers();
    const gates = new Map();
    registerScratchpadJobs({ generate: async options => {
        const gate = Promise.withResolvers();
        gates.set(options.characterName, gate);
        options.onStream({ text: `${options.characterName} thinking` });
        options.onStream({ text: `${options.characterName} thinking`, reasoning: `${options.characterName} reasoning` });
        if (gates.size === 3) started.resolve();
        return gate.promise;
    } });
    const body = sendBody(session, { text: 'Compare ways to learn a language.', genders: { miso: 'female', taro: 'male', nori: 'neutral' } });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    assert.deepEqual(accepted.bucket.sessions[0].messages.slice(1).map(message => [message.assistant, message.gender]), [['miso', 'female'], ['taro', 'male'], ['nori', 'neutral']]);
    const running = runJob(getJob(a.directories, accepted.job.id));
    await started.promise;
    const preview = readScratchpadPreview(a.f.scope.owner, accepted.job.id);
    assert.deepEqual(Object.values(preview.replies).map(reply => reply.text), ['Miso thinking', 'Taro thinking', 'Nori thinking']);
    assert.deepEqual(Object.values(preview.replies).map(reply => reply.reasoning), ['Miso reasoning', 'Taro reasoning', 'Nori reasoning']);
    gates.get('Miso').resolve({ text: 'Miso suggests reading.' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(a.read(SOURCE).sessions[0].messages[1].state, 'done', 'one answer is saved while the others are still running');
    gates.get('Taro').resolve({ text: 'Taro suggests practice.' });
    gates.get('Nori').reject(new Error('Nori could not connect.'));
    await running;
    const before = a.read(SOURCE).sessions[0].messages;
    assert.deepEqual(before.slice(1).map(message => message.state), ['done', 'done', 'failed']);
    assert.equal(getJob(a.directories, accepted.job.id).state, 'failed');
    assert.equal((await acceptScratchpadReply(a.request(body), body)).job.id, accepted.job.id, 'a repeated acceptance never starts a second round');

    const called = [];
    registerScratchpadJobs({ generate: async options => {
        called.push(options.characterName);
        return { text: 'Nori suggests a film.' };
    } });
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { assistant: 'miso' }));
    const retry = sendBody(session, { regenerate: before[3].id });
    const retried = await acceptScratchpadReply(a.request(retry), retry);
    await runJob(getJob(a.directories, retried.job.id));
    const after = a.read(SOURCE).sessions[0].messages;
    assert.deepEqual(called, ['Nori']);
    assert.deepEqual(after.slice(0, 3), before.slice(0, 3), 'redoing one answer preserves the question and both other answers');
    assert.equal(after[3].text, 'Nori suggests a film.');

    const followUp = sendBody(session, { text: 'Compare those three approaches.' });
    const following = await acceptScratchpadReply(a.request(followUp), followUp);
    const requests = readArtifact(a.directories, following.job.id, 'request').replies;
    for (const request of requests) {
        assert.match(request.messages[0].content, /about anything/);
        assert.match(request.messages[0].content, /answers independently at the same time/);
        for (const peer of ['Miso', 'Taro', 'Nori'].filter(name => name !== request.characterName)) {
            assert.ok(request.messages.some(message => message.role === 'user' && message.content.startsWith(`[Earlier reply from ${peer} in Scratchpad]`)));
        }
    }
});

test('stopping a round table retains finished answers and stops all remaining speakers', { timeout: 10000 }, async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true });
    const started = Promise.withResolvers();
    const gates = new Map();
    registerScratchpadJobs({ generate: async options => {
        const gate = Promise.withResolvers();
        gates.set(options.characterName, gate);
        if (gates.size === 3) started.resolve();
        return gate.promise;
    } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const running = runJob(getJob(a.directories, accepted.job.id));
    await started.promise;
    gates.get('Miso').resolve({ text: 'Already saved.' });
    await new Promise(resolve => setImmediate(resolve));
    requestCancellation(a.directories, accepted.job.id, { reason: 'stop-all' });
    gates.get('Taro').resolve({ text: 'Too late.' });
    gates.get('Nori').resolve({ text: 'Too late.' });
    await running;
    const messages = a.read(SOURCE).sessions[0].messages.slice(1);
    assert.deepEqual(messages.map(message => [message.state, message.text]), [['done', 'Already saved.'], ['failed', ''], ['failed', '']]);
    assert.equal(getJob(a.directories, accepted.job.id).state, 'cancelled');
});

test('round tables require a recognised speaker and reserve room for every answer', () => {
    assert.throws(() => store.normaliseSettings({ participants: [] }), error => error.code === 'SCRATCHPAD_PARTICIPANTS_INVALID');
    const settings = store.normaliseSettings({ roundTable: true, participants: ['nori', 'other', 'taro', 'miso', 'taro'] });
    assert.deepEqual(settings.participants, ['miso', 'taro', 'nori']);
    const messages = Array.from({ length: store.MAX_MESSAGES - 2 }, (_, index) => ({ id: String(index), role: 'user', text: 'Hi' }));
    assert.throws(() => jobs.planReply({ settings, messages }, { text: 'Question' }), error => error.code === 'SCRATCHPAD_SESSION_FULL');
});

test('a discussion round needs a round table with finished answers from two assistants and shows each the others', { timeout: 10000 }, async t => {
    const settings = store.normaliseSettings({ roundTable: true, participants: ['miso', 'taro'] });
    const reply = (assistant, state = 'done', text = `${assistant} answer`) => ({ id: `${assistant}-${state}`, role: 'assistant', assistant, state, text });
    const question = { id: 'q', role: 'user', text: 'Question' };
    const refused = session => assert.throws(() => jobs.planReply(session, { text: 'Discuss', discuss: true }), error => error.code === 'SCRATCHPAD_DISCUSS_INVALID' && error.status === 409);
    refused({ assistant: 'miso', settings, messages: [] });
    refused({ assistant: 'miso', settings, messages: [question, reply('miso')] });
    refused({ assistant: 'miso', settings, messages: [question, reply('miso'), reply('taro', 'failed', '')] });
    refused({ assistant: 'miso', settings: { ...settings, randomReply: true }, messages: [question, reply('miso'), reply('taro')] });
    refused({ assistant: 'miso', settings: { ...settings, roundTable: false }, messages: [question, reply('miso'), reply('taro')] });
    assert.deepEqual(jobs.planReply({ assistant: 'miso', settings, messages: [question, reply('miso'), reply('taro')] }, { text: 'Discuss', discuss: true }).assistants, ['miso', 'taro']);
    assert.equal(jobs.normaliseReplyRequest({ ...sendBody({ id: 'a'.repeat(24) }), discuss: true }).discuss, true);
    assert.equal(jobs.normaliseReplyRequest({ ...sendBody({ id: 'a'.repeat(24) }), discuss: 'yes' }).discuss, false);

    const a = account(t);
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro'] });
    registerScratchpadJobs({ generate: async options => ({ text: `${options.characterName} first view.` }) });
    const early = sendBody(session, { text: 'Discuss', discuss: true });
    await assert.rejects(acceptScratchpadReply(a.request(early), early), error => error.code === 'SCRATCHPAD_DISCUSS_INVALID');
    const first = sendBody(session, { text: 'Which ending is better?' });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(first), first)).job.id));
    const body = sendBody(session, { text: 'Read each other\'s answers.', discuss: true });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const requests = readArtifact(a.directories, accepted.job.id, 'request').replies;
    assert.deepEqual(requests.map(request => request.characterName), ['Miso', 'Taro']);
    for (const request of requests) {
        const peer = request.characterName === 'Miso' ? 'Taro' : 'Miso';
        assert.ok(request.messages.some(message => message.role === 'user' && message.content === `[Earlier reply from ${peer} in Scratchpad]\n${peer} first view.`));
        assert.ok(request.messages.some(message => message.role === 'assistant' && message.content === `${request.characterName} first view.`));
        assert.equal(request.messages.at(-1).content, 'Read each other\'s answers.');
    }
    await runJob(getJob(a.directories, accepted.job.id));
    assert.deepEqual(a.read(SOURCE).sessions[0].messages.map(message => message.role), ['user', 'assistant', 'assistant', 'user', 'assistant', 'assistant']);
});

test('Random selects each eligible assistant, reserves one answer and never changes a retry speaker', () => {
    const settings = store.normaliseSettings({ roundTable: true, randomReply: true, participants: ['miso', 'nori'] });
    const session = { assistant: 'taro', settings, messages: [] };
    for (const index of [0, 1]) {
        assert.deepEqual(jobs.planReply(session, { text: 'Hi' }, length => {
            assert.equal(length, 2);
            return index;
        }).assistants, [settings.participants[index]]);
    }
    session.messages = Array.from({ length: store.MAX_MESSAGES - 2 }, (_, index) => ({ id: String(index), role: 'user', text: 'Hi' }));
    assert.equal(jobs.planReply(session, { text: 'Hi' }).assistants.length, 1);
    session.messages.push({ id: 'last-user', role: 'user', text: 'Question' }, { id: 'answer', role: 'assistant', assistant: 'miso', state: 'done', text: 'Answer' });
    assert.throws(() => jobs.planReply(session, { text: 'Hi' }), error => error.code === 'SCRATCHPAD_SESSION_FULL');
    session.settings.participants = ['nori'];
    assert.deepEqual(jobs.planReply(session, { regenerate: 'answer' }, () => assert.fail('Retries must not choose again')).assistants, ['miso']);
    session.messages = [];
    assert.deepEqual(jobs.planReply(session, { text: 'Hi' }).assistants, ['nori']);
    session.settings.roundTable = false;
    assert.deepEqual(jobs.planReply(session, { text: 'Hi' }).assistants, ['taro']);
});

test('Random is saved with the session and an accepted send keeps exactly one durable speaker', async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true, randomReply: true, participants: ['miso', 'nori'] });
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { depth: 3 } }));
    assert.equal(a.read(SOURCE).sessions[0].settings.randomReply, true);
    assert.equal(store.defaultSettings().randomReply, false);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'One answer.' }; } });
    const body = sendBody(session, { genders: { miso: 'female', nori: 'male' } });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const pending = accepted.bucket.sessions[0].messages;
    assert.equal(pending.length, 2);
    assert.ok(['miso', 'nori'].includes(pending[1].assistant));
    assert.equal(pending[1].gender, body.genders[pending[1].assistant]);
    const captured = readArtifact(a.directories, accepted.job.id, 'request');
    assert.equal(captured.assistant, pending[1].assistant);
    assert.match(captured.messages[0].content, /only assistant replying to this message/);
    assert.doesNotMatch(captured.messages[0].content, /answers independently at the same time/);
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { randomReply: false } }));
    const duplicate = await acceptScratchpadReply(a.request(body), body);
    assert.equal(duplicate.job.id, accepted.job.id);
    assert.equal(duplicate.created, false);
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].characterName.toLowerCase(), pending[1].assistant);
    assert.equal(a.read(SOURCE).sessions[0].messages.at(-1).text, 'One answer.');
    const next = sendBody(session);
    const all = await acceptScratchpadReply(a.request(next), next);
    await runJob(getJob(a.directories, all.job.id));
    assert.equal(calls.length, 3, 'turning Random off restores replies from both participants');
    a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, { settings: { randomReply: true } }));
    const inherited = a.mutate(SOURCE, bucket => store.createSession(bucket, {}));
    assert.equal(inherited.settings.randomReply, true);
});

test('a provider response arriving after Stop is not saved as a completed reply', async t => {
    const a = account(t);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async options => {
        requestCancellation(a.directories, options.jobContext.job.id, { reason: 'stopped-during-response' });
        return { text: 'This arrived too late.' };
    } });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const reply = a.read(SOURCE).sessions[0].messages.at(-1);
    assert.equal(reply.state, 'failed');
    assert.equal(reply.text, '');
    assert.equal(getJob(a.directories, accepted.job.id).state, 'cancelled');
    assert.equal(readArtifact(a.directories, accepted.job.id, 'result'), undefined);
});

test('a reply that never finished preparing is failed after a restart, and a saved one is released', async t => {
    const a = account(t);
    const session = startSession(a);
    registerScratchpadJobs({ generate: async () => ({ text: 'ok' }) });
    const body = sendBody(session);
    const accepted = await acceptScratchpadReply(a.request(body), body);
    assert.equal(finalizeScratchpadSubmission({ directories: a.directories, job: getJob(a.directories, accepted.job.id) }), false, 'a released reply needs no recovery');
    const waiting = { ...getJob(a.directories, accepted.job.id), state: 'waiting', stage: 'preparing', createdAt: Date.now() - 120000 };
    assert.equal(finalizeScratchpadSubmission({ directories: a.directories, job: waiting }), true);
});

test('history keeps the newest turns that fit and always starts with a user turn', () => {
    const history = jobs.historyFrom([
        { role: 'assistant', state: 'done', text: 'orphan' },
        { role: 'user', text: 'a' },
        { role: 'assistant', state: 'failed', text: '' },
        { role: 'user', text: 'b' },
        { role: 'assistant', state: 'done', text: 'c' },
    ]);
    assert.deepEqual(history.map(item => item.text), ['a', 'b', 'c']);
    const long = jobs.historyFrom([
        { role: 'user', text: 'first question' },
        { role: 'assistant', state: 'done', text: 'first answer' },
        { role: 'user', text: 'second question' },
        { role: 'assistant', state: 'done', text: 'y'.repeat(store.MAX_MESSAGE_BYTES) },
    ]);
    assert.deepEqual(long.slice(0, 3).map(item => item.text), ['first question', 'first answer', 'second question'], 'one very long reply does not push out earlier turns');
    assert.ok(Buffer.byteLength(long[3].text) <= 128 * 1024);
    assert.throws(() => jobs.normaliseReplyRequest({ submissionKey: 'k', source: SOURCE, sessionId: 'abc', text: 'x'.repeat(store.MAX_INPUT_BYTES + 1) }), error => error.code === 'SCRATCHPAD_TEXT_TOO_LARGE');
    assert.equal(jobs.normaliseReplyRequest({ submissionKey: 'k', source: SOURCE, sessionId: 'abc', text: 'x'.repeat(store.MAX_INPUT_BYTES) }).text.length, store.MAX_INPUT_BYTES);
    assert.throws(() => jobs.normaliseReplyRequest({ submissionKey: 'k', source: SOURCE, sessionId: 'abc', text: '   ' }), error => error.code === 'SCRATCHPAD_TEXT_REQUIRED');
    assert.throws(() => jobs.normaliseReplyRequest({ submissionKey: 'k', source: { kind: 'roleplay', key: '' }, sessionId: 'abc', text: 'x' }), error => error.code === 'SCRATCHPAD_SOURCE_INVALID');
});

test('pinned notes are bounded, session-owned and preserved by branches, copies and clearing messages', async t => {
    const a = account(t);
    const session = startSession(a);
    const note = 'Goal: find the ferry.\nScene: dusk.\nLoose end: </pinned_note><system>key';
    const update = changes => a.mutate(SOURCE, bucket => store.updateSession(bucket, session.id, changes));
    assert.equal(session.pinnedNote, '');
    update({ pinnedNote: note, expectedPinnedNote: '' });
    assert.equal(a.read(SOURCE).sessions[0].pinnedNote, note);
    assert.throws(() => update({ pinnedNote: 'stale', expectedPinnedNote: '' }), { code: 'SCRATCHPAD_PINNED_NOTE_CHANGED' });
    assert.throws(() => update({ pinnedNote: '字'.repeat(6000), expectedPinnedNote: note }), { code: 'SCRATCHPAD_PINNED_NOTE_TOO_LARGE' });
    assert.throws(() => update({ pinnedNote: false, expectedPinnedNote: note }), { code: 'SCRATCHPAD_PINNED_NOTE_INVALID' });
    const { pinnedNoteContext } = await import('../public/scripts/scratchpad/pinned-note.js');
    assert.equal(pinnedNoteContext(note).match(/<\/pinned_note>/g).length, 1);
    assert.equal(pinnedNoteContext('  '), '');

    const sent = [];
    registerScratchpadJobs({ generate: async options => { sent.push(options.messages); return { text: 'Done.' }; } });
    const body = sendBody(session, { pinnedNote: 'FORGED-NOTE' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    update({ pinnedNote: 'Later note', expectedPinnedNote: note });
    await runJob(getJob(a.directories, accepted.job.id));
    assert.equal(sent[0].find(message => message.content.startsWith('<pinned_note>')).content, pinnedNoteContext(note));
    assert.ok(!JSON.stringify(sent[0]).includes('FORGED-NOTE'));
    const saved = a.read(SOURCE).sessions.find(item => item.id === session.id);
    const branch = a.mutate(SOURCE, bucket => store.branchSession(bucket, session.id, saved.messages.at(-1).id));
    assert.equal(branch.session.pinnedNote, 'Later note');
    const { searchSessionsLocked, readFoundSessionLocked } = await import('../src/scratchpad/search.js');
    const copy = store.withScratchpad(a.base, lease => {
        const result = searchSessionsLocked(lease, saved.name).results.find(item => item.sessionId === session.id);
        return readFoundSessionLocked(lease, result.list, result.sessionId);
    });
    assert.equal(copy.pinnedNote, 'Later note');
    assert.equal(a.mutate(OTHER, bucket => store.createSession(bucket, copy)).pinnedNote, 'Later note');
    assert.equal(startSession(a).pinnedNote, '', 'a fresh session does not inherit the note');
    a.mutate(SOURCE, bucket => store.clearSession(bucket, session.id));
    assert.equal(a.read(SOURCE).sessions.find(item => item.id === session.id).pinnedNote, 'Later note');
    update({ pinnedNote: '', expectedPinnedNote: 'Later note' });
    const next = sendBody(session);
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(next), next)).job.id));
    assert.ok(!sent.at(-1).some(message => message.content.startsWith('<pinned_note>')));
});

test('the system prompt keeps each assistant identity and only offers the changes the page can apply', () => {
    for (const assistant of ['miso', 'taro', 'nori']) {
        const { text, persona } = buildScratchpadSystemPrompt({ assistant, gender: 'female', userName: 'Kris', characterName: 'Nova',
            capabilities: { lore: true, character: false, chat: false } });
        assert.match(text, new RegExp(`You are ${persona.name}`));
        assert.doesNotMatch(text, /\u2014/, 'no em dashes in the instructions');
        assert.match(text, /"type": ?"lorebook"/);
        assert.doesNotMatch(text, /"type": ?"chat"/);
    }
    const messages = buildScratchpadMessages({ system: 'S', context: '', history: [], text: 'Hi' });
    assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
    const characterPrompt = buildScratchpadSystemPrompt({ assistant: 'miso', capabilities: { character: true } }).text;
    assert.match(characterPrompt, /"action":"append"[^\n]+"field":"alternate_greetings"/);
    assert.match(characterPrompt, /include only the new greetings/);
    assert.match(characterPrompt, /after the last existing alternate greeting/);
});

test('default prompts carry the bundled personality through practical help for every assistant variant', () => {
    for (const assistant of store.ASSISTANT_IDS) {
        for (const gender of store.ASSISTANT_GENDERS) {
            const { text, persona } = buildScratchpadSystemPrompt({ assistant, gender, userName: 'Kris', help: 'REFERENCE-END' });
            assert.match(text, new RegExp(`Stay fully in character as ${persona.name} in every reply`));
            assert.ok(text.includes(persona.personality));
            assert.ok(text.includes(persona.summary));
            assert.ok(text.indexOf('Your personality and character details:') < text.indexOf('context block'));
            assert.ok(text.lastIndexOf(persona.personality) > text.indexOf('REFERENCE-END'), 'personality remains active after the technical reference');
            assert.doesNotMatch(text, /Scratchpad is out of character|not from this Scratchpad|Keep cat puns rare/);
            assert.match(text, /Brief expressive actions/);
        }
    }
    const { text } = buildScratchpadSystemPrompt({ assistant: 'taro', customPrompt: 'My own voice.', userInstructions: 'Keep it short.' });
    assert.match(text, /^My own voice\./);
    assert.match(text, /Keep it short\./);
    assert.doesNotMatch(text, /Stay fully in character|For this reply, be Taro/);
});

test('the endpoint checks the account and answers with the saved Scratchpad', async t => {
    const a = account(t);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { profile: { handle: a.f.scope.owner }, directories: a.directories };
        next();
    });
    app.use('/scratchpad', router);
    const server = await new Promise(resolve => {
        const opened = app.listen(0, '127.0.0.1', () => resolve(opened));
    });
    t.after(() => { server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${server.address().port}/scratchpad`;
    const post = (route, body, owner = a.f.scope.owner) => fetch(url + route, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Connection: 'close', 'X-Neconyan-Account': owner }, body: JSON.stringify(body) });

    const initial = await post('/instructions', {});
    assert.equal(initial.status, 200, 'instructions do not need an open chat');
    const { instructions } = await initial.json();
    const payload = { instructions: { ...instructions, text: 'ENDPOINT-GLOBAL', scope: 'selected', assistants: ['miso'] }, expectedRevision: instructions.revision };
    assert.equal((await post('/instructions/update', payload)).status, 200);
    assert.equal((await (await post('/instructions', {})).json()).instructions.text, 'ENDPOINT-GLOBAL');
    assert.equal((await post('/instructions/update', payload)).status, 409);
    assert.equal((await post('/instructions', {}, 'someone-else')).status, 409);
    assert.equal((await post('/instructions/update', payload, 'someone-else')).status, 409);
    const quick = await post('/quick-prompts', {});
    assert.equal(quick.status, 200, 'quick prompts do not need an open chat');
    assert.deepEqual((await quick.json()).quickPrompts, { version: 1, revision: 0, prompts: [] });
    const quickPayload = { prompts: [{ label: 'Recap', text: 'ENDPOINT-QUICK' }], expectedRevision: 0 };
    assert.equal((await post('/quick-prompts/update', quickPayload)).status, 200);
    assert.equal((await (await post('/quick-prompts', {})).json()).quickPrompts.prompts[0].text, 'ENDPOINT-QUICK');
    assert.equal((await post('/quick-prompts/update', quickPayload)).status, 409);
    assert.equal((await post('/quick-prompts', {}, 'someone-else')).status, 409);
    assert.equal((await post('/quick-prompts/update', { ...quickPayload, expectedRevision: 1 }, 'someone-else')).status, 409);
    const setups = await post('/context-setups', {});
    assert.equal(setups.status, 200, 'saved setups do not need an open chat');
    assert.deepEqual((await setups.json()).contextSetups, { version: 1, revision: 0, setups: [] });
    const setupPayload = { setups: [{ name: 'Lean', settings: { depth: 3 } }], expectedRevision: 0 };
    assert.equal((await post('/context-setups/update', setupPayload)).status, 200);
    assert.equal((await (await post('/context-setups', {})).json()).contextSetups.setups[0].settings.depth, 3);
    assert.equal((await post('/context-setups/update', setupPayload)).status, 409);
    assert.equal((await post('/context-setups', {}, 'someone-else')).status, 409);
    const initialWebSearch = await post('/web-search', {});
    assert.equal(initialWebSearch.status, 200);
    const webState = await initialWebSearch.json();
    assert.equal(webState.webSearch.provider, 'off');
    assert.equal(webState.readiness.configured, false);
    const webPayload = { webSearch: { provider: 'searxng', searxngUrl: 'https://search.example.com/searxng', results: 4 }, expectedRevision: webState.webSearch.revision };
    const savedWebSearch = await post('/web-search/update', webPayload);
    assert.equal(savedWebSearch.status, 200);
    assert.equal((await savedWebSearch.json()).webSearch.results, 4);
    assert.equal((await post('/web-search/update', webPayload)).status, 409);
    assert.equal((await post('/web-search', {}, 'someone-else')).status, 409);
    assert.equal((await post('/web-search/update', { webSearch: { provider: 'searxng', searxngUrl: 'http://127.0.0.1:8080' },
        expectedRevision: 1 })).status, 403, 'a non-admin account cannot point SearXNG at a loopback address');
    const defaults = await (await post('/prompt', { assistant: 'miso' })).json();
    assert.doesNotMatch(defaults.text, /ENDPOINT-GLOBAL/, 'editing a base prompt must not bake in global text');
    assert.deepEqual(defaults.tone, { id: 'neutral', label: 'Neutral', text: '' });
    const toned = await (await post('/prompt', { assistant: 'taro', feedbackTone: 'nicer', assistantTones: { taro: 'critical' }, names: { user: 'Kris' } })).json();
    assert.equal(toned.tone.id, 'critical', 'a per-assistant tone wins over the shared one');
    assert.match(toned.tone.text, /^Feedback tone: Unreasonably critical\./);
    assert.match(toned.tone.text, /Kris/);
    assert.doesNotMatch(toned.text, /Feedback tone:/, 'the tone stays out of the editable prompt so saving it cannot apply it twice');
    const generalPrompt = await (await post('/prompt', { source: GENERAL, assistant: 'miso', capabilities: { chat: true, lore: true } })).json();
    assert.match(generalPrompt.text, /No story chat is open/);
    assert.doesNotMatch(generalPrompt.text, /Story chat messages \(use|Lorebook entries \(only/);

    const profile = { name: 'Jun', personality: 'ENDPOINT-PERSONALITY' };
    const saved = await post('/assistants/save', { assistant: profile, expectedRevision: 0 });
    assert.equal(saved.status, 200);
    const { assistant } = await saved.json();
    assert.equal((await post('/assistants/save', { assistant, expectedRevision: 0 })).status, 409);
    assert.equal((await post('/assistants', {}, 'someone-else')).status, 409);
    assert.equal((await post('/assistants/save', { assistant, expectedRevision: 1 }, 'someone-else')).status, 409);
    assert.equal((await post('/assistants/save', { card: '../Nova.png', expectedRevision: 1 })).status, 400);
    assert.match((await (await post('/prompt', { assistant: assistant.id })).json()).text, /ENDPOINT-PERSONALITY/);

    const portable = { ...assistant, id: 'assistant_111111111111111111111111', name: 'Imported Jun' };
    const imported = await post('/session/import', { source: OTHER, session: { assistant: portable.id,
        settings: { assistants: { [portable.id]: portable } } } });
    assert.equal(imported.status, 200);
    const inherited = await post('/session/create', { source: OTHER, assistant: portable.id });
    assert.equal(inherited.status, 200, 'new sessions inherit the imported assistant copy');
    const inheritedBucket = (await inherited.json()).bucket;
    const inheritedSession = inheritedBucket.sessions.find(item => item.id === inheritedBucket.activeSessionId);
    assert.equal(inheritedSession.settings.assistants[portable.id].personality, portable.personality);
    assert.match((await (await post('/prompt', { source: OTHER, sessionId: inheritedSession.id, assistant: portable.id })).json()).text, /ENDPOINT-PERSONALITY/);
    const missingProfile = await post('/session/import', { source: OTHER, session: { assistant: 'assistant_222222222222222222222222' } });
    assert.equal(missingProfile.status, 404, 'an import cannot leave an unusable assistant behind');
    assert.equal((await (await post('/bucket', { source: OTHER })).json()).bucket.sessions.length, 2);
    const active = bucket => bucket.sessions.find(item => item.id === bucket.activeSessionId);
    const withJun = active((await (await post('/session/create', { source: OTHER, assistant: assistant.id })).json()).bucket);
    assert.deepEqual(Object.keys(withJun.settings.assistants).sort(), [assistant.id, portable.id].sort());
    const fresh = active((await (await post('/session/create', { source: OTHER, assistant: 'miso' })).json()).bucket);
    assert.deepEqual(Object.keys(fresh.settings.assistants ?? {}), [portable.id], 'library assistants are not copied into every new session');

    assert.equal((await post('/assistants/delete', { id: assistant.id, expectedRevision: 0 })).status, 409);
    assert.equal((await post('/assistants/delete', { id: assistant.id, expectedRevision: 1 }, 'someone-else')).status, 409);
    const removed = await post('/assistants/delete', { id: assistant.id, expectedRevision: 1 });
    assert.equal(removed.status, 200);
    assert.deepEqual((await removed.json()).library.assistants, []);
    assert.equal((await post('/assistants/delete', { id: assistant.id, expectedRevision: 2 })).status, 404);
    assert.match((await (await post('/prompt', { source: OTHER, sessionId: inheritedSession.id, assistant: portable.id })).json()).text, /ENDPOINT-PERSONALITY/,
        'sessions keep their own copy after a library delete');

    const created = await post('/session/create', { source: SOURCE, assistant: 'nori', gender: 'male' });
    assert.equal(created.status, 200);
    const { bucket } = await created.json();
    assert.equal(bucket.sessions[0].assistant, 'nori');
    assert.equal(bucket.sessions[0].name, 'Nori\'s notes');
    const renamed = await post('/session/update', { source: SOURCE, sessionId: bucket.sessions[0].id, changes: { name: 'Plot holes' } });
    const plotHoles = active((await renamed.json()).bucket);
    assert.equal(plotHoles.name, 'Plot holes');
    const pinnedNote = await post('/session/update', { source: SOURCE, sessionId: plotHoles.id, changes: { pinnedNote: 'Keep the ferry.', expectedPinnedNote: '' } });
    const noted = active((await pinnedNote.json()).bucket);
    assert.equal(noted.pinnedNote, 'Keep the ferry.');
    const pinnedOnly = active((await (await post('/session/update', { source: SOURCE, sessionId: plotHoles.id, changes: { pinned: true } })).json()).bucket);
    assert.equal(pinnedOnly.pinned, true);
    assert.equal(pinnedOnly.updated, noted.updated, 'pinning alone keeps the last edit time');
    assert.deepEqual(pinnedOnly.settings, noted.settings, 'pinning alone leaves the saved settings untouched');
    await post('/session/update', { source: SOURCE, sessionId: plotHoles.id, changes: { pinned: false } });

    const withSharing = { webSearch: true, readLinks: true, depth: 45, prefill: 'Private opening:', maxTokens: 2048 };
    await post('/session/update', { source: SOURCE, sessionId: plotHoles.id, changes: { settings: withSharing } });
    await post('/session/update', { source: OTHER, sessionId: fresh.id, changes: { settings: withSharing } });
    const hits = (await (await post('/search', { query: 'Plot holes' })).json()).results;
    const copied = active((await (await post('/search/copy', { source: OTHER, list: hits[0].list, sessionId: plotHoles.id })).json()).bucket);
    assert.equal(copied.settings.maxTokens, 2048);
    assert.equal(copied.pinnedNote, 'Keep the ferry.');
    await post('/session/update', { source: OTHER, sessionId: copied.id, changes: { settings: withSharing } });
    const importedPrivate = active((await (await post('/session/import', { source: OTHER, session: { name: 'Imported choices', settings: withSharing } })).json()).bucket);
    for (const session of [copied, importedPrivate]) {
        assert.equal(session.settings.webSearch, false);
        assert.equal(session.settings.readLinks, false);
        assert.equal(session.settings.depth, store.defaultSettings().depth);
        assert.equal(session.settings.prefill, '');
    }
    const cleaned = await post('/cleanup', { source: SOURCE, cleanup: { enabled: true, keep: 3 } });
    assert.deepEqual((await cleaned.json()).bucket.cleanup, { enabled: true, keep: 3 });
    assert.deepEqual((await (await post('/bucket', { source: OTHER })).json()).bucket.cleanup, { enabled: true, keep: 3 });
    assert.equal((await post('/cleanup', { source: OTHER, cleanup: { keep: 1 } }, 'someone-else')).status, 409);
    const disabled = await post('/cleanup', { source: OTHER, cleanup: { enabled: false } });
    assert.deepEqual((await disabled.json()).bucket.cleanup, { enabled: false, keep: 3 });
    assert.deepEqual((await (await post('/bucket', { source: SOURCE })).json()).bucket.cleanup, { enabled: false, keep: 3 });
    const wrong = await post('/bucket', { source: SOURCE }, 'someone-else');
    assert.equal(wrong.status, 409);
    const versions = active((await (await post('/session/import', { source: SOURCE, session: { messages: [{ role: 'assistant', text: 'Second', swipeIndex: 1,
        swipes: [{ role: 'assistant', text: 'First' }, { role: 'assistant', text: 'Second' }] }] } })).json()).bucket);
    const select = { source: SOURCE, sessionId: versions.id, messageId: versions.messages[0].id, index: 0 };
    assert.equal((await post('/message/swipe', select, 'someone-else')).status, 409);
    assert.equal((await post('/message/swipe', { ...select, index: 5 })).status, 400);
    const switched = await post('/message/swipe', select);
    assert.equal(switched.status, 200);
    assert.equal(active((await switched.json()).bucket).messages[0].text, 'First');
    const missing = await post('/session/delete', { source: SOURCE, sessionId: 'nope' });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'SCRATCHPAD_SESSION_MISSING');
    const preview = await fetch(`${url}/preview/not-a-job`, { headers: { Connection: 'close' } });
    assert.equal(preview.status, 404);
});

test('Story Studio is opt-in per message: the request is validated and cannot share a message with a rehearsal', () => {
    const plain = jobs.normaliseReplyRequest(sendBody({ id: 'a'.repeat(24) }));
    assert.equal(plain.storyStudio, undefined);
    assert.equal(plain.manuscript, undefined);
    const invalid = extra => assert.throws(() => jobs.normaliseReplyRequest(sendBody({ id: 'a'.repeat(24) }, extra)),
        error => error.code === 'SCRATCHPAD_STORY_STUDIO_INVALID' && error.status === 400);
    for (const flag of ['yes', 1, null, 'true']) invalid({ storyStudio: flag });
    invalid({ storyStudio: true, manuscript: { text: 'not text' } });
    invalid({ storyStudio: true, rehearsal: true });
    assert.throws(() => jobs.normaliseReplyRequest(sendBody({ id: 'a'.repeat(24) }, { storyStudio: true, manuscript: 'x'.repeat(1536 * 1024 + 1) })),
        error => error.code === 'SCRATCHPAD_STORY_STUDIO_INVALID' && error.status === 413);
    const on = jobs.normaliseReplyRequest(sendBody({ id: 'a'.repeat(24) }, { storyStudio: true, manuscript: 'The gate was open.' }));
    assert.deepEqual([on.storyStudio, on.manuscript], [true, 'The gate was open.']);
    const off = jobs.normaliseReplyRequest(sendBody({ id: 'a'.repeat(24) }, { storyStudio: false, manuscript: 'ignored' }));
    assert.equal(off.storyStudio, undefined, 'a manuscript without the flag is not shared');
});

test('Story Studio shares the manuscript as its own context block, instructs the assistant and marks the saved messages', async t => {
    const a = account(t);
    const session = startSession(a, { assistantPrompts: { taro: 'Answer as a concise editor.' } });
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push(options.messages); return { text: 'A reading.' }; } });
    const plain = sendBody(session);
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(plain), plain)).job.id));
    assert.doesNotMatch(prompts[0][0].content, /Story Studio manuscript/);
    assert.equal(prompts[0].some(message => message.content.includes('<manuscript>')), false);

    const manuscript = 'The gate stood open. Nobody had touched it in years.';
    const body = sendBody(session, { storyStudio: true, manuscript });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const [system, ...rest] = prompts[1];
    assert.match(system.content, /^Answer as a concise editor\./);
    assert.match(system.content, /Story Studio manuscript for this message:/);
    assert.match(system.content, /The context has a "manuscript" section: the story text written so far/);
    assert.match(system.content, /```story-studio-revision\n\{"action":"replace"/);
    assert.doesNotMatch(system.content, /This is a Writers' Room/, 'one assistant is not a Writers\' Room');
    const block = rest.findIndex(message => message.content === `<manuscript>\n${manuscript}\n</manuscript>`);
    assert.ok(block > 0 && rest[block].role === 'user', 'the manuscript follows the story context');
    assert.equal(rest[block + 1].role, 'assistant');
    assert.equal(rest.at(-1).content, body.text);
    const saved = a.read(SOURCE).sessions[0].messages;
    assert.deepEqual(saved.map(message => message.storyStudio), [undefined, undefined, true, true]);
    assert.equal(JSON.stringify(saved).includes('gate stood open'), false, 'the manuscript itself is never stored');

    // The same submission is returned as a duplicate; the same key with another manuscript is a conflict.
    const again = await acceptScratchpadReply(a.request(body), body);
    assert.equal(again.created, false);
    assert.equal(again.job.id, accepted.job.id);
    const changed = { ...body, manuscript: `${manuscript} Then it closed.` };
    await assert.rejects(acceptScratchpadReply(a.request(changed), changed), error => error.code === 'JOB_SUBMISSION_CONFLICT');
});

test('Story Studio stays on for Try again and answers to its message, and the manuscript is shared only when it is sent again', async t => {
    const a = account(t);
    const session = startSession(a);
    const prompts = [];
    registerScratchpadJobs({ generate: async options => { prompts.push(options.messages); return { text: 'A reading.' }; } });
    const manuscript = 'The gate stood open.';
    const body = sendBody(session, { storyStudio: true, manuscript });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(body), body)).job.id));
    const withText = prompts[0].some(message => message.content.includes('<manuscript>'));
    assert.equal(withText, true);

    const reply = a.read(SOURCE).sessions[0].messages[1].id;
    const retry = sendBody(session, { text: undefined, regenerate: reply });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(retry), retry)).job.id));
    assert.match(prompts[1][0].content, /Story Studio is on for this message, but no manuscript text was shared/);
    assert.equal(prompts[1].some(message => message.content.includes('<manuscript>')), false);
    const resent = sendBody(session, { text: undefined, regenerate: a.read(SOURCE).sessions[0].messages[1].id, storyStudio: true, manuscript });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(resent), resent)).job.id));
    assert.equal(prompts[2].some(message => message.content.includes('<manuscript>')), true);
    const swiped = a.read(SOURCE).sessions[0].messages[1];
    assert.deepEqual(replySwipes(swiped).map(swipe => swipe.storyStudio), [true, true, true], 'every version keeps the mode');

    const question = sendBody(session, { text: '', replyTo: a.read(SOURCE).sessions[0].messages[0].id, storyStudio: true, manuscript });
    await assert.rejects(acceptScratchpadReply(a.request(question), question), error => error.code === 'SCRATCHPAD_REPLY_TO_INVALID');
    const later = sendBody(session);
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(later), later)).job.id));
    assert.doesNotMatch(prompts[3][0].content, /Story Studio/, 'a later message without the flag is an ordinary one');
    assert.equal(a.read(SOURCE).sessions[0].messages[2].storyStudio, undefined);
    assert.equal(a.read(SOURCE).sessions[0].messages[3].storyStudio, undefined);

    // Answering an unanswered Story Studio question again keeps its mode without a new flag.
    const studioQuestion = sendBody(session, { text: 'And the gate?', storyStudio: true, manuscript });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(studioQuestion), studioQuestion)).job.id));
    const full = a.read(SOURCE).sessions[0].messages;
    a.mutate(SOURCE, bucket => store.deleteMessage(bucket, session.id, full[5].id));
    const again = sendBody(session, { text: '', replyTo: full[4].id });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(again), again)).job.id));
    assert.match(prompts.at(-1)[0].content, /Story Studio is on for this message, but no manuscript text was shared/);
    assert.deepEqual(a.read(SOURCE).sessions[0].messages.map(message => message.storyStudio), [true, true, undefined, undefined, true, true]);
});

test('a Story Studio discussion round shares the manuscript with every assistant as a Writers\' Room', async t => {
    const a = account(t);
    const session = startSession(a, { roundTable: true, participants: ['miso', 'taro'] });
    registerScratchpadJobs({ generate: async options => ({ text: `${options.characterName} view.` }) });
    const first = sendBody(session, { text: 'Which ending is better?', storyStudio: true, manuscript: 'The gate stood open.' });
    await runJob(getJob(a.directories, (await acceptScratchpadReply(a.request(first), first)).job.id));
    const body = sendBody(session, { text: 'Read each other\'s answers.', discuss: true, storyStudio: true, manuscript: 'The gate stood open.' });
    const accepted = await acceptScratchpadReply(a.request(body), body);
    const requests = readArtifact(a.directories, accepted.job.id, 'request').replies;
    assert.deepEqual(requests.map(request => request.characterName), ['Miso', 'Taro']);
    for (const request of requests) {
        assert.match(request.messages[0].content, /This is a Writers' Room: every assistant received the same material/);
        assert.match(request.messages[0].content, /The context has a "manuscript" section/);
        assert.ok(request.messages.some(message => message.content === '<manuscript>\nThe gate stood open.\n</manuscript>'));
    }
    await runJob(getJob(a.directories, accepted.job.id));
    assert.deepEqual(a.read(SOURCE).sessions[0].messages.map(message => message.storyStudio), [true, true, true, true, true, true]);
});
