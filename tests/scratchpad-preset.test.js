import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getChatCompletionSamplerCapabilities } from '../public/scripts/openai-model-capabilities.js';
import { checkPreset } from '../public/scripts/scratchpad/checks/preset.js';
import { formatPresetValues } from '../public/scripts/scratchpad/checks/index.js';

const script = { main_api: 'openai' };
const oai_settings = { preset_settings_openai: 'Lantern' };
const prompts = [
    { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Write {{char}}\'s next reply.' },
    { identifier: 'charDescription', name: 'Char Description', marker: true },
    { identifier: 'nsfw', name: 'Spice', role: 'system', content: 'Off text.' },
    { identifier: 'reminder', name: 'Reminder', role: 'user', content: 'Stay in tense.', injection_position: 1, injection_depth: 2 },
];
const promptManager = {
    serviceSettings: {},
    configuration: { promptOrder: { dummyId: 100001 } },
    activeCharacter: { id: 7 },
    orders: new Map(),
    getPromptOrderForCharacter(character) { return this.orders.get(character?.id) ?? []; },
    getPromptById(id) { return prompts.find(item => item.identifier === id) ?? null; },
};
const power_user = {
    sysprompt: { enabled: true, name: 'Neutral', content: 'Be {{char}}.', post_history: 'Stay short.' },
    instruct: { enabled: false, preset: 'Alpaca' },
    context: { preset: 'Default', story_string: '{{description}}' },
};
const presetName = { value: 'Samplers' };
let getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set(['temperature', 'top_p'])) });
const getChatCompletionSamplerCapabilitiesForSettings = jest.fn(settings => getSamplerCapabilities(settings));

jest.unstable_mockModule('../public/script.js', () => ({ main_api: script.main_api, amount_gen: 80, max_context: 4096 }));
jest.unstable_mockModule('../public/scripts/openai.js', () => ({ oai_settings, promptManager, model_list: [], getChatCompletionModel: () => '', getChatCompletionSamplerCapabilitiesForSettings }));
jest.unstable_mockModule('../public/scripts/textgen-settings.js', () => ({ textgenerationwebui_settings: {} }));
jest.unstable_mockModule('../public/scripts/PromptManager.js', () => ({ INJECTION_POSITION: { RELATIVE: 0, ABSOLUTE: 1 } }));
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user }));
jest.unstable_mockModule('../public/scripts/preset-manager.js', () => ({ getPresetManager: api => ({
    getSelectedPresetName: () => ({ openai: 'Lantern', sysprompt: 'Neutral', context: 'Default', instruct: 'Alpaca' })[api] ?? presetName.value,
}) }));

async function load(api) {
    script.main_api = api;
    jest.resetModules();
    return import('../public/scripts/scratchpad/preset.js');
}
const { readCurrentPreset, currentPromptOrderId } = await load('openai');

beforeEach(() => {
    for (const key of Object.keys(oai_settings)) {
        delete oai_settings[key];
    }
    Object.assign(oai_settings, {
        preset_settings_openai: 'Lantern',
        temp_openai: 0.8,
        top_p_openai: 0.95,
        freq_pen_openai: 0.2,
        top_k_openai: 40,
        seed_openai: 42,
    });
    getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set(['temperature', 'top_p'])) });
    getChatCompletionSamplerCapabilitiesForSettings.mockClear();
    promptManager.orders = new Map([
        [7, [{ identifier: 'main', enabled: true }, { identifier: 'charDescription', enabled: true }, { identifier: 'nsfw', enabled: false }, { identifier: 'reminder', enabled: true }, { identifier: 'missing', enabled: true }]],
        [100001, [{ identifier: 'main', enabled: false }]],
    ]);
    prompts[0].content = 'Write {{char}}\'s next reply.';
});

