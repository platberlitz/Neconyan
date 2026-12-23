// The Game Master asks the builder's questions (plan 1.5, 3.13, milestone
// M6b): the plain round is saved first, then one 'build-ask' call words it in
// the picked Game Master's voice. Every line is checked in code, a failed
// line or call falls back to plain words with the reason, the house voice
// rules hold, and no card, Voice Sheet or pack is ever written.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const bk = await import('../src/boxes-and-kitties/service.js');
const { HOUSE_GMS, housePackFor, packHash } = await import('../src/boxes-and-kitties/content/gm-packs.js');
const { gmVoiceSheet, LIVE_HOUSE_VOICES } = await import('../src/boxes-and-kitties/gm-voice-source.js');
const { gmVoiceFor } = await import('../src/boxes-and-kitties/turn-job.js');
const { fallbackVoiceSheet, gmDir, writeGmPack } = await import('../src/boxes-and-kitties/gms.js');
const { hasAnyFaceGlyph, hasKaomoji, houseVoicePolicy } = await import('../src/boxes-and-kitties/prompts/house-voice.js');
const { renderVoiceSheet } = await import('../src/boxes-and-kitties/prompts/voice.js');
const { checkVoicedRound, knownNames, namesIn, resolveAsker, withRoundWording } = await import('../src/boxes-and-kitties/builder/ask.js');
const { planBuildRun } = await import('../src/boxes-and-kitties/builder/run.js');
const { MIRA_TEXT, call, makeBuild, readBuild, run, settled, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');

const PLAIN = Object.freeze([
    { plain: 'How dark should it get?', suggestions: ['Light', 'Grim'] },
    { plain: 'Should Mira travel with you from the start?', suggestions: ['Yes', 'Later'] },
]);
const CHECK = { subject: 'mira.png', trait: 'personality', asWritten: 'never lies', proposed: 'Mira lies to protect the court.' };

const promptOf = request => request.messages.map(message => message.content).join('\n');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** The planner's plain round, and a scripted Game Master reply. */
function script(server, ask, { questions = PLAIN, characterChecks = [] } = {}) {
    const seen = {};
    server.model.answers.set('build-questions', request => {
        seen.questions = promptOf(request);
        return { text: JSON.stringify({ questions, characterChecks }), model: 'mock' };
    });
    server.model.answers.set('build-ask', request => {
        seen.ask = promptOf(request);
        seen.askRequest = request;
        return typeof ask === 'function' ? ask(request) : { text: JSON.stringify(ask), model: 'mock' };
    });
    return seen;
}

async function askRound(server, build) {
    const started = await run(server, build, { action: 'questions' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const after = await readBuild(server, build.id);
    return { started, done, after, round: after.interview.rounds.at(-1) };
}

function writeCustomGm(server, { id = 'gm-abcdefghij', voiceSheet, status = 'ready' } = {}) {
    fs.mkdirSync(gmDir(server.root, id), { recursive: true });
    writeGmPack(server.root, {
        schema: 'bk.gm/1',
        id,
        kind: 'custom',
        status,
        voiceSource: status === 'ready' ? 'model' : 'fallback',
        createdAt: '2026-12-21T00:00:00.000Z',
        displayName: 'Captain Wren',
        pronouns: '',
        tagline: 'Runs the table in their own voice.',
        voiceSheet,
        avatarNpc: { role: 'support', health: 14, skills: { notice: 40, persuade: 40, melee: 30 } },
        portrait: null,
        expressions: [],
        sprites: {},
        frame: 'portrait',
        kittylessDisplayName: 'Captain Wren',
        notice: false,
        source: { avatar: 'wren.png', cardHash: 'a'.repeat(64), importedAt: '2026-12-21T00:00:00.000Z', spec: 'chara_card_v2' },
    });
    return { id, file: path.join(gmDir(server.root, id), 'gm.json') };
}

test('the Voice Sheet comes from the one source play uses; play reads it unchanged', () => {
    assert.deepEqual([...LIVE_HOUSE_VOICES], ['mecha-kris']);
    for (const pack of Object.values(HOUSE_GMS)) {
        const campaign = { frozen: { gm: { id: pack.id, kind: pack.kind, hash: packHash(pack), displayName: pack.displayName, voiceSheet: pack.voiceSheet } } };
        assert.deepEqual(gmVoiceFor(campaign).voiceSheet, gmVoiceSheet(pack), pack.id);
    }
    // Mecha-Kris is read live from his current pack, even from an older frozen sheet.
    const old = { ...housePackFor('mecha-kris').voiceSheet, identity: 'An older Mecha-Kris sheet.' };
    assert.deepEqual(gmVoiceSheet({ id: 'mecha-kris', kind: 'bundled', voiceSheet: old }), housePackFor('mecha-kris').voiceSheet);
    assert.equal(gmVoiceSheet({ id: 'bella', kind: 'bundled', voiceSheet: { ...housePackFor('bella').voiceSheet, identity: 'Frozen Bella.' } }).identity, 'Frozen Bella.');
});

test('no Game Master picked: no build-ask call, and the round stays in plain words', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    script(server, { greeting: 'unused', questions: [] });
    const estimate = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'questions' });
    assert.equal(estimate.data.plan.requests, 1);
    assert.equal(estimate.data.plan.voice, false);
    const { done, round } = await askRound(server, build);
    assert.deepEqual(server.model.calls, ['build-questions']);
    assert.equal(round.askedBy, null);
    assert.equal(round.greeting, '');
    assert.equal(round.voiceFailed, null);
    assert.ok(round.questions.every(question => question.voiced === null));
    assert.deepEqual(done.result.voice, { round: round.id, state: 'no_gm' });
});

