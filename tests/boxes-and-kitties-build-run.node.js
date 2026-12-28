// Campaign builds written as durable jobs (plan 3.7, milestone M6a): step
// order and fan-out, a checkpoint after every step, Stop, a simulated
// restart and Retry, failed steps, edited and locked parts, late results,
// plain questions with character checks, and one live job per build.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { testing } = await import('../src/boxes-and-kitties/service.js');
const { PART_IDS } = await import('../src/boxes-and-kitties/builder/model.js');
const { PART_DEPENDENCIES } = await import('../src/boxes-and-kitties/builder/plan.js');
const { GM_SOURCE_SCHEMA, gmDir, writeGmPack } = await import('../src/boxes-and-kitties/gms.js');
const { MIRA_TEXT, PART_VALUES, call, makeBuild, readBuild, reply, run, settled, startServer, ticket } = await import('./boxes-and-kitties-build-run-fixture.js');

const firstIndex = (calls, moduleId) => calls.indexOf(moduleId);

test('Write the campaign fills every empty part in dependency order and reports each one', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    const started = await run(server, build, { action: 'write' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.equal(started.data.joined, false);
    assert.equal(started.data.generation.kind, 'build');
    assert.equal(started.data.generation.buildId, build.id);
    assert.deepEqual(started.data.generation.run, { action: 'write', parts: null });
    assert.equal(started.data.plan.requests, PART_IDS.length);
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.deepEqual([...done.result.written].sort(), [...PART_IDS].sort());
    assert.deepEqual(done.result.failed, []);

    const after = await readBuild(server, build.id);
    for (const part of PART_IDS) {
        assert.equal(after.parts[part].status, 'drafted', part);
        assert.equal(after.parts[part].by.kind, 'model', part);
        assert.match(after.parts[part].basis ?? '', /^[a-f0-9]{64}$/, part);
    }
    assert.deepEqual(after.parts.premise.value.title, PART_VALUES.premise.title);
    // Every part was asked for once, after the parts it depends on.
    const calls = server.model.calls;
    assert.equal(calls.length, PART_IDS.length);
    for (const part of PART_IDS) {
        for (const dep of PART_DEPENDENCIES[part]) assert.ok(firstIndex(calls, `build-${dep}`) < firstIndex(calls, `build-${part}`), `${dep} before ${part}`);
    }
    assert.ok(firstIndex(calls, 'build-puzzles') === calls.length - 1, 'leads are written over the finished world');
    assert.ok(server.model.maxInFlight > 1, 'independent parts run together');
    // The ticket and the job route list the build's tickets.
    const listed = await call(server, 'GET', `/generations?buildId=${build.id}`);
    assert.equal(listed.data.generations[0].operationId, done.operationId);
    const job = await call(server, 'GET', `/builds/${build.id}/job`);
    assert.equal(job.data.job, null);
    assert.equal(job.data.generations[0].operationId, done.operationId);
});

test('each finished step is on disk before the next one starts; Stop keeps them and Retry writes only the rest', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.hold('build-cast');
    const started = await run(server, build, { action: 'write' });
    await server.model.waitFor('build-cast');
    const midway = await readBuild(server, build.id);
    assert.equal(midway.parts.premise.status, 'drafted');
    assert.equal(midway.parts.core.status, 'drafted');
    assert.equal(midway.parts.cast.status, 'empty');
    const live = await call(server, 'GET', `/builds/${build.id}/job`);
    assert.equal(live.data.job.action, 'write');
    assert.equal(live.data.job.progress.parts.cast, 'running');
    assert.ok(live.data.job.progress.done >= 2);

    const stopped = await call(server, 'POST', `/generations/${started.data.generation.operationId}/stop`, {});
    assert.equal(stopped.data.generation.status, 'cancelled');
    assert.equal(stopped.data.generation.reason, 'stopped');
    assert.equal(stopped.data.generation.retryable, true);
    await testing.idle();
    const kept = await readBuild(server, build.id);
    assert.equal(kept.parts.core.status, 'drafted', 'finished parts stay');
    assert.equal(kept.parts.cast.status, 'empty');
    server.model.release('build-cast');

    const before = server.model.calls.length;
    const again = await call(server, 'POST', `/generations/${started.data.generation.operationId}/retry`, {});
    assert.equal(again.status, 202, JSON.stringify(again.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempt, 2);
    const retried = server.model.calls.slice(before);
    assert.ok(!retried.includes('build-premise') && !retried.includes('build-core'), 'nothing written is paid for twice');
    assert.ok(retried.includes('build-cast'));
    const after = await readBuild(server, build.id);
    assert.ok(PART_IDS.every(part => after.parts[part].status === 'drafted'));
});

test('a simulated restart leaves the ticket interrupted and retryable; Retry writes only the remainder', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.hold('build-cast');
    const started = await run(server, build, { action: 'write' });
    await server.model.waitFor('build-cast');
    testing.restart();
    server.model.releaseAll();
    await testing.idle();
    const interrupted = await ticket(server, started.data.generation.operationId);
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.reason, 'server_restarted');
    assert.equal(interrupted.retryable, true);
    const kept = await readBuild(server, build.id);
    assert.equal(kept.parts.core.status, 'drafted');
    assert.equal(kept.parts.cast.status, 'empty');

    const before = server.model.calls.length;
    const again = await call(server, 'POST', `/generations/${started.data.generation.operationId}/retry`, {});
    assert.equal(again.status, 202, JSON.stringify(again.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed');
    const retried = server.model.calls.slice(before);
    const remainder = PART_IDS.filter(part => kept.parts[part].status === 'empty');
    assert.ok(remainder.length < PART_IDS.length - 1);
    assert.deepEqual([...retried].sort(), remainder.map(part => `build-${part}`).sort(), 'each missing part once, and nothing already written');
});

test('a failed step leaves its part as it was with the real reason, independent parts carry on and dependent parts wait', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.answers.set('build-cast', 'I would rather not.');
    const started = await run(server, build, { action: 'write' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'failed');
    assert.equal(done.retryable, true);
    assert.equal(done.reason, 'checks_failed');
    assert.deepEqual(done.result.failed.map(item => item.part), ['cast']);
    assert.ok(done.result.failed[0].detail, 'the reason says what went wrong');
    const after = await readBuild(server, build.id);
    assert.equal(after.parts.cast.status, 'empty');
    for (const part of ['premise', 'core', 'bible', 'loot', 'calamities']) assert.equal(after.parts[part].status, 'drafted', part);
    for (const part of ['places', 'finale', 'endings', 'facts', 'ally', 'encounters', 'bestiary', 'puzzles', 'opening', 'keepsakes']) {
        assert.equal(after.parts[part].status, 'empty', part);
        assert.ok(done.result.waiting.includes(part), `${part} waits for the cast`);
    }
    assert.equal(server.model.calls.filter(id => id === 'build-places').length, 0, 'a dependent part is never asked for');
});

// A real model named a foe 'Jory Penhallick, Council Cutterman', and the battles, bestiary and puzzles stayed empty.
const withComma = PART_VALUES.encounters.map((battle, at) => (at === 2 ? { ...battle, foes: ['Kuro, Council Cutterman'] } : battle));
const NAME_RULE = /A foe's name never holds a comma\. Join a title to it without one/;
const lastWords = request => request.messages.filter(message => message.role === 'user').at(-1).content;

test('a comma in a foe\'s name is put right by the second answer, and the battles, bestiary and puzzles are written', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    const asked = [];
    server.model.answers.set('build-encounters', request => {
        asked.push(request);
        return { text: asked.length === 1 ? reply('encounters', { value: withComma }) : reply('encounters'), model: 'mock' };
    });
    const started = await run(server, build, { action: 'write' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.deepEqual(done.result.failed, []);
    assert.equal(asked.length, 2, 'the battles are asked for again once');
    assert.match(JSON.stringify(asked[0].messages), /A foe's name never holds a comma/, 'the first request says so');
    assert.match(lastWords(asked[1]), /Problems: encounters\.2:foes/);
    assert.match(lastWords(asked[1]), NAME_RULE, 'the second says what to do about it');
    const after = await readBuild(server, build.id);
    assert.deepEqual(after.parts.encounters.value, PART_VALUES.encounters);
    for (const part of ['encounters', 'bestiary', 'puzzles']) assert.equal(after.parts[part].status, 'drafted', part);
});

test('a change to the battles that brings a comma into a foe\'s name is told the same', async t => {
    const server = await startServer(t);
    const fresh = await makeBuild(server);
    const written = await run(server, fresh, { action: 'write' });
    assert.equal((await settled(server, written.data.generation.operationId)).status, 'completed');
    const build = await readBuild(server, fresh.id);
    const asked = [];
    server.model.answers.set('build-revise', request => {
        asked.push(request);
        return { text: reply('encounters', asked.length === 1 ? { value: withComma } : { value: PART_VALUES.encounters.map(battle => ({ ...battle, title: `${battle.title} at Dusk` })) }), model: 'mock' };
    });
    const started = await run(server, build, { action: 'revise', parts: ['encounters'], chip: 'darker' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(asked.length, 2);
    assert.match(lastWords(asked[1]), NAME_RULE);
    assert.deepEqual(done.result.suggested, ['encounters']);
});

test('parts the player edited or locked are skipped', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, {
        parts: {
            facts: { value: ['The steward lies about the crown.'], status: 'edited' },
            bible: { value: [], locked: true },
        },
    });
    const estimate = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'write' });
    assert.equal(estimate.status, 200);
    assert.ok(!estimate.data.plan.parts.includes('facts') && !estimate.data.plan.parts.includes('bible'));
    const started = await run(server, build, { action: 'write' });
    await settled(server, started.data.generation.operationId);
    assert.ok(!server.model.calls.includes('build-facts'));
    assert.ok(!server.model.calls.includes('build-bible'));
    const after = await readBuild(server, build.id);
    assert.deepEqual(after.parts.facts.value, ['The steward lies about the crown.']);
    assert.equal(after.parts.facts.status !== 'drafted', true);
    assert.equal(after.parts.bible.locked, true);
    assert.equal(after.parts.bible.status, 'empty');
});

test('a result for a part the player changed meanwhile arrives as a stale suggestion and replaces nothing', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.hold('build-facts');
    const started = await run(server, build, { action: 'write', parts: ['premise', 'core', 'cast', 'facts'] });
    await server.model.waitFor('build-facts');
    const current = await readBuild(server, build.id);
    const edited = await call(server, 'PUT', `/builds/${build.id}`, { revision: current.revision, parts: { facts: { value: ['My own fact.'] } } });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    server.model.release('build-facts');
    const done = await settled(server, started.data.generation.operationId);
    assert.deepEqual(done.result.suggested, ['facts']);
    const after = await readBuild(server, build.id);
    assert.deepEqual(after.parts.facts.value, ['My own fact.']);
    const proposal = after.proposals.find(item => item.part === 'facts');
    assert.ok(proposal, 'the result waits as a suggestion');
    assert.equal(proposal.stale, true);
    assert.deepEqual(proposal.after, PART_VALUES.facts);
});

