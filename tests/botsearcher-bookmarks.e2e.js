// @ts-check
/* global document, getComputedStyle */
import { test, expect } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';
import { PLUGIN_ID, PROTOCOL_VERSION } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/shared/schema.js';

const pluginBase = `/api/plugins/${PLUGIN_ID}`;
const extensionPath = '/scripts/extensions/third-party/Neconyan-BotSearcher/client/browser.js';
const capabilities = { search: true, query: true, urlImport: true, sorts: ['latest'], filters: [], paging: 'cursor' };
const SOURCES = [
    { id: 'chub', label: 'Chub', tier: 1, state: 'up', clientHosts: ['chub.ai'], capabilities },
    { id: 'wyvern', label: 'Wyvern', tier: 1, state: 'up', clientHosts: ['app.wyvern.chat'], capabilities },
];
const card = (id, name, contentRating = 'sfw') => ({
    source: 'chub', id, name, tagline: `${name} keeps the harbour light.`, creator: 'harbour', tags: ['sea'], contentRating,
    stats: { tokens: 900 }, createdAt: null, thumbUrl: null, thumbRef: `signed-${id}`, pageUrl: `https://chub.ai/${id}`, importUrl: null, nativeImport: false,
});
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="teal"/></svg>';
const ITEMS = [card('mira', 'Mira'), card('orrin', 'Orrin', 'unknown'), card('vesper', 'Vesper', 'sensitive')];

async function openBrowser(page) {
    const details = [];
    await page.route(`**${pluginBase}/healthz`, route => route.fulfill({ json: { protocol: PROTOCOL_VERSION, sources: SOURCES } }));
    await page.route(`**${pluginBase}/search`, route => route.fulfill({ json: { items: ITEMS, nextCursor: null, total: ITEMS.length } }));
    await page.route(`**${pluginBase}/thumb?**`, route => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }));
    await page.route(`**${pluginBase}/detail`, route => {
        const { id } = route.request().postDataJSON();
        details.push(id);
        return id === 'orrin'
            ? route.fulfill({ status: 404, json: { error: 'not_found' } })
            : route.fulfill({ json: { ...ITEMS.find(item => item.id === id), description: 'A lighthouse keeper.', firstMessage: '', creatorNotes: '', inside: {} } });
    });
    await page.goto('/');
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60_000 });
    await reopen(page);
    return details;
}

async function reopen(page) {
    await page.evaluate(async path => {
        const { openBrowser } = await import(path);
        void openBrowser({ query: 'light', source: 'chub' });
    }, extensionPath);
    await expect(page.locator('#sbbs_grid .sbbs-card')).toHaveCount(ITEMS.length);
    await expect(page.locator('.popup:has(#sbbs_query)')).not.toHaveAttribute('opening');
}

const overlapsClose = button => button.evaluate(element => {
    const box = element.getBoundingClientRect();
    const close = element.closest('dialog').querySelector('.popup-button-close').getBoundingClientRect();
    return box.left < close.right && close.left < box.right && box.top < close.bottom && close.top < box.bottom;
});
const pictureFilter = button => button.locator('img').evaluate(element => getComputedStyle(element).filter);

