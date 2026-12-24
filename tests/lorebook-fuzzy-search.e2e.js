/* global document, getComputedStyle, window */
import { expect } from '@playwright/test';
import { openMode } from './boxes-and-kitties-e2e-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';

test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

function configureLorebookSettings(saved) {
    saved.firstRun = false;
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    const existingWiSettings = saved.world_info_settings && typeof saved.world_info_settings === 'object'
        ? saved.world_info_settings
        : {};
    const existingWorldInfo = existingWiSettings.world_info && typeof existingWiSettings.world_info === 'object' && !Array.isArray(existingWiSettings.world_info)
        ? existingWiSettings.world_info
        : {};
    saved.world_info_settings = {
        ...existingWiSettings,
        world_info: {
            ...existingWorldInfo,
            neconyanFolders: {
                version: 1,
                folders: [{ id: 'folder-fantasy', name: 'Fantasy Realms' }],
                assignments: {
                    'Dragon Lore': 'folder-fantasy',
                    'Magic Kingdom': 'folder-fantasy',
                },
            },
        },
    };
}

async function seedLorebooks(account) {
    const books = ['Starlight Almanac', 'Magic Kingdom', 'Dragon Lore', 'Tavern Keep', 'Dragon'];
    for (const name of books) {
        await account.post('/api/worldinfo/edit', {
            name,
            data: {
                entries: {
                    0: {
                        uid: 0,
                        key: [name.toLowerCase()],
                        keysecondary: [],
                        content: `${name} reference notes.`,
                        comment: `${name} entry`,
                        constant: false,
                        selective: false,
                        disable: false,
                        order: 100,
                        position: 0,
                        depth: 4,
                        probability: 100,
                        useProbability: true,
                    },
                },
            },
        });
    }
}

async function openLorebooks(page) {
    await page.locator('#preloader').waitFor({ state: 'detached', timeout: 90000 });
    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
    await expect(page.locator('#right-nav-panel')).toHaveAttribute('data-menu-type', 'world-info');
    await expect(page.locator('#neconyan-lorebook-library')).toBeVisible();
    await expect(page.locator('#neconyan-lorebook-library .neconyan-lorebook-book')).toHaveCount(5);
}

async function measureElementContrast(page, selector) {
    return page.evaluate(sel => {
        const el = document.querySelector(sel);
        if (!el) return 0;
        const style = getComputedStyle(el);
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d');

        const resolve = value => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b];
        };

        const luminance = ([r, g, b]) => {
            const [lr, lg, lb] = [r, g, b].map(channel => {
                const s = channel / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return (0.2126 * lr) + (0.7152 * lg) + (0.0722 * lb);
        };

        const l1 = luminance(resolve(style.backgroundColor));
        const l2 = luminance(resolve(style.color));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }, selector);
}

async function checkAccentContrast(page) {
    const clearSelector = '#neconyan-lorebook-library .neconyan-lorebook-search-clear';
    const clearBtn = page.locator(clearSelector);

    const restContrast = await measureElementContrast(page, clearSelector);
    expect(restContrast, 'resting clear button contrast').toBeGreaterThanOrEqual(4.5);

    await clearBtn.hover();
    await settleCssTransitions(page);
    const defaultContrast = await measureElementContrast(page, clearSelector);
    expect(defaultContrast, 'default accent clear button hover contrast').toBeGreaterThanOrEqual(4.5);

    for (const accent of [
        { name: 'pale Mint Glass', rgba: 'rgba(110, 231, 183, 1)' },
        { name: 'dark Plum Wine', rgba: 'rgba(126, 34, 206, 1)' },
    ]) {
        await page.evaluate(rgba => {
            const picker = document.getElementById('sb-accent-primary-picker');
            picker?.dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
        }, accent.rgba);
        await settleCssTransitions(page);
        await clearBtn.hover();
        await settleCssTransitions(page);
        const accentContrast = await measureElementContrast(page, clearSelector);
        expect(accentContrast, `${accent.name} accent clear button hover contrast`).toBeGreaterThanOrEqual(4.5);
    }

    // Move pointer away and restore default accent
    await page.mouse.move(0, 0);
}

const SHOTS_DIR = process.env.NECONYAN_LOREBOOK_SHOTS_DIR || '';

async function maybeShot(page, name) {
    if (!SHOTS_DIR) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
}

