import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { withoutAuthoredNames } from '../src/boxes-and-kitties/content/authored-names.js';

import {
    ALL_BANNED_NAMES,
    BASE_BANNED_NAMES,
    BK_EXTRA_DEFAULT_BANNED_NAMES,
    EXTENDED_LLM_BANNED_NAMES,
    PROSE_DEFAULTS,
    bannedLexiconBlock,
    effectiveBannedLexicon,
    findBannedNameHits,
} from '../src/boxes-and-kitties/prompts/banned-names.js';

const ROOT = process.cwd();
const SCENARIOS_DIR = path.join(ROOT, 'default/content/boxes-and-kitties/scenarios');
const KAMIGE_DIR = path.join(ROOT, 'default/content/boxes-and-kitties/kamige');
const GENRES_DIR = path.join(ROOT, 'default/content/boxes-and-kitties/genres');

const ENTITY_KEY_PATTERN = /(?:^|\.)(?:cast\[\d+\]\.name|people\[\d+\]\.name|locations\[\d+\]\.name|npcs\[\d+\]\.name|party\[\d+\]\.name|allies\[\d+\]\.name|firstNames\[\d+\]|surnames\[\d+\]|places\[\d+\]|speakerName|speakerId)$/i;
const KAMIGE_PERSON_REFERENCE = /^kamige\.(?:chart\.scenes\[\d+\]\.present\[\d+\]|.*\.(?:npc|speaker))$/;

function scanJsonNode(value, pathPrefix, hits, file) {
    if (typeof value === 'string') {
        const mode = ENTITY_KEY_PATTERN.test(pathPrefix) ? 'entity' : 'prose';
        const storyId = path.basename(file, '.json');
        const reference = KAMIGE_PERSON_REFERENCE.test(pathPrefix) && /^[a-z]+(?:-[a-z]+)+$/.test(value)
            ? value.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ')
            : null;
        const isAuthoredReference = reference && withoutAuthoredNames(reference, storyId, { entity: true }) === '';
        const checked = isAuthoredReference ? '' : withoutAuthoredNames(value, storyId, { entity: mode === 'entity' });
        for (const hit of findBannedNameHits(checked, { mode })) {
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
    it('ships the full 90-name list on by default (54 base + Mara + 35 extended)', () => {
        assert.equal(BASE_BANNED_NAMES.length, 54);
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

    it('keeps bundled campaigns and the new kamige free of unapproved banned names', () => {
        const hits = [];
        const files = fs.readdirSync(SCENARIOS_DIR).filter(name => name.endsWith('.json')).sort()
            .map(name => path.join(SCENARIOS_DIR, name));
        files.push(path.join(KAMIGE_DIR, 'noon-at-midnight.json'));
        for (const full of files) {
            const data = JSON.parse(fs.readFileSync(full, 'utf8'));
            scanJsonNode(data, '', hits, path.relative(ROOT, full));
        }
        assert.deepEqual(hits, []);
    });

    it('allows only the exact names in their own bundled stories', () => {
        for (const [story, first, full, other] of [
            ['the-pale-blue-envelope', 'Gideon', 'Gideon Marlowe', 'Gideon Mercer'],
            ['noon-at-midnight', 'Viktor', 'Viktor Novak', 'Viktor Mercer'],
        ]) {
            assert.equal(withoutAuthoredNames(full, story, { entity: true }), '');
            assert.equal(withoutAuthoredNames(`Dr ${full}`, story, { entity: true }), `Dr ${full}`);
            assert.equal(withoutAuthoredNames(full, 'neon-wake'), full);
            assert.equal(withoutAuthoredNames(other, story), other);
            const checked = withoutAuthoredNames(`${full} waved to ${first}.`, story);
            assert.deepEqual(findBannedNameHits(checked).map(hit => hit.name), [first]);
        }
    });

    it('accepts an approved person reference without allowing that identifier in prose or other stories', () => {
        const hits = [];
        const reference = 'kamige.chart.scenes[0].present[0]';
        scanJsonNode('viktor-novak', reference, hits, 'noon-at-midnight.json');
        scanJsonNode('viktor', reference, hits, 'noon-at-midnight.json');
        scanJsonNode('viktor-novak', 'kamige.chart.scenes[0].goal', hits, 'noon-at-midnight.json');
        scanJsonNode('viktor-novak', reference, hits, 'neon-wake.json');
        assert.deepEqual(hits.map(hit => [hit.file, hit.path, hit.name]), [
            ['noon-at-midnight.json', reference, 'Viktor'],
            ['noon-at-midnight.json', 'kamige.chart.scenes[0].goal', 'Viktor'],
            ['neon-wake.json', reference, 'Viktor'],
        ]);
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
