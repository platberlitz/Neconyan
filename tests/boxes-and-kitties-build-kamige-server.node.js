// Kamige builds through the real server (milestone V9): made, listed, changed, moved, played and deleted.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { kamigeSettings } from '../src/boxes-and-kitties/builder/kamige-parts.js';
import { makeProposal, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import * as buildStore from '../src/boxes-and-kitties/store/builds.js';
import { readBuildFile } from '../src/boxes-and-kitties/builder/transfer.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { readReading } from '../src/boxes-and-kitties/store/reading.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';
import { castGuestIdForAvatar } from '../src/boxes-and-kitties/cast-library.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { finish, requestId } from './boxes-and-kitties-kamige-tellings.js';

const BAKERY = bundledKamige().entries['kneading-you'];
const SECRET = 'noor-works-for-the-landlord';
const fileOf = id => JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8'));

const make = async (server, scenarioId, sealed = false) => (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId, ...(sealed ? {} : { sealed }) })).build;
const put = (server, { id, revision }, parts) => call(server, 'PUT', `/builds/${id}`, { revision, parts: Object.fromEntries(Object.entries(parts).map(([part, value]) => [part, { value }])) });
const said = ({ data }) => data.message;
const album = async (server, id) => (await ok(server, 'GET', '/kamige/album')).kamige.find(entry => entry.id === id);

async function beginBuild(server, buildId) {
    let { draft } = await ok(server, 'POST', '/drafts', { buildId });
    if (!draft.worldReady) await ok(server, 'POST', `/drafts/${draft.id}/world`, { revision: draft.revision });
    for (let tries = 0; tries < 200 && !draft.worldReady; tries++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        ({ draft } = await ok(server, 'GET', `/drafts/${draft.id}`));
    }
    const { scenario } = draft;
    return (await ok(server, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: scenario.recommendedTier, length: scenario.length,
    })).campaignId;
}

/** Every text and name the parts hold, long enough not to turn up by chance. */
const textsIn = value => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []).filter(text => text.length > 9);

