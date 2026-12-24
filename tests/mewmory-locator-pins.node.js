import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { chatPath, mutateState, normalizeLocator, recoveryPath, statePath } = await import('../src/mewmory/store.js');
const { createManuscript } = await import('../src/story-studio/manuscripts.js');

// These names are on people's disks. A different one would leave their memories behind, so they are written out in full.
const PINNED = [
    [{ chat: 'Seraphina - 2026-01-01@10h00m00s', avatar: 'Seraphina.png', group: false }, '4bd9067a6f95bf0b33aea9cc33835a5af5017525ae419eb4764f47fc3bf7cfa0.json'],
    [{ chat: 'Rainy day chat 2', avatar: 'Mister Whiskers the Third.png', group: false }, 'afd96bf8336f41c163af42879b09048e3bda7ff13e4aafbccf6ccfe845820806.json'],
    [{ chat: 'Tea party 2026-01-01', avatar: '', group: true }, '1fcea63954003667a19da1a3c443353d428177f7848ac5398025ecc0d123ff5a.json'],
];
const ID = 'ms_0123456789abcdef';
const blank = { chat: ID, avatar: '', group: false, standalone: true };
// What the hashed names of that story would be, with and without its marker.
const NEVER = ['b97a1cd150d4028558eeee8cc4f1ffcb1b4884e7d8f6bafae3a190d6c1b3c7e3.json', 'b083d5d4199571ee8686fc5c69861e711d61a0e48ce118c4d33a90a223bbbc82.json'];

function account(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mewmory-pins-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'), worlds: path.join(root, 'worlds') };
}

const files = folder => fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).map(String).sort() : [];

test('card and group memory files keep their pinned names', t => {
    const directories = account(t);
    for (const [locator, name] of PINNED) {
        assert.equal(statePath(directories, locator), path.join(directories.root, 'mewmory/stories', name));
        assert.equal(recoveryPath(directories, locator), path.join(directories.root, 'mewmory/recovery', name));
        mutateState(directories, locator, state => { state.enabled = true; }, 0);
    }
    const names = PINNED.map(([, name]) => name).sort();
    assert.deepEqual(files(path.join(directories.root, 'mewmory/stories')), names);
    assert.deepEqual(files(path.join(directories.root, 'mewmory/recovery')), names);
});

test('a card or group locator has exactly three keys in order', () => {
    for (const [locator] of PINNED) {
        for (const given of [locator, { ...locator, standalone: false }, { standalone: null, ...locator }, { ...locator, standalone: undefined }]) {
            assert.equal(JSON.stringify(normalizeLocator(given)), JSON.stringify({ chat: locator.chat, avatar: locator.avatar, group: locator.group }));
        }
    }
});

test('a blank story keeps its memory in its own folder', t => {
    const directories = account(t);
    const folder = path.join(directories.root, 'story-studio/manuscripts', ID);
    assert.equal(statePath(directories, blank), path.join(folder, 'mewmory.json'));
    assert.equal(recoveryPath(directories, blank), path.join(folder, 'mewmory.recovery.json'));
    assert.equal(chatPath(directories, blank), path.join(folder, 'manuscript.jsonl'));
    assert.equal(JSON.stringify(normalizeLocator({ standalone: true, chat: ID })), JSON.stringify(blank));
});

test('no blank story file is ever named into the shared folders', t => {
    const directories = account(t);
    const { id } = createManuscript(directories, { title: 'The lamp' });
    const locator = { ...blank, chat: id };
    mutateState(directories, locator, state => { state.enabled = true; }, 0);
    mutateState(directories, locator, state => { state.enabled = false; }, 1);
    assert.deepEqual(files(path.join(directories.root, 'mewmory')), []);
    const folder = path.join(directories.root, 'story-studio/manuscripts');
    assert.deepEqual(files(folder).filter(name => name.includes('mewmory')), [path.join(id, 'mewmory.json'), path.join(id, 'mewmory.recovery.json')]);
    for (const name of NEVER) assert.equal([statePath(directories, blank), recoveryPath(directories, blank)].some(file => file.endsWith(name)), false);
});

test('the marker is refused with a card, with a group, and with a malformed id', () => {
    for (const change of [
        { avatar: 'Seraphina.png' }, { group: true }, { chat: 'The lamp' }, { chat: 'ms_0123' }, { chat: 'ms_0123456789ABCDEF' },
        { chat: `../${ID}` }, { chat: `${ID}/..` }, { chat: '' }, { standalone: 'yes' }, { standalone: 1 },
    ]) assert.throws(() => normalizeLocator({ ...blank, ...change }), `${JSON.stringify(change)}`);
});

test('an empty card name without the marker is still refused', () => {
    for (const standalone of [undefined, false, null]) {
        assert.throws(() => normalizeLocator({ chat: ID, avatar: '', group: false, standalone }));
    }
});

test('a blank story and a card chat with the same chat value never share a file', t => {
    const directories = account(t);
    const { id } = createManuscript(directories, { title: 'The lamp' });
    const story = { ...blank, chat: id };
    const card = { chat: id, avatar: 'Seraphina.png', group: false };
    const group = { chat: id, avatar: '', group: true };
    for (const locator of [story, card, group]) mutateState(directories, locator, state => { state.enabled = true; }, 0);
    mutateState(directories, story, state => { state.enabled = false; }, 1);
    assert.equal(new Set([story, card, group].map(locator => statePath(directories, locator))).size, 3);
    for (const locator of [card, group]) assert.equal(JSON.parse(fs.readFileSync(statePath(directories, locator), 'utf8')).enabled, true);
});

test('existing lock names are unchanged', t => {
    const directories = account(t);
    const seen = new Set();
    const open = fs.openSync;
    t.mock.method(fs, 'openSync', (file, ...rest) => {
        if (path.basename(String(file)).startsWith('.neconyan-chat-')) seen.add(path.dirname(String(file)));
        return open(file, ...rest);
    });
    const [locator] = PINNED[0];
    mutateState(directories, locator, state => { state.enabled = true; }, 0);
    assert.deepEqual([...seen], [path.join(directories.root, 'mewmory/stories')]);
    seen.clear();
    const { id } = createManuscript(directories, { title: 'The lamp' });
    mutateState(directories, { ...blank, chat: id }, state => { state.enabled = true; }, 0);
    assert.deepEqual([...seen], [path.join(directories.root, 'story-studio/manuscripts')], 'the lock sits beside the story folder, so a lock never recreates it');
});
