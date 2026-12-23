/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { APP_URL, dismissOnboardingIfPresent, isolateSettingsSaves, settleCssTransitions } from './chat-scroll-regression-helpers.js';
import {
    FAMILY, MY_PROMPT_ID, NAME_16, NAME_17, NAME_18, editedCopy16, ethereality, manifestWith17, pristine16, promptById,
    promptByName, simulated17, simulated18, stamped,
} from './preset-update-fixtures.js';
import { buildManifest } from '../public/scripts/preset-update.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

const OTHER = 'The Ethereality Express 1.1';
const COPY = 'My evening preset';
const COPY_17 = `${NAME_17} (mine)`;
const VIEWS = [
    ['phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }],
    ['desktop', { viewport: { width: 1280, height: 900 } }],
];

const sourcesFor17 = {
    manifest: manifestWith17(),
    answer: from => ({ base: from === '16.0' ? pristine16() : null, incoming: simulated17().preset, maps: simulated17().maps }),
};
const sourcesFor18 = {
    manifest: buildManifest([{
        id: FAMILY, name: 'Pura\'s Director Preset', namePattern: '^Pura\'s Director Preset (\\d+(?:\\.\\d+)*)', latest: '18.0',
        versions: [
            { version: '16.0', name: NAME_16, preset: pristine16() },
            { version: '17.0', name: NAME_17, preset: simulated17().preset },
            { version: '18.0', name: NAME_18, preset: simulated18().preset },
        ],
    }]),
    answer: () => ({ base: pristine16(), incoming: simulated18().preset, maps: simulated18().maps }),
};

const notice = page => page.locator('#nn-preset-update-notice');
const dialog = page => page.locator('dialog.popup[open]', { has: page.locator('.nn-preset-update') });
const card = (page, name) => dialog(page).locator('article.nn-preset-update-card', { has: page.locator('h4', { hasText: name }) });
const drawer = (page, name) => dialog(page).locator('.nn-preset-update-drawer-head', { hasText: name });
const railDot = page => page.locator('#neconyan-workspace-rail [data-neconyan-route="presets"] #nn-preset-update-dot-rail');
const tabDot = page => page.locator('#sb-shell-tab-left-presets #nn-preset-update-dot-tab');

async function waitForPresets(page) {
    await page.waitForFunction(() => window.NeconyanShell && !document.getElementById('preloader')
        && document.body.classList.contains('neconyan-rail-ready'), null, { timeout: 60000 });
    await dismissOnboardingIfPresent(page);
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    await expect(page.locator('#openai_api-presets')).toBeVisible();
}

/** Opens Presets on an account that holds exactly the given presets and has `selected` chosen. */
async function openWith(page, presets, { sources = sourcesFor17, selected = COPY, held = null } = {}) {
    const state = { sources, saved: [], asked: [] };
    const stored = { [OTHER]: ethereality(), ...presets };
    await page.route('**/api/presets/update-sources', async route => {
        const body = route.request().postDataJSON() ?? {};
        state.asked.push(body);
        await held;
        if (!state.sources) return route.fulfill({ status: 500, json: { error: 'broken' } });
        return route.fulfill({ json: body.family ? state.sources.answer(body.from) : state.sources.manifest });
    });
    await page.route('**/api/presets/save', route => {
        const body = route.request().postDataJSON();
        state.saved.push(body);
        stored[body.name] = body.preset;
        return route.fulfill({ json: { name: body.name } });
    });
    await isolateSettingsSaves(page, settings => {
        // Set the account up once, so a reload shows what the app itself saved.
        if (settings.accountStorage?.presetUpdateStart) return;
        settings.main_api = 'openai';
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', presetUpdateStart: 'ready' };
        delete settings.accountStorage.NeconyanCleanChatPreset;
        delete settings.accountStorage['preset-updates-dismissed'];
        settings.oai_settings.chat_completion_source = 'openai';
        settings.oai_settings.preset_settings_openai = OTHER;
    }, data => {
        if (!data.openai_setting_names) return;
        data.openai_setting_names = Object.keys(stored);
        data.openai_settings = Object.values(stored).map(preset => JSON.stringify(preset));
    });
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), wizard => wizard.evaluate(element => element.remove()));
    // Some bundled presets ask about their own scripts when chosen.
    const scripts = page.locator('dialog.popup[open]', { hasText: 'embedded regex script' });
    await page.addLocatorHandler(scripts, () => scripts.locator('.popup-button-cancel').click());
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await waitForPresets(page);
    if (selected !== OTHER) await choose(page, selected);
    return state;
}