describe('A kamige build on the server', () => {
    it('is made as a kamige, listed apart from campaigns, and keeps its kind', async t => {
        const server = await startServer(t);
        const mine = (await ok(server, 'POST', '/builds', { kind: 'kamige', title: 'Mine' })).build;
        const campaign = (await ok(server, 'POST', '/builds', { title: 'A campaign' })).build;
        assert.deepEqual([mine.kind, campaign.kind], ['kamige', 'campaign']);
        const listed = async query => (await ok(server, 'GET', `/builds${query}`)).builds.map(build => build.id);
        assert.deepEqual([await listed('?kind=kamige'), await listed('?kind=campaign'), await listed('')], [[mine.id], [campaign.id], [campaign.id]]);
        assert.equal((await call(server, 'POST', '/builds', { kind: 'novel' })).status, 400);
        assert.equal((await call(server, 'GET', '/builds?kind=novel')).status, 400);
        const copy = (await ok(server, 'POST', `/builds/${mine.id}/copy`, {})).build;
        assert.equal(copy.kind, 'kamige');
        assert.equal((await put(server, campaign, { scenes: { scenes: [], flags: [] } })).status, 400, 'a campaign has no scenes');
    });

    it('hides everything but the premise while it is sealed', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'twelve-for-supper', true);
        const { parts, brief } = buildFromKamige(fileOf('twelve-for-supper'));
        const shown = JSON.stringify([await ok(server, 'GET', `/builds/${id}`), await ok(server, 'GET', '/builds?kind=kamige')]);
        const { title, pitch } = parts.premise.value;
        const secret = [...textsIn({ ...parts, premise: null }).filter(text => text !== 'scenario'), ...brief.kamige.bonded].filter(text => !`${title} ${pitch}`.includes(text));
        assert.ok(secret.length > 300);
        assert.deepEqual(secret.filter(text => shown.includes(JSON.stringify(text).slice(1, -1))), []);
    });

    it('travels word for word, and takes nothing of its plays along', async t => {
        const server = await startServer(t);
        for (const scenarioId of ['kneading-you', 'twelve-for-supper']) {
            const { id } = await make(server, scenarioId);
            const played = scenarioId === 'kneading-you' ? await beginBuild(server, id) : null;
            const file = await ok(server, 'GET', `/builds/${id}/export`);
            for (const key of ['plays', 'versions', 'album', 'saves', 'compiled', 'revision', 'id']) assert.equal(key in file, false, key);
            if (played) assert.equal(JSON.stringify(file).includes(played), false);
            const { build: from } = await ok(server, 'GET', `/builds/${id}`);
            const imported = await ok(server, 'POST', '/builds/import', file);
            assert.deepEqual([imported.build.kind, imported.invalid, imported.build.plays.length], ['kamige', [], 0]);
            assert.notEqual(imported.build.id, id);
            const words = build => Object.fromEntries(Object.entries(build.parts).map(([part, record]) => [part, record.value]));
            assert.deepEqual(words(imported.build), words(from));
            assert.deepEqual(imported.build.brief, from.brief);
        }
    });

    it('refuses what it cannot keep, says why, and stays as it was', async t => {
        const server = await startServer(t);
        const build = await make(server, 'twelve-for-supper');
        const script = build.parts.script.value;
        const deep = levels => (levels ? { all: [deep(levels - 1)] } : { route: 'own' });
        const line = { tag: 'narrate', text: 'x'.repeat(600) };
        const long = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`scene-${index}`, { lines: Array.from({ length: 40 }, () => line) }]));
        for (const [parts, reason] of [
            [{ script: { ...script, scenes: long } }, /1,200,000 characters/],
            [{ endings: build.parts.endings.value.map(ending => ({ ...ending, when: deep(20) })) }, /nested too deeply/],
            [{ scenes: { scenes: [{ id: 'Not An Id' }], flags: [] } }, /name the game cannot use/],
            [{ talks: { supper: 'not a list' } }, /wrong kind/],
            [{ bonds: { people: JSON.parse('{"__proto__":{"age":"30"}}') } }, /name the game cannot use/],
        ]) {
            const refused = await put(server, build, parts);
            assert.equal(refused.status, 400, `${reason}`);
            assert.match(said(refused), reason);
        }
        const after = (await ok(server, 'GET', `/builds/${build.id}`)).build;
        assert.deepEqual([after.revision, after.parts], [build.revision, build.parts]);
    });

    it('asks for another look at the script of the changed scene, and of no other', async t => {
        const server = await startServer(t);
        let build = await make(server, 'twelve-for-supper');
        const change = async parts => {
            const answer = await ok(server, 'PUT', `/builds/${build.id}`, { revision: build.revision, parts: Object.fromEntries(Object.entries(parts).map(([part, value]) => [part, { value }])) });
            build = answer.build;
            return [answer.staleScenes ?? [], build.parts.script.status];
        };
        const valueOf = part => structuredClone(build.parts[part].value);
        const asked = scene => {
            const scenes = valueOf('scenes');
            scenes.scenes.find(entry => entry.id === scene).decisions[0].prompt += ' Quickly?';
            return { scenes };
        };
        const written = scene => {
            const script = valueOf('script');
            script.scenes[scene].lines[0].text += ' Again.';
            return { script };
        };
        const [first, second] = valueOf('scenes').scenes.filter(scene => scene.decisions?.length && valueOf('script').scenes[scene.id]?.lines?.length).map(scene => scene.id);
        assert.deepEqual(await change({ facts: [...valueOf('facts'), 'The clock is slow.'] }), [[], 'drafted'], 'a fact is not what a scene is written against');
        assert.deepEqual(await change(asked(first)), [[first], 'stale']);
        const both = await change(asked(second));
        assert.deepEqual([both[0].sort(), both[1]], [[first, second].sort(), 'stale']);
        assert.deepEqual(await change(written(second)), [[first], 'stale'], 'the other scene still waits');
        assert.deepEqual(await change(written(first)), [[], 'edited']);

        // Relevant facts, earlier reveals and pinned sample mark dependent scenes stale.
        const current = (await ok(server, 'GET', `/builds/${build.id}`)).build;
        const talks = structuredClone(current.parts.talks.value);
        const facts = structuredClone(current.parts.facts.value);
        const targetFactIndex = facts.length - 1;
        const takenIds = new Set(facts.map(f => (typeof f === 'object' ? f?.id : null)).filter(Boolean));
        let nextId = 1;
        while (takenIds.has(`fact-${nextId}`)) nextId += 1;
        const targetFactId = typeof facts[targetFactIndex] === 'object' ? facts[targetFactIndex].id : `fact-${nextId}`;
        const firstScene = current.parts.scenes.value.scenes[0];
        const secondScene = current.parts.scenes.value.scenes[1];
        const openerId = firstScene.present[0];
        talks[firstScene.id] = [
            ...(talks[firstScene.id] ?? []),
            { id: 'reveal-for-freshness', npc: openerId, label: 'Ask about the cellar', gist: 'She tells you.', effects: [{ type: 'fact.reveal', id: targetFactId }] },
        ];
        const [afterEarlierReveal, statusAfterReveal] = await change({ talks });
        assert.ok(afterEarlierReveal.includes(secondScene.id), 'adding an earlier reveal marks downstream scene stale');
        assert.equal(statusAfterReveal, 'stale');

        await change({ script: (await ok(server, 'GET', `/builds/${build.id}`)).build.parts.script.value });
        facts[targetFactIndex] = typeof facts[targetFactIndex] === 'object'
            ? { ...facts[targetFactIndex], text: 'The cellar key was filed down on Tuesday night.' }
            : 'The cellar key was filed down on Tuesday night.';
        const [afterRelevantFact] = await change({ facts });
        assert.ok(afterRelevantFact.includes(firstScene.id) && afterRelevantFact.includes(secondScene.id), 'editing a revealed fact marks scenes relying on it stale');

        const beforePin = (await ok(server, 'GET', `/builds/${build.id}`)).build;
        await change({ script: beforePin.parts.script.value });
        const [afterPin, statusAfterPin] = await change({ opening: { direction: beforePin.parts.opening.value.direction, pinned: { text: '@narrate: Frost clings to the brass bell.' } } });
        assert.ok(afterPin.length > 0, 'pinning a sample scene marks written scenes stale');
        assert.equal(statusAfterPin, 'stale');
    });

    it('keeps the longest script it allows, and refuses one that is too long or too heavy', async t => {
        const server = await startServer(t);
        const build = await make(server, 'kneading-you');
        const line = size => ({ tag: 'say', speaker: 'tobias-toby-penhallow', expression: 'neutral', text: 'word '.repeat(200).slice(0, size - 1) + '.' });
        const script = (lines, size, after = 0) => ({
            ...build.parts.script.value,
            hearts: {},
            scenes: Object.fromEntries(Array.from({ length: 72 }, (_, scene) => [`scene-${scene}`, {
                lines: Array.from({ length: lines }, () => line(size)),
                after: Object.fromEntries(Array.from({ length: after }, (_unused, group) => [`question:answer-${group}`, Array.from({ length: 8 }, () => line(size))])),
            }])),
        });
        const whole = await put(server, build, { script: script(27, 600) });
        assert.equal(whole.status, 200, said(whole));
        const file = await ok(server, 'GET', `/builds/${build.id}/export`);
        assert.equal((await ok(server, 'POST', '/builds/import', file)).build.kind, 'kamige');
        const now = whole.data.build;
        const long = await put(server, now, { script: script(28, 600) });
        assert.deepEqual([long.status, /1,200,000 characters/.test(said(long))], [400, true]);
        const heavy = await put(server, now, { script: script(40, 109, 14) });
        assert.equal(heavy.status, 413);
        assert.match(said(heavy), /larger than 2 MiB.*Shorten some scenes of the script/);
        file.parts.script.value = script(28, 600);
        const imported = await call(server, 'POST', '/builds/import', file);
        assert.deepEqual([imported.status, /1,200,000 characters/.test(said(imported))], [400, true]);
        assert.equal((await ok(server, 'GET', `/builds/${build.id}`)).build.revision, now.revision);
    });

    it('is refused at Play with what to change, never with a crash', async t => {
        const server = await startServer(t);
        const cases = [
            ['routes', () => ({ lock: {}, routes: [] }), /still needs .*[Rr]outes/],
            ['endings', value => value.map((ending, index) => (index ? ending : { ...ending, id: 'early-bird' })), /'early-bird'.*starts with 'early-'/],
            ['script', value => {
                const [scene] = Object.keys(value.scenes);
                value.scenes[scene].lines[0].recalls = 'bryony-scratches';
                return value;
            }, /may not have heard it/],
            ['testimonies', value => {
                value.testimonies[0].routes.costly.effects = [{ type: 'resolve', value: -3, source: 'nerve' }];
                return value;
            }, /costly way/],
        ];
        for (const [part, change, reason] of cases) {
            const build = await make(server, 'twelve-for-supper');
            const changed = await put(server, build, { [part]: change(structuredClone(build.parts[part].value)) });
            assert.equal(changed.status, 200, `${part}: ${said(changed)}`);
            const refused = await call(server, 'POST', '/drafts', { buildId: build.id });
            assert.equal(refused.status, 409, part);
            assert.match(said(refused), reason);
        }
        await ok(server, 'GET', '/overview?kind=kamige');
        const campaign = (await ok(server, 'POST', '/builds', { title: 'Plain' })).build;
        const writing = await call(server, 'POST', `/builds/${campaign.id}/run`, { revision: 1, action: 'write', parts: ['scenes'] });
        assert.deepEqual([writing.status, writing.data.error], [400, 'bad_part'], 'a campaign has no scenes to write');
    });

    it('plays to an ending, keeps an Album of its own and is remembered in the next telling', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        const { id } = await make(server, 'kneading-you');
        const exported = async () => JSON.stringify(await ok(server, 'GET', `/builds/${id}/export`));
        const unplayed = await exported();
        const first = await beginBuild(server, id);
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const found = await album(server, id);
        assert.deepEqual([found.title, found.total, found.endings.map(ending => ending.title)], ['Kneading You', 8, ['Both Names on the Door']]);
        assert.deepEqual((await album(server, 'kneading-you')).endings, [], 'the bundled story has an Album of its own');
        const next = await ok(server, 'POST', `/archive/${first}/restart`, { from: 'beginning', requestId: requestId(), confirm: true });
        for (const run of [next.id, await beginBuild(server, id)]) {
            const { carried } = openRun({ root }, run).state.kamige;
            assert.deepEqual([carried.telling, carried.routes, carried.facts.includes(SECRET)], [2, ['toby'], true]);
        }

        const read = readReading(root, id);
        assert.ok(Object.keys(read).length, 'something was read');
        const file = await exported();
        assert.equal(file, unplayed, 'no play, Album, carried fact or reading record goes into the file');
        const words = JSON.stringify(Object.values(read)).match(/"[0-9a-f]{8,}"/g) ?? [];
        // The story's own remembered lines ask for a "carried" fact by name; what a player carries is a set.
        assert.deepEqual([first, next.id, '"carried":{', '"telling":2', '"runs"', '"plays"', '"forgotten"', ...words].filter(word => file.includes(word)), []);

        const asked = await call(server, 'DELETE', `/builds/${id}`);
        assert.deepEqual([asked.status, asked.data.error], [409, 'album_choice']);
        assert.match(said(asked), /^Forget its Album too\? If you keep it, the endings you found stay in your Album\./);
        await ok(server, 'GET', `/builds/${id}`);
        await ok(server, 'DELETE', `/builds/${id}`, { album: 'keep' });
        assert.equal((await call(server, 'GET', `/builds/${id}`)).status, 404);
        const kept = await album(server, id);
        assert.deepEqual([kept.title, kept.total, kept.endings.length], ['Kneading You', 8, 1]);
        await ok(server, 'GET', `/campaigns/${next.id}`);
        await ok(server, 'GET', `/archive/${first}`);
    });

    it('takes its Album with it when that is asked for, and asks nothing when there is none', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'kneading-you');
        const run = await beginBuild(server, id);
        finish(featureRoot(server.accountRoot), run, BAKERY, 'a-very-good-reference');
        await ok(server, 'DELETE', `/builds/${id}`, { album: 'forget' });
        assert.equal(await album(server, id), undefined);
        await ok(server, 'GET', `/archive/${run}`);
        await ok(server, 'DELETE', `/builds/${(await make(server, 'kneading-you')).id}`);
    });
});

