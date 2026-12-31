import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { listSavedGmOutfits } from '../src/boxes-and-kitties/art/gm-appearance.js';
import { libraryKey, readLibrary } from '../src/boxes-and-kitties/art/library.js';
import { SCHEMAS } from '../src/endpoints/boxes-and-kitties.js';
import { CORE_FACES, WORKSHOP_FACES, validateSlot } from '../src/boxes-and-kitties/art/store.js';
import {
    assignCampaignArtSlot,
    beginCampaign,
    generateCampaignArtAsset,
    getSettings,
    putSettings,
    readLibraryAsset,
    testing,
    workshopClear,
    workshopControl,
    workshopGenerate,
    workshopJobs,
    workshopLibrary,
    workshopRoster,
    workshopUpload,
} from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot, libraryDir } from '../src/boxes-and-kitties/store/paths.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);

const QIG_READY_SETTINGS = Object.freeze({
    enabled: true,
    provider: 'gptimage',
    gptImageKey: 'test-key',
    gptImageModel: 'gpt-image-1',
    size: '1024x1024',
});

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-workshop-'));
    t.after(() => {
        testing.setQig(null);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

function useRunner(runner) {
    testing.setQig({ settings: QIG_READY_SETTINGS, runner });
}

async function settle(root, campaignId = '') {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
        const { pending } = await workshopJobs(root, { campaignId });
        if (!pending) return;
        await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error('Workshop jobs did not settle.');
}

async function begin(root) {
    const res = await beginCampaign(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Mina', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    return res.body.campaign;
}

test('Workshop faces: 14 in order, Core 6 first, per-expression character slots', () => {
    assert.equal(WORKSHOP_FACES.length, 14);
    assert.deepEqual(CORE_FACES, ['neutral', 'pleased', 'worried', 'grim', 'smug', 'shocked']);
    assert.deepEqual(WORKSHOP_FACES.slice(-2), ['combat-ready', 'combat-struck']);
    assert.equal(validateSlot('cast:c-1:pleased').face, 'pleased');
    assert.equal(validateSlot('cast:c-1').face, 'neutral');
    assert.equal(validateSlot('pc:combat-struck').slot, 'pc:combat-struck');
    assert.throws(() => validateSlot('cast:c-1:neutral'));
    assert.throws(() => validateSlot('party:p-1:dancing'));
});

test('saved GM outfits are read from the stored items map', () => {
    const outfit = { groupId: 'grp-1', gmId: 'beau', genre: 'noir', expression: 'neutral', wearing: 'a trench coat' };
    const saved = listSavedGmOutfits({
        assetsManifest: { schema: 'bk-assets/1', items: { 'qig-aaaa': { kind: 'sprite', outfitGroup: outfit, createdAt: '2026-12-16T00:00:00Z' } } },
        gmIdentity: 'beau',
        genreKey: 'noir',
        campaignId: 'abcdefghijabcdefghij',
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].groupId, 'grp-1');
});

test('the Library roster lists Game Masters and generates, uploads and clears Library faces without a campaign', async t => {
    const root = makeAccount(t);
    const prompts = [];
    useRunner(async ({ prompt }) => {
        prompts.push(prompt);
        return { bytes: PNG };
    });

    const roster = await workshopRoster(root, {});
    const gms = roster.groups.find(group => group.id === 'gms');
    assert.ok(gms, 'Game Masters group is listed');
    const bella = gms.people.find(person => person.lib?.owner === 'bella');
    assert.ok(bella, 'house GM Bella is listed');
    assert.equal(bella.have, 0);
    assert.ok(Object.keys(bella.defaults ?? {}).length > 0, 'house GMs show their default art');

    const queued = await workshopGenerate(root, { target: { ...bella.lib, name: 'Bella' }, expressions: ['pleased', 'neutral'] });
    assert.equal(queued.accepted, true);
    assert.deepEqual(queued.jobs.map(job => job.expression), ['neutral', 'pleased']);
    await settle(root);
    assert.equal(prompts.length, 2);

    const set = readLibrary(featureRoot(root)).sets[libraryKey('gm', 'bella')];
    assert.deepEqual(Object.keys(set.faces).sort(), ['neutral', 'pleased']);
    const picture = await readLibraryAsset(root, set.faces.neutral.assetId);
    assert.equal(picture.mime, 'image/webp');
    assert.ok(picture.bytes.length > 0);

    const upload = await workshopUpload(root, {
        target: { kind: 'character', owner: 'mina.png', name: 'Mina' },
        expression: 'grim',
        data: `data:image/png;base64,${PNG.toString('base64')}`,
    });
    assert.equal(upload.face, 'grim');

    await workshopClear(root, { target: { ...bella.lib }, expression: 'pleased' });
    const after = (await workshopRoster(root, {})).groups.find(group => group.id === 'gms').people.find(person => person.lib?.owner === 'bella');
    assert.equal(after.have, 1);
});

test('Library jobs pause, resume and retry failed faces', async t => {
    const root = makeAccount(t);
    let failOnce = true;
    useRunner(async () => {
        if (failOnce) {
            failOnce = false;
            const error = new Error('Provider said no (HTTP 429).');
            error.status = 429;
            throw error;
        }
        return { bytes: PNG };
    });
    const target = { kind: 'foe', owner: 'gutter rat', name: 'Gutter Rat' };
    const queued = await workshopGenerate(root, { target, expressions: ['neutral'] });
    await settle(root);
    let list = (await workshopJobs(root, {})).jobs;
    assert.equal(list.find(job => job.groupId === queued.groupId).status, 'failed');
    assert.match(list.find(job => job.groupId === queued.groupId).error, /HTTP 429/);

    await workshopControl(root, { groupId: queued.groupId, action: 'retry' });
    await settle(root);
    list = (await workshopJobs(root, {})).jobs.filter(job => job.groupId === queued.groupId);
    assert.ok(list.some(job => job.status === 'done'));
    assert.ok(readLibrary(featureRoot(root)).sets[libraryKey('foe', 'gutter rat')].faces.neutral);
});

test('Begin copies the Library set into the campaign, campaign sprites auto-save back and Use this set overrides', async t => {
    const root = makeAccount(t);
    useRunner(async () => ({ bytes: PNG }));

    const first = await begin(root);
    const gmId = loadCampaign(featureRoot(root), first.id).campaign.frozen.gm.id;
    await workshopGenerate(root, { target: { kind: 'gm', owner: gmId, name: 'GM' }, expressions: ['neutral', 'smug'] });
    await settle(root);

    const second = await begin(root);
    const state = loadCampaign(featureRoot(root), second.id).state;
    assert.equal(state.assets['gm:neutral']?.source, 'library', 'Begin copies the Library GM set');
    assert.equal(state.assets['gm:smug']?.source, 'library');

    const roster = await workshopRoster(root, { campaignId: second.id });
    assert.equal(roster.groups[0].scope, 'campaign');
    const gmRow = roster.groups.flatMap(group => group.people).find(person => person.base === 'gm');
    assert.ok(gmRow, 'the campaign GM has one row');

    await workshopGenerate(root, { campaignId: second.id, target: gmRow, expressions: ['worried'] });
    await settle(root, second.id);
    const fresh = loadCampaign(featureRoot(root), second.id).state;
    assert.equal(fresh.assets['gm:worried']?.source, 'qig');
    const librarySet = readLibrary(featureRoot(root)).sets[libraryKey('gm', gmId)];
    assert.ok(librarySet.faces.worried, 'new cast sprites also land in the Library');

    await workshopLibrary(root, { campaignId: first.id, target: gmRow, action: 'use' });
    const used = loadCampaign(featureRoot(root), first.id).state;
    assert.equal(used.assets['gm:worried']?.source, 'library', 'Use this set copies the Library faces into an older campaign');
});

const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

/** A runner whose calls wait while the gate is closed. */
function gatedRunner(onCall = () => {}) {
    let open = Promise.resolve();
    let release = () => {};
    const calls = [];
    const runner = async args => {
        calls.push(args);
        onCall(args, calls.length);
        await open;
        return { bytes: PNG };
    };
    return {
        calls,
        runner,
        close() { open = new Promise(resolve => { release = resolve; }); },
        open() { release(); },
    };
}

async function waitFor(check) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Condition was not met in time.');
}

const rowOf = async (root, campaignId, base) => (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === base);

test('P0-04: a late Library drawing never replaces a newer upload or a clear, even of an empty face', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    useRunner(gate.runner);
    const target = { kind: 'character', owner: 'mina.png', name: 'Mina' };
    gate.close();
    await workshopGenerate(root, { target, expressions: ['grim', 'smug'] });
    await waitFor(() => gate.calls.length === 1);

    const uploaded = await workshopUpload(root, { target, expression: 'grim', data: DATA_URL });
    await workshopClear(root, { target, expression: 'smug' });
    gate.open();
    await settle(root);

    assert.equal(gate.calls.length, 1, 'the cleared face is never drawn');
    const set = readLibrary(featureRoot(root)).sets[libraryKey('character', 'mina.png')];
    assert.equal(set.faces.grim.assetId, uploaded.assetId, 'the upload survives the late drawing');
    assert.equal(set.faces.grim.source, 'upload');
    assert.equal(set.faces.smug, undefined, 'the cleared face stays empty');
    assert.ok((await readLibraryAsset(root, uploaded.assetId)).bytes.length > 0, 'the uploaded object is not deleted');
    const list = (await workshopJobs(root, {})).jobs;
    assert.deepEqual(list.map(job => job.status).sort(), ['superseded', 'superseded']);
});

test('P0-04: a late campaign drawing never replaces a newer upload or clear, and never reaches the Library', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    useRunner(gate.runner);
    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    gate.close();
    await workshopGenerate(root, { campaignId: campaign.id, target: gm, expressions: ['neutral', 'grim'] });
    await waitFor(() => gate.calls.length === 1);
    const uploaded = await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: 'neutral', data: DATA_URL });
    await workshopClear(root, { campaignId: campaign.id, target: gm, expression: 'grim' });
    gate.open();
    await settle(root, campaign.id);

    const state = loadCampaign(featureRoot(root), campaign.id).state;
    assert.equal(state.assets['gm:neutral'].assetId, uploaded.asset.id, 'the upload stays assigned');
    assert.ok(!state.assets['gm:grim'], 'the cleared face stays empty');
    assert.equal(gate.calls.length, 1, 'the cleared face is not drawn');
    const libraryFace = readLibrary(featureRoot(root)).sets[libraryKey('gm', gm.lib.owner)].faces.neutral;
    assert.equal(libraryFace.source, 'upload', 'the late drawing does not replace the Library copy of the upload');
    const statuses = (await workshopJobs(root, { campaignId: campaign.id })).jobs.filter(job => job.person === 'gm').map(job => job.status);
    assert.ok(statuses.every(status => status === 'superseded'), statuses.join());
});

