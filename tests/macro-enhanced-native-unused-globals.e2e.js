/* global window */
import fs from 'node:fs/promises';
import path from 'node:path';

import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { captureMacros, openMacros, selectMacroCharacter } from './macro-enhanced-native-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const GLOBALS = {
    lumia_personality_standard: 'I, Lumia, speak with my true voice',
    lumia_personality_neko: 'nya',
    pov: 'first person',
};

for (const phone of [false, true]) {
    test(`Remove unused clears leftover global variables after confirmation (${phone ? 'phone' : 'desktop'})`, async ({ app }, info) => {
        const presets = path.join(app.dataRoot, 'default-user', 'OpenAI Settings');
        await fs.mkdir(presets, { recursive: true });
        await fs.writeFile(path.join(presets, 'Uses pov.json'), JSON.stringify({ prompts: [{ content: 'Write in {{getglobalvar::pov}}.' }] }));

        const { page, workbench } = await openMacros(app, phone, {
            configureSettings: settings => {
                settings.extension_settings ??= {};
                settings.extension_settings.variables = { global: { ...GLOBALS } };
            },
        });
        const globals = workbench.locator('[data-me-globals]');
        await globals.locator('summary').click();
        await expect(globals.locator('summary')).toHaveText('Global variables (3)');
        const removeButton = globals.getByRole('button', { name: 'Remove unused', exact: true });
        await removeButton.scrollIntoViewIfNeeded();
        await captureMacros(page, info, `${phone ? 'phone' : 'desktop'}-unused-globals-before`);

        await removeButton.click();
        const dialog = page.locator('dialog[open]');
        await expect(dialog).toContainText('Remove 2 unused global variables?');
        await expect(dialog).toContainText('lumia_personality_neko, lumia_personality_standard');
        await expect(dialog).not.toContainText('pov,');
        await captureMacros(page, info, `${phone ? 'phone' : 'desktop'}-unused-globals-confirm`);
        await dialog.getByText('Yes', { exact: true }).click();

        await expect(globals.locator('summary')).toHaveText('Global variables (1)');
        await expect(workbench.locator('[data-me-globals-status]')).toHaveText('Removed 2 unused global variables.');
        await expect.poll(() => page.evaluate(() => Object.keys(window.SillyTavern.getContext().extensionSettings.variables.global))).toEqual(['pov']);
        await expect.poll(async () => {
            const saved = JSON.parse(await fs.readFile(path.join(app.dataRoot, 'default-user', 'settings.json'), 'utf8'));
            return Object.keys(saved.extension_settings.variables.global);
        }, { timeout: 15000 }).toEqual(['pov']);
        await globals.scrollIntoViewIfNeeded();
        await captureMacros(page, info, `${phone ? 'phone' : 'desktop'}-unused-globals-after`);
        expect(app.provider.calls).toHaveLength(0);
    });
}

test('Remove unused shows variable names as plain text', async ({ app }) => {
    const name = '<b>x</b> & "y"';
    const { page, workbench } = await openMacros(app, false, {
        configureSettings: settings => {
            settings.extension_settings ??= {};
            settings.extension_settings.variables = { global: { [name]: 'unused' } };
        },
    });
    const globals = workbench.locator('[data-me-globals]');
    await globals.locator('summary').click();
    await globals.getByRole('button', { name: 'Remove unused', exact: true }).click();

    const content = page.locator('dialog[open] .popup-content');
    await expect(content).toContainText('Remove 1 unused global variable?');
    await expect(content).toContainText(`Removal cannot be undone: ${name}`);
    await expect(content.locator('b')).toHaveCount(0);

    await page.locator('dialog[open]').getByText('Yes', { exact: true }).click();
    await expect(globals.locator('summary')).toHaveText('Global variables (0)');
    expect(await page.evaluate(() => Object.keys(window.SillyTavern.getContext().extensionSettings.variables.global))).toEqual([]);
});

test('Deleting a macro that came with a card shows its name as plain text', async ({ app }) => {
    const { account, page, workbench } = await openMacros(app);
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.writeExtensionField(context.characters.findIndex(character => character.avatar === avatar), 'MacroEnhanced', {
            customMacros: [{ id: 'from-card', name: '<b>x</b>', description: '', template: 'Hello', args: [], enabled: false }],
        });
    }, account.avatar);
    await selectMacroCharacter(page, account.avatar);
    await workbench.getByRole('tab', { name: 'My macros', exact: true }).click();
    await workbench.locator('[data-me-def-id="from-card"] [data-me-action="delete"]').click();

    const content = page.locator('dialog[open] .popup-content');
    await expect(content).toContainText('Delete {{<b>x</b>}}?');
    await expect(content.locator('b')).toHaveCount(0);

    await page.locator('dialog[open]').getByText('Yes', { exact: true }).click();
    await expect(workbench.locator('[data-me-def-id="from-card"]')).toHaveCount(0);
});
