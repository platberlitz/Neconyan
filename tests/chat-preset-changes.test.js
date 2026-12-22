import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import { createChatPresetRecord, getUnrecordedPresetStart, hasChatPresetChanges, matchesChatPresetRecord } from '../public/scripts/chat-preset-changes.js';
import { reconcilePromptOptions, togglePromptOption } from '../public/scripts/prompt-options.js';

const defaultPrompts = [
    { identifier: 'main', name: 'Main Prompt', role: 'system', system_prompt: true, content: 'Built in' },
    { identifier: 'chatHistory', name: 'Chat History', system_prompt: true, marker: true },
];
const defaultPromptOrder = [
    { identifier: 'main', enabled: true },
    { identifier: 'chatHistory', enabled: true },
];
const options = { defaultPrompts, defaultPromptOrder, defaultBiasPresets: { 'Default (none)': [] } };
const stored = {
    temperature: 1,
    openai_max_context: 8192,
    stream_openai: true,
    wi_format: 'One\r\nTwo',
    bias_presets: { Mine: [{ id: 'a', text: 'cat', value: 5 }] },
    prompts: [...defaultPrompts, { identifier: 'mine', name: 'Mine', role: 'system', content: 'Hello' }],
    prompt_order: [{ character_id: 100001, order: [...defaultPromptOrder, { identifier: 'mine', enabled: true }] }],
};
const createLive = () => ({
    ...structuredClone(stored),
    bias_presets: { 'Default (none)': [], ...structuredClone(stored.bias_presets) },
});
const changed = edit => {
    const live = createLive();
    edit(live);
    return hasChatPresetChanges(live, stored, options);
};

describe('unsaved Chat Completion preset changes', () => {
    test('an untouched preset has none', () => {
        expect(changed(() => { })).toBe(false);
    });

    test.each([
        ['a slider', live => { live.temperature = 0.8; }],
        ['a number box', live => { live.openai_max_context = '4096'; }],
        ['a tick box', live => { live.stream_openai = false; }],
        ['a text box', live => { live.wi_format = 'One'; }],
        ['a prompt text', live => { live.prompts[2].content = 'Changed'; }],
        ['a new prompt', live => { live.prompts.push({ identifier: 'new', name: 'New', content: '' }); }],
        ['a deleted prompt', live => { live.prompts.pop(); }],
        ['a prompt switched off', live => { live.prompt_order[0].order[2].enabled = false; }],
        ['a moved prompt', live => { live.prompt_order[0].order.reverse(); }],
        ['a logit bias entry', live => { live.bias_presets.Mine[0].value = 6; }],
        ['a deleted logit bias list', live => { delete live.bias_presets.Mine; }],
    ])('%s counts', (_name, edit) => {
        expect(changed(edit)).toBe(true);
    });

    test.each([
        ['a number kept as text', live => { live.openai_max_context = '8192'; }],
        ['plain line endings', live => { live.wi_format = 'One\nTwo'; }],
        ['new logit bias ids', live => { live.bias_presets.Mine[0].id = 'b'; }],
        ['written-out prompt defaults', live => {
            Object.assign(live.prompts[2], { injection_position: 0, injection_depth: 4, injection_order: 100, injection_trigger: [], forbid_overrides: false });
        }],
        ['a value with no saved or default version', live => { live.reasoning_effort = 'high'; }],
    ])('%s does not count', (_name, edit) => {
        expect(changed(edit)).toBe(false);
    });

    test('built-in prompts and order the app adds count only once edited', () => {
        const bare = { prompts: [], prompt_order: [] };
        const live = {
            prompts: structuredClone(defaultPrompts),
            prompt_order: [{ character_id: 100001, order: structuredClone(defaultPromptOrder) }],
        };
        expect(hasChatPresetChanges(live, bare, options)).toBe(false);
        live.prompts[0].content = 'Changed';
        expect(hasChatPresetChanges(live, bare, options)).toBe(true);
    });

    test('a value the preset does not hold counts once it differs from the default', () => {
        const defaults = { top_p: 1 };
        expect(hasChatPresetChanges({ top_p: '1' }, stored, { defaults })).toBe(false);
        expect(hasChatPresetChanges({ top_p: 0.9 }, stored, { defaults })).toBe(true);
    });

    test('ignored keys and missing presets are left alone', () => {
        expect(hasChatPresetChanges({ temperature: 2 }, stored, { ignoredKeys: ['temperature'] })).toBe(false);
        expect(hasChatPresetChanges({ temperature: 2 }, undefined)).toBe(false);
    });

    test('a switched prompt option counts, but tidying option sets on load does not', () => {
        const prompt = {
            identifier: 'mine', name: 'Mine', role: 'system', content: 'Style\n{{options}}',
            neconyan_options: { version: 1, sets: [{ id: 'genre1', name: ' Genre ', options: [
                { id: 'comedy', name: 'Comedy', text: 'Funny.', on: true },
                { id: 'horror', name: 'Horror', text: 'Dread.' },
            ] }] },
        };
        const saved = { prompts: [prompt] };
        const live = structuredClone(saved);
        expect(reconcilePromptOptions(live.prompts[0])).toBe(true);
        expect(hasChatPresetChanges(live, saved)).toBe(false);
        expect(saved.prompts[0].neconyan_options.sets[0].name).toBe(' Genre ');

        live.prompts[0].neconyan_options = togglePromptOption(live.prompts[0].neconyan_options, 'genre1', 'horror', true);
        expect(hasChatPresetChanges(live, saved)).toBe(true);
    });
});

