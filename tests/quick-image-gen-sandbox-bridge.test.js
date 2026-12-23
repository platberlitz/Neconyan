import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collectBatchResults, normalizeBatchCount } from '../public/scripts/extensions/quick-image-gen/lib/generation.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'quick-image-gen', 'index.js'), 'utf8').replace(/\r\n/g, '\n');

// Top-level declarations in index.js close with a brace in the first column.
function getDeclaration(start) {
    const from = source.indexOf(`\n${start}`);
    expect(from).toBeGreaterThanOrEqual(0);
    const end = /\n\}[;)]*\n/g;
    end.lastIndex = from + 1;
    const match = end.exec(source);
    return source.slice(from + 1, match.index + match[0].length);
}

function build(declarations, returned, dependencies = {}) {
    const code = [...declarations.map(getDeclaration), `return ${returned};`].join('\n');
    return new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
}

describe('Quick Image Gen rules shared with the Image Sandbox', () => {
    const addReference = build(['function addReferenceImageToSettings('], 'addReferenceImageToSettings', {
        MAX_IMAGE_BYTES: 100,
        NANOBANANA_MAX_REFERENCE_IMAGES: 3,
        PIXAI_CONTEXT_IMAGE_LIMITS: { maxCount: 2 },
        getInlineImageBytes: value => value.length,
        getNanoGptReferenceLimit: () => 4,
        nanoGptReferencesFitRequest: images => images.join('').length <= 20,
        normalizeProxyRefImageSetting: value => value || 'auto',
        normalizePublicHttpsImageUrl: value => (value.startsWith('https://') ? value : ''),
        supportsPixaiContextImages: model => model === 'tsubaki',
    });

    test.each([
        ['proxy', 'proxyRefImages', 15],
        ['custom', 'customApiRefImages', 15],
        ['pixai', 'pixaiRefImages', 2],
        ['nanobanana', 'nanobananaRefImages', 3],
        ['nanogpt', 'nanogptRefImages', 4],
    ])('%s keeps its own list and limit', (provider, key, limit) => {
        const settings = { provider, pixaiModel: 'tsubaki' };
        for (let index = 0; index < limit; index++) expect(addReference(settings, `i${index}`)).toBe('');
        expect(settings[key]).toHaveLength(limit);
        expect(addReference(settings, 'extra')).toContain(`Maximum ${limit} reference images`);
        expect(settings[key]).toHaveLength(limit);
        expect(settings.localRefImage).toBeUndefined();
    });

    test('a refused image leaves the settings as they were', () => {
        const large = 'x'.repeat(101);
        const custom = { provider: 'custom' };
        expect(addReference(custom, large)).toContain('25 MiB');
        expect(custom).toEqual({ provider: 'custom' });
        const nano = { provider: 'nanogpt', nanogptRefImages: ['a'] };
        expect(addReference(nano, 'x'.repeat(30))).toContain('4 MiB');
        expect(nano.nanogptRefImages).toEqual(['a']);
        expect(addReference({ provider: 'pixai', pixaiModel: 'other' }, 'a')).toContain('Tsubaki');
        expect(addReference({ provider: 'proxy', proxyRefImageMode: 'url_only' }, 'data:a')).toContain('URL-only');
    });

    test('services without a list replace the single reference image', () => {
        const settings = { provider: 'local', localRefImage: 'old' };
        expect(addReference(settings, 'new')).toBe('');
        expect(settings).toEqual({ provider: 'local', localRefImage: 'new' });
    });

    test('the model key follows the service and the local backend', () => {
        const { getProviderModelKey, getProviderModelId } = build([
            'const PROVIDER_MODEL_KEYS =', 'function getProviderModelKey(', 'function getProviderModelId(',
        ], '{ getProviderModelKey, getProviderModelId }', { PIXAI_DEFAULT_MODEL: 'default-pixai' });
        expect(getProviderModelKey('local', { localType: 'a1111' })).toBe('a1111Model');
        expect(getProviderModelKey('local', { localType: 'comfyui' })).toBe('localModel');
        expect(getProviderModelKey('stability', {})).toBeNull();
        expect(getProviderModelKey('constructor', {})).toBeNull();
        expect(getProviderModelId({ provider: 'pixai', pixaiModel: ' ' })).toBe('default-pixai');
        expect(getProviderModelId({ provider: 'pollinations' })).toBe('flux');
        expect(getProviderModelId({ provider: 'novelai', naiModel: 'nai' })).toBe('nai');
        expect(getProviderModelId({ provider: 'unknown' })).toBeNull();
    });
});

