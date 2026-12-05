import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Run the real generateRaw body against a stubbed operation client, on the native job path.
const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const body = source.match(/export async function generateRaw\([\s\S]*?\n\}/)[0].replace('export ', '');

function native({ responseLength = 64, preserveReasoningBudget = true, reasoningEffort } = {}) {
    const run = jest.fn(async () => ({ result: { text: 'Blue' } }));
    const context = vm.createContext({
        console, AbortController, DOMException,
        nativeOperationsReady: () => true,
        getStringHash: value => value.length,
        getGeneratingApi: () => 'openai',
        getGeneratingModel: () => 'gpt-5',
        runAcknowledgedGeneration: async (_client, _kind, input) => { await input; return run(input); },
        __operationsClientModule: { getOperationClient: async () => ({}) },
    });
    // The dynamic import is replaced, not the function under test.
    vm.runInContext(body.replace('await import(\'./scripts/operations-client.js\')', 'await globalThis.__operationsClientModule'), context);
    return { run, generate: options => context.generateRaw(options) };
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
        const { run, generate } = native({ preserveReasoningBudget: false });
        await generate({ prompt: 'Ordinary helper', responseLength: 64 });
        expect(run).toHaveBeenCalledWith({ prompt: 'Ordinary helper', systemPrompt: '', maxTokens: 64 });
    });
});