test('questions arrive in plain words with chips; character checks quote the card and default to keep; the card is never changed', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { withCard: true });
    const hashBefore = server.cardHash();
    server.model.answers.set('build-questions', request => {
        const text = request.messages.map(message => message.content).join('\n');
        assert.ok(text.includes(MIRA_TEXT), 'the card travels whole');
        assert.match(text, /Canon rule/);
        return {
            text: JSON.stringify({
                questions: [{ plain: 'How dark should it get?', suggestions: ['Light', 'Grim', 'Grim'] }],
                characterChecks: [
                    { subject: 'mira.png', trait: 'personality', asWritten: 'never lies', proposed: 'Mira lies to protect the court.' },
                    { subject: 'Mira', trait: 'looks', asWritten: 'golden hair', proposed: 'Mira dyes her hair.' },
                ],
            }),
            model: 'mock',
        };
    });
    const started = await run(server, build, { action: 'questions' });
    assert.equal(started.data.plan.requests, 1);
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(done.result.questions, 1);
    assert.equal(done.result.checks, 1);
    const after = await readBuild(server, build.id);
    const round = after.interview.rounds[0];
    assert.equal(round.askedBy, null, 'no Game Master is picked: the round is plain');
    assert.equal(round.step, 'questions');
    assert.deepEqual(round.questions.map(question => [question.plain, question.voiced, question.suggestions, question.answer, question.skipped]), [
        ['How dark should it get?', null, ['Light', 'Grim'], '', false],
    ]);
    assert.equal(after.interview.rounds.length, 1);
    assert.equal(after.interview.characterChecks.length, 1, 'a check that misquotes the card is left out');
    const check = after.interview.characterChecks[0];
    assert.equal(check.decision, 'keep');
    assert.equal(check.asWritten, 'never lies');
    assert.equal(check.subject.key, 'mira.png');
    assert.match(check.subject.cardHash, /^[a-f0-9]{64}$/);
    assert.equal(server.cardHash(), hashBefore, 'the card file is untouched');

    // Skipping is an ordinary save; the next round sees the skip and the answer as data.
    const answered = await call(server, 'PUT', `/builds/${build.id}`, {
        revision: after.revision,
        interview: { ...after.interview, rounds: [{ ...round, questions: [{ ...round.questions[0], skipped: true }] }] },
    });
    assert.equal(answered.status, 200);
    let seen = '';
    server.model.answers.set('build-questions', request => {
        seen = request.messages.map(message => message.content).join('\n');
        return { text: '{"questions":[],"characterChecks":[]}', model: 'mock' };
    });
    const second = await run(server, answered.data.build, { action: 'questions' });
    const finished = await settled(server, second.data.generation.operationId);
    assert.equal(finished.result.questions, 0);
    assert.match(seen, /skipped[\s\S]*How dark should it get\?/);
    assert.equal((await readBuild(server, build.id)).interview.rounds.length, 1, 'an empty round is not kept');

    // Writing parts with the card in play leaves the card as it was too.
    const third = await run(server, await readBuild(server, build.id), { action: 'write', parts: ['premise'] });
    await settled(server, third.data.generation.operationId);
    assert.equal(server.cardHash(), hashBefore);
});

