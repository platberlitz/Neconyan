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
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && /\/drafts\/[^/]+\/begin$/.test(new URL(response.url()).pathname)),
            press(page, page.locator(`${ROOT} .bk-begin`), phone),
        ]);
        const { campaignId } = await begun.json();
        const route = `/api/boxes-and-kitties/campaigns/${campaignId}`;
        const state = async () => (await (await page.request.get(route)).json()).state;
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const party = choices.getByRole('button', { name: 'My party', exact: true });
        const before = await state();
        while (!await party.count()) {
            const move = choices.getByRole('group', { name: 'Move on', exact: true }).getByRole('button').first();
            await press(page, move, phone);
            await settled(page);
            await goToChoicesPage(page, phone);
            expect((await state()).turn).toBeLessThan(before.turn + 5);
        }
        const scene = await state();
        const take = name => screenshot(page, info, `kamige-my-party-${name}-${size}`);
        await take('choices');
        await press(page, party, phone);
        const chat = page.getByRole('dialog', { name: 'My party' });
        await expect(chat.getByText('This chat takes no turn and changes no answers.')).toBeVisible();
        await take('picker');
        await press(page, chat.getByRole('button', { name: /Mira.*Travelling/ }), phone);
        await expect(chat.getByText('Patience', { exact: true })).toBeVisible();
        const line = 'I used to count the lanterns on the way home.';
        await chat.getByRole('textbox', { name: 'Your words' }).fill(line);
        await press(page, chat.getByRole('button', { name: 'Send', exact: true }), phone);
        await expect(chat.locator('.bk-party-chat-pages')).toContainText(line);
        const next = chat.getByRole('button', { name: 'Next', exact: true });
        await press(page, next, phone);
        if (await chat.locator('.bk-party-chat-pages').getByText(line).count()) await press(page, next, phone);
        await expect(chat.locator('.bk-party-chat-pages')).toContainText('I hear you.');
        await expect(chat.locator('.bk-party-chat-pages')).toContainText('Mira');
        await take('reply');
        await press(page, chat.getByRole('button', { name: 'Leave', exact: true }), phone);
        await expect(chat).toHaveCount(0);
        const after = await state();
        expect(after).toMatchObject({ turn: scene.turn, clocks: scene.clocks, choices: scene.choices });
        expect(after.kamige.myParty.log.at(-1)).toMatchObject({ player: line, name: 'Mira' });
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Mira' }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page--choices .bk-talk-lines .bk-plaque`).first()).toBeVisible();
        await settle(page);
        await screenshot(page, info, `v12-invite-talk-${size}`);
        await press(page, choices.getByRole('button', { name: 'Leave', exact: true }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        const move = choices.getByRole('group', { name: 'Move on', exact: true }).getByRole('button').first();
        await press(page, move, phone);
        await settled(page);
        await expect.poll(async () => (await state()).kamige.scene?.title).not.toBe(scene.kamige.scene.title);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await expect(choices).toBeVisible();
        await take('next-scene');
    });
}
