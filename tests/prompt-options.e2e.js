/* global document, window, getComputedStyle */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

const screenshots = fileURLToPath(new URL('../screenshots/', import.meta.url));
const recordScreenshots = process.env.NECONYAN_OPTIONS_SCREENSHOTS === '1';
const PRESET = 'Options fixture';
const PLAIN = 'PLAIN_START {{user}} {{// untouched}}PLAIN_END';
const form = '#completion_prompt_manager_popup_entry_form';
test.setTimeout(300000);

async function capture(page, name) {
    if (!recordScreenshots) return;
    await fs.mkdir(screenshots, { recursive: true });
    await settleCssTransitions(page);
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard { display: none !important; }' });
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
}

async function seededAccount(app, phone) {
    let preset;
    const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
        const own = (identifier, name, content) => ({ identifier, name, role: 'system', system_prompt: false, content, injection_position: 0 });
        const remaining = settings.oai_settings.prompts.filter(prompt => prompt.identifier === 'chatHistory' || prompt.system_prompt);
        const prompts = [
            own('style', 'Optional User Instructions', '{{// Extra instructions for this story.}}{{setvar::style::STYLE_START STYLE_END}}{{trim}}'),
            own('reader', 'Reader', 'READER[{{getvar::style}}]'),
            own('plain', 'Plain prompt', PLAIN),
            ...remaining,
        ];
        Object.assign(settings.oai_settings, { prompts, preset_settings_openai: PRESET, bind_preset_to_connection: false,
            prompt_order: [{ character_id: 100001, order: prompts.map(prompt => ({ identifier: prompt.identifier, enabled: ['style', 'reader', 'plain', 'chatHistory'].includes(prompt.identifier) })) }],
            squash_system_messages: false, new_chat_prompt: '', names_behavior: -1, send_if_empty: '', custom_prompt_post_processing: '' });
        settings.extension_settings.note.default = '';
        settings.extension_settings.disabledExtensions.push('third-party/sillytavern-character-colors');
        preset = structuredClone(settings.oai_settings);
    } });
    await account.post('/api/presets/save', { apiId: 'openai', name: PRESET, preset });
    return account;
}

async function selectRoleplay(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    await expect(page.locator('#send_textarea')).toBeVisible();
}

async function openPrompts(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    const invitation = page.getByRole('button', { name: 'Not now', exact: true });
    if (await invitation.isVisible()) await invitation.click();
    await page.getByRole('tab', { name: 'Prompts', exact: false }).click();
    await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
    await page.locator('#completion_prompt_manager_drawer').evaluate(node => node.scrollIntoView({ block: 'start' }));
}

const row = (page, id) => page.locator(`#completion_prompt_manager_list [data-pm-identifier="${id}"]`);
const chip = (page, name, id = 'style') => row(page, id).locator('.prompt-manager-option-chip', { hasText: name });

async function send(app, page, text) {
    await page.locator('#left-nav-panel .sb-shell-close').click();
    // The app names the chat with a call of its own after the third message, so pick this message's call by its text.
    const own = () => app.provider.calls.filter(call => call.messages.at(-1)?.content === text);
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await expect.poll(() => own().length, { timeout: 60000 }).toBe(1);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press), { timeout: 60000 }).toBe(false);
    return own()[0].messages.map(message => message.content);
}

async function savedPrompt(page, id) {
    return page.evaluate(id => window.SillyTavern.getContext().promptManager.getPromptById(id), id);
}

