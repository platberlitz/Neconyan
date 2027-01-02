/* global window, localStorage */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { openConnection, openStoryManuscript } from './story-mode-e2e-helpers.js';

test.use({ serviceWorkers: 'block' });

async function pickerFixture(page) {
    await isolateSettingsSaves(page, settings => {
        settings.accountStorage ??= {};
        settings.accountStorage.NeconyanStoryMode_editHintShown = '1';
    });
    await openQuietChatForSmoke(page);
    await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
    await openStoryManuscript(page);
    await page.evaluate(async () => {
        const root = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
        const api = await import(root + 'api.js');
        const { SETTINGS_KEY } = await import(root + 'core.js');
        const getContext = window.SillyTavern.getContext;
        const ctx = getContext();
        const profiles = ['active', 'B', 'C'].map(id => ({ id, name: id, api: id === 'active' ? 'custom' : id }));
        const extensionSettings = { ...ctx.extensionSettings, disabledExtensions: [],
            connectionManager: { selectedProfile: 'active', profiles },
            [SETTINGS_KEY]: { ...api.getSettings(), roleBindings: {
                selection: { connectionProfileId: 'removed-editor', presetName: 'Harbour <prose>', temperature: 0.4 },
                beats: { temperature: 0.7 },
            } },
        };
        const manager = (names, selected = '') => ({ getAllPresets: () => names, getSelectedPresetName: () => selected });
        let activePreset = 'Active original';
        const lists = { B: ['Shared', 'B only'], C: ['Shared', 'C only'] };
        const fixture = window.rolePicker = {
            pending: [], delayed: false, saves: 0, lists,
            bindings: () => api.getSettings().roleBindings,
            active: () => extensionSettings.connectionManager.selectedProfile,
            disableManager: () => extensionSettings.disabledExtensions.push('connection-manager'),
            emit: (name, detail) => ctx.eventSource.emit(ctx.eventTypes[name], detail),
            replaceSelection: binding => { extensionSettings[SETTINGS_KEY].roleBindings.selection = binding; },
            removeProfile: id => profiles.splice(profiles.findIndex(profile => profile.id === id), 1)[0],
        };
        window.SillyTavern.getContext = () => ({
            ...getContext(), extensionSettings, mainApi: 'active-backend',
            ConnectionManagerRequestService: { getSupportedProfiles: () => profiles },
            CONNECT_API_MAP: { ...ctx.CONNECT_API_MAP, B: { selected: 'B' }, C: { selected: 'C' }, custom: { selected: 'openai' } },
            getPresetManager: id => {
                if (id === 'openai') return manager(['Active original', 'Active alternate'], activePreset);
                const catalog = manager(lists[id] ?? []);
                if (!fixture.delayed || !lists[id]) return catalog;
                return { ...catalog, then: resolve => fixture.pending.push({ id, finish: names => resolve(manager(names)) }) };
            },
            executeSlashCommandsWithOptions: async command => {
                if (command !== '/preset "Active alternate"') throw new Error('Unexpected slash command');
                activePreset = 'Active alternate';
            },
            saveSettingsDebounced: () => { fixture.saves++; },
        });
    });
}

