/* global document, getComputedStyle, innerWidth */
import '../src/fetch-patch.js';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { Jimp } from '../src/jimp.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, layoutProblems, openAccount, openMode, openWebKitAccount, press,
} from './boxes-and-kitties-e2e-helpers.js';

// Workshop expression tiles frame the face: a square bust upload keeps its whole head in view and a
// tall 2:3 house Game Master sprite zooms to the head, with large two-column tiles on phones.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-mine-surprise-screens';
const EYE_Y = 225;
const HEAD = [110, 350];

// A 512x512 head-and-shoulders bust on a flat backdrop, like a square character avatar.
async function bustPng() {
    const size = 512;
    const img = new Jimp({ width: size, height: size, color: 0xdcdcdcff });
    const { data } = img.bitmap;
    const paint = (x, y, [r, g, b]) => {
        const i = (y * size + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    };
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const head = ((x - 256) / 100) ** 2 + ((y - 230) / 120) ** 2 <= 1;
            const eye = [216, 296].some(cx => (x - cx) ** 2 + (y - EYE_Y) ** 2 <= 144);
            if (eye) paint(x, y, [20, 20, 20]);
            else if (y >= 290 && y < 298 && x >= 226 && x < 286) paint(x, y, [150, 40, 50]);
            else if (head) paint(x, y, [232, 190, 160]);
            else if (y >= 330 && y < 410 && x >= 216 && x < 296) paint(x, y, [222, 180, 150]);
            else if (y >= 400 && x >= 60 && x < 452) paint(x, y, [60, 80, 160]);
        }
    }
    return img.getBuffer('image/png');
}

// The person view can redraw a tile, so measure in the same read that sees it framed.
async function settledFace(page, face) {
    let seen = null;
    await expect.poll(async () => {
        [seen] = await tileFaces(page, [face]);
        return seen.ready;
    }, { timeout: 20000 }).toBe(true);
    return seen;
}

// Where the face sits inside each painted tile, as fractions of the tile.
function tileFaces(page, faces) {
    return page.evaluate(wanted => wanted.map(({ face, top, h, eye }) => {
        const tile = document.querySelector(`#bk-root .bk-ws-face[data-bk-face='${face}']`);
        const img = tile?.querySelector('.bk-ws-face-pic > img');
        if (!img || !img.complete || !img.naturalWidth || !img.dataset.bkFaceFit) return { face, ready: false };
        const pic = img.parentElement.getBoundingClientRect();
        const box = img.getBoundingClientRect();
        // object-fit: cover paints the image larger than its box; work out the painted rect.
        const scale = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight);
        const drawnH = img.naturalHeight * scale;
        const fit = getComputedStyle(img).objectFit === 'cover' && img.dataset.bkFaceFit === 'cover';
        const paintedTop = fit ? box.top + (box.height - drawnH) * parseFloat(getComputedStyle(img).objectPosition.split(' ')[1]) / 100 : box.top;
        const paintedH = fit ? drawnH : box.height;
        return {
            face,
            ready: true,
            fit: img.dataset.bkFaceFit,
            picW: Math.round(pic.width),
            tileH: Math.round(tile.getBoundingClientRect().height),
            eye: (paintedTop + eye * paintedH - pic.top) / pic.height,
            head: (h * paintedH) / pic.height,
            headTop: (paintedTop + top * paintedH - pic.top) / pic.height,
        };
    }), faces);
}

async function openWorkshop(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    const workshop = page.locator(`${ROOT} .bk-workshop`);
    await expect(workshop).toBeVisible({ timeout: 30000 });
    return workshop;
}

async function openPerson(page, phone, row) {
    await press(page, row, phone);
    const person = page.locator(`${ROOT} .bk-ws-person`);
    await expect(person.locator('.bk-ws-face')).toHaveCount(14);
    return person;
}

