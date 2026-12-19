import '../src/fetch-patch.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { Jimp } from '../src/jimp.js';
import { cutMeasuredKey, measureBorderKey } from '../src/boxes-and-kitties/art/key-cutout.js';
import { libraryKey, readLibrary } from '../src/boxes-and-kitties/art/library.js';
import { cleanAndEncodeSpriteWebp } from '../src/boxes-and-kitties/art/sprite-cleanup.js';
import { testing, workshopGenerate, workshopJobs, workshopUpload } from '../src/boxes-and-kitties/service.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// PixAI paints the requested magenta as this hot rose pink.
const ROSE = [254, 28, 115];
const RED_HAIR = [217, 51, 89];
const SKIN = [230, 180, 150];
const SHIRT = [240, 240, 236];
const SLEEVE = [60, 80, 160];
const W = 240;
const H = 360;

function noise(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return (s / 2 ** 32) * 2 - 1;
    };
}

/** A standing figure: red hair close to the key colour, a shirt, and an enclosed gap between arm and body. */
function figureAt(x, y) {
    const hx = (x - 120) / 42;
    const hy = (y - 70) / 42;
    if (hx * hx + hy * hy <= 1) return y < 62 ? RED_HAIR : SKIN;
    const inLeftArm = x >= 40 && x < 62 && y >= 120 && y < 300;
    const inRightArm = x >= 178 && x < 200 && y >= 120 && y < 300;
    const inBars = y >= 120 && y < 135 || y >= 285 && y < 300;
    if (inLeftArm || inRightArm || (inBars && x >= 40 && x < 200)) return SLEEVE;
    if (x >= 90 && x < 150 && y >= 110 && y < 345) return SHIRT;
    return null;
}

/** Paints the figure over a backdrop given by `back(x, y)`, with mild noise like a provider's output. */
function paint(back, { amount = 5, seed = 7 } = {}) {
    const rand = noise(seed);
    const image = new Jimp({ width: W, height: H, color: 0x00000000 });
    const { data } = image.bitmap;
    for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
            const c = figureAt(x, y) || back(x, y);
            const i = (y * W + x) * 4;
            for (let k = 0; k < 3; k += 1) data[i + k] = Math.max(0, Math.min(255, Math.round(c[k] + rand() * amount)));
            data[i + 3] = c[3] ?? 255;
        }
    }
    return image;
}

const flat = colour => () => colour;
const near = (a, b, limit) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= limit;
const alphaAt = (bitmap, x, y) => bitmap.data[(y * bitmap.width + x) * 4 + 3];

async function cleaned(image, options = {}) {
    const encoded = await cleanAndEncodeSpriteWebp(await image.getBuffer('image/png'), { removeBackground: true, trimPadding: false, ...options });
    const out = await Jimp.read(encoded.bytes);
    return { encoded, bitmap: out.bitmap };
}

function countOpaque(bitmap, colour, limit) {
    let count = 0;
    for (let i = 0; i < bitmap.data.length; i += 4) {
        if (bitmap.data[i + 3] >= 232 && near([bitmap.data[i], bitmap.data[i + 1], bitmap.data[i + 2]], colour, limit)) count += 1;
    }
    return count;
}

function rawBitmap(image) {
    const { data, width, height } = image.bitmap;
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height };
}

test('an off-colour pink backdrop is measured and cut, keeping red hair and clearing the gap between arm and body', () => {
    const bitmap = rawBitmap(paint(flat(ROSE)));
    const key = measureBorderKey(bitmap);
    assert.ok(key, 'the rose backdrop is measured as a key');
    assert.ok(near(key.colour, ROSE, 8), `measured ${key.colour}`);
    const cut = cutMeasuredKey(bitmap, key);
    assert.equal(cut.applied, true);
    assert.ok(cut.pockets >= 1, 'the enclosed gap counts as a pocket');
    for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [20, 200]]) assert.equal(alphaAt(bitmap, x, y), 0, `backdrop at ${x},${y}`);
    assert.equal(alphaAt(bitmap, 76, 210), 0, 'gap between arm and body is clear');
    assert.equal(alphaAt(bitmap, 120, 45), 255, 'red hair stays');
    assert.equal(alphaAt(bitmap, 120, 90), 255, 'face stays');
    assert.equal(alphaAt(bitmap, 120, 250), 255, 'shirt stays');
    assert.equal(alphaAt(bitmap, 50, 200), 255, 'sleeve stays');
});

test('sprite cleanup removes an off-colour pink backdrop with an honest result', async () => {
    const { encoded, bitmap } = await cleaned(paint(flat(ROSE)));
    assert.equal(encoded.cutoutApplied, true);
    assert.equal(encoded.keyLeft, false);
    assert.ok(encoded.transparentRatio > 0.5, `transparent ${encoded.transparentRatio}`);
    assert.ok(countOpaque(bitmap, ROSE, 40) < 60, `opaque pink left: ${countOpaque(bitmap, ROSE, 40)}`);
    assert.ok(countOpaque(bitmap, RED_HAIR, 20) > 1500, 'red hair keeps its pixels');
});