describe('An imported kamige file', () => {
    const { build } = newBuild({ id: ID, seed: 'seed', at: AT, ...buildFromKamige(fileOf('twelve-for-supper')) });
    const file = () => structuredClone({
        schema: 'bk.build-file/2', kind: 'kamige', title: build.title, sealed: false, seed: build.seed, layout: build.origin.layout, brief: build.brief, interview: build.interview, setup: build.setup, cards: [],
        parts: Object.fromEntries(Object.entries(build.parts).map(([part, { value, status, locked }]) => [part, { value, status, locked }])),
    });
    const GARBAGE = [null, 0, -1, 1e308, '', 'x', 'x'.repeat(5000), true, [], {}, [[[]]], { all: [] }, { when: 'x' }, ['constructor'], { constructor: 1 }];

    it('is kept or refused with a reason, whatever has been done to it', () => {
        // The same places and values each time, so a failure can be read again.
        let seed = 7;
        const next = max => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return Math.floor(seed / 65536) % max;
        };
        const seen = { kept: 0, refused: 0 };
        for (let n = 0; n < 150; n++) {
            const changed = file();
            let at = changed.parts;
            const path = [];
            for (let depth = 1 + next(12); depth > 0; depth--) {
                const keys = Object.keys(at);
                if (!keys.length) break;
                const key = keys[next(keys.length)];
                path.push(key);
                if (depth === 1 || !at[key] || typeof at[key] !== 'object') {
                    at[key] = GARBAGE[next(GARBAGE.length)];
                    break;
                }
                at = at[key];
            }
            try {
                const { init } = readBuildFile(changed);
                const made = newBuild({ id: ID, seed: 'seed', at: AT, ...init });
                compileBuild(made.build);
                seen.kept++;
            } catch (error) {
                assert.ok(error.status >= 400 && error.status < 500 && error.message.length > 20, `${path.join('.')}: ${error.stack}`);
                seen.refused++;
            }
        }
        assert.ok(seen.kept > 10 && seen.refused > 10, JSON.stringify(seen));
    });

    it('is refused when it is nested without end', () => {
        const changed = file();
        let inner = {};
        for (let n = 0; n < 5000; n++) inner = { all: [inner] };
        changed.parts.endings.value[0].when = inner;
        assert.throws(() => readBuildFile(changed), error => error.status === 400 && /nested too deeply/.test(error.message));
    });

    it('refuses a file nested far beyond any build, of either kind, without a crash', async t => {
        const server = await startServer(t);
        for (const head of ['"schema":"bk.build-file/2","kind":"kamige"', '"schema":"bk.build-file/2","kind":"campaign"', '"schema":"bk.build-file/1"']) {
            for (const depth of [100, 20000, 200000]) {
                const response = await fetch(`${server.url}/builds/import`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `{${head},"parts":${'['.repeat(depth)}${']'.repeat(depth)}}`,
                });
                assert.deepEqual([response.status, (await response.json()).message], [400, 'That file is nested too deeply to be a build. Export the build again, then import the new file.'], `${head} ${depth}`);
            }
        }
    });
});

