// A campaign saved by Part 1 (staging ce8b08def) opened by today's app (plan
// 8.9 and 9.9). The fixture folder was written by ce8b08def's own code: the
// service began The Lantern Below (Alley Cat, short, Pip the scout) with every
// random byte drawn from a fixed counter and played six steps without a model;
// the campaign folder and the register were then copied as they were on disk.
// Today's app must load it and replay its log to the saved state byte for byte,
// with no sheet and no levelling; declining both upgrades leaves every file as
// it was; 'Add traits, perks and weaknesses' adds exactly what 8.9 lists and
// 'Turn on levelling' exactly what 9.9 lists, and nothing else changes.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getCampaign, optIn, testing } from '../src/boxes-and-kitties/service.js';
import { canonicalJson } from '../src/boxes-and-kitties/rules/canonical.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { writeState } from '../src/boxes-and-kitties/store/state.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/boxes-and-kitties/part1-campaign/', import.meta.url));
const ID = 'rte5t2gvacofmrmp4t5h';
// What a save replays and keeps track of; these move with every committed event.
const BOOKKEEPING = new Set(['seq', 'headHash', 'eventCount']);

function account(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-part1-migration-'));
    const accountRoot = path.join(base, 'default-user');
    fs.cpSync(FIXTURE, featureRoot(accountRoot), { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot), dir: path.join(featureRoot(accountRoot), 'campaigns', ID) };
}

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const files = dir => Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, digest(path.join(dir, name))]));

// Every path where two states differ, as 'a.b.c'.
function changedPaths(before, after, prefix = '') {
    if (canonicalJson(before) === canonicalJson(after)) return [];
    const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!isObject(before) || !isObject(after)) return [prefix];
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        .flatMap(key => changedPaths(before[key], after[key], prefix ? `${prefix}.${key}` : key));
}

test('a Part 1 campaign loads and replays to its saved state byte for byte, with no sheet and no levelling', async t => {
    const { accountRoot, root, dir } = account(t);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(saved.sheetPack, undefined);
    assert.equal(saved.levels, undefined);
    assert.equal(saved.sheet.traits, undefined);
    const loaded = loadCampaign(root, ID, { repair: false });
    assert.equal(canonicalJson(reduceAll(loaded.log.events)), canonicalJson(saved), 'the log replays to exactly the saved state');
    // Written by today's own state writer, the replayed state is the saved file, byte for byte.
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-part1-replay-'));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    writeState(scratch, reduceAll(loaded.log.events));
    assert.ok(fs.readFileSync(path.join(scratch, 'state.json')).equals(fs.readFileSync(path.join(dir, 'state.json'))));
    assert.equal(canonicalJson(loaded.state), canonicalJson(saved));
    const view = await getCampaign(accountRoot, ID);
    assert.equal(view.state.levels, undefined);
    assert.equal(view.state.sheet.traits, undefined);
    assert.deepEqual(view.state.optIns, { sheet: null, levels: null }, 'both upgrades are offered, neither is taken');
});

test('declining both upgrades leaves every file of the campaign exactly as it was', async t => {
    const { accountRoot, dir } = account(t);
    const before = files(dir);
    for (let read = 0; read < 3; read += 1) await getCampaign(accountRoot, ID);
    await testing.idle();
    assert.deepEqual(files(dir), before);
});

test('the two upgrades add exactly what 8.9 and 9.9 list, and nothing else changes', async t => {
    const { accountRoot, root } = account(t);
    const start = loadCampaign(root, ID).state;
    const sheet = await optIn(accountRoot, ID, { seq: start.seq, requestId: 'migrate-sheet', kind: 'sheet' });
    assert.equal(sheet.status, 200);
    const withSheet = loadCampaign(root, ID).state;
    const sheetChanges = changedPaths(start, withSheet).filter(key => !BOOKKEEPING.has(key));
    // Traits, perks, weaknesses and skill display names, plus the pack's own record and the three fields the
    // same sheet.enabled event writes for every new campaign (kind, level 1, no rules notes). Health and
    // Resolve do not move: the set closest to this scout changes neither.
    assert.deepEqual(sheetChanges, [
        'sheet.clampNotes', 'sheet.kind', 'sheet.level', 'sheet.perks', 'sheet.skillLabels', 'sheet.specialities', 'sheet.traits', 'sheet.weaknesses', 'sheetPack',
    ]);
    assert.deepEqual([withSheet.sheet.kind, withSheet.sheet.level, withSheet.sheet.clampNotes, withSheet.sheet.skillLabels], ['archetype', 1, [], {}]);
    assert.deepEqual(withSheet.sheet.attributes, start.sheet.attributes, 'attributes do not change');
    assert.deepEqual(withSheet.sheet.skills, start.sheet.skills, 'training does not change');
    assert.deepEqual(withSheet.sheet.specialities, [], 'no specialities are added');
    assert.equal(withSheet.sheetPack.source, 'opt-in');
    assert.ok(withSheet.sheet.traits.length >= 2 && withSheet.sheet.perks.length === 3 && withSheet.sheet.weaknesses.length === 3);

    const levels = await optIn(accountRoot, ID, { seq: withSheet.seq, requestId: 'migrate-levels', kind: 'levels' });
    assert.equal(levels.status, 200);
    const withLevels = loadCampaign(root, ID).state;
    assert.deepEqual(changedPaths(withSheet, withLevels).filter(key => !BOOKKEEPING.has(key)), ['levels']);
    assert.equal(withLevels.levels.source, 'opt-in');
    assert.equal(withLevels.levels.level, 1);
    assert.equal(withLevels.levels.marks, 0, 'nothing is awarded for what already happened');
    assert.equal(withLevels.levels.cap, 4, 'the cap of a short campaign');

    // The upgraded log still replays to its state, and each upgrade is one event.
    const log = loadCampaign(root, ID).log.events;
    assert.equal(canonicalJson(reduceAll(log)), canonicalJson(withLevels));
    const added = log.slice(JSON.parse(fs.readFileSync(path.join(FIXTURE, 'campaigns', ID, 'events.jsonl'), 'utf8').trim().split('\n').length)).map(record => record.type);
    assert.deepEqual(added.filter(type => type !== 'batch.end'), ['sheet.enabled', 'levels.enabled']);
    const view = await getCampaign(accountRoot, ID);
    assert.deepEqual(view.state.optIns, {});
});
