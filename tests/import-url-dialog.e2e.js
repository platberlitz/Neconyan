/* global document, getComputedStyle */
// @ts-check
import { test, expect } from '@playwright/test';

const BASE_URL = process.env.NECONYAN_TEST_BASE_URL || 'http://127.0.0.1:8000';

async function dismissFirstRunOverlays(page) {
    await page.waitForFunction(
        () => document.body.classList.contains('neconyan') && !document.body.classList.contains('neconyan-home-booting'),
        null,
        { timeout: 30000 },
    );

    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible({ timeout: 1500 }).catch(() => false)) {
        await skipTour.click();
    }

    const qigWizard = page.locator('#qig-setup-wizard');
    if (await qigWizard.isVisible({ timeout: 400 }).catch(() => false)) {
        await qigWizard.locator('.qig-wizard-close, button').first().click().catch(() => {});
    }

    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' });
}

async function openImportUrlDialog(page) {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await dismissFirstRunOverlays(page);

    const homeImportButton = page.locator('button[data-action-value="characters:import"]').first();
    await expect(homeImportButton).toBeVisible({ timeout: 10000 });
    await homeImportButton.click();

    const importUrlButton = page.locator('#sb_character_import_url_action');
    await expect(importUrlButton).toBeVisible({ timeout: 10000 });
    await importUrlButton.click();

    await expect(page.locator('dialog.popup[open]:not([opening]) #neconyan_import_url_dialog')).toBeVisible({ timeout: 10000 });
}

async function measureDialogLayout(page) {
    return await page.evaluate(() => {
        const dialog = document.querySelector('dialog.popup[open]');
        const root = document.getElementById('neconyan_import_url_dialog');
        const content = dialog.querySelector('.popup-content');
        const input = document.getElementById('neconyan_import_url_input');
        const details = root.querySelector('details.neconyan-import-url-sources');
        const summary = details.querySelector('summary');
        const okButton = dialog.querySelector('.popup-button-ok');
        const cancelButton = dialog.querySelector('.popup-button-cancel');

        const parseRgba = (color) => {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return { r, g, b, a };
        };

        const relativeLuminance = ({ r, g, b }) => {
            const channel = (value) => {
                const s = value / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };

        const contrastRatio = (fg, bg) => {
            const l1 = relativeLuminance(fg);
            const l2 = relativeLuminance(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const dialogStyle = getComputedStyle(dialog);
        const okStyle = getComputedStyle(okButton);
        const cancelStyle = getComputedStyle(cancelButton);
        const inputRect = input.getBoundingClientRect();
        const summaryRect = summary.getBoundingClientRect();
        const okRect = okButton.getBoundingClientRect();
        const cancelRect = cancelButton.getBoundingClientRect();

        return {
            bgAlpha: parseRgba(dialogStyle.backgroundColor).a,
            activeElementId: document.activeElement?.id || null,
            detailsOpen: details.open,
            sourceCardCount: root.querySelectorAll('.neconyan-import-url-source-card').length,
            inputAboveSources: inputRect.bottom <= summaryRect.top + 1,
            contentOverflowX: content.scrollWidth > content.clientWidth + 1,
            summaryHeight: summaryRect.height,
            okHeight: okRect.height,
            cancelHeight: cancelRect.height,
            okContrast: contrastRatio(parseRgba(okStyle.color), parseRgba(okStyle.backgroundColor)),
            cancelContrast: contrastRatio(parseRgba(cancelStyle.color), parseRgba(cancelStyle.backgroundColor)),
        };
    });
}

test.describe('Import Characters from URL dialog', () => {
    test('puts the URL input first, collapses sources cleanly, and submits multiple lines on desktop', async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();

        try {
            await openImportUrlDialog(page);

            const collapsed = await measureDialogLayout(page);
            expect(collapsed.bgAlpha).toBe(255);
            expect(collapsed.activeElementId).toBe('neconyan_import_url_input');
            expect(collapsed.detailsOpen).toBe(false);
            expect(collapsed.inputAboveSources).toBe(true);
            expect(collapsed.contentOverflowX).toBe(false);
            expect(collapsed.summaryHeight).toBeGreaterThanOrEqual(44);
            expect(collapsed.okHeight).toBeGreaterThanOrEqual(44);
            expect(collapsed.cancelHeight).toBeGreaterThanOrEqual(44);
            expect(collapsed.okContrast).toBeGreaterThanOrEqual(4.5);
            expect(collapsed.cancelContrast).toBeGreaterThanOrEqual(4.5);

            await page.locator('.neconyan-import-url-sources-summary').click();
            const expanded = await measureDialogLayout(page);
            expect(expanded.detailsOpen).toBe(true);
            expect(expanded.sourceCardCount).toBe(10);
            expect(expanded.contentOverflowX).toBe(false);

            const postedUrls = [];
            await page.route('**/api/content/importURL', async (route) => {
                const body = route.request().postDataJSON();
                postedUrls.push(body?.url);
                await route.fulfill({
                    status: 400,
                    contentType: 'application/json',
                    body: JSON.stringify({ error: 'test mock' }),
                });
            });

            await page.locator('#neconyan_import_url_input').fill(
                'https://chub.ai/characters/alice/cat\nhttps://botbooru.com/character/12345',
            );
            await page.locator('dialog.popup[open] .popup-button-ok').click();

            await expect.poll(() => postedUrls).toEqual([
                'https://chub.ai/characters/alice/cat',
                'https://botbooru.com/character/12345',
            ]);
        } finally {
            await context.close();
        }
    });

    test('fits cleanly with no horizontal overflow on a 393x852 touch phone', async ({ browser }) => {
        const context = await browser.newContext({
            viewport: { width: 393, height: 852 },
            hasTouch: true,
            isMobile: true,
        });
        const page = await context.newPage();

        try {
            await openImportUrlDialog(page);

            const collapsed = await measureDialogLayout(page);
            expect(collapsed.bgAlpha).toBe(255);
            expect(collapsed.detailsOpen).toBe(false);
            expect(collapsed.inputAboveSources).toBe(true);
            expect(collapsed.contentOverflowX).toBe(false);
            expect(collapsed.summaryHeight).toBeGreaterThanOrEqual(44);
            expect(collapsed.okHeight).toBeGreaterThanOrEqual(44);
            expect(collapsed.cancelHeight).toBeGreaterThanOrEqual(44);

            await page.locator('.neconyan-import-url-sources-summary').click();
            const expanded = await measureDialogLayout(page);
            expect(expanded.detailsOpen).toBe(true);
            expect(expanded.sourceCardCount).toBe(10);
            expect(expanded.contentOverflowX).toBe(false);
        } finally {
            await context.close();
        }
    });
});
