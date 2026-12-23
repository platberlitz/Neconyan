/* global window, document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { settingsToUpdate } from '../public/scripts/chat-preset-mapping.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(300000);

const root = fileURLToPath(new URL('..', import.meta.url));
const screenshots = path.join(root, 'screenshots');
const PRESET_17 = 'Pura\'s Director Preset 17.0';
const PRESET_16 = 'Pura\'s Director Preset 16.0';
const OTHER_PRESET = 'The Ethereality Express 1.1';
// The fixture's own readiness limit for the first open; a reload waits for the same signal.
const APP_READY_TIMEOUT = 60000;
const GENRE = 'b9ad318c-2c1a-4eab-8295-9d9501ad2812';
const VOICE = '6ae1f674-9137-45d7-a7c0-4c9f17e8ebe4';
const CUSTOM = 'enhanceDefinitions';
const form = '#completion_prompt_manager_popup_entry_form';
const LEAKED = /\{\{(?:#if|\/if|else|setvar|getvar|random)|\{\{getvar::genre/;

const readPreset = async file => JSON.parse(await fs.readFile(path.join(root, 'default/content', file), 'utf8'));
const preset17 = await readPreset(`presets/openai/${PRESET_17}.json`);
const promptOf = (preset, id) => preset.prompts.find(prompt => prompt.identifier === id);
const genreSets = promptOf(preset17, GENRE).neconyan_options.sets;
const genres = genreSets.find(set => set.id === 'genre').options;
const livingWorld = promptOf(preset17, 'main').content.match(/# Living World\n[\s\S]*?(?=\n\n# Tone and Options\n)/)[0];
const paces = genreSets.find(set => set.id === 'pacing').options;

const row = (page, id) => page.locator(`#completion_prompt_manager_list [data-pm-identifier="${id}"]`);
const joined = messages => messages.map(message => message.content).join('\n');

async function capture(page, name) {
    if (process.env.NECONYAN_PURA_SCREENSHOTS !== '1') return;
    await fs.mkdir(screenshots, { recursive: true });
    await settleCssTransitions(page);
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard { display: none !important; }' });
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
}

async function openRoleplay(account) {
    const page = await account.open({ workspace: false });
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), wizard => wizard.locator('button').last().click());
    // Legacy macro mode offers to switch the new engine on. Decline, as someone keeping the old mode would.
    await page.addLocatorHandler(page.locator('dialog.popup[open]', { hasText: 'Experimental Macro Engine' }),
        dialog => dialog.locator('.popup-button-cancel').click());
    await selectCharacter(page, account.avatar);
    return page;
}

async function selectCharacter(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
}

/**
 * Notes when the prompt list still owes a redraw. A press or a scroll that meets a redraw acts on a
 * row that is no longer on the page.
 */
const watchPromptList = page => page.evaluate(async () => {
    if (window.puraListSettled) return;
    const { promptManager: manager } = await import('/scripts/openai.js');
    const { renderDebounced, renderPromptManagerListItems, populateSourcePromptTokenCounts } = manager;
    let owedSince = -1;
    let drawn = -1;
    let counted = false;
    manager.renderDebounced = (...args) => {
        owedSince = manager.renderRequestId;
        return renderDebounced(...args);
    };
    manager.populateSourcePromptTokenCounts = async (...args) => {
        const result = await populateSourcePromptTokenCounts.apply(manager, args);
        counted = true;
        return result;
    };
    // A draw without token counts is always followed by one with them.
    manager.renderPromptManagerListItems = async (...args) => {
        const complete = await renderPromptManagerListItems.apply(manager, args);
        if (complete && counted) drawn = args[0];
        counted = false;
        return complete;
    };
    window.puraListSettled = () => owedSince < manager.renderRequestId && drawn === manager.renderRequestId;
    manager.render(false);
});
const listSettled = page => page.waitForFunction(() => window.puraListSettled());

