// Playing a campaign build (plan 1.9, 2.3, 3.11, milestone M8): a complete
// build begins with no world-writing call, a partial one writes only what is
// missing and keeps its own words, the build is never used up, every campaign
// gets its own Campaign Register row with the same fields as any other, and a
// later edit to the build changes no campaign that has started.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSkeleton } from '../src/boxes-and-kitties/builder/compile.js';
import { playPlan, openingLeavesOut } from '../src/boxes-and-kitties/builder/begin.js';
import { newBuild, setPart } from '../src/boxes-and-kitties/builder/model.js';
import { readCampaignMeta, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { createCastSelection, getCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { CAST_SELECTION_GRACE_MS, sweepUnusedCastSelections } from '../src/boxes-and-kitties/store/cast-sweep.js';
import { listDraftIds, readDraft, removeDraft, writeDraft } from '../src/boxes-and-kitties/store/drafts.js';
import { readBuild as storedBuild } from '../src/boxes-and-kitties/store/builds.js';
import { AT, completeBuild } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, makeBuild, readBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const PINNED = 'The hedge gate creaks at dusk and Sir Hesketh Marr waits beside you. A crown of thistles waits on the step, still wet with dew, and somewhere beyond the hedge a horn calls twice.';

function fixtureParts({ empty = [], opening = null } = {}) {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status === 'empty' && part !== 'opening') continue;
        parts[part] = { value: record.value, status: record.status === 'empty' ? 'drafted' : record.status };
    }
    for (const part of empty) delete parts[part];
    if (opening) parts.opening = { value: { direction: 'Start at the hedge gate.', pinned: { text: opening } }, status: 'edited' };
    return parts;
}

/** Answers for the worldgen parts a partial build leaves to the model; every other call gets plain prose. */
function answerWorldgen(server, build) {
    const slots = buildSkeleton(build);
    server.model.answers.set(null, request => {
        const space = String(request.stepNamespace ?? '');
        if (space.includes('worldgen-loot')) {
            return { text: JSON.stringify({ items: slots.loot.map((_, i) => `Model find ${i + 1}`) }), model: 'mock' };
        }
        if (space.includes('worldgen-endings')) {
            return { text: JSON.stringify({ endings: slots.endings.map((_, i) => ({ title: `Model ending ${i + 1}`, epilogue: 'The model wrote how it ends.' })) }), model: 'mock' };
        }
        return { text: 'The road is quiet tonight.', model: 'mock' };
    });
}

const worldCalls = server => server.model.requests.filter(request => String(request.stepNamespace ?? '').includes('worldgen-'));

async function play(server, buildId) {
    const made = await call(server, 'POST', '/drafts', { buildId });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data;
}

async function waitForWorld(server, draft) {
    let view = draft;
    if (!view.draft.worldReady) view = (await call(server, 'POST', `/drafts/${draft.draft.id}/world`, { revision: draft.draft.revision })).data;
    for (let i = 0; i < 500 && !view.draft.worldReady; i += 1) {
        assert.equal(view.draft.worldFailed, undefined, JSON.stringify(view.draft.worldFailed));
        await new Promise(resolve => setTimeout(resolve, 10));
        view = (await call(server, 'GET', `/drafts/${draft.draft.id}`)).data;
    }
    assert.equal(view.draft.worldReady, true, JSON.stringify(view));
    return view;
}

async function begin(server, view, extra = {}) {
    const begun = await call(server, 'POST', `/drafts/${view.draft.id}/begin`, { revision: view.draft.revision, ...CHARACTER, ...extra });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    return begun.data.campaignId;
}

test('a complete build begins with no world-writing call, and the build is not used up', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts() });
    const draft = await play(server, build.id);
    assert.equal(draft.draft.worldReady, true);
    assert.deepEqual(draft.draft.build, { id: build.id, missing: 0, opening: false, cast: null, chatroom: { extraCount: 0, left: [] } });
    assert.equal(draft.draft.scenario.source, 'build');
    const first = await begin(server, draft);
    const second = await begin(server, await play(server, build.id));
    assert.deepEqual(worldCalls(server), []);
    assert.notEqual(first, second);

    const after = storedBuild(server.root, build.id).build;
    assert.deepEqual(after.plays.map(item => item.campaignId), [first, second]);
    // Playing writes nothing the player wrote: same revision, same parts.
    assert.equal(after.revision, build.revision);
    assert.deepEqual(after.parts, build.parts);
    assert.equal((await call(server, 'GET', '/builds')).data.builds[0].plays, 2);
    for (const id of [first, second]) {
        assert.deepEqual(readCampaignMeta(campaignDir(server.root, id)).builtFrom, { buildId: build.id, version: build.revision });
    }
});

