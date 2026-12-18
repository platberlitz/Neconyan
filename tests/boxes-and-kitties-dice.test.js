import crypto from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import {
    isValidSlot,
    newSeedHex,
    pickIndex,
    rollFor,
    rollFromDigest,
    rollMessage,
    seedCommitFor,
} from '../src/boxes-and-kitties/rules/dice.js';
import { ROLL_LIMIT } from '../src/boxes-and-kitties/rules/constants.js';
import { CAMPAIGN_ID, SEED } from './boxes-and-kitties-fixtures.js';

function digestOf(values) {
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeUInt32BE(value, index * 4));
    return buffer;
}

describe('Boxes & Kitties dice', () => {
    it('rolls a million times with a flat 1 to 100 distribution', () => {
        const counts = new Array(101).fill(0);
        const total = 1_000_000;
        for (let turn = 0; turn < total; turn++) {
            counts[rollFor(SEED, CAMPAIGN_ID, turn, 'check')]++;
        }
        expect(counts[0]).toBe(0);
        const expected = total / 100;
        let chiSquare = 0;
        for (let face = 1; face <= 100; face++) {
            expect(counts[face]).toBeGreaterThan(expected * 0.95);
            expect(counts[face]).toBeLessThan(expected * 1.05);
            chiSquare += ((counts[face] - expected) ** 2) / expected;
        }
        // 99 degrees of freedom: 148.2 is the p = 0.001 critical value.
        expect(chiSquare).toBeLessThan(148.2);
        const criticalSuccesses = counts[1];
        const criticalFailures = counts[100];
        expect(Math.abs(criticalSuccesses - criticalFailures)).toBeLessThan(expected * 0.1);
    }, 120_000);

    it('gives the same roll for the same seed, campaign, turn and slot', () => {
        const pinned = {
            check: [26, 17, 32],
            finale: [64, 55, 30],
            scar: [81, 61, 34],
            'loot:s0c0-1': [1, 33, 71],
            'calamity:12': [64, 76, 42],
            'fallback:3': [43, 52, 79],
        };
        for (const [slot, rolls] of Object.entries(pinned)) {
            expect([1, 2, 7].map(turn => rollFor(SEED, CAMPAIGN_ID, turn, slot))).toEqual(rolls);
        }
        for (let turn = 0; turn < 200; turn++) {
            expect(rollFor(SEED, CAMPAIGN_ID, turn, 'check')).toBe(rollFor(Buffer.from(SEED, 'hex'), CAMPAIGN_ID, turn, 'check'));
        }
    });

    it('keeps slots, turns, campaigns and seeds independent', () => {
        const sequence = (seed, id, slot) => Array.from({ length: 64 }, (_, turn) => rollFor(seed, id, turn, slot)).join(',');
        const base = sequence(SEED, CAMPAIGN_ID, 'check');
        expect(sequence(SEED, CAMPAIGN_ID, 'finale')).not.toBe(base);
        expect(sequence(SEED, 'bbbbbbbbbbbbbbbbbbbb', 'check')).not.toBe(base);
        expect(sequence('aa'.repeat(32), CAMPAIGN_ID, 'check')).not.toBe(base);
    });

    it('derives rolls from HMAC-SHA256 over the documented message', () => {
        expect(rollMessage(CAMPAIGN_ID, 7, 'check')).toBe(`bk-roll/1|${CAMPAIGN_ID}|7|check`);
        const digest = crypto.createHmac('sha256', Buffer.from(SEED, 'hex')).update(rollMessage(CAMPAIGN_ID, 7, 'check')).digest();
        expect(rollFor(SEED, CAMPAIGN_ID, 7, 'check')).toBe(rollFromDigest(digest));
    });

    it('uses a rejection limit that divides evenly by 100', () => {
        expect(ROLL_LIMIT).toBe(4_294_967_200);
        expect(ROLL_LIMIT % 100).toBe(0);
        expect(2 ** 32 - ROLL_LIMIT).toBe(96);
        // Every face owns exactly ROLL_LIMIT / 100 accepted values.
        expect(rollFromDigest(digestOf([0, 0, 0, 0, 0, 0, 0, 0]))).toBe(1);
        expect(rollFromDigest(digestOf([99, 0, 0, 0, 0, 0, 0, 0]))).toBe(100);
        expect(rollFromDigest(digestOf([ROLL_LIMIT - 1, 0, 0, 0, 0, 0, 0, 0]))).toBe(100);
        expect(rollFromDigest(digestOf([ROLL_LIMIT - 100, 0, 0, 0, 0, 0, 0, 0]))).toBe(1);
    });

    it('skips values at or above the limit instead of folding them', () => {
        const top = 2 ** 32 - 1;
        expect(rollFromDigest(digestOf([ROLL_LIMIT, top, ROLL_LIMIT + 50, 41, 0, 0, 0, 0]))).toBe(42);
        expect(rollFromDigest(digestOf([top, top, top, top, top, top, top, 4]))).toBe(5);
    });

    it('hashes again with a counter when all eight chunks are rejected', () => {
        const rejected = digestOf(new Array(8).fill(ROLL_LIMIT + 10));
        const calls = [];
        const roll = rollFromDigest(rejected, (digest, counter) => {
            calls.push(counter);
            return counter < 3 ? rejected : digestOf([ROLL_LIMIT + 1, 1234, 0, 0, 0, 0, 0, 0]);
        });
        expect(calls).toEqual([1, 2, 3]);
        expect(roll).toBe(35);
        // The default rehash is sha256(digest || counter) and still lands on 1 to 100.
        const fallback = rollFromDigest(rejected);
        const counterBytes = Buffer.alloc(4);
        counterBytes.writeUInt32BE(1);
        const next = crypto.createHash('sha256').update(rejected).update(counterBytes).digest();
        expect(fallback).toBe(rollFromDigest(next));
        expect(() => rollFromDigest(rejected, () => rejected)).toThrow(/unbiased/);
    });

    it('accepts only named slots, whole turns and real seeds', () => {
        for (const slot of ['check', 'finale', 'scar', 'loot:3', 'loot:s0c1-1', 'calamity:7', 'fallback:12', 'surprise:2']) {
            expect(isValidSlot(slot)).toBe(true);
        }
        // Adventure rules: second dice of Edge and Setback, conversation, item and puzzle checks.
        for (const slot of ['check:b', 'free-act:b', 'finale:b', 'talk:3', 'talk:3:b', 'item:1', 'item:12:b', 'puzzle:2', 'puzzle:2:b', 'battle:4:check:s0c1', 'battle:4:check:s0c1:b']) {
            expect(isValidSlot(slot)).toBe(true);
        }
        for (const slot of ['', 'Check', 'loot:', 'calamity:x', 'reroll', 'check ', 'fallback:1234567', null, 'check:c', 'scar:b', 'loot:3:b', 'talk:', 'talk:x', 'item:12345', 'puzzle:1:b:b', 'check:b ']) {
            expect(isValidSlot(slot)).toBe(false);
        }
        expect(() => rollFor(SEED, CAMPAIGN_ID, 1, 'reroll')).toThrow(TypeError);
        expect(() => rollFor(SEED, CAMPAIGN_ID, -1, 'check')).toThrow(TypeError);
        expect(() => rollFor(SEED, CAMPAIGN_ID, 1.5, 'check')).toThrow(TypeError);
        expect(() => rollFor('not-hex', CAMPAIGN_ID, 1, 'check')).toThrow(TypeError);
        expect(() => rollFor(Buffer.alloc(4), CAMPAIGN_ID, 1, 'check')).toThrow(TypeError);
    });

    it('makes fresh seeds and commits to them with sha256', () => {
        const seed = newSeedHex();
        expect(seed).toMatch(/^[0-9a-f]{64}$/);
        expect(newSeedHex()).not.toBe(seed);
        expect(seedCommitFor(SEED)).toBe('4540361a95b29edfc9ea42d255b5935348af1f949241358bda7b85753394ac10');
        expect(seedCommitFor(SEED)).toBe(crypto.createHash('sha256').update(Buffer.from(SEED, 'hex')).digest('hex'));
    });

    it('picks list indexes from a roll', () => {
        expect(pickIndex(1, 3)).toBe(0);
        expect(pickIndex(3, 3)).toBe(2);
        expect(pickIndex(100, 3)).toBe(0);
        expect(pickIndex(50, 0)).toBe(-1);
    });
});
