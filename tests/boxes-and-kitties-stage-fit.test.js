import { describe, expect, test } from '@jest/globals';
import { CORE_HEADS, STAGE_SPOTS, coreHeadFor, dockReference, estimateHeadBox, faceLift, fitFigure, fitPair, floorReference, manualHeadBox, outfitKey, safeStageFit, stageSpot } from '../public/scripts/boxes-and-kitties/shared/stage-fit.js';
import { UI_PRESETS, presetValues, spriteSize } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { stageFocusFor } from '../public/scripts/boxes-and-kitties/shared/beats.js';

const ROWS = 72;

describe('a face over the choices', () => {
    const face = { x: 150, top: 121, height: 121 };
    const box = { left: 0, right: 393, top: 200, bottom: 714 };

    test('moves up just enough to end above the box', () => {
        expect(faceLift(face, box, 714)).toBe(48);
    });

    test('stays where it is when it is clear, beside the box or in a stage of its own', () => {
        expect(faceLift(face, { ...box, top: 242 }, 714)).toBe(0);
        expect(faceLift(face, { ...box, left: 250 }, 714)).toBe(0);
        expect(faceLift(face, { ...box, bottom: 100, top: 0 }, 714)).toBe(0);
        expect(faceLift(face, box, 200)).toBe(0);
        expect(faceLift(face, null, 714)).toBe(0);
    });

    test('never leaves the top of the stage', () => {
        expect(faceLift(face, { ...box, top: 90 }, 714)).toBe(121);
    });
});

/** Builds scanned row outlines the way components/bust-fit.js does: `[left, right]` shares or null. */
function outline(nw, nh, at) {
    const rows = Array.from({ length: ROWS }, (_, i) => at((i + 0.5) / ROWS));
    const filled = rows.map((row, i) => row ? i : -1).filter(i => i >= 0);
    const bounds = {
        minX: Math.min(...rows.filter(Boolean).map(r => r[0])),
        maxX: Math.max(...rows.filter(Boolean).map(r => r[1])),
        minY: filled[0] / ROWS,
        maxY: (filled[filled.length - 1] + 1) / ROWS,
    };
    return { nw, nh, rows, bounds };
}

const fullBodyShape = y => y < 0.02 ? null : y < 0.16 ? [0.42, 0.6] : y < 0.18 ? [0.47, 0.55] : [0.25, 0.85];

const OUTLINES = {
    'full-body 512x768': outline(512, 768, fullBodyShape),
    'half-body 512x768': outline(512, 768, y => y < 0.03 ? null : y < 0.33 ? [0.35, 0.65] : y < 0.36 ? [0.43, 0.57] : [0.05, 0.95]),
    'no-neck bust 512x768': outline(512, 768, y => {
        if (y < 0.03) return null;
        const half = Math.min(0.5, 0.22 + 0.28 * (y - 0.03) / 0.4);
        return [0.5 - half, 0.5 + half];
    }),
    'square opaque avatar 512x512': { ...outline(512, 512, () => [0, 1]), bounds: null },
    'wide crouching creature 768x512': outline(768, 512, y => y < 0.3 ? null : y < 0.48 ? [0.6, 0.8] : y < 0.5 ? [0.62, 0.74] : [0.04, 0.96]),
    'tiny 96x96': outline(96, 96, y => y < 0.05 ? null : y < 0.3 ? [0.4, 0.6] : y < 0.33 ? [0.45, 0.55] : [0.25, 0.75]),
    'full-body 1024x1536': outline(1024, 1536, fullBodyShape),
};

/** The viewport-sized boxes from the audit plus the real stage boxes of each layout. */
const STAGES = {
    phone: { default: [[393, 852]], 'cinema-dock': [[393, 852], [393, 358]], 'casebook-column': [[393, 852], [393, 255]], 'storybook-folio': [[393, 852], [369, 330]], 'tactical-minimal': [[393, 852], [393, 300]], 'nvl-overlay': [[112, 112]] },
    desktop: { default: [[1280, 900], [820, 700]], 'cinema-dock': [[1280, 900], [820, 396]], 'casebook-column': [[1280, 900], [450, 700]], 'storybook-folio': [[1280, 900], [780, 380]], 'tactical-minimal': [[1280, 900], [400, 300]] },
};

