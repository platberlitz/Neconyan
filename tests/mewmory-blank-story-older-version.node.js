import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PASSAGES, blankStoryServer, emptyAccount, passage, storyFolder } from './mewmory-blank-story-fixture.js';

const { storiesInUse } = await import('../src/mewmory/store.js');
const { scanProcessing } = await import('../src/mewmory/worker.js');

const ARCHIVES = ['mewmory.json', 'mewmory.recovery.json'];

async function storyWithMemories(t) {
    const directories = emptyAccount(t);
    const server = await blankStoryServer(t, directories);
    const { id } = await server.stories.create('The Lamplighter');
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift)];
    await server.stories.write(id, passages);
    await server.stories.enable(id);
    await server.stories.record(id);
    return { directories, ...server, id, passages, folder: storyFolder(directories, id) };
}

test('the memory of a blank story never sits where an older version looks for memories', async t => {
    const { directories, folder } = await storyWithMemories(t);
    assert.deepEqual(fs.readdirSync(folder).filter(name => name.startsWith('mewmory')).sort(), ARCHIVES);
    assert.equal(fs.existsSync(path.join(directories.root, 'mewmory/stories')), false);
    assert.equal(fs.existsSync(path.join(directories.root, 'mewmory/recovery')), false);
    // An older version that found a file it cannot read there would stop cleaning up shared memories for good.
    assert.deepEqual([...storiesInUse(directories)], []);
});

test('a blank story memory that cannot be read does not stall the clean-up, the list or the recorder', async t => {
    const { directories, must, folder, id, passages, stories } = await storyWithMemories(t);
    for (const name of ARCHIVES) fs.writeFileSync(path.join(folder, name), '{"broken":');
    assert.ok(storiesInUse(directories) instanceof Set);
    await must('/mewmory/config/get');
    await scanProcessing(directories);
    for (const name of ARCHIVES) assert.equal(fs.readFileSync(path.join(folder, name), 'utf8'), '{"broken":', 'a damaged file is left for Restore');
    await stories.write(id, [...passages, passage('The story goes on.')]);
});

test('the story itself is listed, read, saved and deleted with two memory files beside it', async t => {
    const { must, id, passages, folder, stories } = await storyWithMemories(t);
    assert.deepEqual((await must('/story-studio/manuscripts/list')).stories.map(story => story.id), [id]);
    await stories.write(id, [...passages, passage('The story goes on.')]);
    assert.equal((await must('/story-studio/manuscripts/get', { id })).story.chat.length, 4);
    await must('/story-studio/manuscripts/delete', { id });
    assert.equal(fs.existsSync(folder), false);
});
