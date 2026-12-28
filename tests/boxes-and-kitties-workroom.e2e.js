import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { loadCampaign, listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { follow, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';
    test(`Parcel starts with Home choices, keeps edits for this telling and plays through the opening on ${device}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const home = { miso: 'male', taro: 'female', nori: 'neutral' };
        const keys = Object.fromEntries(Object.entries(home).map(([person, value]) => [`neconyanAssistantGender:${person}`, value]));
        const { page } = await openAccount(app, {
            phone,
            configureSettings: saved => { saved.accountStorage = { ...saved.accountStorage, ...keys }; },
        });
        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'The Parcel for Nobody' }).first(), phone);
        for (const [person, initial] of Object.entries(home)) {
            const name = person[0].toUpperCase() + person.slice(1);
            await expect(page.getByRole('combobox', { name, exact: true })).toHaveValue(initial);
        }
        await page.getByRole('combobox', { name: 'Miso', exact: true }).selectOption('female');
        await page.getByRole('combobox', { name: 'Taro', exact: true }).selectOption('neutral');
        await page.getByRole('combobox', { name: 'Nori', exact: true }).selectOption('male');
        await screenshot(page, info, `parcel-story-choices-${device}`);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        const user = path.join(app.dataRoot, 'default-user');
        const root = featureRoot(user);
        const [id] = listLiveCampaignIds(root);
        const read = () => loadCampaign(root, id, { repair: false });
        const chosen = { miso: 'female', taro: 'neutral', nori: 'male' };
        expect(read().campaign.frozen.storyGenders).toEqual(chosen);
        const on = () => read().state.kamige.scene.id;
        expect(on()).toBe('a-parcel-for-nobody');
        await screenshot(page, info, `parcel-opening-${device}`);
        for (let step = 0; step < 14 && on() === 'a-parcel-for-nobody'; step++) {
            await follow(page, () => playOne(page, phone, step));
            await settled(page);
        }
        expect(on()).toBe('signed-for');
        await screenshot(page, info, `parcel-next-scene-${device}`);
        const storage = JSON.parse(fs.readFileSync(path.join(user, 'settings.json'), 'utf8')).accountStorage;
        for (const [key, value] of Object.entries(keys)) expect(storage[key]).toBe(value);
        expect(read().campaign.frozen.storyGenders).toEqual(chosen);
    });
}
