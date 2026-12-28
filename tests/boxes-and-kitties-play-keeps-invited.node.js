// Whoever the player invited in Setup stays when Play is pressed on a finished
// story, beside the people the story brings along itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { setConfigFilePath } from '../src/util.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { castGuestIdForAvatar } = await import('../src/boxes-and-kitties/cast-library.js');
const { createCastSelection, getCastSelection } = await import('../src/boxes-and-kitties/store/cast.js');
const { updateBuild } = await import('../src/boxes-and-kitties/store/builds.js');
const { campaignDir } = await import('../src/boxes-and-kitties/store/paths.js');
const { GM_AVATAR_ID } = await import('../src/boxes-and-kitties/rules/gm-avatar.js');
const { call, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');
const { ok } = await import('./boxes-and-kitties-kamige-server.js');
const { finishWriting, writeAnything, writtenCampaign } = await import('./boxes-and-kitties-kamige-writer.js');

const NAMES = { 'hazel.png': 'Hazel Thorne', 'mira.png': 'Mira Vale', 'jade.png': 'Jade Okafor', 'orla.png': 'Orla Finch' };

async function table(t) {
    const server = await startServer(t);
    writeAnything(server);
    for (const [file, name] of Object.entries(NAMES)) {
        fs.writeFileSync(path.join(server.directories.characters, file), makeCharacterPng({ name, description: `${name} keeps a record of favours.`, personality: 'dry and loyal' }));
    }
    return server;
}

/** A list such as Setup's picker makes: `{ 'hazel.png': 'starter' }`. */
const list = (server, roles) => createCastSelection(server.root, { items: Object.entries(roles).map(([key, role]) => ({ key, name: NAMES[key], role })) });
const reference = ({ id, revision, manifestHash }) => ({ id, revision, manifestHash });
const rolesOf = (server, cast) => Object.fromEntries(getCastSelection(server.root, cast.id).items.map(item => [item.key, item.role]));

async function kamige(server, { brings = null, surprise = false, bonded = null } = {}) {
    const { build } = await ok(server, 'POST', '/builds', {
        kind: 'kamige', title: 'Supper',
        brief: { text: 'A long supper in a cold house.', genres: ['gothic-horror'], mode: 'auto', kamige: { focus: 'both', script: 'live' } },
        setup: { gm: 'beau', gmInStory: true, ...(brings ? { castSelection: reference(list(server, brings)) } : {}) },
        ...(surprise ? { origin: 'surprise', sealed: true } : {}),
    });
    if (bonded) await updateBuild(server.root, build.id, {}, whole => ({ ...whole, brief: { ...whole.brief, kamige: { ...whole.brief.kamige, bonded } } }));
    const { started, done } = await finishWriting(server, build.id);
    assert.ok(started.status === 200 || done?.status === 'completed', JSON.stringify(done ?? started));
    return build.id;
}

const play = async (server, buildId, cast = null) => (await ok(server, 'POST', '/drafts', { buildId, ...(cast ? { castSelectionId: cast.id } : {}) })).draft;

const beginBody = (draft, cast) => ({
    revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true,
    tier: draft.scenario.recommendedTier, length: draft.scenario.length, gm: 'beau', gmInStory: true,
    ...(cast?.count ? { castSelection: reference(cast) } : {}),
});

/** What Setup's picker asks of the list Play made. Gives the setup's cast as the browser then holds it. */
async function pick(server, { build: { cast } }, ...changes) {
    let next;
    for (const change of changes) next = await ok(server, 'PUT', `/cast-selections/${cast.id}`, change);
    return { ...next, count: getCastSelection(server.root, cast.id).items.length };
}

function membersOf(server, campaignId) {
    const { members } = JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, campaignId), 'cast.json'), 'utf8'));
    return Object.fromEntries(members.map(member => [member.id, member.role]));
}

async function membersAfterBegin(server, draft) {
    const { campaignId } = await ok(server, 'POST', `/drafts/${draft.id}/begin`, beginBody(draft, draft.build.cast));
    return membersOf(server, campaignId);
}

