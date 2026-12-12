/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { EventEmitter } from '../public/lib/eventemitter.js';

// Deep Swipe copies the chat, shortens it for the reply and puts the copy back. The real function runs here against
// stand-ins for the page: while its copy can still be put back, no save may pick up what the server changed.
const STOPPED = 'generation_stopped';
let chat;
let context;
let core;
let holds;
let seen;
let workflows;
let swipe;

const settle = () => new Promise(resolve => setImmediate(resolve));
const live = () => chat.map(message => [message.mes, message.is_system]);
const start = [['Old one.', true], ['Where to?', false], ['The river.', false], ['And then?', false]];

beforeEach(async () => {
    jest.resetModules();
    const no = () => {};
    const node = () => ({ remove: no, classList: { add: no, remove: no }, setAttribute: no, innerHTML: '' });
    Object.assign(globalThis, {
        document: { getElementById: () => null, createElement: node, querySelector: () => null, querySelectorAll: () => [], head: { appendChild: no } },
        window: {}, localStorage: { getItem: () => null }, $: () => ({ remove: no }),
        toastr: { info: jest.fn(), warning: jest.fn(), error: jest.fn() },
    });
    const row = ([mes, hidden], index) => ({ name: index % 2 ? 'User' : 'Nova', is_user: index % 2 === 1, is_system: hidden, mes, extra: hidden ? { mewmoryKeepHidden: true } : {}, swipes: [mes, `${mes} Or not.`], swipe_id: 0, swipe_info: [{ extra: {} }, { extra: {} }] });
    chat = start.map(row);
    holds = new Set();
    seen = [];
    const watch = name => { seen.push([name, holds.size > 0]); };
    context = { chat, name1: 'User', name2: 'Nova', addOneMessage: no, reloadCurrentChat: async () => {}, printMessages: async () => { watch('print'); await settle(); } };
    const eventSource = new EventEmitter();
    core = {
        Generate: jest.fn(async () => { chat.push({ name: 'Nova', is_user: false, mes: 'A new way.', extra: {} }); }),
        eventSource, event_types: { STREAM_REASONING_DONE: 'stream_reasoning_done', GENERATION_STOPPED: STOPPED },
        cancelDebouncedChatSave: no, saveChatConditional: jest.fn(async () => { watch('save'); await settle(); }),
        stopGeneration: no, getGeneratingApi: () => 'custom', getGeneratingModel: () => 'model',
        holdServerWrites: jest.fn(() => { const hold = {}; holds.add(hold); return () => holds.delete(hold); }),
    };
    workflows = { ready: false, capturePagePrompts: jest.fn(async () => { watch('before the copy'); return []; }), submitRoleplayWorkflow: jest.fn(async () => { watch('submit'); }) };
    const folder = '../public/scripts/extensions/third-party/Neconyan-Deep-Swipe';
    await jest.unstable_mockModule('../public/script.js', () => core);
    await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: () => context }));
    await jest.unstable_mockModule('../public/scripts/reasoning.js', () => ({ updateReasoningUI: no, ReasoningType: { Model: 'model' } }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/roleplay-workflows.js', () => ({
        isNativeRoleplayWorkflowReady: () => workflows.ready, resolvePageText: text => text,
        capturePagePrompts: (...args) => workflows.capturePagePrompts(...args), submitRoleplayWorkflow: (...args) => workflows.submitRoleplayWorkflow(...args),
    }));
    await jest.unstable_mockModule(`${folder}/config.js`, () => ({ getSettings: () => ({ impersonationPrompt: 'Write {{input}} again.' }), EXTENSION_NAME: 'deep-swipe', DEFAULT_ASSISTANT_PROMPT: 'Again.' }));
    await jest.unstable_mockModule(`${folder}/utils.js`, () => ({ syncReasoningFromSwipeInfo: no, error: no, isValidMessageId: () => true }));
    await jest.unstable_mockModule(`${folder}/ui.js`, () => ({ createSwipeOverlay: no, completeSwipeOverlay: no, fadeOutAndRemoveSwipeOverlay: no,
        highlightLatestSwipeMessage: no, removeSwipeOverlay: no, removeInlineSwipeOverlay: no, updateMessageSwipeUI: no, addSwipeNavigationToMessage: no }));
    const { generateMessageSwipe } = await import(`${folder}/deep-swipe.js`);
    swipe = async index => {
        const quiet = ['error', 'debug', 'warn'].map(name => jest.spyOn(console, name).mockImplementation(no));
        try { await generateMessageSwipe(chat[index], index, context, chat[index].is_user); } catch { seen.push(['failed', holds.size > 0]); }
        await settle();
        await settle();
        await settle();
        quiet.forEach(spy => spy.mockRestore());
    };
    jest.spyOn(globalThis, 'setTimeout').mockImplementation(() => 0);
});

