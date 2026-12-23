// Server dice (INV-03). Every roll is derived from the campaign's secret
// seed, the campaign id, the turn and a named slot, so the same moment always
// gives the same number, a crash and restart cannot reroll it, and the
// Chronicle can be checked once the seed is revealed.

import crypto from 'node:crypto';
import { ROLL_DOMAIN, ROLL_LIMIT } from './constants.js';

// A ':b' slot is the second die of an Edge or Setback roll. 'perk:<level>'
// draws an earned perk's effect (plan 9.5).
const SLOT_PATTERN = /^((check|free-act|finale)(:b)?|scar|loot:[a-z0-9-]{1,40}|calamity:[0-9]{1,6}|fallback:[0-9]{1,6}|surprise:[0-9]{1,6}|talk:[0-9]{1,4}(:b)?|item:[0-9]{1,4}(:b)?|puzzle:[0-9]{1,4}(:b)?|perk:[0-9]{1,2}|battle:[0-9]{1,2}:(check|ally|enemy|fumble|intent|tactic|retreat):[a-z0-9-]{1,40}(:b)?)$/;

export function isValidSlot(slot) {
    return typeof slot === 'string' && SLOT_PATTERN.test(slot);
}

function seedBuffer(seed) {
    if (Buffer.isBuffer(seed)) {
        if (seed.length < 16) throw new TypeError('Dice seed is too short');
        return seed;
    }
    if (typeof seed === 'string' && /^[0-9a-f]{32,128}$/.test(seed) && seed.length % 2 === 0) {
        return Buffer.from(seed, 'hex');
    }
    throw new TypeError('Dice seed must be hex or a Buffer');
}

/**
 * Reads a 32-byte digest four bytes at a time. Values at or above ROLL_LIMIT
 * are skipped (rejection, so 1 to 100 stay exactly uniform); if all eight
 * chunks are skipped the digest is hashed again with a counter.
 * @param {Buffer} digest
 * @param {(digest: Buffer, counter: number) => Buffer} [rehash]
 * @returns {number} 1 to 100
 */
export function rollFromDigest(digest, rehash = defaultRehash) {
    let current = digest;
    for (let counter = 1; counter <= 64; counter++) {
        for (let offset = 0; offset + 4 <= current.length; offset += 4) {
            const value = current.readUInt32BE(offset);
            if (value < ROLL_LIMIT) return (value % 100) + 1;
        }
        current = rehash(current, counter);
    }
    throw new Error('Dice could not find an unbiased value');
}

function defaultRehash(digest, counter) {
    const counterBytes = Buffer.alloc(4);
    counterBytes.writeUInt32BE(counter);
    return crypto.createHash('sha256').update(digest).update(counterBytes).digest();
}

export function rollMessage(campaignId, turn, slot) {
    return `${ROLL_DOMAIN}|${campaignId}|${turn}|${slot}`;
}

/**
 * @param {string|Buffer} seed 32 secret bytes (hex or Buffer)
 * @param {string} campaignId
 * @param {number} turn
 * @param {string} slot check, finale, scar, loot:<n>, calamity:<n>, fallback:<n>, surprise:<n>
 * @returns {number} 1 to 100
 */
export function rollFor(seed, campaignId, turn, slot) {
    if (!isValidSlot(slot)) throw new TypeError(`Unknown dice slot: ${slot}`);
    if (!Number.isInteger(turn) || turn < 0) throw new TypeError('Dice turn must be a whole number');
    const digest = crypto.createHmac('sha256', seedBuffer(seed)).update(rollMessage(campaignId, turn, slot)).digest();
    return rollFromDigest(digest);
}

/**
 * Picks an index in [0, count) from a roll, for ordered draws.
 * @param {number} roll 1 to 100
 * @param {number} count
 */
export function pickIndex(roll, count) {
    if (count <= 0) return -1;
    return (roll - 1) % count;
}

export function newSeedHex() {
    return crypto.randomBytes(32).toString('hex');
}

export function seedCommitFor(seedHex) {
    return crypto.createHash('sha256').update(Buffer.from(seedHex, 'hex')).digest('hex');
}

/**
 * The roll a recorded check should hold. A plain check draws its slot. An Edge
 * or Setback check records both dice: each must match its own slot, and the
 * kept die is the lower (Edge) or the higher (Setback). Anything else is null.
 */
export function pairedRoll(pair, slot, draw) {
    if (pair === undefined || pair === null) return draw(slot);
    const slots = Array.isArray(pair?.slots) ? pair.slots : [];
    const rolls = Array.isArray(pair?.rolls) ? pair.rolls : [];
    if (slots.length !== 2 || slots[0] !== slot || slots[1] !== `${slot}:b` || rolls.length !== 2) return null;
    if (rolls.some((roll, index) => roll !== draw(slots[index]))) return null;
    if (pair.keep === 'lower') return Math.min(...rolls);
    if (pair.keep === 'higher') return Math.max(...rolls);
    return null;
}