async function choose(page, name) {
    // The app draws its own picker over this select, so the change is made on the select itself.
    await page.evaluate(name => {
        const select = document.querySelector('#settings_preset_openai');
        const option = Array.from(select.options).find(item => item.textContent.trim() === name);
        if (!option) throw new Error(`There is no preset called ${name}`);
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);
    await expect.poll(() => selectedName(page)).toBe(name);
}

const selectedName = page => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.preset_settings_openai);
const storedBody = (page, name) => page.evaluate(async name => {
    const { openai_settings, openai_setting_names } = await import('/scripts/openai.js');
    return structuredClone(openai_settings[openai_setting_names[name]]);
}, name);

async function checkForUpdates(page) {
    const button = page.locator('#check_oai_preset_update');
    if (!await button.isVisible()) await page.locator('#openai_api-presets .sb-preset-more-toggle').click();
    await button.click();
}

const boxes = locator => locator.evaluateAll(elements => elements.map(element => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
}));

/** Contrast of a label with what is really painted behind it. */
const contrastOf = locator => locator.evaluate(element => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const layers = [];
    for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
    const paint = colours => {
        context.clearRect(0, 0, 1, 1);
        for (const colour of colours) {
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const light = rgb => {
        const [r, g, b] = rgb.map(value => value / 255).map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind = light(paint(layers));
    const text = light(paint([...layers, getComputedStyle(element).color]));
    return (Math.max(behind, text) + 0.05) / (Math.min(behind, text) + 0.05);
});

for (const [view, options] of VIEWS) {
    test.describe(`On a ${view}`, () => {
        test.use(options);
        const press = locator => view === 'phone' ? locator.tap() : locator.click();

        test('the notice names both versions and the dots mark the way to it', async ({ page }) => {
            await openWith(page, { [COPY]: editedCopy16().preset });
            await expect(notice(page)).toBeVisible();
            await expect(notice(page).getByRole('status')).toHaveText(`${NAME_17} is here. This preset is based on 16.0.`);
            await expect(tabDot(page)).toBeVisible();
            await expect(railDot(page)).toHaveAttribute('aria-label', 'Update available');
            await expect(page.locator('#sb-shell-tab-left-presets')).toHaveAccessibleDescription('Update available');

            const [bar] = await boxes(notice(page));
            const [row] = await boxes(page.locator('#openai_api-presets .sb-preset-bar-row'));
            const buttons = await boxes(notice(page).locator('button'));
            expect(bar.top).toBeGreaterThanOrEqual(row.bottom);
            expect(Math.abs(bar.left - row.left)).toBeLessThan(1.5);
            expect(Math.abs(bar.right - row.right)).toBeLessThan(1.5);
            expect(Math.abs(buttons[0].top - buttons[1].top)).toBeLessThan(1);
            if (view === 'phone') {
                expect(Math.abs(buttons[0].width - buttons[1].width)).toBeLessThan(1.5);
                for (const button of buttons) expect(button.height).toBeGreaterThanOrEqual(44);
            } else {
                const [text] = await boxes(notice(page).getByRole('status'));
                expect(buttons[0].left).toBeGreaterThan(text.left);
                expect(buttons[0].top).toBeLessThan(text.bottom);
                for (const button of buttons) expect(Math.round(button.height)).toBe(36);
            }

            await choose(page, OTHER);
            await expect(notice(page)).toBeHidden();
            await expect(tabDot(page)).toBeVisible();
        });

        test('the dot shows on the Presets entry of the sidebar', async ({ page }) => {
            await openWith(page, { [COPY]: editedCopy16().preset });
            if (view === 'phone') {
                await page.evaluate(() => window.NeconyanShell.closeWorkspace());
                await press(page.locator('#sb-hamburger'));
                await expect(page.locator('body')).toHaveClass(/neconyan-rail-drawer-open/);
            }
            await expect(railDot(page)).toBeVisible();
            const [dot] = await boxes(railDot(page));
            expect([Math.round(dot.width), Math.round(dot.height)]).toEqual([8, 8]);
        });

        test('Dismiss lasts through a reload and a later version asks again', async ({ page }) => {
            const state = await openWith(page, { [COPY]: editedCopy16().preset });
            await press(notice(page).getByRole('button', { name: 'Dismiss' }));
            await expect(notice(page)).toBeHidden();
            await expect(page.locator('#sb-openai-preset-picker-button')).toBeFocused();
            await expect(tabDot(page)).toHaveCount(0);
            await expect(railDot(page)).toHaveCount(0);
            await expect.poll(() => page.evaluate(async () => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem('preset-updates-dismissed')))
                .toBe(JSON.stringify([`${FAMILY}@17.0`]));
            const saved = page.waitForResponse('**/api/settings/save');
            await page.evaluate(async () => (await import('/script.js')).saveSettingsDebounced());
            await saved;

            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitForPresets(page);
            await expect.poll(() => selectedName(page)).toBe(COPY);
            await expect.poll(() => state.asked.length).toBeGreaterThan(1);
            await expect(notice(page)).toBeHidden();
            await expect(tabDot(page)).toHaveCount(0);

            // A dismissed version can still be opened by hand.
            await checkForUpdates(page);
            await expect(dialog(page)).toBeVisible();
            await dialog(page).locator('.popup-button-cancel').click();

            state.sources = sourcesFor18;
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitForPresets(page);
            await expect(notice(page).getByRole('status')).toHaveText(`${NAME_18} is here. This preset is based on 16.0.`);
            await expect(tabDot(page)).toBeVisible();
        });

        test('Check for updates answers for current, newer and unrelated presets', async ({ page }) => {
            const current = 'Fresh one';
            const newer = 'From a friend';
            await openWith(page, { [current]: simulated17().preset, [newer]: stamped(simulated17().preset, '99.0') }, { selected: current });
            await expect(notice(page)).toBeHidden();
            await expect(tabDot(page)).toHaveCount(0);
            const toast = text => page.locator('#toast-container .toast', { hasText: text });

            await checkForUpdates(page);
            await expect(toast('This preset is up to date.')).toBeVisible();
            await choose(page, newer);
            await checkForUpdates(page);
            await expect(toast('This preset is newer than the one that ships with this Neconyan.')).toBeVisible();
            await choose(page, OTHER);
            await checkForUpdates(page);
            await expect(toast('This preset is not based on one that ships with Neconyan, so there is nothing to update.')).toBeVisible();
            await expect(dialog(page)).toHaveCount(0);
        });

        const textLines = button => button.evaluate(element => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        });

        test('Review changes keeps my edits and saves a separate copy', async ({ page }) => {
            const { preset, facts } = editedCopy16();
            const state = await openWith(page, { [COPY]: preset });
            await press(notice(page).getByRole('button', { name: 'Review changes' }));
            await expect(dialog(page).getByRole('heading', { name: `Update to ${NAME_17}` })).toBeFocused();
            await expect(dialog(page)).toContainText('Your preset stays as it is.');

            const [box] = await boxes(dialog(page));
            const [create, cancel] = [dialog(page).locator('.popup-button-ok'), dialog(page).locator('.popup-button-cancel')];
            await expect(create).toHaveText('Create updated copy');
            const [first, second] = [(await boxes(create))[0], (await boxes(cancel))[0]];
            expect(first.left).toBeLessThan(second.left);
            expect(Math.abs(first.top - second.top)).toBeLessThan(1);
            expect(Math.abs(first.width - second.width)).toBeLessThan(1.5);
            expect(Math.round(first.height)).toBe(44);
            const [content] = await boxes(dialog(page).locator('.nn-preset-update'));
            expect(Math.abs(first.left - content.left)).toBeLessThan(1.5);
            expect(Math.abs(second.right - content.right)).toBeLessThan(1.5);
            expect(await textLines(create)).toBe(1);
            expect(box.left).toBeGreaterThanOrEqual(0);
            expect(box.right).toBeLessThanOrEqual(options.viewport.width);
            await expect(create).toBeInViewport({ ratio: 1 });

            await press(drawer(page, 'Changed by both'));
            const formatting = card(page, 'Formatting');
            await expect(formatting.getByRole('button', { name: 'Keep mine' })).toHaveAttribute('aria-pressed', 'true');
            // The rewritten Medium row became an option in 17.0, so its card keeps 'my row'; the other five keep 'mine'.
            const pressed = dialog(page).locator('article.nn-preset-update-card .nn-preset-update-choice[aria-pressed="true"]');
            expect((await pressed.allTextContents()).sort()).toEqual(['Keep mine', 'Keep mine', 'Keep mine', 'Keep mine', 'Keep mine', 'Keep my row']);
            for (const combine of await dialog(page).getByRole('button', { name: 'Combine both' }).all()) {
                expect(await textLines(combine)).toBe(1);
            }
            await expect(pressed.first()).toHaveCSS('outline-style', 'none');
            await press(formatting.locator('.nn-preset-update-show'));
            await expect(formatting.locator('.nn-preset-update-texts > pre').first()).toContainText('Chapter headings allowed.');
            await expect(formatting.locator('.nn-preset-update-texts > pre').nth(2)).toContainText('- No chapter headings.');
            await press(formatting.getByRole('button', { name: 'Use 17.0\'s' }));
            await expect(formatting.getByRole('button', { name: 'Use 17.0\'s' })).toHaveAttribute('aria-pressed', 'true');
            await expect(formatting.getByRole('button', { name: 'Keep mine' })).toHaveAttribute('aria-pressed', 'false');
            await expect(page.locator('#nn-preset-update-name')).toHaveValue(COPY_17);
            expect(await dialog(page).locator('.nn-preset-update').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

            await press(create);
            await expect(dialog(page)).toHaveCount(0);
            await expect.poll(() => selectedName(page)).toBe(COPY_17);
            expect(state.saved.map(({ name, expected_preset }) => [name, expected_preset])).toEqual([[COPY_17, null]]);
            const made = state.saved[0].preset;
            expect(promptByName(made, 'Formatting').content).toBe(promptByName(simulated17().preset, 'Formatting').content);
            expect(promptById(made, facts.editedOnlyByMe).content).toContain('My own limit: fade to black.');
            expect(promptById(made, MY_PROMPT_ID).content).toBe('No time skips unless I ask for one.');
            expect(made.openai_max_tokens).toBe(4096);
            expect(made.extensions.neconyan_preset_origin).toEqual({ family: FAMILY, version: '17.0' });
            expect(await storedBody(page, COPY)).toEqual(preset);

            await expect(notice(page)).toBeHidden();
            await expect(tabDot(page)).toHaveCount(0);
            await checkForUpdates(page);
            await expect(page.locator('#toast-container .toast', { hasText: 'This preset is up to date.' })).toBeVisible();
        });

        test('a taken name is refused in place and nothing is saved', async ({ page }) => {
            const state = await openWith(page, { [COPY]: editedCopy16().preset });
            await press(notice(page).getByRole('button', { name: 'Review changes' }));
            const name = page.locator('#nn-preset-update-name');
            await name.fill(COPY.toUpperCase());
            await expect(page.locator('#nn-preset-update-error')).toHaveText('A preset with this name already exists. Pick another name.');
            await expect(name).toHaveAttribute('aria-invalid', 'true');
            await expect(dialog(page).locator('.popup-button-ok')).toHaveAttribute('aria-disabled', 'true');
            await name.press('Enter');
            await expect(dialog(page)).toBeVisible();
            expect(state.saved).toEqual([]);
            await name.fill('Evening, updated');
            await name.press('Enter');
            await expect(dialog(page)).toHaveCount(0);
            await expect.poll(() => selectedName(page)).toBe('Evening, updated');
        });

        test('a copy without an original keeps everything that differs', async ({ page }) => {
            const { preset } = editedCopy16();
            const state = await openWith(page, { [COPY]: stamped(preset, '15.0') });
            await expect(notice(page)).toContainText('This preset looks like an older Pura preset.');
            await press(notice(page).getByRole('button', { name: 'Review changes' }));
            await expect(dialog(page)).toContainText('Neconyan has no original for this preset');
            await expect(dialog(page).getByRole('button', { name: 'Keep mine for all' })).toHaveAttribute('aria-pressed', 'true');
            await press(drawer(page, 'Choose one by one'));
            await expect(dialog(page).locator('.nn-preset-update-row').first()).toBeVisible();
            await press(dialog(page).locator('.popup-button-ok'));
            await expect.poll(() => state.saved.length).toBe(1);
            expect(promptByName(state.saved[0].preset, 'Formatting').content).toBe(promptByName(preset, 'Formatting').content);
        });

        test('buttons stay readable with default, pale and dark accents', async ({ page }) => {
            await openWith(page, { [COPY]: editedCopy16().preset });
            for (const rgba of [null, 'rgba(110,231,183,1)', 'rgba(126,34,206,1)']) {
                if (rgba) {
                    await page.evaluate(rgba => document.getElementById('sb-accent-primary-picker')
                        .dispatchEvent(new CustomEvent('change', { detail: { rgba } })), rgba);
                }
                await settleCssTransitions(page);
                expect(await contrastOf(notice(page).locator('.nn-preset-update-review')), `Review changes ${rgba}`).toBeGreaterThanOrEqual(4.5);
                expect(await contrastOf(notice(page).locator('.nn-preset-update-dismiss')), `Dismiss ${rgba}`).toBeGreaterThanOrEqual(4.5);
                await press(notice(page).locator('.nn-preset-update-review'));
                await press(drawer(page, 'Changed by both'));
                await settleCssTransitions(page);
                expect(await contrastOf(dialog(page).locator('.popup-button-ok')), `Create ${rgba}`).toBeGreaterThanOrEqual(4.5);
                expect(await contrastOf(dialog(page).locator('.nn-preset-update-choice[aria-pressed="true"]').first()), `Keep mine ${rgba}`).toBeGreaterThanOrEqual(4.5);
                await dialog(page).locator('.popup-button-cancel').click();
                await expect(dialog(page)).toHaveCount(0);
            }
        });
    });
}

test('a slow answer still brings the notice and the dots while Presets is open', async ({ page }) => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const state = await openWith(page, { [COPY]: editedCopy16().preset }, { held });
    await expect.poll(() => state.asked.length).toBe(1);
    await expect(notice(page)).toHaveCount(0);
    release();
    await expect(notice(page)).toBeVisible();
    await expect(tabDot(page)).toHaveCount(1);
    await expect(railDot(page)).toHaveCount(1);
    expect(state.asked).toHaveLength(1);
});

test('opening Presets checks by itself when the start-up check has not run', async ({ page }) => {
    // A busy start can keep the idle callback waiting; here it never comes.
    await page.addInitScript(() => { window.requestIdleCallback = () => 0; });
    await openWith(page, { [COPY]: editedCopy16().preset });
    await expect(notice(page)).toBeVisible();
    await expect(tabDot(page)).toHaveCount(1);
    await expect(railDot(page)).toHaveCount(1);
});

test('opening Presets again asks again after a failed check', async ({ page }) => {
    const state = await openWith(page, { [COPY]: editedCopy16().preset }, { sources: null });
    await expect.poll(() => state.asked.length).toBeGreaterThan(0);
    await expect(notice(page)).toHaveCount(0);
    state.sources = sourcesFor17;
    await page.evaluate(() => window.NeconyanShell.closeWorkspace());
    await expect(page.locator('#openai_api-presets')).toBeHidden();
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    await expect(notice(page)).toBeVisible();
    await expect(tabDot(page)).toHaveCount(1);
});

test('without shipped versions, or when the check fails, nothing is shown', async ({ page }) => {
    const state = await openWith(page, { [COPY]: editedCopy16().preset }, { sources: { manifest: { families: [] }, answer: () => ({}) } });
    await expect.poll(() => state.asked.length).toBeGreaterThan(0);
    await expect(notice(page)).toBeHidden();
    await expect(tabDot(page)).toHaveCount(0);

    state.sources = null;
    state.asked.length = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForPresets(page);
    await expect.poll(() => state.asked.length).toBeGreaterThan(0);
    await expect(notice(page)).toBeHidden();
    await expect(tabDot(page)).toHaveCount(0);
});
