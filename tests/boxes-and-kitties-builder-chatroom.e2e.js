/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { ROOT, beginCampaign, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, buildFile, importBuild, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';

// Global Chatroom on/off and style alongside build extra characters at 393x852 with touch and at 1280x900,
// against the mock provider: the Party tab's Chatroom row holds only extra characters, Setup controls the
// global Chatroom switch and style without builds overriding them, a missing extra character or deleted
// global style is named without stopping Begin, Simple Mode hides the controls while global settings still
// apply, and ordinary campaigns reflect global changes immediately.

test.describe.configure({ mode: 'serial' });

async function open(app, phone) {
    const characters = path.join(app.dataRoot, 'default-user', 'characters');
    await fs.mkdir(characters, { recursive: true });
    for (const [file, name] of [['bk-mira.png', 'Mira Lantern'], ['bk-bram.png', 'Bram Ferryman']]) {
        await fs.writeFile(path.join(characters, file), makeCharacterPng({ name, description: `${name} talks too much.` }));
    }
    const { page } = await openAccount(app, { phone, activeConnection: true });
    app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'Not a story reply.' } }] });
    await openMode(page);
    return { page, characters };
}

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
    return createApi().call(m, u, b);
}, [method, url, body]);

async function addStyle(page) {
    const { revision } = await api(page, 'GET', '/chatroom-styles/library');
    return (await api(page, 'POST', '/chatroom-styles', { revision, name: 'Harbour radio', prompt: 'A late call-in show.', look: 'newsroom' })).styleId;
}

function build(title, setup = {}) {
    return { ...buildFile(title, { complete: true }), setup: { tier: 'alley-cat', length: 'standard', webSearch: 'off', ...setup } };
}

async function play(page, phone) {
    await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
    await expect(page.locator(BUILDER)).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
}

async function begin(page, phone) {
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await waitForChoices(page);
    const { active } = await api(page, 'GET', '/overview');
    return api(page, 'GET', `/campaigns/${active[0].id}/chatroom`);
}