test('Beau asks: his sheet and house directive reach the prompt, his greeting gains a kaomoji, the plain wording stays', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { withCard: true, setup: { gm: 'beau' } });
    const cardBefore = server.cardHash();
    const packBefore = packHash(housePackFor('beau'));
    const seen = script(server, {
        greeting: 'Good evening, my lord. A few small questions before I lay the table.',
        questions: [
            { id: 'q-1', text: 'How dark shall we take it, my lord? Candlelight, or the cellar with the door shut? (・_・;)' },
            { id: 'q-2', text: 'And Mira, my lord: shall she walk beside you from the very first step?' },
        ],
    }, { characterChecks: [CHECK] });
    const estimate = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'questions' });
    assert.equal(estimate.data.plan.requests, 2, 'the Game Master\'s wording is one more request');
    const { done, round, after } = await askRound(server, build);
    assert.deepEqual(server.model.calls, ['build-questions', 'build-ask'], 'one wording call, and no proofreader or humaniser');

    const beau = housePackFor('beau');
    assert.ok(seen.ask.includes(renderVoiceSheet(gmVoiceSheet(beau))), 'the sheet play uses');
    assert.ok(seen.ask.includes(houseVoicePolicy(beau).directive), 'his house directive');
    assert.ok(seen.ask.includes(houseVoicePolicy(beau).calloutDirective), 'his call-out register');
    // Only question text, names and the sheet: never the card, the chips or the checks.
    assert.ok(!seen.ask.includes(MIRA_TEXT), 'the voice step never sees an invited card');
    assert.ok(!seen.ask.includes('Quiet and stubborn'));
    assert.ok(!seen.ask.includes('Grim') && !seen.ask.includes('Later'), 'chips are never sent');
    assert.ok(!seen.ask.includes(CHECK.proposed), 'character checks are never sent');
    assert.match(seen.ask, /<data kind="names">\nMira\n<\/data>/);
    assert.match(seen.ask, /q-1: How dark should it get\?/);

    assert.deepEqual(round.askedBy, { gmId: 'beau', kind: 'house', displayName: 'Beau', packHash: packBefore });
    assert.ok(round.greeting.startsWith('Good evening, my lord.'));
    assert.ok(hasKaomoji(round.greeting), 'the greeting carries a kaomoji');
    assert.equal(round.voiceFailed, null);
    assert.deepEqual(round.questions.map(question => question.plain), PLAIN.map(question => question.plain));
    assert.equal(round.questions[0].voiced, 'How dark shall we take it, my lord? Candlelight, or the cellar with the door shut? (・_・;)');
    assert.deepEqual(round.questions.map(question => question.suggestions), [['Light', 'Grim'], ['Yes', 'Later']], 'chips stay plain');
    assert.equal(done.result.voice.state, 'voiced');
    // Character checks stay plain and are the card's own words.
    assert.equal(after.interview.characterChecks[0].asWritten, 'never lies');
    assert.equal(after.interview.characterChecks[0].decision, 'keep');
    assert.equal(server.cardHash(), cardBefore, 'the invited card is untouched');
    assert.equal(packHash(housePackFor('beau')), packBefore, 'the pack is untouched');
});

