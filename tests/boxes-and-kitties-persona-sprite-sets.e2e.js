/* global document */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, openWebKitAccount, press, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Persona sprite sets per Scenario Note: the Workshop keeps a separate Catboy set beside the
// Default set, Setup picks the first ticked note that has a set (with an override), Begin copies
// the note faces and fills every missing face from Default, and the campaign Workshop switches
// the set on stage.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-batch3-screens';
const PERSONA_ID = 'bk-sprite-wren.png';
const NAME = 'Wren Hollow';
const RED = [210, 40, 40];
const GREEN = [40, 170, 60];
const BLUE = [30, 60, 220];
// The avatar gets its own colour so a sprite can never pass by falling back to it.
const AMBER = [200, 150, 30];

function chunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
}

function solidPng(width, height, [red, green, blue]) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [red, green, blue]).flat())]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function configureSettings(saved) {
    saved.power_user.personas = { ...saved.power_user.personas, [PERSONA_ID]: NAME };
    saved.power_user.persona_descriptions = {
        ...saved.power_user.persona_descriptions,
        [PERSONA_ID]: {
            description: 'Wren maps the alleys behind the fish market.',
            title: 'Keeper of Maps',
            position: 0,
            appendices: [
                { id: 'blade', name: 'Old duellist', description: 'Wren once fought duels with a sword.' },
                { id: 'catboy', name: 'Catboy', description: 'Wren has soft cat ears and a twitchy tail.' },
            ],
            activeAppendices: [],
        },
    };
}

function seedAvatar(app) {
    const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, PERSONA_ID), solidPng(48, 64, AMBER));
}

// Library faces through the real Workshop upload route.
async function uploadFace(page, { noteId, expression, colour }) {
    const data = `data:image/png;base64,${solidPng(120, 160, colour).toString('base64')}`;
    const target = { kind: 'persona', owner: PERSONA_ID, name: NAME, ...(noteId ? { noteId, noteName: 'Catboy' } : {}) };
    const status = await page.evaluate(async ({ target, expression, data }) => {
        const { token } = await (await fetch('/csrf-token')).json();
        const response = await fetch('/api/boxes-and-kitties/workshop/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ target, expression, data, cutout: false }),
        });
        return response.status;
    }, { target, expression, data });
    expect(status).toBe(201);
}

function centrePixel(page, selector) {
    return page.evaluate(selector => {
        const image = document.querySelector(selector);
        if (!image?.complete || !image.naturalWidth) return null;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data].slice(0, 3);
    }, selector);
}

function near(pixel, colour) {
    return Array.isArray(pixel) && pixel.every((value, index) => Math.abs(value - colour[index]) <= 28);
}

// The desktop stage shows the Persona beside the GM; phones keep the GM alone on stage.
const STAGE_PERSONA = `${ROOT} .bk-actor-slot[data-bk-persona-actor="true"]:not([hidden]) img.bk-actor-sprite`;

