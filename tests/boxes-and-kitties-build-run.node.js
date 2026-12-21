// Campaign builds written as durable jobs (plan 3.7, milestone M6a): step
// order and fan-out, a checkpoint after every step, Stop, a simulated
// restart and Retry, failed steps, edited and locked parts, late results,
// plain questions with character checks, and one live job per build.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { testing } = await import('../src/boxes-and-kitties/service.js');
const { PART_IDS } = await import('../src/boxes-and-kitties/builder/model.js');
const { PART_DEPENDENCIES } = await import('../src/boxes-and-kitties/builder/plan.js');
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
    assert.equal(round.askedBy, null, 'no Game Master wording in this milestone: the round is plain');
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
    const bad = await call(server, 'POST', `/builds/${build.id}/run`, { revision: 1, action: 'review' });
    assert.equal(bad.status, 400);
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