test('Bella\'s and Mecha-Kris\'s lines lose any face glyph; his casual swearing reaches the round as he said it', async t => {
    for (const gmId of ['bella', 'mecha-kris']) {
        await t.test(gmId, async st => {
            const server = await startServer(st);
            const build = await makeBuild(server, { setup: { gm: gmId } });
            const packBefore = packHash(housePackFor(gmId));
            const swearing = 'Uh, how dark, man? Basically cosy, or grim as hell and twice as shit for everyone?';
            const seen = script(server, {
                greeting: 'Right. Questions first. (｀・ω・´) 🙂',
                questions: [
                    { id: 'q-1', text: gmId === 'mecha-kris' ? swearing : 'How dark. Choose. :)' },
                    { id: 'q-2', text: 'Mira. With you from the start, or not? (^_^)' },
                ],
            });
            const { round } = await askRound(server, build);
            assert.ok(seen.ask.includes(houseVoicePolicy({ id: gmId, kind: 'bundled' }).directive));
            assert.ok(!hasAnyFaceGlyph(round.greeting), round.greeting);
            for (const question of round.questions) assert.ok(question.voiced && !hasAnyFaceGlyph(question.voiced), question.voiced);
            assert.equal(round.questions[1].voiced, 'Mira. With you from the start, or not?');
            if (gmId === 'mecha-kris') {
                assert.equal(round.questions[0].voiced, swearing, 'his wording passes the checks untouched');
                // Read live from his current pack.
                assert.ok(seen.ask.includes(housePackFor('mecha-kris').voiceSheet.sampleLines[0]));
            }
            assert.equal(packHash(housePackFor(gmId)), packBefore);
        });
    }
});

test('a custom Game Master speaks with their saved Voice Sheet, or the fallback sheet while it is adapted; no house directive', async t => {
    const server = await startServer(t);
    const sheet = { identity: 'Captain Wren, a sea captain who talks in nautical terms.', register: 'salty, brisk', kaomoji: 'none', sampleLines: ['Hoist it and let us see.'] };
    const gm = writeCustomGm(server, { voiceSheet: gmVoiceSheet({ id: 'gm-abcdefghij', kind: 'custom', voiceSheet: sheet }) });
    const fileBefore = sha(fs.readFileSync(gm.file));
    const build = await makeBuild(server, { setup: { gm: gm.id } });
    const seen = script(server, {
        greeting: 'Ahoy. Questions before we sail. :)',
        questions: [{ id: 'q-1', text: 'How dark be the waters, then?' }, { id: 'q-2', text: 'Does Mira sail with you from the first tide?' }],
    });
    const { round } = await askRound(server, build);
    assert.ok(seen.ask.includes('Captain Wren, a sea captain who talks in nautical terms.'));
    assert.ok(!seen.ask.includes('House Game Master voice lock'), 'a custom Game Master has no house policy');
    assert.equal(round.askedBy.kind, 'custom');
    assert.equal(round.askedBy.displayName, 'Captain Wren');
    assert.equal(round.greeting, 'Ahoy. Questions before we sail.', 'their own kaomoji setting holds');
    assert.equal(round.questions[1].voiced, 'Does Mira sail with you from the first tide?');
    assert.equal(sha(fs.readFileSync(gm.file)), fileBefore, 'the Game Master pack file is untouched');

    // Still adapting (or adapting failed): the saved fallback sheet stands in, as in play.
    const fallback = fallbackVoiceSheet({ name: 'Captain Wren', description: 'A weathered captain of the north sea.', examples: '' });
    const adapting = writeCustomGm(server, { id: 'gm-bcdefghijk', voiceSheet: fallback, status: 'adapting' });
    const second = await makeBuild(server, { setup: { gm: adapting.id } });
    const again = script(server, { greeting: 'Well then.', questions: [{ id: 'q-1', text: 'How dark, then?' }, { id: 'q-2', text: 'Mira with you from the start?' }] });
    const asked = await askRound(server, second);
    assert.ok(again.ask.includes(renderVoiceSheet(fallback)));
    assert.ok(asked.done.result.notes.includes('gm_voice_adapting'));
    assert.equal(asked.round.askedBy.gmId, adapting.id);
});

