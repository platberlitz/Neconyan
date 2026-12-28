import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { loadCampaign, listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, goToSetupStep, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { follow, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));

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
        const root = campaignRoot(app);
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
        const face = await page.request.get('/api/characters/assistants/miso-female/expressions/embarrassment');
        expect(face.ok()).toBe(true);
        expect(face.headers()['content-type']).toBe('image/webp');
        const storage = JSON.parse(fs.readFileSync(path.join(user, 'settings.json'), 'utf8')).accountStorage;
        for (const [key, value] of Object.entries(keys)) expect(storage[key]).toBe(value);
        expect(read().campaign.frozen.storyGenders).toEqual(chosen);
    });

    test(`Doors plays an opening and a checked turn with a live storyteller on ${device}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const opening = 'Miso leans across the workroom table. A strip of masking tape hangs from an ear, and there are five more stuck to the window.';
        const next = 'The folding chairs scrape on the floorboards. Nori puts a much-too-small piece of paper on the back of the largest one and smooths both corners.';
        const prompts = [];
        app.provider.mode.reply = body => {
            const prompt = body.messages.map(message => String(message.content || '')).join('\n');
            prompts.push(prompt);
            const content = /Open the story\./.test(prompt) ? opening : /Narrate this turn:/.test(prompt) ? next : '{}';
            return {
                id: `bk-workroom-${prompts.length}`, object: 'chat.completion', model: body.model,
                choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            };
        };
        try {
            const { page } = await openAccount(app, {
                phone,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings.openai_max_tokens = 300;
                    saved.oai_settings.openai_max_context = 256000;
                },
            });
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Doors at Six' }).first(), phone);
            await expect(page.getByRole('combobox', { name: 'Taro', exact: true })).toBeVisible();
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Wren Ashdown');
            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            const root = campaignRoot(app);
            const [id] = listLiveCampaignIds(root);
            const read = () => loadCampaign(root, id, { repair: false });
            await expect.poll(() => prompts.some(prompt => /Open the story\./.test(prompt))).toBe(true);
            expect(read().state.noFights).toBe(true);
            await screenshot(page, info, `doors-opening-${device}`);
            const turn = read().state.turn;
            await chooseBest(page, phone);
            await expect.poll(() => read().state.turn, { timeout: 30000 }).toBeGreaterThan(turn);
            await waitForChoices(page);
            await expect.poll(() => prompts.some(prompt => /Narrate this turn:/.test(prompt))).toBe(true);
            expect(read().state.mode).not.toBe('battle');
            await screenshot(page, info, `doors-next-turn-${device}`);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}