describe('record of settings without edits', () => {
    const optionSet = { version: 1, sets: [{ id: 'genre1', name: 'Genre', pick: 'any', options: [
        { id: 'comedy', name: 'Comedy', text: 'Funny.', on: true },
        { id: 'horror', name: 'Horror', text: 'Dread.', on: false },
    ] }] };
    const start = () => {
        const live = { ...createLive(), top_p: 0.9, nudge: '' };
        const prompt = live.prompts.find(({ identifier }) => identifier === 'mine');
        Object.assign(prompt, { content: 'Style\n{{options}}', neconyan_options: structuredClone(optionSet) });
        reconcilePromptOptions(prompt);
        return live;
    };
    const record = JSON.parse(JSON.stringify(createChatPresetRecord(start(), ['openai_max_context'])));
    const recordOptions = { ...options, defaults: { top_p: 1, nudge: 'Built in' }, ignoredKeys: ['openai_max_context'] };
    const isClean = (edit, preset = stored, more = {}) => {
        const live = start();
        edit(live);
        return matchesChatPresetRecord(live, record, preset, { ...recordOptions, ...more });
    };

    test('untouched settings match, whatever the preset and the defaults have become', () => {
        const updated = { ...structuredClone(stored), temperature: 0.7, wi_format: 'New', prompts: [], prompt_order: [], bias_presets: {} };
        expect(hasChatPresetChanges(start(), stored, recordOptions)).toBe(true);
        expect(isClean(() => { })).toBe(true);
        expect(isClean(() => { }, updated, { defaults: { top_p: 0.5, nudge: 'New' } })).toBe(true);
    });

    test.each([
        ['a sampling setting', live => { live.temperature = 0.8; }],
        ['streaming', live => { live.stream_openai = false; }],
        ['new wording', live => { live.nudge = 'Mine'; }],
        ['a prompt text', live => { live.prompts[2].content += ' More.'; }],
        ['a switched prompt', live => { live.prompt_order[0].order[2].enabled = false; }],
        ['a moved prompt', live => { live.prompt_order[0].order.reverse(); }],
        ['a new prompt', live => { live.prompts.push({ identifier: 'new', name: 'New', content: '' }); }],
        ['a deleted prompt', live => { live.prompts.pop(); }],
        ['a chosen prompt option', live => { live.prompts[2].neconyan_options = togglePromptOption(live.prompts[2].neconyan_options, 'genre1', 'horror', true); }],
        ['a logit bias entry', live => { live.bias_presets.Mine[0].value = 6; }],
        ['a deleted logit bias list', live => { delete live.bias_presets.Mine; }],
        ['a setting made equal to the preset', live => { live.top_p = 1; }],
    ])('%s counts as an edit', (_name, edit) => {
        expect(isClean(edit)).toBe(false);
    });

    test('built-in entries the app adds later count only once edited', () => {
        const added = { identifier: 'later', name: 'Later', system_prompt: true, content: 'Added' };
        const more = { defaultPrompts: [...defaultPrompts, added], defaultBiasPresets: { ...options.defaultBiasPresets, Later: [] } };
        const add = live => {
            live.prompts.push({ ...added });
            live.bias_presets.Later = [];
        };
        expect(isClean(add, stored, more)).toBe(true);
        expect(isClean(live => { add(live); live.prompts.at(-1).content = 'Mine'; }, stored, more)).toBe(false);
        expect(isClean(live => { add(live); live.bias_presets.Later.push({ text: 'cat', value: 1 }); }, stored, more)).toBe(false);
    });

    test('values left out of the record are compared with the preset', () => {
        expect(isClean(live => { live.added = 'same'; }, { ...stored, added: 'same' })).toBe(true);
        expect(isClean(live => { live.added = 'mine'; }, { ...stored, added: 'same' })).toBe(false);
        expect(isClean(live => { live.openai_max_context = 4096; })).toBe(true);
    });
});