describe('The switch that lets the last hearing end the story', () => {
    const switchOf = build => build.brief.kamige?.decisive;

    it('starts off in a new kamige, follows a bundled story, and stays as a saved build has it', async t => {
        const server = await startServer(t);
        const fresh = (await ok(server, 'POST', '/builds', { kind: 'kamige', title: 'Mine' })).build;
        assert.equal(switchOf(fresh), false);
        const sent = (await ok(server, 'POST', '/builds', { kind: 'kamige', brief: { kamige: { focus: 'mystery' } } })).build;
        assert.deepEqual([switchOf(sent), sent.brief.kamige.focus], [false, 'mystery']);
        const chosen = (await ok(server, 'POST', '/builds', { kind: 'kamige', brief: { kamige: { decisive: true } } })).build;
        assert.equal(switchOf(chosen), true);
        assert.equal(switchOf(await make(server, 'twelve-for-supper')), false, 'this story has no last hearing');

        const story = fileOf('twelve-for-supper');
        story.kamige.testimonies[0].decisive = true;
        assert.equal(switchOf(buildFromKamige(story)), true);

        const older = { ...fresh.brief.kamige };
        delete older.decisive;
        const saved = (await ok(server, 'PUT', `/builds/${fresh.id}`, { revision: fresh.revision, brief: { ...fresh.brief, kamige: older } })).build;
        assert.equal(switchOf(saved), undefined);
        assert.equal(kamigeSettings(saved).decisive, true, 'a build saved without a choice keeps what it had');
    });
});

