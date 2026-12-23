// The rules version a campaign freezes when it begins: the version label and
// a hash of every table it plays by.

import { KAMIGE_RULES_VERSION, KAMIGE_TABLES } from './tables/kamige-v1.js';
import { canonicalJson, sha256Hex } from './canonical.js';
import { RULES_VERSION } from './constants.js';
import { RULES_TABLES } from './tables/v1.js';
import { BATTLE_RULES_VERSION, BATTLE_TABLES } from './tables/battle-v1.js';
import { ADVENTURE_RULES_VERSION, ADVENTURE_TABLES } from './tables/adventure-v1.js';
import { TRADE_RULES_VERSION, TRADE_TABLES } from './tables/trade-v1.js';
import { SHEET_RULES_VERSION, SHEET_TABLES } from './tables/sheet-v1.js';
import { LEVELS_RULES_VERSION, LEVELS_TABLES } from './tables/levels-v1.js';

export { RULES_VERSION };

export const RULES_HASH = sha256Hex(canonicalJson(RULES_TABLES));

export function rulesTerms() {
    return { rulesVersion: RULES_VERSION, rulesHash: RULES_HASH };
}

export const BATTLE_RULES_HASH = sha256Hex(canonicalJson(BATTLE_TABLES));

export function battleTerms() {
    return { version: BATTLE_RULES_VERSION, hash: BATTLE_RULES_HASH };
}

export const ADVENTURE_RULES_HASH = sha256Hex(canonicalJson(ADVENTURE_TABLES));

export function adventureTerms() {
    return { version: ADVENTURE_RULES_VERSION, hash: ADVENTURE_RULES_HASH };
}

export const TRADE_RULES_HASH = sha256Hex(canonicalJson(TRADE_TABLES));

export function tradeTerms() {
    return { version: TRADE_RULES_VERSION, hash: TRADE_RULES_HASH };
}

// Persona sheets (plan 8.10): their own pack and hash, so every other hash stays as it was.
export const SHEET_RULES_HASH = sha256Hex(canonicalJson(SHEET_TABLES));

export function sheetTerms() {
    return { version: SHEET_RULES_VERSION, hash: SHEET_RULES_HASH };
}

// Levelling (plan 9.2): its own pack and hash, so every other hash stays as it was.
export const LEVELS_RULES_HASH = sha256Hex(canonicalJson(LEVELS_TABLES));

export function levelsTerms() {
    return { version: LEVELS_RULES_VERSION, hash: LEVELS_RULES_HASH };
}

// Kamige rules: scenes, decisions and bonds, for visual novels only.
export const KAMIGE_RULES_HASH = sha256Hex(canonicalJson(KAMIGE_TABLES));

export function kamigeTerms() {
    return { version: KAMIGE_RULES_VERSION, hash: KAMIGE_RULES_HASH };
}