describe('the Sandbox modules load on first use', () => {
    const lib = './lib/sandbox-';
    function loader(answer) {
        const asked = [];
        const load = file => {
            asked.push(file);
            return answer(file);
        };
        const code = getDeclaration('function loadSandboxModules(').replaceAll('import(', 'load(');
        const { loadSandboxModules, modules } = new Function('load', `let sandboxModules = null; let sandboxModulesLoad = null;
            ${code}; return { loadSandboxModules, modules: () => sandboxModules };`)(load);
        return { asked, loadSandboxModules, modules };
    }

    test('nothing of the Sandbox, or of World Info for pictures, is a startup import', () => {
        const startup = [...source.matchAll(/^(?:import\s|\}\s*from\s)[^;]*?"(\.[^"]+)";/gm)].map(match => match[1]);
        expect(startup).toContain('./lib/security.js');
        expect(startup.filter(file => /sandbox|world-info-context/.test(file))).toEqual([]);
    });

    test('two presses share one load, and files other modules import are asked for by name first', async () => {
        const { asked, loadSandboxModules, modules } = loader(async file => ({ [file.slice(lib.length, -3)]: true }));
        await Promise.all([loadSandboxModules(), loadSandboxModules()]);
        await loadSandboxModules();
        const files = ['state', 'prompt-tools', 'plan', 'queue', 'controller', 'ui'].map(name => `${lib}${name}.js`);
        expect(asked).toEqual(files);
        expect(modules()).toEqual({ state: true, 'prompt-tools': true, controller: true, ui: true });
    });

    test('a failed load says so and the next press starts again', async () => {
        let offline = true;
        const { asked, loadSandboxModules, modules } = loader(async file => {
            if (offline && file.endsWith('queue.js')) throw new Error('offline');
            return {};
        });
        await expect(loadSandboxModules()).rejects.toThrow('offline');
        expect(modules()).toBeNull();
        offline = false;
        await loadSandboxModules();
        expect(modules()).toEqual({});
        expect(asked.filter(file => file.endsWith('queue.js'))).toHaveLength(2);
    });

    test('a picture chosen before the modules arrive waits its turn; later ones go straight in', () => {
        const { change, pending, open } = new Function(`let sandboxController = null; let pendingSandboxChanges = [];
            ${getDeclaration('function changeSandboxDraft(')}
            return { change: changeSandboxDraft, pending: () => pendingSandboxChanges, open: value => { sandboxController = value; } };`)();
        const seen = [];
        change(value => seen.push(['first', value]));
        change(value => seen.push(['second', value]));
        expect(seen).toEqual([]);
        for (const waiting of pending().splice(0)) waiting('page');
        open('page');
        change(value => seen.push(['third', value]));
        expect(seen).toEqual([['first', 'page'], ['second', 'page'], ['third', 'page']]);
    });
});

