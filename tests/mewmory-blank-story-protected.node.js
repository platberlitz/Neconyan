import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { litterboxAccount } from './litterbox-timer-helpers.js';
import { PASSAGES, blankStoryServer, fileBytes, passage, storyFolder } from './mewmory-blank-story-fixture.js';

const { scanProcessing } = await import('../src/mewmory/worker.js');

test('a protected account records, recalls, branches and deletes a blank story, and gains no new kind of protected item', async t => {
    const { directories } = await litterboxAccount(t, { owner: 'keeper' });
    fs.writeFileSync(path.join(directories.root, 'settings.json'), '{}');
    const protectedRoot = path.join(path.dirname(directories.root), '_roleplay');
    const before = fileBytes(protectedRoot);
    assert.ok(Object.keys(before).some(file => file.endsWith('state.json')), 'the account is protected');
    const { must, stories, provider } = await blankStoryServer(t, directories, { handle: 'keeper' });
    const { id } = await stories.create('The Lamplighter');
    const book = `Chat Book ${id}`;
    fs.writeFileSync(path.join(directories.worlds, book + '.json'), JSON.stringify({ entries: { 0: { uid: 0, key: ['tower'], comment: 'Tower', content: 'The tower has nine steps.' } } }));
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage('The rain begins.')];
    await stories.write(id, passages, { world_info: book });
    await stories.enable(id);
    const view = await stories.record(id);
    assert.ok(view.records.some(record => record.text.includes('Mara accepted the gift')));
    assert.ok(JSON.stringify(provider.calls).includes('The tower has nine steps.'), 'the lorebook is read on a protected account too');
    const { status, body } = await stories.prepare(id, passages);
    assert.equal(status, 200, JSON.stringify(body));
    assert.match(body.memoryText + body.npcText, /Mara accepted the gift/);

    const branch = (await must('/story-studio/manuscripts/branch', { id, mesId: 0, label: 'Other way' })).story;
    assert.ok(!branch.memoriesLeftOut);
    assert.ok((await stories.inspect(branch.id)).records.every(record => !record.text.includes('accepted the gift')));
    await must('/mewmory/enabled', { locator: stories.locator(id), enabled: false, revision: (await stories.inspect(id)).revision });
    for (const gone of [id, branch.id]) await must('/story-studio/manuscripts/delete', { id: gone });
    await scanProcessing(directories);
    assert.equal(fs.existsSync(storyFolder(directories, id)), false);
    assert.deepEqual(fileBytes(protectedRoot), before);
    assert.equal(fs.existsSync(path.join(directories.root, 'mewmory/stories')), false);
});

test('the protected store still knows exactly three parts of a chat locator', () => {
    const text = fs.readFileSync(new URL('../src/roleplay-store.js', import.meta.url), 'utf8');
    assert.ok(text.includes('![\'group\', \'chat\', \'avatar\'].includes(key)'));
    assert.ok(!text.includes('standalone'));
});
