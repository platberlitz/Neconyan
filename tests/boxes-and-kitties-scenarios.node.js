import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import {
    advance,
    beginCampaign,
    beginDraft,
    copyScenario,
    createDraft,
    createScenario,
    deleteScenario,
    exportScenario,
    getScenario,
    importScenario,
    listScenarios,
    putScenario,
    requestWorld,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { BUNDLED_SCENARIO_IDS, IMPORT_MAX_BYTES, bundledEntry } from '../src/boxes-and-kitties/scenarios.js';
import { advanceOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { advance as previewAdvance } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { GOAL_FLAG } from '../src/boxes-and-kitties/worldgen/stock.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot, userScenarioPath } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const BEGIN = Object.freeze({ tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true });

function setup(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-scenarios-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.clearFaults();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot) };
}

async function rejects(promise, status, code) {
    await assert.rejects(promise, error => error.status === status && error.code === code);
}

function ownScenario(overrides = {}) {
    return {
        title: 'The Tin Lighthouse',
        pitch: 'A keeper who never sleeps.',
        genre: 'steampunk',
        secondaryGenre: null,
        length: 'short',
        recommendedTier: 'housecat',
        content: { intensity: 'mild' },
        premise: { setting: 'A rusted coast', playerRole: 'A tinker', objective: 'Wake the keeper', threat: 'The tide engine' },
        notes: 'Keep it brisk.',
        locks: { genre: false, length: false, tier: false },
        seeds: { locations: ['Gearwright Pier'], cast: [{ name: 'Ottoline Brass', role: 'keeper' }] },
        ...overrides,
    };
}

test('the gallery lists the bundled scenarios and none of the player\'s yet', async t => {
    const { accountRoot } = setup(t);
    const listed = await listScenarios(accountRoot);
    assert.deepEqual(listed.bundled.map(card => card.id), BUNDLED_SCENARIO_IDS);
    assert.deepEqual(listed.mine, []);
    assert.equal(listed.limits.importBytes, IMPORT_MAX_BYTES);
    for (const card of listed.bundled) {
        assert.equal(card.source, 'bundled');
        assert.equal(card.prebuilt, true);
        assert.equal('sealed' in card, false);
    }
    const detail = await getScenario(accountRoot, 'the-glass-vault');
    assert.equal(detail.worldReady, true);
    assert.equal(detail.editable, false);
    await rejects(getScenario(accountRoot, 'no-such-scenario'), 404, 'unknown_scenario');
});

test('every bundled scenario begins with its own pre-built world', async t => {
    const { accountRoot, root } = setup(t);
    for (const scenarioId of ['murder-at-wren-cottage', 'neon-wake', 'the-pale-blue-envelope']) {
        const begun = await beginCampaign(accountRoot, { ...BEGIN, scenarioId });
        assert.equal(begun.status, 201);
        const { campaignId } = begun.body;
        const world = readWorld(campaignDir(root, campaignId));
        assert.equal(world.public.title, bundledEntry(scenarioId).world.public.title);
        const { campaign } = loadCampaign(root, campaignId);
        assert.equal(campaign.frozen.scenario.id, scenarioId);
        assert.equal(campaign.frozen.genre, bundledEntry(scenarioId).scenario.genre);
        await testing.idle();
    }
});

test('the Envelope starts on the landing with one written Mecha-Kris and four reachable endings', async t => {
    const { accountRoot, root } = setup(t);
    const scenarioId = 'the-pale-blue-envelope';
    for (const [gm, gmInStory] of [['mecha-kris', false], ['mecha-kris', true], ['beau', false], ['beau', true], ['bella', true]]) {
        const begun = await beginCampaign(accountRoot, { ...BEGIN, scenarioId, gm, gmInStory });
        assert.equal(begun.status, 201);
        await testing.idle();
        const { campaign, state } = loadCampaign(root, begun.body.campaignId);
        assert.equal(state.scene.location, 'the-fourth-floor-landing');
        assert.equal(campaign.frozen.gm.asNpc, gm !== 'mecha-kris' && gmInStory);
        assert.equal(state.avatar?.id ?? null, campaign.frozen.gm.asNpc ? 'npc-gm-avatar' : null);
        assert.equal(Object.hasOwn(state.npcs, 'npc-gm-avatar'), false);
        const world = readWorld(campaignDir(root, begun.body.campaignId));
        assert.deepEqual(world.sealed.cast.filter(person => person.houseFace).map(person => person.id), ['mecha-kris']);
        const ready = { flags: { [GOAL_FLAG]: true } };
        for (const [outcome, title] of [
            [OUTCOMES.CRITICAL_SUCCESS, 'Filed in Triplicate'],
            [OUTCOMES.SUCCESS, 'A Favour Owed'],
            [OUTCOMES.PARTIAL_SUCCESS, 'It Holds for Now'],
        ]) {
            assert.equal(evaluateEnding(ready, world, { finale: { outcome } }).title, title);
        }
        assert.equal(evaluateEnding({}, world, { finale: { outcome: OUTCOMES.FAILURE } }).title, 'Eleven Carriers');
    }
});

