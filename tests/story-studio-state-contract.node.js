import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { router as storyStudioRouter } from '../src/endpoints/story-studio.js';
import {
    STATE_CLONE_URL, STATE_GET_URL, STATE_SAVE_URL, cloneBody, locatorIsComplete, saveBody, stateLocator, captureSource, fetchStudioState, saveStudioState,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js';
import { stateIdentity } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/librarian.js';

async function server(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-story-contract-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use((req, _res, next) => { req.user = { profile: { handle: 'owner' }, directories: { root } }; next(); });
    app.use('/api/story-studio', storyStudioRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const origin = `http://127.0.0.1:${listening.address().port}`;
    const fetchImpl = (url, init) => fetch(origin + url, init);
    const post = async (url, body) => {
        const response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': 'owner' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    return { fetchImpl, post };
}

const characterContext = {
    currentUserHandle: 'owner',
    characterId: 0,
    characters: [{ name: 'Mara', avatar: 'mara.png' }],
    groupId: null,
    getCurrentChatId: () => 'Mara - 2026-12-06',
};
const groupContext = { currentUserHandle: 'owner', characterId: undefined, characters: [], groupId: 1765000000, getCurrentChatId: () => 'Lighthouse crew' };

test('the client locator matches the server for character and group chats', () => {
    assert.deepEqual(stateLocator(characterContext), { scope: 'character', chatId: 'Mara - 2026-12-06', characterAvatar: 'mara.png', groupId: null });
    assert.deepEqual(stateLocator(groupContext), { scope: 'group', chatId: 'Lighthouse crew', characterAvatar: null, groupId: '1765000000' });
    assert.deepEqual(stateIdentity(groupContext), stateLocator(groupContext));
    assert.equal(locatorIsComplete(stateLocator({ ...characterContext, characters: [] })), false);
    assert.equal(locatorIsComplete(stateLocator({ ...characterContext, getCurrentChatId: () => '' })), false);
});

for (const [label, context] of [['character', characterContext], ['group', groupContext]]) {
    test(`Librarian and archive saves round-trip through the real routes for a ${label} chat`, async t => {
        const { fetchImpl, post } = await server(t);
        const identity = stateIdentity(context);
        const librarian = { rollingSummary: 'The lamp is lit.', contradictions: [{ id: 'c1', mesId: 2 }] };
        const options = { fetchImpl, source: captureSource(context), getContext: () => context };
        const initial = await fetchStudioState(options);
        const first = await saveStudioState({ librarian }, { ...options, expectedRevisions: initial.revisions });
        assert.equal(first.librarian.rollingSummary, librarian.rollingSummary);
        const archived = await post(STATE_SAVE_URL, saveBody(identity, { archive: [{ id: 'arc-1', text: 'Cut', originalIndex: 4 }] }, initial.revisions));
        assert.equal(archived.status, 200);
        assert.equal(archived.body.ok, true);
        const state = await fetchStudioState(options);
        assert.equal(state.chatId, identity.chatId);
        assert.equal(state.librarian.rollingSummary, 'The lamp is lit.');
        assert.deepEqual(state.archive.map(item => item.id), ['arc-1']);
        const characterChats = { version: 1, activeId: 't1', threads: [{ id: 't1', cutoffMesId: 3, messages: [{ role: 'user', text: 'Hi' }] }] };
        assert.deepEqual((await saveStudioState({ characterChats }, { ...options, expectedRevisions: state.revisions })).characterChats, characterChats);
        const again = await post(STATE_GET_URL, identity);
        assert.equal(again.body.state.librarian.rollingSummary, 'The lamp is lit.');
        assert.equal(again.body.state.characterChats.threads[0].id, 't1');
    });
}

test('a timeline branch clones the sidecar and trims entries after the fork', async t => {
    const { post } = await server(t);
    const parent = stateLocator(characterContext);
    await post(STATE_SAVE_URL, saveBody(parent, {
        archive: [{ id: 'early', text: 'First', originalIndex: 1 }, { id: 'late', text: 'Last', originalIndex: 8 }],
        librarian: { lastAnalyzedMesId: 9, contradictions: [{ id: 'a', mesId: 2 }, { id: 'b', mesId: 7 }], timelineEvents: [] },
        characterChats: { version: 1, activeId: 't1', threads: [{ id: 't1', cutoffMesId: 6, messages: [] }] },
    }, (await post(STATE_GET_URL, parent)).body.state.revisions));
    const body = cloneBody(parent, 'Mara - 2026-12-06 - Branch #1', 3);
    assert.deepEqual(body, { scope: 'character', characterAvatar: 'mara.png', groupId: null, fromChatId: 'Mara - 2026-12-06', toChatId: 'Mara - 2026-12-06 - Branch #1', maxMesId: 3 });
    const cloned = await post(STATE_CLONE_URL, body);
    assert.equal(cloned.status, 200);
    assert.equal(cloned.body.state.chatId, 'Mara - 2026-12-06 - Branch #1');
    assert.deepEqual(cloned.body.state.archive.map(item => item.id), ['early']);
    assert.deepEqual(cloned.body.state.librarian.contradictions.map(item => item.id), ['a']);
    assert.equal(cloned.body.state.librarian.lastAnalyzedMesId, 3);
    assert.equal(cloned.body.state.characterChats.threads[0].cutoffMesId, 3);
    const branch = await post(STATE_GET_URL, stateLocator(characterContext, 'Mara - 2026-12-06 - Branch #1'));
    assert.deepEqual(branch.body.state.archive.map(item => item.id), ['early']);
    const groupClone = await post(STATE_CLONE_URL, cloneBody(stateLocator(groupContext), 'Crew branch', 1));
    assert.equal(groupClone.status, 200);
});

test('an unscoped group request reaches the same sidecar, and the old clone shape is rejected', async t => {
    const { post } = await server(t);
    await post(STATE_SAVE_URL, saveBody(stateLocator(groupContext), { archive: [{ id: 'g1', text: 'Kept' }] }, (await post(STATE_GET_URL, stateLocator(groupContext))).body.state.revisions));
    const oldGroup = await post(STATE_GET_URL, { chatId: 'Lighthouse crew', avatar: '', groupId: '1765000000' });
    assert.equal(oldGroup.status, 200);
    assert.deepEqual(oldGroup.body.state.archive.map(item => item.id), ['g1']);
    const oldClone = await post(STATE_CLONE_URL, { from: { chatId: 'A', avatar: 'mara.png' }, to: { chatId: 'B', avatar: 'mara.png' }, forkMesId: 1 });
    assert.equal(oldClone.status, 400);
    assert.equal(oldClone.body.code, 'STORY_STUDIO_INVALID_REQUEST');
});
