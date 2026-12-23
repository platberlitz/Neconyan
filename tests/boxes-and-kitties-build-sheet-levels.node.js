// Character sheets and levelling in campaign builds and older campaigns (plan
// 1.6, 3.4, 8.4, 8.9, 9.8, 9.9 and P7): a build's levelling choices and
// starting level apply at Begin, a build's kept sheet starts the campaign with
// that exact sheet while the persona is unchanged and is drafted again (and
// says so) when it changed, the export carries both, the older-campaign
// upgrades are refused with a plain reason where they are not safe, and a
// campaign continued from a save keeps its level with its marks starting again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { exportBuildFile } from '../src/boxes-and-kitties/builder/transfer.js';
import { optInRefusal } from '../src/boxes-and-kitties/rules/opt-ins.js';
import { readBuild as storedBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, makeBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const PERSONA = 'bk-p7-wren.png';
const SHEET = {
    attributes: { strength: 3, perception: 8, endurance: 5, presence: 4, intelligence: 7, agility: 4, luck: 4 },
    training: { lore: 25, notice: 10, survival: 10, tinker: 5 },
    skillLabels: { lore: 'Old Maps' },
    specialities: [{ name: 'Channel Pilot', parent: 'survival', rank: 1 }, { name: 'Star Sighting', parent: 'notice', rank: 1 }],
    traits: [{ name: 'Candle Reader', sentence: 'Sharp over a map.', edgeId: 'skill-alone', edgeParam: 'lore', flawId: 'skill-party', flawParam: 'notice' }, { name: 'Tide Sense', sentence: 'Feels the water turn.', edgeId: 'skill-risky', edgeParam: 'survival', flawId: 'skill-battle', flawParam: 'lore' }],
    perks: [{ name: 'Fen Sense', sentence: 'Knows the water.', effectId: 'skill-ten-alone', param: 'survival' }, { name: 'Steady Hum', sentence: 'Humming keeps her calm.', effectId: 'nerve-risky' }, { name: 'Sextant', sentence: 'Always finds north.', effectId: 'skill-risky', param: 'notice' }],
    weaknesses: [{ name: 'Bookish', sentence: 'No fighter.', effectId: 'group-hurt', param: 'utility' }, { name: 'Soft Hands', sentence: 'Bruises easily.', effectId: 'harm-alone' }, { name: 'Shy', sentence: 'Hates being watched.', effectId: 'skill-party', param: 'lore' }],
};

function fixtureParts() {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status === 'empty' && part !== 'opening') continue;
        parts[part] = { value: record.value, status: record.status === 'empty' ? 'drafted' : record.status };
    }
    return parts;
}

function setPersona(server, description) {
    const avatars = path.join(server.accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, PERSONA), makeCharacterPng({ name: 'Wren', description: 'A persona portrait.' }));
    Object.assign(server.directories, { avatars, userImages: path.join(server.accountRoot, 'user', 'images') });
    const file = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.power_user = { personas: { [PERSONA]: 'Wren Hollow' }, persona_descriptions: { [PERSONA]: { description, appendices: [] } } };
    fs.writeFileSync(file, JSON.stringify(settings));
}

async function playDraft(server, buildId) {
    const made = await call(server, 'POST', '/drafts', { buildId });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.draft;
}

async function begin(server, draft, extra = {}) {
    const begun = await call(server, 'POST', `/drafts/${draft.id}/begin`, { revision: draft.revision, ...CHARACTER, ...extra });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    return loadCampaign(server.root, begun.data.campaignId);
}

async function setSetup(server, id, patch) {
    const current = storedBuild(server.root, id).build;
    await updateBuild(server.root, id, { revision: current.revision }, build => ({ ...build, setup: { ...build.setup, ...patch } }));
}

