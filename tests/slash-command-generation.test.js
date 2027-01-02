import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { delayWithAbort } from '../public/scripts/slash-commands/SlashCommandRuntimeUtils.js';
import { SlashCommandAbortController } from '../public/scripts/slash-commands/SlashCommandAbortController.js';

const commands = readFileSync(new URL('../public/scripts/slash-commands.js', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const utils = readFileSync(new URL('../public/scripts/utils.js', import.meta.url), 'utf8');
function functionSource(source, name) {
    return source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'))[1];
}

function host(generating = false) {
    const input = { value: 'Keep my draft', val(value) { this.value = value; return this; }, 0: { dispatchEvent() {} } };
    const context = vm.createContext({
        setTimeout, clearTimeout, setInterval, clearInterval, Event, console,
        delayWithAbort, isTrueBoolean: value => String(value) === 'true', isFalseBoolean: value => String(value) === 'false',
        resolveVariable: value => value, setEphemeralStopStrings: jest.fn(), flushEphemeralStoppingStrings: jest.fn(),
        t: parts => parts.join(''), toastr: { warning: jest.fn(), error: jest.fn() },
        mayAskModel: jest.fn(async () => true),
        $: () => input, is_send_press: generating, is_group_generating: false, selected_group: null,
        Generate: jest.fn(async () => 'reply'), generateQuietPrompt: jest.fn(async () => 'quiet'), generateRaw: jest.fn(async () => 'raw'),
        deactivateSendButtons: jest.fn(), activateSendButtons: jest.fn(),
    });
    context.isGenerating = () => context.is_send_press || context.is_group_generating;
    vm.runInContext([
        functionSource(utils, 'waitUntilCondition'),
        ...['generateCallback', 'generateRawCallback', 'triggerGenerationCallback'].map(name => functionSource(commands, name)),
    ].join('\n'), context);
    return { context, input };
}

afterEach(() => jest.useRealTimers());

test.each(['generateCallback', 'generateRawCallback'])('%s preserves the active reply and draft with lock=true', async name => {
    const { context, input } = host(true);
    await context[name]({ lock: 'true' }, 'A separate prompt');
    expect(input.value).toBe('Keep my draft');
    expect(context.deactivateSendButtons).not.toHaveBeenCalled();
    expect(context.activateSendButtons).not.toHaveBeenCalled();
});

test.each(['generateCallback', 'generateRawCallback'])('%s still releases a lock it acquired while idle', async name => {
    const { context } = host();
    await context[name]({ lock: 'true' }, 'A separate prompt');
    expect(context.deactivateSendButtons).toHaveBeenCalledTimes(1);
    expect(context.activateSendButtons).toHaveBeenCalledTimes(1);
});

test.each(['generateCallback', 'generateRawCallback'])('%s does not unlock a reply started during its background prompt', async name => {
    const { context } = host();
    context.generateQuietPrompt = context.generateRaw = async () => { context.is_send_press = true; return 'reply'; };
    await context[name]({ lock: 'true' }, 'A separate prompt');
    expect(context.deactivateSendButtons).toHaveBeenCalledTimes(1);
    expect(context.activateSendButtons).not.toHaveBeenCalled();
});

test('/gen leaves everything alone when its request is given up while extensions load', async () => {
    const { context } = host();
    context.mayAskModel.mockResolvedValue(false);
    await expect(context.generateCallback({ lock: 'true' }, 'A separate prompt')).resolves.toBe('');
    expect(context.deactivateSendButtons).not.toHaveBeenCalled();
    expect(context.setEphemeralStopStrings).not.toHaveBeenCalled();
    expect(context.generateQuietPrompt).not.toHaveBeenCalled();
});

test('a delayed trigger neither clears nor sends a newer draft', async () => {
    jest.useFakeTimers();
    const { context, input } = host(true);
    const triggered = context.triggerGenerationCallback({ await: 'true' });
    await jest.advanceTimersByTimeAsync(300);
    input.value = 'My newer draft';
    context.is_send_press = false;
    await jest.advanceTimersByTimeAsync(300);
    await triggered;
    expect(input.value).toBe('My newer draft');
    expect(context.Generate).toHaveBeenCalledWith('normal', { force_chid: undefined, suppressUserMessage: true });
});

test('stopping an awaited trigger prevents it from firing after the reply ends', async () => {
    jest.useFakeTimers();
    const { context } = host(true);
    const controller = new SlashCommandAbortController();
    const settled = jest.fn();
    const triggered = context.triggerGenerationCallback({ await: 'true', _abortController: controller }).then(settled);
    await jest.advanceTimersByTimeAsync(300);
    controller.abort();
    await jest.advanceTimersByTimeAsync(300);
    expect(settled).toHaveBeenCalledTimes(1);
    context.is_send_press = false;
    await jest.advanceTimersByTimeAsync(300);
    await triggered;
    expect(context.Generate).not.toHaveBeenCalled();
});

test('a detached trigger reports a failed generation without an unhandled rejection', async () => {
    jest.useFakeTimers();
    const { context } = host();
    context.console = { error: jest.fn() };
    context.Generate.mockRejectedValue(new Error('Provider unavailable'));
    await context.triggerGenerationCallback({ await: 'false' });
    await jest.advanceTimersByTimeAsync(500);
    expect(context.toastr.error).toHaveBeenCalledWith('Provider unavailable', 'API Error', { preventDuplicates: true });
});

/** generateQuietPrompt in a saved solo chat, with `capture` supplying the page prompts. */
function quietHost(capture) {
    const client = {};
    const context = vm.createContext({
        AbortSignal, AbortController, Number, String, Math, JSON, nativeOperationsReady: () => true, main_api: 'openai',
        characters: [{ avatar: 'nova.png' }], this_chid: 0, selected_group: null, getCurrentChatId: () => 'scene',
        loadNativeRoleplayWorkflows: async () => ({ capturePagePrompts: async name => name === 'quiet' ? capture() : [] }), __operations: { getOperationClient: async () => client },
        getStringHash: value => value, getGeneratingApi: () => 'openai', getGeneratingModel: () => 'fixture', removeReasoningFromString: value => value,
        runAcknowledgedGeneration: jest.fn(async () => ({ result: { text: 'From the job' } })), Generate: jest.fn(async () => 'From the page'),
        activeGenerationRun: null, activateSendButtons: jest.fn(),
    });
    vm.runInContext(functionSource(script, 'generateQuietPrompt').replace('import(\'./scripts/operations-client.js\')', '__operations'), context);
    return context;
}

test.each([
    ['page additions travel with the job', [{ key: 'script_inject_a', content: 'Injected.', position: 1, depth: 0, role: 'system' }], 'quiet-generation'],
    ['no additions sends no page field', [], 'quiet-generation'],
    ['additions the job cannot carry keep the page generator', null, null],
])('a background prompt: %s', async (_label, page, kind) => {
    const context = quietHost(async () => page);
    const reply = await context.generateQuietPrompt({ quietPrompt: 'Name the place.' });
    expect(reply).toBe(kind ? 'From the job' : 'From the page');
    expect(context.Generate).toHaveBeenCalledTimes(kind ? 0 : 1);
    const input = { prompt: 'Name the place.', locator: { group: false, avatar: 'nova.png', chat: 'scene' }, ...(page?.length ? { page } : {}) };
    expect(context.runAcknowledgedGeneration.mock.calls.map(call => call.slice(1, 3))).toEqual(kind ? [[kind, input]] : []);
});

test('a background prompt keeps its scope when only the page prompts change', async () => {
    const pages = ['Found before the reload.', 'Found after it.'].map(content => [{ key: '3_vectors', content, position: 0, depth: 0, role: 'system' }]);
    let current;
    const context = quietHost(async () => current);
    for (current of [...pages, []]) await context.generateQuietPrompt({ quietPrompt: 'Name the place.' });
    const calls = context.runAcknowledgedGeneration.mock.calls;
    expect(calls.map(call => call[2].page)).toEqual([...pages, undefined]);
    expect(new Set(calls.map(call => call[3].scope)).size).toBe(1);
});

test('/inject ephemeral=true marks its prompt so a background prompt leaves the removal to the page', () => {
    const extension_prompts = {};
    const context = vm.createContext({
        extension_prompts, extension_prompt_types: { BEFORE_PROMPT: 2, IN_PROMPT: 0, IN_CHAT: 1, NONE: -1 }, extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
        isTrueBoolean: value => value === 'true', SlashCommandClosure: class {}, SCRIPT_PROMPT_KEY: 'script_inject_', chat_metadata: {}, saveMetadataDebounced: jest.fn(),
        setExtensionPrompt: (key, value) => { extension_prompts[key] = { value }; }, eventSource: { emit: jest.fn(), once: jest.fn() }, event_types: {},
    });
    vm.runInContext(functionSource(commands, 'injectCallback'), context);
    context.injectCallback({ id: 'a', ephemeral: 'true' }, 'Once');
    context.injectCallback({ id: 'b' }, 'Always');
    expect(extension_prompts).toEqual({ script_inject_a: { value: 'Once', ephemeral: true }, script_inject_b: { value: 'Always' } });
});

test.each([
    ['sendMessageAs', 'Hello.', false], ['sendMessageAs', '{{bias "Softly"}}', true],
    ['sendNarratorMessage', 'Night falls.', false], ['sendNarratorMessage', '{{bias "Softly"}}', true],
])('%s saves a real boolean is_system for %s', async (command, text, hidden) => {
    const chat = [];
    const context = vm.createContext({
        chat, chat_metadata: {}, name2: 'Nova', isTrueBoolean: value => value === 'true', system_avatar: 'system.png',
        NARRATOR_NAME_KEY: 'narrator', NARRATOR_NAME_DEFAULT: 'System', system_message_types: { NARRATOR: 'narrator' },
        regex_placement: {}, getRegexedString: value => value, substituteParams: value => value,
        extractMessageBias: value => value.includes('{{bias') ? ' Softly' : '', removeMacros: value => value.replace(/\{\{[^}]*\}\}/g, '').trim(),
        findChar: () => null, getNameAndAvatarForMessage: () => ({}), getCharacterChatName: () => null, getMessageTimeStamp: () => 'now',
        stampGroupCommandMessage: jest.fn(), saveChatConditional: jest.fn(), addOneMessage: jest.fn(),
        eventSource: { emit: jest.fn() }, event_types: {}, slashCommandReturnHelper: { doReturn: async () => '' },
    });
    vm.runInContext(functionSource(commands, command), context);
    await context[command]({ name: 'Nova' }, text);
    expect(chat.map(message => message.is_system)).toEqual([hidden]);
});
