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
    const table = async () => (await read(`campaigns/${id}`)).state.table;
    return { account, page, id, read, table, stored: async () => (await table()).story };
}

/** The same campaign on a second screen. */
async function secondScreen({ account, page, id }) {
    const second = await account.context.newPage();
    await second.goto(new URL(`/?neconyanView=boxes-and-kitties&campaign=${id}`, page.url()).href);
    await expect(second.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await second.addStyleTag({ content: '#nn-update-toast, #toast-container, #neconyan-tour-coachmark { display: none; }' });
    return second;
}

test('a setting pressed on an older screen leaves the newer ones alone', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, stored } = campaign;
    const older = await secondScreen(campaign);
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

test('prose settings changed on an older screen leave the newer ones alone', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, read, table } = campaign;
    const older = await secondScreen(campaign);
    await openStorySettings(older);
    await openStorySettings(page);
    const prose = (screen, part) => screen.locator(`${ROOT} .bk-studio-prose-host ${part}`);

    await prose(page, '[data-bk-prose-director="minimal"]').click();
    await expect.poll(async () => (await table()).prose.directorStyle).toBe('minimal');
    await prose(page, '#bk-studio-prose-extra-names').fill('Draven');
    await prose(page, '.bk-prose-save').click();
    await expect.poll(async () => (await table()).prose.extraBannedNames).toEqual(['Draven']);
    await prose(page, '[data-bk-prose-toggle="proofreader"]').click();
    await expect.poll(async () => (await read('settings')).values.prose.polishMode).toBe('proofreader');

    await prose(older, '#bk-studio-prose-extra-names').fill('Sterling');
    await prose(older, '[data-bk-prose-grounded="on"]').click();
    await expect.poll(async () => (await table()).prose.groundedRules).toBe('on');
    expect((await table()).prose).toMatchObject({ directorStyle: 'minimal', polishMode: 'proofreader', extraBannedNames: ['Draven', 'Sterling'] });
    expect((await read('settings')).values.prose.polishMode).toBe('proofreader');
    await expect(prose(older, '[data-bk-prose-director="minimal"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(prose(older, '#bk-studio-prose-extra-names')).toHaveValue('Draven, Sterling');
});

test('Trope Guard changed on an older screen leaves the newer changes alone', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, table } = campaign;
    const older = await secondScreen(campaign);
    await openStorySettings(older);
    await openStorySettings(page);
    const guard = (screen, part) => screen.locator(`${ROOT} .bk-studio-trope-guard-host ${part}`);
    const chip = '.bk-tg-preset-chip >> nth=0';
    const preset = (await guard(older, chip).innerText()).trim();
    await guard(page, '.bk-tg-enabled-input').check();
    await guard(page, '.bk-tg-list-input').fill('smirks');
    await guard(page, '.bk-tg-mode-select').selectOption('prevent');
    await guard(page, '.bk-tg-save-btn').click();
    await expect.poll(async () => (await table()).tropeGuard.mode).toBe('prevent');

    await guard(older, '.bk-tg-list-input').fill('sudden storms');
    await guard(older, '.bk-tg-save-btn').click();
    await expect.poll(async () => (await table()).tropeGuard.tropes).toContain('sudden storms');
    expect((await table()).tropeGuard).toMatchObject({ enabled: true, mode: 'prevent', tropes: ['smirks', 'sudden storms'] });
    await expect(guard(older, '.bk-tg-mode-select')).toHaveValue('prevent');

    // A quick-add button adds to the list on screen.
    await guard(older, chip).click();
    await guard(older, '.bk-tg-save-btn').click();
    await expect.poll(async () => (await table()).tropeGuard.tropes).toEqual(['smirks', 'sudden storms', preset]);
});

test('a banned name allowed on an older screen leaves the newer ones allowed', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, read } = campaign;
    const older = await secondScreen(campaign);
    await openStorySettings(older);
    await openStorySettings(page);
    const allow = (screen, at) => screen.locator(`${ROOT} .bk-studio-prose-host .bk-prose-banned-toggle`).nth(at);
    const allowed = async () => (await read('settings')).values.globalAllowNames;
    const names = await Promise.all([0, 1].map(at => allow(page, at).getAttribute('data-bk-banned-name')));
    await allow(page, 0).click();
    await expect.poll(allowed).toEqual([names[0]]);
    await allow(older, 1).click();
    await expect.poll(allowed).toEqual(names);
    await expect(allow(older, 0)).toHaveAttribute('aria-pressed', 'true');
});

test('a look changed on an older screen leaves the newer changes alone', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, id, read } = campaign;
    const older = await secondScreen(campaign);
    const field = (screen, name, value) => screen.locator(`${ROOT} .bk-studio [data-bk-field="${name}"] [data-bk-value="${value}"]`);
    const looks = { account: async () => (await read('settings')).ui, adventure: async () => (await read(`campaigns/${id}/look`)).ui };
    for (const screen of [older, page]) {
        await openStorySettings(screen);
        await openStudioTab(screen, 'stage-type', false);
    }
    await field(page, 'stage.height', 'tall').click();
    await expect.poll(async () => (await looks.account())?.overrides?.stage?.height).toBe('tall');
    await field(older, 'type.measure', 'wide').click();
    await expect.poll(async () => (await looks.account())?.overrides?.type?.measure).toBe('wide');
    expect((await looks.account()).overrides.stage.height).toBe('tall');
    await expect(field(older, 'stage.height', 'tall')).toHaveAttribute('aria-pressed', 'true');

    // The same for a look the adventure keeps for itself.
    await older.close();
    await openStudioTab(page, 'layout', false);
    await page.locator(`${ROOT} .bk-studio-campaign-scope`).click();
    await openStudioTab(page, 'stage-type', false);
    await expect.poll(async () => (await looks.adventure())?.overrides?.stage?.height).toBe('tall');
    const third = await secondScreen(campaign);
    await openStorySettings(third);
    await openStudioTab(third, 'stage-type', false);
    await field(page, 'stage.height', 'short').click();
    await expect.poll(async () => (await looks.adventure()).overrides.stage.height).toBe('short');
    await field(third, 'type.measure', 'narrow').click();
    await expect.poll(async () => (await looks.adventure()).overrides.type?.measure).toBe('narrow');
    expect((await looks.adventure()).overrides.stage.height).toBe('short');
    await expect(field(third, 'stage.height', 'short')).toHaveAttribute('aria-pressed', 'true');
    expect((await looks.account()).overrides.stage.height).toBe('tall');
});

