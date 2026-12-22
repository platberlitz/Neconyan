import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const openAiSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'openai.js'), 'utf8');

function getFunctionSource(name) {
    const marker = `function ${name}(`;
    const start = openAiSource.indexOf(marker);

    expect(start).toBeGreaterThanOrEqual(0);

    const bodyStart = openAiSource.indexOf(') {', start) + 2;
    let depth = 0;

    for (let index = bodyStart; index < openAiSource.length; index++) {
        const char = openAiSource[index];
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth--;
            if (depth === 0) {
                return openAiSource.slice(start, index + 1);
            }
        }
    }

    throw new Error(`Unable to find function source for ${name}`);
}

describe('OpenAI custom favorites wiring', () => {
    test('builds both custom model lists in one replacement while retaining the selected model', () => {
        const source = getFunctionSource('saveModelList');
        const start = source.indexOf('if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {');
        const end = source.indexOf('if (oai_settings.chat_completion_source == chat_completion_sources.AIMLAPI)', start);
        const block = source.slice(start, end);
        const targets = [[], []];
        let queries = 0;
        let replacements = 0;
        let changeEvents = 0;

        const context = {
            chat_completion_sources: { CUSTOM: 'custom' },
            oai_settings: { chat_completion_source: 'custom', custom_model: 'saved' },
            model_list: [{ id: 'alpha' }, { id: 'saved' }, { id: '<unsafe>' }],
            keepModel: false,
            document: {
                querySelectorAll: () => {
                    queries++;
                    return targets.map(target => ({ replaceChildren: fragment => {
                        replacements++;
                        target.splice(0, target.length, ...fragment.options);
                    } }));
                },
                createDocumentFragment: () => ({ options: [], append(option) { this.options.push(option); } }),
            },
            Option: function (text, value, defaultSelected = false, selected = false) {
                Object.assign(this, { text, value, defaultSelected, selected });
            },
            $: () => ({ val: () => ({ trigger: () => { changeEvents++; } }) }),
        };

        vm.runInNewContext(block, context);
        expect(queries).toBe(1);
        expect(replacements).toBe(2);
        expect(targets[0]).toEqual(targets[1]);
        expect(targets[0].map(option => option.value)).toEqual(['', 'alpha', 'saved', '<unsafe>']);
        expect(targets[0].filter(option => option.selected).map(option => option.value)).toEqual(['saved']);
        expect(targets[0][1]).not.toBe(targets[1][1]);
        expect(changeEvents).toBe(0);

        context.oai_settings.custom_model = '';
        vm.runInNewContext(block, context);
        expect(targets[0]).toHaveLength(4);
        expect(changeEvents).toBe(1);

        // The quiet fill after entering a URL never picks a model for the person.
        context.keepModel = true;
        vm.runInNewContext(block, context);
        expect(targets[0]).toHaveLength(4);
        expect(changeEvents).toBe(1);
    });

    test('imports the Custom endpoint favorites key helper', () => {
        expect(openAiSource).toContain('getCustomEndpointFavoritesKey,');
        expect(openAiSource).toContain('} from \'./openai-preset-utils.js\';');
    });

    test('reads model favorites from URL-scoped Custom buckets', () => {
        const getterSource = getFunctionSource('getModelFavoritesForSource');

        expect(getterSource).toContain('const favoritesKey = getCustomEndpointFavoritesKey(source, settings.custom_url);');
        expect(getterSource).toContain('source === chat_completion_sources.CUSTOM && favoritesKey !== source && !Object.hasOwn(favoritesStore, favoritesKey)');
        expect(getterSource).toContain('favoritesStore[favoritesKey] = Array.isArray(favoritesStore[source]) ? [...favoritesStore[source]] : [];');
        expect(getterSource).toContain('favoritesStore[favoritesKey] = [...new Set(');
        expect(getterSource).toContain('return favoritesStore[favoritesKey];');
    });

    test('writes model favorites back to the resolved storage bucket', () => {
        const setterSource = getFunctionSource('setModelFavoritesForSource');

        expect(setterSource).toContain('const favoritesKey = getCustomEndpointFavoritesKey(source, settings.custom_url);');
        expect(setterSource).toContain('favoritesStore[favoritesKey] = [...new Set(');
    });

    test('renders DOM model ID favorites alphabetically without mutating the store', () => {
        const rebuildSource = getFunctionSource('rebuildModelIdSearchControl');

        expect(rebuildSource).toContain('const favorites = [...getModelFavoritesForSource(control.source)].sort((left, right) => left.localeCompare(right));');
    });

    test('refreshes Custom model ID favorites after endpoint profile changes', () => {
        const setCustomEndpointSource = getFunctionSource('setCustomEndpointPreset');
        const urlUpdateIndex = setCustomEndpointSource.indexOf('commitCustomEndpointUrl(normalizedPreset.url, { paired: true });');
        const modelSelectIndex = setCustomEndpointSource.indexOf('$(\'#model_custom_select\').val(oai_settings.custom_model);');
        const refreshIndex = setCustomEndpointSource.indexOf('refreshModelIdSearchControlsForSource(chat_completion_sources.CUSTOM);');
        const reconnectIndex = setCustomEndpointSource.indexOf('reconnectOpenAi();');

        expect(urlUpdateIndex).toBeGreaterThanOrEqual(0);
        expect(modelSelectIndex).toBeGreaterThan(urlUpdateIndex);
        expect(refreshIndex).toBeGreaterThan(modelSelectIndex);
        expect(reconnectIndex).toBeGreaterThan(refreshIndex);
    });

    test('refreshes Custom model ID favorites when manually changing the endpoint URL', () => {
        expect(openAiSource).toContain('$(\'#custom_api_url_text\').on(\'change\', function () {');
        expect(openAiSource).toMatch(/\$\('#custom_api_url_text'\)\.on\('change', function \(\) \{\s*enterCustomEndpointUrl\(/);
        expect(openAiSource).toMatch(/const enterCustomEndpointUrl = url => \{[\s\S]*if \(oai_settings\.chat_completion_source === chat_completion_sources\.CUSTOM\) \{[\s\S]*refreshModelIdSearchControlsForSource\(chat_completion_sources\.CUSTOM\);[\s\S]*\};/);
    });

    test('waits for a typing pause before rebuilding the Custom model lists', () => {
        const start = openAiSource.indexOf('let customModelControlsTimer = null;');
        const end = openAiSource.indexOf('$(\'#openai_model_id\').on(\'input\'', start);
        const block = openAiSource.slice(start, end);
        const handler = block.slice(block.indexOf('$(\'#custom_model_id\').on(\'input\''));

        expect(start).toBeGreaterThanOrEqual(0);
        expect(handler).toContain('oai_settings.custom_model = String($(this).val());');
        expect(handler).toMatch(/if \(event\.originalEvent\) \{\s*clearTimeout\(customModelControlsTimer\);\s*customModelControlsTimer = setTimeout\(refreshCustomModelControls, 250\);\s*\} else \{\s*refreshCustomModelControls\(\);\s*\}/);
        expect(handler).not.toMatch(/^\s*refreshModelIdSearchControlsForSource\(/m);
        expect(block).toMatch(/const refreshCustomModelControls = \(\) => \{[\s\S]*refreshModelIdSearchControlsForSource\(chat_completion_sources\.CUSTOM\);[\s\S]*updateOpenAISettingsGroupVisibility\(\);/);
        expect(block).toMatch(/\$\('#custom_model_id'\)\.on\('change', function \(\) \{\s*if \(customModelControlsTimer !== null\) \{\s*refreshCustomModelControls\(\);/);
    });

    test('createModelPickerGroupHeading sets lang="en" only on untranslated vendor/brand headings', () => {
        const trMap = new Map([
            ['Favorites', 'Favoriler'],
            ['Current', 'Geçerli'],
            ['From API', 'API\'den'],
        ]);
        const context = vm.createContext({
            document: {
                createElement: tag => ({ tag, className: '', textContent: '', lang: '' }),
            },
            translate: value => trMap.get(value) ?? value,
        });
        vm.runInContext(`${getFunctionSource('createModelPickerGroupHeading')}\nglobalThis.createModelPickerGroupHeading = createModelPickerGroupHeading;`, context);

        expect(context.createModelPickerGroupHeading('Favoriler').lang).toBe('');
        expect(context.createModelPickerGroupHeading('Geçerli').lang).toBe('');
        expect(context.createModelPickerGroupHeading('API\'den').lang).toBe('');
        expect(context.createModelPickerGroupHeading('Mistral').lang).toBe('en');
        expect(context.createModelPickerGroupHeading('OpenAI').lang).toBe('en');
    });
});
