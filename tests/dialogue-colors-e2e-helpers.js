/* global document, window */
import { expect } from '@playwright/test';

export const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';

export async function createCard(account, data) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data });
    expect(created.ok(), await created.text()).toBe(true);
    return created.text();
}

export async function startDialogueColors(page) {
    await page.evaluate(async extension => {
        const state = await import(`${extension}/state.js`);
        if (!state.runtimeState.ready) throw new Error('Dialogue Colors runtime did not start.');
        await state.runtimeState.ready;
        window.NeconyanExtensions.focusUnit('Dialogue Colors');
    }, extension);
    await expect(page.locator('#dc-ext')).toBeVisible();
}

export const press = (locator, phone) => phone ? locator.tap() : locator.click();

export async function openSection(locator, phone) {
    if (!await locator.evaluate(element => element.open)) await press(locator.locator(':scope > summary'), phone);
    await expect(locator).toHaveAttribute('open', '');
}

export async function entries(page) {
    return page.evaluate(async extension => {
        const { characterColors } = await import(`${extension}/state.js`);
        return Object.fromEntries(Object.entries(characterColors).map(([key, entry]) => [key, {
            name: entry.name, baseColor: entry.baseColor, color: entry.color, aliases: entry.aliases || [],
        }]));
    }, extension);
}

export async function editColor(page, key, hex, phone) {
    const row = page.locator(`#dc-char-list .dc-char[data-key="${key}"]`);
    await expect(row).toHaveCount(1);
    const field = row.locator('.dc-color-hex');
    if (!await field.isVisible()) await press(row.locator('.dc-more'), phone);
    await field.fill(hex);
    await field.press('Enter');
    await expect.poll(async () => (await entries(page))[key]?.baseColor).toBe(hex);
}

// The colour the server has saved for one entry of a colour table: a card's own table, or the
// open chat's (a group's) table when no avatar is given.
export async function savedColor(page, { avatar } = {}, key) {
    return page.evaluate(async ({ extension, avatar, key }) => {
        const { getCardColorStorageKeys } = await import(`${extension}/storage-keys.js`);
        const { getStorageKey } = await import(`${extension}/storage.js`);
        const context = window.SillyTavern.getContext();
        const response = await fetch('/api/settings/get', { method: 'POST', headers: context.getRequestHeaders(), body: '{}' });
        const settings = JSON.parse((await response.json()).settings);
        const colorData = settings.extension_settings?.['dialogue-colors']?.colorData || {};
        const storageKey = avatar ? getCardColorStorageKeys({ avatar })[0] : getStorageKey();
        return colorData[storageKey]?.colors?.[key]?.baseColor ?? null;
    }, { extension, avatar, key });
}

// Paints each colour on a cleared 1x1 canvas so color-mix() and oklab values compare as sRGB.
export async function measureButton(page) {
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
        const note = document.getElementById('dc-cast-note');
        return {
            background,
            text,
            contrast: Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100,
            width: rect.width,
            height: rect.height,
            label: button.innerText.trim(),
            note: note?.innerText.trim() ?? '',
            fitsLabel: button.scrollWidth <= button.clientWidth + 1,
        };
    });
}

export async function setAccent(page, rgba) {
    await page.evaluate(rgba => {
        document.getElementById('sb-accent-primary-picker')
            .dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
    }, rgba);
    await page.waitForTimeout(600);
}

export const ACCENTS = [['calico', null], ['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)']];