describe('Play keeps the characters invited in Setup', () => {
    for (const role of ['starter', 'guest']) {
        it(`takes a ${role} into a finished surprise and into the game`, async (t) => {
            const server = await table(t);
            const id = await kamige(server, { surprise: true });
            const draft = await play(server, id, list(server, { 'hazel.png': role }));
            assert.deepEqual(rolesOf(server, draft.build.cast), { 'hazel.png': role });
            assert.deepEqual(await membersAfterBegin(server, draft), { [castGuestIdForAvatar('hazel.png')]: role });
        });
    }

    it('adds them to the people the story brings, nobody twice, and the chosen role stands', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'mira.png': 'starter' } });
        const draft = await play(server, id, list(server, { 'hazel.png': 'starter', 'mira.png': 'guest' }));
        assert.deepEqual(rolesOf(server, draft.build.cast), { 'mira.png': 'guest', 'hazel.png': 'starter' });
        assert.equal(draft.build.cast.count, 2);
        assert.equal(Object.keys(await membersAfterBegin(server, draft)).length, 2);
    });

    it('joins all three without changing either invitation list', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'mira.png': 'starter', 'jade.png': 'guest' } });
        const first = await play(server, id);
        const mine = list(server, { 'hazel.png': 'starter' });
        const joined = await play(server, id, mine);
        assert.deepEqual(rolesOf(server, joined.build.cast), { 'mira.png': 'starter', 'jade.png': 'guest', 'hazel.png': 'starter' });
        assert.deepEqual(rolesOf(server, mine), { 'hazel.png': 'starter' });
        assert.deepEqual(rolesOf(server, first.build.cast), { 'mira.png': 'starter', 'jade.png': 'guest' });
        assert.deepEqual(await membersAfterBegin(server, joined), {
            [castGuestIdForAvatar('mira.png')]: 'starter',
            [castGuestIdForAvatar('jade.png')]: 'guest',
            [castGuestIdForAvatar('hazel.png')]: 'starter',
        });
        const cast = await pick(server, await play(server, id),
            { op: 'remove', items: ['jade.png'] },
            { op: 'add', items: [{ key: 'hazel.png', name: NAMES['hazel.png'], role: 'starter' }] });
        const again = await play(server, id, cast);
        assert.deepEqual(rolesOf(server, again.build.cast), { 'mira.png': 'starter', 'hazel.png': 'starter' });
    });

    it('keeps both invitations alongside a bonded Game Master', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { bonded: [GM_AVATAR_ID] });
        const roles = { 'hazel.png': 'starter', 'mira.png': 'guest' };
        const draft = await play(server, id, list(server, roles));
        assert.deepEqual(rolesOf(server, draft.build.cast), roles);
        const { campaignId } = await ok(server, 'POST', `/drafts/${draft.id}/begin`, beginBody(draft, draft.build.cast));
        const world = JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, campaignId), 'world.json'), 'utf8'));
        assert.ok(world.sealed.kamige.people[GM_AVATAR_ID], 'the Game Master keeps their bond');
        assert.deepEqual(membersOf(server, campaignId), {
            [castGuestIdForAvatar('hazel.png')]: 'starter',
            [castGuestIdForAvatar('mira.png')]: 'guest',
        });
    });

    it('keeps them, a changed role and somebody taken out on every later Play', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'mira.png': 'starter', 'jade.png': 'guest' } });
        let cast = await pick(server, await play(server, id),
            { op: 'remove', items: ['jade.png'] },
            { op: 'roles', roles: { 'mira.png': 'guest' } },
            { op: 'add', items: [{ key: 'orla.png', name: NAMES['orla.png'], role: 'starter' }] });
        for (let press = 1; press <= 3; press++) {
            ({ build: { cast } } = await play(server, id, cast));
            assert.deepEqual(rolesOf(server, cast), { 'mira.png': 'guest', 'orla.png': 'starter' }, `press ${press}`);
        }
    });

    it('keeps them when the builder\'s sheet editor made the setup again in between', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'jade.png': 'guest' } });
        const cast = await pick(server, await play(server, id, list(server, { 'hazel.png': 'guest' })), { op: 'remove', items: ['jade.png'] });
        for (let look = 1; look <= 6; look++) await play(server, id);
        const again = await play(server, id, cast);
        assert.deepEqual(rolesOf(server, again.build.cast), { 'hazel.png': 'guest' });
    });

    it('stays empty when everybody was taken out', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'mira.png': 'guest' } });
        let cast = await pick(server, await play(server, id), { op: 'remove', items: ['mira.png'] });
        for (let press = 1; press <= 2; press++) {
            ({ build: { cast } } = await play(server, id, cast));
            assert.equal(cast.count, 0, `press ${press}`);
            assert.ok(cast.id, 'the list keeps an id for the next Play');
        }
    });

    it('begins without somebody taken out, and with the role chosen for the others', async (t) => {
        const server = await table(t);
        const id = await kamige(server, { brings: { 'mira.png': 'starter', 'jade.png': 'starter' } });
        const draft = await play(server, id);
        const cast = await pick(server, draft, { op: 'remove', items: ['mira.png'] }, { op: 'roles', roles: { 'jade.png': 'guest' } });
        const { campaignId } = await ok(server, 'POST', `/drafts/${draft.id}/begin`, beginBody(draft, cast));
        const world = JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, campaignId), 'world.json'), 'utf8'));
        const invited = ['mira.png', 'jade.png'].map(castGuestIdForAvatar);
        assert.deepEqual(world.sealed.cast.filter(person => invited.includes(person.id)).map(({ name, role }) => [name, role]), [['Jade Okafor', 'guest']]);
        assert.doesNotMatch(JSON.stringify(await ok(server, 'GET', `/campaigns/${campaignId}`)), /Mira Vale/);
    });

    it('does not carry one story\'s own people into another', async (t) => {
        const server = await table(t);
        const one = await kamige(server, { brings: { 'mira.png': 'starter' } });
        const two = await kamige(server, { brings: { 'jade.png': 'guest' } });
        const first = await play(server, one, list(server, { 'hazel.png': 'starter' }));
        const second = await play(server, two, first.build.cast);
        assert.deepEqual(rolesOf(server, second.build.cast), { 'jade.png': 'guest', 'hazel.png': 'starter' });
    });

    it('carries a removed and re-invited character into another story', async (t) => {
        const server = await table(t);
        const one = await kamige(server, { brings: { 'hazel.png': 'starter' } });
        const two = await kamige(server, { brings: { 'mira.png': 'starter' } });
        const cast = await pick(server, await play(server, one),
            { op: 'remove', items: ['hazel.png'] },
            { op: 'add', items: [{ key: 'hazel.png', name: NAMES['hazel.png'], role: 'guest' }] });
        const next = await play(server, two, cast);
        assert.deepEqual(rolesOf(server, next.build.cast), { 'mira.png': 'starter', 'hazel.png': 'guest' });
        assert.deepEqual(await membersAfterBegin(server, next), {
            [castGuestIdForAvatar('mira.png')]: 'starter',
            [castGuestIdForAvatar('hazel.png')]: 'guest',
        });
    });

    for (const [edit, expected] of [
        [{ op: 'roles', roles: { 'hazel.png': 'guest' } }, { 'hazel.png': 'guest' }],
        [{ op: 'remove', items: ['hazel.png'] }, {}],
    ]) {
        it(`keeps an explicit ${edit.op} for a shared character when opening a new story`, async (t) => {
            const server = await table(t);
            const one = await kamige(server, { brings: { 'hazel.png': 'starter' } });
            const middle = await kamige(server, { brings: { 'mira.png': 'guest' } });
            const two = await kamige(server, { brings: { 'hazel.png': 'starter' } });
            const edited = await pick(server, await play(server, one), edit);
            const between = await play(server, middle, edited);
            assert.deepEqual(rolesOf(server, between.build.cast), { 'mira.png': 'guest' });
            const next = await play(server, two, between.build.cast);
            assert.deepEqual(rolesOf(server, next.build.cast), expected);
        });
    }

    it('does the same in a campaign, which has room for any number', async (t) => {
        const server = await table(t);
        const { id } = await writtenCampaign(server, { setup: { gm: 'beau', gmInStory: true, castSelection: reference(list(server, { 'mira.png': 'guest' })) } });
        const draft = await play(server, id, list(server, { 'hazel.png': 'starter', 'jade.png': 'guest', 'orla.png': 'starter' }));
        assert.deepEqual(rolesOf(server, draft.build.cast), { 'mira.png': 'guest', 'hazel.png': 'starter', 'jade.png': 'guest', 'orla.png': 'starter' });
    });

    it('says so when the invited list is gone, for Play and for Surprise me', async (t) => {
        const server = await table(t);
        const id = await kamige(server);
        const gone = { id: 'gonegonegonegonegone', revision: 1, manifestHash: 'x' };
        const refused = await call(server, 'POST', '/drafts', { buildId: id, castSelectionId: gone.id });
        assert.equal(refused.status, 404, JSON.stringify(refused.data));
        assert.match(JSON.stringify(refused.data), /no longer has the characters you invited/);
        const surprise = await call(server, 'POST', '/builds', {
            kind: 'kamige', origin: 'surprise', sealed: true, brief: { text: 'A supper.', genres: ['gothic-horror'], mode: 'auto' }, setup: { castSelection: gone },
        });
        assert.equal(surprise.status, 404, JSON.stringify(surprise.data));
    });

    it('takes a list only beside a build', async (t) => {
        const server = await table(t);
        const { status } = await call(server, 'POST', '/drafts', { scenarioId: 'kneading-you', castSelectionId: list(server, { 'hazel.png': 'guest' }).id });
        assert.equal(status, 400);
    });
});
