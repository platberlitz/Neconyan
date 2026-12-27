import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToSetupStep, openAccount, openMode, openSetupExtra, openStudioTab, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// A press on a story setting changes that setting only, however old the screen it is pressed on.

const story = page => page.locator(`${ROOT} [data-bk-group="story"] .bk-story-controls`);
const flip = key => `[data-bk-story-toggle="${key}"]`;
const said = (panel, words) => expect(panel.locator('.bk-story-status')).toContainText(words, { timeout: 20000 });

async function openStorySettings(page) {
    await page.locator(`${ROOT} .bk-menu-button`).click();
    await page.locator(`${ROOT} .bk-menu .bk-studio-open`).click();
    await openStudioTab(page, 'notes', false);
    await expect(story(page)).toBeVisible({ timeout: 20000 });
}

/** A campaign on the table, and a way to read the story settings the server holds. */
async function openCampaign(app) {
    const { account, page } = await openAccount(app);
    await openMode(page);
    await beginCampaign(page);
    await waitForChoices(page);
    const read = async path => (await page.request.get(new URL(`/api/boxes-and-kitties/${path}`, page.url()).href)).json();
    const { id } = (await read('overview')).active[0];
    return { account, page, id, stored: async () => (await read(`campaigns/${id}`)).state.table.story };
}

test('a setting pressed on an older screen leaves the newer ones alone', async ({ app }) => {
    test.setTimeout(240000);
    const { account, page, id, stored } = await openCampaign(app);
    const older = await account.context.newPage();
    await older.goto(new URL(`/?neconyanView=boxes-and-kitties&campaign=${id}`, page.url()).href);
    await expect(older.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await older.addStyleTag({ content: '#nn-update-toast, #toast-container, #neconyan-tour-coachmark { display: none; }' });
    await openStorySettings(older);
    await openStorySettings(page);

    await story(page).locator(flip('nsfwMode')).click();
    await said(story(page), 'Saved');
    await story(page).locator('[data-bk-story-tone="angst"]').click();
    await expect.poll(async () => (await stored()).tones).toEqual(['angst']);
    await story(older).locator(flip('goonerMode')).click();
    await said(story(older), 'Saved');
    await story(older).locator('[data-bk-story-tone="comedy"]').click();
    await expect.poll(async () => [...(await stored()).tones].sort()).toEqual(['angst', 'comedy']);
    expect(await stored()).toMatchObject({ nsfwMode: true, goonerMode: true });
    // The older screen now shows what is saved, its own presses and the other screen's.
    for (const key of ['nsfwMode', 'goonerMode']) await expect(story(older).locator(flip(key))).toHaveAttribute('aria-checked', 'true');
    for (const tone of ['angst', 'comedy']) await expect(story(older).locator(`[data-bk-story-tone="${tone}"]`)).toHaveAttribute('aria-pressed', 'true');
});

test('settings opened again while a save is on its way show it and keep it', async ({ app }) => {
    test.setTimeout(240000);
    const { page, stored } = await openCampaign(app);
    await openStorySettings(page);
    let letGo;
    const held = new Promise(resolve => { letGo = resolve; });
    let asked = false;
    await page.route(url => url.pathname.endsWith('/table'), async route => {
        asked = true;
        await held;
        await route.continue();
    }, { times: 1 });
    await story(page).locator('[data-bk-story-focus]').selectOption('farce');
    await expect.poll(() => asked).toBe(true);
    await page.locator(`${ROOT} .bk-studio-back`).first().click();
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
    await openStorySettings(page);
    await expect(story(page).locator('[data-bk-story-focus]')).toHaveValue('none');
    letGo();
    await expect.poll(async () => (await stored()).focus).toBe('farce');
    await story(page).locator('[data-bk-story-tone="comedy"]').click();
    await expect.poll(async () => (await stored()).tones).toEqual(['comedy']);
    expect((await stored()).focus).toBe('farce');
    await expect(story(page).locator('[data-bk-story-focus]')).toHaveValue('farce');
});

test('a tone default refused in Setup because another screen changed one is saved by the next press', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app);
    await openMode(page);
    await page.locator(`${ROOT} .bk-new-game`).click();
    await goToSetupStep(page, 'rules', false);
    await openSetupExtra(page, 'story', false);
    const panel = page.locator(`${ROOT} [data-bk-setup-extra="story"] .bk-story-controls`);
    await panel.locator('[data-bk-story-editor] > summary').click();

    // Another screen saves a default of its own meanwhile.
    const settings = change => page.evaluate(async patch => {
        const { token } = await (await fetch('/csrf-token')).json();
        const call = async (method, body) => (await fetch('/api/boxes-and-kitties/settings', { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body })).json();
        const now = await call('GET');
        return patch ? call('PUT', JSON.stringify({ revision: now.revision, patch })) : now;
    }, change);
    await settings({ toneInstructionDefaults: { angst: 'Quiet rooms.' } });

    await panel.locator('[data-bk-story-edit-tone]').selectOption('comedy');
    await panel.locator('[data-bk-story-tone-text]').fill('Dry asides.');
    const save = panel.locator('[data-bk-story-action="save-default"]');
    await save.click();
    await said(panel, 'This changed on another screen. Check it, then save again.');
    await expect(save).toBeEnabled();
    await save.click();
    await said(panel, 'Comedy saved as your default for future stories.');
    expect((await settings()).values.toneInstructionDefaults).toMatchObject({ angst: 'Quiet rooms.', comedy: 'Dry asides.' });
});
