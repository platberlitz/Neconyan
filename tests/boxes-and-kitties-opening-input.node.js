// The opening helpers read a campaign held in memory exactly as they read a
// saved one, and a campaign begun in memory is the campaign createCampaign
// would save, with nothing written. Ordinary openings are pinned byte for
// byte by boxes-and-kitties-opening-golden.node.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { testing } = await import('../src/boxes-and-kitties/service.js');
const { campaignInMemory, createCampaign, loadCampaign, readPersona, readWorld } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { readCampaignCast } = await import('../src/boxes-and-kitties/store/cast.js');
const { readSecret } = await import('../src/boxes-and-kitties/store/secret.js');
const { campaignDir } = await import('../src/boxes-and-kitties/store/paths.js');
const { evidenceResolverFor, gmVoiceWithWardrobeFor, narrationInputFor } = await import('../src/boxes-and-kitties/opening-input.js');
const { completeBuild } = await import('./boxes-and-kitties-build-fixture.js');
const { SEED, call, makeBuild, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };

function listFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { recursive: true }).sort();
}

test('a campaign begun in memory is the campaign createCampaign saves, and nothing is written', async t => {
    const server = await startServer(t);
    const begun = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    // The terms, first state and first events a real Begin used, replayed into a fresh folder and into memory.
    const dir = campaignDir(server.root, begun.data.campaignId);
    const records = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const ends = records.flatMap((record, index) => (record.type === 'batch.end' ? [index] : []));
    const firstEvents = records.slice(ends[0] + 1, ends[1]).map(({ type, turn, data }) => ({ type, turn, data }));
    const original = loadCampaign(server.root, begun.data.campaignId).campaign;
    const inputs = {
        title: original.title,
        frozen: original.frozen,
        world: readWorld(dir),
        initialState: records[0].data.state,
        at: '2026-12-22T10:00:00.000Z',
        builtFrom: { buildId: 'abcdefghijklmnopqrst', version: 3 },
        bible: [{ title: 'Wardens', kind: 'faction', keys: [], text: 'They keep the gate.' }],
        keepsakes: [{ owner: 'Pip', mine: true, name: 'Whistle', about: '' }],
        firstEvents: () => firstEvents,
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-memory-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const saved = createCampaign(root, inputs);
    assert.ok(firstEvents.length > 3 && saved.state.opening, 'the first events made the campaign playable');
    const before = listFiles(root);
    const memory = campaignInMemory({ ...inputs, id: saved.id, seed: readSecret(saved.dir).seed });
    assert.deepEqual(memory.campaign, saved.campaign);
    assert.deepEqual(memory.state, saved.state);
    assert.equal(memory.dir, null);
    assert.deepEqual(listFiles(root), before, 'nothing was written');
});

test('the opening helpers read a campaign in memory as they read the same campaign saved', async t => {
    const server = await startServer(t);
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status !== 'empty') parts[part] = { value: record.value, status: record.status };
    }
    parts.bible = { value: [{ title: 'The Hedge Wardens', kind: 'faction', keys: ['gate'], text: 'They keep the briar gates.' }], status: 'edited' };
    const build = await makeBuild(server, { parts, withCard: true });
    const made = await call(server, 'POST', '/drafts', { buildId: build.id });
    const cast = made.data.draft.build.cast;
    const begun = await call(server, 'POST', `/drafts/${made.data.draft.id}/begin`, {
        revision: made.data.draft.revision,
        ...CHARACTER,
        castSelection: { id: cast.id, revision: cast.revision, manifestHash: cast.manifestHash },
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();

    const saved = loadCampaign(server.root, begun.data.campaignId);
    const world = readWorld(saved.dir);
    const memory = { campaign: saved.campaign, state: saved.state, persona: readPersona(saved.dir), cast: readCampaignCast(saved.dir) };
    assert.ok(memory.cast?.members?.length, 'the invited card is in the campaign');
    const account = { accountSettings: {}, directories: server.directories };
    assert.deepEqual(await narrationInputFor(memory, world, account), await narrationInputFor(saved, world, account));
    assert.deepEqual(gmVoiceWithWardrobeFor(memory, { dataRoot: null }), gmVoiceWithWardrobeFor(saved, { dataRoot: null }));

    const ask = { step: 'opening', state: saved.state, ctx: {}, scanText: 'The gate stands open.', limits: null, decision: null, signal: undefined };
    const fromMemory = evidenceResolverFor(memory, world, { directories: server.directories });
    const fromSaved = evidenceResolverFor(saved, world, { directories: server.directories });
    assert.equal(typeof fromMemory, 'function');
    assert.deepEqual(await fromMemory(ask), await fromSaved(ask));
    assert.ok(campaignDir(server.root, begun.data.campaignId));
});