test('P1-47: Library rows opened inside a campaign stay Library requests', async t => {
    const root = makeAccount(t);
    useRunner(async () => ({ bytes: PNG }));
    const campaign = await begin(root);
    const roster = await workshopRoster(root, { campaignId: campaign.id });
    const row = roster.groups.find(group => group.id === 'gms' && group.scope === 'library').people.find(person => person.lib.owner === 'bella');
    // The editor sends the row's own fields plus its campaign ID, which a Library row must not use.
    const bella = { ...row.lib, name: row.name, base: row.base, lib: row.lib, autoSave: row.autoSave };
    const queued = await workshopGenerate(root, { campaignId: campaign.id, target: bella, expressions: ['neutral'] });
    assert.match(queued.groupId, /^bklib_/);
    await settle(root, campaign.id);
    await workshopUpload(root, { campaignId: campaign.id, target: bella, expression: 'grim', data: DATA_URL });
    await workshopClear(root, { campaignId: campaign.id, target: bella, expression: 'neutral' });
    const set = readLibrary(featureRoot(root)).sets[libraryKey('gm', 'bella')];
    assert.deepEqual(Object.keys(set.faces), ['grim']);
    assert.ok(!loadCampaign(featureRoot(root), campaign.id).state.assets?.['gm:grim'], 'the campaign copy is untouched');
});