test('a build\'s levelling choices and starting level apply at Begin; Setup alone never starts above level 1', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts(), setup: { levels: { enabled: true, startLevel: 3, pace: 'fast' } } });
    const started = await begin(server, await playDraft(server, build.id));
    assert.equal(started.state.levels.pace, 'fast');
    assert.equal(started.state.levels.level, 3);
    const gained = started.log.events.filter(record => record.type === 'level.gained');
    assert.deepEqual(gained.map(record => record.data.reasons[0].kind), ['start', 'start']);
    assert.equal(started.state.levels.heldPerkSlots, 0, 'skipped levels open no perk slot');
    // The form's own choice wins over the build's, and its start level still comes from a build only.
    const chosen = await begin(server, await playDraft(server, build.id), { levels: { pace: 'slow', startLevel: 2 } });
    assert.deepEqual([chosen.state.levels.pace, chosen.state.levels.level], ['slow', 2]);
    // Setup with no build starts at level 1 whatever the body asks.
    const plain = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER, levels: { pace: 'fast', startLevel: 3 } });
    assert.equal(plain.status, 201, JSON.stringify(plain.data));
    await testing.idle();
    assert.deepEqual([loadCampaign(server.root, plain.data.campaignId).state.levels.level, loadCampaign(server.root, plain.data.campaignId).state.levels.pace], [1, 'fast']);
    await setSetup(server, build.id, { levels: { enabled: false, startLevel: 1, pace: 'standard' } });
    const off = await begin(server, await playDraft(server, build.id));
    assert.equal(off.state.levels, undefined);
    assert.ok(!off.log.events.some(record => record.type === 'levels.enabled'));
});

test('a build with a kept sheet starts with that exact sheet; a changed persona drafts again and says so', async t => {
    const server = await startServer(t);
    setPersona(server, 'Wren is a quiet archivist who reads old maps by candlelight.');
    server.model.answers.set(null, () => ({ text: JSON.stringify(SHEET), model: 'mock' }));
    const build = await makeBuild(server, { parts: fixtureParts(), setup: { persona: { id: PERSONA, noteIds: [] } } });
    // The Party tab drafts on the build's play setup, then keeps the sheet in the build.
    const first = await playDraft(server, build.id);
    const sent = await call(server, 'POST', `/drafts/${first.id}/sheet/draft`, { revision: 0, persona: { id: PERSONA, noteIds: [] }, tier: 'alley-cat' });
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    await testing.idle();
    const drafted = (await call(server, 'GET', `/drafts/${first.id}/sheet`)).data;
    assert.equal(drafted.status, 'ready');
    assert.match(drafted.personaHash, /^[0-9a-f]{64}$/);
    await setSetup(server, build.id, { sheet: { personaId: drafted.personaId, personaHash: drafted.personaHash, draftRevision: drafted.revision, sheet: drafted.sheet } });

    // Play: the sheet is there at once, ready, with no model call, and Begin uses it exactly.
    const calls = server.model.requests.length;
    const play = await playDraft(server, build.id);
    const seeded = (await call(server, 'GET', `/drafts/${play.id}/sheet`)).data;
    assert.equal(seeded.status, 'ready');
    assert.equal(seeded.notice, undefined);
    assert.deepEqual(seeded.sheet.attributes, drafted.sheet.attributes);
    const campaign = await begin(server, play, { persona: { id: PERSONA, noteIds: [] }, sheetDraftId: play.id, sheetRevision: seeded.revision });
    assert.equal(server.model.requests.filter(request => String(request.stepNamespace ?? '').startsWith('bk-sheet:')).length, server.model.requests.slice(0, calls).filter(request => String(request.stepNamespace ?? '').startsWith('bk-sheet:')).length, 'no new sheet draft');
    assert.deepEqual(campaign.state.sheet.attributes, drafted.sheet.attributes);
    assert.deepEqual(campaign.state.sheet.perks.map(perk => perk.name), drafted.sheet.perks.map(perk => perk.name));
    assert.deepEqual(campaign.state.sheet.traits.map(trait => trait.name), drafted.sheet.traits.map(trait => trait.name));
    assert.equal(campaign.state.sheetPack.kind, 'persona');

    // The persona changed since: the kept sheet is not used, and the setup says why.
    setPersona(server, 'Wren is now a retired harbour pilot with a bad knee.');
    const changed = await playDraft(server, build.id);
    const view = (await call(server, 'GET', `/drafts/${changed.id}/sheet`)).data;
    assert.equal(view.notice, 'persona-changed');
    assert.equal(view.build, true);
    assert.notEqual(view.status, 'ready');
});

