/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    layoutProblems,
    openAccount,
    openMode,
    press,
    screenshot,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Play again: a sealed record starts a separate copy from the beginning or its saved checkpoint,
// the dialog defaults to Cancel, and the original record stays in the archive.

test.describe.configure({ mode: 'serial' });

async function openTableMenu(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible({ timeout: 5000 });
}

async function saveOnce(page, phone) {
    await openTableMenu(page, phone);
    await press(page, page.locator(`${ROOT} .bk-menu-save-once`), phone);
    await expect(page.locator('#bk-save-confirm')).toBeVisible({ timeout: 10000 });
    await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
    await expect(page.locator('#bk-save-confirm')).toHaveCount(0, { timeout: 15000 });
}

async function forfeit(page, phone) {
    await openTableMenu(page, phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-forfeit`), phone);
    const confirm = page.locator('dialog.popup .popup-button-ok').last();
    await expect(confirm).toBeVisible({ timeout: 10000 });
    await press(page, confirm, phone);
    await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible({ timeout: 30000 });
}

function archiveState(page) {
    return page.evaluate(async () => {
        const response = await fetch('/api/boxes-and-kitties/archive', { credentials: 'same-origin' });
        const data = await response.json();
        return (data.items || []).map(item => ({ id: item.id, restartedFrom: item.restartedFrom ?? null }));
    });
}

function liveRows(page) {
    return page.evaluate(async () => {
        const response = await fetch('/api/boxes-and-kitties/overview', { credentials: 'same-origin' });
        const data = await response.json();
        return (data.active || []).map(row => ({ id: row.id, turn: row.turn, restartedFrom: row.restartedFrom ?? null }));
    });
}

async function expectRestartDialog(page, { fromSave }) {
    const dialog = page.locator('#bk-restart-confirm');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await expect(dialog).toContainText('Play this adventure again?');
    await expect(dialog).toContainText('Hall of Records');
    await expect(dialog.locator('input[name=\'bk-restart-point\'][value=\'beginning\']')).toBeChecked();
    const saved = dialog.locator('input[name=\'bk-restart-point\'][value=\'save\']');
    if (fromSave) {
        await expect(saved).toBeEnabled();
    } else {
        await expect(saved).toBeDisabled();
        await expect(dialog).toContainText('No checkpoint was saved');
    }
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('popup-button-cancel'))).toBe(true);
    await expect(page.locator('dialog.popup .popup-button-ok').last()).toHaveText(/Start copy/);
    expect(await layoutProblems(page)).toEqual([]);
}

test('Play again on desktop: Escape keeps the record, the Chronicle starts a copy from the beginning', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { phone: false, name: 'Wren Ashdown' });
    await forfeit(page, false);

    const ending = page.locator(`${ROOT} .bk-ending-actions .bk-restart-btn`);
    await expect(ending).toBeVisible({ timeout: 15000 });
    await expect(ending).toHaveText(/Play again/);
    expect(await layoutProblems(page)).toEqual([]);
    await ending.scrollIntoViewIfNeeded();
    await screenshot(page, info, 'desktop-ending-play-again');

    const [sealed] = await archiveState(page);
    expect(sealed).toBeTruthy();

    await press(page, ending, false);
    await expectRestartDialog(page, { fromSave: false });
    await screenshot(page, info, 'desktop-play-again-dialog');
    await page.keyboard.press('Escape');
    await expect(page.locator('#bk-restart-confirm')).toHaveCount(0, { timeout: 10000 });
    await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible();
    expect(await liveRows(page)).toEqual([]);

    await press(page, page.locator(`${ROOT} .bk-open-chronicle`), false);
    await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 15000 });
    await expect(page.locator(`${ROOT} .bk-chronicle-keep`)).toBeVisible();
    const fromChronicle = page.locator(`${ROOT} .bk-chronicle-actions .bk-chronicle-restart`);
    await expect(fromChronicle).toBeVisible();
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'desktop-chronicle-play-again');

    await press(page, fromChronicle, false);
    await expectRestartDialog(page, { fromSave: false });
    await press(page, page.locator('dialog.popup .popup-button-ok').last(), false);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);

    const rows = await liveRows(page);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(sealed.id);
    expect(rows[0].restartedFrom).toMatchObject({ campaignId: sealed.id, point: 'beginning' });
    expect((await archiveState(page)).map(item => item.id)).toEqual([sealed.id]);
});

test('Play again on phone: a saved checkpoint starts a copy at the saved turn', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true, contextOptions: { deviceScaleFactor: 3 } });
    await openMode(page);
    await beginCampaign(page, { phone: true, name: 'Pip Marlowe' });
    await saveOnce(page, true);
    const savedTurn = (await liveRows(page))[0].turn;
    await forfeit(page, true);

    const ending = page.locator(`${ROOT} .bk-ending-actions .bk-restart-btn`);
    await expect(ending).toBeVisible({ timeout: 15000 });
    expect(await layoutProblems(page)).toEqual([]);
    await ending.scrollIntoViewIfNeeded();
    await screenshot(page, info, 'phone-ending-play-again');

    const [sealed] = await archiveState(page);
    await press(page, ending, true);
    await expectRestartDialog(page, { fromSave: true });
    const saved = page.locator('#bk-restart-confirm input[name=\'bk-restart-point\'][value=\'save\']');
    await press(page, page.locator('#bk-restart-confirm .bk-park-option:has(input[value=\'save\'])'), true);
    await expect(saved).toBeChecked();
    await screenshot(page, info, 'phone-play-again-dialog');
    await page.keyboard.press('Escape');
    await expect(page.locator('#bk-restart-confirm')).toHaveCount(0, { timeout: 10000 });
    await press(page, page.locator(`${ROOT} .bk-open-chronicle`), true);
    const fromChronicle = page.locator(`${ROOT} .bk-chronicle-actions .bk-chronicle-restart`);
    await expect(fromChronicle).toBeVisible({ timeout: 15000 });
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'phone-chronicle-play-again');
    await press(page, fromChronicle, true);
    await expectRestartDialog(page, { fromSave: true });
    await press(page, page.locator('#bk-restart-confirm .bk-park-option:has(input[value=\'save\'])'), true);
    await expect(saved).toBeChecked();
    await press(page, page.locator('dialog.popup .popup-button-ok').last(), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);

    const rows = await liveRows(page);
    expect(rows).toHaveLength(1);
    expect(rows[0].turn).toBe(savedTurn);
    expect(rows[0].restartedFrom).toMatchObject({ campaignId: sealed.id, point: 'save' });
    expect((await archiveState(page)).map(item => item.id)).toEqual([sealed.id]);
    expect(await layoutProblems(page)).toEqual([]);
});
