import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PASSAGES, blankStoryServer, emptyAccount, fileBytes, passage, storyFolder } from './mewmory-blank-story-fixture.js';

const { scanProcessing } = await import('../src/mewmory/worker.js');
const { prepareMewmoryPrompt } = await import('../src/mewmory/prepare.js');
const { readState } = await import('../src/mewmory/store.js');

/** Made by the version before blank stories had memories: one card chat and one group chat, both recorded and recovered. */
const ACCOUNT = JSON.parse(fs.readFileSync(new URL('./fixtures/mewmory-account-before-blank-stories.json', import.meta.url), 'utf8'));
const CARD = { chat: 'Seraphina - 2026-01-01@10h00m00s', avatar: 'Seraphina.png', group: false };
const GROUP = { chat: 'Tea party 2026-01-01', avatar: '', group: true };
const CARD_FILE = '4bd9067a6f95bf0b33aea9cc33835a5af5017525ae419eb4764f47fc3bf7cfa0.json';
const GROUP_FILE = '1fcea63954003667a19da1a3c443353d428177f7848ac5398025ecc0d123ff5a.json';

function accountFromBefore(t) {
    const directories = emptyAccount(t);
    for (const [relative, { sha256, text }] of Object.entries(ACCOUNT)) {
        assert.equal(crypto.createHash('sha256').update(text).digest('hex'), sha256, `${relative} is as it was made`);
        const file = path.join(directories.root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    }
    const memories = () => ({ stories: fileBytes(path.join(directories.root, 'mewmory/stories')), recovery: fileBytes(path.join(directories.root, 'mewmory/recovery')) });
    return { directories, memories };
}

test('nothing a blank story does changes the name or a byte of card and group memories', async t => {
    const { directories, memories } = accountFromBefore(t);
    let before = memories();
    assert.deepEqual(Object.keys(before.stories).sort(), [GROUP_FILE, CARD_FILE].sort());
    assert.deepEqual(Object.keys(before.recovery).sort(), [GROUP_FILE, CARD_FILE].sort());
    const { post, must, stories } = await blankStoryServer(t, directories);
    const same = what => assert.deepEqual(memories(), before, what);

    const { stories: listed } = await must('/mewmory/config/get');
    assert.deepEqual(listed.map(story => story.locator).sort((a, b) => a.chat < b.chat ? -1 : 1), [CARD, GROUP]);
    assert.ok(listed.every(story => !('title' in story)));
    same('listing');
    // The first look at a chat notes the current model settings in its memories, as it did before blank stories had any.
    await scanProcessing(directories);
    for (const locator of [CARD, GROUP]) assert.deepEqual((await must('/mewmory/inspect', { locator })).locator, locator);
    assert.deepEqual(Object.values(memories()).map(files => Object.keys(files)), Object.values(before).map(files => Object.keys(files)));
    before = memories();
    for (const locator of [CARD, GROUP]) await must('/mewmory/inspect', { locator });
    await scanProcessing(directories);
    same('looking again, and the recorder');

    const { id } = await stories.create('The Lamplighter');
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage('The rain begins.')];
    await stories.write(id, passages, { world_info: 'Tea house' });
    await stories.enable(id);
    assert.ok((await stories.record(id)).records.length);
    same('recording');
    assert.equal((await stories.prepare(id, passages)).status, 200);
    await must('/mewmory/recall', { locator: stories.locator(id), query: 'Mara' });
    await must('/mewmory/export', { locator: stories.locator(id) });
    same('recall and export');
    const branch = (await must('/story-studio/manuscripts/branch', { id, mesId: 0, label: 'Other way' })).story;
    const copy = (await must('/story-studio/manuscripts/duplicate', { id })).story;
    same('branch and duplicate');
    for (const route of ['share', 'shared', 'shared/bring', 'associate', 'visibility/restore', 'review/show', 'scene']) {
        assert.notEqual((await post(`/mewmory/${route}`, { locator: stories.locator(id), parent: CARD, enabled: true })).status, 200, route);
    }
    await must('/mewmory/enabled', { locator: stories.locator(id), enabled: false, revision: (await stories.inspect(id)).revision });
    await scanProcessing(directories);
    for (const gone of [id, branch.id, copy.id]) await must('/story-studio/manuscripts/delete', { id: gone });
    await scanProcessing(directories);
    same('turning off and deleting');
    assert.equal(fs.existsSync(storyFolder(directories, id)), false);
});

test('recall on a card chat keeps its file name and its three-part locator', async t => {
    const { directories, memories } = accountFromBefore(t);
    const before = memories();
    await blankStoryServer(t, directories);
    const chat = fs.readFileSync(path.join(directories.root, 'chats/Seraphina', CARD.chat + '.jsonl'), 'utf8').split('\n').filter(Boolean).slice(1).map(line => JSON.parse(line));
    const history = chat.map((message, index) => ({ index, text: `${message.name}: ${message.mes}` }));
    const answer = await prepareMewmoryPrompt(directories, { locator: CARD, generationType: 'normal', contextLimit: 32000, history });
    assert.equal(answer.enabled, true);
    const after = memories();
    assert.deepEqual(Object.keys(after.stories), Object.keys(before.stories));
    assert.deepEqual(Object.keys(after.recovery), Object.keys(before.recovery));
    assert.equal(after.stories[GROUP_FILE], before.stories[GROUP_FILE]);
    const text = fs.readFileSync(path.join(directories.root, 'mewmory/stories', CARD_FILE), 'utf8');
    assert.equal(JSON.stringify(JSON.parse(text).locator), JSON.stringify(CARD));
    assert.deepEqual(readState(directories, CARD).locator, CARD);
});