test('a lit pink backdrop with shading and a vignette is still removed', async () => {
    const lit = (x, y) => {
        const t = y / (H - 1);
        const c = Math.hypot(x / (W - 1) - 0.5, t - 0.5) * 1.4;
        return [255 - 30 * t - 20 * c, 20 + 50 * t, 105 + 45 * t + 10 * c];
    };
    const { encoded, bitmap } = await cleaned(paint(lit));
    assert.equal(encoded.cutoutApplied, true);
    assert.equal(encoded.keyLeft, false);
    assert.ok(encoded.transparentRatio > 0.5, `transparent ${encoded.transparentRatio}`);
    assert.equal(alphaAt(bitmap, 0, H - 1), 0);
    assert.equal(alphaAt(bitmap, 76, 210), 0);
});

test('classic magenta and green keys are still removed', async () => {
    for (const colour of [[255, 0, 255], [0, 255, 0]]) {
        const { encoded, bitmap } = await cleaned(paint(flat(colour)));
        assert.equal(encoded.cutoutApplied, true, `${colour}`);
        assert.equal(encoded.keyLeft, false, `${colour}`);
        assert.equal(alphaAt(bitmap, 0, 0), 0, `${colour}`);
        assert.equal(alphaAt(bitmap, 120, 250), 255, `${colour}`);
        assert.ok(countOpaque(bitmap, colour, 40) < 60, `${colour} left`);
    }
});

test('an already transparent sprite is left as it is', async () => {
    const image = paint(flat([0, 0, 0, 0]), { amount: 0 });
    assert.equal(measureBorderKey(rawBitmap(image)), null);
    const { encoded, bitmap } = await cleaned(image);
    assert.equal(encoded.keyLeft, false);
    assert.equal(encoded.hasAlpha, true);
    assert.equal(alphaAt(bitmap, 120, 45), 255);
    assert.equal(alphaAt(bitmap, 120, 250), 255);
});

test('a busy picture with no flat backdrop is not cut and not reported as cut out', async () => {
    const rand = noise(11);
    const blocks = Array.from({ length: 64 }, () => [128 + rand() * 127, 128 + rand() * 127, 128 + rand() * 127]);
    const busy = (x, y) => blocks[(Math.floor(x / 30) + Math.floor(y / 30) * 8) % 64];
    const image = paint(busy);
    assert.equal(measureBorderKey(rawBitmap(image)), null);
    const { encoded } = await cleaned(image);
    assert.equal(encoded.cutoutApplied, false);
    assert.equal(encoded.keyLeft, false);
    assert.equal(encoded.hasAlpha, false);
});

// A busy painted strip down one side keeps either cut from clearing the border.
const STRIP = (() => {
    const rand = noise(11);
    return Array.from({ length: 64 }, () => [128 + rand() * 127, 128 + rand() * 127, 128 + rand() * 127]);
})();
const framed = (x, y) => (x < 24 ? STRIP[Math.floor(y / 12) % 64] : ROSE);

test('a pink backdrop that cannot be cleared is reported as left behind', async () => {
    const { encoded } = await cleaned(paint(framed));
    assert.equal(encoded.keyLeft, true);
});

test('a generated sprite whose backdrop stays fails and keeps the current picture', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-key-cutout-'));
    t.after(() => {
        testing.setQig(null);
        fs.rmSync(root, { recursive: true, force: true });
    });
    const target = { kind: 'character', owner: 'mina.png', name: 'Mina' };
    const current = await paint(flat([0, 0, 0, 0]), { amount: 0 }).getBuffer('image/png');
    await workshopUpload(root, { target, expression: 'neutral', data: `data:image/png;base64,${current.toString('base64')}` });
    const key = libraryKey('character', 'mina.png');
    const before = readLibrary(featureRoot(root)).sets[key].faces.neutral;
    const bytes = await paint(framed).getBuffer('image/png');
    testing.setQig({
        settings: { enabled: true, provider: 'pixai', pixaiKey: 'test-key', size: '1024x1024' },
        runner: async () => ({ bytes }),
    });
    await workshopGenerate(root, { target, expressions: ['neutral'] });
    const deadline = Date.now() + 15000;
    while ((await workshopJobs(root, {})).pending) {
        assert.ok(Date.now() < deadline, 'the drawing settles');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    const job = (await workshopJobs(root, {})).jobs.find(item => item.expression === 'neutral');
    assert.equal(job.status, 'failed');
    assert.match(job.error, /backdrop/i);
    assert.deepEqual(readLibrary(featureRoot(root)).sets[key].faces.neutral, before, 'the uploaded picture stays');
});
