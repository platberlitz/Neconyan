/* global document, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, layoutProblems, openAccount, openMode, press, screenshot, useAccent } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const PERSONA_ID = 'bk-export-wren.png';
const NAME = 'Wren Hollow';

function chunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
}

function solidPng(width, height, [r, g, b]) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
    const raw = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const dataUrl = colour => `data:image/png;base64,${solidPng(120, 160, colour).toString('base64')}`;

function configureSettings(saved) {
    saved.power_user ??= {};
    saved.power_user.personas = { ...(saved.power_user.personas || {}), [PERSONA_ID]: NAME };
    saved.power_user.persona_descriptions = {
        ...(saved.power_user.persona_descriptions || {}),
        [PERSONA_ID]: {
            description: 'A quiet scout with ink on her cuffs.',
            title: '',
            position: 0,
            appendices: [{ id: 'catboy', name: 'Catboy', description: 'Ears and a tail.' }],
            activeAppendices: [],
        },
    };
}

function seedAvatar(app) {
    const dir = path.join(app.dataRoot, 'default-user', 'User Avatars');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, PERSONA_ID), solidPng(48, 64, [200, 150, 30]));
}

async function post(page, url, body) {
    return page.evaluate(async ({ url, body }) => {
        const { token } = await (await fetch('/csrf-token')).json();
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify(body),
        });
        return { status: response.status, data: await response.json().catch(() => null) };
    }, { url, body });
}

async function bytesOf(page, url) {
    const response = await page.request.get(new URL(url, page.url()).href);
    expect(response.status()).toBe(200);
    return Buffer.from(await response.body());
}

// The server stores every entry, so the central directory gives each file as-is.
function readZip(bytes) {
    let end = bytes.length - 22;
    while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
    expect(end).toBeGreaterThanOrEqual(0);
    const count = bytes.readUInt16LE(end + 10);
    let at = bytes.readUInt32LE(end + 16);
    const files = {};
    for (let i = 0; i < count; i++) {
        expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
        expect(bytes.readUInt16LE(at + 10)).toBe(0);
        const size = bytes.readUInt32LE(at + 20);
        const nameLength = bytes.readUInt16LE(at + 28);
        const skip = nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
        const local = bytes.readUInt32LE(at + 42);
        const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
        const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
        files[name] = bytes.subarray(start, start + size);
        at += 46 + skip;
    }
    return files;
}

async function download(page, trigger, phone) {
    const waiting = page.waitForEvent('download');
    await press(page, trigger, phone);
    const file = await waiting;
    const bytes = fs.readFileSync(await file.path());
    return { name: file.suggestedFilename(), bytes };
}

// Paints both colours on a canvas so color-mix() and theme tokens resolve to real pixels.
async function labelContrast(page, selector) {
    return page.evaluate(sel => {
        const el = document.querySelector(sel);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const paint = colour => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = '#000';
            ctx.fillStyle = colour;
            ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        let node = el;
        let bg = [0, 0, 0, 0];
        while (node && bg[3] === 0) {
            bg = paint(getComputedStyle(node).backgroundColor);
            node = node.parentElement;
        }
        const fg = paint(getComputedStyle(el).color);
        const lum = ([r, g, b]) => [r, g, b].map(v => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
    }, selector);
}

for (const device of ['phone', 'desktop']) {
    test(`Workshop exports hand back original pictures on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        seedAvatar(app);
        const { page } = await openAccount(app, { phone, configureSettings, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        await openMode(page);

        const target = { kind: 'persona', owner: PERSONA_ID, name: NAME };
        for (const [expression, colour, extra] of [
            ['neutral', [210, 40, 40], {}],
            ['pleased', [40, 170, 60], {}],
            ['neutral', [30, 60, 220], { noteId: 'catboy', noteName: 'Catboy' }],
        ]) {
            const result = await post(page, '/api/boxes-and-kitties/workshop/upload', { target: { ...target, ...extra }, expression, data: dataUrl(colour), cutout: false });
            expect(result.status).toBe(201);
        }

        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        const library = workshop.locator('.bk-ws-export-library');
        await expect(library).toHaveText(/Export all Library art/);
        await expect(workshop.locator('.bk-ws-export-campaign')).toHaveCount(0);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-export-list`);

        const all = await download(page, library, phone);
        expect(all.name).toBe('Workshop Library.zip');
        const allFiles = readZip(all.bytes);
        expect(Object.keys(allFiles).sort()).toEqual([
            `Workshop Library/Personas/${NAME}/Catboy/Neutral.webp`,
            `Workshop Library/Personas/${NAME}/Neutral.webp`,
            `Workshop Library/Personas/${NAME}/Pleased.webp`,
        ]);
        await expect(workshop.locator('.bk-announce')).toContainText('Exporting 3 pictures.');

        await workshop.locator('.bk-ws-search').fill('Wren');
        await press(page, workshop.locator('.bk-ws-row', { hasText: NAME }).first(), phone);
        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person).toBeVisible();
        const neutralUrl = await person.locator('.bk-ws-face[data-bk-face="neutral"] .bk-ws-face-pic img').getAttribute('src');
        const neutralBytes = await bytesOf(page, neutralUrl);
        expect(Buffer.compare(allFiles[`Workshop Library/Personas/${NAME}/Neutral.webp`], neutralBytes)).toBe(0);

        await press(page, person.locator('.bk-ws-face[data-bk-face="neutral"]'), phone);
        const single = await download(page, person.locator('.bk-ws-face-export'), phone);
        expect(single.name).toBe(`${NAME} - Neutral.webp`);
        expect(Buffer.compare(single.bytes, neutralBytes)).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-export-face`);

        const contrast = {};
        for (const [label, rgba] of [['Mint Glass', 'rgba(110,231,183,1)'], ['Plum Wine', 'rgba(126,34,206,1)']]) {
            contrast.default ??= await labelContrast(page, `${ROOT} .bk-ws-face-export`);
            await useAccent(page, rgba);
            contrast[label] = await labelContrast(page, `${ROOT} .bk-ws-face-export`);
        }
        await screenshot(page, info, `${device}-workshop-export-face-plum`);
        for (const value of Object.values(contrast)) expect(value).toBeGreaterThanOrEqual(4.5);
        info.annotations.push({ type: 'contrast', description: JSON.stringify(contrast) });

        await press(page, person.locator('.bk-ws-select'), phone);
        const exportPicked = person.locator('.bk-ws-export-picked');
        await expect(exportPicked).toBeDisabled();
        await press(page, person.locator('.bk-ws-face[data-bk-face="neutral"]'), phone);
        await press(page, person.locator('.bk-ws-face[data-bk-face="pleased"]'), phone);
        await press(page, person.locator('.bk-ws-face[data-bk-face="grim"]'), phone);
        await expect(exportPicked).toBeEnabled();
        expect(await layoutProblems(page)).toEqual([]);
        await exportPicked.scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-workshop-export-selected`);
        const picked = await download(page, exportPicked, phone);
        const pickedFiles = readZip(picked.bytes);
        expect(Object.keys(pickedFiles).sort()).toEqual([`${NAME}/Neutral.webp`, `${NAME}/Pleased.webp`]);
        expect(Buffer.compare(pickedFiles[`${NAME}/Neutral.webp`], neutralBytes)).toBe(0);
        await press(page, person.locator('.bk-ws-pick-cancel'), phone);

        await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();

        await beginCampaign(page, { phone, name: 'Mina Vale' });
        const campaignId = await page.evaluate(async () => {
            const overview = await (await fetch('/api/boxes-and-kitties/overview')).json();
            return (overview.active || overview.items || []).find(row => row.status === 'active')?.id;
        });
        expect(campaignId).toBeTruthy();
        for (const label of ['Moon Gate', 'Moon Gate']) {
            const result = await post(page, `/api/boxes-and-kitties/campaigns/${campaignId}/assets/upload`, { kind: 'background', data: dataUrl([90, 90, 140]), label });
            expect(result.status).toBe(201);
        }

        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        const campaignAll = workshop.locator('.bk-ws-export-campaign');
        await expect(campaignAll).toHaveText(/Export all campaign art/);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-export-campaign-list`);
        const campaignZip = await download(page, campaignAll, phone);
        expect(campaignZip.name).toMatch(/ - Workshop\.zip$/);
        const campaignNames = Object.keys(readZip(campaignZip.bytes));
        expect(campaignNames.some(name => name.endsWith('/Backgrounds/Moon Gate.webp'))).toBe(true);
        expect(campaignNames.some(name => name.endsWith('/Backgrounds/Moon Gate (2).webp'))).toBe(true);
        expect(campaignNames.every(name => !name.includes('Workshop Library'))).toBe(true);

        await press(page, workshop.locator('.bk-as-tab[data-bk-tab="backgrounds"]'), phone);
        const backgroundsAll = workshop.locator('.bk-ws-export-backgrounds');
        await expect(backgroundsAll).toBeVisible({ timeout: 30000 });
        expect(await layoutProblems(page)).toEqual([]);
        await backgroundsAll.scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-workshop-export-backgrounds`);
        const one = await download(page, workshop.locator('.bk-as-export-btn').first(), phone);
        expect(one.name).toMatch(/^Moon Gate( \(2\))?\.webp$/);
        expect(one.bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
        const backgrounds = await download(page, backgroundsAll, phone);
        expect(Object.keys(readZip(backgrounds.bytes))).toHaveLength(2);

        expect(errors).toEqual([]);
    });
}
