// Any number of library characters can be invited into a kamige, and every one of them is in the game.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { createCastSelection, deleteCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { castGuestIdForAvatar } from '../src/boxes-and-kitties/cast-library.js';
import { requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { checkWorld } from '../src/boxes-and-kitties/worldgen/checks.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { PART_VALUES, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { begin, next, ok, settledState } from './boxes-and-kitties-kamige-server.js';
import { finishWriting, writeAnything, writtenCampaign } from './boxes-and-kitties-kamige-writer.js';

const NAMES = ['Mira', 'Jade', 'Orla', 'Tamsin', 'Wren', 'Bastian', 'Corin', 'Delphine', 'Edda', 'Fenwick', 'Greta', 'Hollis'];
const keyOf = name => `${name.toLowerCase()}.png`;
const idOf = name => castGuestIdForAvatar(keyOf(name));
const roleOf = index => (index % 2 ? 'guest' : 'starter');
/** About the length of an ordinary library card. */
const cardOf = name => ({ name, description: `${name} keeps a stall by the harbour. ${'Never late, seldom early, and fond of rain. '.repeat(40)}`, personality: `${name} is patient.` });

/** Main characters and guests in turn, each with a card in the library. */
function invite(server, count, names = NAMES) {
    const items = names.slice(0, count).map((name, index) => {
        fs.writeFileSync(path.join(server.directories.characters, keyOf(name)), makeCharacterPng(cardOf(name)));
        return { key: keyOf(name), name, role: roleOf(index) };
    });
    const { id, revision, manifestHash } = createCastSelection(server.root, { items });
    return { id, revision, manifestHash };
}

const bond = (server, id, bonded) => updateBuild(server.root, id, {}, build => {
    build.brief.kamige.bonded = bonded;
    return build;
});

/** Writes what is missing, presses Play and Begin as the page does, and opens the game. */
async function playBuild(server, id) {
    const { started, done } = await finishWriting(server, id);
    if (started.status !== 200) assert.deepEqual([started.status, done?.status, done?.result?.failed], [202, 'completed', []], JSON.stringify(done).slice(0, 900));
    const { draft } = await ok(server, 'POST', '/drafts', { buildId: id });
    assert.equal(draft.worldReady, true);
    const { id: selection, revision, manifestHash } = draft.build.cast;
    const { campaignId } = await ok(server, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: draft.scenario.recommendedTier, length: draft.scenario.length,
        gm: draft.build.setup?.gm ?? 'beau', gmInStory: true, castSelection: { id: selection, revision, manifestHash },
    });
    return campaignId;
}

const stored = (server, campaign, file) => JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, campaign), file), 'utf8'));

/** Everybody who was invited travels in the game, is shown to the player and, in a kamige of one's own, is known to the story. */
async function everybodyIsThere(server, campaign, count, { story = true, names = NAMES } = {}) {
    const wanted = names.slice(0, count).map((name, index) => [idOf(name), name, roleOf(index)]).sort();
    assert.deepEqual(stored(server, campaign, 'cast.json').members.map(member => [member.id, member.name, member.role]).sort(), wanted);
    const { invitedCast, state } = await ok(server, 'GET', `/campaigns/${campaign}`);
    assert.deepEqual(invitedCast.members.map(member => member.name).sort(), names.slice(0, count).sort());
    assert.equal(invitedCast.count, count);
    if (story) {
        const { cast } = stored(server, campaign, 'world.json').sealed;
        for (const [id, name] of wanted) assert.equal(cast.find(person => person.id === id)?.name, name, `${name} is in the story`);
    }
    return state;
}

const kamigeBuild = async (server, setup, bonded, extra = {}) => {
    const { build } = await ok(server, 'POST', '/builds', {
        kind: 'kamige', title: 'Supper', brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'auto', kamige: { focus: 'both', script: 'live' } }, setup, ...extra,
    });
    if (bonded) await bond(server, build.id, bonded);
    return build.id;
};