describe('Somebody taken out of a kamige', () => {
    const naming = (value, id) => JSON.stringify(value).split(`"${id}"`).length - 1;
    const open = async server => {
        const made = await make(server, 'kneading-you');
        return ok(server, 'GET', `/builds/${made.id}`);
    };

    it('leaves nothing to the person who is added in the same save', async t => {
        const server = await startServer(t);
        const { build, names } = await open(server);
        const [gone, stays] = names.people;
        const cast = [...build.parts.cast.value.slice(1), { key: 'person-new001', name: 'Fran Newcomb', role: 'Baker', secret: 'Bakes at night.', disposition: 'neutral' }];
        const before = naming(build.parts.scenes.value, stays.id);
        const { data } = await put(server, build, { cast });
        const now = data.build.parts;
        const added = data.names.people.find(person => person.name === 'Fran Newcomb').id;
        for (const part of ['scenes', 'talks', 'bonds', 'routes', 'endings']) assert.equal(naming(now[part].value, added), 0, part);
        assert.equal(naming(now.scenes.value, stays.id), before, 'the others stay who they were');
        assert.ok(!now.scenes.value.scenes.some(scene => scene.present?.includes(gone.id)), 'nobody waits in a scene who is not in the story');
        assert.ok(!Object.hasOwn(now.bonds.value.people, gone.id));
        assert.ok(!data.build.brief.kamige.bonded.includes(gone.id));
    });

    it('still follows somebody who gets a new name while another one goes', async t => {
        const server = await startServer(t);
        const { build, names } = await open(server);
        const [, stays] = names.people;
        const before = naming(build.parts.scenes.value, stays.id);
        assert.ok(before > 0);
        const cast = structuredClone(build.parts.cast.value.slice(1));
        cast[0].name = 'Coco Newcomb';
        cast.push({ key: 'person-new002', name: 'Fran Newcomb', role: 'Baker', secret: 'Bakes at night.', disposition: 'neutral' });
        const { data } = await put(server, build, { cast });
        const id = data.names.people.find(person => person.name === 'Coco Newcomb').id;
        assert.equal(naming(data.build.parts.scenes.value, id), before);
    });

    it('keeps a scene on its action when the row above it goes and another is written', async t => {
        const server = await startServer(t);
        const { build, names } = await open(server);
        const checked = build.parts.scenes.value.scenes.flatMap(scene => scene.checked ?? [])[0];
        const { name } = names.actions.find(action => action.id === checked);
        const places = structuredClone(build.parts.places.value);
        const place = places.find(entry => entry.actions.some(action => action.text === name));
        const at = place.actions.findIndex(action => action.text === name);
        place.actions[at] = { ...place.actions[at], text: 'Read the guest book twice, slowly', skill: 'survival' };
        const other = place.actions.findIndex((_, row) => row !== at);
        place.actions.splice(other, 1);
        place.actions.push({ key: 'action-new001', skill: 'athletics', text: 'Carry the flour up' });
        const { data } = await put(server, build, { places });
        const now = data.build.parts.scenes.value.scenes.flatMap(scene => scene.checked ?? [])[0];
        assert.equal(data.names.actions.find(action => action.id === now)?.name, 'Read the guest book twice, slowly');
    });

    it('calls nothing stale because the names got their keys', async t => {
        const server = await startServer(t);
        const { build } = await open(server);
        const { data } = await put(server, build, { cast: build.parts.cast.value });
        assert.deepEqual(Object.entries(data.build.parts).filter(([, part]) => part.status === 'stale').map(([part]) => part), []);
    });
});

