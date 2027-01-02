// 'Write a sample opening' (plan 1.6, 3.7, 3.9, 3.10): a complete build is
// begun in memory only and its first scene written by the same opening step
// and checks a campaign's opening goes through, on the builder's 'Opening
// scene' model with thinking off. The scene comes back as a suggestion on the
// Opening part, and 'Use suggestion' keeps it. No campaign folder, Campaign
// Register row or cast list is written or used up. A build that is not
// complete, sealed or has its Opening part locked is refused in plain words.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getSettings, putSettings } from '../src/boxes-and-kitties/service.js';
import { getCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { castSelectionsDir } from '../src/boxes-and-kitties/store/paths.js';
import { completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, makeBuild, readBuild, run, settled, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const DIRECTION = 'Start at the hedge gate at dusk, rain on the way.';
const isOpening = request => /:opening/.test(String(request.stepNamespace ?? ''));

function fixtureParts({ empty = [], direction = DIRECTION } = {}) {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status !== 'empty' && !empty.includes(part)) parts[part] = { value: record.value, status: record.status };
    }
    parts.opening = { value: { direction, pinned: null }, status: 'edited' };
    return parts;
}

/** An opening that names whoever the step must show, unless told to leave someone out. */
function answerOpenings(server, { leaveOut = null } = {}) {
    server.model.answers.set(null, request => {
        if (!isOpening(request)) return { text: '{}', model: 'mock' };
        const text = JSON.stringify(request.messages);
        const names = ['Mira', 'Sir Hesketh Marr'].filter(name => name !== leaveOut && text.includes(name));
        return {
            text: [
                '@narrate: Dusk settles over the hedge gate, and the lantern light shakes in the wind while you wait.',
                ...names.map(name => `@narrate: ${name} stands close by, watching the dark road with you.`),
                '@narrate: Somewhere beyond the briars a horn calls twice, and the gate begins to open.',
            ].join('\n'),
            model: 'mock',
        };
    });
}

const filesIn = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

test('a sample opening comes back as a suggestion on the Opening part, written on the Opening scene model with no reasoning override', async t => {
    const server = await startServer(t);
    const fresh = await getSettings(server.accountRoot);
    await putSettings(server.accountRoot, { revision: fresh.revision, patch: { builder: { mode: 'several', steps: { opening: { kind: 'profile', profileId: 'castp' } } } } });
    answerOpenings(server);
    const build = await makeBuild(server, { parts: fixtureParts(), withCard: true });
    const listsBefore = filesIn(castSelectionsDir(server.root));
    const register = path.join(server.root, 'register.json');
    const registerBefore = fs.existsSync(register) ? fs.readFileSync(register, 'utf8') : null;
    const selection = getCastSelection(server.root, build.setup.castSelection.id);

    const estimate = await call(server, 'POST', `/builds/${build.id}/estimate`, { action: 'sample-opening' });
    assert.equal(estimate.status, 200, JSON.stringify(estimate.data));
    assert.deepEqual([estimate.data.plan.requests, estimate.data.plan.thinking], [1, 0], 'one request, never thinking');

    const started = await run(server, build, { action: 'sample-opening' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));

    const after = await readBuild(server, build.id);
    assert.deepEqual(after.parts.opening.value, { direction: DIRECTION, pinned: null }, 'the part itself is unchanged');
    assert.equal(after.proposals.length, 1);
    const [proposal] = after.proposals;
    assert.equal(proposal.part, 'opening');
    assert.equal(proposal.after.direction, DIRECTION);
    assert.match(proposal.after.pinned.text, /^Dusk settles over the hedge gate/);
    assert.match(proposal.after.pinned.text, /Mira stands close by/, 'the invited main character is in the scene');
    assert.match(proposal.coverage, /your character is written as 'you'/, 'without a persona the stand-in is said plainly');
    assert.equal(proposal.stale, false);

    const opening = server.model.requests.filter(isOpening);
    assert.ok(opening.length > 0);
    for (const request of opening) {
        assert.equal(request.binding.profileId, 'castp', 'the Opening scene model leads');
        assert.equal(request.overridePayload?.reasoning_effort, undefined, 'no reasoning override: the saved level applies');
        assert.ok(request.maxTokens >= 16384, 'the output floor holds');
    }
    const prompt = JSON.stringify(opening.map(request => request.messages));
    assert.ok(prompt.includes('Open the story.'), 'the campaign opening step writes it');
    assert.ok(prompt.includes(`(guidance, not text to copy): ${DIRECTION}`), 'the build\'s opening direction guides it');
    assert.ok(prompt.includes('Mira'), 'the invited card is read');

    // Nothing was begun: no campaign folder, no Campaign Register, no cast list made or used up.
    assert.deepEqual(filesIn(path.join(server.root, 'campaigns')), []);
    assert.equal(fs.existsSync(register) ? fs.readFileSync(register, 'utf8') : null, registerBefore, 'the Campaign Register is untouched');
    assert.deepEqual(filesIn(castSelectionsDir(server.root)), listsBefore);
    assert.deepEqual(getCastSelection(server.root, build.setup.castSelection.id), selection);
    assert.deepEqual(filesIn(path.join(server.root, 'drafts')), []);

    // 'Use suggestion' keeps the scene for every campaign from the build.
    const used = await call(server, 'POST', `/builds/${build.id}/proposals/${proposal.id}/accept`, { revision: after.revision });
    assert.equal(used.status, 200, JSON.stringify(used.data));
    assert.equal(used.data.build.parts.opening.value.pinned.text, proposal.after.pinned.text);
    assert.equal(used.data.build.parts.opening.value.direction, DIRECTION);
});

