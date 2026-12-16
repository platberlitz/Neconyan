import { describe, expect, test } from '@jest/globals';
import { CORE_HEADS, STAGE_SPOTS, cardFit, computeHeadFit, coreHeadFor, estimateHeadBox, manualHeadBox, stageSpot } from '../public/scripts/boxes-and-kitties/shared/stage-fit.js';
import { UI_PRESETS } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { stageFocusFor } from '../public/scripts/boxes-and-kitties/shared/beats.js';

const art = { naturalWidth: 512, naturalHeight: 768 };

describe('Boxes & Kitties head-fit placement', () => {
    test('full-body and bust Game Masters reach the same head size', () => {
        const target = 180;
        const heights = ['beau', 'bella', 'mecha-kris'].map(id => {
            const head = CORE_HEADS[id];
            const fit = computeHeadFit({ ...art, head, target, anchorX: 196, anchorTop: 130 });
            return head.h * art.naturalHeight * fit.scale;
        });
        for (const h of heights) expect(h / heights[2]).toBeCloseTo(1, 2);
    });

    test('the head top lands on the anchor and the head centre on the anchor line', () => {
        const head = CORE_HEADS.beau;
        const fit = computeHeadFit({ ...art, head, target: 200, anchorX: 150, anchorTop: 120 });
        expect(fit.top + head.top * art.naturalHeight * fit.scale).toBeCloseTo(120, 0);
        expect(fit.left + head.cx * art.naturalWidth * fit.scale).toBeCloseTo(150, 0);
        expect(fit.scale).toBeGreaterThan(1.5);
    });

    test('a short bust moves down to meet the floor line', () => {
        const head = { top: 0.05, h: 0.6, cx: 0.5 };
        const fit = computeHeadFit({ naturalWidth: 400, naturalHeight: 400, head, target: 150, anchorX: 100, anchorTop: 40, floor: 600 });
        expect(fit.top + fit.height).toBeCloseTo(600, 0);
    });

    test('returns null without size or head', () => {
        expect(computeHeadFit({ naturalWidth: 0, naturalHeight: 10, head: CORE_HEADS.beau, target: 10, anchorX: 0, anchorTop: 0 })).toBeNull();
        expect(computeHeadFit({ ...art, head: null, target: 10, anchorX: 0, anchorTop: 0 })).toBeNull();
    });

    test('opaque square art becomes a framed standee card', () => {
        expect(cardFit({ target: 100, anchorX: 200, anchorTop: 50 })).toEqual({ width: 150, height: 165, left: 125, top: 33.5 });
    });

    test('bundled Game Master art is recognised from file and asset URLs', () => {
        expect(coreHeadFor('img/boxes-and-kitties/core/gm-beau-neutral.webp')).toBe(CORE_HEADS.beau);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-mecha-kris-pleased')).toBe(CORE_HEADS['mecha-kris']);
        expect(coreHeadFor('img/user/beau.png')).toBeNull();
    });

    test('estimates the head from the row widths of a cut-out sprite', () => {
        const rows = Array.from({ length: 72 }, (_, i) => {
            if (i < 4) return null;
            if (i < 16) return [0.4, 0.6];
            if (i < 18) return [0.45, 0.55];
            return [0.15, 0.85];
        });
        const box = estimateHeadBox(rows, 512, 768);
        expect(box.top).toBeCloseTo(4 / 72, 3);
        expect(box.cx).toBeCloseTo(0.5, 2);
        expect(box.h * 768).toBeGreaterThan(100);
        expect(box.h * 768).toBeLessThanOrEqual(1.32 * 0.2 * 512 + 0.01);
        expect(estimateHeadBox([null, null])).toBeNull();
    });

    test('a framed face from the art editor wins over guesses', () => {
        expect(manualHeadBox({ headTop: 10, headH: 20, x: 40 })).toEqual({ top: 0.1, h: 0.2, cx: 0.4 });
        expect(manualHeadBox({ headTop: 10 })).toBeNull();
    });

    test('every layout has a solo spot for phone and desktop, duo spots mirror with the side setting', () => {
        for (const id of UI_PRESETS) {
            expect(STAGE_SPOTS[id]).toHaveLength(2);
            for (const phone of [false, true]) {
                const spot = stageSpot(id, phone, false);
                expect(spot.head).toBeGreaterThan(0.15);
                expect(spot.ax).toBeGreaterThan(0);
                expect(spot.ax).toBeLessThan(1);
            }
        }
        const left = stageSpot('storybook-folio', false, true, 0);
        const right = stageSpot('storybook-folio', false, true, 1);
        expect(left.ax).toBeLessThan(right.ax);
        expect(stageSpot('phantom-stage', false, false, 0, 'right').ax).toBeCloseTo(0.8, 5);
        expect(stageSpot('classic-adv', true, true, 1).ax).toBe(0.5);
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