describe('A save that changes more than was typed', () => {
    it('says which points went when a meter did, and says nothing otherwise', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'kneading-you');
        let answer = await ok(server, 'GET', `/builds/${id}`);
        const { bonded } = answer.build.brief.kamige;
        const scene = answer.build.parts.scenes.value.scenes.find(entry => entry.present.some(npc => bonded.includes(npc)));
        const npc = scene.present.find(entry => bonded.includes(entry));
        const talks = structuredClone(answer.build.parts.talks.value);
        talks[scene.id] = [1, 2, 3].map(n => ({ id: `paid-${n}`, npc, kind: 'tell', label: `Say it ${n}`, gist: 'It is said.', effects: [{ type: 'meter.add', meter: 'trust', npc, amount: 2 }] }));
        const written = await put(server, answer.build, { talks });
        assert.equal(written.status, 200);
        assert.equal(written.data.notices, undefined);
        answer = written.data;
        const kamige = { ...answer.build.brief.kamige, meters: [{ id: 'trust', name: 'Trust', icon: 'shield', role: 'safety', scope: 'person' }] };
        const saved = await ok(server, 'PUT', `/builds/${id}`, { revision: answer.build.revision, brief: { ...answer.build.brief, kamige } });
        assert.equal(saved.notices.length, 1);
        assert.match(saved.notices[0], /^Some answers or lines paid more than the changed meters allow, so \d+ points were taken off in '/);
        assert.ok(saved.notices[0].includes(`'${scene.title}'`), saved.notices[0]);
    });
});