describe('A kamige with a large invited cast', () => {
    it('keeps every main and guest through export, import, and restoring missing or moved cards', async t => {
        const server = await startServer(t);
        const names = Array.from({ length: 122 }, (_, index) => `Traveller ${index + 1}`);
        const selection = invite(server, names.length, names);
        const moving = names.slice(-2);
        const id = await kamigeBuild(server, { castSelection: selection }, moving.map(idOf));
        const wanted = names.map((name, index) => [idOf(name), name, roleOf(index)]).sort();
        const castOf = (people, file = false) => people.map(({ id, name, role }) => [id, name, file && role === 'main' ? 'starter' : role]).sort();
        const buildPath = `/builds/${id}`;
        const file = await ok(server, 'GET', `${buildPath}/export`);
        const imported = await ok(server, 'POST', '/builds/import', file);
        assert.deepEqual(castOf(imported.cards, true), wanted);
        assert.deepEqual(castOf(requireBuild(server.root, imported.build.id).build.setup.invited, true), wanted);

        const { version } = await ok(server, 'POST', `${buildPath}/versions`, { name: 'The whole cast' });
        deleteCastSelection(server.root, selection.id);
        const read = () => requireBuild(server.root, id).build;
        const restore = () => ok(server, 'POST', `${buildPath}/versions/${version.n}/restore`, { revision: read().revision });
        const restored = await restore();
        assert.deepEqual(castOf(requireBuild(server.root, id).build.setup.castSelection.people), wanted);
        assert.deepEqual(castOf(restored.castMissing), wanted);

        const newKey = name => moving.includes(name) ? `moved-${keyOf(name)}` : keyOf(name);
        const cardPath = key => path.join(server.directories.characters, key);
        for (const name of moving) fs.renameSync(cardPath(keyOf(name)), cardPath(newKey(name)));
        const { id: newId, revision, manifestHash } = createCastSelection(server.root, {
            items: names.map((name, index) => ({ name, key: newKey(name), role: roleOf(index) })),
        });
        await ok(server, 'PUT', buildPath, { revision: read().revision, setup: { castSelection: { id: newId, revision, manifestHash } } });
        assert.deepEqual((await restore()).castMissing, []);
        const saved = read().setup.castSelection.people;
        assert.deepEqual(castOf(saved), wanted);
        for (const name of moving) assert.equal(saved.find(person => person.id === idOf(name)).key, newKey(name));
    });

    for (const script of ['live', 'ahead']) {
        it(`plays with ten invited characters, one of them and the Game Master to bond with, ${script}`, async t => {
            const server = await startServer(t);
            writeAnything(server);
            const id = await kamigeBuild(server, { gm: 'beau', gmInStory: true, castSelection: invite(server, 10) }, null);
            await updateBuild(server.root, id, {}, build => ({ ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, script, bonded: [idOf('Mira'), GM_AVATAR_ID] } } }));
            const campaign = await playBuild(server, id);
            const state = await everybodyIsThere(server, campaign, 10);
            assert.ok(state.kamige.scene, 'the first scene is open');
            const { sealed } = stored(server, campaign, 'world.json');
            for (const who of [idOf('Mira'), GM_AVATAR_ID]) assert.ok(sealed.kamige.people[who], `${who} has a bond`);
        });
    }

    it('plays a surprise with seven invited and nobody chosen to bond with', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const id = await kamigeBuild(server, { length: 'short', castSelection: invite(server, 7) }, null, { origin: 'surprise', sealed: true });
        await everybodyIsThere(server, await playBuild(server, id), 7);
    });

    it('plays a finished kamige that used to be refused, open or sealed, with nothing written again', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const id = await kamigeBuild(server, {}, null);
        assert.equal((await finishWriting(server, id)).done.status, 'completed');
        const selection = invite(server, 6);
        for (const sealed of [false, true]) {
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed, setup: { ...build.setup, castSelection: selection } }));
            const asked = server.model.requests.length;
            const { draft } = await ok(server, 'POST', '/drafts', { buildId: id });
            assert.equal(server.model.requests.length, asked);
            assert.equal(draft.worldReady, true);
            await everybodyIsThere(server, await playBuild(server, id), 6);
        }
    });

    it('is made from a campaign that brings nine people beside its own six', async t => {
        const server = await startServer(t);
        writeAnything(server);
        for (const sealed of [false, true]) {
            const { id } = await writtenCampaign(server, { sealed, setup: { gm: 'beau', gmInStory: true, castSelection: invite(server, 9) } });
            const { build, notices = [] } = await ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
            assert.doesNotMatch(notices.join(' '), /fewer people|has room for/);
            await bond(server, build.id, [idOf('Mira'), idOf('Jade'), GM_AVATAR_ID]);
            const campaign = await playBuild(server, build.id);
            await everybodyIsThere(server, campaign, 9);
            const { cast } = stored(server, campaign, 'world.json').sealed;
            assert.equal(cast.length, 6 + 9 + 1, 'six of its own, nine invited and the Game Master');
            for (const person of PART_VALUES.cast) assert.ok(cast.some(entry => entry.name === person.name), person.name);
        }
    });

    it('brings ten into a kamige written ahead, where each main character can be talked to', async t => {
        const server = await startServer(t);
        const campaign = await begin(server, bundledKamige().entries['kneading-you'], { gm: 'beau', gmInStory: true, castSelection: invite(server, 10) });
        await settledState(server, campaign);
        const state = await everybodyIsThere(server, campaign, 10, { story: false });
        const cards = (state.choices?.talks ?? []).map(card => card.text).join('\n');
        NAMES.slice(0, 10).forEach((name, index) => assert.equal(cards.includes(name), roleOf(index) === 'starter', name));
    });

    it('keeps somebody whose name is longer than a story holds', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const long = 'Lady Anastasia Wilhelmina of the Seven Drowned Lighthouses and Their Keepers';
        const names = ['Mira', long, 'Jade'];
        const id = await kamigeBuild(server, { castSelection: invite(server, 3, names) }, null);
        const campaign = await playBuild(server, id);
        const { cast } = stored(server, campaign, 'world.json').sealed;
        assert.equal(cast.find(person => person.id === idOf(long))?.name, long.slice(0, 60).trim());
        assert.ok(stored(server, campaign, 'cast.json').members.some(member => member.id === idOf(long)));
    });

    it('still has at most eight people of its own', () => {
        const world = structuredClone(bundledKamige().entries['kneading-you'].world);
        const [first] = world.sealed.cast;
        while (world.sealed.cast.length < 12) world.sealed.cast.push({ ...first, id: `more-${world.sealed.cast.length}`, key: false });
        assert.ok(checkWorld(world, { brought: 3 }).errors.includes('cast:count'));
        assert.ok(!checkWorld(world, { brought: 4 }).errors.includes('cast:count'));
    });

    it('sends every invited sheet with a turn, so the prompt grows with each', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const sizes = [];
        for (const count of [2, 6, 10]) {
            const id = await kamigeBuild(server, { gm: 'beau', gmInStory: true, castSelection: invite(server, count) }, NAMES.slice(0, 2).map(idOf));
            const from = server.model.requests.length;
            const campaign = await playBuild(server, id);
            const written = server.model.requests.slice(from).map(request => JSON.stringify(request.messages).length);
            // A line said to somebody asks for their answer alone; the telling of a turn brings everybody.
            const telling = () => server.model.requests.slice(from + written.length).filter(request => /:narration$/.test(request.stepNamespace)).map(request => JSON.stringify(request.messages)).at(-1);
            let state = await settledState(server, campaign);
            for (let step = 0; step < 60 && !telling(); step++) {
                await ok(server, 'POST', `/campaigns/${campaign}/choose`, { seq: state.seq, choiceId: next(state).id });
                state = await settledState(server, campaign);
            }
            const told = telling();
            assert.ok(told, `the turn was told by the model: ${server.model.requests.slice(from + written.length).map(request => request.stepNamespace)}`);
            for (const name of NAMES.slice(0, count)) assert.ok(told.includes(`${name} keeps a stall by the harbour`), `${name}'s sheet is in the prompt`);
            sizes.push({ count, writing: written.reduce((sum, size) => sum + size, 0), turn: told.length });
        }
        t.diagnostic(JSON.stringify(sizes));
        assert.ok(sizes[0].turn < sizes[1].turn && sizes[1].turn < sizes[2].turn, JSON.stringify(sizes));
    });
});

describe('How each invited character fits', () => {
    it('is kept for everybody, past the sixteenth', async t => {
        const server = await startServer(t);
        const id = await kamigeBuild(server, {}, null);
        const castFit = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`person-${index}.png`, `Fits ${index}.`]));
        await updateBuild(server.root, id, {}, build => ({ ...build, setup: { ...build.setup, castFit } }));
        assert.deepEqual(requireBuild(server.root, id).build.setup.castFit, castFit);
    });
});
