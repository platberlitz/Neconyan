// The Chatroom in campaign builds and Setup: on/off and style are account-global
// Boxes & Kitties settings, while a build carries only its extra library characters.
// Starting a build never overrides global Chatroom on/off or style; missing cards
// are named without stopping Play; and a file's extra characters are matched only
// when the very same card is here. Mock connections only.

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

async function setGlobal(server, patch) {
    const current = await ok(call(server, 'GET', '/settings'));
    return ok(call(server, 'PUT', '/settings', { revision: current.revision, patch }));
}

async function begin(server, draft, extra = {}) {
    const { campaignId } = await ok(call(server, 'POST', `/drafts/${draft.id}/begin`, { revision: draft.revision, ...CHARACTER, ...extra }), 201);
    await testing.idle();
    return campaignId;
}

async function addStyle(server) {
    const { revision } = await ok(call(server, 'GET', '/chatroom-styles/library'));
    return (await ok(call(server, 'POST', '/chatroom-styles', { revision, name: 'Tea House', prompt: 'Polite gossip over tea.' }), 201)).styleId;
}

test('a build carries its extra characters without overriding global Chatroom on/off or style', async t => {
    const server = await startServer(t);
    const style = await addStyle(server);
    // Build stores legacy enabled/style flags alongside extraCards: global settings must win.
    const build = await buildWith(server, { enabled: true, style: 'reddit', extraCards: [MIRA] });
    const draft = await playDraft(server, build.id);
    assert.deepEqual(draft.build.chatroom, { extraCount: 1, left: [] });
    assert.doesNotMatch(JSON.stringify(draft), /Polite gossip/, 'the setup never carries a style\'s words');

    // Global Chatroom starts off: playing the build keeps Chatroom off while preserving extraCards.
    const offId = await begin(server, draft);
    const offRoom = await roomOf(server, offId);
    assert.deepEqual([offRoom.enabled, offRoom.style, offRoom.extraCards], [false, 'in-world', ['mira.png']]);

    // Turn global Chatroom on with the custom style: both the existing campaign and a new build run use it live.
    await setGlobal(server, { chatroomEnabled: true, chatroomStyle: style });
    const nowOn = await roomOf(server, offId);
    assert.deepEqual([nowOn.enabled, nowOn.style, nowOn.styleMissing, nowOn.extraCards], [true, style, false, ['mira.png']]);
    assert.equal((await ok(call(server, 'GET', `/campaigns/${offId}`))).chatroom.enabled, true, 'the table shows its tab');

    const secondId = await begin(server, await playDraft(server, build.id));
    const secondRoom = await roomOf(server, secondId);
    assert.deepEqual([secondRoom.enabled, secondRoom.style, secondRoom.extraCards], [true, style, ['mira.png']]);
});

test('a missing extra character or deleted global style is named and never stops Play', async t => {
    const server = await startServer(t);
    const style = await addStyle(server);
    await setGlobal(server, { chatroomEnabled: true, chatroomStyle: style });
    const build = await buildWith(server, { enabled: false, style: 'in-world', extraCards: [GONE, MIRA] }, { invited: [{ name: 'File Fan', role: 'chatroom', fingerprint: 'c'.repeat(64) }, { name: 'File Guest', role: 'guest', fingerprint: null }] });
    const { revision } = await ok(call(server, 'GET', '/chatroom-styles/library'));
    await ok(call(server, 'DELETE', `/chatroom-styles/${style}`, { revision }));
    const draft = await playDraft(server, build.id);
    assert.deepEqual(draft.build.chatroom, { extraCount: 1, left: ['Gone Fan', 'File Fan'] });
    const settings = await ok(call(server, 'GET', '/settings'));
    assert.deepEqual([settings.values.chatroomStyle, settings.chatroomStyleMissing], ['in-world', true]);
    const room = await roomOf(server, await begin(server, draft));
    assert.deepEqual([room.enabled, room.style, room.styleMissing, room.extraCards], [true, 'in-world', true, ['mira.png']]);
});

test('an ordinary campaign follows the global Chatroom setting and validates legacy begin payloads', async t => {
    const server = await startServer(t);
    const start = extra => call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER, ...extra });
    const plain = await ok(start({}), 201);
    await testing.idle();
    assert.equal(hasRoomFile(server, plain.campaignId), false);
    assert.equal((await roomOf(server, plain.campaignId)).enabled, false);

    await setGlobal(server, { chatroomEnabled: true, chatroomStyle: 'newsroom' });
    const next = await ok(start({}), 201);
    await testing.idle();
    const room = await roomOf(server, next.campaignId);
    assert.deepEqual([room.enabled, room.style, room.extraCards], [true, 'newsroom', []]);
    // Earlier campaign immediately inherits the global setting too.
    assert.deepEqual([(await roomOf(server, plain.campaignId)).enabled, (await roomOf(server, plain.campaignId)).style], [true, 'newsroom']);

    for (const chatroom of ['yes', null, { enabled: true }]) {
        const refused = await start({ chatroom });
        assert.deepEqual([refused.status, refused.data.error], [400, 'bad_chatroom'], JSON.stringify(refused.data));
    }
});

test('export and import stay backward-compatible and match extra characters only by card hash', async t => {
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
    // Global Chatroom is still off; importing/playing an older build with enabled: true does not flip it on.
    assert.equal((await roomOf(server, await begin(server, draft))).enabled, false);
});
