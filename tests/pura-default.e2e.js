/* global window, document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const PRESET_17 = 'Pura\'s Director Preset 17.0';
const PRESET_16 = 'Pura\'s Director Preset 16.0';
const OTHER_PRESET = 'The Ethereality Express 1.1';
const GENRE_ID = 'b9ad318c-2c1a-4eab-8295-9d9501ad2812';
const CUSTOM_ID = 'enhanceDefinitions';
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

async function openPromptsPanel(page) {
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
        await page.locator('#qig-setup-wizard .popup-button-close, #qig-setup-wizard .popup-button-cancel, #qig-setup-wizard button').last().click();
    });
    await page.evaluate(() => {
        window.NeconyanShell.openTab('left', 'presets');
    });
    const promptsTab = page.getByRole('tab', { name: 'Prompts', exact: true });
    if (await promptsTab.isVisible().catch(() => false)) {
        await promptsTab.click();
    }
    await expect(page.locator('#completion_prompt_manager_list')).toBeVisible({ timeout: 30000 });
}

async function selectCharacter(page, avatar) {
    await page.evaluate(async charAvatar => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        const id = context.characters.findIndex(c => c.avatar === charAvatar);
        if (id < 0 || !await core.selectCharacterById(id, { switchMenu: false })) {
            throw new Error('Fixture character unavailable');
        }
        delete context.chatMetadata.variables;
    }, avatar);
}

async function dryRunMessages(page, experimentalMacroEngine = true) {
    return page.evaluate(async useModern => {
        const { power_user } = await import('/scripts/power-user.js');
        const prev = power_user.experimental_macro_engine;
        power_user.experimental_macro_engine = useModern;
        try {
            const { prepareOpenAIMessages } = await import('/scripts/openai.js');
            const [messages] = await prepareOpenAIMessages({
                name2: 'Durable Nova',
                charDescription: 'Nova runs a tea shop.',
                charPersonality: 'Dry and observant.',
                scenario: 'Ten minutes before closing.',
                worldInfoBefore: '',
                worldInfoAfter: '',
                bias: '',
                type: 'normal',
                quietPrompt: '',
                extensionPrompts: {},
                messages: [{ role: 'user', content: 'Go on.' }],
                messageExamples: [],
            }, true);
            return messages;
        } finally {
            power_user.experimental_macro_engine = prev;
        }
    }, experimentalMacroEngine);
}

function joinedText(messages) {
    return messages.map(m => m.content).join('\n');
}

async function snapshotPresetState(page) {
    return page.evaluate(async () => {
        const openai = await import('/scripts/openai.js');
        const { settingsToUpdate } = await import('/scripts/chat-preset-mapping.js');
        const settingKeys = [...new Set(Object.values(settingsToUpdate).map(([, s]) => s))];
        const values = {};
        for (const key of settingKeys) {
            if (key === 'bias_preset_selected') continue;
            values[key] = structuredClone(openai.oai_settings[key]);
        }
        const rows = [...document.querySelectorAll('#completion_prompt_manager_list li.completion_prompt_manager_prompt')]
            .map(li => ({ id: li.dataset.pmIdentifier, text: li.textContent?.replace(/\s+/g, ' ').trim() ?? '' }));
        const chipsOn = [...document.querySelectorAll('#completion_prompt_manager_list .completion_prompt_manager_option_chip[aria-pressed="true"], #completion_prompt_manager_list .nn-prompt-option-chip[aria-pressed="true"]')]
            .map(el => el.textContent?.trim())
            .filter(Boolean);
        return {
            selected: openai.oai_settings.preset_settings_openai,
            origin: structuredClone(openai.oai_settings.extensions?.neconyan_preset_origin ?? null),
            promptTags: structuredClone(openai.oai_settings.extensions?.promptTags?.rules ?? null),
            promptCount: openai.oai_settings.prompts?.length ?? 0,
            orderCount: openai.oai_settings.prompt_order?.find(o => o.character_id === 100001)?.order?.length ?? 0,
            values,
            rows,
            chipsOn,
        };
    });
}

async function setPromptOptionsState(page, promptId, toggles) {
    await page.evaluate(async ({ id, changes }) => {
        const { promptManager } = await import('/scripts/openai.js');
        const { saveSettingsDebounced } = await import('/script.js');
        const { PROMPT_OPTIONS_FIELD, compilePromptOptions, promptOptionsTemplate, togglePromptOption } = await import('/scripts/prompt-options.js');
        const prompt = promptManager.getPromptById(id);
        if (!prompt) throw new Error(`Missing prompt ${id}`);
        let opts = structuredClone(prompt[PROMPT_OPTIONS_FIELD]);
        for (const [setId, optionId, on] of changes) {
            const next = togglePromptOption(opts, setId, optionId, on);
            if (!next) throw new Error(`Missing option ${setId}.${optionId}`);
            opts = next;
        }
        const compiled = compilePromptOptions(promptOptionsTemplate(prompt.content, opts), opts);
        if (compiled.errors.length > 0) throw new Error(compiled.errors.join('; '));
        prompt.content = compiled.content;
        prompt[PROMPT_OPTIONS_FIELD] = compiled.options;
        promptManager.render(false);
        saveSettingsDebounced();
    }, { id: promptId, changes: toggles });
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';

    test(`fresh account first launch matches full re-selection and survives reload (${label})`, async ({ app }) => {
        const account = await app.account({
            activeConnection: true,
            phone,
            configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
            },
        });
        const page = await account.open({ workspace: false });
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await selectCharacter(page, account.avatar);
        await openPromptsPanel(page);

        const firstState = await snapshotPresetState(page);
        const firstPrompt = await dryRunMessages(page, true);

        expect(firstState.selected).toBe(PRESET_17);
        expect(firstState.origin).toEqual({ family: 'pura-director', version: '17.0' });
        expect(firstState.promptCount).toBe(32);
        expect(firstState.orderCount).toBe(32);
        expect(firstState.rows.length).toBe(33);
        expect(Object.keys(firstState.promptTags ?? {}).length).toBeGreaterThanOrEqual(3);

        // Reselect another preset and switch back to Pura 17.0 to exercise full preset loading.
        await page.evaluate(async ({ other, target }) => {
            const sel = document.getElementById('settings_preset_openai');
            const findIdx = name => [...sel.options].find(o => o.text === name)?.value;
            const otherIdx = findIdx(other);
            const targetIdx = findIdx(target);
            if (!otherIdx || !targetIdx) throw new Error('Preset options missing');
            sel.value = otherIdx;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(r => setTimeout(r, 250));
            sel.value = targetIdx;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(r => setTimeout(r, 250));
        }, { other: OTHER_PRESET, target: PRESET_17 });

        const reselectState = await snapshotPresetState(page);
        const reselectPrompt = await dryRunMessages(page, true);

        const differing = Object.keys(firstState.values).filter(k =>
            JSON.stringify(firstState.values[k]) !== JSON.stringify(reselectState.values[k]),
        );
        expect(differing).toEqual([]);
        expect(reselectState.promptTags).toEqual(firstState.promptTags);
        const normaliseNpcLetters = messages => messages.map(msg => ({
            ...msg,
            content: typeof msg.content === 'string'
                ? msg.content.replace(/start with: [A-Z] and\/or [A-Z]\./g, 'start with: <L1> and/or <L2>.')
                : msg.content,
        }));
        expect(joinedText(firstPrompt)).toMatch(/start with: [A-Z] and\/or [A-Z]\./);
        expect(joinedText(reselectPrompt)).toMatch(/start with: [A-Z] and\/or [A-Z]\./);
        expect(normaliseNpcLetters(reselectPrompt)).toEqual(normaliseNpcLetters(firstPrompt));
        const stripTokenBadge = rows => rows.map(row => ({
            ...row,
            text: row.text.replace(/\bPin (?:-|\d+)(?=\s|$)/g, 'Pin <TOKENS>'),
        }));
        expect(stripTokenBadge(reselectState.rows)).toEqual(stripTokenBadge(firstState.rows));

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => Boolean(window.SillyTavern?.getContext?.()?.characters));
        await openPromptsPanel(page);
        const reloadedState = await snapshotPresetState(page);
        expect(reloadedState.selected).toBe(PRESET_17);
        expect(reloadedState.values).toEqual(firstState.values);
        expect(pageErrors).toEqual([]);
    });

    test(`grouped options, both macro modes, send, and full Reset work (${label})`, async ({ app }) => {
        const account = await app.account({ activeConnection: true, phone });
        const page = await account.open({ workspace: false });
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await selectCharacter(page, account.avatar);
        await openPromptsPanel(page);

        // Verify no horizontal overflow on the Prompts list before editing.
        const listOverflow = await page.evaluate(() => {
            const el = document.getElementById('completion_prompt_manager_list');
            return el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0;
        });
        expect(listOverflow).toBeLessThanOrEqual(1);

        // 1. Default modern vs legacy mode parity & no leaked syntax.
        const defaultModern = joinedText(await dryRunMessages(page, true));
        const defaultLegacy = joinedText(await dryRunMessages(page, false));
        for (const text of [defaultModern, defaultLegacy]) {
            expect(text).toContain('## Genre');
            expect(text).toContain('An immersive literary narrative');
            expect(text).not.toMatch(/\{\{#if|\{\{\/if\}\}|\{\{setvar::|\{\{getvar::|\{\{random::/);
            expect(text).not.toContain('muffin is buttered');
        }

        // 2. Stack all 8 additional genres + slowburn then switch pacing to fast (one at most).
        await setPromptOptionsState(page, GENRE_ID, [
            ['genre', 'comedy', true],
            ['genre', 'romance', true],
            ['genre', 'horror', true],
            ['genre', 'mystery', true],
            ['genre', 'thriller', true],
            ['genre', 'fantasy', true],
            ['genre', 'scifi', true],
            ['genre', 'sliceoflife', true],
            ['pacing', 'slowburn', true],
        ]);
        await setPromptOptionsState(page, GENRE_ID, [['pacing', 'fast', true]]);
        const stackedModern = joinedText(await dryRunMessages(page, true));
        const stackedLegacy = joinedText(await dryRunMessages(page, false));
        for (const text of [stackedModern, stackedLegacy]) {
            expect(text).toContain('## Genre');
            expect(text).toMatch(/Pacing:\s*fast/i);
            expect(text).not.toMatch(/Pacing:\s*slow/i);
            expect(text).not.toMatch(/\{\{#if|\{\{\/if\}\}|\{\{setvar::|\{\{getvar::/);
        }

        // 3. All genre and pacing options OFF omits bare ## Genre heading in both modes.
        await setPromptOptionsState(page, GENRE_ID, [
            ['genre', 'adaptive', false],
            ['genre', 'comedy', false],
            ['genre', 'romance', false],
            ['genre', 'horror', false],
            ['genre', 'mystery', false],
            ['genre', 'thriller', false],
            ['genre', 'fantasy', false],
            ['genre', 'scifi', false],
            ['genre', 'sliceoflife', false],
            ['pacing', 'fast', false],
        ]);
        expect(joinedText(await dryRunMessages(page, true))).not.toContain('## Genre');
        expect(joinedText(await dryRunMessages(page, false))).not.toContain('## Genre');

        // 4. Pace-only keeps heading + pacing in both modes.
        await setPromptOptionsState(page, GENRE_ID, [['pacing', 'fast', true]]);
        for (const modern of [true, false]) {
            const text = joinedText(await dryRunMessages(page, modern));
            expect(text).toContain('## Genre');
            expect(text).toMatch(/Pacing:\s*fast/i);
            expect(text).not.toMatch(/\{\{#if|\{\{\/if\}\}|\{\{setvar::|\{\{getvar::/);
        }

        // Restore default macro engine after legacy checks, then test Reset Optional User Instructions.
        await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            power_user.experimental_macro_engine = true;
            document.querySelectorAll('dialog[open].popup').forEach(d => {
                if (/Experimental Macro Engine/.test(d.textContent || '')) {
                    d.querySelector('.popup-button-cancel')?.click();
                }
            });
        });

        // 5. Reset Optional User Instructions: Cancel preserves edits, Reset restores whole row, Save persists, Send includes muffin.
        await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const p = promptManager.getPromptById(id);
            p.name = 'Broken Name';
            p.content = 'Broken content without wrapper';
            p.injection_depth = 7;
            promptManager.selectedPromptId = id;
            promptManager.loadPromptIntoEditForm(p);
            promptManager.showPopup('edit');
        }, CUSTOM_ID);
        await expect(page.locator('#completion_prompt_manager_popup_entry_form_reset')).toBeVisible();
        await page.locator('#completion_prompt_manager_popup_entry_form_reset').click();

        const afterReset = await page.evaluate(() => ({
            name: document.getElementById('completion_prompt_manager_popup_entry_form_name').value,
            content: document.getElementById('completion_prompt_manager_popup_entry_form_prompt').value,
            depth: document.getElementById('completion_prompt_manager_popup_entry_form_injection_depth').value,
        }));
        expect(afterReset.name).toBe('Optional User Instructions');
        expect(afterReset.content).toContain('{{setvar::custom::');
        expect(afterReset.depth).toBe('2');

        // Cancel preserves saved edits.
        await page.evaluate(async () => {
            const { promptManager } = await import('/scripts/openai.js');
            promptManager.hidePopup();
            promptManager.clearEditForm();
        });
        const afterCancel = await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const p = promptManager.getPromptById(id);
            return { name: p.name, content: p.content, depth: p.injection_depth };
        }, CUSTOM_ID);
        expect(afterCancel).toEqual({ name: 'Broken Name', content: 'Broken content without wrapper', depth: 7 });

        // Reset again, then Save and enable the row.
        await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const p = promptManager.getPromptById(id);
            promptManager.selectedPromptId = id;
            promptManager.loadPromptIntoEditForm(p);
            promptManager.showPopup('edit');
        }, CUSTOM_ID);
        await page.locator('#completion_prompt_manager_popup_entry_form_reset').click();
        await page.evaluate(async () => {
            const { promptManager } = await import('/scripts/openai.js');
            await promptManager.optionsEditorReady;
        });
        await page.locator('#completion_prompt_manager_popup_entry_form_save').click();
        await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const { saveSettingsDebounced } = await import('/script.js');
            const entry = promptManager.getPromptOrderEntry(promptManager.activeCharacter, id);
            if (entry) entry.enabled = true;
            promptManager.render(false);
            saveSettingsDebounced();
        }, CUSTOM_ID);

        const afterSave = await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const p = promptManager.getPromptById(id);
            return { name: p.name, content: p.content, depth: p.injection_depth, optionsCount: p.neconyan_options?.sets?.[0]?.options?.length ?? 0 };
        }, CUSTOM_ID);
        expect(afterSave.name).toBe('Optional User Instructions');
        expect(afterSave.content).toContain('{{setvar::custom::');
        expect(afterSave.content).toContain('muffin is buttered');
        expect(afterSave.depth).toBe(2);
        expect(afterSave.optionsCount).toBe(1);

        // Close drawer if covering composer, then send real message and verify muffin line arrives.
        await page.evaluate(() => window.NeconyanShell.closeTab?.('left'));
        await page.locator('#send_textarea').fill('Pura test message');
        await page.locator('#send_but').click();
        await expect.poll(() => app.provider.calls.filter(c => c.messages?.some(m => m.content === 'Pura test message')).length, { timeout: 60000 }).toBe(1);
        const sent = app.provider.calls.find(c => c.messages?.some(m => m.content === 'Pura test message')).messages;
        expect(joinedText(sent)).toMatch(/will(?: not)? ask you if your muffin is buttered\./);

        // Reload persists restored row.
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => Boolean(window.SillyTavern?.getContext?.()?.characters));
        const afterReload = await page.evaluate(async id => {
            const { promptManager } = await import('/scripts/openai.js');
            const p = promptManager.getPromptById(id);
            return { name: p.name, content: p.content, depth: p.injection_depth, optionsCount: p.neconyan_options?.sets?.[0]?.options?.length ?? 0 };
        }, CUSTOM_ID);
        expect(afterReload.name).toBe('Optional User Instructions');
        expect(afterReload.content).toContain('{{setvar::custom::');
        expect(afterReload.depth).toBe(2);
        expect(afterReload.optionsCount).toBe(1);

        expect(pageErrors).toEqual([]);
    });
}

test('existing accounts on 16.0 stay untouched after server restart', async ({ app }) => {
    const archive16Raw = await fs.readFile(path.join(REPO_ROOT, 'default/content/preset-archive/Pura\'s Director Preset 16.0.json'), 'utf8');
    const archive16 = JSON.parse(archive16Raw);
    const account = await app.account({
        activeConnection: false,
        configureSettings(settings) {
            settings.oai_settings.preset_settings_openai = PRESET_16;
            settings.oai_settings.openai_max_tokens = 2468;
            settings.oai_settings.prompts = structuredClone(archive16.prompts);
            settings.oai_settings.prompt_order = structuredClone(archive16.prompt_order);
        },
    });
    const page = await account.open({ workspace: false });
    await openPromptsPanel(page);
    const state = await snapshotPresetState(page);
    expect(state.selected).toBe(PRESET_16);
    expect(state.values.openai_max_tokens).toBe(2468);
});
