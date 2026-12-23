import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { SANDBOX_IMAGE_LIMIT, createSandboxController } from '../public/scripts/extensions/quick-image-gen/lib/sandbox-controller.js';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function createHarness(options = {}) {
    const values = new Map();
    const live = { provider: 'novelai', naiModel: 'nai-4', steps: 28, seed: -1, batchCount: 1, novelaiKey: 'first-key' };
    const runs = [];
    const deps = {
        storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
        getDraftKey: () => 'qig_sandbox_v1:test',
        getBaseSettings: jest.fn(id => ({ ...live, ...(id === 'pix' ? { provider: 'pixai' } : {}) })),
        snapshotSettings: settings => structuredClone(settings),
        getModelKey: provider => ({ novelai: 'naiModel', pixai: 'pixaiModel' })[provider] || null,
        normalizeSettings: () => {},
        acceptsImages: () => true,
        addReferenceImage: jest.fn((settings, source) => {
            settings.localRefImage = source;
            return '';
        }),
        execute: jest.fn((job, hooks) => new Promise((resolve, reject) => {
            hooks.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')));
            runs.push({ job, hooks, finish: () => resolve({ failures: [] }), fail: reject });
        })),
        addToGallery: jest.fn(async () => {}),
        rememberPrompt: jest.fn(),
        createSeed: () => 4242,
        listConfigurations: () => [{ id: 'pix', name: 'Pix' }],
        notifyFinished: jest.fn(),
        ...options,
    };
    return { controller: createSandboxController(deps), deps, live, runs, values };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('Image Sandbox controller', () => {
    test('refuses an empty prompt and never submits it', () => {
        const { controller, deps } = createHarness();
        expect(controller.generate()).toBe('Type a prompt first.');
        expect(deps.execute).not.toHaveBeenCalled();
    });

    test('draws from a copy and leaves the live settings alone', async () => {
        const { controller, live, runs } = createHarness();
        const before = structuredClone(live);
        controller.updateDraft({ prompt: 'a cat' });
        controller.updateOverrides({ steps: 12, model: 'nai-5' });
        expect(controller.generate()).toBe('');
        await flush();
        expect(runs[0].job.settings).toMatchObject({ steps: 12, naiModel: 'nai-5', autoInsert: false });
        expect(live).toEqual(before);
        expect(runs[0].job.settings).not.toBe(live);
    });

    test('keeps a finished picture when the run is stopped, in the session and the Gallery', async () => {
        const { controller, deps, runs } = createHarness();
        controller.updateDraft({ prompt: 'a cat' });
        controller.generate();
        await flush();
        runs[0].hooks.onEntries([{ id: 'one' }]);
        controller.stop();
        await flush();
        expect(controller.getState().results.map(item => item.entry.id)).toEqual(['one']);
        expect(controller.getState().jobs[0].state).toBe('cancelled');
        expect(deps.addToGallery).toHaveBeenCalledWith([{ id: 'one' }]);
        expect(deps.rememberPrompt).toHaveBeenCalledTimes(1);
        expect(deps.notifyFinished).not.toHaveBeenCalled();
    });

    test('Add to Gallery off keeps pictures in the session only', async () => {
        const { controller, deps, runs } = createHarness();
        controller.updateDraft({ prompt: 'a cat', addToGallery: false });
        controller.generate();
        await flush();
        runs[0].hooks.onEntries([{ id: 'one' }]);
        expect(controller.getState().results).toHaveLength(1);
        expect(deps.addToGallery).not.toHaveBeenCalled();
    });

    test('brackets are sent unchanged by Generate and expanded only by variations', async () => {
        const { controller, runs } = createHarness();
        controller.updateDraft({ prompt: 'a [red|blue] cat' });
        controller.generate();
        await flush();
        expect(runs[0].job.prompt).toBe('a [red|blue] cat');
        runs[0].finish();
        await flush();

        controller.updateDraft({ axes: [{ kind: 'prompt', values: '' }, { kind: 'none', values: '' }] });
        expect(controller.countVariations().total).toBe(2);
        controller.runVariations();
        await flush();
        runs[1].finish();
        await flush();
        expect(runs.slice(1).map(run => run.job.prompt)).toEqual(['a red cat', 'a blue cat']);
        expect(runs.slice(1).map(run => run.job.settings.seed)).toEqual([4242, 4242]);
    });

    test('a retry reads the settings again, so a corrected key is used', async () => {
        const { controller, live, runs } = createHarness();
        controller.updateDraft({ prompt: 'a cat' });
        controller.generate();
        await flush();
        runs[0].fail(new Error('bad key'));
        await flush();
        live.novelaiKey = 'second-key';
        expect(controller.retry(controller.getState().jobs[0].id)).toBe('');
        await flush();
        expect(runs[1].job.settings.novelaiKey).toBe('second-key');
    });

    test('Vary repeats a picture\'s own request with a new seed, not the settings on screen', async () => {
        const { controller, runs } = createHarness();
        const entry = { id: 'one', prompt: 'a cat' };
        controller.updateDraft({ prompt: 'a cat' });
        controller.updateOverrides({ steps: 12, batchCount: 3 });
        controller.generate();
        await flush();
        runs[0].hooks.onEntries([entry]);
        runs[0].finish();
        await flush();
        controller.updateDraft({ prompt: 'a dog' });
        controller.updateOverrides({ steps: 40 });
        expect(controller.vary(entry)).toBe('');
        await flush();
        expect(runs[1].job.prompt).toBe('a cat');
        expect(runs[1].job.settings).toMatchObject({ steps: 12, seed: 4242, batchCount: 1 });
        expect(controller.vary({ id: 'unknown' })).toBe('');
        expect(runs).toHaveLength(2);
    });

    test('input pictures reach only the job, and a service limit refuses the run', async () => {
        const { controller, deps, runs } = createHarness();
        controller.updateDraft({ prompt: 'a cat' });
        expect(controller.addImages(Array.from({ length: SANDBOX_IMAGE_LIMIT + 2 }, (_, i) => ({ source: `data:${i}` })))).toBe(2);
        controller.clearImages();
        controller.addImages([{ source: 'data:a', name: 'a.png' }]);
        controller.generate();
        await flush();
        expect(runs[0].job.settings.localRefImage).toBe('data:a');
        deps.addReferenceImage.mockReturnValue('Maximum 1 reference images');
        expect(controller.enqueue()).toBe('Maximum 1 reference images');
    });

    test('the draft survives closing before the delayed save', () => {
        const { controller, deps } = createHarness();
        controller.updateDraft({ prompt: 'unfinished thought' });
        controller.flushDraft();
        expect(createSandboxController(deps).getState().draft.prompt).toBe('unfinished thought');
    });

    test('tells the user when the last job ends while the page is closed', async () => {
        const { controller, deps, runs } = createHarness();
        controller.setMounted(true);
        controller.updateDraft({ prompt: 'a cat' });
        controller.generate();
        await flush();
        controller.setMounted(false);
        runs[0].hooks.onEntries([{ id: 'one' }]);
        runs[0].finish();
        await flush();
        expect(deps.notifyFinished).toHaveBeenCalledTimes(1);
    });

    test('destroying stops the queue and ignores late pictures', async () => {
        const { controller, deps, runs } = createHarness();
        controller.updateDraft({ prompt: 'a cat' });
        controller.generate();
        await flush();
        controller.destroy();
        expect(runs[0].hooks.signal.aborted).toBe(true);
        runs[0].hooks.onEntries([{ id: 'late' }]);
        expect(deps.addToGallery).not.toHaveBeenCalled();
    });

    test('loads the saved draft when the account key arrives late, but never over typed text', () => {
        const saved = JSON.stringify({ version: 1, prompt: 'saved cat' });
        let key = '';
        const idle = createHarness({ getDraftKey: () => key });
        const typed = createHarness({ getDraftKey: () => key });
        idle.values.set('late', saved);
        typed.values.set('late', saved);
        typed.controller.updateDraft({ prompt: 'typed dog' });
        key = 'late';
        idle.controller.setMounted(true);
        typed.controller.setMounted(true);
        expect(idle.controller.getState().draft.prompt).toBe('saved cat');
        expect(typed.controller.getState().draft.prompt).toBe('typed dog');
        idle.controller.flushDraft();
        expect(idle.values.get('late')).toBe(saved);
        typed.controller.flushDraft();
        expect(JSON.parse(typed.values.get('late')).prompt).toBe('typed dog');
    });
});
