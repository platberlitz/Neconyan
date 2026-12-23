import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DAY, litterbox, litterboxAccount } from './litterbox-timer-helpers.js';

const { captureBranchMemory, chatMemoryFiles, readSharedMemories, removeChatMemory, updateSharedMemories } = await import('../src/mewmory/store.js');
const { loadCurrentState } = await import('../src/mewmory/sources.js');

const messages = JSON.parse(fs.readFileSync(new URL('./fixtures/mewmory-gift.json', import.meta.url), 'utf8')).messages;
const locatorOf = chat => ({ avatar: 'Mara.png', chat, group: false });

/** A chat with saved memory and a branch of it, and one published memory of that story. */
async function parentAndBranch(t) {
    const f = await litterboxAccount(t);
    const folder = path.join(f.directories.chats, 'Mara');
    fs.mkdirSync(folder, { recursive: true });
    const file = chat => path.join(folder, `${chat}.jsonl`);
    const write = (chat, metadata = {}) => fs.writeFileSync(file(chat), [{ chat_metadata: { integrity: chat, ...metadata } }, ...messages].map(row => JSON.stringify(row)).join('\n'));
    write('Parent');
    await loadCurrentState(f.directories, locatorOf('Parent'));
    write('Branch', { main_chat: 'Parent' });
    captureBranchMemory(f.directories, locatorOf('Branch'), { metadata: { main_chat: 'Parent' }, messages });
    const saved = chat => JSON.parse(fs.readFileSync(chatMemoryFiles(f.directories, locatorOf(chat)).archive, 'utf8'));
    const { storyId } = saved('Parent');
    updateSharedMemories(f.directories, entries => [...entries, { id: 'published', storyId, text: 'Mara keeps the lighthouse' }]);
    const remove = chat => {
        fs.unlinkSync(file(chat));
        removeChatMemory(f.directories, locatorOf(chat));
    };
    return { ...f, saved, storyId, remove, file, shared: () => readSharedMemories(f.directories).map(entry => entry.id) };
}

test('deleting a branch keeps what its parent story has published', async t => {
    const f = await parentAndBranch(t);
    assert.equal(f.saved('Branch').storyId, f.storyId, 'a branch belongs to the same story');
    f.remove('Branch');
    assert.deepEqual(f.shared(), ['published']);
    assert.equal(fs.existsSync(chatMemoryFiles(f.directories, locatorOf('Branch')).archive), false);
    f.remove('Parent');
    assert.deepEqual(f.shared(), [], 'the last chat of the story takes them along');
});

test('a chat whose own file is still there does not keep its published memories alive', async t => {
    const f = await parentAndBranch(t);
    f.remove('Branch');
    removeChatMemory(f.directories, locatorOf('Parent'));
    assert.deepEqual(f.shared(), []);
});

test('deleting a branch for good keeps what a parent in the Litterbox has published', async t => {
    const f = await parentAndBranch(t);
    f.add('Parent', Date.now() - DAY, { kind: 'chat', folder: 'chats/Mara', extension: '.jsonl', role: 'chat', stories: [{ storyId: f.storyId }] });
    for (const file of Object.values(chatMemoryFiles(f.directories, locatorOf('Parent')))) fs.rmSync(file, { force: true });
    f.remove('Branch');
    assert.deepEqual(f.shared(), ['published']);
    assert.equal(litterbox.readAllItems(f.directories).items.length, 1);
});

test('when another archive cannot be read, the published memories stay', async t => {
    const f = await parentAndBranch(t);
    fs.writeFileSync(chatMemoryFiles(f.directories, locatorOf('Branch')).archive, '{ not json');
    f.remove('Parent');
    assert.deepEqual(f.shared(), ['published']);
});