async function backToList(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-ws-person .bk-ws-back`), phone);
    await expect(page.locator(`${ROOT} .bk-ws-group`).first()).toBeVisible();
}

async function gridShape(page) {
    return page.evaluate(() => {
        const grid = document.querySelector('#bk-root .bk-ws-grid');
        return {
            columns: getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length,
            overflow: document.documentElement.scrollWidth - innerWidth,
        };
    });
}

async function faceShot(page) {
    await page.locator(`${ROOT} .bk-ws-faces-col`).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await settleCssTransitions(page);
    await page.evaluate(() => document.fonts.ready);
    return page.screenshot();
}

async function sideBySide(name, shots) {
    const images = await Promise.all(shots.map(buffer => Jimp.read(buffer)));
    const gap = 16;
    const width = images.reduce((sum, img) => sum + img.bitmap.width, 0) + gap * (images.length - 1);
    const height = Math.max(...images.map(img => img.bitmap.height));
    const sheet = new Jimp({ width, height, color: 0x202020ff });
    let x = 0;
    for (const img of images) {
        sheet.composite(img, x, 0);
        x += img.bitmap.width + gap;
    }
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(`${SHOTS}/${name}.png`, await sheet.getBuffer('image/png'));
}

async function checkWorkshopFaces(page, phone, device) {
    const workshop = await openWorkshop(page, phone);

    // Level 1: house Game Master thumbnails zoom to the head.
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-ws-group[data-bk-group="gms"] .bk-ws-thumb img')]
        .map(img => img.dataset.bkFaceFit || '')), { timeout: 20000 }).toEqual(['head', 'head', 'head']);

    // A square bust on a library character keeps its whole face in the tile.
    const character = workshop.locator('.bk-ws-group[data-bk-group="characters"] .bk-ws-row').first();
    await expect(character).toBeVisible();
    let person = await openPerson(page, phone, character);
    await press(page, person.locator('.bk-ws-face[data-bk-face="neutral"]'), phone);
    await person.locator('.bk-as-file-input').first().setInputFiles({ name: 'bust.png', mimeType: 'image/png', buffer: await bustPng() });
    await expect(person.locator('.bk-ws-face[data-bk-face="neutral"]')).toHaveAttribute('data-bk-state', 'custom', { timeout: 30000 });
    const bust = { face: 'neutral', top: HEAD[0] / 512, h: (HEAD[1] - HEAD[0]) / 512, eye: EYE_Y / 512 };
    const square = await settledFace(page, bust);
    expect(square.fit).toBe('cover');
    const shape = await gridShape(page);
    expect(shape.overflow).toBeLessThanOrEqual(0);
    if (phone) expect(shape.columns).toBe(2);
    expect(square.picW).toBeGreaterThanOrEqual(120);
    expect(square.tileH).toBeGreaterThanOrEqual(44);
    expect(square.eye).toBeGreaterThan(0.2);
    expect(square.eye).toBeLessThan(0.8);
    expect(square.headTop).toBeGreaterThanOrEqual(0);
    expect(square.head).toBeGreaterThanOrEqual(0.35);
    expect(await layoutProblems(page)).toEqual([]);
    const squareShot = await faceShot(page);

    // Level 1 again: the character's own thumbnail now shows the bust uncropped.
    await backToList(page, phone);
    await expect.poll(() => character.locator('.bk-ws-thumb img').getAttribute('data-bk-face-fit'), { timeout: 20000 }).toBe('cover');

    // A tall 2:3 standing sprite (Bella) zooms to the head instead of the scalp.
    await workshop.locator('.bk-ws-search').fill('bella');
    person = await openPerson(page, phone, workshop.locator('.bk-ws-row', { hasText: 'Bella' }));
    const bella = { face: 'neutral', top: 0.021, h: 0.143, eye: 0.021 + 0.143 * 0.5 };
    const tall = await settledFace(page, bella);
    expect(tall.fit).toBe('head');
    expect(tall.picW).toBeGreaterThanOrEqual(120);
    expect(tall.eye).toBeGreaterThan(0.2);
    expect(tall.eye).toBeLessThan(0.8);
    expect(tall.headTop).toBeGreaterThanOrEqual(0);
    expect(tall.head).toBeGreaterThanOrEqual(0.35);
    expect((await gridShape(page)).overflow).toBeLessThanOrEqual(0);
    expect(await layoutProblems(page)).toEqual([]);
    const tallShot = await faceShot(page);
    await sideBySide(`workshop-expressions-${device}`, [squareShot, tallShot]);
    return { square, tall };
}

for (const device of ['phone', 'desktop']) {
    test(`Workshop expressions frame the face on ${device}`, async ({ app }) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        await openMode(page);
        const result = await checkWorkshopFaces(page, phone, device);
        console.log(device, JSON.stringify(result));
        expect(errors).toEqual([]);
    });
}

test('Workshop expressions frame the face in real Linux WebKit on a phone', async ({ app }) => {
    test.setTimeout(240000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        const result = await checkWorkshopFaces(page, true, 'webkit-phone');
        console.log('webkit', JSON.stringify(result));
    } finally {
        await browser.close();
    }
});