async function addOption(card, index, name, text, addFirst = true) {
    if (addFirst) await card.getByRole('button', { name: 'Add option' }).click();
    const option = card.locator('.prompt-options-option').nth(index);
    await option.locator('.prompt-options-option-name').fill(name);
    await option.locator('.prompt-options-option-text').fill(text);
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport}: options are made in the editor, switched in the list and only the chosen ones are sent`, async ({ app }) => {
        const account = await seededAccount(app, phone);
        const page = await account.open({ workspace: false });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await selectRoleplay(page, account.avatar);
        await openPrompts(page);
        await expect(page.locator('.prompt-manager-options')).toHaveCount(0);
        const plainBefore = JSON.stringify(await savedPrompt(page, 'plain'));

        await row(page, 'style').locator('.prompt-manager-edit-action').click();
        const editor = page.locator('#completion_prompt_manager_options_block');
        await page.locator(`${form}_options_jump`).click();
        const genre = editor.locator('.prompt-options-set').nth(0);
        await genre.locator('.prompt-options-set-name').fill('Genre');
        await addOption(genre, 0, 'Comedy', 'Play it for laughs.', false);
        await addOption(genre, 1, 'Romance', 'Let feelings grow.');
        await addOption(genre, 2, 'Horror', 'Build dread.');
        await editor.getByRole('button', { name: 'Add set' }).click();
        const pace = editor.locator('.prompt-options-set').nth(1);
        await pace.locator('.prompt-options-set-name').fill('Pace');
        await pace.getByRole('button', { name: 'Only one' }).click();
        await addOption(pace, 0, 'Slowburn', 'Keep it a slow burn.', false);
        await addOption(pace, 1, 'Fast', 'Move fast.');
        await expect(pace.getByRole('switch', { name: 'Fast' })).toHaveAttribute('aria-checked', 'false');
        await genre.getByRole('switch', { name: 'Horror' }).click();
        await expect(page.locator(`${form}_options_jump .prompt-options-count`)).toHaveText('5');

        const text = page.locator(`${form}_prompt`);
        const template = '{{// Extra instructions for this story.}}{{setvar::style::STYLE_START {{options}} STYLE_END}}{{trim}}';
        await text.fill(template.replace('{{options}}', '{{options::Mood}}'));
        await page.locator(`${form}_save`).click();
        await expect(page.locator(`${form}_options_error`)).toContainText('Mood');
        expect((await savedPrompt(page, 'style')).neconyan_options).toBeUndefined();
        await text.fill(template);
        await expect(page.locator(`${form}_options_error`)).toBeHidden();
        await text.blur();
        await text.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await capture(page, `after-${viewport}-edit-prompt`);
        await page.locator(`${form}_options_jump`).click();
        await capture(page, `after-${viewport}-edit-prompt-options`);
        await page.locator(`${form}_save`).click();
        await expect(row(page, 'style').locator('.prompt-manager-option-chip')).toHaveCount(5);
        expect((await savedPrompt(page, 'style')).content).not.toContain('Build dread.');
        await expect(row(page, 'style').locator('.prompt-manager-prompt-preview')).toHaveText('Extra instructions for this story.');

        await expect(chip(page, 'Comedy')).toHaveAttribute('aria-pressed', 'true');
        await expect(chip(page, 'Horror')).toHaveAttribute('aria-pressed', 'false');
        await row(page, 'style').scrollIntoViewIfNeeded();
        await capture(page, `after-${viewport}-toggle-rows`);
        for (const box of await row(page, 'style').locator('.prompt-manager-option-chip').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) {
            expect(box).toBeGreaterThanOrEqual(phone ? 44 : 28);
        }
        expect(await row(page, 'style').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

        let sent = await send(app, page, 'First.');
        expect(sent).toContain('READER[STYLE_START Play it for laughs.\nLet feelings grow.\nKeep it a slow burn. STYLE_END]');
        expect(sent.join('\n')).not.toMatch(/nn-options|Build dread|Move fast/);
        expect(sent.some(content => /^PLAIN_START .+ PLAIN_END$/.test(content))).toBe(true);

        await openPrompts(page);
        await chip(page, 'Romance').click();
        await chip(page, 'Horror').click();
        await chip(page, 'Fast').click();
        await expect(chip(page, 'Slowburn')).toHaveAttribute('aria-pressed', 'false');
        await expect(chip(page, 'Fast')).toHaveAttribute('aria-pressed', 'true');
        sent = await send(app, page, 'Second.');
        expect(sent).toContain('READER[STYLE_START Play it for laughs.\nBuild dread.\nMove fast. STYLE_END]');
        expect(sent.join('\n')).not.toMatch(/nn-options|Let feelings grow|slow burn/);

        await page.evaluate(async () => (await import('/script.js')).saveSettings(0, { returnResult: true }));
        await page.reload();
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await selectRoleplay(page, account.avatar);
        await openPrompts(page);
        const pressed = () => row(page, 'style').locator('.prompt-manager-option-chip[aria-pressed="true"]').allInnerTexts();
        await expect.poll(pressed).toEqual(['Comedy', 'Horror', 'Fast']);
        expect(JSON.stringify(await savedPrompt(page, 'plain'))).toBe(plainBefore);
        await row(page, 'style').locator('.prompt-manager-edit-action').click();
        await expect(page.locator(`${form}_prompt`)).toHaveValue(template);
        await page.locator(`${form}_close, #completion_prompt_manager_popup_close_button`).first().click();

        // Save the preset, take it out through Export and back in under another name.
        await page.evaluate(async () => {
            const manager = window.SillyTavern.getContext().getPresetManager('openai');
            await manager.savePreset(manager.getSelectedPresetName());
        });
        const download = page.waitForEvent('download');
        await page.locator('#export_oai_preset').evaluate(node => node.click());
        await page.locator('dialog.popup[open] .popup-button-ok').click();
        const file = path.join(app.directory, 'Options imported.json');
        await (await download).saveAs(file);
        const exported = JSON.parse(await fs.readFile(file, 'utf8'));
        expect(exported.prompts.find(prompt => prompt.identifier === 'plain').content).toBe(PLAIN);
        expect(exported.prompts.find(prompt => prompt.identifier === 'style').content).toContain('Build dread.');
        await page.locator('#openai_preset_import_file').setInputFiles(file);
        await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatCompletionSettings.preset_settings_openai), { timeout: 20000 }).toBe('Options imported');
        await expect.poll(pressed).toEqual(['Comedy', 'Horror', 'Fast']);
        // The rows of the previous preset ignore presses until the list has been redrawn.
        await expect.poll(() => chip(page, 'Horror').evaluate(node => node.promptScope?.name), { timeout: 20000 }).toBe('Options imported');
        await chip(page, 'Horror').click();
        await expect(chip(page, 'Horror')).toHaveAttribute('aria-pressed', 'false');
        sent = await send(app, page, 'Third.');
        expect(sent).toContain('READER[STYLE_START Play it for laughs.\nMove fast. STYLE_END]');
        expect(errors).toEqual([]);
    });
}

