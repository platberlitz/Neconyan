import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { commitEvents, loadCampaign, listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, STORY_SCREENSHOTS, chooseBest, goToChoice, goToChoicesPage, goToSetupStep, installStoryScreenshotArt, openAccount, openMode, press, screenshot, storyScreenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { checkTravellingInvite, closeStageCard, follow, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));
const personaAvatar = 'workroom-wren.png';

async function tableMenu(page, phone, item) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} ${item}`), phone);
}

function answerDialog(page, phone, name) {
    const dialog = page.locator('dialog.popup[open]').last();
    return press(page, dialog.getByRole('button', { name, exact: true }), phone);
}

async function captureQuietEnding(page, info, root, { scenario, phone, kamige = false, title }) {
    if (!STORY_SCREENSHOTS) return;
    const loaded = listLiveCampaignIds(root).map(id => loadCampaign(root, id, { repair: false }))
        .find(entry => entry?.state.status === 'active' && !entry.state.parked);
    const { campaign, state } = loaded;
    // Resume just before a choice with Resolve already spent, then let the normal turn seal the ending.
    commitEvents(root, campaign.id, state, [{
        type: 'effects.applied', turn: state.turn,
        data: { stage: 'outcome', effects: [{ type: 'resolve', value: -99, source: 'nerve' }] },
    }], { at: new Date().toISOString(), campaign });
    const mode = kamige ? 'kamige-maker' : 'boxes-and-kitties';
    await page.goto(new URL(`/?neconyanView=${mode}&campaign=${campaign.id}`, page.url()).href);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    if (kamige) {
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        const choice = page.locator(`${ROOT} .bk-page--choices :is(.bk-talk-chip, .bk-plaque-plain):not(.bk-my-party):not([disabled])`).first();
        await goToChoice(page, choice, phone);
        await press(page, choice, phone);
    } else {
        await waitForChoices(page);
        await chooseBest(page, phone);
    }
    const ending = page.locator(`${ROOT} .bk-ending[data-bk-ending="quiet"]`);
    await expect(ending.locator('.bk-ending-title')).toHaveText(title, { timeout: 30000 });
    await expect(ending.locator('.bk-ending-class, .bk-wax-class')).toHaveCount(0);
    await ending.locator('.bk-ending-plate').scrollIntoViewIfNeeded();
    await storyScreenshot(page, info, scenario, phone, 'ending');
}

test('playing an unedited Parcel build offers the Workroom choices', async ({ app }, info) => {
    test.setTimeout(120000);
    const phone = false;
    const { page } = await openAccount(app, {
        phone,
        configureSettings: saved => { saved.accountStorage = { ...saved.accountStorage, 'neconyanAssistantGender:taro': 'male' }; },
    });
    const root = campaignRoot(app);
    const { body: { build } } = await createBuild(root, { kind: 'kamige', scenarioId: 'the-parcel-for-nobody', sealed: false });
    await openKamige(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await press(page, page.locator(`${ROOT} [data-bk-scn-tab="mine"]`), phone);
    await press(page, page.locator(`${ROOT} [data-bk-build-play="${build.id}"]`), phone);
    const taro = page.getByRole('combobox', { name: 'Taro', exact: true });
    await expect(taro).toBeVisible();
    await expect(taro).toHaveValue('male');
    await taro.selectOption('neutral');
    await screenshot(page, info, 'parcel-build-story-choices');
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await settled(page);
    const [id] = listLiveCampaignIds(root);
    const { campaign } = loadCampaign(root, id, { repair: false });
    expect(campaign.frozen.scenario.source).toBe('build');
    expect(campaign.frozen.storyGenders.taro).toBe('neutral');
});

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';
    test(`Parcel starts with Home choices, keeps edits for this telling and plays through the opening on ${device}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const scenario = 'the-parcel-for-nobody';
        await installStoryScreenshotArt(app, scenario, { workroom: true });
        const home = { miso: 'male', taro: 'female', nori: 'neutral' };
        const keys = Object.fromEntries(Object.entries(home).map(([person, value]) => [`neconyanAssistantGender:${person}`, value]));
        const { page } = await openAccount(app, {
            phone,
            configureSettings: saved => { saved.accountStorage = { ...saved.accountStorage, ...keys }; },
        });
        fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', 'joss-finch.png'), makeCharacterPng({
            name: 'Joss Finch',
            description: 'A bookbinder who repairs the spines of the account books at the tram depot.',
            personality: 'Patient with tangled string, impatient with unfinished tea.',
        }));
        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'The Parcel for Nobody' }).first(), phone);
        await storyScreenshot(page, info, scenario, phone, 'gallery');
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
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        const row = cast.locator('[data-cast-key="joss-finch.png"]');
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await expect(row.locator('.bk-cast-role-toggle')).toHaveText('Main character');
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
        if (STORY_SCREENSHOTS) await closeStageCard(page, phone);
        await storyScreenshot(page, info, scenario, phone, 'opening');
        await screenshot(page, info, `parcel-opening-${device}`);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        await expect(choices.locator('.bk-my-party')).toHaveCount(0);
        for (const name of [/^Talk to Miso\b/, 'Ask Miso what the label says']) {
            const button = choices.getByRole('button', { name, includeHidden: true });
            await goToChoice(page, button, phone);
            await follow(page, () => press(page, button, phone), id);
        }
        await expect(page.locator(`${ROOT} .bk-story-pager`)).toContainText('Miso reads it out in the voice of a station announcer');
        const leave = choices.locator('.bk-talk-leave');
        await goToChoice(page, leave, phone);
        await follow(page, () => press(page, leave, phone), id);
        await settled(page);
        await checkTravellingInvite(page, phone, 'Joss Finch');
        if (STORY_SCREENSHOTS) {
            await goToChoice(page, choices.locator('[data-bk-kind="decision"]').first(), phone);
            await storyScreenshot(page, info, scenario, phone, 'choice');
        }
        if (phone) {
            await tableMenu(page, phone, '.bk-menu-save-once');
            await press(page, page.locator('#bk-saves [data-bk-slot="1"]'), phone);
            await expect(page.locator('#bk-saves .bk-saves-status')).toHaveText('Saved. You can load it any time, even after the story ends.');
            await answerDialog(page, phone, 'Close');
        }
        for (let step = 0; step < 14 && on() === 'a-parcel-for-nobody'; step++) {
            await follow(page, () => playOne(page, phone, step), id);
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

        if (phone) {
            await tableMenu(page, phone, '.bk-menu-load-save');
            await press(page, page.locator('#bk-saves [data-bk-slot="1"]'), phone);
            await answerDialog(page, phone, 'Load save');
            const active = () => listLiveCampaignIds(root).map(campaignId => loadCampaign(root, campaignId, { repair: false }))
                .find(loaded => loaded?.state.status === 'active' && !loaded.state.parked);
            await expect.poll(() => active()?.state.kamige.scene.id).toBe('a-parcel-for-nobody');
            await settled(page);
            expect(active().campaign.frozen.storyGenders).toEqual(chosen);
            await tableMenu(page, phone, '.bk-forfeit');
            await answerDialog(page, phone, 'Give up');
            await expect(page.locator(`${ROOT} .bk-finished`)).toBeVisible({ timeout: 30000 });
            await press(page, page.locator(`${ROOT} .bk-restart-btn`), phone);
            await answerDialog(page, phone, 'Start a new telling');
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await settled(page);
            expect(active().campaign.frozen.storyGenders).toEqual(chosen);
            expect(active().state.kamige.scene.id).toBe('a-parcel-for-nobody');
        }
        await captureQuietEnding(page, info, root, { scenario, phone, kamige: true, title: 'An Early Night' });
    });

    test(`Doors plays an opening and a checked turn with a live storyteller on ${device}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const scenario = 'doors-at-six';
        await installStoryScreenshotArt(app, scenario, { workroom: true });
        const opening = 'Wilf Halloran has come out across the wet cobbles to carry your box, and is telling you about the wiring instead. Osgood Pym looks up from the good bench. ‘Mind the step,’ he says, though the tram has already gone. Nell Rowan puts her repair bag down under the timetable and sorts through it: three hinges, a nail as crooked as a finger and several screws that have long since lost their threads.\n\nAcross the pavement a brick holds the door open. ‘The bottom hinge first,’ Nell says, still sorting the screws. There is happy shouting from two floors up.';
        const next = 'Wilf takes one corner of the box at last. Osgood lifts his cap to it, slowly, as if it were a passenger. Nell Rowan holds up the crooked nail, considers it, then puts it back in her pocket.\n\nThe rain has found the gap in the shelter roof. Somewhere up the stairs a cup meets a saucer with a clink, and someone laughs before the sound has finished.';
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
            const avatarDir = path.join(app.dataRoot, 'default-user', 'User Avatars');
            fs.mkdirSync(avatarDir, { recursive: true });
            fs.copyFileSync(new URL('../default/content/assistants/nori-neutral/portrait.png', import.meta.url), path.join(avatarDir, personaAvatar));
            const { account, page } = await openAccount(app, {
                phone,
                activeConnection: true,
                configureSettings: saved => {
                    saved.power_user.personas = { ...saved.power_user.personas, [personaAvatar]: 'Wren Ashdown' };
                    saved.power_user.persona_descriptions = {
                        ...saved.power_user.persona_descriptions,
                        [personaAvatar]: { description: 'Wren mends old bound books and keeps every piece of spare thread.', position: 0, appendices: [], activeAppendices: [] },
                    };
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings.openai_max_tokens = 300;
                    saved.oai_settings.openai_max_context = 256000;
                },
            });
            const invited = await account.context.request.post('/api/characters/create', {
                headers: account.headers,
                multipart: {
                    ch_name: 'Nell Rowan',
                    description: 'Nell repairs the cabinets at the workroom and always keeps a crooked nail.',
                    avatar: {
                        name: 'nell.png',
                        mimeType: 'image/png',
                        buffer: fs.readFileSync(new URL('../default/content/assistants/taro-female/portrait.png', import.meta.url)),
                    },
                },
            });
            expect(invited.ok(), await invited.text()).toBe(true);
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Doors at Six' }).first(), phone);
            await storyScreenshot(page, info, scenario, phone, 'gallery');
            await expect(page.getByRole('combobox', { name: 'Taro', exact: true })).toBeVisible();
            await goToSetupStep(page, 'character', phone);
            await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${personaAvatar}']`), phone);
            await press(page, page.locator(`${ROOT} .bk-setup-cast-drawer summary`), phone);
            const row = page.locator(`${ROOT} .bk-cast-picker-row`, { hasText: 'Nell Rowan' });
            await row.locator('.bk-cast-picker-check').check();
            await press(page, row.locator('.bk-cast-role-toggle'), phone);
            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            const root = campaignRoot(app);
            const [id] = listLiveCampaignIds(root);
            const read = () => loadCampaign(root, id, { repair: false });
            await expect.poll(() => prompts.some(prompt => /Open the story\./.test(prompt))).toBe(true);
            const askedToOpen = prompts.find(prompt => /Open the story\./.test(prompt));
            expect(askedToOpen).toContain('Wren Ashdown');
            expect(askedToOpen).toContain('Nell Rowan');
            expect(read().state.noFights).toBe(true);
            await storyScreenshot(page, info, scenario, phone, 'opening');
            await screenshot(page, info, `doors-opening-${device}`);
            const turn = read().state.turn;
            if (STORY_SCREENSHOTS) {
                await goToChoicesPage(page, phone);
                await storyScreenshot(page, info, scenario, phone, 'choice');
            }
            await chooseBest(page, phone);
            await expect.poll(() => read().state.turn, { timeout: 30000 }).toBeGreaterThan(turn);
            await waitForChoices(page);
            await expect.poll(() => prompts.some(prompt => /Narrate this turn:/.test(prompt))).toBe(true);
            expect(read().state.mode).not.toBe('battle');
            await screenshot(page, info, `doors-next-turn-${device}`);
            await captureQuietEnding(page, info, root, { scenario, phone, title: 'Tea for Four' });
        } finally {
            app.provider.mode.reply = null;
        }
    });
}
