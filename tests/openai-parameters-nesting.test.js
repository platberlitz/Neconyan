import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const openAiSource = read('public', 'scripts', 'openai.js');
const tabManagerSource = read('public', 'scripts', 'extensions', 'third-party', 'ChatCompletionTabs', 'components', 'openai-tab-manager.js');
const neconyanCss = read('public', 'css', 'neconyan.css');
const indexHtml = read('public', 'index.html');

function getGroupConfig(id) {
    const start = openAiSource.indexOf(`id: '${id}'`);
    expect(start).toBeGreaterThan(-1);
    const end = openAiSource.indexOf('],', start);
    return openAiSource.slice(start, end);
}

describe('Presets Parameters nesting', () => {
    test('prompt templates get their own top-level group instead of sitting inside Output', () => {
        const output = getGroupConfig('sb-openai-output');
        const templates = getGroupConfig('sb-openai-prompt-templates');

        expect(templates).toContain('title: \'Built-in wording\'');
        expect(templates).toContain('#main_prompt_quick_edit_textarea');
        expect(templates).toContain('#impersonation_prompt_textarea');
        expect(output).not.toContain('#main_prompt_quick_edit_textarea');
        expect(output).not.toContain('#impersonation_prompt_textarea');
        expect(output).toContain('#character_names_none');
        expect(output).toContain('#continue_postfix_none');
        const order = ['budget', 'output', 'advanced', 'rarely-changed', 'prompt-templates', 'preset-linking'].map(name => openAiSource.indexOf(`id: 'sb-openai-${name}'`));
        expect(order.every(position => position > -1)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('drawers inside a Parameters group become always-open titled sections', () => {
        const start = openAiSource.indexOf('function flattenOpenAISettingsSubdrawer(');
        const body = openAiSource.slice(start, openAiSource.indexOf('\n}\n', start));

        expect(body).toContain('drawer.classList.remove(\'inline-drawer\'');
        expect(body).toContain('drawer.classList.add(\'sb-openai-settings-section\')');
        expect(body).toContain('header?.classList.remove(\'inline-drawer-toggle\', \'inline-drawer-header\')');
        expect(body).toContain('header?.querySelector(\':scope > .inline-drawer-icon\')?.remove()');
        expect(body).toContain('content?.style.removeProperty(\'display\')');
        expect(openAiSource).toContain('flattenOpenAISettingsSubdrawer($block[0]);');
        expect(openAiSource).toContain('flattenOpenAISettingsSubdrawer($drawer[0]);');
    });

    test('preset linking is the last Parameters section, not a drawer under the preset picker', () => {
        const linking = getGroupConfig('sb-openai-preset-linking');
        const presetHeader = indexHtml.slice(indexHtml.indexOf('<div id="openai_api-presets">'), indexHtml.indexOf('<div id="textgenerationwebui_api-presets">'));
        const openAiSettings = indexHtml.slice(indexHtml.indexOf('<div id="openai_settings">'), indexHtml.indexOf('<!-- end of OpenAI settings-->'));

        expect(linking).toContain('title: \'Switching Presets\'');
        expect(openAiSource).toContain('fa-circle-chevron-down inline-drawer-icon down');
        expect(neconyanCss).not.toMatch(/#sb-openai-preset-linking [^{]*\.inline-drawer-icon/);
        expect(linking).toContain('#openai_settings > div > #openai_preset_linking');
        expect(openAiSource.indexOf('id: \'sb-openai-advanced\'')).toBeLessThan(openAiSource.indexOf('id: \'sb-openai-preset-linking\''));
        expect(presetHeader).not.toContain('bind_preset_to_connection');
        expect(presetHeader).not.toContain('Preset API/Sampler Linking');
        for (const id of ['bind_preset_to_connection', 'bind_preset_to_sampling', 'model_sampling_profiles_enabled']) {
            expect(openAiSettings).toContain(`id="${id}"`);
        }
        expect(tabManagerSource).toContain('\'#left-nav-panel #sb-openai-prompt-templates\',\n                        \'#left-nav-panel #sb-openai-preset-linking\',');
    });

    test('samplers wait in a hidden holder for the Sampling page instead of a Parameters drawer', () => {
        const samplers = getGroupConfig('sb-openai-sampling-source');

        expect(samplers).toContain('holder: true');
        expect(samplers).toContain('#temp_openai');
        expect(openAiSource).toContain('$(\'<div>\', { id: group.id, hidden: true })');
        for (const source of [openAiSource, read('public', 'scripts', 'neconyan-tabs.js')]) {
            expect(source).not.toMatch(/sb-openai-sampling(?!-source)/);
        }
    });

    test('the Parameters tab carries the new group and sections are divided', () => {
        expect(tabManagerSource).toContain('\'#left-nav-panel #sb-openai-output\',\n                        \'#left-nav-panel #sb-openai-advanced\',\n                        \'#left-nav-panel #sb-openai-rarely-changed\',\n                        \'#left-nav-panel #sb-openai-prompt-templates\',');
        expect(neconyanCss).toContain('.sb-openai-settings-section:not(:first-child) > .sb-openai-settings-section-header');
    });

    test('every prompt template field has a fullscreen expand button', () => {
        const fields = [
            'main_prompt_quick_edit_textarea',
            'nsfw_prompt_quick_edit_textarea',
            'jailbreak_prompt_quick_edit_textarea',
            'impersonation_prompt_textarea',
            'wi_format_textarea',
            'scenario_format_textarea',
            'personality_format_textarea',
            'group_nudge_prompt_textarea',
            'newchat_prompt_textarea',
            'newgroupchat_prompt_textarea',
            'newexamplechat_prompt_textarea',
            'continue_nudge_prompt_textarea',
            'send_if_empty_textarea',
        ];

        for (const id of fields) {
            expect(indexHtml).toContain(`id="${id}"`);
            expect(indexHtml).toContain(`<i class="editor_maximize fa-solid fa-maximize right_menu_button" data-for="${id}" title="Expand the editor" data-i18n="[title]Expand the editor"></i>`);
        }
    });

    test('quick prompt edits save when the expanded editor writes back', () => {
        const promptManagerSource = read('public', 'scripts', 'PromptManager.js');
        const start = promptManagerSource.indexOf('const handleQuickEditSave = (event) => {');
        const block = promptManagerSource.slice(start, promptManagerSource.indexOf('bindQuickEditSave(this.updateQuickEdit(\'jailbreak\'', start));

        expect(start).toBeGreaterThan(-1);
        expect(block).toContain('textarea.addEventListener(\'blur\', handleQuickEditSave);');
        expect(block).toContain('event.isTrigger');
        expect(block).toContain('saveExpandedQuickEdit(textarea);');
        expect(block).toContain('bindQuickEditSave(this.updateQuickEdit(\'main\'');
        expect(block).toContain('bindQuickEditSave(this.updateQuickEdit(\'nsfw\'');
    });
});