test('an exported build carries its levelling choices and its sheet', () => {
    const build = completeBuild({ seed: SEED });
    build.setup.levels = { enabled: true, startLevel: 2, pace: 'slow' };
    build.setup.sheet = { personaId: PERSONA, personaHash: 'a'.repeat(64), draftRevision: 3, sheet: SHEET };
    const file = exportBuildFile(build);
    assert.deepEqual(file.setup.levels, build.setup.levels);
    assert.deepEqual(file.setup.sheet.sheet.perks, SHEET.perks);
    assert.equal(file.setup.sheet.personaHash, 'a'.repeat(64));
});

test('the older-campaign upgrades are refused on Ironcat, on an ended campaign, during a battle and once taken', async t => {
    const live = { status: 'active', mode: 'exploration', tierId: 'feral', sheet: {} };
    assert.equal(optInRefusal(live, 'sheet'), null);
    assert.equal(optInRefusal(live, 'levels'), null);
    assert.equal(optInRefusal({ ...live, tierId: 'ironcat' }, 'sheet').code, 'ironcat_fixed');
    assert.equal(optInRefusal({ ...live, tierId: 'ironcat' }, 'levels').message, 'Ironcat campaigns keep the rules they began with.');
    assert.equal(optInRefusal({ ...live, status: 'ending' }, 'levels').code, 'campaign_sealed');
    assert.equal(optInRefusal({ ...live, mode: 'battle' }, 'sheet').code, 'in_battle');
    assert.equal(optInRefusal({ ...live, sheetPack: {} }, 'sheet').code, 'already_on');

    const server = await startServer(t);
    const made = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER, tier: 'ironcat', levels: { enabled: false } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await testing.idle();
    const view = (await call(server, 'GET', `/campaigns/${made.data.campaignId}`)).data;
    assert.deepEqual(view.state.optIns, { levels: 'Ironcat campaigns keep the rules they began with.' });
    const refused = await call(server, 'POST', `/campaigns/${made.data.campaignId}/opt-in`, { seq: view.state.seq, requestId: 'r1', kind: 'levels' });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'ironcat_fixed');
    assert.equal(refused.data.message, 'Ironcat campaigns keep the rules they began with.');
});

test('a campaign continued from its save keeps its level and sheet; its marks start again', async t => {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER });
    await testing.idle();
    const id = made.data.campaignId;
    const loaded = loadCampaign(server.root, id);
    let state = commitEvents(server.root, id, loaded.state, [{ type: 'act.completed', turn: loaded.state.turn, data: { act: 1, offers: [{ id: 'hardy', maxHealth: 2, heal: 2 }], settled: true } }], { campaign: loaded.campaign });
    state = commitEvents(server.root, id, state, [{ type: 'milestone.reached', turn: state.turn, data: { kind: 'someone-saved', marks: 1, ref: 'ada', turn: state.turn } }], { campaign: loaded.campaign });
    assert.deepEqual([state.levels.level, state.levels.marks], [2, 1]);
    const saved = await call(server, 'POST', `/campaigns/${id}/save`, { confirm: true, seq: state.seq, requestId: 'save-1' });
    assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.data));
    const loadedSave = await call(server, 'POST', `/campaigns/${id}/load`, { confirm: true, requestId: 'load-1', currentId: id, currentSeq: state.seq });
    assert.ok([200, 201].includes(loadedSave.status), JSON.stringify(loadedSave.data));
    const next = loadCampaign(server.root, loadedSave.data.campaignId).state;
    assert.equal(next.levels.level, 2);
    assert.equal(next.levels.marks, 0);
    assert.deepEqual(next.levels.reasons, []);
    assert.deepEqual(next.sheet.perks, state.sheet.perks);
    assert.equal(next.levels.cap, 5);
});