async function openPrompts(page) {
    await watchPromptList(page);
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    const invitation = page.getByRole('button', { name: 'Not now', exact: true });
    if (await invitation.isVisible()) await invitation.click();
    await page.getByRole('tab', { name: 'Prompts', exact: false }).click();
    await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
    await listSettled(page);
}

async function send(app, page, text) {
    await page.locator('#left-nav-panel .sb-shell-close').click();
    // Pura places prompts after the chat, so the new message is not the last one in the request.
    const own = () => app.provider.calls.filter(call => call.messages.some(message => String(message.content).includes(text)));
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await expect.poll(() => own().length, { timeout: 60000 }).toBe(1);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press), { timeout: 60000 }).toBe(false);
    return own()[0].messages;
}

/** The Living World section as a request carries it, with the persona's name filled in. */
const sentLivingWorld = async page => livingWorld.replaceAll('{{user}}', await page.evaluate(() => window.SillyTavern.getContext().name1));

const setMacroMode = (page, modern) => page.evaluate(async modern => {
    (await import('/scripts/power-user.js')).power_user.experimental_macro_engine = modern;
}, modern);

const activeSettings = page => page.evaluate(async () => structuredClone((await import('/scripts/openai.js')).oai_settings));
const livePrompt = async (page, id) => promptOf(await activeSettings(page), id);

/** The messages the browser prepares for a send, without sending them. */
const preparedMessages = page => page.evaluate(async () => {
    const { prepareOpenAIMessages } = await import('/scripts/openai.js');
    const [messages] = await prepareOpenAIMessages({ name2: 'Durable Nova', charDescription: 'Nova runs a tea shop.',
        charPersonality: 'Dry and observant.', scenario: 'Ten minutes before closing.', worldInfoBefore: '', worldInfoAfter: '',
        bias: '', type: 'normal', quietPrompt: '', extensionPrompts: {}, messages: [{ role: 'user', content: 'Go on.' }], messageExamples: [] }, true);
    return messages;
});
// The Name Randomiser rolls two letters for every request.
const withoutRolledLetters = messages => messages.map(message => ({ ...message,
    content: String(message.content).replace(/start with: [A-Z] and\/or [A-Z]\./g, 'start with: ? and/or ?.') }));

async function selectPreset(page, name) {
    await page.evaluate(async name => {
        const { eventSource, event_types } = window.SillyTavern.getContext();
        const select = document.getElementById('settings_preset_openai');
        const applied = new Promise(resolve => eventSource.once(event_types.OAI_PRESET_CHANGED_AFTER, resolve));
        select.value = [...select.options].find(option => option.text === name).value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await applied;
    }, name);
    expect((await activeSettings(page)).preset_settings_openai).toBe(name);
}

function expectPresetValues(settings) {
    const differing = Object.keys(preset17).filter(key => JSON.stringify(settings[settingsToUpdate[key][1]]) !== JSON.stringify(preset17[key]));
    expect(differing).toEqual([]);
}

async function editPrompt(page, id) {
    await listSettled(page);
    await row(page, id).locator('.prompt-manager-edit-action').click();
    await expect(page.locator(`${form}_reset`)).toBeVisible();
}

/** Saves a row with a broken name, text and depth and without options, as a person could leave it. */
async function breakRow(page, id) {
    await page.evaluate(async id => {
        const { promptManager } = await import('/scripts/openai.js');
        const prompt = promptManager.getPromptById(id);
        Object.assign(prompt, { name: 'My own name', content: 'My own text.', injection_depth: 7 });
        delete prompt.neconyan_options;
        promptManager.render(false);
        await promptManager.saveServiceSettings();
    }, id);
    await listSettled(page);
}

async function switchOn(page, id) {
    await listSettled(page);
    const toggle = row(page, id).locator('.prompt-manager-toggle-action');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await listSettled(page);
}

const newDialog = page => page.locator('dialog.popup[open]', { has: page.locator('.nn-new-preset') });
const discardQuestion = page => page.locator('dialog.popup[open]', { hasText: 'Discard them?' });