test('one live job per build: the same request joins it, another is refused, a stale revision is refused', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.hold('build-premise');
    const first = await run(server, build, { action: 'write', parts: ['premise', 'core'] });
    await server.model.waitFor('build-premise');
    const same = await run(server, build, { action: 'write', parts: ['core', 'premise'] });
    assert.equal(same.status, 202);
    assert.equal(same.data.joined, true);
    assert.equal(same.data.job.jobId, first.data.job.jobId);
    const other = await run(server, build, { action: 'write', parts: ['bible'] });
    assert.equal(other.status, 409);
    assert.equal(other.data.error, 'build_busy');
    assert.equal(other.data.message, 'Something is already being written for this build.');
    assert.equal(other.data.job.jobId, first.data.job.jobId);
    // A re-sent request with the same submission key returns the first ticket.
    const key = 'build-submission-0001';
    const sent = await run(server, build, { action: 'write', parts: ['premise', 'core'] }, { 'X-BK-Submission': key });
    const resent = await run(server, build, { action: 'write', parts: ['premise', 'core'] }, { 'X-BK-Submission': key });
    assert.equal(resent.data.replay, true);
    assert.equal(resent.data.generation.operationId, sent.data.generation.operationId);
    server.model.release('build-premise');
    const done = await settled(server, first.data.generation.operationId);
    assert.equal(done.status, 'completed');
    const joined = await settled(server, same.data.generation.operationId);
    assert.equal(joined.status, 'completed', 'the joined ticket follows the same job');

    const stale = await run(server, build, { action: 'write' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'build_changed');
    // An action a build does not know is refused; a sample opening waits for a complete build (build-sample test).
    const bad = await call(server, 'POST', `/builds/${build.id}/run`, { revision: 1, action: 'sample' });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, 'bad_action');
    const early = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'sample-opening' });
    assert.equal(early.status, 409);
    assert.equal(early.data.error, 'build_incomplete');
    const none = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'write', parts: ['premise'] });
    assert.equal(none.status, 409);
    assert.equal(none.data.error, 'nothing_to_write');
});

