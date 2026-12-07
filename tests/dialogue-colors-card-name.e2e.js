/* global window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';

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
    // No model is connected in this test, so the composer stays hidden; wait for the chat instead.
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).not.toBe(undefined);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

const press = (page, locator, phone) => phone ? locator.tap() : locator.click();

// The drawer shows each page as a fold-out section; only fullscreen has tabs.
async function openSection(page, locator, phone) {
    if (!await locator.evaluate(element => element.open)) await press(page, locator.locator(':scope > summary'), phone);
    await expect(locator).toHaveAttribute('open', '');
}

async function rows(page) {
    return page.evaluate(async extension => {
        const { characterColors } = await import(`${extension}/state.js`);
        return Object.values(characterColors).map(entry => ({ name: entry.name, keep: entry.keep === true })).sort((a, b) => a.name.localeCompare(b.name));
    }, extension);
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`Add current card lists a card under its {{char}} name on ${viewport}`, async ({ app }) => {
        const account = await app.account({ phone, configureSettings(saved) {
            saved.power_user.reply_generation_location = 'browser';
        } });
        const songbird = await createCard(account, { ch_name: 'The Songbird', ch_nickname: 'Mira', first_mes: '"Hello," said the bird.' });
        const rook = await createCard(account, { ch_name: 'Rook', ch_nickname: 'Nyra', first_mes: '"Hello," said the rook.' });
        const page = await account.open({ workspace: false });
        await page.evaluate(async extension => {
            const state = await import(`${extension}/state.js`);
            if (!state.runtimeState.ready) throw new Error('Dialogue Colors runtime did not start.');
            await state.runtimeState.ready;
            window.NeconyanExtensions.focusUnit('Dialogue Colors');
        }, extension);

        // A card with a Display name and a {{char}} name goes in under the {{char}} name, which is
        // also the name its chat messages carry, and the row is Kept by the default setting.
        await openCard(page, songbird);
        expect(await page.evaluate(() => window.SillyTavern.getContext().name2)).toBe('Mira');
        await expect(page.locator('#chat .mes[mesid="0"] .name_text')).toContainText('Mira');
        await openSection(page, page.locator('#dc-page-characters'), phone);
        await openSection(page, page.locator('.dc-advanced-add'), phone);
        await press(page, page.locator('#dc-card'), phone);
        await expect.poll(() => rows(page)).toEqual([{ name: 'Mira', keep: true }]);
        await expect(page.locator('#dc-char-list .dc-char')).toHaveCount(1);
        await expect(page.locator('.dc-char[data-key="mira"] .dc-keep')).toHaveAttribute('aria-pressed', 'true');

        // Pressing again changes nothing.
        await press(page, page.locator('#dc-card'), phone);
        await expect(page.locator('#dc-char-list .dc-char')).toHaveCount(1);
        expect(await rows(page)).toEqual([{ name: 'Mira', keep: true }]);

        await page.locator('.dc-char[data-key="mira"]').scrollIntoViewIfNeeded();
        // The confirmation toast covers the panel title on phones; keep it out of the picture.
        await page.evaluate(() => { window.document.getElementById('toast-container').style.display = 'none'; });
        await page.screenshot({ path: `../screenshots/dialogue-card-name-${viewport}-after.png` });

        // With Keep the card's character switched off, the new row is not Kept. The switch is
        // used as a user would, because the extension reloads its settings from the server after saving.
        await openSection(page, page.locator('#dc-page-automation'), phone);
        const keepCard = page.locator('#dc-keep-card-character');
        await expect(keepCard).toBeChecked();
        await press(page, keepCard, phone);
        await expect(keepCard).not.toBeChecked();
        await expect.poll(() => page.evaluate(async extension => (await import(`${extension}/state.js`)).settings.keepCardCharacter, extension), { timeout: 10000 }).toBe(false);
        // Colours are stored per card by default, so each card opens with its own table. That of the
        // next card loads asynchronously after the chat changes, so wait for it before pressing.
        await openCard(page, rook);
        await expect.poll(() => rows(page), { timeout: 15000 }).toEqual([]);
        await openSection(page, page.locator('#dc-page-characters'), phone);
        await openSection(page, page.locator('.dc-advanced-add'), phone);
        await press(page, page.locator('#dc-card'), phone);
        await expect.poll(() => rows(page)).toEqual([{ name: 'Nyra', keep: false }]);
        await expect(page.locator('.dc-char[data-key="nyra"] .dc-keep')).toHaveAttribute('aria-pressed', 'false');

        // A card without a {{char}} name still goes in under its Display name.
        await openCard(page, account.avatar);
        await expect.poll(() => rows(page), { timeout: 15000 }).toEqual([]);
        await openSection(page, page.locator('#dc-page-characters'), phone);
        await openSection(page, page.locator('.dc-advanced-add'), phone);
        await press(page, page.locator('#dc-card'), phone);
        await expect.poll(() => rows(page)).toEqual([{ name: 'Durable Nova', keep: false }]);

        // The first card's row stays in that card's table, still Kept.
        await openCard(page, songbird);
        await expect.poll(() => rows(page), { timeout: 15000 }).toEqual([{ name: 'Mira', keep: true }]);
        await openSection(page, page.locator('#dc-page-characters'), phone);
        await expect(page.locator('.dc-char[data-key="mira"] .dc-keep')).toHaveAttribute('aria-pressed', 'true');
    });
}