test('every Envelope advance offer tells the first bridge crossing before the next choice', async t => {
    const { accountRoot, root } = setup(t);
    const begun = await beginCampaign(accountRoot, { ...BEGIN, scenarioId: 'the-pale-blue-envelope' });
    assert.equal(begun.status, 201);
    await testing.idle();
    const id = begun.body.campaignId;
    const { campaign, state } = loadCampaign(root, id);
    const dir = campaignDir(root, id);
    const world = readWorld(dir);
    assert.equal(world.sealed.locations.find(place => place.id === 'south-overpass-market').worseExit, 'the-fourth-floor-landing');
    const offers = advanceOffers(state);
    const atBreak = commitEvents(root, id, state, [
        { type: 'effects.applied', turn: state.turn, data: { stage: 'outcome', effects: [{ type: 'objective', value: state.clocks.objective.max - state.clocks.objective.now }] } },
        { type: 'act.completed', turn: state.turn, data: { act: 1, offers, settled: true } },
    ], { campaign });
    const enter = offer => ({ seq: atBreak.seq, advanceId: offer.id, rest: 0 });
    const game = { world, tierId: campaign.frozen.tier, lengthId: campaign.frozen.length, seed: campaignSeed(dir), campaignId: id };
    for (const offer of offers) {
        const { events, after } = previewAdvance(atBreak, game, enter(offer));
        const words = events.filter(entry => entry.type === 'turn.narrated');
        assert.equal(words.length, 1, offer.id);
        assert.equal(words[0].data.source, 'script');
        assert.match(words[0].data.narration, /his left knee locks.*Dr\. Kovacs.*Kip runs/is);
        assert.match(words[0].data.narration, /twelve chits.*thirteen if there are stairs.*back booth at the Archive/is);
        assert.equal(events.at(-1).type, 'choices.offered');
        assert.equal(after.scene.location, 'the-suspended-moss-bridges');
        assert.equal(after.clocks.objective.now, 0);
    }
    assert.equal((await advance(accountRoot, id, enter(offers[0]))).status, 200);
    await testing.idle();
    const continued = loadCampaign(root, id).state;
    assert.equal(continued.turns.filter(turn => turn.narration.includes('Thirteen if there are stairs')).length, 1);
    assert.equal(continued.phase, 'awaiting-choice');
    await rejects(advance(accountRoot, id, enter(offers[0])), 409, 'stale_seq');
});

test('bundled scenarios are read-only, and Customise copies one into Mine with its world', async t => {
    const { accountRoot, root } = setup(t);
    await rejects(putScenario(accountRoot, 'crown-of-thistles', { revision: 1, scenario: ownScenario() }), 409, 'bundled_read_only');
    await rejects(deleteScenario(accountRoot, 'crown-of-thistles'), 409, 'bundled_read_only');

    const copied = await copyScenario(accountRoot, 'crown-of-thistles');
    assert.equal(copied.status, 201);
    const copy = copied.body.scenario;
    assert.match(copy.id, /^[a-z2-7]{20}$/);
    assert.equal(copy.source, 'user');
    assert.equal(copy.basedOn, 'crown-of-thistles');
    assert.equal(copy.prebuiltWorld, 'crown-of-thistles');
    assert.equal(copy.title, 'Crown of Thistles (copy)');
    assert.equal(copy.revision, 1);
    assert.equal(copied.body.worldReady, true);
    assert.equal(copied.body.editable, true);
    assert.ok(fs.existsSync(userScenarioPath(root, copy.id)));
    assert.equal(bundledEntry('crown-of-thistles').scenario.title, 'Crown of Thistles');

    const listed = await listScenarios(accountRoot);
    assert.deepEqual(listed.mine.map(card => card.id), [copy.id]);

    const retitled = await putScenario(accountRoot, copy.id, { revision: 1, scenario: { ...copy, title: 'My Crown', notes: 'Play it slow.' } });
    assert.equal(retitled.scenario.revision, 2);
    assert.equal(retitled.scenario.prebuiltWorld, 'crown-of-thistles');
    assert.equal(retitled.worldReady, true);

    const begun = await beginCampaign(accountRoot, { ...BEGIN, scenarioId: copy.id });
    assert.equal(begun.status, 201);
    assert.equal(readWorld(campaignDir(root, begun.body.campaignId)).public.title, bundledEntry('crown-of-thistles').world.public.title);
    assert.equal(loadCampaign(root, begun.body.campaignId).campaign.frozen.scenario.source, 'user');
});

