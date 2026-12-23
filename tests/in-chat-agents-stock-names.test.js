import fs from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const agentsUrl = new URL('../public/scripts/extensions/in-chat-agents/', import.meta.url);
const templateDir = new URL('templates/', agentsUrl);

// Names language models reach for by default. Use a persona name such as Miruku, Makiri or Kuro instead.
const STOCK_NAMES = [
    'Aldric', 'Cassian', 'Elara', 'Eldoria', 'Elias', 'Ezra', 'Isolde', 'Kael', 'Kaelen', 'Lyra', 'Lysandra', 'Mara',
    'Marlowe', 'Mira', 'Reyes', 'Sable', 'Seraphina', 'Thorne', 'Tobias', 'Tobin', 'Vance', 'Voss', 'Whitmore',
];
const STOCK_NAME = new RegExp(`(?<![\\p{L}\\p{N}])(?:${STOCK_NAMES.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
const BANNED_NAMES_LIST = /\b(?:avoid|ban|banned|forbidden|overused)\b[^.:]*\bnames?\b/i;

function findStockNames(text) {
    return String(text).split('\n')
        .filter(line => !BANNED_NAMES_LIST.test(line))
        .flatMap(line => line.match(STOCK_NAME) ?? []);
}

function collectStrings(value) {
    if (typeof value === 'string') return [value];
    return value && typeof value === 'object' ? Object.values(value).flatMap(collectStrings) : [];
}

describe('stock names in bundled agents', () => {
    const templates = fs.readdirSync(templateDir).filter(name => name.endsWith('.json'));

    test.each(templates)('%s uses no stock names in its examples', (name) => {
        const template = JSON.parse(fs.readFileSync(new URL(name, templateDir), 'utf8'));
        expect(collectStrings(template).flatMap(findStockNames)).toEqual([]);
    });

    test.each([
        new URL('companion/chatroom-styles.js', agentsUrl),
        new URL('pathfinder/tools/remember.js', agentsUrl),
        new URL('../src/mewmory/contracts.js', import.meta.url),
    ])('%s uses no stock names in its prompt text', (url) => {
        expect(findStockNames(fs.readFileSync(url, 'utf8'))).toEqual([]);
    });

    test('a banned-names list may still name them', () => {
        expect(findStockNames('Banned names: Elara, Lyra, Kael')).toEqual([]);
        expect(findStockNames('Mara | seated | the bar')).toEqual(['Mara']);
        expect(findStockNames('Tamara and the marauders')).toEqual([]);
    });
});
