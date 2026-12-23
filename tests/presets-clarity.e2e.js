/* global document, window, getComputedStyle, requestAnimationFrame */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { APP_URL, dismissOnboardingIfPresent, isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

const MOVED = ['Import', 'Export', 'Rename', 'Delete', 'Delete several', 'Check for updates'];
const DRAWERS = [
    ['sb-openai-budget', 'Reply length and memory'],
    ['sb-openai-output', 'How replies are sent'],
    ['sb-openai-advanced', 'Thinking and tools'],
    ['sb-openai-rarely-changed', 'Rarely changed'],
    ['sb-openai-prompt-templates', 'Built-in wording'],
    ['sb-openai-preset-linking', 'Switching Presets'],
];

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

/** The settings every account starts from: they name a preset nobody has loaded yet. */
const firstLaunch = settings => {
    settings.oai_settings = readJson('../default/content/settings.json').oai_settings;
    settings.firstRun = true;
    delete settings.currentVersion;
};
const september = readJson('./fixtures/september-2026-starting-account.json');
const december = readJson('./fixtures/december-2026-starting-account.json');
const puraSixteen = readJson('../default/content/preset-archive/Pura\'s Director Preset 16.0.json');
/** An account that started on Pura 16.0, already saved by a version that kept no note of its start. */
const olderAccount = settings => {
    const { prompts, prompt_order } = structuredClone(puraSixteen);
    settings.oai_settings = { ...structuredClone(december), prompts, prompt_order, extensions: {} };
    settings.firstRun = false;
    settings.currentVersion = readJson('../package.json').version;
};
/** An account from the first starting file, whose preset is no longer shipped. */
const septemberAccount = settings => {
    settings.oai_settings = { ...structuredClone(september.settings), extensions: {} };
    settings.firstRun = false;
    settings.currentVersion = readJson('../package.json').version;
};
const storePreset = (name, preset) => data => {
    if (!data.openai_setting_names) return;
    if (data.openai_setting_names.includes(name)) data.openai_settings[data.openai_setting_names.indexOf(name)] = JSON.stringify(preset);
    else {
        data.openai_setting_names.push(name);
        data.openai_settings.push(JSON.stringify(preset));
    }
};
const storeSeptemberPreset = storePreset(september.settings.preset_settings_openai, september.preset);
const STARTS = [
    ['a first launch', firstLaunch, readJson('../default/content/settings.json').oai_settings.preset_settings_openai, () => {}],
    ['an older account', olderAccount, december.preset_settings_openai, storePreset(december.preset_settings_openai, puraSixteen)],
];

const addPromptOptions = body => Object.assign(body.prompts.find(prompt => prompt.identifier === 'main'), {
    content: 'Style: {{options}}',
    neconyan_options: { version: 1, sets: [{ id: 'genre1', name: ' Genre ', options: [
        { id: 'comedy', name: 'Comedy', text: 'Funny.', on: true },
        { id: 'horror', name: 'Horror', text: 'Dread.' },
    ] }] },
});

/** Pura has a Horror option of its own on another row. */
const mainPromptOption = (page, name) => page.locator('#completion_prompt_manager_list [data-pm-identifier="main"] .prompt-manager-option-chip', { hasText: name });

async function waitForPresets(page, tab = 'Parameters') {
    await page.waitForFunction(() => window.NeconyanShell && !document.getElementById('preloader')
        && document.body.classList.contains('neconyan-rail-ready'), null, { timeout: 60000 });
    await dismissOnboardingIfPresent(page);
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    // Reloads restore whichever inner tab was open (Parameters or Prompts).
    await expect(page.locator('#openai_api-presets')).toBeVisible();
    await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
    if (tab === 'Parameters') await expect(page.locator('#sb-openai-output')).toBeVisible();
    else await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
}

async function openPresets(page, prepare = () => {}, prepareEnvelope = undefined) {
    await isolateSettingsSaves(page, settings => {
        // Set the account up once, so a reload shows what the app itself saved.
        if (settings.accountStorage?.presetsClarityStart) return;
        prepare(settings);
        settings.main_api = 'openai';
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', presetsClarityStart: 'ready' };
        delete settings.accountStorage.NeconyanCleanChatPreset;
        settings.oai_settings.chat_completion_source = 'openai';
    }, prepareEnvelope);
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), wizard => wizard.evaluate(element => element.remove()));
    // Some bundled presets ask about their own scripts when chosen.
    const scripts = page.locator('dialog.popup[open]', { hasText: 'embedded regex script' });
    await page.addLocatorHandler(scripts, () => scripts.locator('.popup-button-cancel').click());
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await waitForPresets(page);
}

