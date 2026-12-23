// A campaign build's opening direction ('How the campaign opens') reaches the
// campaign: Begin keeps it beside the Bible, outside the frozen rules terms,
// the opening step reads it as guidance in its ruling, and 'Keep as a build'
// brings it back. A campaign without one is unchanged (opening golden test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { testing } from '../src/boxes-and-kitties/service.js';
import { readBuild } from '../src/boxes-and-kitties/store/builds.js';
import { readCampaignMeta } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { openingContext } from '../src/boxes-and-kitties/prompts/context.js';
import { completeBuild } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, makeBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const DIRECTION = 'Start at the hedge gate at dusk, with rain coming and a horn calling twice from the briars.';

function fixtureParts(direction) {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status !== 'empty') parts[part] = { value: record.value, status: record.status };
    }
    if (direction) parts.opening = { value: { direction, pinned: null }, status: 'edited' };
    return parts;
}

async function begin(server, buildId) {
    const made = await call(server, 'POST', '/drafts', { buildId });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const begun = await call(server, 'POST', `/drafts/${made.data.draft.id}/begin`, { revision: made.data.draft.revision, ...CHARACTER });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    return begun.data.campaignId;
}

test('Begin keeps the build\'s opening direction and the opening step reads it as guidance', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts(DIRECTION) });
    const before = server.model.requests.length;
    const id = await begin(server, build.id);
    const meta = readCampaignMeta(campaignDir(server.root, id));
    assert.equal(meta.openingDirection, DIRECTION);
    assert.equal(meta.frozen.openingDirection, undefined, 'the frozen rules terms are unchanged');
    const opening = server.model.requests.slice(before).filter(request => /:opening/.test(String(request.stepNamespace ?? '')));
    assert.ok(opening.length > 0, 'the opening was written');
    assert.ok(JSON.stringify(opening.map(request => request.messages)).includes(`direction for this opening (guidance, not text to copy): ${DIRECTION}`));
});

test('a build without a direction begins a campaign without one, and its opening ruling has no note', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts('') });
    const id = await begin(server, build.id);
    const meta = readCampaignMeta(campaignDir(server.root, id));
    assert.equal(Object.hasOwn(meta, 'openingDirection'), false);
    const ctx = openingContext({ campaign: meta, world: { public: {} }, state: { table: {} } }, { text: '' });
    assert.equal(ctx.ruling.note, undefined);
    assert.equal(Object.hasOwn(ctx.ruling, 'note'), false);
});

test('Keep as a build brings the opening direction back', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts(DIRECTION) });
    const id = await begin(server, build.id);
    const kept = await call(server, 'POST', `/builds/from-campaign/${id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    // A running campaign's build is sealed, so its words stay on the server.
    assert.equal(readBuild(server.root, kept.data.build.id).build.parts.opening.value.direction, DIRECTION);
});