const headOf = art => art.bounds === null ? null : estimateHeadBox(art.rows, art.nw, art.nh);

function cases() {
    const list = [];
    for (const [name, art] of Object.entries(OUTLINES)) {
        for (const layout of UI_PRESETS) {
            for (const phone of [true, false]) {
                const sizes = STAGES[phone ? 'phone' : 'desktop'];
                for (const [stageW, stageH] of sizes[layout] || sizes.default) {
                    for (const [duo, index] of [[false, 0], [true, 0], [true, 1]]) list.push({ name, art, layout, phone, stageW, stageH, duo, index });
                }
            }
        }
    }
    return list;
}

// Lists every broken guard so one unconditional expect covers cards, crops and cutouts.
function guardFailures({ fit, art, head, phone, crop, own, stageW, stageH, maxW, lo, hi, room, dock, anchorTop, apart, beside }) {
    const failures = [];
    const check = (ok, label) => { if (!ok) failures.push(label); };
    if (!fit.cutout) {
        check(art.bounds === null, 'card only for opaque art');
        check(fit.width <= maxW + 0.1, 'G1 card width');
        check(fit.left >= lo * stageW - 0.1, 'G7 card left');
        check(fit.left + fit.width <= hi * stageW + 0.1, 'G7 card right');
        return failures;
    }
    const b = art.bounds;
    const figW = (b.maxX - b.minX) * art.nw;
    const figH = (b.maxY - b.minY) * art.nh;
    const s = fit.scale;
    check(s > 0, 'positive scale');
    const headPx = Math.min(Math.max(head.h * art.nh, figH / 8.5), 0.7 * figH);
    // A stage in its own column holds the shoulders, not an outstretched hand.
    const span = own ? Math.min(figW, 2.8 * headPx) : figW;
    const from = own ? head.cx * art.nw - span / 2 : b.minX * art.nw;
    // G3: sharpness cap, raised only for tiny art.
    check(s <= Math.max(phone ? 1 : 1.5, 0.3 * stageH / figH) + 0.001, 'G3 sharpness');
    if (crop) return failures;
    // G1: opaque width share.
    check(span * s <= maxW + 0.5, 'G1 width share');
    // G2: at least 30% of the figure above the dialogue box reference, where it is drawn.
    check(0.3 * figH * s <= room + 0.5, 'G2 visible body');
    check(fit.top + b.minY * art.nh * s + 0.3 * figH * s <= dock + 0.5, 'G2 drawn body above dock');
    // G4: the drawn head bottom clears the dialogue box by 12 px, and never rises above its spot.
    const headTop = fit.top + head.top * art.nh * s;
    check(headTop + headPx * s <= dock - 12 + 0.5, 'G4 head above dock');
    check(headTop >= anchorTop - 0.5, 'G4 head at or below its spot');
    // G7: the opaque figure stays inside 2% to 98% of the stage (its own side for a duo).
    // Two people kept apart in a layout with one spot may lose an arm at the edge, never the face.
    if (apart) {
        const headX = fit.left + head.cx * art.nw * s;
        check(headX - 0.4 * headPx * s >= 0 && headX + 0.4 * headPx * s <= stageW, 'G7 face on stage');
        // The page of NVL Overlay starts 1.25rem in and is min(40rem, 62%) wide.
        if (beside) check(headX - 0.4 * headPx * s > 20 + Math.min(640, 0.62 * stageW), 'G7 face beside the page');
    } else if (span * s <= (hi - lo) * stageW) {
        check(fit.left + from * s >= lo * stageW - 0.5, 'G7 left');
        check(fit.left + (from + span) * s <= hi * stageW + 0.5, 'G7 right');
    }
    return failures;
}