for (const [name, options] of /** @type {const} */ ([
    ['phone', { viewport: { width: 393, height: 852 }, hasTouch: true }],
    ['desktop', { viewport: { width: 1280, height: 900 }, hasTouch: false }],
])) {
    test.describe(`${name}`, () => {
        test.use({ ...options, serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
        test.setTimeout(120_000);

        test.beforeEach(async ({ page }) => {
            await isolateSettingsSaves(page, settings => {
                settings.firstRun = false;
                settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanSimpleMode.v1': 'off' };
                settings.extension_settings = { ...settings.extension_settings };
                delete settings.extension_settings.NeconyanBotSearcher;
            });
        });

        test('bookmarks outlast the dialog, and open without importing', async ({ page }) => {
            const details = await openBrowser(page);
            const root = page.locator('.sbbs-root');
            const grid = page.locator('#sbbs_grid');
            const openBookmarks = page.locator('#sbbs_bookmarks_open');
            const view = page.locator('#sbbs_bookmarks_view');
            await expect(openBookmarks).toHaveText(/Bookmarks \(0\)/);

            // The icon sits beside Shortlist and does not make the card taller or wider.
            const toggle = grid.getByRole('button', { name: 'Bookmark Mira', exact: true });
            const box = await toggle.boundingBox();
            const shortlist = await grid.getByRole('button', { name: 'Shortlist Mira', exact: true }).boundingBox();
            expect(Math.abs(box.y - shortlist.y)).toBeLessThanOrEqual(1);
            expect(Math.abs(box.height - shortlist.height)).toBeLessThanOrEqual(1);
            expect(shortlist.x + shortlist.width).toBeLessThanOrEqual(box.x);
            expect(await overlapsClose(openBookmarks)).toBe(false);
            const title = await page.locator('.sbbs-brand').boundingBox();
            const bookmarksBox = await openBookmarks.boundingBox();
            expect(bookmarksBox.y).toBeLessThan(title.y + title.height);
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-pressed', 'true');
            await grid.getByRole('button', { name: 'Bookmark Orrin', exact: true }).click();
            await expect(openBookmarks).toHaveText(/Bookmarks \(2\)/);
            await expect(page.locator('#sbbs_shortlist_count')).toHaveText('Shortlist (0)');

            // A new dialog reads them from the account.
            await page.locator('.popup:has(#sbbs_query)').evaluate(dialog => /** @type {HTMLElement} */ (dialog.querySelector('.popup-button-close, .popup-button-cancel')).click());
            await expect(page.locator('#sbbs_query')).toHaveCount(0);
            await reopen(page);
            await expect(toggle).toHaveAttribute('aria-pressed', 'true');

            await openBookmarks.click();
            await expect(root).toHaveAttribute('data-view', 'bookmarks');
            await expect(view.locator('.sbbs-back')).toBeFocused();
            await expect(page.locator('#sbbs_query')).toBeHidden();
            await expect(view.locator('.sbbs-card')).toHaveCount(2);
            expect(await view.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
            expect(details).toEqual([]);

            // Back and Esc step from the card to the bookmarks, then to the results.
            const mira = view.getByRole('button', { name: /^Mira,/ });
            await mira.click();
            await expect(page.locator('#sbbs_detail .sbbs-description')).toHaveText('A lighthouse keeper.');
            expect(await overlapsClose(page.locator('#sbbs_detail .sbbs-bookmark-toggle'))).toBe(false);
            await page.locator('#sbbs_detail .sbbs-back').click();
            await expect(root).toHaveAttribute('data-view', 'bookmarks');
            await expect(mira).toBeFocused();

            // A card its site has removed can still be taken out from the failure screen.
            await view.getByRole('button', { name: /^Orrin,/ }).click();
            await expect(page.locator('#sbbs_detail').getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
            await page.locator('#sbbs_detail .sbbs-bookmark-toggle').click();
            await page.keyboard.press('Escape');
            await expect(root).toHaveAttribute('data-view', 'bookmarks');
            await expect(view.getByRole('button', { name: 'Bookmark Orrin', exact: true })).toHaveAttribute('aria-pressed', 'false');
            await page.keyboard.press('Escape');
            await expect(root).toHaveAttribute('data-view', 'grid');
            await expect(openBookmarks).toBeFocused();
            await expect(openBookmarks).toHaveText(/Bookmarks \(1\)/);
            await expect(grid.getByRole('button', { name: 'Bookmark Orrin', exact: true })).toHaveAttribute('aria-pressed', 'false');
            expect(details).toEqual(['mira', 'orrin']);
        });

        test('sensitive and unrated pictures are blurred in results, bookmarks and the open card', async ({ page }) => {
            await openBrowser(page);
            // SFW only would hide the sensitive bookmark. The fake source has no filter, so the setting is the way to it.
            await page.evaluate(async path => {
                const { updateSettings } = await import(path.replace('browser.js', 'settings.js'));
                updateSettings({ sfwOnlyDefault: false });
                document.querySelector('#sbbs_sfw').checked = false;
            }, extensionPath);
            const grid = page.locator('#sbbs_grid');
            const view = page.locator('#sbbs_bookmarks_view');
            for (const who of ['Mira', 'Orrin', 'Vesper']) {
                await grid.getByRole('button', { name: `Bookmark ${who}`, exact: true }).click();
            }
            for (const place of [grid, view]) {
                expect(await pictureFilter(place.getByRole('button', { name: /^Mira,/ }))).toBe('none');
                expect(await pictureFilter(place.getByRole('button', { name: /^Orrin,/ }))).toBe('blur(20px)');
                expect(await pictureFilter(place.getByRole('button', { name: /^Vesper,/ }))).toBe('blur(20px)');
                await page.locator('#sbbs_bookmarks_open').evaluate(button => button.click());
                await expect(view.locator('.sbbs-card')).toHaveCount(3);
            }
            await view.getByRole('button', { name: /^Vesper,/ }).click();
            const figure = page.locator('#sbbs_detail .sbbs-detail-image');
            expect(await pictureFilter(figure)).toBe('blur(20px)');
            await figure.getByRole('button', { name: 'Show sensitive image', exact: true }).click();
            expect(await pictureFilter(figure)).toBe('none');
        });

        test('SFW only and switched-off sites apply to bookmarks', async ({ page }) => {
            await openBrowser(page);
            const view = page.locator('#sbbs_bookmarks_view');
            await page.locator('#sbbs_bookmarks_open').click();
            await expect(view.locator('.sbbs-state')).toContainText('No bookmarks yet');
            await view.locator('.sbbs-back').click();
            for (const who of ['Mira', 'Vesper']) {
                await page.locator('#sbbs_grid').getByRole('button', { name: `Bookmark ${who}`, exact: true }).click();
            }
            await page.locator('#sbbs_bookmarks_open').click();
            await expect(view.locator('.sbbs-card')).toHaveCount(1);
            await expect(view).toContainText('Hidden by SFW only: 1');
            await view.locator('.sbbs-back').click();

            await page.getByRole('button', { name: 'Sources and logins', exact: true }).click();
            await page.locator('#sbbs_settings_view input[data-source-id="chub"]').uncheck();
            await page.locator('#sbbs_settings_view .sbbs-back').click();
            await expect(page.locator('#sbbs_bookmarks_open')).toHaveText(/Bookmarks \(2\)/);
            await page.locator('#sbbs_bookmarks_open').click();
            await expect(view.getByRole('button', { name: /^Mira,/ })).toBeDisabled();
            await expect(view).toContainText('Turn this site on under Sources and logins to open the card.');
            await view.getByRole('button', { name: 'Bookmark Mira', exact: true }).click();
            await expect(page.locator('#sbbs_bookmarks_open')).toHaveText(/Bookmarks \(1\)/);
        });
    });
}