const visibleActions = bar => bar.locator('.sb-preset-actions:not(.sb-preset-more-actions) > :is(button, .menu_button)').evaluateAll(buttons => buttons
    .filter(button => button.getClientRects().length > 0)
    .map(button => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent.trim(), top: Math.round(box.top), width: box.width, height: box.height };
    }));

const newDialog = page => page.locator('dialog.popup[open]', { has: page.locator('.nn-new-preset') });
const discardQuestion = page => page.locator('dialog.popup[open]', { hasText: 'Discard them?' });

const readPreset = (page, name) => page.evaluate(async name => {
    const { oai_settings, openai_settings, openai_setting_names } = await import('/scripts/openai.js');
    const current = name ?? oai_settings.preset_settings_openai;
    return {
        name: oai_settings.preset_settings_openai,
        names: Object.keys(openai_setting_names),
        body: structuredClone(openai_settings[openai_setting_names[current]]),
        live: {
            source: oai_settings.chat_completion_source,
            model: oai_settings.openai_model,
            context: Number(oai_settings.openai_max_context),
            tokens: Number(oai_settings.openai_max_tokens),
            temperature: Number(oai_settings.temp_openai),
            streaming: oai_settings.stream_openai,
            main: oai_settings.prompts.find(prompt => prompt.identifier === 'main').content,
        },
    };
}, name);

const storedPresets = page => page.evaluate(async () => {
    const { getRequestHeaders } = await import('/script.js');
    const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
    const data = await response.json();
    return Object.fromEntries(data.openai_setting_names.map((name, index) => [name, JSON.parse(data.openai_settings[index])]));
});

async function selectPreset(page, name) {
    await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const { openai_setting_names } = await import('/scripts/openai.js');
        await getPresetManager('openai').selectPreset(String(openai_setting_names[name]));
    }, name);
}

async function deletePresets(page, names) {
    await page.evaluate(async names => {
        const { getRequestHeaders } = await import('/script.js');
        for (const name of names) {
            await fetch('/api/presets/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId: 'openai', name }) });
        }
    }, names);
}

async function openNewDialog(page) {
    await page.locator('#create_oai_preset').click();
    await expect(newDialog(page)).toBeVisible();
    return newDialog(page);
}

async function expectNewOpensWithoutAsking(page) {
    const dialog = await openNewDialog(page);
    await dialog.locator('.popup-button-cancel').click();
    await expect(dialog).toHaveCount(0);
}

async function expectNewAsksAndKeepEdits(page) {
    await page.locator('#create_oai_preset').click();
    await expect(discardQuestion(page)).toBeVisible();
    await expect(newDialog(page)).toHaveCount(0);
    await discardQuestion(page).locator('.popup-button-cancel').click();
    await expect(discardQuestion(page)).toHaveCount(0);
    await expect(newDialog(page)).toHaveCount(0);
}

const setControl = (page, selector, value, event = 'input') => page.locator(selector).evaluate((element, { value, event }) => {
    if (typeof value === 'boolean') element.checked = value;
    else element.value = value;
    element.dispatchEvent(new Event(event, { bubbles: true }));
}, { value, event });

const EDITS = [
    ['a slider', page => setControl(page, '#temp_openai', '0.35')],
    ['a number box', page => setControl(page, '#openai_max_tokens', '1234')],
    ['a tick box', async page => setControl(page, '#stream_toggle', !(await page.locator('#stream_toggle').isChecked()), 'change')],
    ['a text box', page => setControl(page, '#impersonation_prompt_textarea', 'Edited wording')],
    ['a prompt switch', async page => {
        await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
        const toggle = page.locator('#completion_prompt_manager_list .prompt-manager-toggle-action').first();
        const before = await toggle.getAttribute('aria-checked');
        await toggle.click();
        await expect(toggle).not.toHaveAttribute('aria-checked', before);
    }],
];

const editable = page => page.evaluate(async () => {
    const { oai_settings: settings } = await import('/scripts/openai.js');
    const { prompts, prompt_order, stream_openai, temp_openai } = settings;
    return structuredClone({ prompts, prompt_order, stream_openai, temp_openai: Number(temp_openai) });
});

async function checkReloadedPromptText(page) {
    expect((await readPreset(page)).live.main).toBe('My own wording. {{// nn-options}}Funny.{{// /nn-options}}');
    await page.locator('#completion_prompt_manager_list [data-pm-identifier="main"] .prompt-manager-edit-action').click();
    await expect(page.locator('#completion_prompt_manager_popup_entry_form_prompt')).toHaveValue('My own wording. {{options}}');
    await page.locator('#completion_prompt_manager_popup_entry_form_close').click();
    const chip = mainPromptOption(page, 'Horror');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await readPreset(page)).live.main).toBe('My own wording. {{// nn-options}}Funny.\nDread.{{// /nn-options}}');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await readPreset(page)).live.main).toBe('My own wording. {{// nn-options}}Funny.{{// /nn-options}}');
}

