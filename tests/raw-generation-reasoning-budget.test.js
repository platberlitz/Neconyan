import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { activeConnectionTakesTemperature, normalizeRequestTemperature } from '../public/scripts/generation-temperature.js';

// Run the real generateRaw body against a stubbed operation client, on the native job path.
const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const body = source.match(/export async function generateRaw\([\s\S]*?\n\}/)[0].replace('export ', '');

function native({ api = 'openai' } = {}) {
    const run = jest.fn(async () => ({ result: { text: 'Blue' } }));
    const page = jest.fn(async () => ({ text: 'Page' }));
    const context = vm.createContext({
        console, AbortController, DOMException,
        main_api: api,
        activeConnectionTakesTemperature, normalizeRequestTemperature,
        nativeOperationsReady: () => true,
        getStringHash: value => value.length,
        getGeneratingApi: () => api,
        getGeneratingModel: () => 'gpt-5',
        runAcknowledgedGeneration: async (_client, _kind, input) => { await input; return run(input); },
        __operationsClientModule: { getOperationClient: async () => ({}) },
        // The page generator, for the calls that must stay off the server job.
        generateRawData: page,
        extractMessageFromData: data => data.text,
        cleanUpMessage: ({ getMessage }) => getMessage,
    });
    // The dynamic import is replaced, not the function under test.
    vm.runInContext(body.replace('await import(\'./scripts/operations-client.js\')', 'await globalThis.__operationsClientModule'), context);
    return { run, page, generate: options => context.generateRaw(options) };
}

describe('native raw generation keeps the reasoning budget', () => {
    test('forwards preserveReasoningBudget beside the reply length', async () => {
        const { run, generate } = native();
        await expect(generate({ prompt: 'Rewrite the passage', responseLength: 64, preserveReasoningBudget: true })).resolves.toBe('Blue');
        expect(run).toHaveBeenCalledWith({ prompt: 'Rewrite the passage', systemPrompt: '', maxTokens: 64, preserveReasoningBudget: true });
    });

    test('forwards it together with a request-local reasoning effort', async () => {
        const { run, generate } = native();
        await generate({ prompt: 'Rewrite', responseLength: 64, preserveReasoningBudget: true, reasoningEffort: 'low' });
        expect(run).toHaveBeenCalledWith({ prompt: 'Rewrite', systemPrompt: '', maxTokens: 64, preserveReasoningBudget: true, reasoningEffort: 'low' });
    });

    test('leaves the flag out when the caller does not ask for it', async () => {
        const { run, generate } = native();
        await generate({ prompt: 'Ordinary helper', responseLength: 64 });
        expect(run).toHaveBeenCalledWith({ prompt: 'Ordinary helper', systemPrompt: '', maxTokens: 64 });
    });
});

describe('native raw generation carries a one-request temperature', () => {
    test.each(['openai', 'textgenerationwebui'])('%s keeps the job, the reasoning budget and the temperature, including zero', async api => {
        const { run, page, generate } = native({ api });
        for (const temperature of [0.4, 0]) {
            await expect(generate({ systemPrompt: 'Brief', prompt: 'Plan', responseLength: 64, preserveReasoningBudget: true, temperature })).resolves.toBe('Blue');
        }
        expect(run.mock.calls.map(([input]) => input)).toEqual([0.4, 0].map(temperature => (
            { prompt: 'Plan', systemPrompt: 'Brief', maxTokens: 64, preserveReasoningBudget: true, temperature })));
        expect(page).not.toHaveBeenCalled();
    });

    test('a null temperature is the saved one and still uses the job', async () => {
        const { run, page, generate } = native();
        await generate({ prompt: 'Plan', responseLength: 64, temperature: null });
        expect(run).toHaveBeenCalledWith({ prompt: 'Plan', systemPrompt: '', maxTokens: 64 });
        expect(page).not.toHaveBeenCalled();
    });

    test.each([2.5, -1, '0.4', Number.POSITIVE_INFINITY])('a value the server would refuse (%p) stays on the page path', async temperature => {
        const { run, page, generate } = native();
        await expect(generate({ prompt: 'Plan', responseLength: 64, preserveReasoningBudget: true, temperature })).resolves.toBe('Page');
        expect(run).not.toHaveBeenCalled();
        expect(page).toHaveBeenCalledWith(expect.objectContaining({ temperature, preserveReasoningBudget: true, responseLength: 64 }));
    });

    test('a connection the server cannot give a temperature stays on the page path only when one is asked for', async () => {
        const { run, page, generate } = native({ api: 'kobold' });
        await expect(generate({ prompt: 'Plan', responseLength: 64, temperature: 0.4 })).resolves.toBe('Page');
        expect(page).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0.4 }));
        expect(run).not.toHaveBeenCalled();
        await generate({ prompt: 'Plan', responseLength: 64 });
        expect(run).toHaveBeenCalledTimes(1);
    });
});