describe('A build that shows exact numbers', () => {
    it('begins with them shown, and leaves the choice to the player afterwards', async t => {
        const server = await startServer(t);
        for (const exactNumbers of [true, false]) {
            const made = await make(server, 'kneading-you');
            const { build } = await ok(server, 'GET', `/builds/${made.id}`);
            await ok(server, 'PUT', `/builds/${made.id}`, { revision: build.revision, brief: { ...build.brief, kamige: { ...build.brief.kamige, exactNumbers } } });
            const id = await beginBuild(server, made.id);
            const { state } = await ok(server, 'GET', `/campaigns/${id}`);
            assert.equal(state.table.exactMeters, exactNumbers);
            await ok(server, 'PUT', `/campaigns/${id}/table`, { seq: state.seq, exactMeters: !exactNumbers });
            assert.equal((await ok(server, 'GET', `/campaigns/${id}`)).state.table.exactMeters, !exactNumbers);
        }
    });
});

describe('A condition on a scene or a line', () => {
    it('is said in words the writer knows, and only for an open build', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'kneading-you');
        const answer = await ok(server, 'GET', `/builds/${id}`);
        const words = Object.values(answer.conditions);
        assert.ok(words.length > 0);
        for (const text of words) assert.doesNotMatch(text, /undefined|null|\[object|does not know|[a-z]-[a-z]+-[a-z]/, text);
        const { build } = answer;
        const scenes = structuredClone(build.parts.scenes.value);
        const npc = answer.names.people[0].id;
        scenes.scenes[0].when = { all: [{ meter: 'trust', npc, op: '>=', value: 3 }, { not: { route: npc } }] };
        assert.equal((await put(server, build, { scenes })).status, 200);
        const said = Object.entries((await ok(server, 'GET', `/builds/${id}`)).conditions).find(([key]) => key.includes('"trust"') && key.includes('"not"'));
        const person = build.parts.cast.value[0].name;
        assert.ok(said[1].startsWith(`Trust with ${person} is at least 3 and it is not so that the route is '`), said[1]);
        const sealed = await make(server, 'kneading-you', true);
        assert.equal((await ok(server, 'GET', `/builds/${sealed.id}`)).conditions, undefined);
    });
});

describe('An invited character with a route of their own', () => {
    it('is named in the words of a condition and of a new price, in the very save that invites them', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'twelve-for-supper');
        const { build } = await ok(server, 'GET', `/builds/${id}`);
        const guest = castGuestIdForAvatar('mira.png');
        const { revision, manifestHash, id: selection } = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
        const scenes = structuredClone(build.parts.scenes.value);
        scenes.scenes[0].when = { all: [{ meter: 'trust', npc: guest, op: '>=', value: 3 }, { route: guest }] };
        const routes = structuredClone(build.parts.routes.value);
        routes.routes.push({ id: guest, npc: guest, title: 'The Lantern Road' });
        const saved = await ok(server, 'PUT', `/builds/${id}`, {
            revision: build.revision,
            setup: { ...build.setup, castSelection: { id: selection, revision, manifestHash } },
            // Only people pay here, so the costly way of a hearing with somebody else has to name one of them.
            brief: { ...build.brief, kamige: { ...build.brief.kamige, bonded: [guest], meters: [{ id: 'trust', name: 'Trust', icon: 'shield', role: 'safety', scope: 'person' }] } },
            parts: { scenes: { value: scenes }, routes: { value: routes } },
        });
        const said = Object.entries(saved.conditions).find(([key]) => key.includes(guest) && key.includes('"trust"'))[1];
        assert.match(said, /with Mira is at least 3 and the route is 'The Lantern Road'$/);
        assert.ok(saved.notices.some(notice => notice.includes(' from Mira, because')), JSON.stringify(saved.notices));
    });
});

