// Golden checks for the shipped rules tables. A campaign freezes RULES_HASH
// when it begins; changing any table changes the hash, which must come with a
// new rules version file rather than an edit to v1.

import { describe, expect, it } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { MAX_REROLLS_PER_TURN, RULES_VERSION } from '../src/boxes-and-kitties/rules/constants.js';
import { RULES_HASH, rulesTerms } from '../src/boxes-and-kitties/rules/version.js';
import * as v1 from '../src/boxes-and-kitties/rules/tables/v1.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tablesDir = path.join(here, '..', 'src', 'boxes-and-kitties', 'rules', 'tables');

const PINNED_RULES_HASH = '5d96f2ebc449185a5171179b0262986c2f78782a73c9f154d581d39480c3eeb9';
const PINNED_TABLE_FILES = {
    'v1.js': '5aababed0aad75b8c3768986804c0dc5836b974560940b939c3f1e7a557e8599',
};

function fileHash(file) {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    return crypto.createHash('sha256').update(text).digest('hex');
}

describe('Boxes & Kitties rules golden tables', () => {
    it('pins the rules version and the hash of the canonical tables', () => {
        expect(RULES_VERSION).toBe('bk-rules/1');
        expect(RULES_HASH).toBe(PINNED_RULES_HASH);
        expect(sha256Hex(canonicalJson(v1.RULES_TABLES))).toBe(PINNED_RULES_HASH);
        expect(rulesTerms()).toEqual({ rulesVersion: 'bk-rules/1', rulesHash: PINNED_RULES_HASH });
    });

    it('pins every shipped table file byte for byte', () => {
        const shipped = fs.readdirSync(tablesDir).filter(name => name.endsWith('.js')).sort();
        expect(shipped).toEqual(Object.keys(PINNED_TABLE_FILES).sort());
        for (const [name, hash] of Object.entries(PINNED_TABLE_FILES)) {
            expect(fileHash(path.join(tablesDir, name))).toBe(hash);
        }
    });

    it('freezes the tables so code cannot change them at run time', () => {
        expect(Object.isFrozen(v1.RULES_TABLES)).toBe(true);
        expect(Object.isFrozen(v1.RULES_TABLES.TIERS.feral)).toBe(true);
        expect(Object.isFrozen(v1.RULES_TABLES.HARM.deadly)).toBe(true);
        expect(() => { v1.RULES_TABLES.TIERS.feral.targetMod = 50; }).toThrow(TypeError);
    });

    it('keeps the headline numbers of the tier and length tables', () => {
        const tiers = v1.TIER_ORDER.map(id => {
            const tier = v1.TIERS[id];
            return [id, tier.targetMod, tier.critFailFrom, tier.critSuccessTo, tier.harmMultiplier, tier.secondWinds,
                tier.rerollsPerTurn, tier.startDoom, tier.critFailExtraDoom, tier.calamity.minorOnly, tier.calamity.cards,
                tier.startSupplies, tier.restHealthPerSupply, tier.assistTokens, tier.overtimeDoomEvery];
        });
        expect(tiers).toEqual([
            ['housecat', 10, 100, 3, 0.75, 2, 1, 0, 0, true, 1, 6, 10, 3, 2],
            ['alley-cat', 0, 100, 1, 1, 1, 1, 0, 1, false, 1, 5, 8, 2, 1],
            ['feral', -10, 98, 1, 1.25, 0, 1, 1, 1, false, 1, 4, 6, 1, 1],
            ['ironcat', -15, 96, 1, 1.5, 0, 0, 2, 2, false, 2, 3, 6, 0, 1],
        ]);
        expect(v1.TIERS.housecat.rerollsPerCampaign).toBeNull();
        expect(v1.TIERS['alley-cat'].rerollsPerCampaign).toBeNull();
        expect(v1.TIERS.feral.rerollsPerCampaign).toEqual({ short: 3, standard: 6, long: 10, epic: 15 });
        expect(v1.TIERS.ironcat.rerollsPerCampaign).toBe(0);
        for (const tier of Object.values(v1.TIERS)) expect(tier.rerollsPerTurn).toBeLessThanOrEqual(MAX_REROLLS_PER_TURN);

        expect(v1.LENGTH_ORDER.map(id => {
            const length = v1.LENGTHS[id];
            return [id, length.targetTurns, length.turnCap, length.actBudget, length.objectiveSegments, length.doomMax];
        })).toEqual([
            ['short', 12, 16, 4, 3, 6],
            ['standard', 24, 30, 8, 5, 8],
            ['long', 40, 48, 13, 8, 10],
            ['epic', 60, 72, 20, 12, 12],
        ]);
        expect(v1.HARM).toEqual({ low: [2, 5], medium: [5, 11], high: [9, 18], deadly: [14, 28] });
        expect(v1.BANDS).toEqual({ trivial: 30, easy: 15, standard: 0, hard: -15, severe: -30, desperate: -45 });
    });

    it('lists only forward effects: no undo, revive, refill or remove-scar', () => {
        expect(v1.EFFECT_TYPES).toEqual([
            'health', 'resolve', 'supplies', 'doom', 'objective', 'status.add', 'status.remove', 'item.add', 'item.use',
            'item.damage', 'item.lose', 'npc.disposition', 'npc.kill', 'fact.reveal', 'flag.set', 'scene.move', 'scar.add',
            'secondWind.spend', 'momentum',
        ]);
        for (const banned of ['undo', 'revive', 'refill', 'scar.remove', 'flag.clear', 'npc.revive', 'secondWind.add']) {
            expect(v1.EFFECT_TYPES).not.toContain(banned);
        }
    });

    it('keeps every archetype inside the point-buy limits', () => {
        for (const archetype of Object.values(v1.ARCHETYPES)) {
            expect(archetype.attributes).toHaveLength(v1.ATTRIBUTES.length);
            expect(archetype.attributes.reduce((sum, value) => sum + value, 0)).toBe(35);
            expect(Math.max(...archetype.attributes)).toBeLessThanOrEqual(8);
            const training = Object.values(archetype.training);
            expect(training.reduce((sum, value) => sum + value, 0)).toBe(60);
            expect(Math.max(...training)).toBeLessThanOrEqual(25);
        }
    });
});