test('phone: chips stay readable with the default, a pale and a dark accent, and long sets fold', async ({ app }) => {
    const account = await seededAccount(app, true);
    const page = await account.open({ workspace: false });
    await selectRoleplay(page, account.avatar);
    await openPrompts(page);
    await page.evaluate(() => {
        const manager = window.SillyTavern.getContext().promptManager;
        const options = ['Comedy', 'Romance', 'Horror', 'Mystery', 'Drama', 'Action', 'Fantasy', 'Noir', 'Western'].map((name, index) => ({ id: `opt${index}00`, name, text: `${name}.`, on: index < 2 }));
        manager.getPromptById('plain').neconyan_options = { version: 1, sets: [
            { id: 'folded', name: 'Genre', pick: 'any', options },
            { id: 'single', name: 'Pace', pick: 'one', options: [{ id: 'slow00', name: 'Slowburn', text: 'Slow.', on: true }, { id: 'fast00', name: 'Fast', text: 'Fast.', on: false }] }] };
        manager.sanitizeServiceSettings();
        return manager.render(false);
    });
    const chips = row(page, 'plain').locator('.prompt-manager-option-chip');
    await expect(chips).toHaveCount(4);
    const more = row(page, 'plain').locator('.prompt-manager-option-more');
    await expect(more).toHaveText('7 more');
    await more.click();
    await expect(chips).toHaveCount(11);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await more.click();
    await expect(chips).toHaveCount(4);

    for (const [name, rgba] of [['default', ''], ['pale', 'rgba(110,231,183,1)'], ['dark', 'rgba(126,34,206,1)']]) {
        if (rgba) await page.evaluate(rgba => document.querySelector('#sb-accent-primary-picker').dispatchEvent(new CustomEvent('change', { detail: { rgba } })), rgba);
        await page.waitForTimeout(400);
        await settleCssTransitions(page);
        const measured = await page.evaluate(() => {
            const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            const paint = values => { canvas.clearRect(0, 0, 1, 1); for (const value of values) { canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); } return [...canvas.getImageData(0, 0, 1, 1).data]; };
            const light = rgb => rgb.slice(0, 3).reduce((sum, value, index) => sum + (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index], 0);
            return [...document.querySelectorAll('[data-pm-identifier="plain"] .prompt-manager-option-chip-face')].map(face => {
                const layers = [];
                for (let node = face; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
                const back = ['white', ...layers];
                const [a, b] = [light(paint(back)), light(paint([...back, getComputedStyle(face).color]))];
                return { label: face.textContent.trim(), contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), border: getComputedStyle(face).borderColor };
            });
        });
        console.log('OPTION_ACCENT ' + JSON.stringify({ name, measured }));
        for (const value of measured) expect(value.contrast, `${name} ${value.label}`).toBeGreaterThanOrEqual(4.5);
        await row(page, 'plain').scrollIntoViewIfNeeded();
        await capture(page, `after-phone-accent-${name}`);
    }
});
