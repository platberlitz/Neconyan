import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { libraryKey, personaNoteOutfit, readLibrary } from '../src/boxes-and-kitties/art/library.js';
import { readAssetManifest } from '../src/boxes-and-kitties/art/store.js';
import {
    beginCampaign,
    readLibraryAsset,
    testing,
    workshopClear,
    workshopGenerate,
    workshopJobs,
    workshopRoster,
    workshopUpload,
} from '../src/boxes-and-kitties/service.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);
const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;
const QIG_READY_SETTINGS = Object.freeze({ enabled: true, provider: 'gptimage', gptImageKey: 'test-key', gptImageModel: 'gpt-image-1', size: '1024x1024' });

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-ws-clear-'));
    t.after(() => {
        testing.setQig(null);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

/** A runner whose calls wait while the gate is closed. */
function gatedRunner() {
    let open = Promise.resolve();
    let release = () => {};
    const calls = [];
    return {
        calls,
        runner: async args => {
            calls.push(args);
            await open;
            return { bytes: PNG };
        },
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

async function settle(root, campaignId = '') {
    await waitFor(async () => !(await workshopJobs(root, { campaignId })).pending);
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

const facesOf = (root, key) => Object.keys(readLibrary(featureRoot(root)).sets[key]?.faces ?? {}).sort();
const rowOf = async (root, campaignId, base) => (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === base);

test('Clear several Library faces touches only that person and that sprite set', async t => {
    const root = makeAccount(t);
    testing.setQig({ settings: QIG_READY_SETTINGS, runner: async () => ({ bytes: PNG }) });
    const wren = { kind: 'persona', owner: 'wren.png', name: 'Wren' };
    const catboy = { ...wren, noteId: 'catboy', noteName: 'Catboy' };
    const mina = { kind: 'character', owner: 'mina.png', name: 'Mina' };
    for (const face of ['neutral', 'grim', 'smug']) {
        await workshopUpload(root, { target: wren, expression: face, data: DATA_URL });
        await workshopUpload(root, { target: catboy, expression: face, data: DATA_URL });
        await workshopUpload(root, { target: mina, expression: face, data: DATA_URL });
    }
    const noteKey = libraryKey('persona', 'wren.png', personaNoteOutfit('wren.png', 'catboy'));
    const kept = readLibrary(featureRoot(root)).sets[libraryKey('persona', 'wren.png')].faces.grim.assetId;

    const res = await workshopClear(root, { target: catboy, expressions: ['neutral', 'grim', 'shocked'] });
    assert.deepEqual([res.ok, res.cleared, res.failed], [true, ['neutral', 'grim', 'shocked'], []]);
    assert.equal(res.key, noteKey);
    assert.deepEqual(facesOf(root, noteKey), ['smug'], 'only the chosen faces of the note set are gone');
    assert.deepEqual(facesOf(root, libraryKey('persona', 'wren.png')), ['grim', 'neutral', 'smug'], 'the Default set is untouched');
    assert.deepEqual(facesOf(root, libraryKey('character', 'mina.png')), ['grim', 'neutral', 'smug'], 'other people are untouched');
    assert.ok((await readLibraryAsset(root, kept)).bytes.length > 0, 'the Default picture of the same face still loads');

    const single = await workshopClear(root, { target: wren, expression: 'smug' });
    assert.deepEqual(single.cleared, ['smug'], 'one face still clears through the old field');
    assert.deepEqual(facesOf(root, libraryKey('persona', 'wren.png')), ['grim', 'neutral']);
    await assert.rejects(workshopClear(root, { target: wren, expressions: ['dancing'] }), error => error.code === 'bad_faces');
});

test('Clear several Library faces supersedes their pending drawings and leaves other drawings running', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    testing.setQig({ settings: QIG_READY_SETTINGS, runner: gate.runner });
    const mina = { kind: 'character', owner: 'mina.png', name: 'Mina' };
    gate.close();
    await workshopGenerate(root, { target: mina, expressions: ['neutral', 'grim', 'smug'] });
    await waitFor(() => gate.calls.length === 1);

    const res = await workshopClear(root, { target: mina, expressions: ['grim', 'smug'] });
    assert.deepEqual(res.cleared, ['grim', 'smug']);
    gate.open();
    await settle(root);
    assert.equal(gate.calls.length, 1, 'no cleared face is drawn afterwards');
    assert.deepEqual(facesOf(root, libraryKey('character', 'mina.png')), ['neutral'], 'the drawing that was not cleared still lands');
    const statuses = Object.fromEntries((await workshopJobs(root, {})).jobs.map(job => [job.expression, job.status]));
    assert.deepEqual(statuses, { neutral: 'done', grim: 'superseded', smug: 'superseded' });
});

test('Clear several campaign faces unassigns only that person in that campaign and keeps built-in art and the Library', async t => {
    const root = makeAccount(t);
    const gate = gatedRunner();
    testing.setQig({ settings: QIG_READY_SETTINGS, runner: gate.runner });
    const campaign = await begin(root);
    const other = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    const defaults = Object.keys(gm.defaults ?? {}).sort();
    const uploads = {};
    for (const face of ['neutral', 'grim', 'smug']) {
        uploads[face] = (await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: face, data: DATA_URL })).asset.id;
        await workshopUpload(root, { campaignId: other.id, target: await rowOf(root, other.id, 'gm'), expression: face, data: DATA_URL });
    }
    const libraryBefore = facesOf(root, libraryKey('gm', gm.lib.owner));

    gate.close();
    await workshopGenerate(root, { campaignId: campaign.id, target: gm, expressions: ['pleased', 'worried'] });
    await waitFor(() => gate.calls.length === 1);
    const res = await workshopClear(root, { campaignId: campaign.id, target: gm, expressions: ['neutral', 'grim', 'worried'] });
    assert.deepEqual([res.ok, res.cleared, res.failed], [true, ['neutral', 'grim', 'worried'], []]);
    gate.open();
    await settle(root, campaign.id);

    const { dir, state } = loadCampaign(featureRoot(root), campaign.id);
    assert.ok(!state.assets['gm:neutral'] && !state.assets['gm:grim'] && !state.assets['gm:worried'], 'cleared faces fall back');
    assert.equal(state.assets['gm:smug'].assetId, uploads.smug, 'a face that was not chosen stays');
    assert.ok(state.assets['gm:pleased'], 'the drawing that was not cleared still lands');
    assert.ok(readAssetManifest(dir).items[uploads.neutral], 'the cleared picture is kept, only unassigned');
    const otherState = loadCampaign(featureRoot(root), other.id).state;
    assert.ok(otherState.assets['gm:neutral'] && otherState.assets['gm:grim'], 'another campaign keeps its faces');
    assert.deepEqual(facesOf(root, libraryKey('gm', gm.lib.owner)).filter(face => libraryBefore.includes(face)), libraryBefore, 'the Library set is untouched');
    assert.deepEqual(Object.keys((await rowOf(root, campaign.id, 'gm')).defaults ?? {}).sort(), defaults, 'built-in art stays available');
});

test('opening the Workshop list never creates a second Boxes & Kitties folder inside the first', async t => {
    const root = makeAccount(t);
    await workshopRoster(root, {});
    assert.equal(fs.existsSync(path.join(featureRoot(root), 'boxes-and-kitties')), false);
});
