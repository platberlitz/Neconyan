// Build files at version 2 (Kamige Maker plan 3.13, milestone V0): a file says
// which kind of build it holds, and version 1 files still come in as campaigns.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { migrateBuild } from '../src/boxes-and-kitties/builder/model.js';
import { BUILD_FILE_SCHEMA, exportBuildFile, readBuildFile } from '../src/boxes-and-kitties/builder/transfer.js';
import { createBuild, readBuild } from '../src/boxes-and-kitties/store/builds.js';
import { completeBuild } from './boxes-and-kitties-build-fixture.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';

const kamige = () => migrateBuild(JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/build-v2-kamige.json', import.meta.url), 'utf8'))).build;

/** The file an app from before kinds wrote for the same build. */
function asFileV1(file) {
    const { kind, ...rest } = file;
    assert.equal(kind, 'campaign');
    return { ...rest, schema: 'bk.build-file/1' };
}

test('a kamige file goes out and comes back as a kamige with the same words', async t => {
    const build = kamige();
    const file = JSON.parse(JSON.stringify(exportBuildFile(build)));
    assert.equal(BUILD_FILE_SCHEMA, 'bk.build-file/2');
    assert.equal(file.schema, 'bk.build-file/2');
    assert.equal(file.kind, 'kamige');
    for (const key of ['plays', 'proposals', 'compiled', 'revision', 'saveId', 'id']) assert.equal(key in file, false, key);

    const read = readBuildFile(file);
    const { root } = makeAccount(t, 'neconyan-bk-build-file-');
    const made = await createBuild(root, read.init, { seed: read.seed });
    const stored = readBuild(root, made.id).build;
    assert.equal(stored.kind, 'kamige');
    assert.equal(stored.title, build.title);
    assert.deepEqual(stored.parts.premise.value, build.parts.premise.value);
    assert.deepEqual(stored.parts.facts.value, build.parts.facts.value);
});

test('a version 1 file still comes in, as a campaign, exactly as its version 2 twin does', () => {
    const file = JSON.parse(JSON.stringify(exportBuildFile(completeBuild())));
    const older = readBuildFile(asFileV1(file));
    assert.equal(older.init.kind, 'campaign');
    assert.deepEqual(older, readBuildFile(file));
});

test('a kind a version 1 file could not have is left out and said so', () => {
    const file = JSON.parse(JSON.stringify(exportBuildFile(completeBuild())));
    const read = readBuildFile({ ...asFileV1(file), kind: 'kamige' });
    assert.equal(read.init.kind, 'campaign');
    assert.ok(read.advisories.includes('file.kind:dropped'), JSON.stringify(read.advisories));
});

test('a file from a newer app is refused in plain words', () => {
    assert.throws(
        () => readBuildFile({ ...exportBuildFile(kamige()), schema: 'bk.build-file/3' }),
        error => error.code === 'build_file_newer' && /newer version of Neconyan/.test(error.message),
    );
});

test('a version 2 file with a missing or unknown kind is refused in plain words', () => {
    const file = JSON.parse(JSON.stringify(exportBuildFile(kamige())));
    const { kind, ...without } = file;
    assert.equal(kind, 'kamige');
    for (const odd of [without, { ...file, kind: null }, { ...file, kind: 'opera' }]) {
        assert.throws(
            () => readBuildFile(odd),
            error => error.status === 400 && error.code === 'bad_build_file' && /does not say whether it holds a campaign or a kamige/.test(error.message),
        );
    }
});
