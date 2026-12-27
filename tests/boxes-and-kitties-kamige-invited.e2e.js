import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A library character invited into a story written ahead: they come along and can be talked to, with no model connected.

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`a character invited into Kneading You comes along on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', 'mira.png'), makeCharacterPng({ name: 'Mira', description: 'Mira keeps the harbour lantern lit.', personality: 'Steady and watchful.' }));

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Kneading You' }).first(), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        const row = cast.locator('[data-cast-key="mira.png"]');
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await expect(row.locator('.bk-cast-role-toggle')).toBeVisible();
        await cast.locator('.bk-cast-picker-hint').scrollIntoViewIfNeeded();
        await settle(page);
        await screenshot(page, info, `v12-invite-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
        await expect(row.locator('.bk-cast-role-toggle')).toHaveText('Main character');
        await expect(cast.locator('.bk-cast-picker-hint')).toContainText('no scenes of their own');

        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Mira' }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page--choices .bk-talk-lines .bk-plaque`).first()).toBeVisible();
        await settle(page);
        await screenshot(page, info, `v12-invite-talk-${size}`);
    });
}