test('deleting a build stops its job with the reason deleted', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server);
    server.model.hold('build-core');
    const started = await run(server, build, { action: 'write' });
    await server.model.waitFor('build-core');
    const removed = await call(server, 'DELETE', `/builds/${build.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    await testing.idle();
    const stopped = await ticket(server, started.data.generation.operationId);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.reason, 'deleted');
    assert.equal((await call(server, 'GET', `/builds/${build.id}`)).status, 404);
});

test('a step reply with mechanics or card fields keeps to the part\'s own shape', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { withCard: true });
    const hashBefore = server.cardHash();
    server.model.answers.set('build-premise', reply('premise', { card: { name: 'Mira', description: 'Changed.' }, persona: { name: 'Pip' } }));
    server.model.answers.set('build-keepsakes', JSON.stringify({ value: [{ owner: 'player', name: 'Lucky coin', about: 'Worn smooth.', bonus: 5 }], coverage: '' }));
    const started = await run(server, build, { action: 'write', parts: ['premise', 'keepsakes', 'cast', 'ally', 'core'] });
    const done = await settled(server, started.data.generation.operationId);
    assert.ok(done.result.written.includes('premise'));
    assert.ok(done.result.failed.some(item => item.part === 'keepsakes'), 'a keepsake with a bonus is refused');
    const after = await readBuild(server, build.id);
    assert.equal(after.parts.keepsakes.status, 'empty');
    assert.deepEqual(Object.keys(after.parts.premise.value).sort(), Object.keys(PART_VALUES.premise).sort(), 'no field outside the premise reaches the build');
    assert.equal(server.cardHash(), hashBefore);
});

test('each step runs on its builder job\'s model from the settings the job took, and saved settings stay as they were', async t => {
    const bk = await import('../src/boxes-and-kitties/service.js');
    const server = await startServer(t);
    const fresh = await bk.getSettings(server.accountRoot);
    const saved = await bk.putSettings(server.accountRoot, { revision: fresh.revision, patch: { builder: { mode: 'several', steps: { cast: { kind: 'profile', profileId: 'castp' } } } } });
    const build = await makeBuild(server);
    server.model.hold('build-core');
    const started = await run(server, build, { action: 'write', parts: ['premise', 'core', 'cast', 'bible'] });
    await server.model.waitFor('build-core');
    // A change made while the job runs applies to the next job, not this one.
    const changed = await bk.putSettings(server.accountRoot, { revision: saved.revision, patch: { builder: { mode: 'one' } } });
    server.model.release('build-core');
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const bindings = Object.fromEntries(server.model.requests.map(request => [/:(build-[a-z]+)/.exec(request.stepNamespace)[1], request.binding.profileId ?? 'active']));
    assert.equal(bindings['build-cast'], 'castp', 'the cast job\'s own model leads');
    assert.equal(bindings['build-core'], 'active');
    assert.equal(bindings['build-bible'], 'active');
    const after = await bk.getSettings(server.accountRoot);
    assert.equal(after.revision, changed.revision, 'the job wrote no settings');
    assert.equal(after.values.builder.mode, 'one');
    const castPart = (await readBuild(server, build.id)).parts.cast;
    assert.equal(castPart.by.kind, 'model');
    assert.match(castPart.by.label, /Cast model/, 'the build records which model wrote the part');
});

test('with no model connected a step fails with the real reason and nothing is written', async t => {
    const server = await startServer(t);
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.writeFileSync(path.join(server.accountRoot, 'settings.json'), JSON.stringify({ main_api: 'openai' }));
    const build = await makeBuild(server);
    const started = await run(server, build, { action: 'questions' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'failed');
    assert.equal(done.reason, 'no_connection');
    assert.equal(server.model.calls.length, 0);
    assert.equal((await readBuild(server, build.id)).interview.rounds.length, 0);
});

// Revising, locking and checking (plan 1.7, milestone M7).

const { REVISE_CHIPS } = await import('../src/boxes-and-kitties/modules/build-revise.js');
const { LOCKED_PART_MESSAGE } = await import('../src/boxes-and-kitties/builder/model.js');

const promptText = request => request.messages.map(message => message.content).join('\n');
const DARKER_FACTS = PART_VALUES.facts.map(fact => `${fact.replace(/\.$/, '')}, and worse.`.slice(0, 200));

/** A build with the premise, the truth, the people and the facts written by the model. */
async function writtenBuild(server, options = {}) {
    const build = await makeBuild(server, options);
    const started = await run(server, build, { action: 'write', parts: ['premise', 'core', 'cast', 'facts'] });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    server.model.calls.length = 0;
    return readBuild(server, build.id);
}

function reviseAnswer(server, value = DARKER_FACTS, coverage = 'Made every fact darker; invented nothing new.') {
    const seen = {};
    server.model.answers.set('build-revise', request => {
        seen.prompt = promptText(request);
        return { text: JSON.stringify({ value, coverage, questions: [], characterChecks: [] }), model: 'mock' };
    });
    return seen;
}

test('Ask for a change returns a suggestion with what changed; the part stays as it was until the suggestion is used', async t => {
    const server = await startServer(t);
    const build = await writtenBuild(server);
    const seen = reviseAnswer(server);
    const estimate = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'revise', parts: ['facts'], chip: 'darker' });
    assert.equal(estimate.status, 200, JSON.stringify(estimate.data));
    assert.equal(estimate.data.plan.requests, 1);
    assert.equal(estimate.data.plan.chip, 'darker');
    const started = await run(server, build, { action: 'revise', parts: ['facts'], chip: 'darker', instruction: 'Make the steward the one to fear.' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.deepEqual(started.data.generation.run, { action: 'revise', parts: ['facts'], instruction: 'Make the steward the one to fear.', chip: 'darker' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.deepEqual(server.model.calls, ['build-revise']);
    assert.ok(seen.prompt.includes(REVISE_CHIPS.darker));
    assert.match(seen.prompt, /<data kind="request">\nMake the steward the one to fear\.\n<\/data>/);
    assert.ok(seen.prompt.includes(JSON.stringify(PART_VALUES.facts)), 'the part as it stands');
    for (const part of ['premise', 'core', 'cast']) assert.ok(seen.prompt.includes(`<data kind="part" part="${part}">`), `the neighbouring ${part}`);
    assert.deepEqual(done.result.suggested, ['facts']);
    assert.equal(done.result.proposal.part, 'facts');
    assert.equal(done.result.proposal.coverage, 'Made every fact darker; invented nothing new.');
    assert.equal(done.result.proposal.stale, false);

    const waiting = await readBuild(server, build.id);
    assert.deepEqual(waiting.parts.facts.value, PART_VALUES.facts, 'a suggestion replaces nothing');
    const proposal = waiting.proposals.find(item => item.id === done.result.proposal.id);
    assert.deepEqual(proposal.after, DARKER_FACTS);
    assert.equal(proposal.coverage, 'Made every fact darker; invented nothing new.');

    const used = await call(server, 'POST', `/builds/${build.id}/proposals/${proposal.id}/accept`, {});
    assert.equal(used.status, 200, JSON.stringify(used.data));
    assert.deepEqual(used.data.build.parts.facts.value, DARKER_FACTS);
    assert.equal(used.data.build.parts.facts.status, 'drafted');
    assert.deepEqual(used.data.build.proposals, []);
});

test('a revision that comes back after the player edited the part is marked stale and needs confirming', async t => {
    const server = await startServer(t);
    const build = await writtenBuild(server);
    reviseAnswer(server);
    server.model.hold('build-revise');
    const started = await run(server, build, { action: 'revise', parts: ['facts'], instruction: 'Darker, please.' });
    await server.model.waitFor('build-revise');
    const edited = await call(server, 'PUT', `/builds/${build.id}`, { revision: (await readBuild(server, build.id)).revision, parts: { facts: { value: ['My own fact.'] } } });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    server.model.release('build-revise');
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.result.proposal.stale, true);
    const after = await readBuild(server, build.id);
    assert.deepEqual(after.parts.facts.value, ['My own fact.'], 'the late result never overwrites the edit');
    const proposalId = done.result.proposal.id;
    const refused = await call(server, 'POST', `/builds/${build.id}/proposals/${proposalId}/accept`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'suggestion_stale');
    assert.deepEqual((await readBuild(server, build.id)).parts.facts.value, ['My own fact.']);
    const confirmed = await call(server, 'POST', `/builds/${build.id}/proposals/${proposalId}/accept`, { confirmStale: true });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
    assert.deepEqual(confirmed.data.build.parts.facts.value, DARKER_FACTS);
});

test('a locked part is refused, skipped when it is locked mid-job, and never takes a suggestion', async t => {
    const server = await startServer(t);
    const build = await writtenBuild(server);
    reviseAnswer(server);
    const locked = await call(server, 'PUT', `/builds/${build.id}`, { revision: build.revision, parts: { facts: { locked: true } } });
    assert.equal(locked.status, 200);
    for (const route of ['run', 'estimate']) {
        const body = { action: 'revise', parts: ['facts'], instruction: 'Darker.', ...(route === 'run' ? { revision: locked.data.build.revision } : {}) };
        const refused = await call(server, 'POST', `/builds/${build.id}/${route}`, body);
        assert.equal(refused.status, 409, route);
        assert.equal(refused.data.error, 'part_locked');
        assert.equal(refused.data.message, LOCKED_PART_MESSAGE);
    }
    assert.deepEqual(server.model.calls, []);

    // Locked while the revision was being written: nothing is offered and nothing changes.
    const unlocked = await call(server, 'PUT', `/builds/${build.id}`, { revision: locked.data.build.revision, parts: { facts: { locked: false } } });
    server.model.hold('build-revise');
    const started = await run(server, unlocked.data.build, { action: 'revise', parts: ['facts'], instruction: 'Darker.' });
    await server.model.waitFor('build-revise');
    await call(server, 'PUT', `/builds/${build.id}`, { revision: (await readBuild(server, build.id)).revision, parts: { facts: { locked: true } } });
    server.model.release('build-revise');
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.result.skipped, [{ part: 'facts', reason: 'locked' }]);
    const after = await readBuild(server, build.id);
    assert.deepEqual(after.proposals, []);
    assert.deepEqual(after.parts.facts.value, PART_VALUES.facts);

    // A suggestion already waiting cannot be used while its part is locked.
    const open = await call(server, 'PUT', `/builds/${build.id}`, { revision: after.revision, parts: { facts: { locked: false } } });
    const second = await run(server, open.data.build, { action: 'revise', parts: ['facts'], instruction: 'Darker.' });
    const offered = await settled(server, second.data.generation.operationId);
    const relocked = await call(server, 'PUT', `/builds/${build.id}`, { revision: (await readBuild(server, build.id)).revision, parts: { facts: { locked: true } } });
    const use = await call(server, 'POST', `/builds/${build.id}/proposals/${offered.result.proposal.id}/accept`, { revision: relocked.data.build.revision });
    assert.equal(use.status, 409);
    assert.equal(use.data.error, 'part_locked');
    assert.equal(use.data.message, LOCKED_PART_MESSAGE);
    const discarded = await call(server, 'DELETE', `/builds/${build.id}/proposals/${offered.result.proposal.id}`);
    assert.equal(discarded.status, 200);
    assert.deepEqual(discarded.data.build.proposals, []);
    assert.deepEqual(discarded.data.build.parts.facts.value, PART_VALUES.facts);
});

test('Needs another look appears after an upstream change and clears after Update this part', async t => {
    const server = await startServer(t);
    const build = await writtenBuild(server);
    const renamed = { ...PART_VALUES.core, places: PART_VALUES.core.places.map((place, index) => (index === 0 ? 'The Bramble Arch' : place)) };
    const edited = await call(server, 'PUT', `/builds/${build.id}`, { revision: build.revision, parts: { core: { value: renamed } } });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    assert.equal(edited.data.build.parts.core.status, 'edited');
    for (const part of ['cast', 'facts']) assert.equal(edited.data.build.parts[part].status, 'stale', `${part} needs another look`);
    assert.equal(edited.data.build.parts.premise.status, 'drafted', 'upstream parts are left alone');

    // A part that is not stale needs to be told what to change; an empty part cannot be revised.
    const vague = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'revise', parts: ['premise'] });
    assert.equal(vague.status, 400);
    assert.equal(vague.data.error, 'no_instruction');
    const empty = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'revise', parts: ['bible'], chip: 'darker' });
    assert.equal(empty.status, 409);
    assert.equal(empty.data.error, 'part_empty');
    const two = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'revise', parts: ['facts', 'cast'], chip: 'darker' });
    assert.equal(two.status, 400);
    assert.equal(two.data.error, 'bad_part');

    const seen = reviseAnswer(server, DARKER_FACTS, 'Brought the facts in line with the renamed arch.');
    const started = await run(server, edited.data.build, { action: 'revise', parts: ['facts'] });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.equal(started.data.plan.chip, 'update', 'Update this part on a stale part');
    const done = await settled(server, started.data.generation.operationId);
    assert.ok(seen.prompt.includes(REVISE_CHIPS.update));
    assert.ok(seen.prompt.includes('The Bramble Arch'), 'the changed upstream part is in the prompt');
    assert.equal((await readBuild(server, build.id)).parts.facts.status, 'stale', 'nothing is rewritten until the suggestion is used');
    const used = await call(server, 'POST', `/builds/${build.id}/proposals/${done.result.proposal.id}/accept`, {});
    assert.equal(used.status, 200, JSON.stringify(used.data));
    assert.equal(used.data.build.parts.facts.status, 'drafted', 'the part no longer needs another look');
    assert.equal(used.data.build.parts.cast.status, 'stale', 'other stale parts still do');
});

test('Check the campaign lists findings and changes nothing', async t => {
    const server = await startServer(t);
    const none = await makeBuild(server);
    const nothing = await call(server, 'POST', `/builds/${none.id}/estimate`, { action: 'review' });
    assert.equal(nothing.status, 409);
    assert.equal(nothing.data.error, 'nothing_to_review');

    const build = await writtenBuild(server, { withCard: true });
    const hashBefore = server.cardHash();
    let prompt = '';
    server.model.answers.set('build-review', request => {
        prompt = promptText(request);
        return {
            text: JSON.stringify({
                findings: [
                    { part: 'facts', issue: 'The third fact names a gate the places do not have.', suggestion: 'Name a gate from the places.' },
                    { part: 'facts', issue: 'The third fact names a gate the places do not have.', suggestion: 'Twice.' },
                    { part: 'bible', issue: 'The bible is empty.', suggestion: 'Write it.' },
                    { part: 'weather', issue: 'No such part.', suggestion: '' },
                    { part: 'cast', issue: 'Sir Hesketh is both loyal and the traitor.', suggestion: 'Pick one.' },
                ],
            }),
            model: 'mock',
        };
    });
    const started = await run(server, build, { action: 'review' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.deepEqual(done.result.findings, [
        { id: 'finding-1', part: 'facts', issue: 'The third fact names a gate the places do not have.', suggestion: 'Name a gate from the places.' },
        { id: 'finding-2', part: 'cast', issue: 'Sir Hesketh is both loyal and the traitor.', suggestion: 'Pick one.' },
    ]);
    assert.ok(prompt.includes(MIRA_TEXT), 'the check reads the invited card whole');
    assert.match(prompt, /Canon rule/);
    const after = await readBuild(server, build.id);
    assert.equal(after.revision, build.revision, 'the build is not written');
    assert.deepEqual(after.parts, build.parts);
    assert.deepEqual(after.proposals, []);
    assert.equal(server.cardHash(), hashBefore);
});

test('revise and review are refused on a sealed build; a failed revision says why and Retry asks again', async t => {
    const server = await startServer(t);
    const sealed = await makeBuild(server, { sealed: true, parts: { premise: { value: PART_VALUES.premise, status: 'drafted' } } });
    for (const body of [{ action: 'review' }, { action: 'revise', parts: ['premise'], chip: 'darker' }]) {
        const refused = await call(server, 'POST', `/builds/${sealed.id}/estimate`, body);
        assert.equal(refused.status, 409, body.action);
        assert.equal(refused.data.error, 'sealed_scenario');
    }

    const build = await writtenBuild(server);
    server.model.answers.set('build-revise', 'No.');
    const started = await run(server, build, { action: 'revise', parts: ['facts'], instruction: 'Darker, please.' });
    const failed = await settled(server, started.data.generation.operationId);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.retryable, true);
    assert.equal(failed.result.failed[0].part, 'facts');
    assert.ok(failed.result.failed[0].reason);
    assert.deepEqual((await readBuild(server, build.id)).parts.facts.value, PART_VALUES.facts);
    const seen = reviseAnswer(server);
    const again = await call(server, 'POST', `/generations/${started.data.generation.operationId}/retry`, {});
    assert.equal(again.status, 202, JSON.stringify(again.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.match(seen.prompt, /Darker, please\./, 'the retry carries the same request');
    assert.deepEqual(done.result.suggested, ['facts']);
});

test('versions restore the words as they were before a suggestion was used', async t => {
    const server = await startServer(t);
    const build = await writtenBuild(server);
    const saved = await call(server, 'POST', `/builds/${build.id}/versions`, { name: 'Before darker' });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    reviseAnswer(server);
    const started = await run(server, await readBuild(server, build.id), { action: 'revise', parts: ['facts'], chip: 'darker' });
    const done = await settled(server, started.data.generation.operationId);
    const used = await call(server, 'POST', `/builds/${build.id}/proposals/${done.result.proposal.id}/accept`, {});
    assert.deepEqual(used.data.build.parts.facts.value, DARKER_FACTS);
    const restored = await call(server, 'POST', `/builds/${build.id}/versions/${saved.data.version.n}/restore`, { revision: used.data.build.revision });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.deepEqual(restored.data.build.parts.facts.value, PART_VALUES.facts);
    assert.equal(restored.data.build.parts.facts.status, 'drafted');
    const versions = await call(server, 'GET', `/builds/${build.id}/versions`);
    assert.ok(versions.data.versions.some(version => version.name === 'Before restoring Before darker'), 'the restore can be undone');
});

test('an ordinary campaign keeps a custom Game Master source out of every model payload', async t => {
    const server = await startServer(t);
    const gmId = 'gm-custom2345';
    const dir = gmDir(server.root, gmId);
    fs.mkdirSync(dir, { recursive: true });
    writeGmPack(server.root, {
        schema: 'bk.gm/1', id: gmId, kind: 'custom', displayName: 'Lady Marigold', status: 'ready',
        voiceSheet: { summary: 'Dry, warm, watchful.', cadence: 'Short measured sentences.', greetings: ['Take your seat.'], prompts: ['Your move.'], reactions: { win: ['Neat work.'], fail: ['Careless.'] }, avoid: ['No slang.'] },
        sprites: {}, portrait: null, createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
    });
    const sourcePath = path.join(dir, 'source.json');
    const originalSource = JSON.stringify({
        schema: GM_SOURCE_SCHEMA, avatar: 'marigold.png', cardHash: 'a'.repeat(64),
        fields: {
            name: 'Lady Marigold',
            description: 'Lady Marigold carries an amber spectacles case and never breaks an oath.',
            personality: 'Composed and exacting.', scenario: '', first_mes: '', mes_example: '',
            creator_notes: 'SaffronWeatherVane note for the author.',
        },
    }, null, 2);
    fs.writeFileSync(sourcePath, originalSource, 'utf8');
    const made = await call(server, 'POST', '/builds', {
        title: 'Ordinary campaign',
        brief: { text: 'A thorny court intrigue in a hedge kingdom.', genres: ['high-fantasy'], mode: 'auto' },
        setup: { gm: gmId, gmInStory: false },
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const started = await run(server, made.data.build, { action: 'write', parts: ['premise'] });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(server.model.requests.length, 1);
    for (const request of server.model.requests) {
        const payload = JSON.stringify(request.messages);
        assert.ok(!payload.includes('amber spectacles case'), `${request.stepNamespace} leaked the custom GM description`);
        assert.ok(!payload.includes('SaffronWeatherVane'), `${request.stepNamespace} leaked the custom GM creator notes`);
    }
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), originalSource, 'the custom GM source stays byte-identical');
});
