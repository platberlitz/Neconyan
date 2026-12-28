import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, installStoryScreenshotArt, layoutProblems, openAccount, press, screenshot, settle, storyScreenshot } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, follow, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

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

    test(`a guest has a written part in Noon at Midnight on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const scenario = 'noon-at-midnight';
        await installStoryScreenshotArt(app, scenario);
        const { page } = await openAccount(app, { phone });
        fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', 'rowan-kite.png'), makeCharacterPng({
            name: 'Rowan Kite',
            description: 'A bicycle courier who carries a folding lamp on their belt.',
            personality: 'Makes room for people and remembers the names of their cats.',
        }));

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await goToSetupStep(page, 'story', phone);
        await press(page, page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='noon-at-midnight']`), phone);
        await storyScreenshot(page, info, scenario, phone, 'gallery');
        await goToSetupStep(page, 'gm', phone);
        await press(page, page.locator(`${ROOT} .bk-gm-card[data-bk-gm='mecha-kris']`), phone);
        await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
        await expect(page.locator('#bk-setup-gm-story')).toBeDisabled();

        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        await press(page, cast.locator('[data-cast-key="rowan-kite.png"] .bk-cast-picker-option'), phone);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        await expect(page.locator(`${ROOT} .bk-story-pager`)).toContainText('Rowan Kite has the next stool along and is already on a second boat of shrimp.');
        await storyScreenshot(page, info, scenario, phone, 'opening');
        await screenshot(page, info, `noon-first-scene-${size}`);

        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        await storyScreenshot(page, info, scenario, phone, 'choice');
        await follow(page, () => press(page, choices.getByRole('button', { name: /^Talk to Auntie\b/ }), phone));
        await follow(page, () => press(page, choices.getByRole('button', { name: 'Ask Berta who she is watching the stairs for' }), phone));
        await follow(page, () => press(page, choices.locator('.bk-talk-leave'), phone));
        await follow(page, () => press(page, choices.getByRole('button', { name: /Tell Mecha-Kris exactly how stupid the hat looks/ }), phone));
        await settled(page);
        await expect(choices.getByRole('button', { name: /Pull your stool in against Mecha-Kris/ })).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `noon-first-choice-${size}`);
    });
}