test('P1-49: the roster returns each face\'s saved framing', async t => {
    const root = makeAccount(t);
    useRunner(async () => ({ bytes: PNG }));
    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    const one = await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: 'grim', data: DATA_URL });
    const two = await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: 'smug', data: DATA_URL });
    await assignCampaignArtSlot(root, campaign.id, { slot: 'gm:grim', assetId: one.asset.id, focal: { x: 1, y: 70 } });
    await assignCampaignArtSlot(root, campaign.id, { slot: 'gm:smug', assetId: two.asset.id, focal: { x: 64, y: 2 } });
    const faces = (await rowOf(root, campaign.id, 'gm')).faces;
    assert.deepEqual([faces.grim.assetId, faces.grim.x, faces.grim.y], [one.asset.id, 1, 70]);
    assert.deepEqual([faces.smug.x, faces.smug.y], [64, 2]);
});

test('campaign Workshop shows already-spoken implicit speakers and keeps unmet register entries hidden', async t => {
    const root = makeAccount(t);
    const calls = [];
    useRunner(async args => { calls.push(args); return { bytes: PNG }; });
    const campaign = await begin(root);
    const loaded = loadCampaign(featureRoot(root), campaign.id);
    const authored = readWorld(loaded.dir).sealed.cast.find(person => person.name === 'Seren Ashbough');
    commitEvents(featureRoot(root), campaign.id, loaded.state, [
        { type: 'npc.introduced', turn: loaded.state.turn, data: { id: 'npc-chephren', name: 'Npc-Chephren', implicit: true } },
        { type: 'npc.introduced', turn: loaded.state.turn, data: { id: 'npc-seren-ashbough', name: 'Npc-Seren Ashbough', implicit: true } },
        { type: 'effects.applied', turn: loaded.state.turn, data: { effects: [{ type: 'npc.disposition', npc: authored.id, value: 1 }] } },
        { type: 'npc.introduced', turn: loaded.state.turn, data: { id: 'unmet', name: 'Unmet Stranger' } },
    ], { campaign: loaded.campaign });

    const before = await rowOf(root, campaign.id, 'cast:npc-chephren');
    assert.ok(before, 'an implicit speaker appears in the campaign cast');
    assert.equal(before.name, 'Chephren');
    assert.equal(before.earlierEntry, false);
    assert.equal(before.have, 0);
    assert.equal(before.autoSave, false);
    assert.equal(await rowOf(root, campaign.id, 'cast:unmet'), undefined, 'an unmet register entry stays hidden');
    let state = loadCampaign(featureRoot(root), campaign.id).state;
    assert.ok(!state.met.includes('npc-chephren'), 'opening Workshop does not change met');
    assert.equal((await workshopJobs(root, { campaignId: campaign.id })).pending, 0);
    assert.equal(calls.length, 0, 'opening Workshop starts no drawings');

    const target = { base: 'cast:npc-chephren', name: 'Npc-Chephren', autoSave: false };
    const neutral = await workshopUpload(root, { campaignId: campaign.id, target, expression: 'neutral', data: DATA_URL });
    const smug = await workshopUpload(root, { campaignId: campaign.id, target, expression: 'smug', data: DATA_URL });
    const after = await rowOf(root, campaign.id, 'cast:npc-chephren');
    assert.equal(after.name, 'Chephren');
    assert.equal(after.have, 2, 'saved campaign faces are shown on the implicit speaker row');
    assert.equal(after.faces.neutral.assetId, neutral.asset.id);
    assert.equal(after.faces.smug.assetId, smug.asset.id);
    const original = await rowOf(root, campaign.id, `cast:${authored.id}`);
    const duplicate = await rowOf(root, campaign.id, 'cast:npc-seren-ashbough');
    assert.equal(original.name, 'Seren Ashbough');
    assert.equal(duplicate.name, 'Seren Ashbough');
    assert.ok(!original.earlierEntry);
    assert.equal(duplicate.earlierEntry, true, 'the old row is distinguished without changing its name');
    assert.notEqual(duplicate.lib.owner, original.lib.owner, 'the old row keeps its separate Library set');
    const originalPic = await workshopUpload(root, { campaignId: campaign.id, target: original, expression: 'neutral', data: DATA_URL });
    const duplicatePic = await workshopUpload(root, { campaignId: campaign.id, target: duplicate, expression: 'smug', data: DATA_URL });
    assert.equal((await rowOf(root, campaign.id, original.base)).faces.neutral.assetId, originalPic.asset.id);
    assert.equal((await rowOf(root, campaign.id, duplicate.base)).faces.smug.assetId, duplicatePic.asset.id);
    state = loadCampaign(featureRoot(root), campaign.id).state;
    assert.ok(!state.met.includes('npc-chephren'), 'saving sprites does not change met');
    assert.equal(state.register.people['npc-chephren'].name, 'Npc-Chephren', 'the stored identity stays untouched');
    assert.equal(state.register.people['npc-seren-ashbough'].name, 'Npc-Seren Ashbough');
    assert.equal(calls.length, 0, 'saved sprites start no drawings');
});