test('desktop Lorebooks library and picker fuzzy search, keyboard shortcuts and accent contrast', async ({ app }) => {
    const account = await app.account({ configureSettings: configureLorebookSettings });
    await seedLorebooks(account);
    const page = await account.open({ workspace: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openLorebooks(page);

    const library = page.locator('#neconyan-lorebook-library');
    const search = library.getByRole('searchbox', { name: 'Search lorebooks' });
    const clearButton = library.getByRole('button', { name: 'Clear search' });
    const status = library.locator('.neconyan-lorebook-search-status');
    const bookNames = () => library.locator('.neconyan-lorebook-book-name').allTextContents();

    await expect(search).toBeVisible();
    await expect(library.locator('.neconyan-lorebook-search-icon')).toBeVisible();
    await expect(clearButton).toBeHidden();
    await expect(status).toBeHidden();

    // Typo tolerance
    await search.fill('tvern');
    await expect.poll(bookNames).toEqual(['Tavern Keep']);
    await expect(status).toHaveText('1 match');
    await expect(clearButton).toBeVisible();
    const clearBox = await clearButton.boundingBox();
    expect(clearBox.width).toBeGreaterThanOrEqual(44);
    expect(clearBox.height).toBeGreaterThanOrEqual(44);

    // Out-of-order multi-word match
    await search.fill('keep tavern');
    await expect.poll(bookNames).toEqual(['Tavern Keep']);

    // Ordered character subsequence match
    await search.fill('mgk');
    await expect.poll(bookNames).toEqual(['Magic Kingdom']);

    // Relevance ranking (exact before prefix)
    await search.fill('dragon');
    await expect.poll(bookNames).toEqual(['Dragon', 'Dragon Lore']);
    await expect(status).toHaveText('2 matches');

    // Folder-name fuzzy match
    await search.fill('fantsy');
    await expect.poll(bookNames).toEqual(['Dragon Lore', 'Magic Kingdom']);
    await expect(status).toHaveText('2 matches');

    // No matches
    await search.fill('zzzzq');
    await expect(library.locator('.neconyan-lorebook-empty')).toHaveText('No lorebooks match this view.');
    await expect(status).toHaveText('No matches');

    // Clear button restores full list and focus
    await clearButton.click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(clearButton).toBeHidden();
    await expect(status).toBeHidden();
    await expect(library.locator('.neconyan-lorebook-book')).toHaveCount(5);

    // Escape clears active query and keeps focus
    await search.fill('drgn');
    await expect.poll(bookNames).toEqual(['Dragon', 'Dragon Lore']);
    await maybeShot(page, 'after-desktop-library');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(library.locator('.neconyan-lorebook-book')).toHaveCount(5);

    // Zero horizontal overflow at desktop
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desktopOverflow).toBeLessThanOrEqual(0);

    // Accent contrast across default, pale (Mint Glass) and dark (Plum Wine) accents
    await search.fill('dragon');
    await expect(clearButton).toBeVisible();
    await checkAccentContrast(page);

    // Enter opens the top-ranked matching book and hides library search in book view
    await search.fill('tvern');
    await search.press('Enter');
    await expect(library).toHaveAttribute('data-view', 'book');
    await expect(library.locator('.neconyan-lorebook-search')).toBeHidden();
    await expect(page.locator('#world_popup')).toBeVisible();

    // Active lorebooks picker fuzzy search
    const secondaryDetails = page.locator('.neconyan-lorebook-secondary-settings');
    await secondaryDetails.locator('> summary').click();
    await page.locator('#sb-world_info-picker-button').click();
    const pickerPanel = page.locator('#sb-world_info-picker');
    await expect(pickerPanel).toBeVisible();
    const pickerSearch = pickerPanel.locator('input[type="search"]');
    const pickerRows = () => pickerPanel.locator('.sb-chat-picker-row .sb-chat-picker-row-title').allTextContents();

    await pickerSearch.fill('tvern');
    await expect.poll(pickerRows).toEqual(['Tavern Keep']);
    await pickerSearch.fill('mgk');
    await expect.poll(pickerRows).toEqual(['Magic Kingdom']);
    await pickerSearch.fill('dragon');
    await expect.poll(pickerRows).toEqual(['Dragon', 'Dragon Lore']);
    await pickerSearch.press('Escape');
});

test('phone Lorebooks library fuzzy search fits without overflow and keeps 44px touch targets', async ({ app }) => {
    const account = await app.account({ phone: true, configureSettings: configureLorebookSettings });
    await seedLorebooks(account);
    const page = await account.open({ workspace: false });
    await page.setViewportSize({ width: 393, height: 852 });
    await openLorebooks(page);

    const library = page.locator('#neconyan-lorebook-library');
    const search = library.getByRole('searchbox', { name: 'Search lorebooks' });
    const clearButton = library.getByRole('button', { name: 'Clear search' });
    const status = library.locator('.neconyan-lorebook-search-status');
    const bookNames = () => library.locator('.neconyan-lorebook-book-name').allTextContents();

    await expect(search).toBeVisible();
    const inputBox = await search.boundingBox();
    expect(inputBox.height).toBeGreaterThanOrEqual(44);
    expect(inputBox.width).toBeGreaterThanOrEqual(240);

    await search.fill('drgaon');
    await expect.poll(bookNames).toEqual(['Dragon', 'Dragon Lore']);
    await expect(status).toHaveText('2 matches');
    await expect(clearButton).toBeVisible();
    await maybeShot(page, 'after-phone-library');

    const clearBox = await clearButton.boundingBox();
    expect(clearBox.width).toBeGreaterThanOrEqual(44);
    expect(clearBox.height).toBeGreaterThanOrEqual(44);

    const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(phoneOverflow).toBeLessThanOrEqual(0);

    await clearButton.click();
    await expect(search).toHaveValue('');
    await expect(library.locator('.neconyan-lorebook-book')).toHaveCount(5);

    await search.fill('tvern');
    await search.press('Enter');
    await expect(library).toHaveAttribute('data-view', 'book');
    await expect(library.locator('.neconyan-lorebook-search')).toBeHidden();
});

async function openBoxesAndKittiesSetup(page) {
    await openMode(page);
    const startBtn = page.locator('#bk-root .bk-new-game').first();
    await expect(startBtn).toBeVisible({ timeout: 15_000 });
    await startBtn.click();
    await expect(page.locator('#bk-root .bk-scn-gallery')).toBeVisible({ timeout: 15_000 });
}

test('desktop Boxes & Kitties lorebook fuzzy search in Setup (Surprise Me) and Campaign Builder Brief', async ({ app }) => {
    const account = await app.account({ configureSettings: configureLorebookSettings });
    await seedLorebooks(account);
    const page = await account.open({ workspace: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openBoxesAndKittiesSetup(page);

    // 1. Setup -> Surprise Me -> Lorebooks (optional)
    await page.locator('#bk-root [role="tab"]', { hasText: /Surprise Me/i }).first().click();
    const setupLoreDrawer = page.locator('#bk-root details[data-bk-setup-extra="lore"]');
    await expect(setupLoreDrawer).toBeVisible({ timeout: 10_000 });
    await setupLoreDrawer.locator('> summary').click();

    const setupSearch = setupLoreDrawer.locator('[data-bk-lore-search]');
    const setupClear = setupLoreDrawer.locator('[data-bk-lore-search-clear]');
    const setupStatus = setupLoreDrawer.locator('.bk-cast-picker-match');
    const setupNames = () => setupLoreDrawer.locator('.bk-lore-list .bk-lore-name').allTextContents();

    await expect(setupSearch).toBeVisible();
    await expect.poll(setupNames).toHaveLength(5);

    // Select Dragon Lore, then filter to Tavern Keep (hiding Dragon Lore) and check Tavern Keep
    await setupLoreDrawer.locator('[data-bk-lore-book="Dragon Lore"]').check();
    await setupSearch.fill('tvern');
    await expect.poll(setupNames).toEqual(['Tavern Keep']);
    await expect(setupStatus).toHaveText('1 of 5');
    await setupLoreDrawer.scrollIntoViewIfNeeded();
    await maybeShot(page, 'after-bk-desktop-setup');
    await setupLoreDrawer.locator('[data-bk-lore-book="Tavern Keep"]').check();

    // Out-of-order and subsequence ranking
    await setupSearch.fill('drgn');
    await expect.poll(setupNames).toEqual(['Dragon', 'Dragon Lore']);
    await expect(setupStatus).toHaveText('2 of 5');

    // No matches
    await setupSearch.fill('zzzzq');
    await expect(setupLoreDrawer.locator('.bk-cast-picker-empty')).toBeVisible();
    await expect(setupStatus).toHaveText('No matches');

    // Clear restores all 5 and preserves both checked selections
    await setupClear.click();
    await expect(setupSearch).toHaveValue('');
    await expect(setupSearch).toBeFocused();
    await expect.poll(setupNames).toHaveLength(5);
    await expect(setupLoreDrawer.locator('[data-bk-lore-book="Dragon Lore"]')).toBeChecked();
    await expect(setupLoreDrawer.locator('[data-bk-lore-book="Tavern Keep"]')).toBeChecked();

    // 2. Campaign Builder -> Brief -> Lorebooks (optional)
    await page.locator('#bk-root [role="tab"]', { hasText: /^Mine/i }).first().click();
    await page.locator('#bk-root button', { hasText: /Build a campaign/i }).first().click();
    const builderLoreDrawer = page.locator('#bk-root details[data-bk-bld-bring="lore"]');
    await expect(builderLoreDrawer).toBeVisible({ timeout: 15_000 });
    await builderLoreDrawer.locator('> summary').click();

    const builderSearch = builderLoreDrawer.locator('[data-bk-lore-search]');
    const builderNames = () => builderLoreDrawer.locator('.bk-lore-list .bk-lore-name').allTextContents();

    await expect(builderSearch).toBeVisible();
    await builderSearch.fill('mgk');
    await expect.poll(builderNames).toEqual(['Magic Kingdom']);
    await builderLoreDrawer.scrollIntoViewIfNeeded();
    await maybeShot(page, 'after-bk-desktop-builder');
    await builderLoreDrawer.locator('[data-bk-lore-book="Magic Kingdom"]').check();
    await builderSearch.press('Escape');
    await expect(builderSearch).toHaveValue('');
    await expect(builderLoreDrawer.locator('[data-bk-lore-book="Magic Kingdom"]')).toBeChecked();

    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desktopOverflow).toBeLessThanOrEqual(0);
});

test('phone Boxes & Kitties lorebook fuzzy search fits without overflow and preserves selections', async ({ app }) => {
    const account = await app.account({ phone: true, configureSettings: configureLorebookSettings });
    await seedLorebooks(account);
    const page = await account.open({ workspace: false });
    await page.setViewportSize({ width: 393, height: 852 });
    await openBoxesAndKittiesSetup(page);

    await page.locator('#bk-root [role="tab"]', { hasText: /Surprise Me/i }).first().click();
    const setupLoreDrawer = page.locator('#bk-root details[data-bk-setup-extra="lore"]');
    await expect(setupLoreDrawer).toBeVisible({ timeout: 10_000 });
    await setupLoreDrawer.locator('> summary').click();

    const search = setupLoreDrawer.locator('[data-bk-lore-search]');
    const clearBtn = setupLoreDrawer.locator('[data-bk-lore-search-clear]');
    const names = () => setupLoreDrawer.locator('.bk-lore-list .bk-lore-name').allTextContents();

    await expect(search).toBeVisible();
    const searchBox = await search.boundingBox();
    expect(searchBox.height).toBeGreaterThanOrEqual(44);

    await search.fill('keep tavern');
    await expect.poll(names).toEqual(['Tavern Keep']);
    await expect(clearBtn).toBeVisible();
    const clearBox = await clearBtn.boundingBox();
    expect(clearBox.height).toBeGreaterThanOrEqual(44);
    await setupLoreDrawer.scrollIntoViewIfNeeded();
    await maybeShot(page, 'after-bk-phone-setup');

    await setupLoreDrawer.locator('[data-bk-lore-book="Tavern Keep"]').check();
    await clearBtn.click();
    await expect(search).toHaveValue('');
    await expect(setupLoreDrawer.locator('[data-bk-lore-book="Tavern Keep"]')).toBeChecked();

    await page.locator('#bk-root [role="tab"]', { hasText: /^Mine/i }).first().click();
    await page.locator('#bk-root button', { hasText: /Build a campaign/i }).first().click();
    const builderLoreDrawer = page.locator('#bk-root details[data-bk-bld-bring="lore"]');
    await expect(builderLoreDrawer).toBeVisible({ timeout: 15_000 });
    await builderLoreDrawer.locator('> summary').click();
    const builderSearch = builderLoreDrawer.locator('[data-bk-lore-search]');
    const builderNames = () => builderLoreDrawer.locator('.bk-lore-list .bk-lore-name').allTextContents();
    await builderSearch.fill('mgk');
    await expect.poll(builderNames).toEqual(['Magic Kingdom']);
    await builderLoreDrawer.scrollIntoViewIfNeeded();
    await maybeShot(page, 'after-bk-phone-builder');

    const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(phoneOverflow).toBeLessThanOrEqual(0);
});
