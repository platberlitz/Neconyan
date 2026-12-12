import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
    ALL_BANNED_NAMES,
    BK_EXTRA_DEFAULT_BANNED_NAMES,
    EXTENDED_LLM_BANNED_NAMES,
    PROSE_DEFAULTS,
    PURA_BANNED_NAMES,
    bannedLexiconBlock,
    effectiveBannedLexicon,
    findBannedNameHits,
} from '../src/boxes-and-kitties/prompts/banned-names.js';

const ROOT = process.cwd();
const SCENARIOS_DIR = path.join(ROOT, 'default/content/boxes-and-kitties/scenarios');
const GENRES_DIR = path.join(ROOT, 'default/content/boxes-and-kitties/genres');

const ENTITY_KEY_PATTERN = /(?:^|\.)(?:cast\[\d+\]\.name|people\[\d+\]\.name|locations\[\d+\]\.name|npcs\[\d+\]\.name|party\[\d+\]\.name|allies\[\d+\]\.name|firstNames\[\d+\]|surnames\[\d+\]|places\[\d+\]|speakerName|speakerId)$/i;

function scanJsonNode(value, pathPrefix, hits, file) {
    if (typeof value === 'string') {
        const mode = ENTITY_KEY_PATTERN.test(pathPrefix) ? 'entity' : 'prose';
        for (const hit of findBannedNameHits(value, { mode })) {
            hits.push({ file, path: pathPrefix, ...hit });
        }
        return;
    }
    if (Array.isArray(value)) {
        value.forEach((item, index) => scanJsonNode(item, `${pathPrefix}[${index}]`, hits, file));
        return;
    }
    if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key;
            scanJsonNode(child, nextPath, hits, file);
        }
    }
}

describe('Boxes & Kitties banned-name lexicon and permanent CI guard', () => {
    it('ships the full 90-name list on by default (54 Pura + Mara + 35 extended)', () => {
        assert.equal(PURA_BANNED_NAMES.length, 54);
        assert.deepEqual([...BK_EXTRA_DEFAULT_BANNED_NAMES], ['Mara']);
        assert.equal(EXTENDED_LLM_BANNED_NAMES.length, 35);
        assert.equal(ALL_BANNED_NAMES.length, 90);
        assert.equal(new Set(ALL_BANNED_NAMES.map(name => name.toLowerCase())).size, 90);
        assert.equal(PROSE_DEFAULTS.banDefaultNames, true);
        assert.equal(PROSE_DEFAULTS.banExtendedNames, true);
    });

    it('uses proper-noun-only matching for common English words and exempts Isla Dorada', () => {
        const benign = [
            'Stone steps lead down to the harbour.',
            'Frost coats the iron latch and the thorn bushes beyond the gate.',
            'A lily floats near the pier in the shadow of the hull.',
            'The steel cable snapped across the cross-beam.',
            'Rivers of rain drummed on the slate roof.',
            'She sang a clear aria beside a glowing ember.',
            'A distant nova flared behind Isla Dorada at dusk.',
        ].join(' ');
        assert.deepEqual(findBannedNameHits(benign, { mode: 'prose' }), []);

        const flagged = [
            'Major Silas Crane stepped forward.',
            'Ada Thorne watched from the quay.',
            'Dr Clara Voss opened her satchel.',
            'Elias Crane adjusted his spectacles.',
            'Mara Quill checked her wrist-slate.',
            'Dot Mercer tapped the glass.',
            'Lord Stone smiled thinly.',
            'Vesper waited on the gangway.',
        ];
        for (const line of flagged) {
            const hits = findBannedNameHits(line, { mode: 'prose' });
            assert.ok(hits.length > 0, `Expected banned-name hit in: ${line}`);
        }
    });

    it('exempts player character names and explicit allow-list entries without weakening other bans', () => {
        const allow = ['Elena Maris'];
        const lexicon = effectiveBannedLexicon(PROSE_DEFAULTS, allow);
        assert.equal(lexicon.names.includes('Elena'), false);
        assert.equal(lexicon.names.includes('Mara'), true);
        assert.deepEqual(findBannedNameHits('Elena stepped onto the quay.', { allowNames: allow }), []);
        assert.equal(findBannedNameHits('Mara stepped onto the quay.', { allowNames: allow }).length, 1);

        const customBlock = bannedLexiconBlock({
            ...PROSE_DEFAULTS,
            extraBannedNames: ['Zephyrion'],
            extraBannedPhrases: ['shivers down your spine'],
        }, allow);
        assert.ok(customBlock.includes('Zephyrion'));
        assert.ok(customBlock.includes('shivers down your spine'));
        assert.equal(customBlock.includes('Elena,'), false);
    });

    it('keeps every bundled scenario JSON free of banned names', () => {
        const files = fs.readdirSync(SCENARIOS_DIR).filter(name => name.endsWith('.json')).sort();
        assert.ok(files.length >= 7);
        const hits = [];
        for (const name of files) {
            const full = path.join(SCENARIOS_DIR, name);
            const data = JSON.parse(fs.readFileSync(full, 'utf8'));
            scanJsonNode(data, '', hits, `scenarios/${name}`);
        }
        assert.deepEqual(hits, []);
    });

    it('keeps every bundled genre JSON free of banned names', () => {
        const files = fs.readdirSync(GENRES_DIR).filter(name => name.endsWith('.json')).sort();
        assert.ok(files.length >= 11);
        const hits = [];
        for (const name of files) {
            const full = path.join(GENRES_DIR, name);
            const data = JSON.parse(fs.readFileSync(full, 'utf8'));
            scanJsonNode(data, '', hits, `genres/${name}`);
        }
        assert.deepEqual(hits, []);
    });

    it('keeps bundled content, powers, narration prompt examples and fixtures free of banned names', () => {
        const targets = [
            'src/boxes-and-kitties/content/the-lantern-below.js',
            'src/boxes-and-kitties/rules/powers.js',
            'src/boxes-and-kitties/modules/narration.js',
            'src/boxes-and-kitties/modules/battle-narration.js',
            'tests/fixtures/boxes-and-kitties/injection-corpus.json',
            'tests/boxes-and-kitties-tracker-seed.js',
        ];
        const hits = [];
        for (const rel of targets) {
            const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            for (const hit of findBannedNameHits(raw, { mode: 'prose' })) {
                hits.push({ file: rel, ...hit });
            }
        }
        assert.deepEqual(hits, []);
    });
});
