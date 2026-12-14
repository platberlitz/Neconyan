/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';
const AMBER = '#e8a33d';
const TEAL = '#1aa39a';
const greeting = [
    'Kaveh threw up his hands. <font color="#888888">"The design is perfect!"</font>',
    'Haitham did not look up. <font color="#777777">"It is not."</font>',
    '[COLORS:Kaveh=#888888,Haitham=#777777]',
].join('\n\n');

async function createCard(account, data) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data });
    expect(created.ok(), await created.text()).toBe(true);
    return created.text();
}

async function openCard(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).not.toBe(undefined);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

async function startDialogueColors(page) {
    await page.evaluate(async extension => {
        const state = await import(`${extension}/state.js`);
        if (!state.runtimeState.ready) throw new Error('Dialogue Colors runtime did not start.');
        await state.runtimeState.ready;
        window.NeconyanExtensions.focusUnit('Dialogue Colors');
    }, extension);
    await expect(page.locator('#dc-ext')).toBeVisible();
}

const press = (locator, phone) => phone ? locator.tap() : locator.click();

async function openSection(locator, phone) {
    if (!await locator.evaluate(element => element.open)) await press(locator.locator(':scope > summary'), phone);
    await expect(locator).toHaveAttribute('open', '');
}

async function entries(page) {
    return page.evaluate(async extension => {
        const { characterColors } = await import(`${extension}/state.js`);
        return Object.fromEntries(Object.entries(characterColors).map(([key, entry]) => [key, {
            name: entry.name, baseColor: entry.baseColor, color: entry.color, aliases: entry.aliases || [],
        }]));
    }, extension);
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

async function editColor(page, key, hex, phone) {
    const row = page.locator(`#dc-char-list .dc-char[data-key="${key}"]`);
    await expect(row).toHaveCount(1);
    const field = row.locator('.dc-color-hex');
    if (!await field.isVisible()) await press(row.locator('.dc-more'), phone);
    await field.fill(hex);
    await field.press('Enter');
    await expect.poll(async () => (await entries(page))[key]?.baseColor).toBe(hex);
}

// The colour the server has saved for one entry of a card's own table.
async function savedCardColor(page, avatar, key) {
    return page.evaluate(async ({ extension, avatar, key }) => {
        const { getCardColorStorageKeys } = await import(`${extension}/storage-keys.js`);
        const context = window.SillyTavern.getContext();
        const response = await fetch('/api/settings/get', { method: 'POST', headers: context.getRequestHeaders(), body: '{}' });
        const settings = JSON.parse((await response.json()).settings);
        const colorData = settings.extension_settings?.['dialogue-colors']?.colorData || {};
        const [bucket] = getCardColorStorageKeys({ avatar });
        return colorData[bucket]?.colors?.[key]?.baseColor ?? null;
    }, { extension, avatar, key });
}

// Paints each colour on a cleared 1x1 canvas so color-mix() and oklab values compare as sRGB.
async function measureButton(page) {
    return page.evaluate(() => {
        const button = document.getElementById('dc-refresh-cast-colors');
        const style = window.getComputedStyle(button);
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const sample = color => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = '#000';
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const luminance = ([r, g, b]) => {
            const channel = value => {
                const c = value / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };
        const background = sample(style.backgroundColor);
        const text = sample(style.color);
        const [light, dark] = [luminance(background), luminance(text)].sort((a, b) => b - a);
        const rect = button.getBoundingClientRect();
        return {
            background,
            text,
            contrast: Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100,
            width: rect.width,
            height: rect.height,
            label: button.textContent.trim(),
            fitsLabel: button.scrollWidth <= button.clientWidth + 1,
        };
    });
}

async function setAccent(page, rgba) {
    await page.evaluate(rgba => {
        document.getElementById('sb-accent-primary-picker')
            .dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
    }, rgba);
    await page.waitForTimeout(600);
}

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
        const accents = [['calico', null], ['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)']];
        for (const [name, rgba] of accents) {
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