for (const [width, locale] of [[393, 'fr-fr'], [1280, 'en']]) {
    test.describe(`Role routing at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });
        test('shows and repairs unavailable values and rejects obsolete backend lists', async ({ page }) => {
            await page.addInitScript(language => localStorage.setItem('language', language), locale);
            await pickerFixture(page);
            const profile = page.locator('[data-sbstory-role=selection]');
            const preset = page.locator('[data-sbstory-role-preset=selection]');
            const unavailable = await page.evaluate(() => {
                const { t } = window.SillyTavern.getContext();
                return [t`Unavailable: ${'removed-editor'}`, t`Unavailable: ${'Harbour <prose>'}`];
            });
            const reopen = async () => {
                await page.keyboard.press('Escape');
                await expect(profile).toBeHidden();
                await openConnection(page, width === 393);
                await expect(profile).toBeVisible();
            };
            await openConnection(page, width === 393);
            await expect(profile).toHaveValue('removed-editor');
            await expect(preset).toHaveValue('Harbour <prose>');
            await expect(profile.locator('option:checked')).toHaveText(unavailable[0]);
            await expect(preset.locator('option:checked')).toHaveText(unavailable[1]);
            await expect(preset).toHaveAccessibleDescription(/.+/);
            await expect(page.locator('#sbstory-route-status-selection')).toBeVisible();
            await page.evaluate(async () => (await import('/scripts/i18n.js')).applyLocale());
            await reopen();
            await expect(preset.locator('option:checked')).toHaveText(unavailable[1]);
            expect(await page.evaluate(() => window.rolePicker.saves)).toBe(0);

            const activePreset = page.locator('.sbstory-route-preset');
            await expect(activePreset).toHaveValue('Active original');
            await activePreset.selectOption('Active alternate');
            await expect(activePreset).toHaveValue('Active alternate');
            await expect(preset).toHaveValue('Harbour <prose>');
            await preset.selectOption('');
            await expect(profile).toHaveValue('removed-editor');
            expect(await page.evaluate(() => window.rolePicker.bindings().selection)).toEqual({ connectionProfileId: 'removed-editor', temperature: 0.4 });
            await profile.selectOption('B');
            await expect(profile.locator('option[value="removed-editor"]')).toHaveCount(0);
            await preset.selectOption('Shared');
            await page.evaluate(() => { window.rolePicker.delayed = true; });
            await reopen();
            await expect.poll(() => page.evaluate(() => window.rolePicker.pending.map(job => job.id))).toEqual(['B']);
            await expect(preset).toHaveAttribute('aria-busy', 'true');
            await profile.selectOption('C');
            await profile.selectOption('B');
            await expect.poll(() => page.evaluate(() => window.rolePicker.pending.map(job => job.id))).toEqual(['B', 'C', 'B']);
            await page.evaluate(() => window.rolePicker.pending[2].finish(['Shared', 'B current']));
            await expect(preset).toHaveValue('');
            await preset.selectOption('B current');
            await page.evaluate(async () => {
                const fixture = window.rolePicker;
                fixture.pending[1].finish(['Shared', 'C stale']);
                fixture.pending[0].finish(['Shared', 'B obsolete']);
                fixture.delayed = false;
                await new Promise(resolve => window.requestAnimationFrame(resolve));
            });
            await expect(preset).toHaveValue('B current');
            await expect(preset.locator('option')).toHaveText([await page.evaluate(() => window.SillyTavern.getContext().translate('Profile default')), 'Shared', 'B current']);
            await profile.selectOption('C');
            await expect(preset).toHaveValue('');
            await preset.selectOption('Shared');
            const temperature = page.locator('[data-sbstory-role-temperature=selection]');
            const initialWrites = await page.evaluate(() => window.rolePicker.saves);
            expect(initialWrites).toBeGreaterThan(0);
            await temperature.fill('0.55');
            await page.evaluate(async () => {
                const fixture = window.rolePicker;
                fixture.lists.C = ['Renamed'];
                await fixture.emit('PRESET_RENAMED', { apiId: 'C', oldName: 'Shared', newName: 'Renamed' });
            });
            await expect(preset.locator('option[value="Renamed"]')).toHaveCount(1);
            await expect(temperature).toBeFocused();
            await expect(temperature).toHaveValue('0.55');
            expect(await page.evaluate(() => window.rolePicker.saves)).toBe(initialWrites);
            await temperature.press('Tab');
            expect(await page.evaluate(() => window.rolePicker.bindings().selection.temperature)).toBe(0.55);
            expect(await page.evaluate(() => window.rolePicker.saves)).toBeGreaterThan(initialWrites);
            await page.evaluate(async () => {
                const fixture = window.rolePicker;
                fixture.lists.C = [];
                await fixture.emit('PRESET_DELETED', { apiId: 'C', name: 'Renamed' });
            });
            await expect(preset.locator('option[value="Renamed"]')).toHaveCount(0);
            await expect(preset).toHaveValue('Shared');
            await expect(preset).toBeEnabled();
            await preset.selectOption('');
            await page.evaluate(async () => {
                const fixture = window.rolePicker;
                fixture.replaceSelection({ connectionProfileId: 'B', presetName: 'B only', temperature: 0.4 });
                await fixture.emit('SETTINGS_UPDATED');
            });
            await expect(profile).toHaveValue('B');
            await expect(preset).toHaveValue('B only');
            await expect(temperature).toHaveValue('0.4');
            await page.evaluate(async () => {
                const fixture = window.rolePicker;
                await fixture.emit('CONNECTION_PROFILE_DELETED', fixture.removeProfile('B'));
            });
            await expect(profile.locator('option:checked')).not.toHaveText('B');
            await expect(profile).toHaveValue('B');
            await expect(page.locator('#sbstory-route-status-selection')).toBeVisible();
            await profile.selectOption('C');
            await expect(profile).toHaveValue('C');
            await expect(preset).toHaveValue('');
            expect(await page.evaluate(() => [window.rolePicker.active(), window.rolePicker.bindings()])).toEqual([
                'active', { selection: { connectionProfileId: 'C', temperature: 0.4 }, beats: { temperature: 0.7 } },
            ]);
            await page.evaluate(() => window.rolePicker.disableManager());
            await reopen();
            await expect(profile).toHaveValue('C');
            await expect(page.locator('#sbstory-route-status-selection')).toBeVisible();
            await profile.selectOption('');
            await reopen();
            await expect(profile).toHaveValue('');
            await expect(preset).toBeDisabled();
            expect(await page.evaluate(() => window.rolePicker.bindings().selection)).toEqual({ temperature: 0.4 });
        });
    });
}