test('a line with a missing id, a dropped name or an over-long text falls back alone; an extra question is dropped', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { withCard: true, setup: { gm: 'bella' } });
    script(server, {
        greeting: 'Three questions. Then we begin.',
        questions: [
            { id: 'q-2', text: 'Does she come with you from the start, or not?' },
            { id: 'q-3', text: 'Who do you play. Say it.' },
            { id: 'q-4', text: 'And what is your favourite colour?' },
        ],
    }, { questions: [...PLAIN, { plain: 'Who do you play?', suggestions: [] }] });
    const { round, done } = await askRound(server, build);
    assert.equal(round.questions.length, 3, 'no question is added');
    assert.deepEqual(round.questions.map(question => question.voiced), [null, null, 'Who do you play. Say it.']);
    assert.ok(!JSON.stringify(round).includes('favourite colour'), 'the extra question is dropped');
    assert.deepEqual(round.questions.map(question => question.plain), [...PLAIN.map(question => question.plain), 'Who do you play?']);
    assert.deepEqual(done.result.voice.fallbacks, [{ id: 'q-1', reason: 'missing' }, { id: 'q-2', reason: 'name_dropped' }]);
    assert.equal(round.voiceFailed, null, 'the round is still Bella\'s');

    const questions = [{ id: 'q-1', plain: 'How dark should it get?' }, { id: 'q-2', plain: 'Should Mira come?' }];
    const gm = { id: 'bella', kind: 'bundled', voiceSheet: housePackFor('bella').voiceSheet };
    const checked = checkVoicedRound(gm, questions, {
        greeting: 'Begin.',
        lines: [{ id: 'q-1', text: 'x'.repeat(401) }, { id: 'q-2', text: 'Mira, and Kael too?' }],
    }, { names: ['Mira'] });
    assert.deepEqual(checked.fallbacks, [{ id: 'q-1', reason: 'too_long' }, { id: 'q-2', reason: 'banned_name' }]);
    const twice = checkVoicedRound(gm, questions, { lines: [{ id: 'q-1', text: 'One.' }, { id: 'q-1', text: 'Two.' }] }, { names: ['Mira'] });
    assert.deepEqual(twice.fallbacks.map(item => item.reason), ['duplicate', 'missing']);
    assert.deepEqual(namesIn(questions, ['Mira', 'Hesketh']), { 'q-1': [], 'q-2': ['Mira'] });
});

test('a failed call or a reply with no usable line leaves the round plain with the real reason, and the job still completes', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { setup: { gm: 'beau' } });
    script(server, () => ({ text: 'I cannot do voices today.', model: 'mock' }));
    const first = await askRound(server, build);
    assert.equal(first.round.voiceFailed, 'checks_failed');
    assert.deepEqual(first.round.askedBy?.gmId, 'beau', 'the round still says who was asking');
    assert.equal(first.round.greeting, '');
    assert.ok(first.round.questions.every(question => question.voiced === null));
    assert.equal(first.done.result.voice.state, 'plain');
    assert.deepEqual(first.done.result.failed, []);

    script(server, () => {
        throw Object.assign(new Error('upstream exploded'), { status: 502 });
    });
    const second = await askRound(server, await readBuild(server, build.id));
    assert.equal(second.done.status, 'completed');
    assert.ok(['model_error', 'checks_failed'].includes(second.round.voiceFailed), second.round.voiceFailed);
    assert.ok(second.round.questions.every(question => question.voiced === null && question.plain));
    assert.equal(second.round.questions.length, 2, 'the plain questions are kept');

    script(server, { greeting: 'Hello.', questions: [{ id: 'q-9', text: 'Nothing like it.' }] });
    const third = await askRound(server, await readBuild(server, build.id));
    assert.equal(third.round.voiceFailed, 'checks_failed');
});

