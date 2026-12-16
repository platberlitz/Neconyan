import { describe, expect, test } from '@jest/globals';
import { STAGE_FIT, computeStageFit, dockLineFor } from '../public/scripts/boxes-and-kitties/shared/stage-fit.js';
import { stageFocusFor } from '../public/scripts/boxes-and-kitties/shared/beats.js';

const slot = { slotWidth: 200, slotHeight: 400, slotBottom: 0, stageHeight: 600 };

describe('Boxes & Kitties stage sprite fit', () => {
    test('a tall tight sprite keeps its natural size', () => {
        const fit = computeStageFit({ ...slot, naturalWidth: 400, naturalHeight: 800, bounds: { minX: 0.1, minY: 0.01, maxX: 0.9, maxY: 0.99 }, dockLine: 0 });
        expect(fit).toEqual({ scale: 1, drop: 4, lift: 0, mode: 'bounds' });
    });

    test('a Hollow Deputy shaped low sprite grows and lifts its head above the dialogue', () => {
        const bounds = { minX: 0.3, minY: 0.62, maxX: 0.7, maxY: 0.98 };
        const fit = computeStageFit({ ...slot, naturalWidth: 512, naturalHeight: 768, bounds, dockLine: 220 });
        expect(fit.mode).toBe('bounds');
        expect(fit.scale).toBeGreaterThanOrEqual(1.4);
        expect(fit.scale).toBeLessThanOrEqual(STAGE_FIT.maxScale);
        expect(fit.lift).toBeGreaterThan(0);
        const drawH = Math.min(200 / 512, 400 / 768) * 768;
        const opaque = (bounds.maxY - bounds.minY) * drawH * fit.scale;
        const top = fit.lift + opaque;
        expect(top).toBeGreaterThan(220);
        expect(top).toBeLessThanOrEqual(600 - STAGE_FIT.headroom + 1);
    });

    test('a wide creature is held by the slot width', () => {
        const fit = computeStageFit({ ...slot, naturalWidth: 1200, naturalHeight: 600, bounds: { minX: 0.02, minY: 0.5, maxX: 0.98, maxY: 0.95 }, dockLine: 0 });
        expect(fit.scale).toBeLessThanOrEqual(1.13);
    });

    test('a sprite near the stage edge never grows past it', () => {
        const bounds = { minX: 0.3, minY: 0.62, maxX: 0.7, maxY: 0.98 };
        const free = computeStageFit({ ...slot, naturalWidth: 512, naturalHeight: 768, bounds, dockLine: 0 });
        const edged = computeStageFit({ ...slot, naturalWidth: 512, naturalHeight: 768, bounds, dockLine: 0, roomEnd: 50 });
        const drawW = Math.min(200 / 512, 400 / 768) * 512;
        expect(edged.scale).toBeLessThan(free.scale);
        expect((bounds.maxX - 0.5) * drawW * edged.scale).toBeLessThanOrEqual(50.5);
    });

    test('an opaque square photo is drawn whole', () => {
        expect(computeStageFit({ ...slot, naturalWidth: 500, naturalHeight: 500, bounds: null, dockLine: 160 }).mode).toBe('whole');
        expect(computeStageFit({ ...slot, naturalWidth: 500, naturalHeight: 500, bounds: null, dockLine: 0 }).scale).toBe(1);
    });

    test('a very tall thin sprite needs no lift', () => {
        const fit = computeStageFit({ ...slot, naturalWidth: 120, naturalHeight: 1200, bounds: { minX: 0.3, minY: 0, maxX: 0.7, maxY: 1 }, dockLine: 120 });
        expect(fit).toEqual({ scale: 1, drop: 0, lift: 0, mode: 'bounds' });
    });

    test('a grown sprite never pushes its head past the top of a short phone stage', () => {
        const bounds = { minX: 0.3, minY: 0.3, maxX: 0.7, maxY: 0.9 };
        const fit = computeStageFit({ naturalWidth: 320, naturalHeight: 480, bounds, slotWidth: 212, slotHeight: 545, slotBottom: 260, stageHeight: 520, dockLine: 260 });
        const drawH = Math.min(212 / 320, 545 / 480) * 480;
        const top = 260 + fit.lift + (bounds.maxY - bounds.minY) * drawH * fit.scale;
        expect(fit.scale).toBeGreaterThanOrEqual(1);
        expect(fit.scale).toBeLessThan(STAGE_FIT.maxScale);
        expect(top).toBeLessThanOrEqual(520 - STAGE_FIT.headroom + 1);
    });

    test('missing sizes fall back to the whole picture', () => {
        expect(computeStageFit({ naturalWidth: 0, naturalHeight: 0 })).toEqual({ scale: 1, drop: 0, lift: 0, mode: 'whole' });
    });

    test('the dock line ignores an overlay that covers most of the stage', () => {
        expect(dockLineFor({ stageTop: 0, stageBottom: 600, dockTop: 420 })).toBe(180);
        expect(dockLineFor({ stageTop: 0, stageBottom: 600, dockTop: 100 })).toBe(0);
        expect(dockLineFor({ stageTop: 0, stageBottom: 0, dockTop: 100 })).toBe(0);
    });
});

describe('Boxes & Kitties speaker focus', () => {
    const gm = { id: 'gm', role: 'gm', state: 'active' };
    const pc = { id: 'pc', role: 'player', state: 'dimmed' };
    const npc = { id: 'npc:beau', role: 'npc', state: 'active' };

    test('the Game Master speaks while the Persona listens', () => {
        expect(stageFocusFor({ role: 'gm', tag: 'say' }, 'beat', [gm, pc])).toEqual(['speaking', 'listening']);
        expect(stageFocusFor({ role: 'gm', tag: 'aside' }, 'beat', [gm, pc])).toEqual(['speaking', 'listening']);
    });

    test('a player line lights the Persona and greys the other actor', () => {
        expect(stageFocusFor({ role: 'player' }, 'beat', [npc, pc])).toEqual(['listening', 'speaking']);
    });

    test('an NPC line lights that NPC', () => {
        expect(stageFocusFor({ role: 'npc' }, 'beat', [npc, pc])).toEqual(['speaking', 'listening']);
    });

    test('the choices page keeps the Persona lit, or everyone in full colour without one', () => {
        expect(stageFocusFor(null, 'choices', [gm, pc])).toEqual(['listening', 'speaking']);
        expect(stageFocusFor(null, 'choices', [gm, null])).toEqual(['rest', 'rest']);
    });

    test('no line leaves everyone at rest', () => {
        expect(stageFocusFor(null, 'empty', [gm, pc])).toEqual(['rest', 'rest']);
    });
});
