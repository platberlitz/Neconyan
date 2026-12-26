import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';

import {
    BUNDLED_GENRE_IDS, KAMIGE_GENRE_IDS,
    DECK_SIZE,
    GENRES,
    GENRES_DIR,
    MIN_MINOR_CARDS,
    REJECTED_GENRES,
    complicationPool,
    genreFor,
    genreSummaries,
    loadGenres,
    validateGenre,
} from '../src/boxes-and-kitties/genres.js';
import { GENRES as LEGACY_GENRES, genreFor as legacyGenreFor } from '../src/boxes-and-kitties/content/genres.js';
import { SIGNATURE_IDS } from '../src/boxes-and-kitties/rules/signature.js';
import { STAKES } from '../src/boxes-and-kitties/rules/tables/v1.js';

function rawPack(id) {
    return JSON.parse(fs.readFileSync(path.join(GENRES_DIR, `${id}.json`), 'utf8'));
}

describe('genre packs', () => {
    it('ships all sixteen packs and every one is valid', () => {
        expect(BUNDLED_GENRE_IDS).toHaveLength(16);
        expect(REJECTED_GENRES).toEqual([]);
        expect(Object.keys(GENRES).sort()).toEqual([...BUNDLED_GENRE_IDS].sort());
        const files = fs.readdirSync(GENRES_DIR).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort();
        expect(files).toEqual([...BUNDLED_GENRE_IDS, ...KAMIGE_GENRE_IDS].sort());
        for (const id of BUNDLED_GENRE_IDS) {
            expect(validateGenre(rawPack(id), { fileId: id })).toEqual({ ok: true, errors: [] });
        }
    });

    it.each(BUNDLED_GENRE_IDS)('%s has a full deck, a harm mix that sums to 1 and its own signature', id => {
        const genre = genreFor(id);
        expect(genre.schema).toBe('bk.genre/1');
        expect(genre.complicationDeck).toHaveLength(DECK_SIZE);
        expect(genre.complicationDeck.filter(card => card.minor).length).toBeGreaterThanOrEqual(MIN_MINOR_CARDS);
        expect(new Set(genre.complicationDeck.map(card => card.id)).size).toBe(DECK_SIZE);
        expect(new Set(genre.complicationDeck.map(card => card.stake))).toEqual(new Set(STAKES));
        const { health, resolve } = genre.mechanics.harmMix;
        expect(Math.abs(health + resolve - 1)).toBeLessThan(1e-9);
        expect(genre.mechanics.doomRate).toBeGreaterThanOrEqual(0.5);
        expect(genre.mechanics.doomRate).toBeLessThanOrEqual(1.5);
        expect(SIGNATURE_IDS).toContain(genre.mechanics.signatureRule);
        expect(genre.skills).toHaveLength(3);
        expect(genre.content.allowed).toContain(genre.content.defaultIntensity);
        expect(Object.isFrozen(genre)).toBe(true);
        const text = JSON.stringify(rawPack(id));
        expect(text).not.toMatch(/\u2014/);
        expect(text).not.toMatch(new RegExp('led' + 'ger', 'i'));
    });

    it('gives each bundled genre a different signature rule', () => {
        const rules = BUNDLED_GENRE_IDS.map(id => GENRES[id].mechanics.signatureRule);
        expect(new Set(rules).size).toBe(16);
        expect(GENRES['cosy-mystery'].mechanics.signatureRule).toBe('gentle-stakes');
        expect(GENRES['cosmic-horror'].mechanics.signatureRule).toBe('forbidden-knowledge');
        expect(GENRES['space-opera'].vitalLabels.supplies).toBe('Ship Power');
        expect(GENRES['pirate-seas'].vitalLabels.resolve).toBe('Crew Morale');
        expect(GENRES['cosy-mystery'].content.allowed).toEqual(['mild']);
    });

    it('keeps the old import path working', () => {
        expect(LEGACY_GENRES).toBe(GENRES);
        expect(legacyGenreFor('cosmic-horror')).toBe(GENRES['cosmic-horror']);
        expect(() => genreFor('space-western')).toThrow(RangeError);
    });

    it('summarises the packs for the setup screen without the decks', () => {
        const summaries = genreSummaries();
        expect(summaries.map(entry => entry.id)).toEqual(BUNDLED_GENRE_IDS);
        for (const entry of summaries) {
            expect(entry).not.toHaveProperty('complicationDeck');
            expect(entry.signature.terms.length).toBeGreaterThan(10);
        }
    });
});