test('the stored plain wording is what the next step receives, never the Game Master\'s', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { setup: { gm: 'beau' } });
    script(server, { greeting: 'Hello, my lord.', questions: [{ id: 'q-1', text: 'How grim, my lord, how very grim? (；・∀・)' }, { id: 'q-2', text: 'Mira, my lord, from the start?' }] });
    const { round, after } = await askRound(server, build);
    const answered = await call(server, 'PUT', `/builds/${build.id}`, {
        revision: after.revision,
        interview: { ...after.interview, rounds: [{ ...round, questions: round.questions.map((question, index) => ({ ...question, answer: index === 0 ? 'Grim, please.' : '' })) }] },
    });
    assert.equal(answered.status, 200, JSON.stringify(answered.data));
    const seen = script(server, { greeting: 'Again.', questions: [] }, { questions: [] });
    let premisePrompt = '';
    server.model.answers.set('build-premise', request => {
        premisePrompt = promptOf(request);
        return { text: 'not json', model: 'mock' };
    });
    const next = await run(server, answered.data.build, { action: 'questions' });
    await settled(server, next.data.generation.operationId);
    assert.match(seen.questions, /Q: How dark should it get\?\nA: Grim, please\./);
    assert.ok(!seen.questions.includes('how very grim'));
    const write = await run(server, await readBuild(server, build.id), { action: 'write', parts: ['premise'] });
    await settled(server, write.data.generation.operationId);
    assert.match(premisePrompt, /Q: How dark should it get\?\nA: Grim, please\./);
    assert.ok(!premisePrompt.includes('how very grim'));
});

test('questions raised while writing are worded together by one call at the end of the job', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { setup: { gm: 'bella' } });
    const { PART_VALUES } = await import('./boxes-and-kitties-build-run-fixture.js');
    server.model.answers.set('build-premise', JSON.stringify({ value: PART_VALUES.premise, coverage: 'Wrote it.', questions: [{ plain: 'Is the court at war?', suggestions: [] }], characterChecks: [] }));
    server.model.answers.set('build-ask', JSON.stringify({ greeting: 'One more.', questions: [{ id: 'q-1', text: 'The court. At war, or not?' }] }));
    const plan = planBuildRun(build, { action: 'write', parts: ['premise'] });
    assert.equal(plan.requests, 1);
    assert.ok(plan.operationDeadlineMs > planBuildRun({ ...build, setup: { ...build.setup, gm: null } }, { action: 'write', parts: ['premise'] }).operationDeadlineMs, 'room for the wording');
    const started = await run(server, build, { action: 'write', parts: ['premise'] });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.deepEqual(server.model.calls, ['build-premise', 'build-ask']);
    const round = (await readBuild(server, build.id)).interview.rounds[0];
    assert.equal(round.step, 'write');
    assert.equal(round.askedBy.gmId, 'bella');
    assert.equal(round.questions[0].plain, 'Is the court at war?');
    assert.equal(round.questions[0].voiced, 'The court. At war, or not?');
});

test('a sealed build\'s planner sees no sealed field, in any voice', async t => {
    const server = await startServer(t);
    const { PART_VALUES } = await import('./boxes-and-kitties-build-run-fixture.js');
    const build = await makeBuild(server, {
        sealed: true,
        setup: { gm: 'beau' },
        parts: {
            premise: { value: { ...PART_VALUES.premise, threat: 'SEALED-THREAT the steward', notes: 'SEALED-NOTES the twist', setting: 'SEALED-SETTING' }, status: 'drafted' },
            core: { value: { ...PART_VALUES.core, digest: 'SEALED-DIGEST the crown is fake' }, status: 'drafted' },
        },
    });
    const seen = script(server, { greeting: 'Hello, my lord.', questions: [{ id: 'q-1', text: 'How dark, my lord?' }, { id: 'q-2', text: 'Mira with you, my lord?' }] });
    await askRound(server, build);
    for (const prompt of [seen.questions, seen.ask]) assert.ok(!/SEALED-/.test(prompt), 'no sealed field reaches either step');
    assert.ok(seen.questions.includes(PART_VALUES.premise.title), 'the public fields do');
});

