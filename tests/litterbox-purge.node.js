import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DAY, LITTERBOX_KIND_HOOKS, litterbox, litterboxAccount, recoverLitterboxLocked, START } from './litterbox-timer-helpers.js';

const { addPurgedTargetLocked, purgeItemLocked } = await import('../src/litterbox/purge.js');
const { chatMemoryFiles, readSharedMemories, storiesInUse, updateSharedMemories } = await import('../src/mewmory/store.js');
const { loadCurrentState } = await import('../src/mewmory/sources.js');

const purge = (f, id, kinds = LITTERBOX_KIND_HOOKS) => f.run(lease => purgeItemLocked(lease, id, kinds, {}));
const share = (f, ...stories) => updateSharedMemories(f.directories, entries => [...entries, ...stories.map(storyId => ({ id: `row-${storyId}`, storyId, text: storyId }))]);
const shared = f => readSharedMemories(f.directories).map(entry => entry.storyId).sort();

/** A live chat with saved memory. Returns its story id and its file. */
async function liveChat(f, chat = 'Gift') {
    const folder = path.join(f.directories.chats, 'Mara');
    fs.mkdirSync(folder, { recursive: true });
    const { messages } = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/mewmory-gift.json', import.meta.url)), 'utf8'));
    const file = path.join(folder, `${chat}.jsonl`);
    fs.writeFileSync(file, [{ chat_metadata: { integrity: 'fixture' } }, ...messages].map(value => JSON.stringify(value)).join('\n'));
    const locator = { avatar: 'Mara.png', chat, group: false };
    await loadCurrentState(f.directories, locator);
    const { archive } = chatMemoryFiles(f.directories, locator);
    return { file, archive, storyId: JSON.parse(fs.readFileSync(archive, 'utf8')).storyId };
}

test('shared memories go with the last item that holds their story', async t => {
    const f = await litterboxAccount(t);
    share(f, 'one', 'guarded', 'other');
    const first = f.add('First', START, { stories: [{ storyId: 'one', guardStoryId: 'guarded' }] });
    const second = f.add('Second', START, { stories: [{ storyId: 'one', guardStoryId: null }] });
    assert.deepEqual(shared(f), ['guarded', 'one', 'other'], 'nothing goes while the item waits');
    purge(f, first);
    assert.deepEqual(shared(f), ['one', 'other'], 'the second item still holds the story');
    purge(f, second);
    assert.deepEqual(shared(f), ['other']);
});

test('shared memories stay while a live chat uses the story', async t => {
    const f = await litterboxAccount(t);
    const chat = await liveChat(f);
    assert.deepEqual([...storiesInUse(f.directories)], [chat.storyId]);
    share(f, chat.storyId);
    purge(f, f.add('Branch', START, { stories: [{ storyId: chat.storyId }] }));
    assert.deepEqual(shared(f), [chat.storyId]);

    fs.unlinkSync(chat.file);
    purge(f, f.add('Last', START, { stories: [{ storyId: chat.storyId }] }));
    assert.deepEqual(shared(f), [], 'memory without its chat does not count as use');
});

test('shared memories stay whenever it is not certain that nothing uses them', async t => {
    const f = await litterboxAccount(t);
    const chat = await liveChat(f);
    share(f, 'one');
    const saved = fs.readFileSync(chat.archive);
    fs.writeFileSync(chat.archive, '{ not json');
    assert.equal(storiesInUse(f.directories), null);
    purge(f, f.add('First', START, { stories: [{ storyId: 'one' }] }));
    assert.deepEqual(shared(f), ['one'], 'an archive cannot be read');
    fs.writeFileSync(chat.archive, saved);

    const damaged = f.add('Damaged', START, { stories: [{ storyId: 'one' }] });
    fs.writeFileSync(path.join(litterbox.litterboxRoot(f.directories), 'items', damaged, 'manifest.json'), '{ not json');
    purge(f, f.add('Second', START, { stories: [{ storyId: 'one' }] }));
    assert.deepEqual(shared(f), ['one'], 'an item cannot be read');
    purge(f, damaged);
    purge(f, f.add('Third', START, { stories: [{ storyId: 'one' }] }));
    assert.deepEqual(shared(f), []);
});

test('a damaged shared catalogue is left as it is and the item still goes', async t => {
    const f = await litterboxAccount(t);
    share(f, 'one');
    const file = path.join(f.root, 'mewmory', 'shared.json');
    fs.writeFileSync(file, '{ not json');
    purge(f, f.add('First', START, { stories: [{ storyId: 'one' }] }));
    assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
    assert.deepEqual(f.ids(), []);
});

test('a purge cut short is finished at the next look, with its tidy-up', async t => {
    const f = await litterboxAccount(t);
    share(f, 'one');
    const id = f.add('First', START, { stories: [{ storyId: 'one' }], timeMachine: { kind: 'lorebook', target: 'First' } });
    const stop = { lorebook: { purgeEffectsLocked() { throw new Error('the server stops here'); } } };
    assert.throws(() => purge(f, id, stop), /stops here/);
    assert.deepEqual(f.ids(), [], 'it has left the list already');
    assert.deepEqual(shared(f), ['one']);

    f.run(lease => recoverLitterboxLocked(lease, f.directories, LITTERBOX_KIND_HOOKS, {}));
    assert.deepEqual(shared(f), []);
    assert.deepEqual(f.state().purgedTargets.map(({ kind, target }) => ({ kind, target })), [{ kind: 'lorebook', target: 'First' }]);
    assert.deepEqual(fs.readdirSync(path.join(litterbox.litterboxRoot(f.directories), 'items')), []);
});