test('campaign Workshop shows a known speaker from saved dialogue without marking them met', async t => {
    const root = makeAccount(t);
    const campaign = await begin(root);
    const account = featureRoot(root);
    const loaded = loadCampaign(account, campaign.id);
    const unseenCast = readWorld(loaded.dir).sealed.cast.filter(entry => !loaded.state.met.includes(entry.id));
    const [speaker, unseen] = unseenCast;
    assert.ok(speaker && unseen, 'the world contains at least two unmet characters');
    const base = `cast:${speaker.id}`;
    assert.equal(await rowOf(root, campaign.id, base), undefined);
    const oldFace = await workshopUpload(root, { campaignId: campaign.id, target: { base, name: speaker.name }, expression: 'neutral', data: DATA_URL });
    const withArt = loadCampaign(account, campaign.id).state;
    assert.equal(await rowOf(root, campaign.id, base), undefined, 'assigned art alone reveals nobody');
    commitEvents(account, campaign.id, withArt, [{
        type: 'opening.narrated', turn: withArt.turn, data: { source: 'model', lines: [
            { tag: 'say', speaker: speaker.id, speakerName: speaker.name, text: 'Keep the lantern high.' },
            { tag: 'narrate', speaker: unseen.id, text: `${unseen.name} is far away.` },
        ] },
    }], { campaign: loaded.campaign });
    const before = loadCampaign(account, campaign.id).state;
    const row = await rowOf(root, campaign.id, base);
    assert.equal(row.name, speaker.name);
    assert.equal(row.role, '', 'a saved speech line does not reveal the hidden role');
    assert.equal(row.faces.neutral.assetId, oldFace.asset.id);
    assert.equal(await rowOf(root, campaign.id, `cast:${unseen.id}`), undefined);
    const newFace = await workshopUpload(root, { campaignId: campaign.id, target: row, expression: 'smug', data: DATA_URL });
    assert.equal((await rowOf(root, campaign.id, base)).faces.smug.assetId, newFace.asset.id);
    const after = loadCampaign(account, campaign.id).state;
    assert.deepEqual(after.met, before.met);
    assert.deepEqual(after.npcs, before.npcs);
    assert.deepEqual(after.kamige?.bonds, before.kamige?.bonds);
});