test('editing the premise lets go of the bundled world and the draft writes a new one', async t => {
    const { accountRoot, root } = setup(t);
    const copy = (await copyScenario(accountRoot, 'ashfall-road')).body.scenario;
    await rejects(putScenario(accountRoot, copy.id, { revision: 9, scenario: copy }), 409, 'scenario_changed');
    const premise = { ...copy.premise, objective: 'Bring the well-digger home before the ash storm' };
    const edited = await putScenario(accountRoot, copy.id, { revision: 1, scenario: { ...copy, premise } });
    assert.equal(edited.scenario.prebuiltWorld, null);
    assert.equal(edited.worldReady, false);
    await rejects(beginCampaign(accountRoot, { ...BEGIN, scenarioId: copy.id }), 409, 'world_not_ready');

    const made = await createDraft(accountRoot, { scenarioId: copy.id });
    const draft = made.body.draft;
    assert.equal(draft.worldReady, false);
    const queued = await requestWorld(accountRoot, draft.id, { revision: draft.revision });
    assert.equal(queued.status, 202);
    await testing.idle();
    const begun = await beginDraft(accountRoot, draft.id, { ...BEGIN, revision: draft.revision });
    assert.equal(begun.status, 201);
    const { campaign } = loadCampaign(root, begun.body.campaignId);
    assert.equal(campaign.frozen.scenario.id, copy.id);
    assert.equal(campaign.frozen.genre, 'post-apocalypse');
    const world = readWorld(campaignDir(root, begun.body.campaignId));
    assert.notEqual(world.madeBy.kind, 'bundled');
});

test('a scenario of the player\'s own is saved strictly and needs a world before it begins', async t => {
    const { accountRoot } = setup(t);
    const made = await createScenario(accountRoot, { scenario: { ...ownScenario(), surprise: 'dropped', prebuiltWorld: 'the-lantern-below' } });
    assert.equal(made.status, 201);
    const { scenario } = made.body;
    assert.equal(scenario.prebuiltWorld, null);
    assert.equal(scenario.basedOn, null);
    assert.equal('surprise' in scenario, false);
    assert.ok(made.body.advisories.includes('surprise:dropped'));
    assert.equal(made.body.worldReady, false);

    await rejects(createScenario(accountRoot, { scenario: ownScenario({ genre: 'opera-buffa' }) }), 400, 'bad_scenario');
    await assert.rejects(
        createScenario(accountRoot, { scenario: ownScenario({ premise: { setting: 'Somewhere' } }) }),
        error => error.code === 'bad_scenario' && error.problems.includes('premise.objective:missing'),
    );
    await rejects(createScenario(accountRoot, { scenario: ownScenario({ content: { intensity: 'grim' }, genre: 'cosy-mystery' }) }), 400, 'bad_scenario');

    const removed = await deleteScenario(accountRoot, scenario.id);
    assert.deepEqual(removed, { removed: true, id: scenario.id });
    await rejects(getScenario(accountRoot, scenario.id), 404, 'unknown_scenario');
});

test('export gives the scenario without any world, and import takes it back as a new one', async t => {
    const { accountRoot } = setup(t);
    const copy = (await copyScenario(accountRoot, 'salt-and-thunder')).body.scenario;
    const exported = await exportScenario(accountRoot, copy.id);
    assert.equal(exported.schema, 'bk.scenario/1');
    assert.equal(exported.prebuiltWorld, null);
    assert.equal(exported.spoilerSealed, false);
    for (const key of ['revision', 'createdAt', 'updatedAt', 'seed', 'sealed', 'world', 'words']) assert.equal(key in exported, false, key);
    const bundledExport = await exportScenario(accountRoot, 'the-jade-stair');
    assert.equal(bundledExport.prebuiltWorld, null);
    assert.equal(bundledExport.source, 'user');

    const imported = await importScenario(accountRoot, { ...exported, extra: { deep: true } });
    assert.equal(imported.status, 201);
    assert.notEqual(imported.body.scenario.id, copy.id);
    assert.equal(imported.body.scenario.title, copy.title);
    assert.equal(imported.body.scenario.prebuiltWorld, null);
    assert.equal(imported.body.scenario.basedOn, 'salt-and-thunder');
    assert.ok(imported.body.advisories.includes('extra:dropped'));

    await rejects(importScenario(accountRoot, { ...exported, notes: 'x'.repeat(IMPORT_MAX_BYTES) }), 413, 'too_large');
    await rejects(importScenario(accountRoot, { ...exported, schema: 'bk.scenario/9' }), 400, 'bad_scenario');
    await rejects(exportScenario(accountRoot, 'aaaaaaaaaaaaaaaaaaaa'), 404, 'unknown_scenario');
});

test('the content level chosen at Begin is frozen and keeps harsher Calamity cards out', async t => {
    const { accountRoot, root } = setup(t);
    const begun = await beginCampaign(accountRoot, { ...BEGIN, scenarioId: 'the-ninth-bell', intensity: 'mild' });
    const { campaign } = loadCampaign(root, begun.body.campaignId);
    assert.deepEqual(campaign.frozen.content, { intensity: 'mild' });
    const world = readWorld(campaignDir(root, begun.body.campaignId));
    assert.ok(world.sealed.calamities.length >= 4);
    for (const card of world.sealed.calamities) assert.equal(card.intensity ?? 'mild', 'mild', card.id);

    await rejects(beginCampaign(accountRoot, { ...BEGIN, scenarioId: 'murder-at-wren-cottage', intensity: 'grim' }), 400, 'bad_intensity');
});
