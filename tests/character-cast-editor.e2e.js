/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(300000);

const press = (locator, phone) => phone ? locator.tap() : locator.click();

async function createCard(account, data) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data });
    expect(created.ok(), await created.text()).toBe(true);
    return created.text();
}

async function savedCast(account, avatar) {
    const response = await account.context.request.post('/api/characters/get', { headers: account.headers, data: { avatar_url: avatar } });
    expect(response.ok()).toBe(true);
    return (await response.json()).data?.extensions?.neconyan_cast ?? null;
}

async function openEditor(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        window.NeconyanShell.openTab('characters', 'editor');
    }, avatar);
    await expect(page.locator('#character_cast_div .nn-cast')).toBeVisible();
}

const names = cast => cast.locator('.nn-cast-name').evaluateAll(inputs => inputs.map(input => input.value));
const states = cast => cast.locator('.nn-cast-member').evaluateAll(rows => rows.map(row => row.dataset.castState));

async function memberMenu(cast, index, item, phone) {
    await press(cast.locator('.nn-cast-member').nth(index).locator('.nn-cast-avatar'), phone);
    const menu = cast.locator('.nn-cast-menu');
    await expect(menu).toBeVisible();
    await press(menu.locator('.nn-cast-menu-item', { hasText: item }), phone);
}

async function typeInto(input, value) {
    await input.fill(value);
    await input.press('Enter');
}