async function checkReloadedPromptOption(page) {
    expect((await readPreset(page)).live.main).toBe('Style: {{// nn-options}}Funny.\nDread.{{// /nn-options}}');
    const chip = mainPromptOption(page, 'Horror');
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await readPreset(page)).live.main).toBe('Style: {{// nn-options}}Funny.{{// /nn-options}}');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await readPreset(page)).live.main).toBe('Style: {{// nn-options}}Funny.\nDread.{{// /nn-options}}');
}

const START_EDITS = [
    ['sampling', 'Parameters', EDITS[0][1], async () => {}],
    ['streaming', 'Parameters', EDITS[2][1], async () => {}],
    ['a prompt switch', 'Prompts', EDITS[4][1], async () => {}],
    ['prompt text', 'Prompts', async page => {
        await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
        await page.locator('#completion_prompt_manager_list [data-pm-identifier="main"] .prompt-manager-edit-action').click();
        await page.locator('#completion_prompt_manager_popup_entry_form_prompt').fill('My own wording. {{options}}');
        await page.locator('#completion_prompt_manager_popup_entry_form_save').click();
        // Saving reconciles {{options}} into the rendered block for the switched-on Comedy option.
        await expect.poll(async () => (await readPreset(page)).live.main).toBe('My own wording. {{// nn-options}}Funny.{{// /nn-options}}');
    }, checkReloadedPromptText],
    ['a prompt option', 'Prompts', async page => {
        await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
        const chip = mainPromptOption(page, 'Horror');
        await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(async () => (await readPreset(page)).live.main).toBe('Style: {{// nn-options}}Funny.\nDread.{{// /nn-options}}');
    }, checkReloadedPromptOption],
];

async function expectNoSidewaysScroll(page) {
    expect(await page.evaluate(() => {
        const scroller = document.querySelector('#openai_api-presets').closest('.sb-shell-panel-scroller');
        return [document.documentElement, scroller].map(element => element.scrollWidth - element.clientWidth);
    })).toEqual([0, 0]);
}