test('two screens changing one untouched section of a look keep both changes', async ({ app }) => {
    test.setTimeout(300000);
    const campaign = await openCampaign(app);
    const { page, id, read } = campaign;
    const field = (screen, name, value) => screen.locator(`${ROOT} .bk-studio [data-bk-field="${name}"] [data-bk-value="${value}"]`);
    const stages = {
        account: async () => (await read('settings')).ui?.overrides?.stage,
        adventure: async () => (await read(`campaigns/${id}/look`)).ui?.overrides?.stage,
    };
    const open = async screen => {
        await openStorySettings(screen);
        await openStudioTab(screen, 'stage-type', false);
    };
    await open(page);
    for (const [name, stage] of Object.entries(stages)) {
        if (name === 'adventure') {
            await openStudioTab(page, 'layout', false);
            await page.locator(`${ROOT} .bk-studio-campaign-scope`).click();
            await openStudioTab(page, 'stage-type', false);
        }
        const older = await secondScreen(campaign);
        await open(older);
        await field(page, 'stage.height', 'tall').click();
        await expect.poll(stage).toEqual({ height: 'tall' });
        await field(older, 'stage.spriteBias', 'left').click();
        await expect.poll(stage).toEqual({ height: 'tall', spriteBias: 'left' });
        await expect(field(older, 'stage.height', 'tall')).toHaveAttribute('aria-pressed', 'true');
        // This screen has not seen the second change: putting its own back leaves that one.
        await field(page, 'stage.height', 'standard').click();
        await expect.poll(stage).toEqual({ spriteBias: 'left' });
        // A change whose save fails goes with the next one.
        await page.route(url => /\/(settings|ui|look)$/.test(url.pathname), route => (route.request().method() === 'PUT' ? route.abort() : route.fallback()));
        const failed = page.waitForEvent('requestfailed', { timeout: 20000 });
        await field(page, 'stage.height', 'short').click();
        await failed;
        await page.unrouteAll();
        await field(page, 'stage.spriteBias', 'centre').click();
        await expect.poll(stage).toEqual({ height: 'short' });
        await field(page, 'stage.height', 'standard').click();
        await expect.poll(async () => await stage() ?? {}).toEqual({});
        await older.close();
    }
});

test('lengths changed elsewhere show after a save here, and typed text stays', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, table, id, read } = campaign;
    const older = await secondScreen(campaign);
    await openStorySettings(older);
    await openStorySettings(page);
    const length = screen => story(screen).locator('[data-bk-campaign-length]');
    const state = async () => (await read(`campaigns/${id}`)).state;
    await length(page).selectOption('epic');
    await expect.poll(async () => (await state()).length).toBe('epic');
    await story(page).locator('[data-bk-story-pace="targetWords"]').selectOption('long');
    await expect.poll(async () => (await table()).story.targetWords).toBe(500);
    await story(page).locator('[data-bk-story-pace="minExchanges"]').selectOption('rich');
    await expect.poll(async () => (await table()).story.minExchanges).toBe(12);

    const box = story(older).locator('[data-bk-story-tone-text]');
    await story(older).locator('[data-bk-story-editor]').evaluate(node => { node.open = true; });
    await box.fill('Dry asides.');
    await story(older).locator(flip('nsfwMode')).click();
    await said(older, 'Saved');
    await expect(length(older)).toHaveValue('epic');
    await expect(story(older).locator('[data-bk-story-pace="targetWords"]')).toHaveValue('long');
    await expect(story(older).locator('[data-bk-story-pace="minExchanges"]')).toHaveValue('rich');
    await expect(box).toHaveValue('Dry asides.');
});

test('automatic art changed on an older screen leaves the newer switch alone', async ({ app }) => {
    test.setTimeout(240000);
    const campaign = await openCampaign(app);
    const { page, table } = campaign;
    const older = await secondScreen(campaign);
    const auto = (screen, words) => screen.locator(`${ROOT} .bk-as-checks .bk-as-check`, { hasText: words }).locator('input');
    for (const screen of [older, page]) {
        await screen.locator(`${ROOT} .bk-menu-button`).click();
        await screen.locator(`${ROOT} .bk-menu .bk-asset-studio-open`).click();
        await screen.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`).click();
        await screen.locator(`${ROOT} .bk-as-tab[data-bk-source='qig']`).click();
        await expect(auto(screen, 'scene backgrounds')).toBeEnabled({ timeout: 20000 });
    }
    const before = (await table()).autoArt;
    await auto(page, 'scene backgrounds').click();
    await expect.poll(async () => (await table()).autoArt.backgrounds).toBe(!before.backgrounds);
    await auto(older, 'character sprites').click();
    await expect.poll(async () => (await table()).autoArt.sprites).toBe(!before.sprites);
    expect((await table()).autoArt.backgrounds).toBe(!before.backgrounds);
    await expect(auto(older, 'scene backgrounds')).toBeChecked({ checked: !before.backgrounds });
});
