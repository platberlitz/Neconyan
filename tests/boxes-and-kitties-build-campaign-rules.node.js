// Campaign builds keep the interview, setup and character check behaviour they
// had before Kamige Maker. This file uses only what the app had then, so it
// also runs, and passes, on 5cc55630f: that is where its expected results
// come from.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { readCharacterChecks } = await import('../src/boxes-and-kitties/modules/build-shared.js');
const { requireBuild, updateBuild } = await import('../src/boxes-and-kitties/store/builds.js');
const { campaignKeepsakes } = await import('../src/boxes-and-kitties/builder/notes.js');
const { makeCharacterPng } = await import('./boxes-and-kitties-build-fixture.js');
const { PART_VALUES, call, makeBuild, readBuild, reply, run, settled, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');

const HASH = 'b'.repeat(64);
const question = (id, plain, extra = {}) => ({ id, plain, voiced: null, suggestions: [], answer: '', skipped: false, ...extra });
const round = (id, questions, extra = {}) => ({ id, step: 'questions', askedBy: null, greeting: '', voiceFailed: null, questions, ...extra });
const check = (id, extra = {}) => ({
    id,
    subject: { kind: 'card', key: 'mira.png', cardHash: HASH },
    trait: 'relationships',
    asWritten: 'She is betrothed to Rowan.',
    proposed: 'Mira is no longer betrothed.',
    decision: 'keep',
    ...extra,
});
const stored = (server, id) => requireBuild(server.root, id).build;
const premise = { premise: { value: PART_VALUES.premise, status: 'drafted' } };

/** Old rounds and checks, put on disk as an earlier version left them. */
async function withInterview(server, build, interview) {
    await updateBuild(server.root, build.id, {}, current => ({ ...current, interview }));
    return stored(server, build.id);
}

function writeMira(server, description) {
    fs.writeFileSync(path.join(server.directories.characters, 'mira.png'), makeCharacterPng({ name: 'Mira', description }));
}

async function finished(server, build, body) {
    const started = await run(server, build, body);
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    return done;
}

const promptsOf = (server, from = 0) => server.model.requests.slice(from).map(request => request.messages.map(message => message.content).join('\n'));

test('a sealed campaign shows its old rounds, checks and setup as they are stored', async t => {
    const server = await startServer(t);
    const made = await makeBuild(server, { withCard: true, sealed: true, parts: premise, setup: { castFit: { 'mira.png': 'Keeps the lantern.' } } });
    const interview = {
        rounds: [
            round('round-1', [
                question('q-1', 'Should Mira arrive first?', { suggestions: ['Mira first', 'Later'], answer: 'Yes, with her lantern.' }),
                question('q-2', 'Is she betrothed to Rowan?', { voiced: 'Betrothed to Rowan, is she?', skipped: true }),
            ], { greeting: 'Mira sent me.' }),
            round('round-2', [question('q-1', 'Who rules the valley?')], { step: 'write', voiceFailed: 'timeout' }),
        ],
        characterChecks: [check('check-1', { decision: 'allow' })],
    };
    await withInterview(server, made, interview);
    const shown = await readBuild(server, made.id);
    assert.deepEqual(shown.interview, interview);
    assert.deepEqual(shown.setup, stored(server, made.id).setup);
    assert.deepEqual(shown.setup.castFit, { 'mira.png': 'Keeps the lantern.' });
    assert.deepEqual(Object.keys(shown.setup.castSelection).sort(), ['id', 'manifestHash', 'revision']);

    const copy = await call(server, 'POST', `/builds/${made.id}/copy`, {});
    assert.deepEqual(copy.data.build.interview, interview, 'a copy shows them too');
    const version = await call(server, 'POST', `/builds/${made.id}/versions`, {});
    const restored = await call(server, 'POST', `/builds/${made.id}/versions/${version.data.version.n}/restore`, { revision: shown.revision });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.deepEqual(restored.data.build.interview, interview, 'and so does a restored version');
});

test('a sealed campaign takes an answer for any of its questions and its setup as sent', async t => {
    const server = await startServer(t);
    const made = await makeBuild(server, { withCard: true, sealed: true, parts: premise, setup: { castFit: { 'mira.png': 'Keeps the lantern.' } } });
    const interview = {
        rounds: [round('round-1', [question('q-1', 'Should Mira arrive first?'), question('q-2', 'How dark?', { answer: 'Grim.' })])],
        characterChecks: [check('check-1')],
    };
    const before = await withInterview(server, made, interview);
    const saved = await call(server, 'PUT', `/builds/${made.id}`, {
        revision: before.revision,
        interview: { rounds: [{ id: 'round-1', questions: [{ id: 'q-1', plain: 'Changed?', answer: 'Yes, with her lantern.' }, { id: 'q-2', skipped: true }, { id: 'q-9', answer: 'Invented' }] }], characterChecks: [] },
        setup: { ...before.setup, castFit: {}, tier: 'alley-cat' },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const expected = {
        rounds: [round('round-1', [question('q-1', 'Should Mira arrive first?', { answer: 'Yes, with her lantern.' }), question('q-2', 'How dark?', { answer: 'Grim.', skipped: true })])],
        characterChecks: [check('check-1')],
    };
    assert.deepEqual(saved.data.build.interview, expected);
    const kept = stored(server, made.id);
    assert.deepEqual(kept.interview, expected, 'nothing else is written beside an answer');
    assert.deepEqual(kept.setup, { ...before.setup, castFit: {}, tier: 'alley-cat' });
    assert.deepEqual(saved.data.build.setup, kept.setup);
});

test('an imported campaign keeps its rounds as an ordinary part of the interview', async t => {
    const server = await startServer(t);
    for (const sealed of [false, true]) {
        const made = await makeBuild(server, { sealed, parts: premise });
        const rounds = [round('round-1', [question('q-1', 'Who rules the valley?', { answer: 'The regent.' })])];
        await withInterview(server, made, { rounds, characterChecks: [] });
        const file = await call(server, 'GET', `/builds/${made.id}/export`);
        const imported = await call(server, 'POST', '/builds/import', file.data);
        assert.equal(imported.status, 201, JSON.stringify(imported.data));
        assert.deepEqual(imported.data.build.interview.rounds, rounds, sealed ? 'sealed' : 'open');
        assert.deepEqual(stored(server, imported.data.build.id).interview.rounds, rounds);
    }
});

test('a campaign check quotes the words the model quoted, no more and no fewer', async t => {
    const server = await startServer(t);
    writeMira(server, 'Mira tends the lamps. Her diary says she is betrothed to Rowan. The entry was forged. Her brother lives abroad.');
    const made = await makeBuild(server, { withCard: true });
    server.model.answers.set('build-questions', JSON.stringify({
        questions: [],
        characterChecks: [
            { subject: 'mira.png', trait: 'relationships', asWritten: 'she is betrothed to Rowan.', proposed: 'Mira is no longer betrothed.' },
            { subject: 'Mira', trait: 'relationships', asWritten: 'Mira tends the lamps.', proposed: 'Mira looks for company.' },
            { subject: 'mira.png', trait: 'relationships', asWritten: 'She is married to Rowan.', proposed: 'Misquoted.' },
        ],
    }));
    const done = await finished(server, made, { action: 'questions' });
    assert.equal(done.result.checks, 2);
    const { characterChecks } = stored(server, made.id).interview;
    const [{ subject: { cardHash } }] = characterChecks;
    assert.match(cardHash, /^[a-f0-9]{64}$/);
    const subject = { kind: 'card', key: 'mira.png', cardHash };
    assert.deepEqual(characterChecks, [
        check('check-1', { subject, asWritten: 'she is betrothed to Rowan.' }),
        check('check-2', { subject, asWritten: 'Mira tends the lamps.', proposed: 'Mira looks for company.' }),
    ]);

    // The persona has no card file, so a check on it carries no fingerprint.
    const [persona] = readCharacterChecks(
        [{ subject: 'persona', trait: 'history', asWritten: 'keeps the lighthouse', proposed: 'Ada has left the lighthouse.' }],
        { persona: { key: 'persona-1', name: 'Ada', text: 'Ada keeps the lighthouse. That was long ago.' } }, []);
    assert.deepEqual(persona, { subject: { kind: 'persona', key: 'persona-1', cardHash: null }, trait: 'history', asWritten: 'keeps the lighthouse', proposed: 'Ada has left the lighthouse.' });
});

test('an Allow in a campaign stands after the card is edited, through a save and a whole job', async t => {
    const server = await startServer(t);
    writeMira(server, 'She is betrothed to Rowan. That story is false.');
    const made = await makeBuild(server, { withCard: true });
    const before = await withInterview(server, made, { rounds: [], characterChecks: [check('check-1')] });
    writeMira(server, 'She has never met Rowan.');
    const allowed = [check('check-1', { decision: 'allow' })];
    const saved = await call(server, 'PUT', `/builds/${made.id}`, { revision: before.revision, interview: { rounds: [], characterChecks: allowed } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.build.interview.characterChecks, allowed);

    await finished(server, saved.data.build, { action: 'write', parts: ['premise', 'core'] });
    assert.deepEqual(stored(server, made.id).interview.characterChecks, allowed, 'a job settles nothing by itself');
    const prompts = promptsOf(server);
    assert.equal(prompts.length, 2);
    for (const prompt of prompts) {
        assert.match(prompt, /allowed for this campaign only: Mira is no longer betrothed\./);
        assert.ok(prompt.includes('"subject": the card key, or "persona", "trait"'), 'only the cards and the persona can be asked about');
        assert.doesNotMatch(prompt, /kamige/i, 'every step of the job is asked for a campaign');
    }
});

test('each campaign question round is a round of its own, whatever was asked before', async t => {
    const server = await startServer(t);
    for (const sealed of [false, true]) {
        const label = sealed ? 'sealed' : 'open';
        const made = await makeBuild(server, { sealed, parts: premise });
        await finished(server, made, { action: 'questions' });
        await finished(server, await readBuild(server, made.id), { action: 'questions' });
        const asked = [question('q-1', 'How dark should it get?', { suggestions: ['Light', 'Grim'] }), question('q-2', 'Who do you play?')];
        const twice = [round('round-1', asked), round('round-2', asked)];
        assert.deepEqual(stored(server, made.id).interview.rounds, twice, label);
        const shown = await readBuild(server, made.id);
        assert.deepEqual(shown.interview.rounds, twice, label);

        const answers = [{ id: 'round-1', answer: 'Grim, please.' }, { id: 'round-2', answer: 'Not too grim.' }];
        const rounds = shown.interview.rounds.map((item, at) => ({ ...item, questions: [{ ...item.questions[0], answer: answers[at].answer }, item.questions[1]] }));
        const saved = await call(server, 'PUT', `/builds/${made.id}`, { revision: shown.revision, interview: { ...shown.interview, rounds } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const from = server.model.requests.length;
        await finished(server, saved.data.build, { action: 'questions' });
        const [prompt] = promptsOf(server, from);
        for (const { answer } of answers) assert.ok(prompt.includes(answer), `${label}: the next round reads '${answer}'`);
        assert.equal(stored(server, made.id).interview.rounds.length, 3, label);
    }
});

test('questions raised while a sealed campaign is written reach the player', async t => {
    const server = await startServer(t);
    const made = await makeBuild(server, { sealed: true });
    server.model.answers.set('build-premise', reply('premise', { questions: [{ plain: 'Which gate opens first?', suggestions: [] }] }));
    const done = await finished(server, made, { action: 'write', parts: ['premise'] });
    assert.equal(done.result.questions, 1);
    assert.deepEqual((await readBuild(server, made.id)).interview.rounds, [round('round-1', [question('q-1', 'Which gate opens first?')], { step: 'write' })]);
});

test('asking for a change to an empty campaign part says the part is empty', async t => {
    const server = await startServer(t);
    const made = await makeBuild(server);
    const refused = await run(server, made, { action: 'revise', parts: ['core'] });
    assert.deepEqual([refused.status, refused.data.error], [409, 'part_empty']);
});

test('gives a campaign keepsake with an owner nobody knows to the player', async (t) => {
    const server = await startServer(t);
    const names = { player: 'Player', ally: 'Sir Hesketh', members: [{ key: 'mira.png', avatar: 'mira.png', name: 'Mira' }] };
    for (const [owner, kept, given] of [['mira', 'player', 'Player'], ['npc-gm-avatar', 'player', 'Player'], ['mira.png', 'mira.png', null], ['ally', 'ally', 'Sir Hesketh']]) {
        const token = { owner, name: 'Plain token', about: 'A plain token.' };
        const { id } = await makeBuild(server, { withCard: true, parts: { keepsakes: { value: [token], status: 'drafted' } } });
        const build = stored(server, id);
        assert.equal(build.parts.keepsakes.value[0].owner, kept, owner);
        assert.deepEqual(campaignKeepsakes(build.parts.keepsakes.value, names).map(item => [item.owner, item.name]), given ? [[given, 'Plain token']] : [], owner);
    }
});

test('reports why a campaign could not be voiced as before, sealed or not', async (t) => {
    const server = await startServer(t);
    server.model.answers.set('build-ask', () => { throw new Error('the line went dead'); });
    for (const sealed of [false, true]) {
        const { id } = await makeBuild(server, { parts: premise });
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed, setup: { ...build.setup, gm: 'beau' } }));
        const done = await finished(server, await readBuild(server, id), { action: 'questions' });
        assert.equal(done.result.voice.reason, 'model_error');
        assert.match(done.result.voice.detail, /the line went dead/);
    }
});
