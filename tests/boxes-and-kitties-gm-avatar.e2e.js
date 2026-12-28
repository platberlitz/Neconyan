/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoice, goToChoicesPage, goToSetupStep, installStoryScreenshotArt, layoutProblems, openAccount, openMode, openStoryteller, press, screenshot, settle, storyScreenshot, tableState, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// The Game Master in the story: an opt-in companion with visible health and a
// small, never-refilled number of helps. Spending one is an ordinary choice.

test.describe.configure({ mode: 'serial' });

function avatarPanel(page) {
    return page.evaluate(() => {
        const panel = document.querySelector('#bk-root .bk-avatar');
        if (!panel) return null;
        return {
            alive: panel.dataset.bkAlive,
            name: panel.querySelector('.bk-avatar-name')?.textContent || '',
            stats: [...panel.querySelectorAll('.bk-avatar-stats li')].map(item => item.textContent),
        };
    });
}

async function showSheet(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
}

async function showStory(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='story']`), phone);
}

for (const device of ['phone', 'desktop']) {
    test(`Bella walks beside you on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);

        await beginCampaign(page, {
            phone,
            gm: 'bella',
            tier: 'housecat',
            length: 'short',
            beforeBegin: async () => {
                await goToSetupStep(page, 'gm', phone);
                const box = page.locator(`${ROOT} #bk-setup-gm-story`);
                await expect(box).not.toBeChecked();
                await expect(page.locator(`${ROOT} .bk-gm-story-note`)).toContainText('they can die');
                await box.scrollIntoViewIfNeeded();
                await press(page, page.locator(`${ROOT} .bk-gm-story label`), phone);
                await expect(box).toBeChecked();
                await goToSetupStep(page, 'terms', phone);
                await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('can fall like anyone else');
                expect(await layoutProblems(page)).toEqual([]);
                await screenshot(page, info, `${device}-gm-story-setup`);
            },
        });

        await screenshot(page, info, `${device}-no-connection-opening`);
        await showSheet(page, phone);
        await expect(page.getByRole('complementary', { name: 'Character sheet' })).toBeVisible();
        await settle(page);
        await expect.poll(() => avatarPanel(page)).toEqual({ alive: 'true', name: 'Bella', stats: ['Health 14 of 14', 'Help left: 3 of 3'] });
        await page.locator(`${ROOT} .bk-avatar`).evaluate(panel => panel.scrollIntoView({ block: 'center' }));
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-gm-story-sheet`);

        await showStory(page, phone);
        await goToChoicesPage(page, phone);
        const assist = page.locator(`${ROOT} .bk-plaque[data-bk-kind='assist']`);
        await expect(assist).toHaveCount(1);
        await expect(assist.locator('.bk-assist-tag')).toHaveText('Uses one help from your Game Master');
        await expect(assist).toContainText('Bella');
        await goToChoice(page, assist, phone);
        await screenshot(page, info, `${device}-gm-story-assist`);

        await press(page, assist, phone);
        if (await assist.getAttribute('data-bk-confirm') === 'true') await press(page, assist, phone);
        await expect.poll(async () => (await tableState(page)).phase, { timeout: 30000 }).not.toBe('narrating');

        await showSheet(page, phone);
        await expect.poll(async () => (await avatarPanel(page))?.stats?.[1]).toBe('Help left: 2 of 3');
        expect(await layoutProblems(page)).toEqual([]);
    });

    test(`the Envelope already has Mecha-Kris on ${device}`, async ({ app }, info) => {
        test.setTimeout(150000);
        const phone = device === 'phone';
        const scenario = 'the-pale-blue-envelope';
        await installStoryScreenshotArt(app, scenario);
        const personaAvatar = 'envelope-wren.png';
        try {
            const { page } = await openStoryteller(app, {
                phone, avatar: personaAvatar, name: 'Wren Ashdown', picture: 'nori-neutral',
                description: 'Wren mends old bound books and can talk to anybody across a counter.',
                opening: 'Shredded appeals are coming down past the corridor window like snow. Mecha-Kris stands outside flat 4B with a pale-blue notice in one hand and a foil parcel in the other, one bite of cold salmon still in it.\n\n‘Lockout at six,’ he says. ‘Tripled surcharge. Eleven cats.’ He turns the notice over and swears at the signature. Behind the plaster by the fuse box a kettle whistles, where there is no kettle.',
                next: 'Clatter holds out its tray for the reply, whatever the reply turns out to be. Two floors down somebody hits a pipe twice, and the whistle in the wall stops.\n\nMecha-Kris folds the notice along its old crease. ‘Right,’ he says. ‘Before I eat this.’',
            });
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await goToSetupStep(page, 'story', phone);
            const story = page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='the-pale-blue-envelope']`);
            await story.scrollIntoViewIfNeeded();
            await press(page, story, phone);
            await expect(story).toHaveAttribute('aria-checked', 'true');
            await storyScreenshot(page, info, scenario, phone, 'gallery');

            await goToSetupStep(page, 'gm', phone);
            const host = id => page.locator(`${ROOT} .bk-gm-card[data-bk-gm='${id}']`);
            const box = page.locator(`${ROOT} #bk-setup-gm-story`);
            await press(page, host('beau'), phone);
            await expect(box).toBeEnabled();
            const previous = await box.isChecked();
            await press(page, host('mecha-kris'), phone);
            await expect(box).toBeDisabled();
            await expect(box).toBeChecked();
            await expect(page.locator(`${ROOT} .bk-gm-story-note`)).toHaveText('Mecha-Kris is already in this story.');
            await screenshot(page, info, `${device}-envelope-written-host`);
            await press(page, host('beau'), phone);
            await expect(box).toBeEnabled();
            await expect(box).toBeChecked({ checked: previous });
            await press(page, host('mecha-kris'), phone);

            await goToSetupStep(page, 'character', phone);
            await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${personaAvatar}']`), phone);
            await expect(page.locator('#bk-setup-name')).toBeHidden();
            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
            await waitForChoices(page);
            await storyScreenshot(page, info, scenario, phone, 'opening');
            await showSheet(page, phone);
            expect(await avatarPanel(page)).toBeNull();
            await showStory(page, phone);
            await goToChoicesPage(page, phone);
            const choice = page.locator(`${ROOT} .bk-page--choices .bk-plaque:not([disabled]):not(.bk-offer)`).first();
            await goToChoice(page, choice, phone);
            await storyScreenshot(page, info, scenario, phone, 'choice');
            await press(page, choice, phone);
            if (await choice.getAttribute('data-bk-confirm') === 'true') await press(page, choice, phone);
            await waitForChoices(page);
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `${device}-envelope-first-choice`);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}

test('the Game Master stays behind the screen unless asked', async ({ app }) => {
    test.setTimeout(120000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { phone: false, tier: 'housecat', length: 'short' });
    expect(await avatarPanel(page)).toBeNull();
    await expect(page.locator(`${ROOT} .bk-plaque[data-bk-kind='assist']`)).toHaveCount(0);
});
