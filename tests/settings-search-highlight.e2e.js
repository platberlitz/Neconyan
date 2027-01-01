/* global document, getComputedStyle, localStorage, window */
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';

const styles = ['calico', 'slate-flat', 'clean-minimal', 'windows-98', 'windows-xp', 'kittyless'];
const IMPORT_DRAWER_STORAGE_KEY = 'sb-settings-inline-drawer:id:top-settings-holder/id:user-settings-button/id:user-settings-block/id:user-settings-block-content/id:ui-customization:drawer-id:sillytavernimportsection';

async function showAccountDataSettings(page) {
    await page.goto('/');
    await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
    await page.locator('.neconyan-home-booting').waitFor({ state: 'detached', timeout: 60000 }).catch(() => {});
    await page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]').click({ timeout: 4000 }).catch(() => {});
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' });
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await page.locator('.sb-settings-tab-btn[data-tab="account-data"]:visible').first().click();
}

function savedOpenImportDrawer(request) {
    if (request.method() !== 'POST' || !request.url().includes('/api/settings/save')) return false;
    try {
        const body = request.postDataBuffer();
        if (!body) return false;
        const text = (request.headers()['content-encoding'] || '').includes('gzip')
            ? gunzipSync(body).toString('utf8')
            : body.toString('utf8');
        return JSON.parse(text)?.accountStorage?.[IMPORT_DRAWER_STORAGE_KEY] === 'true';
    } catch {
        return false;
    }
}

async function persistImportDrawerOpen(page) {
    await showAccountDataSettings(page);
    await page.waitForFunction(() => window.SillyTavern?.getContext?.().accountStorage?.isReady);
    const importContent = page.locator('#SillyTavernImportSection > .inline-drawer-content');
    const drawerStorageOpen = () => page.evaluate(key => {
        const storage = window.SillyTavern?.getContext?.().accountStorage;
        return storage?.getItem(key) === 'true' && localStorage.getItem(key) === 'true';
    }, IMPORT_DRAWER_STORAGE_KEY);
    const alreadySavedOpen = await page.evaluate(key => window.SillyTavern.getContext().accountStorage.getItem(key) === 'true', IMPORT_DRAWER_STORAGE_KEY);
    if (!(await importContent.isVisible())) {
        // Only wait for a save when the server state actually changes; an already saved open drawer needs none.
        const saved = alreadySavedOpen ? null : page.waitForResponse(response => response.ok() && savedOpenImportDrawer(response.request()), { timeout: 15000 });
        await page.locator('#SillyTavernImportSection > .inline-drawer-toggle:visible').first().click();
        await expect(importContent).toBeVisible();
        await expect.poll(drawerStorageOpen).toBe(true);
        await saved;
    }
    await expect.poll(drawerStorageOpen).toBe(true);
}

async function openRecoveryCard(page, { drawerInitiallyOpen = false } = {}) {
    await showAccountDataSettings(page);
    // The drawer state persists per account, so a previous run or another test can leave it open.
    const importContent = page.locator('#SillyTavernImportSection > .inline-drawer-content');
    if (drawerInitiallyOpen) {
        await expect(importContent).toBeVisible();
        await expect(page.locator('#SillyTavernImportSection > .inline-drawer-toggle:visible').first()).toHaveAttribute('aria-expanded', 'true');
    }
    if (!(await importContent.isVisible())) {
        await page.locator('#SillyTavernImportSection > .inline-drawer-toggle:visible').first().click();
    }
    await expect(importContent).toBeVisible();
    await expect(page.locator('#sb-roleplay-recovery')).toBeVisible();
    await page.locator('#sb-roleplay-recovery .sb-recovery-fallback-summary').click();
}

