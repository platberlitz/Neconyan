import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
    SANDBOX_IMAGE_LIST_KEYS,
    SANDBOX_OVERRIDE_KEYS,
    buildSandboxSettings,
    createSandboxDraft,
    draftFromEntry,
    getSandboxSettingKey,
    listIgnoredControls,
    loadSandboxDraft,
    normalizeSandboxDraft,
    persistSandboxDraft,
    readSandboxValues,
    withoutReferenceImages,
} from '../public/scripts/extensions/quick-image-gen/lib/sandbox-state.js';
import { VARIATION_LIMIT, countVariationPlan, expandVariationPlan, parsePromptAxis } from '../public/scripts/extensions/quick-image-gen/lib/sandbox-plan.js';
import { createSandboxQueue } from '../public/scripts/extensions/quick-image-gen/lib/sandbox-queue.js';
import {
    NEGATIVE_PRESETS,
    appendTags,
    applySuggestion,
    buildSandboxPromptInstruction,
    parsePromptFile,
    suggestTags,
} from '../public/scripts/extensions/quick-image-gen/lib/sandbox-prompt-tools.js';
import { shownStyleName } from '../public/scripts/extensions/quick-image-gen/captions.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'quick-image-gen', 'index.js'), 'utf8');
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values };
}

describe('Image Sandbox draft', () => {
    test('an override can never be a key or an address', () => {
        const keyFields = [...source.match(/const PROVIDER_KEY_FIELDS = \{([\s\S]*?)\n\};/)[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
        expect(keyFields).toContain('pixaiKey');
        for (const key of SANDBOX_OVERRIDE_KEYS) {
            expect(keyFields).not.toContain(key);
            expect(key).not.toMatch(/key|url|token|secret|password/i);
        }
        const draft = normalizeSandboxDraft({ version: 1, overrides: { steps: 20, pixaiKey: 'x', localUrl: 'http://x', autoInsert: true } });
        expect(draft.overrides).toEqual({ steps: 20 });
    });

    test('survives a round trip and falls back to a clean draft', () => {
        const storage = createStorage({ broken: '{', old: JSON.stringify({ version: 0, prompt: 'x' }) });
        const draft = { ...createSandboxDraft(), prompt: 'a cat', addToGallery: false, tab: 'queue', overrides: { seed: 0, width: 768 } };
        expect(persistSandboxDraft(storage, 'k', draft)).toBe(true);
        expect(loadSandboxDraft(storage, 'k')).toEqual(draft);
        expect(loadSandboxDraft(storage, 'broken')).toEqual(createSandboxDraft());
        expect(loadSandboxDraft(storage, 'old')).toEqual(createSandboxDraft());
        expect(createSandboxDraft().addToGallery).toBe(true);
        expect(persistSandboxDraft({ setItem() { throw new Error('full'); } }, 'k', draft)).toBe(false);
    });

    test('clamps numbers and drops values of the wrong type', () => {
        const { overrides } = normalizeSandboxDraft({
            version: 1,
            overrides: { width: 9000, steps: '0', cfgScale: 7.5, seed: 'abc', batchCount: 99, strength: 2, appendQuality: 'yes', sampler: ' ' },
        });
        expect(overrides).toEqual({ width: 2048, steps: 1, cfgScale: 7.5, batchCount: 10, strength: 1 });
    });

    test('builds run settings without touching the source and with chat automation off', () => {
        const live = {
            provider: 'proxy', proxyModel: 'old', proxySteps: 25, steps: 30, proxyRefImages: ['data:a'], localRefImage: 'data:b',
            autoInsert: true, useLastMessage: true, useLLMPrompt: true, twoStepPrompt: true, reviewBeforeGenerate: true, enableParagraphPicker: true,
        };
        const before = structuredClone(live);
        const built = buildSandboxSettings({
            base: withoutReferenceImages(live),
            overrides: { model: 'new', steps: 12, extraInstructions: 'soft' },
            getModelKey: () => 'proxyModel',
            prompt: 'p',
            negative: 'n',
        });
        expect(live).toEqual(before);
        expect(built).toMatchObject({
            proxyModel: 'new', proxySteps: 12, steps: 30, proxyExtraInstructions: 'soft', prompt: 'p', negativePrompt: 'n', localRefImage: '',
            autoInsert: false, useLastMessage: false, useLLMPrompt: false, twoStepPrompt: false, reviewBeforeGenerate: false, enableParagraphPicker: false,
        });
        for (const key of SANDBOX_IMAGE_LIST_KEYS) expect(built[key]).toEqual([]);
        expect(readSandboxValues(built, () => 'proxyModel')).toMatchObject({ model: 'new', steps: 12, provider: 'proxy' });
    });

    test('maps values to the setting each service reads', () => {
        expect(getSandboxSettingKey('strength', 'local')).toBe('localDenoise');
        expect(getSandboxSettingKey('strength', 'pixai')).toBeNull();
        expect(getSandboxSettingKey('seed', 'proxy')).toBe('proxySeed');
        expect(getSandboxSettingKey('seed', 'novelai')).toBe('seed');
    });

    test('names the controls a service ignores', () => {
        expect(listIgnoredControls({ steps: false, cfgScale: true, sampler: false, seed: true }, false)).toEqual(['Steps', 'Sampler', 'Negative prompt']);
    });

    test('reuses a picture without applying its style twice', () => {
        expect(draftFromEntry({ prompt: 'p', negative: 'n', provider: 'pixai', metadataSettings: { model: 'm', seed: 7, width: 512, height: 768 } })).toEqual({
            prompt: 'p', negative: 'n', configurationId: '',
            overrides: { provider: 'pixai', model: 'm', seed: 7, width: 512, height: 768, style: 'none', appendQuality: false, batchCount: 1 },
        });
    });
});

describe('Image Sandbox variations', () => {
    test('expands bracket groups and leaves plain brackets alone', () => {
        expect(parsePromptAxis('[red|blue] cat, [soft:0.5]').map(item => item.prompt)).toEqual(['red cat, [soft:0.5]', 'blue cat, [soft:0.5]']);
        expect(parsePromptAxis('[a|b] [c|]').map(item => item.prompt)).toEqual(['a c', 'a ', 'b c', 'b ']);
    });

    test('multiplies prompts and both axes and labels each cell', () => {
        const plan = expandVariationPlan({
            prompt: '[red|blue] cat',
            axes: [{ kind: 'steps', values: '20, 30' }, { kind: 'size', values: '512x768' }],
        });
        expect(plan.total).toBe(4);
        expect(plan.cells[0]).toEqual({ prompt: 'red cat', overrides: { steps: 20, width: 512, height: 768 }, configurationId: null, label: 'red · 20 · 512 × 768' });
    });

    test('uses prompt lines and configurations', () => {
        const plan = expandVariationPlan({
            prompt: 'ignored',
            axes: [{ kind: 'prompt', values: 'a cat\n\na dog' }, { kind: 'configuration', values: 'one\ngone' }],
            configurations: [{ id: 'one', name: 'Soft' }],
        });
        expect(plan.cells.map(cell => [cell.prompt, cell.configurationId, cell.label])).toEqual([['a cat', 'one', 'a cat · Soft'], ['a dog', 'one', 'a dog · Soft']]);
    });

    test('refuses plans above the limit without building them', () => {
        const prompt = '[1|2|3|4|5|6|7|8|9|0]'.repeat(12);
        const plan = expandVariationPlan({ prompt });
        expect(plan.total).toBe(10 ** 12);
        expect(plan.cells).toEqual([]);
        expect(parsePromptAxis(prompt).length).toBe(VARIATION_LIMIT + 1);
    });

    test('reports values it cannot use', () => {
        expect(countVariationPlan({ prompt: 'x', axes: [{ kind: 'steps', values: '20 abc 900' }, { kind: 'size', values: '64x64' }] }))
            .toEqual({ total: 1, factors: [], invalid: ['abc', '900', '64x64'] });
    });
});

describe('Image Sandbox queue', () => {
    function setup(options = {}) {
        const calls = [];
        const runJob = jest.fn((job, hooks) => new Promise((resolve, reject) => {
            calls.push({ job, hooks, resolve, reject });
            hooks.signal.addEventListener('abort', () => reject(hooks.signal.reason));
        }));
        return { calls, runJob, queue: createSandboxQueue({ runJob, ...options }) };
    }

    test('runs one job at a time and drops its settings afterwards', async () => {
        const { calls, queue } = setup();
        const [first, second] = queue.add([{ settings: { key: 'x' } }, { settings: {} }]);
        expect([first.state, second.state]).toEqual(['running', 'queued']);
        calls[0].hooks.onEntries(['one']);
        calls[0].resolve({ failures: ['f'] });
        await flush();
        expect(first).toMatchObject({ state: 'done', entries: ['one'], failures: ['f'], settings: null });
        expect(second.state).toBe('running');
    });

    test('stop keeps finished pictures and holds back waiting jobs', async () => {
        const { calls, queue } = setup();
        const group = queue.start([{}, {}]);
        const [waiting] = queue.add([{}]);
        calls[0].hooks.onEntries(['kept']);
        expect(queue.stop()).toBe(2);
        await flush();
        expect(group.map(job => job.state)).toEqual(['cancelled', 'cancelled']);
        expect(group[0].entries).toEqual(['kept']);
        expect(calls[0].hooks.signal.aborted).toBe(true);
        expect(waiting.state).toBe('queued');
        expect(queue.isPaused()).toBe(true);
        expect(calls).toHaveLength(1);
        queue.resume();
        expect(waiting.state).toBe('running');
    });

    test('Generate goes ahead of waiting jobs, even when the queue is held', async () => {
        const { calls, queue } = setup();
        queue.add([{ name: 'a' }, { name: 'b' }]);
        queue.stop();
        await flush();
        queue.start([{ name: 'now' }]);
        expect(calls.at(-1).job.name).toBe('now');
        calls.at(-1).resolve();
        await flush();
        expect(calls).toHaveLength(2);
    });

    test('a failed job is not run again and does not stop the next', async () => {
        const { calls, runJob, queue } = setup();
        const [first] = queue.add([{}, {}]);
        calls[0].reject(new Error('no credit'));
        await flush();
        expect(first.state).toBe('failed');
        expect(first.error.message).toBe('no credit');
        calls[1].resolve();
        await flush();
        expect(runJob).toHaveBeenCalledTimes(2);
        expect(queue.isBusy()).toBe(false);
    });

    test('limits waiting jobs and stops everything on request', async () => {
        const { queue, runJob } = setup({ limit: 3 });
        expect(queue.add([{}, {}, {}, {}, {}])).toHaveLength(3);
        expect(queue.add([{}])).toHaveLength(0);
        expect(queue.stopAll()).toBe(3);
        await flush();
        expect(runJob).toHaveBeenCalledTimes(1);
        queue.clearFinished();
        expect(queue.list()).toEqual([]);
    });
});

describe('Image Sandbox names', () => {
    test('an art style is shown in the current language, and an unknown one is not looked up', () => {
        const words = { 'Oil Painting': 'Ölbild', Macro: 'wrong', Landscape: 'wrong', 'scoped.qig.style_macro': 'Nahbild', 'scoped.qig.style_landscape': 'Weite' };
        const translate = jest.fn((text, key = text) => words[key] ?? text);
        expect(shownStyleName('oilpainting', 'Oil Painting', translate)).toBe('Ölbild');
        expect(shownStyleName('macro', 'Macro', translate)).toBe('Nahbild');
        expect(shownStyleName('landscape', 'Landscape', translate)).toBe('Weite');
        expect(shownStyleName('pastel', 'Pastel', translate)).toBe('Pastel');
        translate.mockClear();
        expect(shownStyleName('gone', undefined, translate)).toBeUndefined();
        expect(translate).not.toHaveBeenCalled();
    });
});

describe('Image Sandbox prompt tools', () => {
    test('adds only tags that are not there yet', () => {
        expect(appendTags('blurry, ', 'Blurry, lowres, lowres')).toBe('blurry, lowres');
        expect(appendTags('', NEGATIVE_PRESETS[0].tags)).toBe(NEGATIVE_PRESETS[0].tags);
    });

    test('suggests and inserts at the caret', () => {
        expect(suggestTags('1girl, cat e', 12)).toEqual(['cat ears']);
        expect(applySuggestion('1girl, cat e', 12, 'cat ears')).toEqual({ text: '1girl, cat ears, ', caret: 17 });
        expect(applySuggestion('cat e, night', 5, 'cat ears')).toEqual({ text: 'cat ears, night', caret: 8 });
        expect(suggestTags('a', 1)).toEqual([]);
        expect(suggestTags('cat ears', 3)).not.toContain('cat ears, ');
    });

    test('reads a prompt file, skipping blanks and comments', () => {
        expect(parsePromptFile('\uFEFFone\r\n\r\n# note\r\ntwo\nthree', 2)).toEqual({ prompts: ['one', 'two'], skipped: 1 });
    });

    test('writes an instruction holding the request and chosen form', () => {
        expect(buildSandboxPromptInstruction({ request: ' a fox ' })).toMatch(/comma-separated tags[\s\S]*Request:\na fox$/);
        expect(buildSandboxPromptInstruction({ request: 'x', style: 'natural' })).toContain('plain English');
    });
});
