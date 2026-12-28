// Keeping a start as a campaign build (plan 2.2, 2.7, milestones M9 to M10):
// 'Keep this surprise' turns a Surprise Me draw into a sealed build listed
// under 'Kept surprises' and in Mine, 'Build it with me' starts a build from
// the Surprise Me inputs, and a sealed build never shows a secret through any
// route. A kept world keeps the layout it was made with (origin.layout), so
// its words compile back to the very same world.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { canonicalJson } from '../src/boxes-and-kitties/rules/canonical.js';
import { WORLD_UNKEPT_NOTICE } from '../src/boxes-and-kitties/builder/commands.js';
import { buildSkeleton, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { keptBuild, keptPremise } from '../src/boxes-and-kitties/builder/keep.js';
import { PART_IDS, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { bundledScenarios, bundledWorldInput } from '../src/boxes-and-kitties/scenarios.js';
import { readCampaignMeta, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { archiveDir, campaignDir, registerPath } from '../src/boxes-and-kitties/store/paths.js';
import { stockWorld } from '../src/boxes-and-kitties/worldgen/stock.js';
import { worldgenInput } from '../src/boxes-and-kitties/worldgen/run.js';
import { readBuild as storedBuild } from '../src/boxes-and-kitties/store/builds.js';
import { createCastSelection, getCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { readDraft, readDraftWorld } from '../src/boxes-and-kitties/store/drafts.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { BUILD_ROUTE_TABLE } from '../src/endpoints/boxes-and-kitties-builds.js';
import { call, makeBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { completeBuild } from './boxes-and-kitties-build-fixture.js';

const CORE = {
    digest: 'The lighthouse keeper has been signalling the wreckers all along.',
    places: ['Gull Quay', 'Lamp Stair', 'Brine Market', 'Old Customs', 'Kelp Caves', 'The Black Light'],
    acts: [1, 2, 3].map(n => ({ title: `Tide ${n}`, goal: `Follow the light ${n}`, beats: ['A lamp gutters', 'A rope is cut', 'A bell tolls'] })),
};
const PEOPLE = ['Wenna Holt', 'Captain Ysolde', 'Dorrit Pike', 'Old Maddock', 'Sennen Ray', 'Tamsin Crow'];

/** The model writes the core and the cast of a world; every other part falls back to stock words. */
function answerWorld(server) {
    server.model.answers.set(null, request => {
        const space = String(request.stepNamespace ?? '');
        if (space.includes('worldgen-core')) return { text: JSON.stringify(CORE), model: 'mock' };
        if (space.includes('worldgen-cast')) return { text: JSON.stringify({ people: PEOPLE.map(name => ({ name, role: 'harbour local', secret: 'Saw the light move.' })) }), model: 'mock' };
        return { text: 'not json at all', model: 'mock' };
    });
}

const lines = (n, make) => Array.from({ length: n }, (_, i) => make(i));

/**
 * The player's own world is never laid out on stock words, so the model
 * writes all of it: the premise from the brief, then every part.
 */
function answerOwnWorld(server) {
    const replies = {
        'worldgen-core': CORE,
        'worldgen-cast': { people: PEOPLE.map(name => ({ name, role: 'harbour local', secret: 'Saw the light move.' })) },
        'worldgen-places': { places: lines(6, () => ({ actions: lines(5, i => `Check the harbour log, page ${i + 1}`) })) },
        'worldgen-loot': { items: lines(14, i => `Harbour token ${i + 1}`) },
        'worldgen-calamities': { cards: lines(10, i => ({ title: `Fog bank ${i + 1}`, mustDepict: 'The fog swallows the quay lamps one by one.' })) },
        'worldgen-finale': { actions: ['Cut the signal rope', 'Ring the storm bell', 'Show the keeper\'s logbook', 'Bar the lamp room', 'Row out to the rocks'] },
        'worldgen-endings': { endings: lines(4, i => ({ title: `Dawn on the quay ${i + 1}`, epilogue: 'The light goes dark and the boats come home.' })) },
        'worldgen-encounters': ['1 | title=Knives at the Quay | prompt=Wreckers step out of the fog. | foes=Wrecker Chief, Wrecker', '2 | title=The Lamp Stair | prompt=The keeper\'s men hold the stair. | foes=Lamp Warden, Wrecker', '3 | title=Through the Caves | prompt=Runners flee into the kelp caves. | foes=Cave Runner'].join('\n'),
        'worldgen-bestiary': lines(6, i => `${i + 1} | look=Oilskin coat and a hooked pole, wrecker ${i + 1}. | weak=ranged | resist=intimidate`).join('\n'),
    };
    server.model.answers.set(null, request => {
        const space = String(request.stepNamespace ?? '');
        if (space.includes('bk-surprise')) {
            return { text: JSON.stringify({ title: 'The Black Light', pitch: 'A lighthouse lures ships onto the rocks. Find out who keeps it lit.', setting: 'A fog-bound harbour town under a black lighthouse.', playerRole: 'A ferry hand who saw the light move.', objective: 'Put out the black light before the spring tide.', threat: 'The lighthouse keeper and the wreckers he signals.', places: CORE.places.slice(0, 4), locals: [{ name: 'Old Maddock', role: 'net mender' }, { name: 'Tamsin Crow', role: 'harbour clerk' }] }), model: 'mock' };
        }
        const [, module] = /(worldgen-[a-z]+)/.exec(space) ?? [];
        const reply = replies[module];
        if (reply === undefined) return { text: 'not json at all', model: 'mock' };
        return { text: typeof reply === 'string' ? reply : JSON.stringify(reply), model: 'mock' };
    });
}

async function drawSurprise(server, surprise = {}) {
    const made = await call(server, 'POST', '/drafts', { surprise });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.draft.id;
    let view = made.data;
    for (let i = 0; i < 500 && !(view.draft.surprise?.ready && view.draft.worldReady); i += 1) {
        await testing.idle();
        view = (await call(server, 'GET', `/drafts/${id}`)).data;
    }
    assert.equal(view.draft.surprise.ready, true, JSON.stringify(view.draft));
    assert.equal(view.draft.worldReady, true, JSON.stringify(view.draft));
    return view.draft;
}

/** What a player could read of a world: the two halves that make it, never its provenance. */
const playable = world => canonicalJson({ public: world.public, sealed: world.sealed });

/** Every sealed word of a world long enough to be recognised in an answer. */
function secretsOf(world) {
    const sealed = world.sealed;
    return [
        sealed.digest,
        ...sealed.cast.map(person => person.secret),
        ...sealed.locations.flatMap(place => place.affordances.map(entry => entry.text)),
        ...sealed.acts.flatMap(act => [act.goal, ...act.beats]),
        ...sealed.calamities.map(card => card.mustDepict),
        ...sealed.endings.map(ending => ending.title),
        ...sealed.facts.map(fact => fact.text),
    ].filter(text => typeof text === 'string' && text.length > 12);
}

test('Keep this surprise keeps the draw as a sealed build that compiles to the same world', async t => {
    const server = await startServer(t);
    answerWorld(server);
    const draft = await drawSurprise(server);
    const stored = readDraft(server.root, draft.id);
    const world = readDraftWorld(server.root, draft.id);
    // The draw's world was written over its own people, so their ids are not their names.
    assert.deepEqual(world.sealed.cast.map(person => person.name), PEOPLE);
    assert.notDeepEqual(world.sealed.cast.map(person => person.id), PEOPLE.map(name => name.toLowerCase().replace(/ /g, '-')));

    const kept = await call(server, 'POST', `/builds/from-draft/${draft.id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.equal(build.sealed, true);
    assert.equal(build.origin.kind, 'surprise');
    assert.deepEqual(build.origin.layout, { seed: stored.seed, cast: world.sealed.cast.map(person => person.id), cover: world.public.cover });
    assert.equal(build.title, stored.scenario.title);

    const compiled = compileBuild(build);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
    assert.equal(playable(compiled.world), playable(world));

    // Listed in Mine as a sealed surprise; the answer shows the cover only.
    const listed = (await call(server, 'GET', '/builds')).data.builds.find(card => card.id === build.id);
    assert.equal(listed.sealed, true);
    assert.equal(listed.origin, 'surprise');
    assert.equal(listed.progress.label, 'Ready to play');
    const json = JSON.stringify(kept.data);
    for (const secret of secretsOf(world)) assert.equal(json.includes(secret), false, secret);
    assert.deepEqual(Object.keys(kept.data.build.parts.premise.value).sort(), ['genre', 'length', 'pitch', 'title']);

    // Played, it sets the table on the very same world with no world-writing call.
    const before = server.model.requests.length;
    const play = await call(server, 'POST', '/drafts', { buildId: build.id });
    assert.equal(play.status, 201, JSON.stringify(play.data));
    assert.equal(play.data.draft.worldReady, true);
    assert.equal(play.data.draft.scenario.spoilerSealed, true);
    assert.equal(playable(readDraftWorld(server.root, play.data.draft.id)), playable(world));
    assert.equal(server.model.requests.slice(before).some(request => /worldgen-/.test(String(request.stepNamespace ?? ''))), false);
});

test('a world whose people share a name is kept whole, each lead still held by the same person', () => {
    // Surprise Me seeds its people's names, and the naming bank can give the same name twice.
    const input = worldgenInput({ genreId: 'high-fantasy', premise: { setting: 'A test town.', playerRole: 'A stranger.', objective: 'Win.', threat: 'Trouble.' }, title: 'T', pitch: 'P', seed: 'dup-0', intensity: null, seeds: { locations: [], cast: ['Brenna Holt', 'Brenna Holt'] } });
    const world = stockWorld(input);
    assert.deepEqual(world.sealed.cast.slice(0, 2).map(person => [person.id, person.name]), [['brenna-holt', 'Brenna Holt'], ['brenna-holt-2', 'Brenna Holt']]);
    assert.ok(world.sealed.puzzles.some(lead => lead.holder?.npc));
    const kept = keptBuild({ world, input, premise: keptPremise(world, input, { length: 'short', recommendedTier: 'alley-cat' }), by: { kind: 'model', label: '' } });
    const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'other-seed', at: '2026-12-21T10:00:00.000Z', origin: { kind: 'surprise', layout: kept.layout }, parts: kept.parts });
    const compiled = compileBuild(build);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
    assert.equal(playable(compiled.world), playable(world));
    // A build of the player's own still may not give two people one name.
    const own = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'other-seed', at: '2026-12-21T10:00:00.000Z', parts: kept.parts }).build;
    assert.ok(compileBuild(own).errors.some(error => error.code === 'cast.people:duplicate'));
});

test('a kept surprise brings its brief, lorebooks and its own copy of the main characters', async t => {
    const server = await startServer(t);
    const own = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
    const draft = await drawSurprise(server, {
        genres: ['high-fantasy'],
        tier: true,
        instructions: 'A thorny court intrigue in a hedge kingdom.',
        stock: true,
        setup: { castSelection: { id: own.id, revision: own.revision, manifestHash: own.manifestHash }, lore: { books: ['Hedge Notes'], pathfinder: false }, gmInStory: true },
    });
    const kept = await call(server, 'POST', `/builds/from-draft/${draft.id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.deepEqual(build.brief, { text: 'A thorny court intrigue in a hedge kingdom.', genres: ['high-fantasy'], mode: 'auto' });
    assert.deepEqual(build.setup.lore, { books: ['Hedge Notes'], pathfinder: false });
    assert.equal(build.setup.gmInStory, true);
    assert.equal(build.setup.tier, readDraft(server.root, draft.id).surprise.draws.tier);
    assert.notEqual(build.setup.castSelection.id, own.id);
    assert.deepEqual(getCastSelection(server.root, build.setup.castSelection.id).items.map(item => item.name), ['Mira']);
    const c = compileBuild(build);
    assert.equal(c.ok, true, JSON.stringify([c.errors, c.missing]));
});

test('a surprise is kept only once its card shows, and only a surprise can be kept', async t => {
    const server = await startServer(t);
    const held = server.model.hold(null);
    const made = await call(server, 'POST', '/drafts', { surprise: {} });
    await server.model.waitFor(null);
    const early = await call(server, 'POST', `/builds/from-draft/${made.data.draft.id}`, {});
    assert.equal(early.status, 409);
    assert.equal(early.data.error, 'surprise_not_ready');
    held.resolve();
    server.model.holds.delete(null);
    await testing.idle();
    const plain = await call(server, 'POST', '/drafts', { scenarioId: 'crown-of-thistles' });
    const refused = await call(server, 'POST', `/builds/from-draft/${plain.data.draft.id}`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'not_a_surprise');
    assert.equal((await call(server, 'POST', '/builds/from-draft/nope', {})).status, 400);
    assert.equal((await call(server, 'POST', '/builds/from-draft/abcdefghijklmnopqrst', {})).status, 404);
});

test('Build it with me starts a build from the Surprise Me inputs, sealed when asked, with its own cast copy', async t => {
    const server = await startServer(t);
    const own = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
    const body = {
        origin: 'surprise',
        sealed: true,
        brief: { text: 'Smugglers under a lantern festival.', genres: ['cosy-mystery'], mode: 'auto' },
        setup: { castSelection: { id: own.id, revision: own.revision, manifestHash: own.manifestHash }, lore: { books: ['Harbour Lore'], pathfinder: true } },
    };
    const made = await call(server, 'POST', '/builds', body);
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const build = storedBuild(server.root, made.data.build.id).build;
    assert.equal(build.sealed, true);
    assert.equal(build.origin.kind, 'surprise');
    assert.deepEqual(build.brief, body.brief);
    assert.deepEqual(build.setup.lore.books, ['Harbour Lore']);
    assert.notEqual(build.setup.castSelection.id, own.id);
    assert.equal(getCastSelection(server.root, own.id).items.length, 1);
    // 'See everything' starts it open; only a Surprise Me build may ask to be sealed.
    const open = await call(server, 'POST', '/builds', { ...body, sealed: false, setup: {} });
    assert.equal(storedBuild(server.root, open.data.build.id).build.sealed, false);
    assert.equal((await call(server, 'POST', '/builds', { origin: 'mine', sealed: true })).status, 400);
    assert.equal((await call(server, 'POST', '/builds', { sealed: true })).status, 400);
});

test('a sealed build never shows a secret through any route', async t => {
    const server = await startServer(t);
    const complete = completeBuild();
    const parts = Object.fromEntries(Object.entries(complete.parts).filter(([, record]) => record.status !== 'empty').map(([part, record]) => [part, { value: record.value, status: 'drafted' }]));
    parts.bible = { value: [{ title: 'The Thistle Court', kind: 'faction', keys: ['court'], text: 'The court secretly answers to the wolf riders beyond the hedge.' }], status: 'drafted' };
    parts.keepsakes = { value: [{ owner: 'player', name: 'Silver hedge-key', about: 'Opens the gate the queen sealed in secret.' }], status: 'drafted' };
    const build = await makeBuild(server, { parts, sealed: true });
    const secrets = [
        complete.parts.core.value.digest,
        ...complete.parts.cast.value.map(person => person.secret),
        ...complete.parts.facts.value,
        complete.parts.ally.value.about,
        'The court secretly answers to the wolf riders beyond the hedge.',
        'Opens the gate the queen sealed in secret.',
    ].filter(text => typeof text === 'string' && text.length > 12);
    const answers = [];
    const hit = async (method, pathname, body) => {
        const answer = await call(server, method, pathname, body);
        answers.push({ route: `${method} ${pathname}`, answer });
        return answer;
    };
    const id = build.id;
    await hit('GET', '/builds');
    const read = await hit('GET', `/builds/${id}`);
    const revision = read.data.build.revision;
    const saved = await hit('PUT', `/builds/${id}`, { revision, brief: { text: 'Steer it darker.', genres: [], mode: 'auto' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const words = await hit('PUT', `/builds/${id}`, { revision: saved.data.build.revision, parts: { core: { value: complete.parts.core.value } } });
    await hit('POST', `/builds/${id}/copy`, {});
    const version = await hit('POST', `/builds/${id}/versions`, {});
    await hit('GET', `/builds/${id}/versions`);
    await hit('GET', `/builds/${id}/source`);
    await hit('POST', `/builds/${id}/versions/${version.data.version.n}/restore`, { revision: saved.data.build.revision });
    const frame = await hit('POST', `/builds/${id}/frame`, { revision: storedBuild(server.root, id).build.revision });
    await hit('POST', `/builds/${id}/estimate`, { action: 'write', parts: ['puzzles'] });
    await hit('POST', `/builds/${id}/run`, { revision: storedBuild(server.root, id).build.revision, action: 'review' });
    await hit('GET', `/builds/${id}/job`);
    const kept = await hit('POST', `/builds/${id}/keep`, {});
    await hit('POST', '/drafts', { buildId: id });
    for (const { route, answer } of answers) {
        const json = JSON.stringify(answer.data);
        for (const secret of secrets) assert.equal(json.includes(secret), false, `${route} shows ${JSON.stringify(secret)}`);
    }
    // Words cannot be changed or checked on a sealed build.
    assert.equal(words.status, 409);
    assert.equal(words.data.error, 'sealed_scenario');
    assert.deepEqual([frame.status, frame.data.error], [409, 'no_frame']);
    assert.deepEqual([kept.status, kept.data.error], [409, 'not_a_surprise']);
    assert.equal(answers.find(item => item.route.endsWith('/run')).answer.data.error, 'sealed_scenario');
    // The routes checked here are every route that answers with a build's words.
    const checked = new Set(['GET /', 'GET /:id', 'PUT /:id', 'POST /:id/copy', 'POST /:id/keep', 'POST /:id/versions', 'GET /:id/versions', 'GET /:id/source', 'POST /:id/versions/:n/restore', 'POST /:id/frame', 'POST /:id/estimate', 'POST /:id/run', 'GET /:id/job']);
    // Export is the one exception: a sealed build's file can be read in a text editor, and the export dialog says so (plan 2.6).
    const elsewhere = new Set(['GET /:id/export', 'GET /card-source', 'POST /from-card', 'POST /import', 'POST /', 'POST /from-draft/:draftId', 'POST /from-campaign/:campaignId', 'DELETE /:id', 'DELETE /:id/versions/:n', 'POST /:id/proposals/:proposalId/accept', 'DELETE /:id/proposals/:proposalId']);
    for (const route of BUILD_ROUTE_TABLE) assert.ok(checked.has(route) || elsewhere.has(route), `a new route ${route} needs a sealed check`);
});

test('a kept build exported and imported again keeps its layout and compiles to the same world', async t => {
    const server = await startServer(t);
    answerWorld(server);
    const draft = await drawSurprise(server);
    const kept = await call(server, 'POST', `/builds/from-draft/${draft.id}`, {});
    const file = await call(server, 'GET', `/builds/${kept.data.build.id}/export`);
    assert.equal(file.status, 200);
    assert.deepEqual(file.data.layout, storedBuild(server.root, kept.data.build.id).build.origin.layout);
    const imported = await call(server, 'POST', '/builds/import', file.data);
    assert.equal(imported.status, 201, JSON.stringify(imported.data));
    const again = storedBuild(server.root, imported.data.build.id).build;
    assert.equal(again.origin.kind, 'import');
    assert.deepEqual(again.origin.layout, file.data.layout);
    assert.equal(playable(compileBuild(again).world), playable(readDraftWorld(server.root, draft.id)));
});

test('a kept surprise for the player\'s own world keeps its one fact and compiles to the same world', async t => {
    const server = await startServer(t);
    answerOwnWorld(server);
    const draft = await drawSurprise(server, { instructions: 'A quiet harbour of my own, with a lighthouse.' });
    const world = readDraftWorld(server.root, draft.id);
    assert.equal(readDraft(server.root, draft.id).scenario.genre, 'open-table');
    assert.equal(world.sealed.facts.length, 1);
    const kept = await call(server, 'POST', `/builds/from-draft/${draft.id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.deepEqual(build.parts.facts.value, [world.sealed.facts[0].text]);
    assert.equal(build.parts.ally.status, 'empty');
    const compiled = compileBuild(build);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
    assert.equal(playable(compiled.world), playable(world));
});

// ---------------------------------------------------------------- 'Build out' and 'Keep as a build' (M10)

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };

async function campaignView(server, id) {
    const view = await call(server, 'GET', `/campaigns/${id}`);
    assert.equal(view.status, 200, JSON.stringify(view.data));
    return view.data;
}

/** A campaign begun from one of the player's own scenarios: its world written at Begin by the model. */
async function worldgenCampaign(server) {
    const copied = await call(server, 'POST', '/scenarios/crown-of-thistles/copy');
    const scenario = copied.data.scenario;
    const own = await call(server, 'POST', '/scenarios', { scenario: { ...scenario, id: undefined, title: 'Thorn Road', prebuiltWorld: null } });
    assert.equal(own.status, 201, JSON.stringify(own.data));
    const made = await call(server, 'POST', '/drafts', { scenarioId: own.data.scenario.id });
    let view = (await call(server, 'POST', `/drafts/${made.data.draft.id}/world`, { revision: made.data.draft.revision })).data;
    for (let i = 0; i < 500 && !view.draft.worldReady; i += 1) {
        await testing.idle();
        view = (await call(server, 'GET', `/drafts/${made.data.draft.id}`)).data;
    }
    assert.equal(view.draft.worldReady, true, JSON.stringify(view.draft));
    const begun = await call(server, 'POST', `/drafts/${view.draft.id}/begin`, { revision: view.draft.revision, ...CHARACTER });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    return begun.data.campaignId;
}

async function forfeit(server, id) {
    const view = await campaignView(server, id);
    const ended = await call(server, 'POST', `/campaigns/${id}/forfeit`, { seq: view.state.seq, confirm: 'forfeit' });
    assert.equal(ended.status, 202, JSON.stringify(ended.data));
    await testing.idle();
    assert.equal(fs.existsSync(archiveDir(server.root, id)), true);
}

const registerBytes = server => fs.readFileSync(registerPath(server.root), 'utf8');

test('every bundled world, built out, compiles to the very same world; one made in code keeps its premise', async t => {
    for (const [id, { scenario, world }] of Object.entries(bundledScenarios().entries)) {
        const input = bundledWorldInput(scenario);
        const kept = keptBuild({ world, input, premise: keptPremise(world, input, scenario), by: { kind: 'scenario', label: '' } });
        const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'other-seed', at: '2026-12-21T10:00:00.000Z', origin: { kind: 'scenario', layout: kept.layout }, parts: kept.parts });
        const compiled = compileBuild(build);
        if (id === 'the-lantern-below') {
            assert.equal(compiled.ok, false, 'The Lantern Below is laid out in code, not over the skeleton');
            continue;
        }
        assert.equal(compiled.ok, true, `${id}: ${JSON.stringify(compiled.errors)}`);
        assert.equal(playable(compiled.world), playable(world), id);
        if (id === 'doors-at-six') {
            const skeleton = buildSkeleton(build);
            assert.deepEqual(skeleton.places.map(place => place.actions.length), [5, 5, 5, 4, 5, 4]);
            assert.deepEqual(skeleton.encounters, []);
            assert.deepEqual(skeleton.bestiary, []);
        }
    }
    const server = await startServer(t);
    const lantern = await call(server, 'POST', '/builds', { scenarioId: 'the-lantern-below' });
    assert.equal(lantern.status, 201, JSON.stringify(lantern.data));
    assert.deepEqual(lantern.data.notices, [WORLD_UNKEPT_NOTICE]);
    const stored = storedBuild(server.root, lantern.data.build.id).build;
    assert.equal(stored.sealed, false);
    assert.deepEqual(PART_IDS.filter(part => stored.parts[part].status !== 'empty'), ['premise']);
});

test('Build out of a copy of a bundled adventure keeps its whole world, sealed unless the player asks to see it', async t => {
    const server = await startServer(t);
    const copied = await call(server, 'POST', '/scenarios/crown-of-thistles/copy');
    const id = copied.data.scenario.id;
    const sealed = await call(server, 'POST', '/builds', { scenarioId: id });
    assert.equal(sealed.status, 201, JSON.stringify(sealed.data));
    const build = storedBuild(server.root, sealed.data.build.id).build;
    assert.equal(build.sealed, true);
    assert.equal(build.origin.scenarioId, id);
    assert.equal(build.origin.layout.seed, 'bundled|crown-of-thistles');
    assert.equal(build.origin.layout.foes, 'stock');
    assert.equal(compileBuild(build).ok, true);
    // The same world word for word; only the title is the copy's own.
    const bundled = bundledScenarios().entries['crown-of-thistles'].world;
    assert.equal(build.title, 'Crown of Thistles (copy)');
    assert.equal(playable(compileBuild(build).world), playable({ ...bundled, public: { ...bundled.public, title: 'Crown of Thistles (copy)' } }));
    const json = JSON.stringify(sealed.data);
    for (const secret of secretsOf(bundledScenarios().entries['crown-of-thistles'].world)) assert.equal(json.includes(secret), false, secret);
    const open = await call(server, 'POST', '/builds', { scenarioId: id, sealed: false });
    assert.equal(open.data.build.sealed, false);
    assert.equal(open.data.build.parts.core.value.digest, build.parts.core.value.digest);
    // A scenario whose world is written at Begin still builds out its premise alone, open.
    const own = await call(server, 'POST', '/scenarios', { scenario: { ...copied.data.scenario, id: undefined, title: 'Thorn Road', prebuiltWorld: null } });
    const premiseOnly = await call(server, 'POST', '/builds', { scenarioId: own.data.scenario.id, sealed: true });
    assert.equal(premiseOnly.data.build.sealed, false);
    assert.equal(premiseOnly.data.build.parts.core.status, 'empty');
});

test('Keep as a build: an ended campaign\'s start recompiles to the byte-identical world, plays, and leaves Play again and the Campaign Register as they were', async t => {
    const server = await startServer(t);
    answerWorld(server);
    const id = await worldgenCampaign(server);
    const dir = campaignDir(server.root, id);
    const meta = readCampaignMeta(dir);
    assert.ok(meta.worldInput?.seed, 'Begin records the input the world was laid out over');
    assert.equal(meta.frozen.worldInput, undefined);
    const world = readWorld(dir);
    assert.deepEqual(world.sealed.cast.map(person => person.name), PEOPLE);
    const opening = (await campaignView(server, id)).state.opening.text;
    assert.ok(opening);
    await forfeit(server, id);

    const register = registerBytes(server);
    const kept = await call(server, 'POST', `/builds/from-campaign/${id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    assert.deepEqual(kept.data.notices, []);
    assert.equal(registerBytes(server), register, 'the Campaign Register is not written');
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.equal(build.sealed, false);
    assert.deepEqual(build.origin, { kind: 'campaign', campaignId: id, layout: { seed: meta.worldInput.seed, cast: world.sealed.cast.map(person => person.id), cover: world.public.cover } });
    assert.equal(build.parts.opening.value.pinned.text, opening.trim());
    assert.equal(build.setup.tier, 'alley-cat');
    assert.equal(build.setup.length, 'standard');
    const compiled = compileBuild(build);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
    // Byte for byte: everything the world holds, apart from the note of who made it.
    assert.equal(playable(compiled.world), playable(world));

    // It plays: a new setup on the same world, with no world-writing call.
    const before = server.model.requests.length;
    const play = await call(server, 'POST', '/drafts', { buildId: build.id });
    assert.equal(play.status, 201, JSON.stringify(play.data));
    assert.equal(play.data.draft.worldReady, true);
    assert.equal(playable(readDraftWorld(server.root, play.data.draft.id)), playable(world));
    assert.equal(server.model.requests.slice(before).some(request => /worldgen-/.test(String(request.stepNamespace ?? ''))), false);
    // 'Play again' is unchanged.
    const again = await call(server, 'POST', `/archive/${id}/restart`, { from: 'beginning', requestId: 'keep-then-restart-1', confirm: true });
    assert.equal(again.status, 201, JSON.stringify(again.data));
});

test('a running campaign is kept only sealed and only its beginning, and the Campaign Register is not written', async t => {
    const server = await startServer(t);
    const begun = await call(server, 'POST', '/begin', { scenarioId: 'crown-of-thistles', ...CHARACTER });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    const id = begun.data.campaignId;
    assert.equal(readCampaignMeta(campaignDir(server.root, id)).worldInput.seed, 'bundled|crown-of-thistles');
    const register = registerBytes(server);
    const kept = await call(server, 'POST', `/builds/from-campaign/${id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    assert.equal(registerBytes(server), register);
    assert.equal(kept.data.build.sealed, true);
    const world = readWorld(campaignDir(server.root, id));
    for (const secret of secretsOf(world)) assert.equal(JSON.stringify(kept.data).includes(secret), false, secret);
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.equal(playable(compileBuild(build).world), playable(world));
    // Only the beginning: the world and the first scene, no turn, no save.
    assert.equal(build.parts.opening.value.pinned.text, (await campaignView(server, id)).state.opening.text.trim());
    assert.deepEqual(build.plays, []);
    assert.equal(JSON.stringify(build).includes('"turns"'), false);
    assert.equal((await call(server, 'POST', '/builds/from-campaign/abcdefghijklmnopqrst', {})).status, 404);
});

test('a campaign begun before worlds kept their layout keeps its premise, or its whole world when that world was bundled', async t => {
    const server = await startServer(t);
    answerWorld(server);
    const id = await worldgenCampaign(server);
    const file = path.join(campaignDir(server.root, id), 'campaign.json');
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete meta.worldInput;
    fs.writeFileSync(file, JSON.stringify(meta, null, 2));
    const kept = await call(server, 'POST', `/builds/from-campaign/${id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    assert.deepEqual(kept.data.notices, [WORLD_UNKEPT_NOTICE]);
    const build = storedBuild(server.root, kept.data.build.id).build;
    assert.deepEqual(PART_IDS.filter(part => build.parts[part].status !== 'empty'), ['premise']);
    assert.equal(build.origin.layout, undefined);
    assert.equal(build.parts.premise.value.title, readWorld(campaignDir(server.root, id)).public.title);

    const bundled = (await call(server, 'POST', '/begin', { scenarioId: 'crown-of-thistles', ...CHARACTER })).data.campaignId;
    await testing.idle();
    const bundledFile = path.join(campaignDir(server.root, bundled), 'campaign.json');
    const old = JSON.parse(fs.readFileSync(bundledFile, 'utf8'));
    delete old.worldInput;
    fs.writeFileSync(bundledFile, JSON.stringify(old, null, 2));
    const whole = await call(server, 'POST', `/builds/from-campaign/${bundled}`, {});
    assert.deepEqual(whole.data.notices, []);
    assert.equal(playable(compileBuild(storedBuild(server.root, whole.data.build.id).build).world), playable(readWorld(campaignDir(server.root, bundled))));
});