async function shot(page, name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await settleCssTransitions(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const facePic = face => `${ROOT} .bk-ws-face[data-bk-face="${face}"] .bk-ws-face-pic img`;

async function playThrough(page, { phone, label, shots = true }) {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await uploadFace(page, { expression: 'neutral', colour: RED });
    await uploadFace(page, { expression: 'pleased', colour: GREEN });
    await uploadFace(page, { noteId: 'catboy', expression: 'neutral', colour: BLUE });

    // 1. Workshop Library: the Persona row switches between its Default and Catboy sets.
    await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
    const workshop = page.locator(`${ROOT} .bk-workshop`);
    await expect(workshop).toBeVisible({ timeout: 30000 });
    await workshop.locator('.bk-ws-search').fill('Wren');
    await press(page, workshop.locator('.bk-ws-row', { hasText: NAME }).first(), phone);
    const person = page.locator(`${ROOT} .bk-ws-person`);
    const setPick = person.locator('.bk-ws-set-select');
    await expect(setPick).toBeVisible();
    await expect(setPick).toHaveValue('');
    await expect(person.locator('.bk-ws-face[data-bk-face="neutral"]')).toHaveAttribute('data-bk-state', 'custom');
    await setPick.selectOption('catboy');
    await expect(person.locator('.bk-ws-set')).toContainText('Using Catboy sprites. Missing faces use Default.');
    await expect(person.locator('.bk-ws-face[data-bk-face="neutral"]')).toHaveAttribute('data-bk-state', 'custom');
    await expect(person.locator('.bk-ws-face[data-bk-face="pleased"]')).toHaveAttribute('data-bk-state', 'using default');
    await expect(person.locator('.bk-ws-face[data-bk-face="pleased"] .bk-ws-face-state')).toHaveText('Using Default');
    await expect.poll(async () => near(await centrePixel(page, facePic('neutral')), BLUE), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => near(await centrePixel(page, facePic('pleased')), GREEN), { timeout: 15000 }).toBe(true);
    expect(await layoutProblems(page)).toEqual([]);
    if (shots) {
        await setPick.scrollIntoViewIfNeeded();
        await shot(page, `${label}-workshop-sprite-set`);
    }
    await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
    if (await workshop.locator('.bk-ws-person').count()) await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();

    // 2. Setup: Auto names the first ticked note that has a set; the override sticks.
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await goToSetupStep(page, 'character', phone);
    await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${PERSONA_ID}']`), phone);
    const detail = page.locator(`${ROOT} .bk-persona-detail`);
    const using = detail.locator('.bk-persona-sprite > .bk-quiet');
    const spritePick = detail.locator('.bk-persona-sprite-select');
    await expect(using).toHaveText('Using Default sprites');
    await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-blade)'), phone);
    await expect(using).toHaveText('Using Default sprites');
    await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-catboy)'), phone);
    await expect(using).toHaveText('Using Catboy sprites');
    await spritePick.selectOption('default');
    await expect(using).toHaveText('Using Default sprites');
    await spritePick.selectOption('auto');
    await expect(using).toHaveText('Using Catboy sprites');
    expect(await layoutProblems(page)).toEqual([]);
    if (shots) {
        await spritePick.scrollIntoViewIfNeeded();
        await shot(page, `${label}-setup-sprite-set`);
    }

    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);

    // 3. On stage: the Catboy neutral face leads the party pips.
    const pip = `${ROOT} .bk-pip-tile img.bk-pip-portrait`;
    await expect.poll(async () => near(await centrePixel(page, pip), BLUE), { timeout: 20000 }).toBe(true);
    if (!phone) await expect.poll(async () => near(await centrePixel(page, STAGE_PERSONA), BLUE), { timeout: 20000 }).toBe(true);
    if (shots) await shot(page, `${label}-stage-catboy`);

    // 4. Campaign Workshop: pleased is inherited from Default, and switching to Default swaps the stage.
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
    await expect(workshop).toBeVisible({ timeout: 30000 });
    await press(page, workshop.locator('.bk-ws-row[data-bk-key="pc"]'), phone);
    await expect(setPick).toHaveValue('catboy');
    await expect(person.locator('.bk-ws-face[data-bk-face="pleased"]')).toHaveAttribute('data-bk-state', 'using default');
    await expect.poll(async () => near(await centrePixel(page, facePic('neutral')), BLUE), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => near(await centrePixel(page, facePic('pleased')), GREEN), { timeout: 15000 }).toBe(true);
    expect(await layoutProblems(page)).toEqual([]);
    if (shots) {
        await setPick.scrollIntoViewIfNeeded();
        await shot(page, `${label}-campaign-sprite-set`);
    }
    await setPick.selectOption('');
    await expect(page.locator(`${ROOT} .bk-workshop .bk-announce`)).toHaveText(/Using Default sprites/, { timeout: 30000 });
    await expect(setPick).toHaveValue('');
    await expect.poll(async () => near(await centrePixel(page, facePic('neutral')), RED), { timeout: 15000 }).toBe(true);
    await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
    if (await workshop.isVisible()) await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await expect.poll(async () => near(await centrePixel(page, pip), RED), { timeout: 20000 }).toBe(true);
    if (!phone) await expect.poll(async () => near(await centrePixel(page, STAGE_PERSONA), RED), { timeout: 20000 }).toBe(true);
    if (shots) await shot(page, `${label}-stage-default`);
    expect(errors).toEqual([]);
}

for (const device of ['phone', 'desktop']) {
    test(`Persona sprite sets follow Scenario Notes with Default fallback on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        seedAvatar(app);
        const { page } = await openAccount(app, { phone, configureSettings });
        await openMode(page);
        await playThrough(page, { phone, label: `chromium-${device}` });
    });
}

test('Persona sprite sets switch in real WebKit on a phone (iPhone behaviour inferred)', async ({ app }) => {
    test.setTimeout(300000);
    seedAvatar(app);
    const { browser, page } = await openWebKitAccount(app, { phone: true, configureSettings });
    try {
        await playThrough(page, { phone: true, label: 'webkit-phone', shots: false });
    } finally {
        await browser.close();
    }
});
