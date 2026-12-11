/* global document, getComputedStyle, window */
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

const SEED_KEY = 'NeconyanAssistantSeed.v1';
const SIMPLE_KEY = 'NeconyanSimpleMode.v1';

/**
 * Loads the app as an account whose stored flags are the ones given, without touching what the server holds.
 * Saves are answered here and remembered, and assistant installs are recorded instead of creating characters.
 */
async function account(page, flags) {
    const state = { saved: {}, installs: [] };
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (typeof body.settings !== 'string') return route.fulfill({ response, json: body });
        const data = JSON.parse(body.settings);
        data.firstRun = false;
        const stored = { ...data.accountStorage };
        for (const key of [SEED_KEY, SIMPLE_KEY, 'NeconyanTutorialStatus.v1', 'NeconyanTutorialIndex.v1', 'NeconyanTutorialHidden.v1']) delete stored[key];
        for (const key of Object.keys(stored)) if (key.startsWith('neconyanAssistantGender:')) delete stored[key];
        data.accountStorage = { ...stored, ...flags, ...state.saved };
        await route.fulfill({ response, json: { ...body, settings: JSON.stringify(data) } });
    });
    await page.route('**/api/settings/save', async route => {
        let bytes = route.request().postDataBuffer();
        if (route.request().headers()['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
        const payload = JSON.parse(bytes.toString());
        state.saved = { ...payload.accountStorage };
        await route.fulfill({ json: {
            result: 'ok',
            version: Number(payload._version || 0) + 1,
            settingsRevision: Number(payload._settingsRevision || 0) + 1,
        } });
    });
    await page.route('**/api/characters/assistants/install', async route => {
        const { id } = route.request().postDataJSON();
        state.installs.push(id);
        await route.fulfill({ json: { id, avatar: `${id}.png`, spriteFolder: `assistants/${id}`, created: true, bundledVersion: 1 } });
    });
    return state;
}

async function ready(page) {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    // The intercepted settings carry no Quick Image Gen cache id, so its legacy import prompt can cover the page.
    const legacy = page.locator('dialog.popup[open]').filter({ hasText: 'Quick Image Gen found legacy browser-only settings' });
    await legacy.waitFor({ state: 'visible', timeout: 3000 }).then(() => legacy.getByRole('button', { name: 'Cancel', exact: true }).click(), () => {});
}

test.setTimeout(120_000);

const newAccount = { [SEED_KEY]: 'ask', [SIMPLE_KEY]: 'ask', 'NeconyanTutorialStatus.v1': 'pending', 'NeconyanTutorialIndex.v1': '0' };

for (const [name, viewport, hasTouch] of [['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 393, height: 852 }, true]]) {
    test.describe(`first run on ${name}`, () => {
        test.use({ viewport, hasTouch, isMobile: hasTouch });
        // A settings request still in flight when a test ends must not fail it.
        test.afterEach(async ({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

        test('a new account chooses how Miso, Taro and Nori look, then answers the Simple Mode question', async ({ page }) => {
            const state = await account(page, newAccount);
            await ready(page);
            const tour = page.locator('#neconyan-tour-coachmark');
            await expect(tour.locator('[data-tour-coach-title]')).toHaveText('Who would you like to meet?');
            await expect(tour.locator('[data-tour-coach-next]')).toBeHidden();
            const rows = tour.locator('.neconyan-tour-assistant-row');
            await expect(rows).toHaveCount(3);
            await expect(tour.locator('[data-tour-assistant][aria-pressed="true"]')).toHaveText(['Neutral', 'Neutral', 'Neutral']);

            // Every choice is a full-size target and nothing spills out of the card sideways.
            const fit = await tour.evaluate(card => {
                const bounds = card.getBoundingClientRect();
                const buttons = [...card.querySelectorAll('[data-tour-assistant], [data-tour-assistants-confirm]')].map(button => button.getBoundingClientRect());
                return {
                    inside: buttons.every(box => box.left >= bounds.left && box.right <= bounds.right),
                    shortest: Math.min(...buttons.map(box => box.height)),
                    sideways: card.querySelector('[data-tour-content]').scrollWidth - card.querySelector('[data-tour-content]').clientWidth,
                };
            });
            expect(fit.inside).toBe(true);
            expect(fit.shortest).toBeGreaterThanOrEqual(44);
            expect(fit.sideways).toBeLessThanOrEqual(1);

            const misoFemale = tour.locator('[data-tour-assistant="miso"][data-tour-assistant-gender="female"]');
            await misoFemale.click();
            await expect(misoFemale).toHaveAttribute('aria-pressed', 'true');
            await expect(tour.locator('[data-tour-assistant="miso"][aria-pressed="true"]')).toHaveCount(1);
            await expect(tour.locator('.neconyan-tour-assistant-row img').first()).toHaveAttribute('src', /female/);
            await tour.locator('[data-tour-assistant="taro"][data-tour-assistant-gender="male"]').click();

            await tour.locator('[data-tour-assistants-confirm]').click();
            await expect(tour.locator('[data-tour-coach-title]')).toHaveText('Want to keep things simple?');
            expect(state.installs).toEqual(['miso-female', 'taro-male', 'nori-neutral']);
            expect(state.saved[SEED_KEY]).toBe('done');

            await tour.locator('[data-tour-simple-mode-answer="on"]').click();
            await expect(tour.locator('[data-tour-coach-step]')).toHaveText('Step 1 of 3');
            await expect(page.locator('html')).toHaveClass(/neconyan-simple-mode/);

            // A reload does not ask or install again.
            await expect.poll(() => state.saved[SIMPLE_KEY]).toBe('on');
            await ready(page);
            await expect(tour.locator('[data-tour-coach-step]')).toHaveText(/^Step 1 of \d+$/);
            expect(state.installs).toHaveLength(3);
        });

        test('skipping the tour still brings all three in, as Neutral', async ({ page }) => {
            const state = await account(page, newAccount);
            await ready(page);
            const tour = page.locator('#neconyan-tour-coachmark');
            await expect(tour.locator('[data-tour-coach-title]')).toHaveText('Who would you like to meet?');
            await tour.locator('[data-tour-coach-skip]').click();
            await expect(tour).toHaveCount(0);
            await expect.poll(() => state.installs).toEqual(['miso-neutral', 'taro-neutral', 'nori-neutral']);
            await expect.poll(() => state.saved[SEED_KEY]).toBe('done');
        });

        test('an account from before this change is not asked and gets nothing installed', async ({ page }) => {
            const state = await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'pending', 'NeconyanTutorialIndex.v1': '0' });
            await ready(page);
            const tour = page.locator('#neconyan-tour-coachmark');
            await expect(tour.locator('[data-tour-coach-step]')).toHaveText(/^Step 1 of \d+$/);
            await expect(tour.locator('.neconyan-tour-assistant-row')).toHaveCount(0);
            await tour.locator('[data-tour-coach-skip]').click();
            await expect(tour).toHaveCount(0);
            await page.waitForTimeout(500);
            expect(state.installs).toEqual([]);
            expect(state.saved[SEED_KEY]).toBeUndefined();
        });

        test('Simple Mode keeps the character search within reach, under a plain name', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            await expect(page.locator('html')).toHaveClass(/neconyan-simple-mode/);
            const railButton = page.locator('#neconyan-workspace-rail .neconyan-rail-button[data-neconyan-route="botsearcher"]');
            await expect(railButton).toHaveAttribute('aria-label', 'Find characters');
            await expect(railButton.locator('span').first()).toHaveText('Find characters');
            const shown = route => page.locator(`#neconyan-workspace-rail .neconyan-rail-button[data-neconyan-route="${route}"]`)
                .evaluate(button => !button.hidden && getComputedStyle(button).display !== 'none');
            expect(await shown('botsearcher')).toBe(true);
            expect(await shown('persona')).toBe(true);
            expect(await shown('sampling')).toBe(false);

            const home = page.locator('.neconyan-home-intro .neconyan-home-actions');
            await expect(home.getByRole('button', { name: /^Import a character/ })).toBeVisible();
            // Every Home button keeps its icon, text and arrow inside its own edges, long second lines included.
            const spills = await home.evaluate(list => [...list.querySelectorAll(':scope > button')]
                .filter(button => button.getClientRects().length)
                .flatMap(button => {
                    const box = button.getBoundingClientRect();
                    return [...button.querySelectorAll(':scope > i.fa-solid, :scope > span')]
                        .filter(child => {
                            const part = child.getBoundingClientRect();
                            return part.left < box.left - 1 || part.right > box.right + 1;
                        })
                        .map(child => `${button.textContent.trim().slice(0, 24)}: ${child.className || child.tagName}`);
                }));
            expect(spills).toEqual([]);
            await home.getByRole('button', { name: /^Find characters online/ }).click();
            const search = page.locator('#sbbs_query');
            await expect(search).toBeVisible();
            // With Simple Mode on, a pasted card link is imported directly; the full interface reviews it first.
            await search.fill('https://chub.ai/characters/example/example-card');
            await expect(page.locator('#sbbs_go')).toHaveAttribute('aria-label', 'Import card URL');
        });

        test('Simple Mode opens Dialogue Colors and lets me add a speaker', async ({ page, isMobile }, info) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            const button = page.locator('#neconyan-workspace-rail [data-neconyan-route="dialogue-colors"]');
            await expect(button).toBeVisible();
            await expect(button).toHaveAccessibleName('Dialogue Colors');
            // Wait for the phone drawer to finish moving before measuring its contents.
            await button.click({ trial: true });
            const bounds = await button.evaluate(element => {
                const box = element.getBoundingClientRect();
                return { height: box.height, left: box.left, right: box.right, width: window.innerWidth };
            });
            if (isMobile) expect(bounds.height).toBeGreaterThanOrEqual(44);
            expect(bounds.left).toBeGreaterThanOrEqual(0);
            expect(bounds.right).toBeLessThanOrEqual(bounds.width);
            await page.addStyleTag({ content: '#toast-container, #nn-update-toast { visibility: hidden; }' });
            await page.screenshot({ path: info.outputPath('simple-dialogue-sidebar.png') });
            await button.click();
            const name = page.locator('#dc-add-name');
            await expect(name).toBeVisible();
            await name.fill('Simple Mode Test');
            await page.locator('#dc-add-btn').click();
            await expect(name).toHaveValue('');
            await expect(page.locator('#dc-ext')).toContainText('Simple Mode Test');
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
        });

        test('a moved Dialogue Colors button stays in its collapsed section without changing the saved layout', async ({ page, isMobile }) => {
            const orderKey = 'NeconyanWorkspaceRailOrder.v1';
            const sectionsKey = 'NeconyanWorkspaceRailSections.v1';
            const order = JSON.stringify({ enabled: false, advanced: ['dialogue-colors', 'presets'], removed: [] });
            const sections = JSON.stringify({ advanced: true, appearance: true });
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed', [orderKey]: order, [sectionsKey]: sections });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            const group = page.locator('#neconyan-workspace-rail [data-neconyan-advanced-nav]');
            const button = group.locator('[data-neconyan-route="dialogue-colors"]');
            await expect(group).toHaveAttribute('hidden', '');
            await expect(button).toBeVisible();
            await expect(group.locator('button').first()).toHaveAttribute('data-neconyan-route', 'dialogue-colors');
            const savedLayout = () => page.evaluate(async ([orderName, sectionsName]) => {
                const { accountStorage } = await import('/scripts/util/AccountStorage.js');
                return [accountStorage.getItem(orderName), accountStorage.getItem(sectionsName)];
            }, [orderKey, sectionsKey]);
            expect(await savedLayout()).toEqual([order, sections]);

            await page.evaluate(async () => (await import('/scripts/neconyan-simple-mode.js')).setSimpleModeEnabled(false));
            await expect(button).toBeHidden();
            await expect(page.locator('[data-neconyan-section-toggle="advanced"]')).toHaveAttribute('aria-expanded', 'false');
            expect(await savedLayout()).toEqual([order, sections]);
            await page.locator('[data-neconyan-section-toggle="advanced"]').click();
            await expect(button).toBeVisible();
        });

        test('a removed Dialogue Colors button stays removed in both modes', async ({ page, isMobile }) => {
            const order = JSON.stringify({ enabled: false, removed: ['dialogue-colors'] });
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed', 'NeconyanWorkspaceRailOrder.v1': order });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            const button = page.locator('#neconyan-workspace-rail [data-neconyan-route="dialogue-colors"]');
            await expect(button).toHaveAttribute('data-neconyan-rail-removed', '');
            await expect(button).toBeHidden();
            await page.evaluate(async () => (await import('/scripts/neconyan-simple-mode.js')).setSimpleModeEnabled(false));
            await expect(button).toBeHidden();
            expect(await page.evaluate(async () => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem('NeconyanWorkspaceRailOrder.v1'))).toBe(order);
        });

        test('with every feature shown the search keeps its own name and reviews cards first', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            const railButton = page.locator('#neconyan-workspace-rail .neconyan-rail-button[data-neconyan-route="botsearcher"]');
            await expect(railButton.locator('span').first()).toHaveText('BotSearcher');
            await page.locator('.neconyan-home-intro .neconyan-home-actions').getByRole('button', { name: /^Import a character/ }).click();
            await expect(page.locator('#sbbs_import_action')).toBeVisible();
            await page.locator('#sbbs_import_action').click();
            const search = page.locator('#sbbs_query');
            await search.fill('https://chub.ai/characters/example/example-card');
            await expect(page.locator('#sbbs_go')).toHaveAttribute('aria-label', 'Review card URL');
        });
        const openConnections = async (page, isPhone) => {
            if (isPhone) await page.getByRole('button', { name: 'Open menu' }).click();
            await page.locator('#neconyan-workspace-rail .neconyan-rail-button[data-neconyan-route="model"]').first().click();
            await expect(page.locator('#chat_completion_source')).toBeVisible();
        };

        test('Simple Mode shortens Connections to provider, key, model, Connect and Test', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            await openConnections(page, isMobile);
            const api = page.locator('#rm_api_block');
            const provider = page.locator('#chat_completion_source');
            const offered = () => provider.evaluate(select => [...select.options].filter(option => !option.hidden).map(option => option.value).sort());
            await expect(api).toHaveClass(/neconyan-connections-short/);
            // The shared test server may remember a provider from an earlier run.
            await provider.selectOption('openai');
            expect(await offered()).toEqual(['claude', 'custom', 'deepseek', 'makersuite', 'openai', 'openrouter']);
            await expect(provider.locator('option[value="custom"]')).toHaveText('Proxy or other');
            for (const hidden of ['.neconyan-model-saved', '#main-API-selector-block', '#prompt_post_processing_form']) {
                await expect(api.locator(hidden).first()).toBeHidden();
            }

            await provider.selectOption('openai');
            for (const kept of ['#api_key_openai', '#api_button_openai', '#test_api_button', '#openai_model_id']) {
                await expect(api.locator(kept).first()).toBeVisible();
            }
            await page.locator('#api_key_openai').fill('');
            await page.locator('#api_button_openai').click();
            await expect(page.locator('.toast-warning', { hasText: 'Paste your API key into the key box first' })).toBeVisible();

            await provider.selectOption('openrouter');
            const signIn = api.locator('.openrouter_authorize[data-source="openrouter"]');
            await expect(signIn).toBeVisible();
            expect(await signIn.evaluate(node => Boolean(node.closest('.neconyan-provider-connection')))).toBe(true);
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

            const more = api.locator('.neconyan-connections-more');
            await expect(more).toHaveText('More connection options');
            await more.click();
            await expect(more).toHaveText('Fewer connection options');
            await expect(api).not.toHaveClass(/neconyan-connections-short/);
            await expect(api.locator('#main-API-selector-block')).toBeVisible();
            expect((await offered()).length).toBeGreaterThan(6);
            // A provider outside the short list stays selectable once it is the saved one.
            await provider.selectOption('mistralai');
            await more.click();
            await expect(api).toHaveClass(/neconyan-connections-short/);
            expect(await offered()).toContain('mistralai');
            await provider.selectOption('openai');
            expect(await offered()).not.toContain('mistralai');
        });

        test('with every feature shown Connections is the full page', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            await openConnections(page, isMobile);
            const api = page.locator('#rm_api_block');
            await expect(api).not.toHaveClass(/neconyan-connections-short/);
            await expect(api.locator('.neconyan-connections-more')).toBeHidden();
            await expect(api.locator('#main-API-selector-block')).toBeVisible();
            await expect(page.locator('#chat_completion_source option[value="custom"]')).toHaveText('Custom (OpenAI-compatible)');
            expect(await api.locator('.openrouter_authorize[data-source="openrouter"]').evaluate(node => Boolean(node.closest('.neconyan-connection-tools')))).toBe(true);
        });

        test('Simple Mode has one Memory button that opens Story so far and still reaches Mewmory', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            await page.locator('#neconyan-workspace-rail [data-neconyan-simple-memory]').click();
            const story = page.locator('.neconyan-story-so-far');
            await expect(story.getByRole('heading', { name: 'Story so far' })).toBeVisible();
            await expect(story).toContainText('the LLM writes down what happened');
            const toggle = story.locator('[data-story-so-far-enabled]');
            await expect(toggle).toBeEnabled();
            const before = await toggle.isChecked();
            await toggle.click();
            await expect.poll(() => page.evaluate(() => window.NeconyanAgents.memoryShard.getState().enabled)).toBe(!before);
            await toggle.click();
            await expect.poll(() => page.evaluate(() => window.NeconyanAgents.memoryShard.getState().enabled)).toBe(before);
            await expect(story.locator('[data-story-so-far-summarise]')).toBeDisabled();
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
            await story.locator('[data-story-so-far-mewmory]').click();
            await expect(story).toBeHidden();
            await expect(page.locator('#mewmory-workspace')).toBeVisible();
        });

        test('with every feature shown the Simple Mode shortcuts are hidden', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-route="home"]').first()).toBeVisible();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-simple-memory]')).toBeHidden();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-simple-updates]')).toBeHidden();
        });

        test('Updates stays in Simple Mode and reaches the Git, ZIP and Android updaters', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            const repository = { supported: true, isRepo: true, branch: 'main', trackingBranch: 'origin/main',
                behind: 1, canUpdate: true, message: 'An update is ready.' };
            let status = { runtime: 'Node.js', version: { pkgVersion: '1.5.0' }, repository };
            let statusCode = 200;
            const checks = [], updates = [];
            await page.route('**/api/server-admin/status', route => {
                checks.push(route.request().postDataJSON());
                return route.fulfill({ status: statusCode, json: status });
            });
            await page.route(/\/api\/server-admin\/(update|zip-update)$/, route => {
                updates.push(new URL(route.request().url()).pathname);
                return route.fulfill({ json: { updated: false, message: 'Fixture update accepted.' } });
            });
            await ready(page);
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' });
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            const shortcut = page.locator('#neconyan-workspace-rail [data-neconyan-simple-updates]');
            await expect(shortcut).toHaveAccessibleName('Updates');
            await expect(shortcut).toBeVisible();
            const bounds = await shortcut.boundingBox();
            if (isMobile) expect(bounds.height).toBeGreaterThanOrEqual(44);
            await shortcut.click();
            const panel = page.locator('#sb-shell-panel-right-server');
            const refresh = panel.getByRole('button', { name: 'Check for updates', exact: true });
            const update = panel.locator('[data-sb-can-update]');
            await expect(panel).toBeVisible();
            await expect(update).toBeEnabled();
            await expect(page.locator('html')).toHaveClass(/neconyan-simple-mode/);
            if (isMobile) await expect(page.locator('body')).not.toHaveClass(/neconyan-rail-drawer-open/);
            for (const selector of ['#sb-branch-select', '.sb-server-folder-list', '.sb-server-source-details', '.sb-thumbnail-card', '.sb-server-config-editor', '#auto_stash_before_pull']) {
                await expect(panel.locator(selector)).toBeHidden();
            }
            await expect(panel.getByRole('button', { name: 'Restart server', exact: true })).toBeHidden();
            await refresh.click();
            await expect(update).toHaveAttribute('data-sb-update-mode', 'git');
            await expect(update).toBeEnabled();
            expect(checks.at(-1).forceRefresh).toBe(true);
            expect(updates).toEqual([]);
            await update.click();
            await expect(panel.getByText('Fixture update accepted.', { exact: true })).toBeVisible();
            expect(updates).toEqual(['/api/server-admin/update']);

            status = { ...status, repository: { supported: false, isRepo: false },
                release: { supported: true, checked: true, assetAvailable: true, canUpdate: true, latestVersion: '1.5.1', message: 'Neconyan v1.5.1 is available.' } };
            await refresh.click();
            await expect(update).toHaveAttribute('data-sb-update-mode', 'zip');
            await update.click();
            await expect(panel.getByText('Fixture update accepted.', { exact: true })).toBeVisible();
            expect(updates).toEqual(['/api/server-admin/update', '/api/server-admin/zip-update']);

            await page.evaluate(async () => {
                window.NeconyanAndroid = { installUpdate: (token, version) => {
                    if (token !== 'a'.repeat(64)) return false;
                    window.simpleModeApkVersion = version;
                    return true;
                } };
                const { installAndroidNativeBridge } = await import('/scripts/android-native-bridge.js');
                installAndroidNativeBridge('a'.repeat(64), window.location.origin);
            });
            status = { ...status, androidRelease: { supported: true, checked: true, assetAvailable: true, canUpdate: true,
                latestVersion: '1.5.1', architecture: 'arm64', message: 'Neconyan v1.5.1 is available.' } };
            await refresh.click();
            await expect(update).toHaveText('Update APK');
            await update.click();
            expect(await page.evaluate(() => window.simpleModeApkVersion)).toBe('1.5.1');
            expect(updates).toHaveLength(2);

            // A failed check remains readable, and does not leave an install button enabled.
            statusCode = 403;
            status = { error: 'Administrator access is required.' };
            await refresh.click();
            await expect(panel.getByText('Server tools are only available after an admin session is ready.', { exact: true })).toBeVisible();
            await expect(update).toBeDisabled();
            statusCode = 200;
            status = { runtime: 'Node.js', repository: { ...repository, hasLocalChanges: true, canUpdate: false } };
            await refresh.click();
            await expect(panel.getByText(/Update blocked while this checkout has local changes/)).toBeVisible();
            await expect(update).toBeDisabled();
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

            // The same panel returns to its full form as soon as Simple Mode is switched off.
            await page.evaluate(async () => (await import('/scripts/neconyan-simple-mode.js')).setSimpleModeEnabled(false));
            await expect(panel.locator('#sb-branch-select')).toBeVisible();
            await expect(panel.locator('.sb-server-source-details')).toBeVisible();
            await expect(panel.locator('.sb-thumbnail-card')).toBeVisible();
            await expect(panel.locator('.sb-server-config-editor')).toBeVisible();
            await expect(panel.locator('#auto_stash_before_pull')).toBeVisible();
            await expect(panel.getByRole('button', { name: 'Restart server', exact: true })).toBeVisible();
            await expect(shortcut).toBeHidden();
        });

        test('Simple Mode tucks away the pages and tabs a newcomer does not need, and never strands them there', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-quick-actions-tucked]')).toHaveText('Pin your favourite pages here with the pen.');
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-quick-actions-tucked]')).toBeVisible();

            // A page opened on purpose still opens; reopening the panel without naming a page lands on Connections.
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
            await expect(page.locator('#mewmory-workspace')).toBeVisible();
            await page.evaluate(() => {
                window.NeconyanShell.closeMewmory();
                document.getElementById('sb-left-shell-toggle').click();
            });
            await expect(page.locator('#sb-shell-tab-left-api')).toHaveClass(/is-active/);
            await expect(page.locator('#sb-shell-tab-left-api')).toBeVisible();
            await expect(page.locator('#sb-shell-tab-left-presets')).toBeVisible();
            for (const tab of ['sampling', 'advanced-formatting', 'mewmory']) {
                await expect(page.locator(`#sb-shell-tab-left-${tab}`)).toBeHidden();
            }

            await page.evaluate(() => window.NeconyanShell.openCharacters());
            await expect(page.locator('#sb_character_tab_groups')).toBeHidden();
            await expect(page.locator('#sb_character_tab_creator')).toBeHidden();
            await expect(page.locator('#sbca_drawer_button')).toBeHidden();
            expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
        });

        test('with every feature shown those pages and tabs are all there', async ({ page, isMobile }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-route="home"]').first()).toBeVisible();
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-quick-actions-tucked]')).toBeHidden();
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
            await page.evaluate(() => {
                window.NeconyanShell.closeMewmory();
                document.getElementById('sb-left-shell-toggle').click();
            });
            await expect(page.locator('#sb-shell-tab-left-mewmory')).toHaveClass(/is-active/);
            for (const tab of ['api', 'presets', 'sampling', 'advanced-formatting', 'mewmory']) {
                await expect(page.locator(`#sb-shell-tab-left-${tab}`)).toBeVisible();
            }
            await page.evaluate(() => window.NeconyanShell.openCharacters());
            await expect(page.locator('#sb_character_tab_groups')).toBeVisible();
            await expect(page.locator('#sb_character_tab_creator')).toBeVisible();
            await expect(page.locator('#sbca_drawer_button')).toBeVisible();
        });
    });
}
