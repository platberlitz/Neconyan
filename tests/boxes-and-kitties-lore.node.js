import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-lore-'));
const configPath = path.join(configDir, 'config.yaml');
fs.copyFileSync(fileURLToPath(new URL('../default/config.yaml', import.meta.url)), configPath);
setConfigFilePath(configPath);

const { POWER_DIGEST_TOKENS, powerDigest } = await import('../src/boxes-and-kitties/lore.js');
const { getCounter } = await import('../src/mewmory/tokens.js');
const { count } = await getCounter('o200k_base');

const BOOK = 'Hollowmere Lore';
const COAST = 'Lantern Coast';
const LORE = [
    { world: BOOK, uid: 0, comment: 'World premise', key: ['hollowmere'], constant: true, order: 10, position: 0,
        content: 'Hollowmere is a drowned river kingdom. Magic always costs the caster breath.' },
    { world: BOOK, uid: 1, comment: 'Shadow magic rules', key: ['shadow', 'shade'], order: 100, position: 0,
        content: 'Shadow-walking moves a body only between connected shadows within a stone\'s throw. The Lantern Guild hunts unlicensed shade-walkers.' },
    { world: BOOK, uid: 2, comment: 'Lantern Guild', key: ['Lantern Guild'], order: 90, position: 0,
        content: 'The Lantern Guild licenses all light-magic. Its wardens carry sunstone lamps.' },
    { world: BOOK, uid: 8, comment: 'Tavern menu', key: ['ale', 'tavern'], order: 40, position: 0,
        content: 'The Soggy Paw tavern serves eel pie and brown ale.' },
    { world: BOOK, uid: 9, comment: 'Disabled entry', key: ['shadow'], disable: true, order: 200, position: 0,
        content: 'DISABLED ENTRY SHOULD NEVER APPEAR.' },
    { world: COAST, uid: 0, comment: 'Smugglers', key: ['smuggler', 'heist'], order: 95, position: 1,
        content: 'Coast smugglers trade in stolen sunstone and know every shadowed pier.' },
];
const PIECES = [
    'I melt into a shadow and strike from another shadow nearby.',
    'Mira is a cat-folk thief with silver whiskers.',
    'A job on the flooded docks during the lantern festival.',
    'genre: heist fantasy; domains: shadow, gadget, social',
];

test('the power digest reads every scan piece and keeps the book and entry of each kept entry', async () => {
    const digest = await powerDigest({ entries: LORE, pieces: PIECES, personaDescription: PIECES[1] });
    const ids = digest.kept.map(entry => `${entry.book}#${entry.uid}`);
    assert.equal(digest.source, 'scan');
    assert.ok(ids.includes(`${BOOK}#0`), 'the constant premise is kept');
    assert.ok(ids.includes(`${BOOK}#1`), 'the typed shadow power wakes the shadow rules');
    assert.ok(ids.includes(`${BOOK}#2`), 'recursion reaches the Lantern Guild');
    assert.ok(ids.includes(`${COAST}#0`), 'the last scan piece (genre words) is still read');
    assert.ok(!ids.includes(`${BOOK}#8`), 'unrelated entries stay out');
    assert.doesNotMatch(digest.text, /DISABLED/);
    assert.ok(digest.tokens <= POWER_DIGEST_TOKENS);
    assert.ok(digest.domains.includes('shadow'));
    for (const entry of digest.kept) assert.ok(entry.keys.length > 0);
});

const FLOOD = Array.from({ length: 30 }, (_, index) => ({
    world: 'Flood', uid: index, comment: `flood ${index}`, key: ['shadow'], order: 300 - index, position: 0,
    content: `Flood entry ${index}: ${'shadow lore sentence with several ordinary words. '.repeat(4)}`,
}));

test('a context with no room left keeps the 300-token floor and trims keyword entries before the constant setting entries', async () => {
    const flood = FLOOD;
    const digest = await powerDigest({ entries: [...flood, ...LORE], pieces: PIECES, limits: { context: 16384 } });
    const ids = digest.kept.map(entry => `${entry.book}#${entry.uid}`);
    assert.ok(ids.includes(`${BOOK}#0`), 'the constant premise survives a flood of keyword entries');
    assert.ok(digest.tokens <= POWER_DIGEST_TOKENS);
    assert.ok(count(digest.text) <= POWER_DIGEST_TOKENS + digest.kept.length);
    assert.ok(digest.kept.length < flood.length);
});

test('a large context window carries every matching lore entry into power drafting', async () => {
    const digest = await powerDigest({ entries: [...FLOOD, ...LORE], pieces: PIECES, limits: { context: 200000 } });
    const ids = new Set(digest.kept.map(entry => `${entry.book}#${entry.uid}`));
    for (const entry of FLOOD) assert.ok(ids.has(`Flood#${entry.uid}`), `flood ${entry.uid} kept`);
    assert.ok(ids.has(`${BOOK}#0`));
    assert.ok(digest.tokens > POWER_DIGEST_TOKENS, 'the budget grew with the context window');
});

test('no lore or no scan text gives an empty digest', async () => {
    assert.deepEqual(await powerDigest({ entries: [], pieces: PIECES }), { text: '', kept: [], domains: [], tokens: 0, source: 'none' });
    assert.equal((await powerDigest({ entries: LORE, pieces: ['', '  '] })).text, '');
});

test('the digest code never changes the keyword activation policy', () => {
    const source = fs.readFileSync(fileURLToPath(new URL('../src/boxes-and-kitties/lore.js', import.meta.url)), 'utf8');
    assert.doesNotMatch(source, /setKeywordActivationPolicy/);
});
