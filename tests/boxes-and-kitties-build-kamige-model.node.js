// The bk.build/2 record (Kamige Maker plan 3.6 and 3.13, milestone V0): a build
// gains its kind, an older build becomes a campaign and changes in nothing else,
// and it plays exactly as it did before.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { duplicateBuild } from '../src/boxes-and-kitties/builder/commands.js';
import {
    BUILD_KINDS,
    BUILD_MIGRATIONS,
    BUILD_SCHEMA,
    migrateBuild,
    newBuild,
    restoredBuild,
    sanitiseBuild,
    validateBuild,
} from '../src/boxes-and-kitties/builder/model.js';
import { listBuilds, notePlay, readBuild, restoreBuildVersion, saveBuildVersion, updateBuild, writeBuild } from '../src/boxes-and-kitties/store/builds.js';
import { readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { buildDir, buildPath, buildVersionPath, campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { AT, completeBuild } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';

const fixturePath = name => fileURLToPath(new URL(`./fixtures/boxes-and-kitties/${name}`, import.meta.url));
const readFixture = name => JSON.parse(fs.readFileSync(fixturePath(name), 'utf8'));
const sha256 = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

// What the app compiled from these two builds while they were still bk.build/1 (commit 06f15016d).
const BEFORE = {
    'high-fantasy': {
        input: 'b7ea1905822e757f2ffa6e2fa8c19eedede4f73fe8a77569f1848d8e51e9b5cd',
        words: '191e1228f51604aedc0cb08757164bd3719180f75708072f724aefbca9b724ab',
        world: '13ebc9290a6b602698a6c3af0b3c4b7675c72e514f4e561d0e460fddcd96b333',
    },
    'open-table': {
        input: '0696a11413259f3b8796ae137637ba2fd0daf6c74a176f06e1d95ada1185dc62',
        words: '4f623b7819311ec48189247665afcbdbeaba344e0a6fb316df19c70a8534b213',
        world: 'e2d889a2aa303142ce9c2885c5387705679cc1091e7e205dcbb32a39965daa26',
    },
};
const PLAYED_WORLD_BEFORE = '8eb4064d5880fc1dda390f5d8777d19878b1cd610540ece2eb72913a54c7b973';

/** The same build as the app stored it before kinds existed. */
function asV1(build) {
    const { kind, ...rest } = build;
    assert.equal(kind, 'campaign');
    return { ...rest, schema: 'bk.build/1' };
}

function putOnDisk(root, record) {
    fs.mkdirSync(buildDir(root, record.id), { recursive: true });
    fs.writeFileSync(buildPath(root, record.id), JSON.stringify(record));
}

test('a /1 build becomes a campaign and changes in nothing else', () => {
    assert.deepEqual([...BUILD_KINDS], ['campaign', 'kamige']);
    const raw = readFixture('build-v1.json');
    const { schema, kind, ...rest } = BUILD_MIGRATIONS[1](raw);
    const before = { ...raw };
    delete before.schema;
    assert.equal(schema, BUILD_SCHEMA);
    assert.equal(kind, 'campaign');
    assert.deepEqual(rest, before);
    const complete = completeBuild();
    assert.deepEqual(migrateBuild(asV1(complete)).build, complete);
});

test('a /1 build opens, is saved as /2 and compiles to the same world', async t => {
    for (const [genre, before] of Object.entries(BEFORE)) {
        const { root } = makeAccount(t, 'neconyan-bk-build-kind-');
        const old = asV1(completeBuild({ genre }));
        putOnDisk(root, old);
        const opened = readBuild(root, old.id);
        assert.equal(opened.from, 1);
        assert.equal(opened.readOnly, false);
        assert.equal(JSON.parse(fs.readFileSync(buildPath(root, old.id), 'utf8')).schema, 'bk.build/1', 'opening writes nothing');
        await writeBuild(root, old.id, opened.build, { revision: opened.build.revision, at: AT });
        const onDisk = JSON.parse(fs.readFileSync(buildPath(root, old.id), 'utf8'));
        assert.equal(onDisk.schema, 'bk.build/2');
        assert.equal(onDisk.kind, 'campaign');
        assert.deepEqual(onDisk.parts, old.parts);
        for (const build of [opened.build, readBuild(root, old.id).build]) {
            const compiled = compileBuild(build);
            assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
            assert.deepEqual({ input: compiled.inputHash, words: compiled.wordsHash, world: sha256(compiled.world) }, before, genre);
        }
    }
});

test('a campaign begun from a /1 build gets the world it got before', async t => {
    const server = await startServer(t);
    const old = asV1(completeBuild({ seed: SEED }));
    putOnDisk(server.root, old);
    const draft = await call(server, 'POST', '/drafts', { buildId: old.id });
    assert.equal(draft.status, 201, JSON.stringify(draft.data));
    assert.equal(draft.data.draft.worldReady, true);
    const begun = await call(server, 'POST', `/drafts/${draft.data.draft.id}/begin`, {
        revision: draft.data.draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard',
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    assert.equal(sha256(readWorld(campaignDir(server.root, begun.data.campaignId)).sealed), PLAYED_WORLD_BEFORE);
});

test('the kamige fixture reads back with its kind and its words', () => {
    const raw = readFixture('build-v2-kamige.json');
    const read = migrateBuild(raw);
    assert.equal(read.ok, true);
    assert.equal(read.from, 2);
    assert.deepEqual(read.advisories, []);
    assert.equal(read.build.kind, 'kamige');
    assert.deepEqual(read.build.parts.premise.value, raw.parts.premise.value);
    assert.deepEqual(validateBuild(read.build), []);
});

test('a kind is chosen when a build is made, and nothing changes it later', async t => {
    assert.equal(newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed', at: AT }).build.kind, 'campaign');
    assert.equal(newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed', at: AT, kind: 'kamige' }).build.kind, 'kamige');
    assert.ok(newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed', at: AT, kind: 'opera' }).errors.includes('kind'));

    const { root } = makeAccount(t, 'neconyan-bk-build-kind-');
    const raw = readFixture('build-v2-kamige.json');
    putOnDisk(root, raw);
    const { build } = readBuild(root, raw.id);
    await writeBuild(root, raw.id, { ...build, kind: 'campaign' }, { revision: build.revision });
    assert.equal(readBuild(root, raw.id).build.kind, 'kamige');
    await updateBuild(root, raw.id, {}, current => ({ ...current, kind: 'campaign', title: 'Renamed' }));
    const renamed = readBuild(root, raw.id).build;
    assert.equal(renamed.kind, 'kamige');
    assert.equal(renamed.title, 'Renamed');
    assert.equal(restoredBuild(renamed, { ...renamed, kind: 'campaign' }, { at: AT }).kind, 'kamige');

    await saveBuildVersion(root, raw.id, { name: 'Before the rewrite' });
    await restoreBuildVersion(root, raw.id, 1, { revision: renamed.revision });
    assert.equal(readBuild(root, raw.id).build.kind, 'kamige');
});

for (const [name, kind] of [['no kind', undefined], ['an empty kind', null], ['an unknown kind', 'opera']]) {
    test(`a stored /2 build with ${name} is damaged, never a campaign, and its file is left alone`, async t => {
        const { root } = makeAccount(t, 'neconyan-bk-build-kind-');
        const raw = { ...readFixture('build-v2-kamige.json'), kind };
        putOnDisk(root, raw);
        const before = fs.readFileSync(buildPath(root, raw.id), 'utf8');
        const damaged = error => error.code === 'bad_schema';
        assert.deepEqual(migrateBuild(JSON.parse(before)), { ok: false, readOnly: false, reason: 'bad_kind' });
        const checked = sanitiseBuild(raw);
        assert.equal(checked.build.kind, null);
        assert.ok(checked.errors.includes('kind'));

        assert.throws(() => readBuild(root, raw.id), damaged);
        const [card] = listBuilds(root);
        assert.equal(card.id, raw.id);
        assert.equal(card.damaged, true);
        assert.equal(card.readOnly, true);
        await assert.rejects(writeBuild(root, raw.id, { ...raw, kind: 'campaign' }, { revision: raw.revision }), damaged);
        await assert.rejects(updateBuild(root, raw.id, {}, build => build), damaged);
        await assert.rejects(notePlay(root, raw.id, { campaignId: raw.id, version: null, startedAt: AT }, 20), damaged);
        await assert.rejects(saveBuildVersion(root, raw.id), damaged);
        await assert.rejects(duplicateBuild(root, raw.id), damaged);
        assert.equal(fs.readFileSync(buildPath(root, raw.id), 'utf8'), before);
    });
}

test('a kept version with no kind cannot be restored over the build', async t => {
    const { root } = makeAccount(t, 'neconyan-bk-build-kind-');
    const raw = readFixture('build-v2-kamige.json');
    putOnDisk(root, raw);
    const { n } = await saveBuildVersion(root, raw.id, { name: 'Kept' });
    const file = buildVersionPath(root, raw.id, n);
    const version = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete version.build.kind;
    fs.writeFileSync(file, JSON.stringify(version));
    const before = fs.readFileSync(buildPath(root, raw.id), 'utf8');
    await assert.rejects(restoreBuildVersion(root, raw.id, n, { revision: raw.revision }), error => error.code === 'bad_schema');
    assert.equal(fs.readFileSync(buildPath(root, raw.id), 'utf8'), before);
});

test('a copy keeps its kind', async t => {
    const { root } = makeAccount(t, 'neconyan-bk-build-kind-');
    const raw = readFixture('build-v2-kamige.json');
    putOnDisk(root, raw);
    const copy = await duplicateBuild(root, raw.id);
    assert.notEqual(copy.body.build.id, raw.id);
    assert.equal(readBuild(root, copy.body.build.id).build.kind, 'kamige');
});
