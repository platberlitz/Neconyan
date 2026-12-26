// A campaign build is untouched by Kamige Maker's builds (milestone V9). The hashes
// were taken from the app before a kamige build had any parts of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

import { buildView } from '../src/boxes-and-kitties/builder/commands.js';
import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildCard, buildProgress, emptyPartValue, PART_IDS } from '../src/boxes-and-kitties/builder/model.js';
import { basisFor, staleParts, stepOrder } from '../src/boxes-and-kitties/builder/plan.js';
import { exportBuildFile, readBuildFile } from '../src/boxes-and-kitties/builder/transfer.js';
import { createBuild, readBuild } from '../src/boxes-and-kitties/store/builds.js';
import { buildPath } from '../src/boxes-and-kitties/store/paths.js';
import { AT, ID, completeBuild } from './boxes-and-kitties-build-fixture.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';

const hash = text => crypto.createHash('sha256').update(typeof text === 'string' ? text : JSON.stringify(text)).digest('hex').slice(0, 24);

const BEFORE = {
    'high-fantasy': {
        stored: '7e640dde60a7aec6d1141d70',
        compiled: 'b976fdc7a6179852f5c661c4',
        file: '178a543bbc3d2077dd8121d2',
        read: '72d9bb357e263bddb888e2bc',
        shown: '63fd1e4277c40dceec08cb10',
        plan: '327e6435507976ddda4ad3e4',
    },
    'open-table': {
        stored: 'd4a9418cb96ae2e9ab59f59a',
        compiled: 'a5b0a71f180967664d66e1ce',
        file: '3444e7a80b4b3b3a8ba32b65',
        read: '4a2b5f5d8746b55871c47546',
        shown: 'a6ec1e6baef1a8ea5f4a44cc',
        plan: '965866764d443760e8da3515',
    },
};

for (const genre of ['high-fantasy', 'open-table']) {
    test(`a ${genre} campaign build is stored, compiled, exported and imported byte for byte as before`, async t => {
        const { root } = makeAccount(t, 'neconyan-bk-campaign-bytes-');
        const { seed, ...init } = completeBuild({ genre });
        for (const name of ['id', 'createdAt', 'updatedAt']) delete init[name];
        await createBuild(root, init, { at: AT, id: ID, seed });
        const { build } = readBuild(root, ID);
        const file = exportBuildFile(build);
        const { scenario, input, words, world, errors, missing } = compileBuild(build);
        const read = readBuildFile(JSON.parse(JSON.stringify(file)));
        assert.deepEqual({
            stored: hash(fs.readFileSync(buildPath(root, ID), 'utf8')),
            compiled: hash({ scenario, input, words, world, errors, missing }),
            file: hash(file),
            read: hash(read),
            shown: hash([buildView(build), buildView({ ...build, sealed: true }), buildCard(build), buildProgress(build)]),
            plan: hash([PART_IDS, PART_IDS.map(part => [emptyPartValue(part), basisFor(build, part)]), staleParts(build), stepOrder(PART_IDS)]),
        }, BEFORE[genre]);
    });
}
