// Cast lists nothing uses any more: a list Setup made and left behind, or one a
// deleted build owned, is removed once it is a week old; a list any build
// (any saved version included), setup or campaign names is never removed, and
// neither is a list being edited right now.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBuild, saveBuildVersion, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { CAST_SELECTION_GRACE_MS, sweepUnusedCastSelections } from '../src/boxes-and-kitties/store/cast-sweep.js';
import { writeDraft } from '../src/boxes-and-kitties/store/drafts.js';
import { writeJsonAtomic } from '../src/boxes-and-kitties/store/files.js';
import { archiveDir, buildPath, campaignDir, castSelectionPath, newId } from '../src/boxes-and-kitties/store/paths.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function tempRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-cast-sweep-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

/** A list last changed `age` before `from`. */
function list(root, age, from = NOW) {
    const made = createCastSelection(root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
    const at = new Date(from - age);
    fs.utimesSync(castSelectionPath(root, made.id), at, at);
    return { id: made.id, revision: made.revision, manifestHash: made.manifestHash };
}

const onDisk = (root, ref) => fs.existsSync(castSelectionPath(root, ref.id));

test('an unused list is removed; lists a build, a saved version, a setup or a campaign names survive', async t => {
    const root = tempRoot(t);
    const old = 8 * DAY;
    const unused = list(root, old);
    const byBuild = list(root, old);
    const byVersion = list(root, old);
    const bySurpriseSetup = list(root, old);
    const byPlaySetup = list(root, old);
    const byCampaign = list(root, old);
    const byArchived = list(root, old);

    await createBuild(root, { title: 'Kept cast', setup: { castSelection: byBuild } });
    // Named only by a saved version: the build itself has moved on to no cast.
    const versioned = await createBuild(root, { title: 'Versioned', setup: { castSelection: byVersion } });
    await saveBuildVersion(root, versioned.id, { name: 'With Mira' });
    await updateBuild(root, versioned.id, {}, current => ({ ...current, setup: { ...current.setup, castSelection: null } }));
    assert.equal(fs.readFileSync(buildPath(root, versioned.id), 'utf8').includes(byVersion.id), false);

    writeDraft(root, { id: newId(), revision: 1, surprise: { options: { instructions: 'A heist', setup: { castSelection: bySurpriseSetup } } } });
    writeDraft(root, { id: newId(), revision: 1, build: { id: newId(), cast: { id: byPlaySetup.id, count: 1 } } });

    const live = campaignDir(root, newId());
    fs.mkdirSync(live, { recursive: true });
    writeJsonAtomic(path.join(live, 'cast.json'), { schema: 'bk.cast/1', selectionId: byCampaign.id, members: [] });
    const archived = archiveDir(root, newId());
    fs.mkdirSync(archived, { recursive: true });
    writeJsonAtomic(path.join(archived, 'cast.json'), { schema: 'bk.cast/1', selectionId: byArchived.id, members: [] });

    const swept = sweepUnusedCastSelections(root, { now: NOW });
    assert.deepEqual(swept.removed, [unused.id]);
    assert.equal(swept.kept.length, 6);
    assert.equal(onDisk(root, unused), false);
    for (const ref of [byBuild, byVersion, bySurpriseSetup, byPlaySetup, byCampaign, byArchived]) assert.equal(onDisk(root, ref), true, ref.id);
});

test('a list being made or edited right now survives until it has been left for a week', t => {
    const root = tempRoot(t);
    const fresh = list(root, 0);
    const yesterday = list(root, DAY);
    assert.deepEqual(sweepUnusedCastSelections(root, { now: NOW }), { removed: [], kept: [] });
    assert.equal(onDisk(root, fresh), true);
    assert.equal(onDisk(root, yesterday), true);
    // A week after its last change, nothing named it: it goes.
    assert.deepEqual(sweepUnusedCastSelections(root, { now: NOW + CAST_SELECTION_GRACE_MS - DAY }).removed, [yesterday.id]);
    assert.equal(onDisk(root, fresh), true);
});

test('a file that cannot be read stops the sweep, so nothing is removed on a guess', t => {
    const root = tempRoot(t);
    const unused = list(root, 8 * DAY);
    // A build.json that is a folder cannot be read as text.
    fs.mkdirSync(buildPath(root, newId()), { recursive: true });
    assert.throws(() => sweepUnusedCastSelections(root, { now: NOW }), { code: 'EISDIR' });
    assert.equal(onDisk(root, unused), true);
});

test('deleting a setup and making a new list tidy up through the service, keeping a build\'s list', async t => {
    const server = await startServer(t);
    const unused = list(server.root, 30 * DAY, Date.now());
    const kept = list(server.root, 30 * DAY, Date.now());
    await createBuild(server.root, { title: 'Kept cast', setup: { castSelection: kept } });

    const made = await call(server, 'POST', '/drafts', { scenarioId: 'the-lantern-below' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    // Opening a setup tidies the lists left behind by earlier ones.
    assert.equal(onDisk(server.root, unused), false);
    assert.equal(onDisk(server.root, kept), true);

    const fresh = await call(server, 'POST', '/cast-selections', { items: [] });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
    const removed = await call(server, 'DELETE', `/drafts/${made.data.draft.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(fs.existsSync(castSelectionPath(server.root, fresh.data.id)), true);
    assert.equal(onDisk(server.root, kept), true);
});

test('deleting a setup removes a list it left behind', async t => {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/drafts', { scenarioId: 'the-lantern-below' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const unused = list(server.root, 30 * DAY, Date.now());
    const removed = await call(server, 'DELETE', `/drafts/${made.data.draft.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(onDisk(server.root, unused), false);
});

test('making a new list removes one left behind', async t => {
    const server = await startServer(t);
    const unused = list(server.root, 30 * DAY, Date.now());
    const fresh = await call(server, 'POST', '/cast-selections', { items: [] });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
    assert.equal(onDisk(server.root, unused), false);
    assert.equal(fs.existsSync(castSelectionPath(server.root, fresh.data.id)), true);
});
