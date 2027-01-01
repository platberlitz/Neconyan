import { describe, expect, test } from '@jest/globals';
import { computeBustFraming } from '../public/scripts/boxes-and-kitties/shared/bust-fit.js';
import { fitBattleBust, readImageBounds } from '../public/scripts/boxes-and-kitties/components/bust-fit.js';

// The visible window of an object-fit: cover image in a box, as fractions of the image height.
function visibleRows({ naturalWidth: nw, naturalHeight: nh, boxWidth: bw, boxHeight: bh }, framing) {
    const winH = Math.min(nh, nw * (bh / bw)) / (framing.zoom || 1);
    const top = (framing.y / 100) * (nh - winH);
    return { top: top / nh, bottom: (top + winH) / nh };
}

describe('Boxes & Kitties battle bust framing', () => {
    test('a low sprite like Hollow Deputy is framed whole instead of cropped to its ear tips', () => {
        const input = {
            naturalWidth: 512, naturalHeight: 768, boxWidth: 128, boxHeight: 128,
            bounds: { minX: 0.3, minY: 0.62, maxX: 0.7, maxY: 0.98, upperX: 0.5 },
        };
        const framing = computeBustFraming(input);
        expect(framing.framing).toBe('creature');
        expect(framing.y).toBe(100);
        expect(framing.zoom).toBeGreaterThan(1);
        expect(framing.zoom).toBeLessThanOrEqual(2);
        const rows = visibleRows(input, framing);
        expect(rows.top).toBeLessThanOrEqual(0.62);
        expect(rows.bottom).toBeGreaterThanOrEqual(0.98);
    });

    test('a tall standing figure keeps its head at the top of the window', () => {
        const input = {
            naturalWidth: 400, naturalHeight: 1000, boxWidth: 128, boxHeight: 96,
            bounds: { minX: 0.2, minY: 0.02, maxX: 0.8, maxY: 1, upperX: 0.5 },
        };
        const framing = computeBustFraming(input);
        expect(framing.framing).toBe('standing');
        expect(framing.zoom).toBe(1);
        expect(visibleRows(input, framing).top).toBeLessThanOrEqual(0.02);
    });

    test('a figure shorter than the window is centred on its opaque middle', () => {
        const input = {
            naturalWidth: 600, naturalHeight: 900, boxWidth: 128, boxHeight: 96,
            bounds: { minX: 0.1, minY: 0.4, maxX: 0.9, maxY: 0.7, upperX: 0.5 },
        };
        const framing = computeBustFraming(input);
        const rows = visibleRows(input, framing);
        expect(rows.top).toBeLessThanOrEqual(0.4);
        expect(rows.bottom).toBeGreaterThanOrEqual(0.7);
    });

    test('a failed pixel scan falls back to the whole image instead of a guessed crop', () => {
        const framing = computeBustFraming({ naturalWidth: 400, naturalHeight: 900, scanFailed: true });
        expect(framing).toEqual({ x: 50, y: 100, framing: 'whole', zoom: 1 });
    });

    test('an opaque sprite with no transparency keeps the stored focal guess', () => {
        expect(computeBustFraming({ naturalWidth: 400, naturalHeight: 900, baseFocal: { x: 40, y: 10 } }))
            .toEqual({ x: 40, y: 4, framing: 'standing', zoom: 1 });
        expect(computeBustFraming({ naturalWidth: 400, naturalHeight: 900, baseFocal: { framing: 'creature', y: 60 } }).framing)
            .toBe('creature');
        expect(computeBustFraming({ naturalWidth: 500, naturalHeight: 500 }).framing).toBe('portrait');
    });

    test('a wide creature is centred on its upper body sideways', () => {
        const framing = computeBustFraming({
            naturalWidth: 1200, naturalHeight: 600, boxWidth: 128, boxHeight: 96,
            bounds: { minX: 0.5, minY: 0.2, maxX: 0.95, maxY: 0.95, upperX: 0.7 },
        });
        expect(framing.x).toBeGreaterThan(60);
        expect(framing.framing).toBe('portrait');
    });

    test('missing image sizes keep the stored focal point', () => {
        expect(computeBustFraming({ baseFocal: { x: 30, y: 12, framing: 'portrait' } }))
            .toEqual({ x: 30, y: 12, framing: 'portrait', zoom: 1 });
    });

    test('a dialogue thumbnail of a full-body sprite like Beau is framed on the head and shoulders', () => {
        const input = {
            naturalWidth: 512, naturalHeight: 1024, boxWidth: 56, boxHeight: 56,
            bounds: { minX: 0.25, minY: 0.03, maxX: 0.75, maxY: 0.99, upperX: 0.5 },
            baseFocal: { face: true },
        };
        const framing = computeBustFraming(input);
        expect(framing.framing).toBe('face');
        expect(framing.zoom).toBeGreaterThan(1.5);
        const rows = visibleRows(input, framing);
        expect(rows.top).toBeLessThanOrEqual(0.03);
        expect(rows.bottom).toBeLessThan(0.4);
        expect(rows.bottom).toBeGreaterThan(0.2);
    });

    test('a dialogue thumbnail without a pixel scan still frames the top of a tall sprite', () => {
        const framing = computeBustFraming({ naturalWidth: 512, naturalHeight: 1024, boxWidth: 56, boxHeight: 56, scanFailed: true, baseFocal: { face: true } });
        expect(framing).toEqual({ x: 50, y: 6, framing: 'face', zoom: 2 });
    });

    test('readImageBounds does not cache an undecoded empty canvas scan and recovers once pixels arrive', () => {
        const prevDoc = global.document;
        let decoded = false;
        global.document = {
            createElement() {
                const canvas = { width: 0, height: 0 };
                canvas.getContext = () => ({
                    drawImage() {},
                    getImageData(_x, _y, w, h) {
                        const data = new Uint8ClampedArray(w * h * 4);
                        if (decoded) {
                            for (let y = 4; y < h - 4; y += 1) {
                                for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x += 1) {
                                    data[((y * w) + x) * 4 + 3] = 255;
                                }
                            }
                        }
                        return { data };
                    },
                });
                return canvas;
            },
        };
        try {
            const img = { naturalWidth: 200, naturalHeight: 300 };
            const url = 'https://example.test/async-decode-sprite.webp';
            const first = readImageBounds(img, url);
            expect(first.empty).toBe(true);
            expect(first.bounds).toBeNull();

            decoded = true;
            const second = readImageBounds(img, url);
            expect(second.empty).toBe(false);
            expect(second.bounds).not.toBeNull();
            expect(second.bounds.minX).toBeGreaterThan(0.2);
            expect(second.bounds.maxX).toBeLessThan(0.8);
        } finally {
            global.document = prevDoc;
        }
    });

    test('fitBattleBust falls back once per URL when img.decode rejects on an empty scan without looping', async () => {
        const prevDoc = global.document;
        global.document = {
            createElement() {
                const canvas = { width: 0, height: 0 };
                canvas.getContext = () => ({
                    drawImage() {},
                    getImageData(_x, _y, w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
                });
                return canvas;
            },
        };
        try {
            let decodeCalls = 0;
            const styleVars = new Map();
            const img = {
                complete: true,
                naturalWidth: 200,
                naturalHeight: 300,
                dataset: {},
                addEventListener() {},
                removeEventListener() {},
                decode() {
                    decodeCalls += 1;
                    return Promise.reject(new Error('decode failed'));
                },
            };
            const el = {
                isConnected: true,
                dataset: {},
                style: {
                    setProperty: (k, v) => styleVars.set(k, v),
                    removeProperty: k => styleVars.delete(k),
                },
                getBoundingClientRect: () => ({ width: 56, height: 56 }),
            };
            fitBattleBust(img, el, 'https://example.test/broken-decode.webp', { face: true });
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(decodeCalls).toBe(1);
            expect(el.dataset.bkFraming).toBeDefined();
            expect(styleVars.get('--bk-focal-x')).toBe('50%');
        } finally {
            global.document = prevDoc;
        }
    });
});