const during = run => core.Generate.mockImplementation(async () => { seen.push(['reply', holds.size > 0]); await run(); });

test.each([1, 2])('a new swipe of message %i is saved before server changes are let in again', async index => {
    const write = core.Generate.getMockImplementation();
    during(write);
    await swipe(index);
    expect(seen).toEqual([['reply', true], ['save', true]]);
    expect(live()).toEqual(start);
    expect(chat[index].swipes.at(-1)).toBe('A new way.');
    expect(holds.size).toBe(0);
});

test('a stopped swipe puts its copy back and saves it before server changes are let in again', async () => {
    during(async () => core.eventSource.emitAndWait(STOPPED));
    await swipe(2);
    expect(seen).toEqual([['reply', true], ['print', true], ['save', true]]);
    expect(live()).toEqual(start);
    expect(holds.size).toBe(0);
});

test.each([
    ['a provider that fails', async () => { throw new Error('Provider failed'); }],
    ['a reply that never came', async () => {}],
])('%s leaves the chat whole, and a stop reported later does not put the old copy back', async (_name, run) => {
    during(run);
    await swipe(2);
    expect(seen).toEqual([['reply', true], ['failed', false]]);
    expect(live()).toEqual(start);
    expect(holds.size).toBe(0);
    // The next save catches up with Mewmory showing the first message; then the reader stops another reply.
    chat[0].is_system = false;
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    core.eventSource.emitAndWait(STOPPED);
    for (let turn = 0; turn < 4; turn++) await settle();
    quiet.mockRestore();
    expect(chat[0].is_system).toBe(false);
    expect(holds.size).toBe(0);
    // It had nothing left to put back, so it held nothing: only the swipe's own hold was ever taken.
    expect(core.holdServerWrites).toHaveBeenCalledTimes(1);
});

test('a save that fails after the new swipe still lets server changes in again', async () => {
    core.saveChatConditional.mockRejectedValue(new Error('Offline'));
    await swipe(2);
    expect(core.holdServerWrites).toHaveBeenCalledTimes(1);
    expect(holds.size).toBe(0);
});

test.each(['accepted', 'refused', 'impossible'])('a swipe the server writes (%s) is asked for without keeping server changes out', async outcome => {
    workflows.ready = true;
    if (outcome === 'refused') workflows.submitRoleplayWorkflow.mockRejectedValue(new Error('The chat changed.'));
    if (outcome === 'impossible') workflows.capturePagePrompts.mockRejectedValue(new Error('No prompts'));
    await swipe(2);
    expect(core.Generate).not.toHaveBeenCalled();
    expect(core.holdServerWrites).not.toHaveBeenCalled();
    expect(live()).toEqual(start);
});

test('the copy a stop puts back is taken together with the hold, after the server has declined', async () => {
    workflows.ready = true;
    workflows.capturePagePrompts.mockImplementation(async () => {
        expect(holds.size).toBe(0);
        // A save caught up while the server was still being asked.
        chat[0].is_system = false;
        return null;
    });
    during(async () => core.eventSource.emitAndWait(STOPPED));
    await swipe(2);
    expect(live()).toEqual([['Old one.', false], ...start.slice(1)]);
    expect(holds.size).toBe(0);
});

test('the hold is taken in the same step as the copy, with nothing awaited between them', async () => {
    workflows.ready = true;
    workflows.capturePagePrompts.mockImplementation(async () => { seen.push(['before the copy', holds.size]); return null; });
    // What the next task sees once the copy exists: the hold has to be there already.
    chat.toJSON = function () {
        queueMicrotask(() => seen.push(['copy', holds.size]));
        return [...this];
    };
    during(async () => {});
    await swipe(2);
    expect(seen.slice(0, 2)).toEqual([['before the copy', 0], ['copy', 1]]);
    expect(seen.slice(2)).toEqual([['reply', true], ['failed', false]]);
    expect(holds.size).toBe(0);
});
