// The Chatroom in campaign builds and Setup (plan 10.9): a build's switch, style
// and extra characters start the campaign it plays, Setup's own switch wins,
// Simple Mode (which sends no switch) keeps the build's choice, a card or style
// that is gone is named and never stops Play, and a file's extra characters are
// found again only when the very same card is here. Mock connections only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { testing } from '../src/boxes-and-kitties/service.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { SEED, call, makeBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const MIRA = { key: 'mira.png', name: 'Mira', cardHash: null };
const GONE = { key: 'gone.png', name: 'Gone Fan', cardHash: null };

function fixtureParts() {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status === 'empty' && part !== 'opening') continue;
        parts[part] = { value: record.value, status: record.status === 'empty' ? 'drafted' : record.status };
    }
    return parts;
}

async function ok(promise, status = 200) {
    const result = await promise;
    assert.equal(result.status, status, JSON.stringify(result.data));
    return result.data;
}

const buildWith = (server, chatroom, extra = {}) => makeBuild(server, { parts: fixtureParts(), setup: { chatroom, ...extra } });
const playDraft = async (server, id) => (await ok(call(server, 'POST', '/drafts', { buildId: id }), 201)).draft;
const roomOf = (server, id) => ok(call(server, 'GET', `/campaigns/${id}/chatroom`));
const hasRoomFile = (server, id) => fs.existsSync(path.join(campaignDir(server.root, id), 'chatroom.json'));

async function begin(server, draft, extra = {}) {
    const { campaignId } = await ok(call(server, 'POST', `/drafts/${draft.id}/begin`, { revision: draft.revision, ...CHARACTER, ...extra }), 201);
    await testing.idle();
    return campaignId;
}

async function addStyle(server) {
    const { revision } = await ok(call(server, 'GET', '/chatroom-styles/library'));
    return (await ok(call(server, 'POST', '/chatroom-styles', { revision, name: 'Tea House', prompt: 'Polite gossip over tea.' }), 201)).styleId;
}

test('a build with the Chatroom on starts its campaign with that style and those characters', async t => {
    const server = await startServer(t);
    const style = await addStyle(server);
    const build = await buildWith(server, { enabled: true, style, extraCards: [MIRA] });
    const draft = await playDraft(server, build.id);
    assert.deepEqual(draft.build.chatroom, { enabled: true, style: 'Tea House', styleMissing: false, left: [] });
    assert.doesNotMatch(JSON.stringify(draft), /Polite gossip/, 'the setup never carries a style\'s words');
    // Simple Mode hides the switch and sends nothing, so the build's choice stands.
    const id = await begin(server, draft);
    const room = await roomOf(server, id);
    assert.deepEqual([room.enabled, room.style, room.styleMissing, room.extraCards], [true, style, false, ['mira.png']]);
    assert.equal((await ok(call(server, 'GET', `/campaigns/${id}`))).chatroom.enabled, true, 'the table shows its tab');
});

test('Setup\'s switch wins over the build, both ways', async t => {
    const server = await startServer(t);
    const on = await buildWith(server, { enabled: true, style: 'reddit', extraCards: [MIRA] });
    const without = await begin(server, await playDraft(server, on.id), { chatroom: false });
    assert.equal(hasRoomFile(server, without), false);
    const off = await buildWith(server, { enabled: false, style: 'newsroom', extraCards: [MIRA] });
    const draft = await playDraft(server, off.id);
    assert.equal(draft.build.chatroom.enabled, false);
    const room = await roomOf(server, await begin(server, draft, { chatroom: true }));
    assert.deepEqual([room.enabled, room.style, room.extraCards], [true, 'newsroom', ['mira.png']], 'turned on in Setup, it still uses the build\'s style and characters');
    assert.equal(hasRoomFile(server, await begin(server, await playDraft(server, off.id))), false);
});

test('a missing card or style is named and never stops Play', async t => {
    const server = await startServer(t);
    const style = await addStyle(server);
    const build = await buildWith(server, { enabled: true, style, extraCards: [GONE, MIRA] }, { invited: [{ name: 'File Fan', role: 'chatroom', fingerprint: 'c'.repeat(64) }, { name: 'File Guest', role: 'guest', fingerprint: null }] });
    const { revision } = await ok(call(server, 'GET', '/chatroom-styles/library'));
    await ok(call(server, 'DELETE', `/chatroom-styles/${style}`, { revision }));
    const draft = await playDraft(server, build.id);
    assert.deepEqual(draft.build.chatroom, { enabled: true, style: 'In-World', styleMissing: true, left: ['Gone Fan', 'File Fan'] });
    const room = await roomOf(server, await begin(server, draft));
    assert.deepEqual([room.enabled, room.style, room.styleMissing, room.extraCards], [true, 'in-world', true, ['mira.png']]);
});

test('an ordinary campaign has the Chatroom only when Setup asks for it', async t => {
    const server = await startServer(t);
    const start = extra => call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER, ...extra });
    const plain = await ok(start({}), 201);
    const on = await ok(start({ chatroom: true }), 201);
    await testing.idle();
    assert.equal(hasRoomFile(server, plain.campaignId), false);
    const room = await roomOf(server, on.campaignId);
    assert.deepEqual([room.enabled, room.style, room.extraCards], [true, 'in-world', []]);
    for (const chatroom of ['yes', null, { enabled: true }]) {
        const refused = await start({ chatroom });
        assert.deepEqual([refused.status, refused.data.error], [400, 'bad_chatroom'], JSON.stringify(refused.data));
    }
});

test('export and import keep the choices, and find an extra character only when the very same card is here', async t => {
    const server = await startServer(t);
    const build = await buildWith(server, { enabled: true, style: 'reddit', extraCards: [MIRA, GONE] });
    const file = await ok(call(server, 'GET', `/builds/${build.id}/export`));
    assert.deepEqual(file.setup.chatroom, { enabled: true, style: 'reddit', extraCards: [] });
    assert.deepEqual(file.cards.map(card => [card.name, card.role, card.fingerprint]), [['Mira', 'chatroom', server.cardHash()], ['Gone Fan', 'chatroom', null]]);

    const same = await ok(call(server, 'POST', '/builds/import', file), 201);
    assert.deepEqual(same.build.setup.chatroom, { enabled: true, style: 'reddit', extraCards: [{ key: 'mira.png', name: 'Mira', cardHash: server.cardHash() }] });
    assert.deepEqual(same.build.setup.invited.map(card => card.name), ['Gone Fan']);
    assert.deepEqual(same.cards.map(card => card.name), ['Gone Fan']);

    // The same name on another card is somebody else: it waits by name, and Play goes on without it.
    fs.writeFileSync(path.join(server.directories.characters, 'mira.png'), makeCharacterPng({ name: 'Mira', description: 'Another Mira altogether.' }));
    const other = await ok(call(server, 'POST', '/builds/import', file), 201);
    assert.deepEqual(other.build.setup.chatroom.extraCards, []);
    assert.deepEqual(other.build.setup.invited.map(card => card.name), ['Mira', 'Gone Fan']);
    const draft = await playDraft(server, other.build.id);
    assert.deepEqual(draft.build.chatroom.left, ['Mira', 'Gone Fan']);
    assert.equal((await roomOf(server, await begin(server, draft))).enabled, true);
});