for (const [device, options] of [
    ['phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }],
    ['desktop', { viewport: { width: 1280, height: 900 } }],
]) {
    test.describe(`on ${device}`, () => {
        test.use(options);

        test('the main preset buttons share one row and the rest wait under More', async ({ page }) => {
            await openPresets(page);
            const bar = page.locator('#openai_api-presets');
            const actions = await visibleActions(bar);
            expect(actions.map(action => action.text)).toEqual(['Save', 'Save as', 'New', 'More']);
            expect(new Set(actions.map(action => action.top)).size).toBe(1);
            for (const action of actions) expect(action.height).toBeGreaterThanOrEqual(44);
            const widths = actions.map(action => action.width);
            const equalWidths = Math.max(...widths) - Math.min(...widths) <= 1;
            expect(device === 'desktop' || equalWidths).toBe(true);
            await expectNoSidewaysScroll(page);

            const more = bar.locator('.sb-preset-more-toggle');
            const group = bar.locator('.sb-preset-more-actions');
            const moved = group.locator('> .menu_button');
            expect((await moved.allTextContents()).map(text => text.trim())).toEqual(MOVED);
            await expect(group).toBeHidden();
            await expect(more).toHaveAttribute('aria-expanded', 'false');

            await more.click();
            await expect(more).toHaveAttribute('aria-expanded', 'true');
            await expect(more.locator('i')).toHaveClass(/fa-chevron-up/);
            for (let index = 0; index < MOVED.length; index++) await expect(moved.nth(index)).toBeInViewport({ ratio: 1 });
            await expectNoSidewaysScroll(page);

            await more.press('Enter');
            await expect(group).toBeHidden();
            await expect(more.locator('i')).toHaveClass(/fa-chevron-down/);
        });

        test('Parameters explains itself and lists the drawers by use', async ({ page }) => {
            await openPresets(page);
            const label = page.locator('#openai-tab-group-label');
            await expect(label).toHaveText('Inside this preset');
            const tablist = page.getByRole('tablist', { name: 'Inside this preset' });
            await expect(tablist).toBeVisible();
            expect((await label.boundingBox()).y).toBeLessThan((await tablist.boundingBox()).y);
            await expect(tablist.getByRole('tab', { name: 'Parameters', exact: true })).toHaveAccessibleDescription('How replies are made');
            await expect(tablist.getByRole('tab', { name: 'Prompts', exact: true })).toHaveAccessibleDescription('What the model is told');
            await expect(tablist.getByText('How replies are made')).toBeVisible();

            expect(await page.locator('#openai-tab-content-parameters > *').evaluateAll(children => children
                .filter(child => child.getClientRects().length > 0 && getComputedStyle(child).visibility !== 'hidden')
                .map(child => [child.id, child.querySelector('b')?.textContent.trim()]))).toEqual(DRAWERS);
            await expect(page.locator('#sb-openai-sampling')).toHaveCount(0);
        });

        test('the Text Completion bar has its own More', async ({ page }) => {
            await openPresets(page);
            const choose = value => page.evaluate(value => {
                const select = document.querySelector('#main_api');
                select.value = value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
            try {
                await choose('textgenerationwebui');
                const bar = page.locator('#textgenerationwebui_api-presets');
                await expect(bar.locator('.sb-preset-more-toggle')).toBeVisible();
                expect((await visibleActions(bar)).map(action => action.text)).toEqual(['Save', 'Save as', 'More']);
                await bar.locator('.sb-preset-more-toggle').click();
                await expect(bar.locator('[data-preset-manager-import]')).toBeVisible();
                await expect(bar.locator('[data-preset-manager-delete]')).toBeVisible();
            } finally {
                await choose('openai');
            }
        });

        test('New makes a fresh preset and leaves everything else alone', async ({ page }) => {
            const name = `Fresh ${device} ${Date.now()}`;
            await openPresets(page, firstLaunch);
            const before = await readPreset(page);
            const storedBefore = await storedPresets(page);
            try {
                const dialog = await openNewDialog(page);
                const create = dialog.locator('.popup-button-ok');
                await expect(dialog.locator('#nn-new-preset-name')).toHaveValue('');
                await expect(create).toHaveAttribute('aria-disabled', 'true');
                await dialog.locator('#nn-new-preset-name').fill(name);
                await expect(create).toHaveAttribute('aria-disabled', 'false');
                await create.click();
                await expect(dialog).toBeHidden();
                await expect.poll(async () => (await readPreset(page)).name).toBe(name);

                const { live, body } = await readPreset(page);
                expect(live).toMatchObject({
                    source: before.live.source, model: before.live.model, context: before.live.context,
                    tokens: 500, temperature: 1, streaming: false,
                });
                expect(live.main).toContain('next reply in a fictional chat');
                for (const key of ['chat_completion_source', 'openai_model', 'reverse_proxy', 'proxy_password']) expect(body).not.toHaveProperty(key);

                const { [name]: created, ...others } = await storedPresets(page);
                expect(created).toMatchObject({ openai_max_tokens: 500, temperature: 1 });
                expect(others).toEqual(storedBefore);

                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForPresets(page);
                const after = await readPreset(page);
                expect(after.name).toBe(name);
                expect(after.live).toEqual(live);
                // Nothing was edited, so New opens without asking.
                await openNewDialog(page);
            } finally {
                await deletePresets(page, [name]);
            }
        });

        test('Miso sets up a new preset from three answers', async ({ page }) => {
            const name = `Miso ${device} ${Date.now()}`;
            await openPresets(page, firstLaunch);
            try {
                const dialog = await openNewDialog(page);
                const help = dialog.locator('.nn-new-preset-help');
                const summary = dialog.locator('.nn-new-preset-summary');
                await expect(summary).toBeHidden();
                await help.click();
                await expect(help).toHaveAttribute('aria-expanded', 'true');
                await expect(summary).toContainText('roleplay instructions, replies up to about 500 tokens, creativity 1.0');
                for (const [question, value] of [['purpose', 'story'], ['length', 'long'], ['tone', 'playful']]) {
                    const choice = dialog.locator(`[data-question="${question}"] [data-value="${value}"]`);
                    await choice.click();
                    await expect(choice).toHaveAttribute('aria-pressed', 'true');
                }
                await expect(summary).toContainText('story writing instructions, replies up to about 900 tokens, creativity 1.15');

                const layout = await dialog.evaluate(element => {
                    const box = element.getBoundingClientRect();
                    return {
                        inside: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
                        sideways: [element, ...element.querySelectorAll('.popup-body, .popup-content, .nn-new-preset')].some(node => node.scrollWidth > node.clientWidth + 1),
                        short: [...element.querySelectorAll('button, .popup-controls .menu_button, input')]
                            .filter(node => node.getClientRects().length && node.getBoundingClientRect().height < 43.5).map(node => node.textContent),
                    };
                });
                expect(layout).toEqual({ inside: true, sideways: false, short: [] });

                await dialog.locator('#nn-new-preset-name').fill(name);
                await dialog.locator('#nn-new-preset-name').press('Enter');
                await expect(dialog).toBeHidden();
                await expect.poll(async () => (await readPreset(page)).name).toBe(name);
                const { live } = await readPreset(page);
                expect(live).toMatchObject({ tokens: 900, temperature: 1.15 });
                expect(live.main).toContain('Continue the story as its narrator');
            } finally {
                await deletePresets(page, [name]);
            }
        });

        test('New never replaces a preset and Cancel creates nothing', async ({ page }) => {
            await openPresets(page, firstLaunch);
            const saves = [];
            page.on('request', request => {
                if (request.url().endsWith('/api/presets/save')) saves.push(request.postDataJSON());
            });
            const before = await readPreset(page);
            const storedBefore = await storedPresets(page);
            const dialog = await openNewDialog(page);
            const name = dialog.locator('#nn-new-preset-name');
            const error = dialog.getByRole('alert');

            await name.fill(`  ${before.name.toUpperCase()} `);
            await expect(error).toHaveText('A preset with this name already exists. Pick another name.');
            await name.press('Enter');
            await expect(dialog).toBeVisible();
            expect(saves).toEqual([]);

            // Another tab made this one, so only the server knows the name is taken.
            const hidden = `Elsewhere ${device} ${Date.now()}`;
            const original = { temperature: 0.42 };
            try {
                await page.evaluate(async ({ hidden, original }) => {
                    const { getRequestHeaders } = await import('/script.js');
                    await fetch('/api/presets/save', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId: 'openai', name: hidden, preset: original }) });
                }, { hidden, original });
                await name.fill(hidden);
                await expect(error).toBeHidden();
                await name.press('Enter');
                await expect(error).toHaveText('A preset with this name already exists. Pick another name.');
                await expect(dialog).toBeVisible();
                expect((await storedPresets(page))[hidden]).toEqual(original);
            } finally {
                await deletePresets(page, [hidden]);
            }

            await name.fill('Never made');
            await dialog.locator('.popup-button-cancel').click();
            await expect(dialog).toBeHidden();
            await openNewDialog(page);
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
            expect(await storedPresets(page)).toEqual(storedBefore);
            expect((await readPreset(page)).name).toBe(before.name);
        });

        test('New notices a switched prompt option, but not the tidying of a loaded preset', async ({ page }) => {
            const name = `Option sets ${device}`;
            await openPresets(page);
            const { body } = await readPreset(page);
            addPromptOptions(body);
            body.extensions = {};
            try {
                expect(await page.evaluate(async ({ name, body }) => {
                    const { getRequestHeaders } = await import('/script.js');
                    const response = await fetch('/api/presets/save', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId: 'openai', name, preset: body }) });
                    return response.ok;
                }, { name, body })).toBe(true);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForPresets(page);
                await selectPreset(page, name);
                expect((await readPreset(page)).name).toBe(name);

                const dialog = await openNewDialog(page);
                await dialog.locator('.popup-button-cancel').click();
                await expect(dialog).toBeHidden();

                await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
                const chip = mainPromptOption(page, 'Horror');
                await chip.click();
                await expect(chip).toHaveAttribute('aria-pressed', 'true');
                await page.locator('#create_oai_preset').click();
                await expect(discardQuestion(page)).toBeVisible();
                await discardQuestion(page).locator('.popup-button-cancel').click();
                await expect(chip).toHaveAttribute('aria-pressed', 'true');
            } finally {
                await deletePresets(page, [name]);
            }
        });

        test('New does not mistake a new account for unsaved edits', async ({ page }) => {
            // The first start names a preset without loading its values.
            await openPresets(page, settings => {
                settings.firstRun = true;
                delete settings.currentVersion;
                Object.assign(settings.oai_settings, { openai_max_tokens: 1234, new_chat_prompt: 'Starting wording' });
            });
            const { body, live } = await readPreset(page);
            expect(live.tokens).toBe(1234);
            expect(body.openai_max_tokens).not.toBe(1234);
            const dialog = await openNewDialog(page);
            await dialog.locator('.popup-button-cancel').click();
            await expect(dialog).toHaveCount(0);

            await setControl(page, '#stream_toggle', !(await page.locator('#stream_toggle').isChecked()), 'change');
            await page.locator('#create_oai_preset').click();
            await expect(discardQuestion(page)).toBeVisible();
            await expect(newDialog(page)).toHaveCount(0);
        });

        for (const [start, prepare, startingPreset, store] of STARTS) {
            test(`New never asks on ${start} without edits`, async ({ page }) => {
                await openPresets(page, prepare, store);
                const { name, names } = await readPreset(page);
                expect(name).toBe(startingPreset);
                await expectNewOpensWithoutAsking(page);
                await expectNewOpensWithoutAsking(page);

                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForPresets(page);
                expect((await readPreset(page)).name).toBe(name);
                await expectNewOpensWithoutAsking(page);

                for (const next of [names.find(other => other !== name), name]) {
                    await selectPreset(page, next);
                    expect((await readPreset(page)).name).toBe(next);
                    await expectNewOpensWithoutAsking(page);
                }
            });
        }

        test('New never asks after switching to any preset', async ({ page }) => {
            await openPresets(page);
            for (const name of (await readPreset(page)).names) {
                await selectPreset(page, name);
                const dialog = await openNewDialog(page);
                await dialog.locator('.popup-button-cancel').click();
                await expect(dialog).toBeHidden();
            }
        });

        for (const [label, edit] of EDITS) {
            test(`New asks before dropping an edit to ${label}`, async ({ page }) => {
                await openPresets(page);
                await selectPreset(page, (await readPreset(page)).names.at(-1));
                await expectNewOpensWithoutAsking(page);

                await edit(page);
                const edited = (await readPreset(page)).live;
                await expectNewAsksAndKeepEdits(page);
                expect((await readPreset(page)).live).toEqual(edited);

                await page.locator('#create_oai_preset').click();
                await discardQuestion(page).locator('.popup-button-ok').click();
                await newDialog(page).locator('.popup-button-cancel').click();
                await expect(newDialog(page)).toHaveCount(0);
                expect((await readPreset(page)).live).toEqual(edited);
            });
        }
    });
}