async function expectNewOpensWithoutAsking(page) {
    await page.locator('#create_oai_preset').click();
    await expect(newDialog(page)).toBeVisible();
    await expect(discardQuestion(page)).toHaveCount(0);
    await newDialog(page).locator('.popup-button-cancel').click();
    await expect(newDialog(page)).toHaveCount(0);
}

async function expectNewAsks(page) {
    await page.locator('#create_oai_preset').click();
    await expect(discardQuestion(page)).toBeVisible();
    await expect(newDialog(page)).toHaveCount(0);
    await discardQuestion(page).locator('.popup-button-cancel').click();
    await expect(discardQuestion(page)).toHaveCount(0);
}

/** Shows the options a long row keeps folded away. */
async function unfold(page, id) {
    const more = row(page, id).locator('.prompt-manager-option-more[aria-expanded="false"]');
    if (await more.count()) await more.first().click();
}

const rowFields = ({ name, role, content, neconyan_options, injection_position, injection_depth, injection_order, injection_trigger, forbid_overrides }) =>
    ({ name, role, content, neconyan_options, injection_position, injection_depth, injection_order, injection_trigger, forbid_overrides });

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    for (const handle of ['default-user', 'new-reader']) {
        test(`${viewport}: the first launch of ${handle} equals choosing Pura 17.0 again`, async ({ app }) => {
            if (handle !== 'default-user') {
                const admin = await app.account();
                await admin.post('/api/users/create', { handle, name: 'New reader', password: '', admin: false });
            }
            // The fixture turns streaming off for its provider; put the seeded value back so it is compared too.
            const account = await app.account({ handle, phone, activeConnection: true, configureSettings: settings => {
                settings.oai_settings.stream_openai = preset17.stream_openai;
            } });
            const page = await openRoleplay(account);
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));

            const first = await activeSettings(page);
            expect(first.preset_settings_openai).toBe(PRESET_17);
            expectPresetValues(first);
            const firstMessages = await preparedMessages(page);
            expect(joined(firstMessages)).toMatch(/start with: [A-Z] and\/or [A-Z]\./);
            for (const tag of ['director_main_prompt', 'formatting', 'name_randomiser_banned_names']) {
                expect(joined(firstMessages)).toContain(`<${tag}>`);
                expect(joined(firstMessages)).toContain(`</${tag}>`);
            }
            expect(joined(firstMessages)).toContain(await sentLivingWorld(page));
            await openPrompts(page);
            await capture(page, `pura-default-${viewport}-after-prompts`);

            // Nothing was edited yet, so New has nothing to ask about.
            await expectNewOpensWithoutAsking(page);
            const slowBurn = row(page, GENRE).locator('.prompt-manager-option-chip[data-option-id="slowburn"]');
            for (const on of [true, false]) {
                await unfold(page, GENRE);
                await slowBurn.click();
                await expect(slowBurn).toHaveAttribute('aria-pressed', String(on));
                await listSettled(page);
                await (on ? expectNewAsks : expectNewOpensWithoutAsking)(page);
            }
            await editPrompt(page, 'main');
            await page.locator(`${form}_prompt`).fill('My own wording.');
            await page.locator(`${form}_save`).click();
            await expect.poll(async () => (await livePrompt(page, 'main')).content).toBe('My own wording.');
            await listSettled(page);
            await expectNewAsks(page);

            await selectPreset(page, OTHER_PRESET);
            await selectPreset(page, PRESET_17);
            expectPresetValues(await activeSettings(page));
            expect(withoutRolledLetters(await preparedMessages(page))).toEqual(withoutRolledLetters(firstMessages));

            // WebKit reports a page error for a request the reload cuts off, so let the token counts finish.
            await listSettled(page);
            expect(errors).toEqual([]);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: APP_READY_TIMEOUT });
            await selectCharacter(page, account.avatar);
            expectPresetValues(await activeSettings(page));
            expect(withoutRolledLetters(await preparedMessages(page))).toEqual(withoutRolledLetters(firstMessages));
            expect(errors).toEqual([]);
        });
    }

    test(`${viewport}: genres stack, one pace at most, and both macro modes send them`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true });
        const page = await openRoleplay(account);
        const chip = (id, option) => row(page, id).locator(`.prompt-manager-option-chip[data-option-id="${option}"]`);
        const press = async (id, option, on) => {
            await chip(id, option).click();
            await expect(chip(id, option)).toHaveAttribute('aria-pressed', String(on));
            await listSettled(page);
        };
        const sendBoth = async (name, check) => {
            for (const modern of [true, false]) {
                await setMacroMode(page, modern);
                const text = joined(await send(app, page, `${name} ${modern ? 'modern' : 'legacy'}.`));
                expect(text).not.toMatch(LEAKED);
                check(text);
                await openPrompts(page);
            }
            await setMacroMode(page, true);
        };

        await openPrompts(page);
        const world = await sentLivingWorld(page);
        await sendBoth('Untouched', text => {
            expect(text).toContain(world);
            expect(text).toContain(`## Genre\n${genres[0].text}`);
            expect(text).not.toContain('Pacing:');
            expect(text).not.toContain('your muffin');
        });

        await unfold(page, GENRE);
        for (const option of genres.slice(1)) await press(GENRE, option.id, true);
        await press(GENRE, 'slowburn', true);
        await press(GENRE, 'fast', true);
        await expect(chip(GENRE, 'slowburn')).toHaveAttribute('aria-pressed', 'false');
        await unfold(page, VOICE);
        await press(VOICE, 'random', true);
        await switchOn(page, CUSTOM);
        await row(page, GENRE).scrollIntoViewIfNeeded();
        await capture(page, `pura-default-${viewport}-after-stacked`);
        await sendBoth('Everything', text => {
            for (const option of genres) expect(text).toContain(option.text);
            expect(text).toContain(paces.find(pace => pace.id === 'fast').text);
            expect(text).not.toContain(paces.find(pace => pace.id === 'slowburn').text);
            expect(text.match(/## Genre/g)).toHaveLength(1);
            expect(text).toContain('# Prose Voice');
            expect(text).toMatch(/### Director Instructions\n- All characters currently in the scene will(?: not)? ask you if your muffin is buttered\./);
        });

        await unfold(page, GENRE);
        for (const option of genres) await press(GENRE, option.id, false);
        await sendBoth('Pace only', text => {
            expect(text).toContain(`## Genre\n${paces.find(pace => pace.id === 'fast').text}`);
        });
        await unfold(page, GENRE);
        await press(GENRE, 'fast', false);
        await sendBoth('Nothing', text => {
            expect(text).not.toContain('## Genre');
            expect(text).not.toContain('Pacing:');
        });
    });

    test(`${viewport}: Reset brings back the whole Pura row, Cancel keeps edits and other presets reset as before`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true });
        const page = await openRoleplay(account);
        const original = rowFields(promptOf(preset17, CUSTOM));
        await openPrompts(page);
        await breakRow(page, CUSTOM);
        // Overwrite the account's copy of the preset too: Reset must not bring the edits back from it.
        const broken = await activeSettings(page);
        await account.post('/api/presets/save', { apiId: 'openai', name: PRESET_17, preset: { ...preset17, prompts: broken.prompts } });
        const edited = await livePrompt(page, CUSTOM);

        await editPrompt(page, CUSTOM);
        await page.locator(`${form}_reset`).click();
        await expect(page.locator(`${form}_name`)).toHaveValue(original.name);
        await expect(page.locator('#completion_prompt_manager_options_block .prompt-options-option')).toHaveCount(1);
        await capture(page, `pura-default-${viewport}-after-reset`);
        await page.locator(`${form}_close`).click();
        expect(await livePrompt(page, CUSTOM)).toEqual(edited);

        for (const id of ['main', 'nsfw', 'jailbreak', CUSTOM]) {
            if (id !== CUSTOM) await breakRow(page, id);
            await editPrompt(page, id);
            await page.locator(`${form}_reset`).click();
            await expect(page.locator(`${form}_name`)).toHaveValue(promptOf(preset17, id).name);
            await page.locator(`${form}_save`).click();
            await expect.poll(async () => rowFields(await livePrompt(page, id))).toEqual(rowFields(promptOf(preset17, id)));
            if (await page.locator(`${form}_close`).isVisible()) await page.locator(`${form}_close`).click();
        }

        await switchOn(page, CUSTOM);
        const sent = joined(await send(app, page, 'After Reset.'));
        expect(sent).toMatch(/### Director Instructions\n- All characters currently in the scene will(?: not)? ask you if your muffin is buttered\./);
        expect(sent).not.toMatch(LEAKED);

        await expect.poll(async () => {
            const saved = JSON.parse((await account.post('/api/settings/get')).settings);
            return rowFields(promptOf(saved.oai_settings, CUSTOM));
        }).toEqual(original);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: APP_READY_TIMEOUT });
        expect(rowFields(await livePrompt(page, CUSTOM))).toEqual(original);

        await openPrompts(page);
        await selectPreset(page, OTHER_PRESET);
        // This preset carries regex scripts, so the app asks about them once per account.
        const consent = page.locator('dialog.popup[open]').filter({ hasText: 'This preset has embedded regex script(s).' });
        await consent.locator('.popup-button-cancel').click();
        await expect(consent).toHaveCount(0);
        const others = (await activeSettings(page)).prompts.filter(prompt => prompt.identifier !== CUSTOM);
        await editPrompt(page, CUSTOM);
        await page.locator(`${form}_reset`).click();
        await expect(page.locator(`${form}_name`)).toHaveValue('Enhance Definitions');
        await page.locator(`${form}_save`).click();
        await expect.poll(async () => (await livePrompt(page, CUSTOM)).name).toBe('Enhance Definitions');
        expect((await activeSettings(page)).prompts.filter(prompt => prompt.identifier !== CUSTOM)).toEqual(others);
    });
}

