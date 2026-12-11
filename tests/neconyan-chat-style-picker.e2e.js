/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

test.describe.configure({ mode: 'serial' });
test.setTimeout(120000);

async function prepare(page) {
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const data = await response.json();
        const settings = typeof data.settings === 'string' ? JSON.parse(data.settings) : {};
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
        return route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
}

async function openPicker(page) {
    await page.waitForFunction(() => document.querySelectorAll('.nn-chat-style-card').length === 13);
    await page.locator('#neconyan-home-skeleton').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    if (!await page.locator('#nn-chat-style-gallery').isVisible()) {
        await page.locator('#sb-avatar-chat-styles-drawer > .inline-drawer-header').click();
    }
}

// These cases share the preview account, so a case that walks every Shell Style must put the
// baseline back or later suites inherit its control styling (Sunken Reef's pill shadows, for one).
async function restoreBaselineShell(page) {
    // This is account cleanup: wait for the acknowledged write rather than an
    // incidental debounce, which later shell changes can replace or cancel.
    expect(await page.evaluate(async () => {
        window.NeconyanShell.applyTheme('calico');
        const core = await import('/script.js');
        return core.saveSettings(0, { returnResult: true });
    })).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-sb-theme', 'calico');
}

const card = (page, value) => page.locator(`.nn-chat-style-card[data-chat-style="${value}"]`);
const classes = ['flatchat', 'bubblechat', 'documentstyle', 'echostyle', 'whisperstyle', 'hushstyle', 'ripplestyle', 'tidestyle', 'nnchat-messenger', 'nnchat-notebook', 'nnchat-script', 'nnchat-compact', 'nnchat-storybook'];