test('with a persona the sample is written for that character, not a stand-in', async t => {
    const server = await startServer(t);
    const avatars = path.join(server.accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, 'wren.png'), makeCharacterPng({ name: 'Wren', description: 'A persona portrait.' }));
    Object.assign(server.directories, { avatars, userImages: path.join(server.accountRoot, 'user', 'images') });
    const settingsFile = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings.power_user = { personas: { 'wren.png': 'Wren Hollow' }, persona_descriptions: { 'wren.png': { description: 'Wren is a quiet archivist who reads old maps by candlelight.' } } };
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    answerOpenings(server);
    const build = await makeBuild(server, { parts: fixtureParts(), setup: { persona: { id: 'wren.png', noteIds: [] } } });
    const started = await run(server, build, { action: 'sample-opening' });
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const [proposal] = (await readBuild(server, build.id)).proposals;
    assert.doesNotMatch(proposal.coverage, /'you'/);
    const prompt = JSON.stringify(server.model.requests.filter(isOpening).map(request => request.messages));
    assert.ok(prompt.includes('Wren Hollow'), 'the persona plays the part');
    assert.ok(prompt.includes('quiet archivist'));
});

test('a scene that leaves out a main character fails the same check a campaign opening does, and nothing is suggested', async t => {
    const server = await startServer(t);
    answerOpenings(server, { leaveOut: 'Mira' });
    const build = await makeBuild(server, { parts: fixtureParts(), withCard: true });
    const started = await run(server, build, { action: 'sample-opening' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'failed', JSON.stringify(done));
    assert.equal(done.result.failed[0].part, 'opening');
    assert.equal((await readBuild(server, build.id)).proposals.length, 0);
});

test('a build that is not complete, is sealed or has its Opening locked is refused in plain words', async t => {
    const server = await startServer(t);
    const partial = await makeBuild(server, { parts: fixtureParts({ empty: ['loot', 'endings'] }) });
    const refused = await run(server, partial, { action: 'sample-opening' });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'build_incomplete');
    assert.equal(refused.data.message, 'Write the rest of the campaign first: the loot and the endings are still empty.');

    const sealed = await makeBuild(server, { parts: fixtureParts(), sealed: true });
    const closed = await run(server, sealed, { action: 'sample-opening' });
    assert.equal(closed.status, 409);
    assert.equal(closed.data.error, 'sealed_scenario');

    const locked = await makeBuild(server, { parts: { ...fixtureParts(), opening: { value: { direction: DIRECTION, pinned: null }, status: 'edited', locked: true } } });
    const kept = await run(server, locked, { action: 'sample-opening' });
    assert.equal(kept.status, 409);
    assert.equal(kept.data.error, 'part_locked');
    assert.equal(server.model.requests.length, 0, 'nothing was sent');
});

test('locking Opening while a sample is running keeps the sample as a stale suggestion', async t => {
    const server = await startServer(t);
    const asked = Promise.withResolvers();
    const gate = Promise.withResolvers();
    server.model.answers.set(null, async request => {
        if (!isOpening(request)) return { text: '{}', model: 'mock' };
        asked.resolve();
        await gate.promise;
        return {
            text: [
                '@narrate: Dusk settles over the hedge gate, and the lantern light shakes in the wind while you wait.',
                '@narrate: Mira stands close by, watching the dark road with you.',
                '@narrate: Sir Hesketh Marr stands close by, watching the dark road with you.',
                '@narrate: Somewhere beyond the briars a horn calls twice, and the gate begins to open.',
            ].join('\n'),
            model: 'mock',
        };
    });
    const build = await makeBuild(server, { parts: fixtureParts(), withCard: true });
    const started = await run(server, build, { action: 'sample-opening' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    await asked.promise;
    const locked = await call(server, 'PUT', `/builds/${build.id}`, {
        revision: (await readBuild(server, build.id)).revision,
        parts: { opening: { locked: true } },
    });
    assert.equal(locked.status, 200, JSON.stringify(locked.data));
    gate.resolve();
    const done = await settled(server, started.data.generation.operationId);
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const after = await readBuild(server, build.id);
    assert.equal(after.parts.opening.locked, true);
    assert.equal(after.parts.opening.value.pinned, null, 'the locked opening itself is untouched');
    const late = after.proposals.filter(entry => entry.part === 'opening');
    assert.equal(late.length, 1, 'the completed sample is kept as one suggestion');
    assert.equal(late[0].stale, true, 'the late sample is marked stale');
    assert.match(late[0].after.pinned.text, /Sir Hesketh Marr stands close by/);
});