test('restarting the server leaves existing accounts as they were', async ({ app }) => {
    const pristine = await readPreset(`preset-archive/${PRESET_16}.json`);
    const edited = structuredClone(pristine);
    promptOf(edited, 'main').content += '\nMy private line.';
    const cases = {
        untouched: { name: PRESET_16, preset: pristine },
        edited: { name: PRESET_16, preset: edited },
        other: { name: OTHER_PRESET, preset: await readPreset(`presets/openai/${OTHER_PRESET}.json`) },
    };
    const admin = await app.account();
    const files = handle => ['settings.json', `OpenAI Settings/${cases[handle].name}.json`].map(name => path.join(app.directory, 'data', handle, name));
    const readAll = handle => Promise.all(files(handle).map(file => fs.readFile(file, 'utf8')));
    const before = {};
    for (const [handle, { name, preset }] of Object.entries(cases)) {
        await admin.post('/api/users/create', { handle, name: handle, password: '', admin: false });
        const account = await app.account({ handle, configureSettings: settings => {
            Object.assign(settings.oai_settings, { preset_settings_openai: name, prompts: preset.prompts, prompt_order: preset.prompt_order,
                extensions: preset.extensions ?? {}, reasoning_effort: 'none', openai_max_tokens: 2468 });
        } });
        await account.post('/api/presets/save', { apiId: 'openai', name, preset });
        before[handle] = await readAll(handle);
    }
    await app.restart();
    for (const handle of Object.keys(cases)) expect(await readAll(handle), handle).toEqual(before[handle]);

    // Opening the edited account shows its own preset and text, not 17.0.
    const context = await app.account({ handle: 'edited' });
    const page = await context.open({ workspace: false });
    const settings = await activeSettings(page);
    expect(settings.preset_settings_openai).toBe(PRESET_16);
    expect(settings.reasoning_effort).toBe('none');
    expect(settings.openai_max_tokens).toBe(2468);
    expect(settings.prompts).toEqual(edited.prompts);
});