async function withPicker(browser, width, check) {
    const phone = width < 768;
    const context = await browser.newContext({ ...(phone ? IPHONE_SAFARI_CONTEXT : {}), viewport: { width, height: phone ? 852 : 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    try {
        if (phone) await installIPhoneSafari(context);
        const page = await context.newPage();
        await prepare(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await openPicker(page);
        if (phone) await applyIOSOnlyCss(page);
        await check(page);
    } finally {
        await context.close();
    }
}

for (const width of [393, 1280, 320]) {
    test(`chat previews select and synchronise at ${width}px`, async ({ browser }) => {
        await withPicker(browser, width, async page => {
            await expect(page.locator('#chat_display')).toBeHidden();
            await expect(page.locator('.nn-chat-style-card')).toHaveCount(await page.locator('#chat_display option').count());
            const grid = page.locator('.nn-chat-style-grid');
            expect(await grid.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
            for (let value = 0; value < classes.length; value++) {
                const button = card(page, value);
                expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
                await button.click();
                await expect(button).toHaveAttribute('aria-pressed', 'true');
                await expect(page.locator('#chat_display')).toHaveValue(String(value));
                await expect(page.locator('body')).toHaveClass(new RegExp(`\\b${classes[value]}\\b`));
                await expect(page.locator('.nn-chat-style-card[aria-pressed="true"]')).toHaveCount(1);
            }
        });
    });

    test(`chat previews support keyboard navigation and persist at ${width}px`, async ({ browser }) => {
        await withPicker(browser, width, async page => {
            const grid = page.locator('.nn-chat-style-grid');
            await card(page, 0).focus();
            await page.keyboard.press('ArrowRight');
            await expect(card(page, 1)).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(card(page, 1)).toHaveAttribute('aria-pressed', 'true');
            await expect(card(page, 1)).toBeFocused();
            const columns = await grid.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
            await page.keyboard.press('ArrowDown');
            await expect(card(page, 1 + columns)).toBeFocused();
            await page.keyboard.press('End');
            await expect(card(page, 12)).toBeFocused();
            await page.keyboard.press('Home');
            await expect(card(page, 0)).toBeFocused();
            await expect(page.locator('.nn-chat-style-card[tabindex="0"]')).toHaveCount(1);
            // Extensions and the shell still use this original control.
            await page.locator('#chat_display').selectOption('8', { force: true });
            await expect(card(page, 8)).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('.nn-chat-style-current strong')).toHaveText('Messenger');
            await expect.poll(() => page.evaluate(async () => {
                const { getRequestHeaders } = await import('/script.js');
                const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
                return JSON.parse((await response.json()).settings).power_user.chat_display;
            })).toBe(8);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await openPicker(page);
            await expect(card(page, 8)).toHaveAttribute('aria-pressed', 'true');
            await expect(card(page, 8)).toHaveAttribute('tabindex', '0');
        });
    });
}

test('preview labels and selected mark retain contrast with light and dark accents', async ({ page }) => {
    await prepare(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openPicker(page);
    await card(page, 0).click();
    for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
        await page.locator('#themes').selectOption(theme, { force: true });
        for (const accent of [null, 'rgba(220, 245, 230, 1)', 'rgba(65, 20, 100, 1)']) {
            if (accent) {
                await page.evaluate(rgba => {
                    for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
                        document.getElementById(id).dispatchEvent(new CustomEvent('change', { detail: { rgba }, bubbles: true }));
                    }
                }, accent);
            }
            const ratios = await card(page, 0).evaluate(async button => {
                const { contrastRatio } = await import('/scripts/theme-contrast.js');
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d');
                const colour = value => { context.fillStyle = value; return context.fillStyle; };
                const style = getComputedStyle(button);
                const check = getComputedStyle(button.querySelector('.nn-chat-style-check'));
                return {
                    label: contrastRatio(colour(style.color), colour(style.backgroundColor)),
                    check: contrastRatio(colour(check.color), colour(check.backgroundColor)),
                };
            });
            expect(ratios.label, `${theme}, ${accent}: label`).toBeGreaterThanOrEqual(4.5);
            expect(ratios.check, `${theme}, ${accent}: selected mark`).toBeGreaterThanOrEqual(4.5);
        }
    }
});

for (const width of [393, 1280]) {
    test(`style preview cards keep their shape across shells at ${width}px`, async ({ browser }) => {
        test.setTimeout(480000);
        const context = await browser.newContext({ viewport: { width, height: width < 768 ? 852 : 900 }, hasTouch: width < 768, serviceWorkers: 'block', reducedMotion: 'reduce' });
        const page = await context.newPage();
        await prepare(page);
        try {
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await openPicker(page);
            const shellDrawer = page.locator('#sb-shell-style-drawer');
            if (!await shellDrawer.locator('.sb-theme-option-row').isVisible()) {
                await shellDrawer.locator(':scope > .inline-drawer-header').click();
            }
            const options = shellDrawer.locator('[data-sb-theme-option]');
            const themes = await options.evaluateAll(buttons => buttons.map(button => button.dataset.sbThemeOption));
            expect(themes).toHaveLength(12);
            for (const theme of themes) {
                const option = shellDrawer.locator(`[data-sb-theme-option="${theme}"]`);
                await option.click();
                await expect(option).toHaveAttribute('aria-pressed', 'true');
                await expect(page.locator('html')).toHaveAttribute('data-sb-theme', theme);
                if (theme !== 'calico') {
                    await page.waitForFunction(id => Boolean(document.querySelector(`link[data-sb-shell-style="${id}"]`)?.sheet), theme);
                }
                for (const compact of ['false', 'true']) {
                    await page.evaluate(value => { document.documentElement.dataset.sbCompactMode = value; }, compact);
                    const geometry = await page.evaluate(() => {
                        const cards = [...document.querySelectorAll('.nn-chat-style-card, .nn-ui-theme-card, #sb-shell-style-drawer .sb-theme-option')];
                        const grid = document.querySelector('#sb-shell-style-drawer .sb-theme-option-row');
                        return {
                            radii: cards.map(button => parseFloat(getComputedStyle(button).borderTopLeftRadius)),
                            overflow: grid.scrollWidth > grid.clientWidth,
                            columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
                            previews: [...grid.querySelectorAll('.sb-shell-style-preview')].map(preview => {
                                const body = preview.querySelector('.sb-shell-preview-body');
                                const dock = preview.querySelector('.sb-shell-preview-dock').getBoundingClientRect();
                                const rows = [...preview.querySelectorAll('.sb-shell-preview-message')];
                                return {
                                    hidden: preview.getAttribute('aria-hidden'),
                                    rows: rows.length,
                                    avatars: preview.querySelectorAll('.sb-shell-preview-avatar').length,
                                    fits: body.scrollHeight <= body.clientHeight,
                                    separated: rows.at(-1)?.getBoundingClientRect().bottom <= dock.top,
                                };
                            }),
                        };
                    });
                    expect(geometry.radii.every(radius => radius <= 14), `${theme}, compact ${compact}: card corners`).toBe(true);
                    expect(geometry.overflow, `${theme}: horizontal overflow`).toBe(false);
                    expect(geometry.columns).toBeGreaterThanOrEqual(2);
                    for (const preview of geometry.previews) {
                        expect(preview).toEqual({ hidden: 'true', rows: 2, avatars: 2, fits: true, separated: true });
                    }
                }
            }
        } finally {
            try {
                await restoreBaselineShell(page);
            } finally {
                await context.close();
            }
        }
    });
}

for (const width of [393, 1280]) {
    test(`Avatar & Chat Styles rows line up on the left at ${width}px`, async ({ browser }) => {
        const phone = width < 768;
        const context = await browser.newContext({ ...(phone ? IPHONE_SAFARI_CONTEXT : {}), viewport: { width, height: phone ? 852 : 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
        if (phone) await installIPhoneSafari(context);
        const page = await context.newPage();
        await prepare(page);
        try {
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await openPicker(page);
            if (phone) await applyIOSOnlyCss(page);
            await expect(page.locator('#nn-chat-style-gallery')).toBeVisible();
            const edges = await page.locator('#sb-avatar-chat-styles-drawer [name="AvatarAndChatDisplay"]').evaluate(column => {
                const start = Math.round(column.getBoundingClientRect().left);
                return {
                    start,
                    width: Math.round(column.getBoundingClientRect().width),
                    galleryWidth: Math.round(document.querySelector('#nn-chat-style-gallery').getBoundingClientRect().width),
                    rows: [...column.children].filter(child => child.getClientRects().length).map(child => ({
                        row: (child.id || child.textContent.trim()).slice(0, 40),
                        offset: Math.round(child.getBoundingClientRect().left) - start,
                    })),
                };
            });
            expect(edges.rows.length).toBeGreaterThan(5);
            for (const { row, offset } of edges.rows) expect(offset, row).toBe(0);
            expect(edges.galleryWidth).toBe(edges.width);
        } finally {
            await context.close();
        }
    });
}
