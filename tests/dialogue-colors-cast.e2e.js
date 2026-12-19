/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ACCENTS, createCard, editColor, entries, measureButton, openSection, press, savedColor, setAccent, startDialogueColors,
} from './dialogue-colors-e2e-helpers.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const AMBER = '#e8a33d';
const TEAL = '#1aa39a';
const greeting = [
    'Kaveh threw up his hands. <font color="#888888">"The design is perfect!"</font>',
    'Haitham did not look up. <font color="#777777">"It is not."</font>',
    '[COLORS:Kaveh=#888888,Haitham=#777777]',
].join('\n\n');

async function openCard(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).not.toBe(undefined);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

async function paint(page) {
    return page.evaluate(() => [...document.querySelectorAll('#chat .mes[mesid="0"] .mes_text font')].map(font => ({
        text: font.textContent, color: font.getAttribute('color'), style: font.getAttribute('style'),
    })));
}

async function expectQuotesPainted(page) {
    const colors = await entries(page);
    const quotes = await paint(page);
    expect(quotes.map(quote => quote.text)).toEqual(['"The design is perfect!"', '"It is not."']);
    expect(quotes[0].color).toBe(colors.kaveh.color);
    expect(quotes[1].color).toBe(colors.alhaitham.color);
    return colors;
}

const savedCardColor = (page, avatar, key) => savedColor(page, { avatar }, key);

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`a dual card takes its cast colours from the solo cards on ${viewport}`, async ({ app }) => {
        const account = await app.account({ phone, configureSettings(saved) {
            saved.power_user.reply_generation_location = 'browser';
            const dialogueColors = saved.extension_settings['dialogue-colors'] || {};
            saved.extension_settings['dialogue-colors'] = {
                ...dialogueColors,
                colorData: {
                    ...dialogueColors.colorData,
                    'dc_char_Kaveh.png': { colors: { kaveh: { name: 'Kaveh', color: AMBER, baseColor: AMBER } }, updatedAt: 1 },
                },
            };
        } });
        const kaveh = await createCard(account, { ch_name: 'Kaveh', first_mes: 'Hello.' });
        expect(kaveh).toBe('Kaveh.png');
        const alhaitham = await createCard(account, {
            ch_name: 'Alhaitham',
            first_mes: 'Hello.',
            extensions: JSON.stringify({ dialogueColors: { version: 10, settings: { colorSchemaVersion: 10 },
                colors: { alhaitham: { name: 'Alhaitham', color: TEAL, baseColor: TEAL } } } }),
        });
        const dual = await createCard(account, {
            ch_name: 'Kaveh & Alhaitham',
            first_mes: greeting,
            extensions: JSON.stringify({ neconyan_cast: { version: 1, members: [
                { name: 'Kaveh', avatar: kaveh },
                { name: 'Alhaitham', avatar: alhaitham, aliases: ['Haitham'] },
            ] } }),
        });

        const shot = name => `../screenshots/dialogue-cast-${viewport}-${name}.png`;
        const castRow = page => page.locator('#dc-cast-row');
        const RED = '#c0392b';
        const GOLD = '#f2c14e';

        // First sight: Kaveh's colour comes from his solo card's saved table, Alhaitham's
        // from the colours embedded in his solo card file, and 'Haitham' joins Alhaitham.
        let page = await account.open({ workspace: false });
        await startDialogueColors(page);
        await openCard(page, dual);
        await expect.poll(async () => (await entries(page)).alhaitham?.baseColor, { timeout: 15000 }).toBe(TEAL);
        let colors = await expectQuotesPainted(page);
        expect(colors.kaveh.baseColor).toBe(AMBER);
        expect(colors.alhaitham.aliases).toContain('Haitham');
        expect(colors.haitham).toBeUndefined();
        await openSection(page.locator('#dc-page-characters'), phone);
        await expect(castRow(page)).toBeVisible();
        await castRow(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('first-sight') });

        // An edit made on the dual card survives a reload.
        await editColor(page, 'kaveh', RED, phone);
        await expect.poll(() => savedCardColor(page, dual, 'kaveh')).toBe(RED);
        await page.close();
        page = await account.open({ workspace: false });
        await startDialogueColors(page);
        await openCard(page, dual);
        await page.waitForTimeout(1500);
        colors = await expectQuotesPainted(page);
        expect(colors.kaveh.baseColor).toBe(RED);
        expect(colors.alhaitham.baseColor).toBe(TEAL);

        // An ordinary card shows no refresh button. Recolour Kaveh on his solo card.
        await openCard(page, kaveh);
        await openSection(page.locator('#dc-page-characters'), phone);
        await expect(castRow(page)).toBeHidden();
        await page.locator('#dc-add-btn').scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('solo-card') });
        await editColor(page, 'kaveh', GOLD, phone);
        await expect.poll(() => savedCardColor(page, kaveh, 'kaveh')).toBe(GOLD);

        // Back on the dual card the user's own colour stays until they ask for a refresh.
        await openCard(page, dual);
        await page.waitForTimeout(1500);
        expect((await entries(page)).kaveh.baseColor).toBe(RED);
        await openSection(page.locator('#dc-page-characters'), phone);
        await expect(castRow(page)).toBeVisible();
        await press(page.locator('#dc-refresh-cast-colors'), phone);
        await expect(page.locator('#toast-container')).toContainText('Refreshed 2 cast colours.');
        await expect.poll(async () => (await entries(page)).kaveh.baseColor).toBe(GOLD);
        await expect.poll(async () => (await paint(page))[0]?.color).toBe((await entries(page)).kaveh.color);
        await expectQuotesPainted(page);
        await expect.poll(() => savedCardColor(page, dual, 'kaveh')).toBe(GOLD);
        await castRow(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('refreshed') });
        await page.evaluate(() => document.getElementById('toast-container')?.replaceChildren());

        // The button keeps a readable label on the default, a pale and a dark accent.
        for (const [name, rgba] of ACCENTS) {
            if (rgba) await setAccent(page, rgba);
            await castRow(page).scrollIntoViewIfNeeded();
            const measured = await measureButton(page);
            console.log(viewport, name, JSON.stringify(measured));
            expect(measured.label).toBe('Refresh cast colours');
            expect(measured.fitsLabel).toBe(true);
            expect(measured.contrast).toBeGreaterThanOrEqual(4.5);
            await castRow(page).screenshot({ path: shot(`button-${name}`) });
        }
        await press(page.locator('.sb-shell-close:visible').first(), phone);
        await expect(castRow(page)).toBeHidden();
        await page.locator('#chat .mes[mesid="0"]').screenshot({ path: shot('chat') });
    });
}