test.describe('an account from the September 2026 starting file', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    const expectSeptemberStart = async (page, impersonation) => expect(await page.evaluate(async () => {
        const { oai_settings, openai_settings, openai_setting_names } = await import('/scripts/openai.js');
        const name = oai_settings.preset_settings_openai;
        return [name, oai_settings.impersonation_prompt, openai_settings[openai_setting_names[name]].impersonation_prompt];
    })).toEqual([september.settings.preset_settings_openai, impersonation, september.preset.impersonation_prompt]);

    test('New never asks without edits, but does after one', async ({ page }) => {
        await openPresets(page, septemberAccount, storeSeptemberPreset);
        await expectSeptemberStart(page, september.settings.impersonation_prompt);
        await expectNewOpensWithoutAsking(page);

        await page.evaluate(async () => (await import('/script.js')).saveSettings());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForPresets(page);
        await expectSeptemberStart(page, september.settings.impersonation_prompt);
        await expectNewOpensWithoutAsking(page);

        await setControl(page, '#stream_toggle', !(await page.locator('#stream_toggle').isChecked()), 'change');
        const edited = await editable(page);
        await expectNewAsksAndKeepEdits(page);
        expect(await editable(page)).toEqual(edited);
    });

    test('New asks when one character of the starting impersonation prompt was changed', async ({ page }) => {
        const wording = september.settings.impersonation_prompt.replace('1 reply', '2 reply');
        await openPresets(page, settings => {
            septemberAccount(settings);
            settings.oai_settings.impersonation_prompt = wording;
        }, storeSeptemberPreset);
        await expectSeptemberStart(page, wording);
        await expectNewAsksAndKeepEdits(page);
        await expectSeptemberStart(page, wording);
    });
});