test('P1-50: Use this set refuses missing pictures, applies the rest in one batch and reports unchanged faces', async t => {
    const root = makeAccount(t);
    useRunner(async () => ({ bytes: PNG }));
    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    const target = { kind: 'gm', owner: gm.lib.owner, name: 'GM' };
    await workshopGenerate(root, { target, expressions: ['pleased', 'worried'] });
    await settle(root);
    const set = readLibrary(featureRoot(root)).sets[libraryKey('gm', gm.lib.owner)];
    const before = loadCampaign(featureRoot(root), campaign.id).state;
    fs.renameSync(path.join(libraryDir(featureRoot(root)), 'objects', `${set.faces.worried.assetId}.webp`), path.join(libraryDir(featureRoot(root)), 'held.webp'));
    await assert.rejects(workshopLibrary(root, { campaignId: campaign.id, target: gm, action: 'use' }), error => error.code === 'library_incomplete');
    const unchangedState = loadCampaign(featureRoot(root), campaign.id).state;
    assert.equal(unchangedState.seq, before.seq, 'nothing is assigned when a requested face is unavailable');
    assert.ok(!unchangedState.assets?.['gm:pleased']);

    fs.renameSync(path.join(libraryDir(featureRoot(root)), 'held.webp'), path.join(libraryDir(featureRoot(root)), 'objects', `${set.faces.worried.assetId}.webp`));
    const used = await workshopLibrary(root, { campaignId: campaign.id, target: gm, action: 'use' });
    assert.equal(used.copied, 2);
    const after = loadCampaign(featureRoot(root), campaign.id).state;
    assert.equal(after.seq, unchangedState.seq + 1, 'both faces land in one committed batch');
    const again = await workshopLibrary(root, { campaignId: campaign.id, target: gm, action: 'use' });
    assert.deepEqual([again.copied, again.unchanged], [0, 2]);
    assert.match(again.message, /Copied 0 expressions, 2 already matched/);

    const saved = await workshopLibrary(root, { campaignId: campaign.id, target: { ...gm, lib: { kind: 'foe', owner: 'gm twin' } }, action: 'save' });
    assert.equal(saved.copied, 2);
    assert.deepEqual(Object.keys(readLibrary(featureRoot(root)).sets[libraryKey('foe', 'gm twin')].faces).sort(), ['pleased', 'worried']);
});