describe('Scratchpad preset reader', () => {
    test('reads Prompt Manager modules in order with on, off, role, depth and raw text', () => {
        const preset = readCurrentPreset();
        expect(preset).toMatchObject({ kind: 'chat', api: 'Chat Completion', name: 'Lantern' });
        expect(preset.targets).toEqual([{ api: 'openai', name: 'Lantern' }]);
        expect(preset.modules).toEqual([
            { id: 'main', name: 'Main Prompt', enabled: true, marker: false, role: 'system', depth: null, content: 'Write {{char}}\'s next reply.' },
            { id: 'charDescription', name: 'Char Description', enabled: true, marker: true, role: '', depth: null, content: '' },
            { id: 'nsfw', name: 'Spice', enabled: false, marker: false, role: 'system', depth: null, content: 'Off text.' },
            { id: 'reminder', name: 'Reminder', enabled: true, marker: false, role: 'user', depth: 2, content: 'Stay in tense.' },
        ]);
    });

    test('keeps whitespace and literal macros in editable prompt text', () => {
        prompts[0].content = '  {{char}}\n\n{{lastMessage}}\n';
        expect(readCurrentPreset().modules[0].content).toBe(prompts[0].content);
    });

    test('falls back to the shared prompt order when the character has none', () => {
        promptManager.orders.delete(7);
        expect(readCurrentPreset().modules.map(item => [item.id, item.enabled])).toEqual([['main', false]]);
    });

    test('uses only the global prompt order for General even when a character is still active', () => {
        expect(readCurrentPreset({ globalOnly: true }).modules.map(item => [item.id, item.enabled])).toEqual([['main', false]]);
    });

    test('names the account prompt order for General and Conversation, and the character order otherwise', () => {
        expect(currentPromptOrderId()).toBe(7);
        expect(currentPromptOrderId({ globalOnly: true })).toBe(100001);
        promptManager.orders.delete(7);
        expect(currentPromptOrderId()).toBe(100001);
    });

    test('lists the system prompt, context and instruct templates in Text Completion', async () => {
        const { currentPresetName, readCurrentPreset } = await load('textgenerationwebui');
        const preset = readCurrentPreset();
        expect(currentPresetName()).toBe('Samplers');
        expect(preset).toMatchObject({ kind: 'text', api: 'Text Completion', name: 'Samplers' });
        expect(preset.modules.map(item => [item.name, item.enabled])).toEqual([
            ['System prompt: Neutral', true],
            ['Context template: Default', true],
            ['Instruct template: Alpaca', false],
        ]);
        expect(preset.modules[0].content).toBe('Be {{char}}.\n\nPost-history instructions:\nStay short.');
        expect(preset.modules[1].content).toBe('{{description}}');
        expect(preset.targets).toEqual([
            { api: 'sysprompt', name: 'Neutral', fields: { content: 'Be {{char}}.', post_history: 'Stay short.' } },
            { api: 'context', name: 'Default', fields: { story_string: '{{description}}', example_separator: '', chat_start: '' } },
            expect.objectContaining({ api: 'instruct', name: 'Alpaca', fields: expect.objectContaining({ input_sequence: '', output_sequence: '' }) }),
        ]);
    });

    test('filters Chat Completion samplers using a frozen Set in canonical CHAT_SAMPLERS order', () => {
        getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set(['top_p', 'temperature'])) });

        const preset = readCurrentPreset();

        expect(getChatCompletionSamplerCapabilitiesForSettings).toHaveBeenCalledWith(oai_settings);
        expect(preset.values.samplers).toEqual([
            { key: 'temperature', label: 'Temperature', value: 0.8 },
            { key: 'top_p', label: 'Top P', value: 0.95 },
        ]);
    });

    test('routes through real getChatCompletionSamplerCapabilities without mock drift', () => {
        oai_settings.chat_completion_source = 'openai';
        oai_settings.openai_model = 'gpt-4o';
        getSamplerCapabilities = settings => getChatCompletionSamplerCapabilities({
            source: settings.chat_completion_source,
            model: settings.openai_model,
        });

        const preset = readCurrentPreset();
        const expected = getChatCompletionSamplerCapabilities({ source: 'openai', model: 'gpt-4o' });

        expect(expected.supportedParameters).toBeInstanceOf(Set);
        expect(preset.values.samplers.map(item => item.key)).toEqual(
            ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty', 'seed']
                .filter(key => expected.supportedParameters.has(key)),
        );
    });

    test('returns empty samplers when supportedParameters is a genuine empty frozen Set', () => {
        getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set()) });

        const preset = readCurrentPreset();

        expect(preset.values.samplers).toEqual([]);
    });

    test('supports Array supportedParameters including empty arrays', () => {
        getSamplerCapabilities = () => ({ supportedParameters: ['seed', 'temperature'] });
        expect(readCurrentPreset().values.samplers).toEqual([
            { key: 'temperature', label: 'Temperature', value: 0.8 },
            { key: 'seed', label: 'Seed', value: 42 },
        ]);

        getSamplerCapabilities = () => ({ supportedParameters: [] });
        expect(readCurrentPreset().values.samplers).toEqual([]);
    });

    test('falls back to all 10 CHAT_SAMPLERS when resolver throws or returns missing/null/invalid supportedParameters', () => {
        const cases = [
            () => null,
            () => undefined,
            () => ({}),
            () => ({ supportedParameters: null }),
            () => ({ supportedParameters: 'temperature' }),
            () => { throw new Error('boom'); },
        ];

        for (const resolver of cases) {
            getSamplerCapabilities = resolver;
            const keys = readCurrentPreset().values.samplers.map(item => item.key);
            expect(keys).toEqual([
                'temperature',
                'top_p',
                'frequency_penalty',
                'presence_penalty',
                'top_k',
                'min_p',
                'top_a',
                'typical_p',
                'repetition_penalty',
                'seed',
            ]);
        }
    });

    test('omits temperature-extreme check and sampler summary line for empty Set while keeping positive control when temperature is supported', () => {
        oai_settings.temp_openai = 0;

        getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set()) });
        const emptyPreset = readCurrentPreset();
        expect(checkPreset(emptyPreset).findings.some(item => item.rule === 'preset-temperature-extreme')).toBe(false);
        expect(formatPresetValues(emptyPreset)).not.toContain('Temperature');

        getSamplerCapabilities = () => ({ supportedParameters: Object.freeze(new Set(['temperature'])) });
        const supportedPreset = readCurrentPreset();
        expect(checkPreset(supportedPreset).findings.some(item => item.rule === 'preset-temperature-extreme')).toBe(true);
        expect(formatPresetValues(supportedPreset)).toContain('Temperature: 0');
    });
});