describe('validateGenre', () => {
    const base = () => rawPack('high-fantasy');

    it.each([
        ['schema', pack => { pack.schema = 'bk.genre/2'; }],
        ['file id', pack => { pack.id = 'other-genre'; }],
        ['two skills', pack => { pack.skills.pop(); }],
        ['unknown attribute', pack => { pack.skills[0].attribute = 'charm'; }],
        ['short deck', pack => { pack.complicationDeck.pop(); }],
        ['too few minor cards', pack => { pack.complicationDeck.forEach(card => { card.minor = false; }); }],
        ['harm mix', pack => { pack.mechanics.harmMix = { health: 0.5, resolve: 0.4 }; }],
        ['doom rate', pack => { pack.mechanics.doomRate = 2; }],
        ['signature', pack => { pack.mechanics.signatureRule = 'made-up'; }],
        ['open effect', pack => { pack.complicationDeck[0].effects = [{ type: 'flag.set', id: 'x' }]; }],
        ['art style', pack => { pack.art.qigStyle = 'not-a-style'; }],
        ['hue', pack => { pack.art.atmosphere.hue = 400; }],
        ['strength', pack => { pack.art.atmosphere.strength = 2; }],
        ['intensity', pack => { pack.content.defaultIntensity = 'grim'; pack.content.allowed = ['mild']; }],
    ])('rejects a pack with a bad %s', (label, edit) => {
        const pack = base();
        edit(pack);
        const verdict = validateGenre(pack, { fileId: 'high-fantasy' });
        expect(verdict.ok).toBe(false);
        expect(verdict.errors.length).toBeGreaterThan(0);
    });

    it('leaves a failing pack out instead of offering it', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-genres-'));
        try {
            const good = base();
            const bad = base();
            bad.mechanics.harmMix = { health: 1, resolve: 1 };
            fs.writeFileSync(path.join(dir, 'high-fantasy.json'), JSON.stringify(good));
            fs.writeFileSync(path.join(dir, 'dark-fantasy.json'), JSON.stringify({ ...bad, id: 'dark-fantasy' }));
            const loaded = loadGenres(dir);
            expect(Object.keys(loaded.genres)).toEqual(['high-fantasy']);
            expect(loaded.rejected.map(entry => entry.id)).toContain('dark-fantasy');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('complicationPool', () => {
    it('filters cards above the content intensity', () => {
        const order = { mild: 0, dark: 1, grim: 2 };
        for (const id of BUNDLED_GENRE_IDS) {
            const mild = complicationPool(id, { intensity: 'mild' });
            expect(mild.length).toBeGreaterThan(0);
            expect(mild.every(card => order[card.intensity ?? 'mild'] === 0)).toBe(true);
            expect(complicationPool(id, { intensity: 'grim' })).toHaveLength(DECK_SIZE);
        }
    });

    it('mixes in half a secondary deck', () => {
        const pool = complicationPool('heist-caper', { secondaryId: 'noir-detective', intensity: 'grim' });
        const secondary = new Set(GENRES['noir-detective'].complicationDeck.map(card => card.id));
        expect(pool.length).toBeGreaterThan(DECK_SIZE);
        expect(pool.filter(card => secondary.has(card.id)).length).toBeLessThanOrEqual(10);
    });
});