test('build-ask never thinks, even with the switch on, and the account prose polish never runs on question lines', async t => {
    const server = await startServer(t);
    const fresh = await bk.getSettings(server.accountRoot);
    await bk.putSettings(server.accountRoot, { revision: fresh.revision, patch: { builder: { thinking: true }, prose: { polishMode: 'both' } } });
    const build = await makeBuild(server, { setup: { gm: 'mecha-kris' } });
    const line = 'Uh, how dark? Like, properly fucked up, or just a bit shit?';
    const seen = script(server, { greeting: 'Okay. Questions.', questions: [{ id: 'q-1', text: line }, { id: 'q-2', text: 'Mira coming with you from the start, man?' }] });
    const { round } = await askRound(server, build);
    assert.deepEqual(server.model.calls, ['build-questions', 'build-ask']);
    assert.equal(round.questions[0].voiced, line);
    const request = seen.askRequest;
    const off = request.rawOptions?.reasoningEffort === 'none' || request.overridePayload?.reasoning_effort === 'none';
    assert.ok(off, `reasoning stays off: ${JSON.stringify({ raw: request.rawOptions, payload: request.overridePayload })}`);
});

test('changing the Game Master later leaves earlier rounds as they were asked', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { setup: { gm: 'bella' } });
    script(server, { greeting: 'Begin.', questions: [{ id: 'q-1', text: 'How dark.' }, { id: 'q-2', text: 'Mira. With you?' }] });
    const first = await askRound(server, build);
    const changed = await call(server, 'PUT', `/builds/${build.id}`, { revision: first.after.revision, setup: { ...first.after.setup, gm: 'beau' } });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    script(server, { greeting: 'My lord!', questions: [{ id: 'q-1', text: 'How dark, my lord?' }, { id: 'q-2', text: 'Mira, my lord?' }] });
    const second = await askRound(server, changed.data.build);
    assert.equal(second.after.interview.rounds[0].askedBy.gmId, 'bella');
    assert.equal(second.after.interview.rounds[0].questions[0].voiced, 'How dark.');
    assert.equal(second.after.interview.rounds[1].askedBy.gmId, 'beau');
});

test('pure helpers: who asks, the names a build knows, and laying wording over one round only', () => {
    assert.equal(resolveAsker('/nowhere', { setup: { gm: null } }), null);
    assert.deepEqual(resolveAsker('/nowhere', { setup: { gm: 'gm-zzzzzzzzzz' } }), { unavailable: 'unknown_gm' });
    assert.equal(resolveAsker('/nowhere', { setup: { gm: 'beau' } }).askedBy.packHash, packHash(housePackFor('beau')));
    const build = {
        parts: { cast: { value: [{ name: 'Sir Hesketh' }] }, ally: { value: { name: 'Pip' } }, core: { value: { places: ['The Hedge Gate'] } }, premise: { value: { title: 'Thorn Court' } } },
        interview: { rounds: [{ id: 'round-1', askedBy: null, greeting: '', voiceFailed: null, questions: [{ id: 'q-1', plain: 'P', voiced: null, suggestions: ['A'], answer: 'kept', skipped: false }] }] },
    };
    assert.deepEqual(knownNames(build, { cards: [{ name: 'Mira' }], persona: { name: 'Robin' } }), ['Mira', 'Robin', 'Sir Hesketh', 'Pip', 'The Hedge Gate', 'Thorn Court']);
    const worded = withRoundWording(build, 'round-1', { askedBy: { gmId: 'bella' }, greeting: 'Hi.', voiced: { 'q-1': 'Said.' } });
    assert.deepEqual(worded.interview.rounds[0].questions[0], { id: 'q-1', plain: 'P', voiced: 'Said.', suggestions: ['A'], answer: 'kept', skipped: false });
    assert.equal(build.interview.rounds[0].questions[0].voiced, null, 'the input is not changed');
    assert.equal(withRoundWording(build, 'round-9', { askedBy: null }), null);
});
