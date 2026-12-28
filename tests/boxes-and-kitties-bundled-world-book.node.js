import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setConfigFilePath } from '../src/util.js';

const campaignId = 'the-pale-blue-envelope';
const kamigeId = 'noon-at-midnight';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-story-lore-'));
const config = path.join(temp, 'config.yaml');
fs.copyFileSync(new URL('../default/config.yaml', import.meta.url), config);
setConfigFilePath(config);
const { bundledStoryBook } = await import('../src/boxes-and-kitties/story-lore.js');
const { loadLorebookEntries, retrieveLoreForScene } = await import('../src/boxes-and-kitties/lore.js');
const { evidenceResolverFor } = await import('../src/boxes-and-kitties/opening-input.js');
const { getWorldInfoFilename } = await import('../src/endpoints/worldinfo.js');

function directories(t) {
    const worlds = fs.mkdtempSync(path.join(temp, 'worlds-'));
    t.after(() => fs.rmdirSync(worlds));
    return { worlds };
}

test('both stories can retrieve their setting lore on a fresh account without installing the book', async (t) => {
    const account = directories(t);
    const book = bundledStoryBook(campaignId);
    const original = fs.readFileSync(book.file);
    try {
        for (const [id, gm] of [[campaignId, 'beau'], [kamigeId, 'bella']]) {
            const campaign = { frozen: { genre: 'cyberpunk', scenario: { id }, gm: { id: gm } } };
            const resolve = evidenceResolverFor({ campaign }, {}, { directories: account });
            const evidence = await resolve({ scanText: 'South Overpass Market' });
            assert.ok(evidence.loreHits.some(hit => hit.book === book.name));
        }
        assert.deepEqual(fs.readdirSync(account.worlds), []);
    } finally {
        assert.deepEqual(fs.readFileSync(book.file), original);
    }
});

test('a build based on a bundled story retrieves its Bible and the borrowed book together', async (t) => {
    const account = directories(t);
    const campaign = {
        frozen: { genre: 'cyberpunk', scenario: { id: 'my-build', basedOn: campaignId } },
        bible: [{ title: 'A quiet counter', keys: ['South Overpass Market'], text: 'The counter closes at dusk.' }],
    };
    const resolve = evidenceResolverFor({ campaign }, {}, { directories: account });
    const { loreHits } = await resolve({ scanText: 'South Overpass Market' });
    assert.ok(loreHits.some(hit => hit.book === bundledStoryBook(campaignId).name));
    assert.ok(loreHits.some(hit => hit.book === 'Campaign Bible'));
    assert.deepEqual(fs.readdirSync(account.worlds), []);
});

test('checked names wake their entries; only Noon omits Pell from the bundled copy', async () => {
    const book = bundledStoryBook(campaignId);
    const campaign = await loadLorebookEntries(null, [], book);
    const kamige = await loadLorebookEntries(null, [], bundledStoryBook(kamigeId));
    const pell = campaign.entries.find(entry => entry.key?.includes('Pell'));
    assert.ok(pell);
    assert.deepEqual(kamige.entries, campaign.entries.filter(entry => entry.uid !== pell.uid));
    for (const name of [
        'South Overpass Market', 'Automated Media Archive', 'Suspended Moss-Bridges', 'The Stampworks',
        'Tamsin Duarte', 'Mireille Dantès', 'Auntie Berta', 'Soraia Bento', 'Kip Kowalski', 'Gideon Marlowe',
        'Clatter', 'Viktor Novak', 'Dr. Kovacs', 'Pell',
    ]) {
        const expected = campaign.entries.filter(entry => entry.key?.includes(name)).map(entry => String(entry.uid));
        assert.ok(expected.length, name);
        const { hits } = await retrieveLoreForScene({
            loreConfig: { books: [book.name] }, preloaded: campaign, scanText: name, tokenBudget: 16000,
            countTokens: text => Math.ceil(text.length / 4),
        });
        assert.ok(hits.some(hit => expected.includes(hit.uid)), name);
    }
});

test('the same-name account book wins only when attached and is read once', async (t) => {
    const account = directories(t);
    const storyBook = bundledStoryBook('noon-at-midnight');
    const file = path.join(account.worlds, getWorldInfoFilename(storyBook.name));
    const text = JSON.stringify({ entries: { 0: { uid: 0, key: ['Pell'], content: 'A line from the account book.' } } });
    fs.writeFileSync(file, text);
    try {
        const unselected = await loadLorebookEntries(account, [], storyBook);
        assert.ok(unselected.entries.length > 1);
        const selected = await loadLorebookEntries(account, [storyBook.name, storyBook.name], storyBook);
        assert.deepEqual(selected.entries.map(entry => entry.content), ['A line from the account book.']);
        assert.deepEqual(selected.missing, []);
        assert.equal(fs.readFileSync(file, 'utf8'), text);
    } finally {
        fs.unlinkSync(file);
    }
});