const roomTab = (page, phone) => page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='chatroom']`);
const terms = page => page.locator(`${ROOT} .bk-terms`);

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`global Chatroom settings and a build's extra characters start its campaign on ${device}`, async ({ app }, info) => {
        test.setTimeout(360000);
        const { page } = await open(app, phone);
        const style = await addStyle(page);
        const made = await importBuild(page, build(`Bell Court ${device}`));
        const files = [];
        page.on('request', request => { if (/builder\/room\.js/.test(request.url())) files.push(request.url()); });
        await openBuild(page, `Bell Court ${device}`, phone);
        await openTab(page, 'party', phone);
        const card = page.locator(`${BUILDER} [data-bk-bld-card='chatroom']`);
        await expect(card.locator('.bk-bld-summary').first()).toHaveText('Follows your global setting.');
        expect(files).toEqual([]);
        await press(page, card.locator('.bk-bld-open'), phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-field='setup.chatroom.enabled']`)).toHaveCount(0);
        await expect(page.locator(`${BUILDER} [data-bk-bld-field='setup.chatroom.style']`)).toHaveCount(0);
        const row = page.locator(`${BUILDER} [data-cast-key='bk-mira.png']`);
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await expect(row).toHaveClass(/is-selected/);
        await expect(row.locator('.bk-cast-role-toggle')).toHaveCount(0);
        await expect(card.locator('.bk-bld-summary').first()).toHaveText('1 extra');
        await row.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party-chatroom-extras`);

        await expect.poll(async () => (await api(page, 'GET', `/builds/${made.id}`)).build.setup.chatroom, { timeout: 15000 })
            .toMatchObject({ extraCards: [{ key: 'bk-mira.png', name: 'Mira Lantern' }] });

        await play(page, phone);
        await goToSetupStep(page, 'rules', phone);
        await openSetupExtra(page, 'chatroom', phone);
        await expect(page.locator('#bk-setup-chatroom')).not.toBeChecked();
        await press(page, page.locator('#bk-setup-chatroom'), phone);
        await page.locator('#bk-setup-chatroom-style').selectOption(style);
        await expect.poll(async () => (await api(page, 'GET', '/settings')).values, { timeout: 15000 })
            .toMatchObject({ chatroomEnabled: true, chatroomStyle: style });
        await page.locator('#bk-setup-chatroom').scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-setup-chatroom`);
        await goToSetupStep(page, 'terms', phone);
        await expect(terms(page)).toContainText('Chatroom: on, Harbour radio. One more model call a turn.');
        await settle(page);
        await screenshot(page, info, `after-${device}-setup-chatroom-terms`);
        const room = await begin(page, phone);
        expect([room.enabled, room.style, room.extraCards]).toEqual([true, style, ['bk-mira.png']]);
        await expect(roomTab(page, phone)).toBeVisible();
        await press(page, roomTab(page, phone), phone);
        await expect(page.locator(`${ROOT} .bk-room-style option:checked`)).toHaveText('Harbour radio');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-chatroom-table`);
    });

    test(`a missing character and deleted global style are named and never stop Play on ${device}`, async ({ app }, info) => {
        test.setTimeout(360000);
        const { page, characters } = await open(app, phone);
        const style = await addStyle(page);
        const settings = await api(page, 'GET', '/settings');
        await api(page, 'PUT', '/settings', { revision: settings.revision, patch: { chatroomEnabled: true, chatroomStyle: style } });
        const title = `Lost Voices ${device}`;
        const made = await importBuild(page, build(title));
        await api(page, 'PUT', `/builds/${made.id}`, { revision: made.revision, setup: { ...made.setup, chatroom: { enabled: false, style: 'newsroom', extraCards: [{ key: 'bk-mira.png', name: 'Mira Lantern' }, { key: 'bk-bram.png', name: 'Bram Ferryman' }] } } });
        const { revision } = await api(page, 'GET', '/chatroom-styles/library');
        await api(page, 'DELETE', `/chatroom-styles/${style}`, { revision });
        await fs.rm(path.join(characters, 'bk-bram.png'));
        await openBuild(page, title, phone);
        await openTab(page, 'party', phone);
        await press(page, page.locator(`${BUILDER} [data-bk-bld-card='chatroom'] .bk-bld-open`), phone);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await play(page, phone);
        await goToSetupStep(page, 'terms', phone);
        await expect(terms(page)).toContainText('The Chatroom style you picked was deleted, so new posts use In-World until you pick another.');
        await expect(terms(page)).toContainText('Not in your library, so not in the Chatroom: Bram Ferryman.');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-setup-chatroom-missing`);
        const room = await begin(page, phone);
        expect([room.enabled, room.style, room.styleMissing, room.extraCards]).toEqual([true, 'in-world', true, ['bk-mira.png']]);
    });

    test(`Simple Mode hides the Chatroom choices and keeps global settings on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const { page } = await open(app, phone);
        const settings = await api(page, 'GET', '/settings');
        await api(page, 'PUT', '/settings', { revision: settings.revision, patch: { chatroomEnabled: true, chatroomStyle: 'reddit' } });
        const title = `Quiet Bells ${device}`;
        const file = build(title);
        file.setup.chatroom = { enabled: false, style: 'newsroom', extraCards: [] };
        await importBuild(page, file);
        await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
        await openBuild(page, title, phone);
        await openTab(page, 'party', phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='sheet']`)).toBeVisible();
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='chatroom']`)).toHaveCount(0);
        await play(page, phone);
        await goToSetupStep(page, 'terms', phone);
        await expect(page.locator('#bk-setup-chatroom')).toBeHidden();
        await expect(terms(page)).toContainText('Chatroom: on, Reddit.');
        const room = await begin(page, phone);
        expect([room.enabled, room.style]).toEqual([true, 'reddit']);
        await expect(roomTab(page, phone)).toBeVisible();
    });

    test(`turning Chatroom on in Setup saves globally for ordinary campaigns on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const { page } = await open(app, phone);
        await beginCampaign(page, {
            phone, beforeBegin: async () => {
                await expect(terms(page)).not.toContainText('Chatroom');
                await goToSetupStep(page, 'rules', phone);
                await openSetupExtra(page, 'chatroom', phone);
                await expect(page.locator('#bk-setup-chatroom')).not.toBeChecked();
                await press(page, page.locator('#bk-setup-chatroom'), phone);
                await expect(terms(page)).toContainText('Chatroom: on, In-World. One more model call a turn.');
                await expect.poll(async () => (await api(page, 'GET', '/settings')).values.chatroomEnabled, { timeout: 15000 }).toBe(true);
            },
        });
        await expect(roomTab(page, phone)).toBeVisible();
    });
}
