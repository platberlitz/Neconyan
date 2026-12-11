/* global document, window */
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
        if (typeof data.settings !== 'string') return route.fulfill({ response, json: data });
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
        return route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
}

async function openPicker(page) {
    await page.waitForFunction(() => document.querySelectorAll('.nn-ui-theme-card').length > 0);
    await page.locator('#neconyan-home-skeleton').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    if (!await page.locator('#nn-ui-theme-gallery').isVisible()) await page.locator('#AppearanceSection > .inline-drawer-header').click();
}

const card = (page, name) => page.locator('.nn-ui-theme-card').filter({ has: page.getByText(name, { exact: true }) });

for (const width of [393, 1280, 320]) {
    test(`palette gallery fits and selects at ${width}px`, async ({ browser }) => {
        const phone = width < 768;
        const context = await browser.newContext({ ...(phone ? IPHONE_SAFARI_CONTEXT : {}), viewport: { width, height: phone ? 852 : 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
        if (phone) await installIPhoneSafari(context);
        const page = await context.newPage();
        await prepare(page);
        try {
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await openPicker(page);
            if (phone) await applyIOSOnlyCss(page);
            await expect(page.locator('#themes')).toBeHidden();
            const gallery = page.locator('#nn-ui-theme-gallery');
            const search = gallery.getByRole('searchbox');
            const total = await page.locator('#themes option').count();
            await expect(page.locator('.nn-ui-theme-card')).toHaveCount(total);
            expect(await gallery.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
            expect((await card(page, 'Neconyan Calico Dark').boundingBox()).height).toBeGreaterThanOrEqual(44);
            await search.fill('calico');
            await gallery.locator('[data-tone="light"]').click();
            await expect(page.locator('.nn-ui-theme-card:visible')).toHaveCount(1);
            await card(page, 'Neconyan Calico').click();
            await expect(page.locator('#themes')).toHaveValue('Neconyan Calico');
            await expect(card(page, 'Neconyan Calico')).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('html')).toHaveAttribute('data-neconyan-ui-theme', 'neconyan-calico');
            await search.fill('no such theme exists');
            await expect(gallery.getByText('No themes match that search.')).toBeVisible();
            await gallery.getByRole('button', { name: 'Clear filters' }).click();
            await expect(search).toBeFocused();
            await card(page, 'Neconyan Calico Dark').focus();
            await page.keyboard.press('ArrowRight');
            await expect(card(page, 'Neconyan Calico')).toBeFocused();
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('Enter');
            await expect(card(page, 'Neconyan Calico Dark')).toBeFocused();
            await expect(card(page, 'Neconyan Calico Dark')).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('.nn-ui-theme-card[tabindex="0"]')).toHaveCount(1);
            // The old control remains available to extensions and slash-command paths.
            await page.locator('#themes').selectOption('AMOLED Black', { force: true });
            await expect(card(page, 'AMOLED Black')).toHaveAttribute('aria-pressed', 'true');
            await card(page, 'Neconyan Calico Dark').click();
            await expect.poll(() => page.evaluate(async () => {
                const { getRequestHeaders } = await import('/script.js');
                const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
                return JSON.parse((await response.json()).settings).power_user.theme;
            })).toBe('Neconyan Calico Dark');
            await page.reload({ waitUntil: 'domcontentloaded' });
            await openPicker(page);
            await expect(card(page, 'Neconyan Calico Dark')).toHaveAttribute('aria-pressed', 'true');
        } finally {
            await context.close();
        }
    });
}

for (const width of [393, 1280]) {
    test(`tone filters keep the Settings viewport in place at ${width}px`, async ({ browser }) => {
        const phone = width === 393;
        const context = await browser.newContext({ ...(phone ? IPHONE_SAFARI_CONTEXT : {}), viewport: { width, height: phone ? 852 : 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
        if (phone) await installIPhoneSafari(context, { standalone: true });
        const page = await context.newPage();
        try {
            await prepare(page);
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await openPicker(page);
            if (phone) await applyIOSOnlyCss(page);
            const gallery = page.locator('#nn-ui-theme-gallery');
            const grid = gallery.locator('.nn-ui-theme-grid');
            const filters = gallery.locator('.nn-ui-theme-filters');
            const all = filters.getByRole('button', { name: 'All' });
            const dark = filters.getByRole('button', { name: 'Dark' });
            const light = filters.getByRole('button', { name: 'Light' });
            await filters.scrollIntoViewIfNeeded();
            await expect(all).toHaveAttribute('aria-pressed', 'true');
            const allCount = await grid.locator('.nn-ui-theme-card:visible').count();

            // Model a late Settings layout update in a browser without native scroll anchoring.
            await page.addStyleTag({ content: '.sb-shell-panel-scroller { overflow-anchor: none; }' });
            const before = await filters.evaluate(row => {
                const scroller = row.closest('.sb-shell-panel-scroller');
                scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 240;
                row.addEventListener('click', () => {
                    window.requestAnimationFrame(() => {
                        const spacer = document.createElement('div');
                        spacer.style.height = '220px';
                        row.before(spacer);
                        // Sample after this frame renders, not after a later frame can fix it.
                        const channel = new window.MessageChannel();
                        channel.port1.onmessage = () => {
                            row.dataset.firstPaintedTop = String(row.getBoundingClientRect().top);
                            channel.port1.close();
                            channel.port2.close();
                        };
                        channel.port2.postMessage(null);
                    });
                }, { once: true });
                return { top: row.getBoundingClientRect().top, pageY: window.scrollY };
            });
            await grid.evaluate(element => { element.scrollTop = element.scrollHeight; });
            expect(await grid.evaluate(element => element.scrollTop)).toBeGreaterThan(320);
            const box = await dark.boundingBox();
            const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
            if (phone) await page.touchscreen.tap(x, y);
            else await page.mouse.click(x, y);
            await expect(dark).toHaveAttribute('aria-pressed', 'true');
            await expect(filters).toHaveAttribute('data-first-painted-top', /\S/);
            const firstPaintedTop = Number(await filters.getAttribute('data-first-painted-top'));
            expect(Math.abs(firstPaintedTop - before.top)).toBeLessThan(2);
            const after = await filters.evaluate(row => new Promise(resolve => {
                window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve({ top: row.getBoundingClientRect().top, pageY: window.scrollY })));
            }));
            expect(Math.abs(after.top - before.top)).toBeLessThan(2);
            expect(after.pageY).toBe(before.pageY);
            expect(await grid.evaluate(element => element.scrollTop)).toBe(0);

            const darkCount = await grid.locator('.nn-ui-theme-card:visible').count();
            expect(darkCount).toBeGreaterThan(0);
            expect(darkCount).toBeLessThan(allCount);
            await light.press('Enter');
            await expect(light).toBeFocused();
            await expect(light).toHaveAttribute('aria-pressed', 'true');
            await expect(grid.locator('.nn-ui-theme-card:visible')).toHaveCount(allCount - darkCount);
            await all.press('Space');
            await expect(all).toBeFocused();
            await expect(all).toHaveAttribute('aria-pressed', 'true');
            await expect(grid.locator('.nn-ui-theme-card:visible')).toHaveCount(allCount);
        } finally {
            await context.close();
        }
    });
}

test('picking a theme keeps the tapped card under the finger when content above it resizes', async ({ browser }) => {
    const context = await browser.newContext({ ...IPHONE_SAFARI_CONTEXT, viewport: { width: 393, height: 852 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await installIPhoneSafari(context, { standalone: true });
    const page = await context.newPage();
    await prepare(page);
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    try {
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await openPicker(page);
        await applyIOSOnlyCss(page);
        // Safari has no scroll anchoring, so content resizing above the gallery moves the page.
        await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
        await page.evaluate(() => {
            const scroller = document.querySelector('#nn-ui-theme-gallery').closest('.sb-shell-panel-scroller');
            const filters = document.querySelector('.nn-ui-theme-filters').getBoundingClientRect();
            scroller.scrollTop += filters.bottom - scroller.getBoundingClientRect().top + 80;
            window.jQuery('#themes').one('change', () => {
                const spacer = document.createElement('div');
                spacer.style.height = '90px';
                const gallery = document.querySelector('#nn-ui-theme-gallery');
                gallery.before(spacer);
                window.setTimeout(() => { spacer.style.height = '140px'; }, 400);
            });
        });
        const target = await page.evaluate(() => {
            const scroller = document.querySelector('#nn-ui-theme-gallery').closest('.sb-shell-panel-scroller').getBoundingClientRect();
            const grid = document.querySelector('.nn-ui-theme-grid').getBoundingClientRect();
            const top = Math.max(grid.top, scroller.top);
            const bottom = Math.min(grid.bottom, scroller.bottom, window.innerHeight - 90);
            const card = [...document.querySelectorAll('.nn-ui-theme-card')].find(button => {
                const box = button.getBoundingClientRect();
                return box.top >= top && box.bottom <= bottom && button.getAttribute('aria-pressed') !== 'true';
            });
            const box = card.getBoundingClientRect();
            return { name: card.dataset.themeName, x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.top };
        });
        await page.touchscreen.tap(target.x, target.y);
        await expect(card(page, target.name)).toHaveAttribute('aria-pressed', 'true');
        await page.waitForTimeout(1200);
        const top = await card(page, target.name).evaluate(button => button.getBoundingClientRect().top);
        expect(Math.abs(top - target.top)).toBeLessThan(2);
    } finally {
        await context.close();
    }
});

test('import, update and delete refresh palette cards', async ({ page }) => {
    await prepare(page);
    // Exercise the real client lifecycle without leaving imported files or settings on the server.
    await page.route('**/api/themes/save', route => route.fulfill({ json: {} }));
    await page.route('**/api/themes/delete', route => route.fulfill({ json: {} }));
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openPicker(page);
    const name = `Palette "import" (test) + ${Date.now()}`;
    const imported = { name, blur_tint_color: 'rgb(10, 40, 70)', main_text_color: 'rgb(240, 245, 250)', quote_text_color: 'rgb(100, 200, 240)' };
    await page.locator('#ui_preset_import_file').setInputFiles({ name: 'theme.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)) });
    const added = card(page, name);
    await expect(added).toHaveAttribute('aria-pressed', 'true');
    const surface = added.locator('.nn-ui-theme-palette > span').first();
    await expect(surface).toHaveCSS('background-color', imported.blur_tint_color);
    await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.blur_tint_color = 'rgb(240, 245, 250)';
    });
    await page.locator('#ui-preset-update-button').click();
    await expect(surface).toHaveCSS('background-color', 'rgb(240, 245, 250)');
    await page.locator('#ui-preset-delete-button').click();
    await page.locator('dialog.popup:visible .popup-button-ok').click();
    await expect(added).toHaveCount(0);
    await expect(page.locator('.nn-ui-theme-card[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#themes')).toHaveValue(await page.locator('.nn-ui-theme-card[aria-pressed="true"]').getAttribute('data-theme-name'));
});
