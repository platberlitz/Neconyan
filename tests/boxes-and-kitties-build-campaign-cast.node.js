// A campaign whose guest list is gone opens, saves, plays and begins as it did
// before Kamige Maker. This file uses only what the app had then, so it also
// runs, and passes, on 5cc55630f: that is where its expected results come from.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { testing } = await import('../src/boxes-and-kitties/service.js');
const { requireBuild, updateBuild } = await import('../src/boxes-and-kitties/store/builds.js');
const { completeBuild } = await import('./boxes-and-kitties-build-fixture.js');
const { call, makeBuild, readBuild, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');

for (const sealed of [false, true]) {
    for (const lost of ['guest list', 'card']) {
        test(`plays ${sealed ? 'a sealed' : 'an open'} campaign whose ${lost} is gone`, async (t) => {
            const server = await startServer(t);
            const ok = (answer, status = 200) => {
                assert.equal(answer.status, status, JSON.stringify(answer.data).slice(0, 1500));
                assert.doesNotMatch(JSON.stringify(answer.data), /kamige cannot|castMissing/);
                return answer.data;
            };
            const parts = Object.fromEntries(Object.entries(completeBuild().parts).filter(([, record]) => record.status !== 'empty').map(([part, record]) => [part, { value: record.value, status: 'drafted' }]));
            const { id } = await makeBuild(server, { withCard: true, parts });
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed }));
            const { castSelection } = requireBuild(server.root, id).build.setup;
            assert.ok(castSelection.id);
            if (lost === 'card') fs.unlinkSync(path.join(server.directories.characters, 'mira.png'));
            else ok(await call(server, 'DELETE', `/cast-selections/${castSelection.id}`));

            assert.deepEqual(ok(await call(server, 'GET', `/builds/${id}`)).build.setup.castSelection, castSelection, 'it opens');
            const { revision, setup } = await readBuild(server, id);
            ok(await call(server, 'PUT', `/builds/${id}`, { revision, setup: { ...setup, tier: 'feral' } }));
            const saved = requireBuild(server.root, id).build.setup;
            assert.deepEqual([saved.tier, saved.castSelection], ['feral', castSelection], 'it saves');

            const { draft } = ok(await call(server, 'POST', '/drafts', { buildId: id }), 201);
            assert.equal(draft.build.cast?.count ?? null, lost === 'card' ? 1 : null, 'it plays');
            const { campaignId } = ok(await call(server, 'POST', `/drafts/${draft.id}/begin`, {
                revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: draft.scenario.recommendedTier, length: draft.scenario.length, gm: 'beau',
                ...(draft.build.cast ? { castSelection: { id: draft.build.cast.id, revision: draft.build.cast.revision, manifestHash: draft.build.cast.manifestHash } } : {}),
            }), 201);
            ok(await call(server, 'GET', `/campaigns/${campaignId}`));
            await testing.idle();
        });
    }
}