// Paints each colour on a cleared 1x1 canvas so color-mix() and oklab values compare as sRGB.
async function measureButton(page, selector) {
    return page.evaluate(selector => {
        const button = document.querySelector(selector);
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
        const [light, dark] = [luminance(sample(style.backgroundColor)), luminance(sample(style.color))].sort((a, b) => b - a);
        const rect = button.getBoundingClientRect();
        return {
            contrast: Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100,
            width: rect.width,
            height: rect.height,
            label: button.textContent.trim(),
            fitsLabel: button.scrollWidth <= button.clientWidth + 1,
        };
    }, selector);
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

    test(`the Cast editor works in the Classic Editor and Catelier on ${viewport}`, async ({ app }) => {
        const account = await app.account({ phone, configureSettings(saved) {
            saved.power_user.reply_generation_location = 'browser';
        } });
        const kaveh = await createCard(account, { ch_name: 'Kaveh', first_mes: 'Hello.' });
        await createCard(account, { ch_name: 'Alhaitham', first_mes: 'Hello.' });
        await createCard(account, { ch_name: 'Tighnari', first_mes: 'Hello.' });
        const dual = await createCard(account, { ch_name: 'Kaveh & Alhaitham', first_mes: 'Hello.' });
        const lost = await createCard(account, {
            ch_name: 'Nahida and Friends',
            first_mes: 'Hello.',
            extensions: JSON.stringify({ neconyan_cast: { version: 1, members: [{ name: 'Nahida', avatar: 'Nahida.png' }] } }),
        });
        const shot = name => `../screenshots/cast-${viewport}-${name}.png`;

        let page = await account.open({ workspace: false });
        await openEditor(page, dual);
        let cast = page.locator('#character_cast_div .nn-cast');

        // Empty state: the name suggests a cast, and both buttons keep a full tap target.
        await expect(cast.locator('.nn-cast-suggest')).toContainText('Kaveh, Alhaitham');
        await expect(cast.locator('.nn-cast-member')).toHaveCount(0);
        // Opening a card can draw the section twice, so measure the buttons on screen now.
        for (const selector of ['.nn-cast-setup', '.nn-cast-add']) {
            await expect.poll(async () => (await cast.locator(selector).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
        await cast.locator('.nn-cast-foot').evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: shot('empty') });

        // Set up cast fills the names; both match solo cards by name until linked.
        await press(cast.locator('.nn-cast-setup'), phone);
        await expect(cast.locator('.nn-cast-member')).toHaveCount(2);
        expect(await names(cast)).toEqual(['Kaveh', 'Alhaitham']);
        expect(await states(cast)).toEqual(['matched', 'matched']);
        await expect(cast.locator('.nn-cast-badge', { hasText: 'Matched by name' })).toHaveCount(2);
        for (const selector of ['.nn-cast-avatar', '.nn-cast-name', '.nn-cast-remove']) {
            const box = await cast.locator(selector).first().boundingBox();
            expect(box.height).toBeGreaterThanOrEqual(44);
        }
        await expect(cast.locator('.nn-cast-name').nth(1)).toHaveAttribute('placeholder', 'Name for {{char2}}');
        await typeInto(cast.locator('.nn-cast-aliases').nth(1), 'Haitham, Scribe');

        // Link Kaveh through the picker; the picker never offers the card being edited.
        await memberMenu(cast, 0, 'Link solo card', phone);
        const picker = cast.locator('.nn-cast-picker');
        await expect(picker).toBeVisible();
        const search = picker.locator('.nn-cast-picker-search');
        await search.fill('nobody here');
        await expect(picker).toContainText('No matching characters');
        await expect(picker.locator('.nn-cast-link')).toBeDisabled();
        await search.fill('kav');
        const options = picker.locator('.nn-cast-picker-option');
        await expect(options).toHaveCount(1);
        // The solo card the name already matches is picked for you.
        await expect(options.first()).toHaveAttribute('data-cast-avatar', kaveh);
        await expect(options.first()).toHaveAttribute('aria-selected', 'true');
        await press(options.first(), phone);
        await expect(picker.locator('.nn-cast-link')).toBeEnabled();
        await page.screenshot({ path: shot('picker') });

        // The accent-filled Link button stays readable on the default, a pale and a dark accent.
        const accents = [['calico', null], ['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)']];
        await expect(page.locator('#sb-accent-primary-picker')).toHaveAttribute('color', /\S/);
        const originalAccent = await page.locator('#sb-accent-primary-picker').evaluate(node => node.getAttribute('color'));
        for (const [name, rgba] of accents) {
            if (rgba) await setAccent(page, rgba);
            await picker.scrollIntoViewIfNeeded();
            const measured = await measureButton(page, '#character_cast_div .nn-cast-link');
            console.log(viewport, name, JSON.stringify(measured));
            expect(measured.label).toBe('Link');
            expect(measured.fitsLabel).toBe(true);
            expect(measured.height).toBeGreaterThanOrEqual(44);
            expect(measured.contrast).toBeGreaterThanOrEqual(4.5);
            await cast.screenshot({ path: shot(`accent-${name}`) });
        }
        await setAccent(page, originalAccent);
        await press(picker.locator('.nn-cast-link'), phone);
        await expect(picker).toHaveCount(0);
        expect(await states(cast)).toEqual(['linked', 'matched']);
        await expect(cast.locator('.nn-cast-member').first().locator('img.nn-cast-avatar-img')).toHaveCount(1);

        // Reorder, and flag a repeated name.
        await memberMenu(cast, 1, 'Move up', phone);
        expect(await names(cast)).toEqual(['Alhaitham', 'Kaveh']);
        await press(cast.locator('.nn-cast-add'), phone);
        await typeInto(cast.locator('.nn-cast-name').nth(2), 'Kaveh');
        await expect(cast.locator('.nn-cast-member').nth(2).locator('.nn-cast-duplicate')).toHaveText('Same name as {{char2}}');

        // Eight is the most a card can hold.
        for (let index = 3; index < 8; index++) {
            await press(cast.locator('.nn-cast-add'), phone);
            await typeInto(cast.locator('.nn-cast-name').nth(index), `Guest ${index + 1}`);
        }
        await expect(cast.locator('.nn-cast-member')).toHaveCount(8);
        await expect(cast.locator('.nn-cast-add')).toBeDisabled();
        await expect(cast.locator('.nn-cast-limit')).toHaveText('Up to 8 characters');
        await cast.locator('.nn-cast-foot').evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: shot('full') });
        while (await cast.locator('.nn-cast-member').count() > 2) {
            await press(cast.locator('.nn-cast-remove').last(), phone);
        }
        await expect(cast.locator('.nn-cast-add')).toBeEnabled();

        await expect.poll(() => savedCast(account, dual)).toEqual({ version: 1, members: [
            { name: 'Alhaitham', avatar: null, aliases: ['Haitham', 'Scribe'] },
            { name: 'Kaveh', avatar: kaveh },
        ] });
        await page.locator('#character_cast_div').scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('linked') });

        // The cast survives a reload.
        await page.close();
        page = await account.open({ workspace: false });
        await openEditor(page, dual);
        cast = page.locator('#character_cast_div .nn-cast');
        await expect(cast.locator('.nn-cast-member')).toHaveCount(2);
        expect(await names(cast)).toEqual(['Alhaitham', 'Kaveh']);
        expect(await states(cast)).toEqual(['matched', 'linked']);
        await expect(cast.locator('.nn-cast-aliases').first()).toHaveValue('Haitham, Scribe');

        // A link to a deleted solo card says so and offers Relink and Unlink.
        await openEditor(page, lost);
        await expect(cast.locator('.nn-cast-badge', { hasText: 'Solo card not found' })).toBeVisible();
        await expect(cast.locator('.nn-cast-relink')).toHaveText('Relink');
        await page.locator('#character_cast_div').scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('missing') });
        await press(cast.locator('.nn-cast-unlink'), phone);
        expect(await states(cast)).toEqual(['none']);
        await expect.poll(() => savedCast(account, lost)).toEqual({ version: 1, members: [{ name: 'Nahida', avatar: null }] });

        // A new card is created with its cast.
        await page.evaluate(() => window.NeconyanShell.openTab('characters', 'characters'));
        await press(page.locator('#rm_button_create'), phone);
        await page.locator('#character_name_pole').fill('Cyno & Tighnari');
        await expect(cast.locator('.nn-cast-suggest')).toContainText('Cyno, Tighnari');
        await press(cast.locator('.nn-cast-setup'), phone);
        await typeInto(cast.locator('.nn-cast-aliases').first(), 'General Mahamatra');
        expect(await states(cast)).toEqual(['none', 'matched']);
        const created = page.waitForResponse(response => response.url().endsWith('/api/characters/create') && response.request().method() === 'POST');
        await press(page.locator('#create_button_label'), phone);
        const newAvatar = await (await created).text();
        expect(await savedCast(account, newAvatar)).toEqual({ version: 1, members: [
            { name: 'Cyno', avatar: null, aliases: ['General Mahamatra'] },
            { name: 'Tighnari', avatar: null },
        ] });

        // Catelier shows the same cast under Identity and feeds the macro preview live.
        await openEditor(page, dual);
        await press(page.locator('#sb_character_open_creator'), phone);
        const panel = page.locator('#sb_character_creator_panel');
        await expect(panel.locator('.creator-sections')).toBeVisible({ timeout: 30000 });
        await press(panel.locator('.creator-section-tab', { hasText: /^Identity$/ }), phone);
        const studio = panel.locator('.creator-cast .nn-cast');
        await expect(studio.locator('.nn-cast-member')).toHaveCount(2);
        expect(await names(studio)).toEqual(['Alhaitham', 'Kaveh']);
        await press(studio.locator('.nn-cast-add'), phone);
        await studio.locator('.nn-cast-name').nth(2).fill('Tighnari');
        await expect(studio.locator('.nn-cast-member').nth(2)).toHaveAttribute('data-cast-state', 'matched');
        await memberMenu(studio, 2, 'Move up', phone);
        expect(await names(studio)).toEqual(['Alhaitham', 'Tighnari', 'Kaveh']);
        await panel.locator('.creator-cast').scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('catelier-identity') });

        await press(panel.locator('.creator-section-tab', { hasText: /^Macros & pronouns$/ }), phone);
        await expect(panel.locator('.creator-chip-strip').nth(1)).toContainText('{{char3}}');
        const textarea = panel.locator('textarea').first();
        await textarea.fill('{{char1}} / {{char2}} / {{char3}} / {{cast}} / {{castCount}}');
        await press(panel.getByRole('button', { name: 'Preview built-in macros' }), phone);
        await expect(panel.locator('pre.creator-preview')).toContainText('Alhaitham / Tighnari / Kaveh / Alhaitham, Tighnari and Kaveh / 3');
        await panel.locator('pre.creator-preview').scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('catelier-macros') });
    });
}