// Measures contrast inside the page so colour-mix and theme tokens resolve as the browser paints them.
function measureCard() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const rgba = value => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = '#000';
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = ([r, g, b]) => {
        const channel = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    const card = document.querySelector('#sb-roleplay-recovery');
    // Mark every button and measure in one task so the debounced search cannot clear the manual class first.
    for (const button of card.querySelectorAll('button')) button.classList.add('highlighted');
    const cardStyle = getComputedStyle(card);
    const cardFill = rgba(cardStyle.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : cardStyle.backgroundColor);
    const read = element => {
        const style = getComputedStyle(element);
        const fill = rgba(style.backgroundColor);
        const alpha = fill[3] / 255;
        const under = fill.map((value, index) => index < 3 ? Math.round(cardFill[index] * (1 - alpha) + value * alpha) : 255);
        return {
            contrast: contrast(rgba(style.color), under),
            background: style.backgroundColor,
            outlineStyle: style.outlineStyle,
            boxShadow: style.boxShadow,
        };
    };
    const byText = text => [...card.querySelectorAll('button, strong')].find(element => element.textContent.trim() === text);
    return {
        title: read(byText('Repair transferred data')),
        check: read(byText('Check transferred data')),
        repair: read(byText('Back up and repair')),
        reload: read(byText('Reload repaired account')),
    };
}

async function expectRecoveryCardReadable(page, style) {
    await page.evaluate(id => window.NeconyanShell.applyTheme(id), style);
    await page.waitForFunction(id => document.documentElement.dataset.sbTheme === id, style);
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
        for (const button of document.querySelectorAll('#sb-roleplay-recovery button')) {
            button.hidden = false;
            button.style.display = '';
        }
    });
    const card = page.locator('#sb-roleplay-recovery');
    for (const name of ['Check transferred data', 'Back up and repair', 'Reload repaired account']) {
        await expect(card.getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Back up and repair', 'Reload repaired account']) {
        await expect(card.getByRole('button', { name, exact: true })).toHaveClass(/menu_button_primary/);
    }
    await expect(card.getByRole('button', { name: 'Check transferred data', exact: true })).not.toHaveClass(/menu_button_primary/);

    await page.fill('#settingsSearch', 'transferred');
    await page.locator('#settingsSearch').dispatchEvent('change');
    await expect(card.getByRole('button', { name: 'Check transferred data', exact: true })).toHaveClass(/highlighted/);
    await expect(card.locator('strong.highlighted')).toHaveCount(1);

    const measured = await page.evaluate(measureCard);
    expect(measured.title.contrast).toBeGreaterThanOrEqual(4.5);
    expect(measured.check.contrast).toBeGreaterThanOrEqual(4.5);
    expect(measured.check.outlineStyle).toBe('solid');
    for (const primary of [measured.repair, measured.reload]) {
        expect(primary.contrast).toBeGreaterThanOrEqual(4.5);
        expect(primary.background).not.toBe('rgba(0, 0, 0, 0)');
        expect(primary.outlineStyle).toBe('solid');
    }
}

test.describe('settings search highlight and recovery buttons', () => {
    test.setTimeout(120000);

    for (const style of styles) {
        test(`stay readable with a search highlight in ${style}`, async ({ page }) => {
            await openRecoveryCard(page);
            await expectRecoveryCardReadable(page, style);
        });
    }

    test('stay readable with a search highlight in kittyless when Import & Restore is already open', async ({ page }) => {
        await persistImportDrawerOpen(page);
        await openRecoveryCard(page, { drawerInitiallyOpen: true });
        await expectRecoveryCardReadable(page, 'kittyless');
    });

    test('slate-flat secondary buttons have a visible face on the card', async ({ page }) => {
        await openRecoveryCard(page);
        await page.evaluate(() => window.NeconyanShell.applyTheme('slate-flat'));
        await page.waitForFunction(() => document.documentElement.dataset.sbTheme === 'slate-flat');
        await page.waitForTimeout(1000);
        const face = await page.evaluate(() => {
            const card = document.querySelector('#sb-roleplay-recovery');
            const button = [...card.querySelectorAll('button')].find(element => element.textContent.trim() === 'Check transferred data');
            const style = getComputedStyle(button);
            return { cardBackground: getComputedStyle(card).backgroundColor, background: style.backgroundColor, boxShadow: style.boxShadow };
        });
        expect(face.background).not.toBe(face.cardBackground);
        expect(face.boxShadow).not.toBe('none');
    });
});