test('two campaigns from one build get separate Campaign Register rows with the usual fields', async t => {
    const server = await startServer(t);
    const ordinary = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER });
    assert.equal(ordinary.status, 201, JSON.stringify(ordinary.data));
    const build = await makeBuild(server, { parts: fixtureParts() });
    const ids = [await begin(server, await play(server, build.id)), await begin(server, await play(server, build.id))];
    const register = readRegister(server.root);
    const usual = Object.keys(register.campaigns[ordinary.data.campaignId]).sort();
    for (const id of ids) {
        assert.ok(register.campaigns[id], id);
        assert.deepEqual(Object.keys(register.campaigns[id]).sort(), usual);
        assert.equal(JSON.stringify(register.campaigns[id]).includes(build.id), false);
    }
});

test('a partial build writes only the missing parts and keeps its own words', async t => {
    const server = await startServer(t);
    const full = completeBuild({ seed: SEED });
    const build = await makeBuild(server, { parts: fixtureParts({ empty: ['loot', 'endings'] }) });
    answerWorldgen(server, build);
    const draft = await play(server, build.id);
    assert.equal(draft.draft.worldReady, false);
    assert.equal(draft.draft.build.missing, 2);
    const ready = await waitForWorld(server, draft);
    const asked = worldCalls(server).map(request => /worldgen-[a-z]+/.exec(request.stepNamespace)[0]).sort();
    assert.deepEqual(asked, ['worldgen-endings', 'worldgen-loot']);
    const id = await begin(server, ready);
    const world = readWorld(campaignDir(server.root, id));
    assert.equal(world.madeBy.kind, 'build');
    assert.deepEqual(world.sealed.cast.slice(0, 6).map(person => person.name), full.parts.cast.value.map(person => person.name));
    assert.deepEqual(world.sealed.locations.map(place => place.name), full.parts.core.value.places);
    assert.deepEqual(world.sealed.locations.map(place => place.affordances.map(entry => entry.text)), full.parts.places.value.map(place => place.actions));
    assert.deepEqual(world.sealed.finale.map(entry => entry.text), full.parts.finale.value);
    const loot = world.sealed.acts.flatMap(act => act.lootTable);
    assert.ok(loot.length > 0 && loot.every(item => /^Model find \d+$/.test(item.name)), JSON.stringify(loot));
    assert.ok(world.sealed.endings.every(ending => /^Model ending \d+$/.test(ending.title)));
    // The build keeps its gaps: the written parts went into the campaign only.
    const after = storedBuild(server.root, build.id).build;
    assert.equal(after.parts.loot.status, 'empty');
    assert.equal(after.plays.length, 1);
});

test('a partial build whose missing parts cannot be written fails honestly, with no stock words', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts({ empty: ['loot'] }) });
    server.model.answers.set(null, () => ({ text: 'not json at all', model: 'mock' }));
    const draft = await play(server, build.id);
    let view = (await call(server, 'POST', `/drafts/${draft.draft.id}/world`, { revision: draft.draft.revision })).data;
    for (let i = 0; i < 500 && !view.draft.worldFailed; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
        view = (await call(server, 'GET', `/drafts/${draft.draft.id}`)).data;
    }
    assert.ok(view.draft.worldFailed?.reason, JSON.stringify(view.draft));
    assert.equal(view.draft.worldReady, false);
});

test('each play takes its own copy of the invited characters, so the build keeps its own', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts(), withCard: true });
    for (let round = 0; round < 2; round += 1) {
        const draft = await play(server, build.id);
        const cast = draft.draft.build.cast;
        assert.equal(cast.count, 1);
        assert.equal(cast.starters, 1);
        assert.notEqual(cast.id, build.setup.castSelection.id);
        const id = await begin(server, draft, { castSelection: { id: cast.id, revision: cast.revision, manifestHash: cast.manifestHash } });
        assert.equal(readCampaignMeta(campaignDir(server.root, id)).frozen.cast.count, 1);
    }
    assert.equal(getCastSelection(server.root, build.setup.castSelection.id).items[0].name, 'Mira');
});

const gone = (root, id) => assert.throws(() => getCastSelection(root, id), error => error.status === 404 || /not/i.test(error.message));