test('P1-51, P1-52: person controls cover every batch and standalone drawings can only be cancelled', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    useRunner(gate.runner);
    const target = { kind: 'foe', owner: 'gutter rat', name: 'Gutter Rat' };
    const person = libraryKey('foe', 'gutter rat');
    gate.close();
    const first = await workshopGenerate(root, { target, expressions: ['pleased'] });
    const second = await workshopGenerate(root, { target, expressions: ['grim'] });
    assert.notEqual(first.groupId, second.groupId);
    await waitFor(() => gate.calls.length === 1);
    await workshopControl(root, { person, action: 'pause' });
    let list = (await workshopJobs(root, {})).jobs;
    assert.ok(list.every(job => job.paused), 'the drawing face and the queued batch both show as paused');
    await workshopControl(root, { person, action: 'cancel' });
    gate.open();
    await settle(root);
    list = (await workshopJobs(root, {})).jobs;
    assert.deepEqual(list.map(job => job.status), ['cancelled', 'cancelled']);
    assert.ok(SCHEMAS.workshop({ person, action: 'cancel', campaignId: null }));
});

test('P1-51: the jobs list shows the latest attempt per face, so a redrawn face is not still failed', async t => {
    const root = makeAccount(t);
    let fail = true;
    useRunner(async () => {
        if (fail) {
            fail = false;
            throw new Error('Provider said no.');
        }
        return { bytes: PNG };
    });
    const target = { kind: 'foe', owner: 'moth', name: 'Moth' };
    await workshopGenerate(root, { target, expressions: ['grim'] });
    await settle(root);
    await workshopGenerate(root, { target, expressions: ['grim'] });
    await settle(root);
    const list = (await workshopJobs(root, {})).jobs;
    assert.deepEqual(list.map(job => job.status), ['done']);
});

test('P1-55: a failed base blocks its anchored expressions in both scopes, and Retry draws the base first', async t => {
    const root = makeAccount(t);
    let failBase = true;
    const slots = [];
    useRunner(async ({ slot, prompt }) => {
        slots.push(slot || prompt.slice(0, 0));
        if (failBase && (slot === 'gm:neutral' || (!slot && slots.length === 1))) {
            throw new Error('Base refused.');
        }
        return { bytes: PNG };
    });
    const target = { kind: 'foe', owner: 'crow', name: 'Crow' };
    await workshopGenerate(root, { target, expressions: ['neutral', 'pleased'] });
    await settle(root);
    let list = (await workshopJobs(root, {})).jobs;
    assert.equal(slots.length, 1, 'no unanchored expression is drawn');
    assert.match(list.find(job => job.expression === 'pleased').error, /base picture did not finish/);

    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    slots.length = 0;
    await workshopGenerate(root, { campaignId: campaign.id, target: gm, expressions: ['neutral', 'pleased', 'worried'] });
    await settle(root, campaign.id);
    assert.deepEqual(slots, ['gm:neutral']);
    list = (await workshopJobs(root, { campaignId: campaign.id })).jobs.filter(job => job.person === 'gm');
    assert.deepEqual(list.map(job => job.status), ['failed', 'failed', 'failed']);

    failBase = false;
    await workshopControl(root, { campaignId: campaign.id, person: 'gm', action: 'retry' });
    await settle(root, campaign.id);
    assert.equal(slots[1], 'gm:neutral', 'the base is redrawn before its expressions');
    assert.deepEqual(slots.slice(2).sort(), ['gm:pleased', 'gm:worried']);
    const state = loadCampaign(featureRoot(root), campaign.id).state;
    assert.ok(['gm:neutral', 'gm:pleased', 'gm:worried'].every(slot => state.assets[slot]?.source === 'qig'));
});