describe('World Info for a picture loads on first use', () => {
    function resolver(load, checkWorldInfo) {
        const warning = jest.fn();
        const code = getDeclaration('async function resolveWorldInfoForPromptPipeline(').replaceAll('import(', 'load(');
        const dependencies = {
            load, checkWorldInfo, getContext: () => ({}), hostWorldInfoModule: null, hostScriptModule: { max_context: 8000 },
            resolveSceneMessageSource: message => ({ text: message.mes }), getSceneMessageSpeakerName: message => message.name,
            runSerializedTextAITask: task => task(), buildWorldInfoGlobalScanData: () => ({}), log: () => {},
            getAbortError: () => new DOMException('stopped', 'AbortError'), qigToast: { warning },
        };
        const resolve = new Function(...Object.keys(dependencies), `${code}; return resolveWorldInfoForPromptPipeline;`)(...Object.values(dependencies));
        return { resolve, warning };
    }
    const settings = { useWorldInfo: true, useLLMPrompt: true };
    const lore = () => import('../public/scripts/extensions/quick-image-gen/lib/world-info-context.js');

    test('reads the chat the picture was asked for, even if another one opens meanwhile', async () => {
        const chat = [{ name: 'Mara', mes: 'the lighthouse' }];
        const checkWorldInfo = jest.fn(async () => ({ worldInfoBefore: 'The lamp is green.' }));
        const { resolve, warning } = resolver(async () => {
            chat.length = 0;
            return lore();
        }, checkWorldInfo);
        const { text } = await resolve(settings, { context: { chat }, throughIndex: 0 });
        expect(JSON.stringify(checkWorldInfo.mock.calls[0][0])).toContain('the lighthouse');
        expect(text).toContain('The lamp is green.');
        expect(warning).not.toHaveBeenCalled();
    });

    test('is not fetched when World Info is off, and a stop or a failed load is told apart', async () => {
        const load = jest.fn(async () => { throw new Error('offline'); });
        const { resolve, warning } = resolver(load, jest.fn());
        await resolve({ ...settings, useWorldInfo: false }, { context: { chat: [] } });
        expect(load).not.toHaveBeenCalled();
        await expect(resolve(settings, { context: { chat: [] }, sourceText: 'a cat' })).resolves.toEqual({ records: [], text: '' });
        expect(warning).toHaveBeenCalledTimes(1);

        const stopped = resolver(lore, jest.fn());
        await expect(stopped.resolve(settings, { context: { chat: [] }, sourceText: 'a cat', signal: AbortSignal.abort() }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(stopped.warning).not.toHaveBeenCalled();
    });
});

describe('a Sandbox run', () => {
    function createRunner(options = {}) {
        const provider = jest.fn(async prompt => `raw:${prompt}`);
        const finalize = jest.fn(async raw => [{ url: raw }]);
        const execute = build(['async function executeSandboxGeneration('], 'executeSandboxGeneration', {
            normalizeBatchCount,
            collectBatchResults,
            getBatchBaseSeed: settings => settings.seed,
            seedForBatchIndex: (base, index) => base + index,
            setGenerationSeedValue: (settings, seed) => { settings.seed = seed; },
            enqueueExternalGeneration: async (task, signal) => {
                signal?.throwIfAborted();
                return task({ signal });
            },
            assertExternalGenerationRun: run => run.signal?.throwIfAborted(),
            applyStyle: (prompt, settings) => (settings.style === 'none' ? prompt : `${settings.style} ${prompt}`),
            expandWildcards: value => value,
            getProviderNegativePrompt: (_provider, negative) => negative,
            generateForProvider: provider,
            finalizeGeneratedResults: finalize,
            sanitizeServerSubfolder: value => value,
            releaseTransientProviderResult: jest.fn(),
            ...options,
        });
        return { execute, provider, finalize };
    }
    const settings = Object.freeze({
        provider: 'proxy', style: 'none', seed: 5, batchCount: 3, sequentialSeeds: true,
        appendQuality: true, qualityTags: 'best', proxyChatImageIncludePersonality: true,
    });

    test('sends nothing from the open chat and attaches its pictures to none', async () => {
        const { execute, provider, finalize } = createRunner();
        await execute({ prompt: 'a [cat|dog]', negative: 'blur', settings });
        const [prompt, negative, sent, , options] = provider.mock.calls[0];
        expect(prompt).toBe('best, a [cat|dog]');
        expect(negative).toBe('blur');
        expect(sent.proxyChatImageIncludePersonality).toBe(false);
        expect(options.context).toEqual({});
        expect(finalize.mock.calls[0][4]).toMatchObject({
            context: {}, promptWasLLM: false, sourceChatId: '', sourceMessageId: '', sourceMessageSignature: '',
        });
        expect(settings.seed).toBe(5);
    });

    test('hands over every picture as it finishes, with its own seed', async () => {
        const { execute, provider } = createRunner();
        const onEntries = jest.fn();
        const progress = [];
        await expect(execute({ prompt: 'cat', settings }, { onEntries, onProgress: value => progress.push(value) }))
            .resolves.toEqual({ failures: [] });
        expect(onEntries).toHaveBeenCalledTimes(3);
        expect(provider.mock.calls.map(call => call[2].seed)).toEqual([5, 6, 7]);
        expect(progress).toEqual([0, 1, 2].map(index => ({ index, count: 3 })));
    });

    test('keeps finished pictures after a stop and after a failure', async () => {
        const controller = new AbortController();
        const stopped = createRunner();
        const onEntries = jest.fn(() => controller.abort());
        await expect(stopped.execute({ prompt: 'cat', settings }, { signal: controller.signal, onEntries }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(onEntries).toHaveBeenCalledTimes(1);
        expect(stopped.provider).toHaveBeenCalledTimes(1);

        let call = 0;
        const { execute } = createRunner({
            generateForProvider: async () => {
                call += 1;
                if (call === 2) throw new Error('no credit');
                return 'raw';
            },
        });
        const result = await execute({ prompt: 'cat', settings });
        expect(result.failures).toHaveLength(1);
        expect(result.failures[0]).toMatchObject({ index: 1, error: expect.objectContaining({ message: 'no credit' }) });
    });
});