describe('Boxes & Kitties guarded stage fit', () => {
    test.each(cases().map(c => [`${c.name} ${c.layout} ${c.phone ? 'phone' : 'desktop'} ${c.stageW}x${c.stageH} ${c.duo ? `duo ${c.index}` : 'solo'}`, c]))('%s keeps every guard', (_label, c) => {
        const { art, layout, phone, stageW, stageH, duo, index } = c;
        const head = headOf(art);
        const fit = fitFigure({ layout, phone, duo, index, stageW, stageH, nw: art.nw, nh: art.nh, head, bounds: art.bounds });
        const two = duo && STAGE_SPOTS[layout][phone ? 1 : 0].length > 2;
        const spot = stageSpot(layout, phone, two, index);
        const crop = phone && layout === 'nvl-overlay';
        const own = !phone && (layout === 'casebook-column' || layout === 'tactical-minimal');
        const dock = dockReference(layout, phone, stageH);
        const anchorTop = spot.ay * stageH;
        const room = dock - anchorTop;
        const maxW = (own ? (two ? 0.52 : 0.96) : phone ? (two ? 0.52 : 0.86) : (two ? 0.4 : 0.5)) * stageW;
        const beside = !phone && layout === 'nvl-overlay';
        const apart = beside || (duo && !two && layout !== 'nvl-overlay');
        const [lo, hi] = two ? (spot.ax > 0.5 ? [0.45, 0.98] : [0.02, 0.55]) : [0.02, 0.98];

        // G6: finite, positive numbers.
        expect(fit).not.toBeNull();
        for (const key of ['width', 'height', 'left', 'top']) expect(Number.isFinite(fit[key])).toBe(true);
        expect(fit.width).toBeGreaterThan(0);
        expect(fit.height).toBeGreaterThan(0);

        expect(guardFailures({ fit, art, head, phone, crop, own, stageW, stageH, maxW, lo, hi, room, dock, anchorTop, apart, beside })).toEqual([]);
    });

    test('a bust with no neck gets a head of 30% to 70% of the figure, never a giant forehead', () => {
        const art = OUTLINES['no-neck bust 512x768'];
        const head = headOf(art);
        const figH = (art.bounds.maxY - art.bounds.minY) * art.nh;
        expect(head.h * art.nh / figH).toBeGreaterThanOrEqual(0.3);
        expect(head.h * art.nh / figH).toBeLessThanOrEqual(0.7);
    });

    test('a 512x768 full-body figure on Phantom Stage phone is never upscaled', () => {
        const art = OUTLINES['full-body 512x768'];
        for (const stageH of [852, 700, 600]) {
            const fit = fitFigure({ layout: 'phantom-stage', phone: true, stageW: 393, stageH, nw: 512, nh: 768, head: headOf(art), bounds: art.bounds });
            expect(fit.cutout).toBe(true);
            expect(fit.scale).toBeLessThanOrEqual(1);
        }
    });

    test('the bundled Game Masters land at the same head size and never upscale on phone', () => {
        const heads = ['beau', 'bella'].map(id => {
            const core = CORE_HEADS[id];
            const fit = fitFigure({ layout: 'standing-stage', phone: false, stageW: 1280, stageH: 900, nw: 512, nh: 768, head: core, bounds: core.bounds });
            return core.h * 768 * fit.scale;
        });
        expect(Math.abs(heads[0] - heads[1])).toBeLessThanOrEqual(3);
        expect(heads[0]).toBeLessThanOrEqual(0.24 * 900);
        for (const id of ['beau', 'bella']) {
            const core = CORE_HEADS[id];
            const phone = fitFigure({ layout: 'classic-adv', phone: true, stageW: 393, stageH: 700, nw: 512, nh: 768, head: core, bounds: core.bounds });
            expect(phone.scale).toBeLessThanOrEqual(1);
        }
    });

    test('a narrow desktop Casebook column keeps Beau at bust scale, not a tiny full figure', () => {
        const core = CORE_HEADS.beau;
        const fit = fitFigure({ layout: 'casebook-column', phone: false, stageW: 273, stageH: 660, nw: 512, nh: 768, head: core, bounds: core.bounds });
        expect(core.h * 768 * fit.scale).toBeGreaterThanOrEqual(90);
        expect(fit.left + (core.cx * 512 - 1.4 * core.h * 768) * fit.scale).toBeGreaterThanOrEqual(0.02 * 273 - 0.5);
    });

    test('the same inputs give the same fit on 100 calls while the page text changes', () => {
        const art = OUTLINES['half-body 512x768'];
        const input = { layout: 'classic-adv', phone: true, stageW: 393, stageH: 760, nw: art.nw, nh: art.nh, head: headOf(art), bounds: art.bounds };
        const first = fitFigure(input);
        for (let i = 0; i < 100; i += 1) {
            fitFigure({ ...input, stageH: 500 + i, dockTop: 300 + i * 3 });
            expect(fitFigure({ ...input, dockTop: 200 + i * 5, manuscriptHeight: i * 7 })).toEqual(first);
        }
    });

    test('broken numbers fall back to a capped standee card or nothing', () => {
        const base = { nw: 512, nh: 768, target: 120, anchorX: 200, anchorTop: 80, stageW: 393, stageH: 700, dockRef: 400, phone: true, duo: false };
        const card = safeStageFit({ ...base, head: { top: 0.1, h: Number.NaN, cx: 0.5 } });
        expect(card.cutout).toBe(false);
        expect(card.width).toBeLessThanOrEqual(0.86 * 393);
        expect(safeStageFit({ ...base, head: { top: 0.1, h: 0, cx: 0.5 } }).cutout).toBe(false);
        expect(safeStageFit({ ...base, bounds: null, head: CORE_HEADS.beau }).cutout).toBe(false);
        expect(safeStageFit({ ...base, nw: 0, head: CORE_HEADS.beau })).toBeNull();
        expect(safeStageFit({ ...base, stageW: Number.POSITIVE_INFINITY, head: CORE_HEADS.beau })).toBeNull();
    });

    test('the classic head box only fits the classic art, never a genre outfit', () => {
        expect(coreHeadFor('img/boxes-and-kitties/core/gm-beau-neutral.webp')).toBe(CORE_HEADS.beau);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-mecha-kris-pleased')).toBe(CORE_HEADS['mecha-kris']);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-bella-worried?v=3')).toBe(CORE_HEADS.bella);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-beau-combat-ready?v=1.3.0')).toBe(CORE_HEADS.beau);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-bella-combat-struck')).toBe(CORE_HEADS.bella);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-mecha-kris-combat-struck')).toBe(CORE_HEADS['mecha-kris']);
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-neutral')).toBeNull();
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-ready')).toBeNull();
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/gm-bella-noir-combat-struck')).toBeNull();
        expect(coreHeadFor('api/boxes-and-kitties/art/asset/outfit-kris-noir-grim')).toBeNull();
        expect(coreHeadFor('img/user/beau.png')).toBeNull();
    });

    test('every face and both combat poses of one outfit share a head box', () => {
        const faces = ['neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked', 'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning', 'combat-ready', 'combat-struck'];
        for (const base of ['api/boxes-and-kitties/art/asset/gm-beau', 'api/boxes-and-kitties/art/asset/gm-mecha-kris-cyberpunk']) {
            const keys = new Set(faces.map(face => outfitKey(`${base}-${face}?v=1.3.0`)));
            expect([...keys]).toEqual([base]);
        }
        expect(outfitKey('img/boxes-and-kitties/core/gm-bella-grim.webp')).toBe('img/boxes-and-kitties/core/gm-bella');
        expect(outfitKey('api/boxes-and-kitties/art/asset/gm-beau-noir-neutral')).not.toBe(outfitKey('api/boxes-and-kitties/art/asset/gm-beau-neutral'));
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

    test('finds the chin above the shoulders, so a notice may touch it without hiding the mouth', () => {
        // The outline of the Viktor fixture: 768 x 1024, with a chin at 18.5% of the height.
        const { rows, nw, nh } = outline(768, 1024, y => {
            if (y < 0.042) return null;
            const half = (y < 0.07 ? 0.1 : y < 0.12 ? 0.1667 : Math.min(0.6, 0.1667 + (y - 0.12) * 3)) / 2;
            return [0.5 - half, 0.5 + half];
        });
        const head = estimateHeadBox(rows, nw, nh);
        const chin = head.top + head.h * head.chin;
        expect(chin).toBeGreaterThan(0.17);
        expect(chin).toBeLessThan(0.2);
        expect(headOf(OUTLINES['half-body 512x768']).chin).toBeUndefined();
    });

    test('a framed face from the art editor wins over guesses', () => {
        expect(manualHeadBox({ headTop: 10, headH: 20, x: 40 })).toEqual({ top: 0.1, h: 0.2, cx: 0.4 });
        expect(manualHeadBox({ headTop: 10 })).toBeNull();
    });

    const BUST = outline(683, 1024, y => y < 0.04 ? null : y < 0.34 ? [0.36, 0.64] : y < 0.38 ? [0.42, 0.58] : [0.04, 0.96]);
    const STOCKY = outline(768, 1024, y => y < 0.04 ? null : y < 0.2 ? [0.4, 0.62] : y < 0.22 ? [0.44, 0.58] : y < 0.9 ? [0.08, 0.92] : [0.15, 0.85]);
    const PHONE_STAGE = { layout: 'standing-stage', phone: true, stageW: 393, stageH: 714 };

    test('only a chest-up crop cut by the image foot counts as a bust', () => {
        expect(estimateHeadBox(BUST.rows, BUST.nw, BUST.nh).bust).toBe(true);
        expect(OUTLINES['half-body 512x768'].rows && headOf(OUTLINES['half-body 512x768']).bust).toBe(true);
        for (const name of ['full-body 512x768', 'full-body 1024x1536', 'wide crouching creature 768x512']) expect(headOf(OUTLINES[name]).bust).toBeUndefined();
        expect(estimateHeadBox(STOCKY.rows, STOCKY.nw, STOCKY.nh).bust).toBeUndefined();
        expect(manualHeadBox({ headTop: 4, headH: 30, x: 50 }).bust).toBeUndefined();
    });

    test('an automatic bust beside Beau is held near his head size, not drawn close up', () => {
        const beau = CORE_HEADS.beau;
        const sizes = [];
        for (const stage of [PHONE_STAGE, { layout: 'storybook-folio', phone: false, stageW: 584, stageH: 361 }, { layout: 'standing-stage', phone: false, stageW: 1280, stageH: 900 }]) {
            const gm = fitFigure({ ...stage, duo: true, index: 1, nw: 512, nh: 768, head: beau, bounds: beau.bounds });
            const head = estimateHeadBox(BUST.rows, BUST.nw, BUST.nh);
            const npc = fitFigure({ ...stage, duo: true, index: 0, nw: BUST.nw, nh: BUST.nh, head, bounds: BUST.bounds });
            const npcHead = Math.min(Math.max(head.h * BUST.nh, (BUST.bounds.maxY - BUST.bounds.minY) * BUST.nh / 8.5), 0.7 * BUST.nh) * npc.scale;
            sizes.push(npcHead / (beau.h * 768 * gm.scale));
        }
        for (const ratio of sizes) expect(ratio).toBeLessThanOrEqual(1.25 * 1.06);
    });

    test('a pair layout sizes both figures to the smaller head either can reach, a lone figure keeps its own fit', () => {
        const beau = CORE_HEADS.beau;
        const art = OUTLINES['full-body 512x768'];
        const pairs = [
            ...['standing-stage', 'cinema-dock', 'storybook-folio'].flatMap(layout => [{ layout, phone: true, stageW: 393, stageH: 714 }, { layout, phone: false, stageW: 648, stageH: 742 }]),
            { layout: 'classic-adv', phone: false, stageW: 648, stageH: 742 },
        ];
        let shrunk = 0;
        for (const stage of pairs) {
            const figures = [
                { ...stage, duo: true, index: 0, nw: 803, nh: 1205, head: beau, bounds: beau.bounds },
                { ...stage, duo: true, index: 1, nw: art.nw, nh: art.nh, head: headOf(art), bounds: art.bounds },
            ];
            const alone = figures.map(figure => fitFigure(figure));
            const paired = fitPair(figures);
            const smaller = Math.min(...alone.map(fit => fit.head));
            for (const [i, fit] of paired.entries()) {
                expect(fit.cutout).toBe(true);
                expect(Math.abs(fit.head - smaller)).toBeLessThanOrEqual(0.5);
                // The pair only ever shrinks a figure, so every single-figure limit still holds.
                expect(fit.scale).toBeLessThanOrEqual(alone[i].scale);
                expect(fit.pair).toBe(smaller);
                expect(alone[i].head === smaller ? fit : { ...alone[i], pair: smaller }).toEqual({ ...alone[i], pair: smaller });
                const face = f => f.top + figures[i].head.top * f.height + f.head;
                const feet = f => f.top + figures[i].bounds.maxY * f.height;
                const floor = floorReference(stage.layout, stage.phone, stage.stageH);
                // Where the dialogue covers the stage, a shrunk face never sits lower than the lone one did.
                // Elsewhere a shrunk figure still stands on the floor.
                const docked = dockReference(stage.layout, stage.phone, stage.stageH) < stage.stageH;
                const excess = docked ? face(fit) - face(alone[i]) : Math.min(floor, feet(alone[i])) - feet(fit);
                expect(excess).toBeLessThanOrEqual(0.2);
            }
            if (paired.some((fit, i) => fit.scale < alone[i].scale)) shrunk += 1;
        }
        expect(shrunk).toBe(pairs.length);
        const solo = { layout: 'standing-stage', phone: true, stageW: 393, stageH: 714, nw: 803, nh: 1205, head: beau, bounds: beau.bounds };
        expect(fitPair([solo])).toEqual([fitFigure(solo)]);
        // Phantom Stage has one spot, so its figures are not a pair.
        const phantom = [0, 1].map(index => ({ ...solo, layout: 'phantom-stage', duo: true, index }));
        expect(fitPair(phantom)).toEqual(phantom.map(figure => fitFigure(figure)));
    });

    test('two people in a layout with one spot stand apart at the size each has alone', () => {
        const beau = CORE_HEADS.beau;
        const art = OUTLINES['full-body 512x768'];
        const stages = [
            ...[[393, 714, 'phantom-stage'], [393, 714, 'pantheon-plaque'], [393, 255, 'casebook-column'], [393, 273, 'tactical-minimal']].map(at => [true, ...at]),
            ...[[648, 742, 'phantom-stage'], [648, 742, 'pantheon-plaque'], [285, 742, 'casebook-column'], [648, 414, 'tactical-minimal']].map(at => [false, ...at]),
        ];
        for (const [phone, stageW, stageH, layout] of stages) {
            const figures = [
                { layout, phone, stageW, stageH, duo: true, index: 0, nw: 803, nh: 1205, head: beau, bounds: beau.bounds },
                { layout, phone, stageW, stageH, duo: true, index: 1, nw: art.nw, nh: art.nh, head: headOf(art), bounds: art.bounds },
            ];
            for (const bias of ['left', 'right']) {
                const sides = figures.map(figure => ({ ...figure, bias }));
                const fits = fitPair(sides);
                const alone = sides.map(figure => fitFigure({ ...figure, duo: false }));
                expect(fits.map(fit => [fit.width, fit.height, fit.head])).toEqual(alone.map(fit => [fit.width, fit.height, fit.head]));
                const centres = fits.map((fit, i) => fit.left + figures[i].head.cx * fit.width);
                expect(Math.sign(centres[1] - centres[0])).toBe(bias === 'left' ? 1 : -1);
                expect(Math.abs(centres[1] - centres[0])).toBeGreaterThanOrEqual(0.8 * Math.max(...fits.map(fit => fit.head)));
            }
        }
    });

    // Pack and Workshop figures carry a framed head box, as the Hill Troll does.
    const STOCKY_HEAD = manualHeadBox({ headTop: 4, headH: 16, x: 51 });

    test('a wide figure that fits by width stands on the stage floor instead of floating', () => {
        const head = STOCKY_HEAD;
        const fit = fitFigure({ ...PHONE_STAGE, duo: true, index: 0, nw: STOCKY.nw, nh: STOCKY.nh, head, bounds: STOCKY.bounds });
        const floor = floorReference('standing-stage', true, 714);
        expect(floor).toBeGreaterThan(dockReference('standing-stage', true, 714));
        expect(fit.top + STOCKY.bounds.maxY * STOCKY.nh * fit.scale).toBeGreaterThanOrEqual(floor - 0.5);
        // Beau already reaches past the floor, so he keeps his spot.
        const beau = CORE_HEADS.beau;
        const gm = fitFigure({ ...PHONE_STAGE, duo: true, index: 1, nw: 512, nh: 768, head: beau, bounds: beau.bounds });
        expect(gm.top + beau.top * 768 * gm.scale).toBeCloseTo(stageSpot('standing-stage', true, true, 1).ay * 714, 0);
    });

    test.each(UI_PRESETS.flatMap(layout => [[layout, true], [layout, false]]))('%s (phone: %s) follows the chosen character size and leaves the default alone', (layout, phone) => {
        const [stageW, stageH] = phone ? (layout === 'nvl-overlay' ? [112, 112] : [393, 714]) : [636, 742];
        const beau = CORE_HEADS.beau;
        const stage = { layout, phone, stageW, stageH, nw: 512, nh: 768, head: beau, bounds: beau.bounds };
        const usual = fitFigure(stage);
        expect(fitFigure({ ...stage, grow: 1 })).toEqual(usual);
        expect(fitFigure({ ...stage, grow: 0.8 }).height).toBeCloseTo(usual.height * 0.8, 0);
        // The round frame of NVL Overlay on phones is already full.
        const larger = fitFigure({ ...stage, grow: 1.15 }).height;
        expect(larger).toBeGreaterThanOrEqual(usual.height - 0.01);
        expect(larger > usual.height + 1).toBe(!(phone && layout === 'nvl-overlay'));
    });

    test('every layout starts at its own character size, so nobody is resized before the setting is moved', () => {
        for (const layout of UI_PRESETS) {
            const values = presetValues(layout);
            const own = values.stage.spriteScale;
            expect(spriteSize(values, layout)).toBe(1);
            expect(spriteSize({ stage: { spriteScale: 80 } }, layout)).toBeCloseTo(80 / own, 5);
        }
    });

    test('a larger Character size also shows in the small phone preview of Table Studio', () => {
        const head = CORE_HEADS.beau;
        for (const layout of ['phantom-stage', 'standing-stage', 'classic-adv']) {
            const preview = { layout, phone: true, stageW: 300, stageH: 205, nw: 512, nh: 768, head, bounds: head.bounds };
            const grow = spriteSize({ stage: { spriteScale: 120 } }, layout);
            expect(fitFigure({ ...preview, grow }).height / fitFigure(preview).height).toBeCloseTo(grow, 1);
        }
    });

    test('a head under the location plaque drops below it, other heads keep their spot', () => {
        const head = STOCKY_HEAD;
        const stage = { layout: 'storybook-folio', phone: false, stageW: 584, stageH: 361, duo: true, nw: STOCKY.nw, nh: STOCKY.nh, head, bounds: STOCKY.bounds };
        const plate = { left: 6, right: 222, bottom: 67 };
        const free = fitFigure({ ...stage, index: 0 });
        const under = fitFigure({ ...stage, index: 0, plate });
        expect(free.top + head.top * STOCKY.nh * free.scale).toBeLessThan(plate.bottom);
        expect(under.top + head.top * STOCKY.nh * under.scale).toBeGreaterThanOrEqual(plate.bottom + 6 - 0.5);
        expect(under.top + Math.min(head.top, STOCKY.bounds.minY) * STOCKY.nh * under.scale).toBeGreaterThanOrEqual(plate.bottom + 6 - 0.5);
        expect(under.scale).toBe(free.scale);
        const right = fitFigure({ ...stage, index: 1, plate });
        expect(right).toEqual(fitFigure({ ...stage, index: 1 }));
    });

    test('a native 1024x1536 sprite has a source pixel for every physical pixel on a 3x phone, the old 1024 cap did not', () => {
        const dpr = 3;
        const physical = art => {
            const head = estimateHeadBox(art.rows, art.nw, art.nh);
            return fitFigure({ ...PHONE_STAGE, duo: true, index: 0, nw: art.nw, nh: art.nh, head, bounds: art.bounds }).scale * dpr;
        };
        const native = OUTLINES['full-body 1024x1536'];
        const capped = outline(683, 1024, fullBodyShape);
        expect(physical(native)).toBeLessThanOrEqual(1);
        expect(physical(capped)).toBeGreaterThan(1);
        // Same figure, same drawn size: only the source detail differs.
        const css = art => physical(art) / dpr * art.nh;
        expect(Math.abs(css(native) - css(capped))).toBeLessThan(1);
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
        expect(stageSpot('classic-adv', true, false).ax).toBe(0.5);
        expect(stageSpot('classic-adv', true, true, 0).ax).toBe(0.3);
        expect(stageSpot('classic-adv', true, true, 1).ax).toBe(0.72);
        expect(stageSpot('classic-adv', true, true, 1, 'right').ax).toBeCloseTo(0.28, 5);
    });

    test('phone head shares are lowered so full-body art reads at bust scale', () => {
        expect(stageSpot('phantom-stage', true, false).head).toBe(0.17);
        expect(stageSpot('standing-stage', true, false).head).toBe(0.16);
        expect(stageSpot('pantheon-plaque', true, false).head).toBe(0.16);
        expect(stageSpot('classic-adv', true, false).head).toBe(0.17);
        expect(stageSpot('cinema-dock', true, false).head).toBe(0.3);
        expect(stageSpot('storybook-folio', true, false).head).toBe(0.31);
        expect(stageSpot('tactical-minimal', true, false).head).toBe(0.38);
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
        expect(stageFocusFor({ role: 'npc', speakerId: 'npc:beau' }, 'beat', [npc, pc])).toEqual(['speaking', 'listening']);
    });

    test('focus follows the speaker id, never the role', () => {
        expect(stageFocusFor({ role: 'npc', speakerId: 'npc:other' }, 'beat', [npc, pc])).toEqual(['rest', 'rest']);
    });

    test('the choices page keeps the Persona lit, or everyone in full colour without one', () => {
        expect(stageFocusFor(null, 'choices', [gm, pc])).toEqual(['listening', 'speaking']);
        expect(stageFocusFor(null, 'choices', [gm, null])).toEqual(['rest', 'rest']);
    });

    test('no line leaves everyone at rest', () => {
        expect(stageFocusFor(null, 'empty', [gm, pc])).toEqual(['rest', 'rest']);
    });
});
