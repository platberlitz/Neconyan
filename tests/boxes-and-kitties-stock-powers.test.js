import { describe, expect, it } from '@jest/globals';

import { BUNDLED_GENRE_IDS } from '../src/boxes-and-kitties/genres.js';
import { framesFor } from '../src/boxes-and-kitties/rules/frames.js';
import {
    budgetFor,
    clampPowerSheet,
    domainsFor,
    fitSettingSheet,
    sheetFits,
    stockOptions,
    stockPowers,
} from '../src/boxes-and-kitties/rules/powers.js';
import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';

const COSMIC = new Set(stockPowers('cosmic-horror').map((card) => card.name));
const OWN_SET_GENRES = BUNDLED_GENRE_IDS.filter((genreId) => !['cosmic-horror', 'cosy-mystery'].includes(genreId));
const ROOMY = { count: 5, points: 40, heavyMax: 1 };
const BANNED = new RegExp(`${['led', 'ger'].join('')}|[\\u2013\\u2014]`, 'i');

describe('powers: every bundled genre has its own stock powers', () => {
    it('covers all 16 bundled genres', () => {
        expect(BUNDLED_GENRE_IDS).toHaveLength(16);
        expect(OWN_SET_GENRES).toHaveLength(14);
    });

    it('never shares a stock power name between two genres', () => {
        const seen = new Map();
        for (const genreId of BUNDLED_GENRE_IDS) {
            for (const card of stockPowers(genreId)) {
                expect(seen.get(card.name) ?? genreId).toBe(genreId);
                seen.set(card.name, genreId);
            }
        }
    });

    it.each(OWN_SET_GENRES)('%s has 8 stock powers of its own, none borrowed from Cosmic Horror', (genreId) => {
        const stock = stockPowers(genreId);
        expect(stock).not.toBe(stockPowers('cosmic-horror'));
        expect(stock).toHaveLength(8);
        expect(stock.filter((card) => COSMIC.has(card.name))).toEqual([]);
        expect(stock.some((card) => card.domain === 'martial')).toBe(true);
        expect(stock.some((card) => card.domain === 'social')).toBe(true);
        expect(stock.filter((card) => card.kind === 'heal')).toHaveLength(1);
        expect(stock.filter((card) => card.band === 'heavy')).toHaveLength(1);
        expect(new Set(stock.map((card) => card.kind)).size).toBeGreaterThanOrEqual(6);
    });

    it.each(BUNDLED_GENRE_IDS)('%s stock powers pass the clamp untouched, in the genre frames', (genreId) => {
        for (const card of stockOptions(genreId)) {
            const draft = { ...card, domain: card.tags.domain, drawback: card.drawback.kind };
            const result = clampPowerSheet({ mode: 'custom', cards: [draft] }, ROOMY, { genreId });
            expect(result.notes).toEqual([]);
            expect(result.cards[0]).toMatchObject({ name: card.name, kind: card.kind, band: card.band, target: card.target, range: card.range, cost: card.cost, cooldown: card.cooldown, rider: card.rider, clampNotes: [] });
            expect(card.frames).toEqual(framesFor(genreId));
            expect(domainsFor(genreId)).toContain(card.tags.domain);
            expect(`${card.name} ${card.description}`).not.toMatch(BANNED);
        }
    });

    it.each(BUNDLED_GENRE_IDS)('%s fits every tier and the party member budget from its own stock', (genreId) => {
        const names = new Set(stockPowers(genreId).map((card) => card.name));
        const budgets = [...TIER_ORDER.map((tierId) => budgetFor(tierId)), budgetFor('alley-cat', { member: true })];
        for (const budget of budgets) {
            for (const result of [clampPowerSheet(null, budget, { genreId }), { cards: fitSettingSheet(budget, genreId, { seed: genreId, hints: 'quick strike' }), notes: [] }]) {
                expect(result.notes).toEqual([]);
                expect(result.cards.length).toBe(Math.min(budget.count, 5));
                expect(sheetFits(result.cards, budget)).toBe(true);
                expect(result.cards.every((card) => names.has(card.name))).toBe(true);
            }
        }
    });
});
