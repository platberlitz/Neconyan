import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { listSavedGmOutfits } from '../src/boxes-and-kitties/art/gm-appearance.js';
import { libraryKey, readLibrary } from '../src/boxes-and-kitties/art/library.js';
import { CORE_FACES, WORKSHOP_FACES, validateSlot } from '../src/boxes-and-kitties/art/store.js';
import {
    beginCampaign,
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
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);

const QIG_READY_SETTINGS = Object.freeze({
    enabled: true,
    provider: 'gptimage',
    gptImageApiKey: 'test-key',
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
