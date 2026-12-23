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
import { ADVENTURE_RULES_HASH, RULES_HASH, SHEET_RULES_HASH, TRADE_RULES_HASH, adventureTerms, battleTerms, rulesTerms, sheetTerms, tradeTerms } from '../src/boxes-and-kitties/rules/version.js';
import * as v1 from '../src/boxes-and-kitties/rules/tables/v1.js';
import * as adventure from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import * as battle from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import * as trade from '../src/boxes-and-kitties/rules/tables/trade-v1.js';
import * as sheet from '../src/boxes-and-kitties/rules/tables/sheet-v1.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tablesDir = path.join(here, '..', 'src', 'boxes-and-kitties', 'rules', 'tables');

const PINNED_RULES_HASH = '49b57c2cc38e641e03e6297fd4f60d4d3f039f4866c1f060b4cc4bfbc84922a0';
const PINNED_TABLE_FILES = {
    'v1.js': '91c8208bcf79a4fed0c5a95d1d5e2d0ed68c18b2968a31470c6c411d022f111c',
    'battle-v1.js': '1cb6a902be48f2f1cadc23251d30f070bf52cdfe23a7bc8b8860a951c33dd733',
    'adventure-v1.js': '1be6bbb19fd165c147be8cf9bdf844c5ba668de67c9ce55dccff50aee3d5d87c',
    'trade-v1.js': 'e0c814160bdfd2f6558bb4b2cb523644f46ec07592d5de8517393f0fbb7c91d7',
    'sheet-v1.js': '4f54b1bd15e3b81f66f74a65ae49c68fa6ed7cdad357b18de05cae2fdc7bd25e',
    // No game can be started on this pack yet; V5 of Kamige Maker settles its figures and moves this pin once.
    'kamige-v1.js': 'b663d367560821449a7734a0fc77a6caf2f7ddb88ef6270b84aaffebbcde45e1',
    'levels-v1.js': '6163c143b3db374650d3e9f1be84f540101bdddd547737b7281175fe062c9b99',
};
const PINNED_BATTLE_HASH = '11ef60de2efb336ce3316a6229cc0e747ce4dcf793c4d51aec181a99d88aafdf';
const PINNED_ADVENTURE_HASH = 'a35b4a919969451d75525be4ae49fd32ace2b3785b4402099ae27ea797aedf91';
const PINNED_TRADE_HASH = 'e96744c879603e381d37a3c753b4701c056068852e6927c40bb72c434388089e';
const PINNED_SHEET_HASH = '23cba8ef48df831d83c50369c22d03774dddd14f7e6c7b6e27a60899dc79d478';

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

    it('pins the battle tables apart from the exploration rules hash', () => {
        expect(battle.BATTLE_RULES_VERSION).toBe('bk-battle/1');
        expect(sha256Hex(canonicalJson(battle.BATTLE_TABLES))).toBe(PINNED_BATTLE_HASH);
        expect(battleTerms()).toEqual({ version: 'bk-battle/1', hash: PINNED_BATTLE_HASH });
        expect(Object.isFrozen(battle.BATTLE_TABLES)).toBe(true);
        expect(Object.isFrozen(battle.BATTLE_TIERS.ironcat)).toBe(true);
        expect(battle.BATTLE_TIERS.feral.enemyHarm).toBe(1.25);
        expect(battle.BATTLE_TIERS.ironcat.escalationFrom).toBe(6);
    });

    it('pins the adventure tables under their own version and hash, leaving the core and battle rules untouched', () => {
        expect(adventure.ADVENTURE_RULES_VERSION).toBe('bk-adventure/1');
        expect(ADVENTURE_RULES_HASH).toBe(PINNED_ADVENTURE_HASH);
        expect(sha256Hex(canonicalJson(adventure.ADVENTURE_TABLES))).toBe(PINNED_ADVENTURE_HASH);
        expect(adventureTerms()).toEqual({ version: 'bk-adventure/1', hash: PINNED_ADVENTURE_HASH });
        expect(Object.isFrozen(adventure.ADVENTURE_TABLES)).toBe(true);
        expect(Object.isFrozen(adventure.ADVENTURE_TABLES.HINT_PRICES.feral)).toBe(true);
        expect(adventure.QUICK_USES).toEqual({ housecat: 2, 'alley-cat': 1, feral: 1, ironcat: 1 });
        expect(adventure.POCKETS_MAX).toBe(12);
        // New item kinds speak only the existing effect types.
        for (const def of Object.values(adventure.ADVENTURE_CONSUMABLES)) {
            for (const effect of def.effects || []) expect(v1.EFFECT_TYPES).toContain(effect.type);
        }
        expect(Object.keys(v1.CONSUMABLES).every(key => !(key in adventure.ADVENTURE_CONSUMABLES))).toBe(true);
    });

    it('pins the trade tables under their own version and hash, priced only in coins and using existing item kinds', () => {
        expect(trade.TRADE_RULES_VERSION).toBe('bk-trade/1');
        expect(TRADE_RULES_HASH).toBe(PINNED_TRADE_HASH);
        expect(sha256Hex(canonicalJson(trade.TRADE_TABLES))).toBe(PINNED_TRADE_HASH);
        expect(tradeTerms()).toEqual({ version: 'bk-trade/1', hash: PINNED_TRADE_HASH });
        expect(Object.isFrozen(trade.TRADE_TABLES)).toBe(true);
        expect(Object.isFrozen(trade.CATALOGUE['field-dressing'])).toBe(true);
        expect(trade.START_ITEMS_MIN).toBeGreaterThanOrEqual(2);
        const known = new Set([...Object.keys(v1.CONSUMABLES), ...Object.keys(adventure.ADVENTURE_CONSUMABLES)]);
        for (const entry of Object.values(trade.CATALOGUE)) {
            expect(known.has(entry.consumable)).toBe(true);
            expect(Number.isInteger(entry.price) && entry.price > 0).toBe(true);
        }
        for (const kind of Object.values(trade.SHOP_KINDS)) {
            for (const id of kind.stock) expect(trade.CATALOGUE[id]).toBeDefined();
        }
    });

    it('pins the persona sheet tables under their own version and hash, leaving every other hash as it was', () => {
        expect(sheet.SHEET_RULES_VERSION).toBe('bk-sheet/1');
        expect(SHEET_RULES_HASH).toBe(PINNED_SHEET_HASH);
        expect(sha256Hex(canonicalJson(sheet.SHEET_TABLES))).toBe(PINNED_SHEET_HASH);
        expect(sheetTerms()).toEqual({ version: 'bk-sheet/1', hash: PINNED_SHEET_HASH });
        expect(Object.isFrozen(sheet.SHEET_TABLES)).toBe(true);
        expect(RULES_HASH).toBe(PINNED_RULES_HASH);
        expect(battleTerms().hash).toBe(PINNED_BATTLE_HASH);
        expect(ADVENTURE_RULES_HASH).toBe(PINNED_ADVENTURE_HASH);
        expect(TRADE_RULES_HASH).toBe(PINNED_TRADE_HASH);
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
            ['housecat', 18, 100, 3, 0.75, 2, 1, 0, 0, true, 1, 6, 10, 3, 2],
            ['alley-cat', 2, 100, 1, 1, 1, 1, 0, 1, false, 1, 5, 8, 2, 2],
            ['feral', -2, 98, 1, 1.1, 0, 1, 1, 1, false, 1, 5, 6, 1, 2],
            ['ironcat', -6, 96, 1, 1.15, 0, 0, 2, 1, false, 1, 4, 6, 0, 2],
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
            'secondWind.spend', 'momentum', 'mark',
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