test('the Time Machine hears about a name only once nothing holds it', async t => {
    const f = await litterboxAccount(t);
    const timeMachine = { kind: 'lorebook', target: 'Atlas' };
    const lines = () => f.state().purgedTargets.map(line => line.target);
    const [first, second, third] = [1, 2, 3].map(() => f.add('Atlas', START, { timeMachine }));
    purge(f, first);
    assert.deepEqual(lines(), [], 'another copy waits in the Litterbox');
    fs.writeFileSync(path.join(f.directories.worlds, 'Atlas.json'), '{"entries":{}}');
    purge(f, second);
    purge(f, third);
    assert.deepEqual(lines(), [], 'a live one has the name');
    purge(f, f.add('Atlas', START, { timeMachine }));
    assert.deepEqual(lines(), ['Atlas']);
    purge(f, f.add('Untracked', START));
    assert.deepEqual(lines(), ['Atlas']);
});

test('the list for the Time Machine has no repeats and a limit', async t => {
    const f = await litterboxAccount(t);
    f.run(lease => {
        for (let i = 0; i < 503; i++) addPurgedTargetLocked(lease, { kind: 'preset', target: `P${i}` }, START + i);
        addPurgedTargetLocked(lease, { kind: 'preset', target: 'P10' }, START + DAY);
    });
    const { purgedTargets } = f.state();
    assert.equal(purgedTargets.length, 500);
    assert.deepEqual(purgedTargets.at(-1), { kind: 'preset', target: 'P10', purgedAt: START + DAY });
    assert.equal(purgedTargets.filter(line => line.target === 'P10').length, 1);
    assert.equal(purgedTargets.some(line => line.target === 'P0'), false);
});

test('the Time Machine is told what waits and what is gone, until it says it has dealt with it', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const waiting = f.add('Atlas', START, { timeMachine: { kind: 'lorebook', target: 'Atlas' } });
    f.add('Untracked', START);
    f.run(lease => {
        for (const [kind, target] of [['character', 'Nova.png'], ['lorebook', 'Old'], ['preset', 'openai/Mine']]) {
            addPurgedTargetLocked(lease, { kind, target }, START);
        }
    });
    fs.writeFileSync(path.join(f.directories.worlds, 'Old.json'), '{"entries":{}}');
    fs.writeFileSync(path.join(f.directories.openAI_Settings, 'Mine.json'), '{}');

    const told = (await post('/targets', {})).json;
    assert.deepEqual(told.targets, [{ kind: 'lorebook', target: 'Atlas', id: waiting }]);
    assert.deepEqual(told.purged.map(line => [line.target, line.live]), [['Nova.png', false], ['Old', true], ['openai/Mine', true]]);

    // Deleted for good again between the question and the answer: that line is news.
    f.run(lease => addPurgedTargetLocked(lease, { kind: 'character', target: 'Nova.png' }, START + DAY));
    await post('/purged-targets/ack', { targets: told.purged });
    assert.deepEqual(f.state().purgedTargets, [{ kind: 'character', target: 'Nova.png', purgedAt: START + DAY }]);
});

test('emptying removes only what the page showed', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const shown = ['A', 'B', 'C'].map(name => f.add(name, Date.now()));
    const { ids } = (await post('/list')).json;
    assert.deepEqual([...ids].sort(), [...shown].sort());
    const later = f.add('Later', Date.now());
    assert.equal((await post('/delete', { id: shown[0] })).status, 200);
    assert.deepEqual((await post('/empty', { ids: [...ids, ids[0]] })).json, { ok: true, deleted: 3, kept: 0 });
    assert.deepEqual(f.ids(), [later]);
    for (const bad of [undefined, 'all', ['../x'], [later, 4]]) {
        const refused = await post('/empty', { ids: bad });
        assert.equal(refused.status, 400);
        assert.equal(refused.json.code, 'LITTERBOX_INVALID');
    }
    assert.deepEqual(f.ids(), [later]);
});

test('one item that will not go does not stop the rest', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const ids = ['A', 'B', 'C'].map(name => f.add(name, Date.now()));
    const rename = fs.renameSync;
    const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
        if (String(to).endsWith(`.purging-${ids[1]}`)) throw Object.assign(new Error('refused'), { code: 'EACCES' });
        return rename(from, to);
    });
    assert.deepEqual((await post('/empty', { ids })).json, { ok: true, deleted: 2, kept: 1 });
    mocked.mock.restore();
    assert.deepEqual((await post('/list')).json.total, 0, 'the next look finishes it, because it was asked for');
});

test('a damaged item can be deleted by hand, also when its record is missing', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const items = path.join(litterbox.litterboxRoot(f.directories), 'items');
    const [broken, missing] = ['Broken', 'Missing'].map(name => f.add(name, START));
    fs.writeFileSync(path.join(items, broken, 'manifest.json'), '{ not json');
    fs.unlinkSync(path.join(items, missing, 'manifest.json'));
    const { items: rows } = (await post('/list')).json;
    assert.deepEqual(rows.map(row => row.kind), ['unreadable', 'unreadable']);
    assert.equal((await post('/delete', { id: broken })).status, 200);
    assert.deepEqual((await post('/empty', { ids: [missing] })).json, { ok: true, deleted: 1, kept: 0 });
    assert.deepEqual(fs.readdirSync(items), []);
    assert.equal((await post('/delete', { id: broken })).json.code, 'LITTERBOX_ITEM_GONE');
});

test('emptying a full Litterbox works through every item', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const ids = Array.from({ length: 300 }, (_, i) => f.add(`Book ${i}`, Date.now()));
    const started = performance.now();
    assert.deepEqual((await post('/empty', { ids })).json, { ok: true, deleted: 300, kept: 0 });
    t.diagnostic(`300 items in ${Math.round(performance.now() - started)} ms`);
});
