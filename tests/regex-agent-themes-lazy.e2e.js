/* global window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because a chosen theme needs a real settings save.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const KEY = 'Neconyan-Regex-Agent-Themes';
const THEME_TOOLS = /Neconyan-Regex-Agent-Themes\/src\/(stock|apply|build|drift|preview|samples|interpolate|render\/\w+)\.js/;
const themeOf = page => page.evaluate(key => window.SillyTavern.getContext().extensionSettings[key]?.theme, KEY);
const run = (page, command) => page.evaluate(async command => String((await window.SillyTavern.getContext().executeSlashCommandsWithOptions(command)).pipe), command);
const openTool = page => page.evaluate(key => window.NeconyanShell.openIncludedTool(`third-party/${key}`), KEY);

const newAccount = (app, phone) => app.account({ phone, seedConversation: false, configureSettings(settings) {
    settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
} });

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`the theme tools load when they are first needed on ${device}`, async ({ app }) => {
        const account = await newAccount(app, phone);
        const loaded = new Set();
        account.context.on('request', request => {
            const file = THEME_TOOLS.exec(request.url())?.[1];
            if (file) loaded.add(file);
        });
        const page = await account.open({ workspace: false });
        expect([...loaded]).toEqual([]);
        expect(await themeOf(page)).toBe('stock');

        await openTool(page);
        await page.locator('#rat_toggle_browse').click();
        await expect(page.locator('#rat_drawer .rat-card').first()).toBeVisible({ timeout: 30000 });
        await expect(page.locator('#rat_drawer .rat-loading-note')).toHaveCount(0);
        expect([...loaded]).toContain('stock');

        await page.locator('#rat_theme_search').fill('rain');
        await page.locator('#rat_drawer [data-focus-key="stage-next"]').click();
        await page.locator('#rat_drawer [data-focus-key="stage-apply"]').click();
        await expect.poll(() => themeOf(page), { timeout: 30000 }).not.toBe('stock');
        const chosen = await themeOf(page);
        const settingsFile = path.join(app.dataRoot, 'default-user', 'settings.json');
        await expect.poll(async () => JSON.parse(await fs.readFile(settingsFile, 'utf8')).extension_settings[KEY]?.theme, { timeout: 30000 }).toBe(chosen);

        // Someone with a theme in use gets the tools during startup, as before.
        loaded.clear();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, null, { timeout: 60000 });
        expect([...loaded]).toContain('stock');
        expect(await themeOf(page)).toBe(chosen);

        expect(await run(page, '/rat-status')).not.toBe('');
        await run(page, '/rat-revert');
        expect(await themeOf(page)).toBe('stock');
        expect(app.navigationErrors).toEqual([]);
    });

    test(`the themes page recovers after its tools fail to load on ${device}`, async ({ app }) => {
        const account = await newAccount(app, phone);
        const blocked = /Neconyan-Regex-Agent-Themes\/src\/apply\.js/;
        await account.context.route(blocked, route => route.abort());
        const page = await account.open({ workspace: false });
        await openTool(page);
        const browse = page.locator('#rat_toggle_browse');
        await browse.click();
        await expect(page.locator('#rat_section_browse').getByText('The theme tools could not load. Close this section and open it again to retry.')).toBeVisible({ timeout: 30000 });

        await account.context.unroute(blocked);
        await browse.click();
        await browse.click();
        await expect(page.locator('#rat_drawer .rat-card').first()).toBeVisible({ timeout: 30000 });
        await expect(page.locator('#rat_drawer .rat-loading-note')).toHaveCount(0);
    });
}