test('P1-56: a failed Library copy keeps the drawing, reports the job unfinished and Retry saves without redrawing', async t => {
    const root = makeAccount(t);
    let calls = 0;
    useRunner(async () => {
        calls += 1;
        return { bytes: PNG };
    });
    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    const objects = path.join(libraryDir(featureRoot(root)), 'objects');
    fs.rmSync(objects, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(objects), { recursive: true });
    fs.writeFileSync(objects, 'blocked');
    await workshopGenerate(root, { campaignId: campaign.id, target: gm, expressions: ['smug'] });
    await settle(root, campaign.id);
    let job = (await workshopJobs(root, { campaignId: campaign.id })).jobs.find(item => item.expression === 'smug');
    assert.equal(job.status, 'failed');
    assert.ok(job.assetId, 'the drawn picture is kept');
    assert.match(job.error, /not in your Library/);
    assert.equal(loadCampaign(featureRoot(root), campaign.id).state.assets['gm:smug'].assetId, job.assetId);

    fs.rmSync(objects, { force: true });
    await workshopControl(root, { campaignId: campaign.id, person: 'gm', action: 'retry' });
    await settle(root, campaign.id);
    job = (await workshopJobs(root, { campaignId: campaign.id })).jobs.find(item => item.expression === 'smug');
    assert.equal(job.status, 'done');
    assert.equal(calls, 1, 'Retry does not call the image provider again');
    assert.ok(readLibrary(featureRoot(root)).sets[libraryKey('gm', gm.lib.owner)].faces.smug);
});

test('P1-57: Library drawings keep the global art instructions beside any local cues', async t => {
    const root = makeAccount(t);
    const prompts = [];
    useRunner(async ({ prompt }) => {
        prompts.push(prompt);
        return { bytes: PNG };
    });
    const { revision } = await getSettings(root);
    await putSettings(root, { revision, patch: { artInstructions: 'Ink wash on rough paper' } });
    const target = { kind: 'foe', owner: 'heron', name: 'Heron' };
    await workshopGenerate(root, { target, expressions: ['neutral'] });
    await workshopGenerate(root, { target, expressions: ['grim'], details: 'A torn red scarf' });
    await settle(root);
    assert.match(prompts[0], /Ink wash on rough paper/);
    assert.match(prompts[1], /A torn red scarf/);
    assert.match(prompts[1], /Ink wash on rough paper/);
});

test('P1-52: a drawing outside any batch is listed for its person and can be cancelled, not paused', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    useRunner(gate.runner);
    const campaign = await begin(root);
    gate.close();
    const queued = await generateCampaignArtAsset(root, campaign.id, { kind: 'sprite', slot: 'gm:neutral', backgroundJob: true });
    assert.equal(queued.groupId, null);
    await waitFor(() => gate.calls.length === 1);
    const paused = await workshopControl(root, { campaignId: campaign.id, person: 'gm', action: 'pause' });
    assert.equal(paused.count, 0, 'there is no batch to pause');
    const cancelled = await workshopControl(root, { campaignId: campaign.id, person: 'gm', action: 'cancel' });
    assert.equal(cancelled.count, 1);
    gate.open();
    await settle(root, campaign.id);
    const job = (await workshopJobs(root, { campaignId: campaign.id })).jobs.find(item => item.jobId === queued.jobId);
    assert.equal(job.status, 'cancelled');
    assert.ok(!loadCampaign(featureRoot(root), campaign.id).state.assets?.['gm:neutral']);
});

test('BK14: requesting pleased without neutral draws only pleased, with no unrequested neutral', async t => {
    const root = makeAccount(t);
    const seen = [];
    useRunner(async ({ prompt, slot }) => {
        seen.push({ prompt, slot });
        return { bytes: PNG };
    });
    const target = { kind: 'foe', owner: 'lynx', name: 'Lynx' };
    await workshopGenerate(root, { target, expressions: ['pleased'] });
    await settle(root);
    const list = (await workshopJobs(root, {})).jobs;
    assert.deepEqual(list.map(job => job.expression), ['pleased']);
    assert.equal(seen.length, 1);
    const faces = Object.keys(readLibrary(featureRoot(root)).sets[libraryKey('foe', 'lynx')].faces);
    assert.deepEqual(faces, ['pleased']);
});
