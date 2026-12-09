/* global document, window */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, openAccount, openMode, playToEnd, press } from './boxes-and-kitties-e2e-helpers.js';

// A whole campaign leaves the Roleplay chat, its files, the settings revision and the persona alone.

async function chatHashes(dataRoot) {
    const base = path.join(dataRoot, 'default-user', 'chats');
    const hashes = {};
    const walk = async folder => {
        for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) await walk(full);
            else hashes[path.relative(base, full)] = createHash('sha256').update(await fs.readFile(full)).digest('hex');
        }
    };
    await walk(base);
    return hashes;
}

function chatSnapshot(page) {
    return page.locator('#chat > .mes').evaluateAll(messages => messages.map(message => ({
        id: message.getAttribute('mesid'),
        name: message.getAttribute('ch_name'),
        user: message.getAttribute('is_user'),
        text: message.querySelector('.mes_text')?.innerHTML ?? '',
    })));
}

async function savedSettings(dataRoot) {
    const settings = JSON.parse(await fs.readFile(path.join(dataRoot, 'default-user', 'settings.json'), 'utf8'));
    return { revision: settings._settingsRevision, avatar: settings.user_avatar };
}

test('a campaign leaves the Roleplay chat and the account settings untouched', async ({ app }) => {
    test.setTimeout(300000);
    const { account, page } = await openAccount(app);
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
        const now = new Date().toISOString();
        context.chat.splice(0, context.chat.length,
            { name: 'Durable Nova', is_user: false, is_system: false, send_date: now, mes: 'The lamps are lit.', extra: {} },
            { name: 'User', is_user: true, is_system: false, send_date: now, mes: 'Then we go down.', extra: {} },
            { name: 'Durable Nova', is_user: false, is_system: false, send_date: now, mes: 'Mind the third step.', extra: {} });
        await context.saveChat();
        await context.reloadCurrentChat();
        await window.NeconyanShell.activateMode('roleplay');
    }, account.avatar);
    await expect(page.locator('#chat > .mes')).toHaveCount(3);
    await page.waitForTimeout(2500);

    const chatBefore = await chatSnapshot(page);
    const filesBefore = await chatHashes(app.dataRoot);
    const settingsBefore = await savedSettings(app.dataRoot);
    expect(Object.keys(filesBefore).length).toBeGreaterThan(0);

    await openMode(page);
    const host = await page.evaluate(() => {
        const sheld = document.querySelector('#sheld');
        const root = document.querySelector('#bk-root');
        return {
            inert: sheld.inert,
            display: window.getComputedStyle(sheld).display,
            sibling: root.parentElement === document.body && sheld.parentElement === document.body,
            open: document.body.classList.contains('bk-open'),
            order: [...document.head.querySelectorAll('#bk-stylesheet, #bk-ui-vars, #custom-style')].map(node => node.id),
        };
    });
    expect(host).toEqual({ inert: true, display: 'none', sibling: true, open: true, order: ['bk-stylesheet', 'bk-ui-vars', 'custom-style'] });

    await beginCampaign(page, { tier: 'housecat', length: 'short' });
    await playToEnd(page);
    await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible();
    expect(await chatSnapshot(page)).toEqual(chatBefore);
    await expect(page.locator('#sheld')).toHaveJSProperty('inert', true);

    await press(page, page.locator(`${ROOT} .bk-ending .bk-back`));
    await press(page, page.locator(`${ROOT} .bk-hall .bk-close`));
    await expect(page.locator(ROOT)).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveClass(/\bbk-open\b/);
    await expect(page.locator('#sheld')).toHaveJSProperty('inert', false);
    await expect(page.locator('#chat > .mes')).toHaveCount(3);
    await expect(page.locator('#chat')).toBeVisible();
    expect(await chatSnapshot(page)).toEqual(chatBefore);

    await page.waitForTimeout(2500);
    expect(await chatHashes(app.dataRoot)).toEqual(filesBefore);
    expect(await savedSettings(app.dataRoot)).toEqual(settingsBefore);
});