test('Play again reuses the setup an earlier Play left unbegun, refreshed from the build', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts({ empty: ['loot'] }), withCard: true });
    const first = await play(server, build.id);
    const second = await play(server, build.id);
    const third = await play(server, build.id);
    assert.equal(second.draft.id, first.draft.id);
    assert.equal(third.draft.id, first.draft.id);
    assert.equal(third.draft.revision, 3);
    assert.equal(listDraftIds(server.root).length, 1);
    // An open Setup tab can still name a replaced copy until the normal grace period ends.
    const replaced = [first.draft.build.cast.id, second.draft.build.cast.id];
    assert.equal(new Set([...replaced, third.draft.build.cast.id]).size, 3);
    for (const id of replaced) assert.equal(getCastSelection(server.root, id).items.length, 1);
    assert.deepEqual(sweepUnusedCastSelections(server.root).removed, []);
    const sweep = sweepUnusedCastSelections(server.root, { now: Date.now() + CAST_SELECTION_GRACE_MS + 1000 });
    assert.deepEqual(sweep.removed.sort(), replaced.sort());
    for (const id of replaced) gone(server.root, id);
    assert.equal(getCastSelection(server.root, third.draft.build.cast.id).items.length, 1);
    assert.equal(getCastSelection(server.root, build.setup.castSelection.id).items.length, 1);
    // The refreshed setup holds the build's words as they are now.
    const current = await readBuild(server, build.id);
    const finale = ['Face it at the hedge.', 'Talk it down.', 'Outrun it.', 'Burn the thistles.', 'Crown the heir.'];
    const saved = await call(server, 'PUT', `/builds/${build.id}`, { revision: current.revision, parts: { finale: { value: finale } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const fresh = await play(server, build.id);
    assert.equal(fresh.draft.id, first.draft.id);
    assert.deepEqual(readDraft(server.root, fresh.draft.id).build.pinned.finale.actions, finale);
});

test('a world still being written for a refreshed setup never lands in it', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts({ empty: ['loot'] }) });
    answerWorldgen(server, build);
    const held = server.model.hold(null);
    const first = await play(server, build.id);
    await call(server, 'POST', `/drafts/${first.draft.id}/world`, { revision: first.draft.revision });
    await server.model.waitFor(null);
    const again = await play(server, build.id);
    assert.equal(again.draft.id, first.draft.id);
    held.resolve();
    server.model.holds.delete(null);
    await new Promise(resolve => setTimeout(resolve, 100));
    const draft = readDraft(server.root, again.draft.id);
    assert.equal(draft.worldReady, false);
    assert.equal(draft.worldFailed, undefined);
    // Asked again, the refreshed setup gets its own world.
    const ready = await waitForWorld(server, (await call(server, 'GET', `/drafts/${again.draft.id}`)).data);
    assert.equal(ready.draft.worldReady, true);
});

test('the cast copy Play made goes with its setup when deleted or begun, and a player\'s own selection never does', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts(), withCard: true });
    const deleted = await play(server, build.id);
    assert.equal((await call(server, 'DELETE', `/drafts/${deleted.draft.id}`)).status, 200);
    gone(server.root, deleted.draft.build.cast.id);
    // Begun without the copy (the player chose nobody in Setup): the copy still goes.
    const begun = await play(server, build.id);
    await begin(server, begun);
    gone(server.root, begun.draft.build.cast.id);
    assert.equal(getCastSelection(server.root, build.setup.castSelection.id).items.length, 1);
    // Pruning removes drafts the same way: the copy goes, the player's own selection stays.
    const own = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'guest' }] });
    const copy = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
    writeDraft(server.root, { id: 'zzzzzzzzzzzzzzzzzzzz', revision: 1, scenario: { genre: 'high-fantasy' }, build: { id: build.id, cast: { id: copy.id } }, updatedAt: AT });
    writeDraft(server.root, { id: 'yyyyyyyyyyyyyyyyyyyy', revision: 1, scenario: { genre: 'high-fantasy' }, castSelection: { id: own.id }, updatedAt: AT });
    removeDraft(server.root, 'zzzzzzzzzzzzzzzzzzzz');
    removeDraft(server.root, 'yyyyyyyyyyyyyyyyyyyy');
    gone(server.root, copy.id);
    assert.equal(getCastSelection(server.root, own.id).items.length, 1);
});

test('the Begin terms list the starting ally for a complete and a partial build, and none for the player\'s own world', async t => {
    const server = await startServer(t);
    const complete = await play(server, (await makeBuild(server, { parts: fixtureParts() })).id);
    assert.deepEqual(complete.draft.scenario.startingAllies.map(ally => ally.name), ['Sir Hesketh Marr']);
    assert.ok(complete.draft.scenario.startingAllies[0].about);
    const partial = await play(server, (await makeBuild(server, { parts: fixtureParts({ empty: ['loot'] }) })).id);
    assert.deepEqual(partial.draft.scenario.startingAllies, complete.draft.scenario.startingAllies);
    const noAlly = await play(server, (await makeBuild(server, { parts: fixtureParts({ empty: ['ally', 'loot'] }) })).id);
    assert.equal(noAlly.draft.scenario.startingAllies.length, 1);
    assert.ok(noAlly.draft.scenario.startingAllies[0].name);
    const own = completeBuild({ genre: 'open-table', seed: SEED });
    const ownParts = Object.fromEntries(Object.entries(own.parts).filter(([, record]) => record.status !== 'empty').map(([part, record]) => [part, { value: record.value, status: record.status }]));
    const ownWorld = await play(server, (await makeBuild(server, { parts: ownParts })).id);
    assert.equal(ownWorld.draft.scenario.startingAllies, undefined);
});

