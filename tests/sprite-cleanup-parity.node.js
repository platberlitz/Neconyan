import '../src/fetch-patch.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { Jimp } from '../src/jimp.js';
import * as cleanup from '../src/boxes-and-kitties/art/sprite-cleanup.js';

const FIXTURE = new URL('./fixtures/sprite-cleanup-parity.json', import.meta.url);
const BACKDROPS = { magenta: [255, 0, 255, 255], green: [0, 255, 0, 255], rose: [254, 28, 115, 255], white: [255, 255, 255, 255], clear: [0, 0, 0, 0], room: null };
const OPTIONS = { standard: {}, forced: { forceCutout: true }, untrimmed: { trimPadding: false }, kept: { removeBackground: false } };

/** A figure standing left of the middle, with an enclosed gap between arm and body. */
async function picture(backdrop) {
    const width = 160, height = 240, image = new Jimp({ width, height, color: 0x00000000 });
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const figure = x >= 24 && x < 84 && y >= 60 && y < 210 && !(x >= 34 && x < 44 && y >= 110 && y < 170);
        image.bitmap.data.set(figure ? (y < 100 ? [217, 51, 89, 255] : [60, 80, 160, 255])
            : BACKDROPS[backdrop] ?? [(x * 7) % 256, (y * 5) % 256, (x * y) % 256, 255], (y * width + x) * 4);
    }
    return image.getBuffer('image/png');
}

async function measure() {
    const result = {};
    for (const backdrop of Object.keys(BACKDROPS)) for (const [name, options] of Object.entries(OPTIONS)) {
        const { bytes, ...facts } = await cleanup.cleanAndEncodeSpriteWebp(await picture(backdrop), options);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), facts.sha256);
        result[`${backdrop} ${name}`] = facts;
    }
    return result;
}

if (process.env.RECORD_SPRITE_CLEANUP) fs.writeFileSync(FIXTURE, JSON.stringify(await measure(), null, 2) + '\n');

test('Boxes & Kitties cutouts stay byte for byte what they were before the cleanup was shared', async () => {
    assert.deepEqual(await measure(), JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
});

test('the shared cleanup can leave a leaning figure where it was drawn', async () => {
    const left = ({ image: { bitmap } }) => {
        for (let x = 0; x < bitmap.width; x++) for (let y = 0; y < bitmap.height; y++) if (bitmap.data[(y * bitmap.width + x) * 4 + 3] > 200) return x;
    };
    const raw = await picture('green');
    const placed = await cleanup.cleanSpriteImage(raw, { trimPadding: false, centre: false });
    const centred = await cleanup.cleanSpriteImage(raw, { trimPadding: false });
    assert.equal(placed.cutoutApplied, true);
    assert.ok(Math.abs(left(placed) - 24) <= 2, `figure moved to ${left(placed)}`);
    assert.ok(Math.abs(left(centred) - 50) <= 2, `figure not centred: ${left(centred)}`);
});