test.describe('opening a prompt for editing', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('the cursor starts at the end, but stays put once the text is in use', async ({ page }) => {
        await openPresets(page);
        await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
        await expect(page.locator('#completion_prompt_manager_list [data-pm-identifier="main"] .prompt-manager-edit-action')).toBeVisible();
        const openPrompt = selectAtOnce => page.evaluate(async selectAtOnce => {
            document.querySelector('#completion_prompt_manager_list [data-pm-identifier="main"] .prompt-manager-edit-action').click();
            const field = document.getElementById('completion_prompt_manager_popup_entry_form_prompt');
            if (selectAtOnce) {
                field.focus();
                field.select();
            }
            for (let frame = 0; frame < 3; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
            const length = field.value.length;
            return {
                focused: document.activeElement === field,
                hasText: length > 0,
                start: field.selectionStart,
                end: field.selectionEnd - length,
                length,
            };
        }, selectAtOnce);

        const untouched = await openPrompt(false);
        expect(untouched).toMatchObject({ focused: true, hasText: true, start: untouched.length, end: 0 });
        await page.locator('#completion_prompt_manager_popup_entry_form_close').click();
        expect(await openPrompt(true)).toMatchObject({ focused: true, hasText: true, start: 0, end: 0 });
    });
});

test.describe('edits made before any preset was loaded', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    for (const [start, prepare, startingPreset, store] of STARTS) {
        for (const [label, expectedTab, edit, checkReloaded] of START_EDITS) {
            test(`New asks about ${label} on ${start}, also after a reload`, async ({ page }) => {
                await openPresets(page, settings => {
                    prepare(settings);
                    addPromptOptions(settings.oai_settings);
                }, data => {
                    // The stored preset has the same options, so only the edit below differs.
                    store(data);
                    const index = data.openai_setting_names?.indexOf(startingPreset) ?? -1;
                    if (index < 0) return;
                    const body = JSON.parse(data.openai_settings[index]);
                    addPromptOptions(body);
                    data.openai_settings[index] = JSON.stringify(body);
                });
                await expectNewOpensWithoutAsking(page);

                const before = await editable(page);
                await edit(page);
                const edited = await editable(page);
                expect(edited).not.toEqual(before);
                await expectNewAsksAndKeepEdits(page);
                expect(await editable(page)).toEqual(edited);

                await page.evaluate(async () => (await import('/script.js')).saveSettings());
                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForPresets(page, expectedTab);
                expect(await editable(page)).toEqual(edited);
                await expectNewAsksAndKeepEdits(page);
                expect(await editable(page)).toEqual(edited);
                await checkReloaded(page);
            });
        }
    }
});