test('editing the build afterwards does not change a campaign that has begun', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts() });
    const id = await begin(server, await play(server, build.id));
    const before = JSON.stringify(readWorld(campaignDir(server.root, id)));
    const current = await readBuild(server, build.id);
    const core = { ...current.parts.core.value, digest: 'A wholly different truth, written after the campaign began.' };
    const saved = await call(server, 'PUT', `/builds/${build.id}`, { revision: current.revision, parts: { core: { value: core } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(JSON.stringify(readWorld(campaignDir(server.root, id))), before);
    assert.equal(before.includes('A wholly different truth'), false);
});

test('a kept opening is used word for word', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts({ opening: PINNED }) });
    const draft = await play(server, build.id);
    assert.equal(draft.draft.build.opening, true);
    const id = await begin(server, draft);
    const view = await call(server, 'GET', `/campaigns/${id}`);
    assert.equal(view.status, 200, JSON.stringify(view.data));
    assert.equal(view.data.state.opening.text, PINNED);
    assert.equal(view.data.state.opening.source, 'build');
    // No opening is written over it.
    assert.equal(server.model.requests.some(request => /opening/.test(String(request.stepNamespace ?? ''))), false);
});

test('a kept opening that leaves out the starting ally is not used; the opening is written as usual', async t => {
    const server = await startServer(t);
    const without = 'The hedge gate creaks at dusk. A crown of thistles waits on the step.';
    const build = await makeBuild(server, { parts: fixtureParts({ opening: without }) });
    // The Game Master writes the new opening; the player card after it is a JSON reply.
    server.model.answers.set(null, request => (/card/i.test(String(request.stepNamespace ?? ''))
        ? { text: JSON.stringify({ card: 'Pip is a quick scout who keeps her promises and reads footprints in the dew.' }), model: 'mock' }
        : { text: ' Thistle crowns rattle along the hedge-wall as Sir Hesketh Marr steadies his lantern beside you. Every eye in the garden settles on what you do next.', model: 'mock' }));
    const id = await begin(server, await play(server, build.id));
    const view = await call(server, 'GET', `/campaigns/${id}`);
    assert.notEqual(view.data.state.opening.text, without);
    assert.notEqual(view.data.state.opening.source, 'build');
    // Once the new opening is written, the table says why the kept one was not used, naming who it left out.
    let notice = null;
    for (let i = 0; i < 300; i += 1) {
        const current = await call(server, 'GET', `/campaigns/${id}`);
        notice = current.data.storyteller?.notice ?? null;
        if (notice) break;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(notice, { step: 'opening', reason: 'opening_unkept', detail: 'Sir Hesketh Marr' });
});

test('a kept opening that leaves out a main character is not used', () => {
    assert.deepEqual(openingLeavesOut(PINNED, [{ id: 'mira', name: 'Mira Vale' }]), ['Mira Vale']);
    assert.deepEqual(openingLeavesOut('The hedge gate creaks at dusk.', [{ id: 'ally', name: 'Sir Hesketh Marr' }]), ['Sir Hesketh Marr']);
    assert.deepEqual(openingLeavesOut(`${PINNED} Mira waits by the gate.`, [{ id: 'mira', name: 'Mira Vale' }]), []);
});

test('a build with no premise is refused with the first thing to do', async t => {
    const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: SEED, at: AT });
    assert.throws(() => playPlan(build), error => error.code === 'needs_premise' && /write the premise first/.test(error.message));
    const server = await startServer(t);
    const empty = await makeBuild(server);
    const refused = await call(server, 'POST', '/drafts', { buildId: empty.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'needs_premise');
    assert.equal((await call(server, 'GET', '/builds')).data.builds[0].playable, false);
});

test('a part the world checks refuse is named before anything begins', () => {
    let build = completeBuild({ seed: SEED });
    build = setPart(build, 'finale', ['Only one way'], { at: AT });
    assert.throws(() => playPlan(build), error => error.code === 'build_invalid' && /the finale/.test(error.message));
});