describe('older account whose start was never remembered', () => {
    const defaults = { stream_openai: false, function_calling: false, reasoning_effort: 'auto', extensions: {} };
    const preset = {
        stream_openai: true, function_calling: true, reasoning_effort: 'low', extensions: { promptTags: { tags: [] } },
        prompts: [{ identifier: 'main', content: 'Preset' }], prompt_order: [{ character_id: 1, order: [{ identifier: 'main', enabled: true }] }],
    };
    const untouched = () => structuredClone({ ...preset, function_calling: false, reasoning_effort: 'auto', extensions: {} });
    const asks = live => {
        const start = getUnrecordedPresetStart(live, preset, defaults);
        return !start || hasChatPresetChanges(live, start, { defaults });
    };

    test('an untouched account has nothing to lose', () => {
        expect(hasChatPresetChanges(untouched(), preset, { defaults })).toBe(true);
        expect(asks(untouched())).toBe(false);
    });

    test.each([
        ['a setting put back to its built-in default', live => { live.stream_openai = false; }],
        ['a setting that began at its default', live => { live.reasoning_effort = 'high'; }],
        ['an edited prompt', live => { live.prompts[0].content = 'Mine'; }],
        ['a switched prompt', live => { live.prompt_order[0].order[0].enabled = false; }],
        ['a chosen prompt option', live => { live.prompts[0].neconyan_options = { version: 1, sets: [{ id: 'g', name: 'G', options: [{ id: 'a', name: 'A', text: 'A', on: true }] }] }; }],
    ])('%s still counts as an edit', (_name, edit) => {
        const live = untouched();
        edit(live);
        expect(asks(live)).toBe(true);
    });

    test('a loaded preset gets no such allowance', () => {
        const live = { ...untouched(), extensions: preset.extensions };
        expect(getUnrecordedPresetStart(live, preset, defaults)).toBeNull();
        expect(getUnrecordedPresetStart(untouched(), { ...preset, extensions: {} }, defaults)).toBeNull();
        expect(asks({ ...structuredClone(preset), function_calling: false })).toBe(true);
    });
});

describe('older account from the September 2026 starting file', () => {
    const { settings, preset } = JSON.parse(readFileSync(new URL('./fixtures/september-2026-starting-account.json', import.meta.url), 'utf8'));
    const defaults = { impersonation_prompt: preset.impersonation_prompt };
    const keys = ['temperature', 'openai_max_tokens', 'stream_openai', 'prompts', 'prompt_order', 'impersonation_prompt'];
    const untouched = () => structuredClone({ ...Object.fromEntries(keys.map(key => [key, preset[key]])), impersonation_prompt: settings.impersonation_prompt, extensions: {} });
    const asks = (live, stored = preset) => {
        const start = getUnrecordedPresetStart(live, stored, defaults);
        return !start || hasChatPresetChanges(live, start, { defaults });
    };

    test('the retired impersonation prompt is no edit', () => {
        expect(settings.impersonation_prompt).not.toBe(preset.impersonation_prompt);
        expect(hasChatPresetChanges(untouched(), preset, { defaults })).toBe(true);
        expect(asks(untouched())).toBe(false);
    });

    test.each([
        ['one changed character in it', live => { live.impersonation_prompt = live.impersonation_prompt.replace('1 reply', '2 reply'); }],
        ['an emptied box', live => { live.impersonation_prompt = ''; }],
        ['sampling', live => { live.temperature = 0.35; }],
        ['streaming', live => { live.stream_openai = !live.stream_openai; }],
        ['an edited prompt', live => { live.prompts.find(prompt => prompt.identifier === 'main').content = 'Mine'; }],
        ['a switched prompt', live => { live.prompt_order[0].order[0].enabled = !live.prompt_order[0].order[0].enabled; }],
        ['a chosen prompt option', live => { live.prompts[0].neconyan_options = { version: 1, sets: [{ id: 'g', name: 'G', options: [{ id: 'a', name: 'A', text: 'A', on: true }] }] }; }],
    ])('%s still counts as an edit', (_name, edit) => {
        const live = untouched();
        edit(live);
        expect(asks(live)).toBe(true);
    });

    test('a preset with its own impersonation prompt gets no such allowance', () => {
        expect(asks(untouched(), { ...preset, impersonation_prompt: 'My preset wording' })).toBe(true);
    });
});