describe('What a story warns of', () => {
    const { description } = bundledKamige().entries['twelve-for-supper'].card;

    it('stays with a build, sealed or open, through copy, export, import and play', async t => {
        assert.match(description, /Content level: Grim\. Murder, blood and gore/);
        const server = await startServer(t);
        const { build: sealed } = await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper' });
        assert.equal(sealed.sealed, true);
        const { build: copy } = await ok(server, 'POST', `/builds/${sealed.id}/copy`, {});
        const { build: open } = await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        const file = await ok(server, 'GET', `/builds/${open.id}/export`);
        assert.equal(file.parts.premise.value.description, description);
        const { build: imported, advisories } = await ok(server, 'POST', '/builds/import', file);
        assert.deepEqual(advisories, []);

        const cards = (await ok(server, 'GET', '/builds?kind=kamige')).builds;
        for (const build of [sealed, copy, open, imported]) {
            assert.equal(build.parts.premise.value.description, description);
            assert.equal(cards.find(card => card.id === build.id).description, description);
            const { draft } = await ok(server, 'POST', '/drafts', { buildId: build.id });
            assert.equal(draft.scenario.description, description, 'it is there on the way to Begin');
        }
    });

    it('may be missing: an older file still loads, and nothing is made up', async t => {
        const server = await startServer(t);
        const { build } = await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'kneading-you', sealed: false });
        const file = await ok(server, 'GET', `/builds/${build.id}/export`);
        delete file.parts.premise.value.description;
        const { build: older } = await ok(server, 'POST', '/builds/import', file);
        assert.equal('description' in older.parts.premise.value, false);
        assert.equal('description' in (await ok(server, 'GET', '/builds?kind=kamige')).builds.find(card => card.id === older.id), false);
        assert.equal((await call(server, 'POST', '/drafts', { buildId: older.id })).status, 201);
    });
});

describe('Locked parts refuse automatic adjustments', () => {
    it('rejects a meter replacement when a locked part would be rewritten', async t => {
        const server = await startServer(t);
        const made = await make(server, 'kneading-you');
        const locked = (await ok(server, 'PUT', `/builds/${made.id}`, { revision: made.revision, parts: { scenes: { locked: true } } })).build;
        const before = structuredClone(locked.parts.scenes.value);
        const meters = locked.brief.kamige.meters.map(meter => (meter.id === 'heart'
            ? { id: 'spark', name: 'Spark', icon: 'sparkles', role: 'bond', scope: 'person' }
            : meter));
        const res = await call(server, 'PUT', `/builds/${locked.id}`, {
            revision: locked.revision,
            brief: { ...locked.brief, kamige: { ...locked.brief.kamige, meters } },
        });
        assert.equal(res.status, 409);
        assert.equal(res.data.error, 'part_locked');
        const after = (await ok(server, 'GET', `/builds/${locked.id}`)).build;
        assert.deepEqual(after.parts.scenes.value, before);
        assert.ok(after.brief.kamige.meters.some(meter => meter.id === 'heart'));
    });

    it('rejects a cast rename or removal when a locked part would be rewritten', async t => {
        const server = await startServer(t);
        const made = await make(server, 'kneading-you');
        const locked = (await ok(server, 'PUT', `/builds/${made.id}`, { revision: made.revision, parts: { scenes: { locked: true } } })).build;
        const before = structuredClone(locked.parts.scenes.value);
        const res = await call(server, 'PUT', `/builds/${locked.id}`, {
            revision: locked.revision,
            parts: { cast: { value: locked.parts.cast.value.slice(1) } },
        });
        assert.equal(res.status, 409);
        assert.equal(res.data.error, 'part_locked');
        const after = (await ok(server, 'GET', `/builds/${locked.id}`)).build;
        assert.deepEqual(after.parts.scenes.value, before);
        assert.equal(after.parts.cast.value.length, locked.parts.cast.value.length);
    });

    it('rejects accepting a cast suggestion when it would rewrite a locked part', async t => {
        const server = await startServer(t);
        const made = await make(server, 'kneading-you');
        const locked = (await ok(server, 'PUT', `/builds/${made.id}`, { revision: made.revision, parts: { scenes: { locked: true } } })).build;
        const root = featureRoot(server.accountRoot);
        const renamedCast = structuredClone(locked.parts.cast.value);
        renamedCast[0].name = 'Bryony Renamed';
        const withProp = await buildStore.updateBuild(root, locked.id, { at: AT }, current => makeProposal(current, {
            id: 'prop-cast-1',
            part: 'cast',
            after: renamedCast,
            by: { kind: 'model', label: 'Test' },
            at: AT,
        }));
        const before = structuredClone(withProp.parts.scenes.value);
        const res = await call(server, 'POST', `/builds/${locked.id}/proposals/prop-cast-1/accept`, { revision: withProp.revision });
        assert.equal(res.status, 409);
        assert.equal(res.data.error, 'part_locked');
        const after = (await ok(server, 'GET', `/builds/${locked.id}`)).build;
        assert.deepEqual(after.parts.scenes.value, before);
        assert.equal(after.parts.cast.value[0].name, locked.parts.cast.value[0].name);
        assert.equal(after.proposals.length, 1);
    });
});
