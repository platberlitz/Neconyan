/* global globalThis */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { invalidateSource } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js';
import * as api from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';
import { ROLE_BEATS, ROLE_CONTINUATION, ROLE_PREWRITER } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js';

let context;

function makeContext() {
    return {
        chatId: 'chat-beats',
        characterId: '3',
        chat: [{ mes: 'The lighthouse keeper woke early.', is_user: false, extra: {} }],
        chatMetadata: {},
        extensionSettings: {
            connectionManager: { profiles: [{ id: 'prose-profile' }, { id: 'beats-profile' }] },
            'Neconyan-Story-Mode': {
                roleBindings: {
                    [ROLE_CONTINUATION]: { connectionProfileId: 'prose-profile', temperature: 0.7 },
                    [ROLE_BEATS]: { connectionProfileId: 'beats-profile', temperature: 1.1 },
                },
            },
        },
        generationSupportsRequestControls: true,
        willRunNativeRoleplayWorkflow: () => true,
        saveSettingsDebounced: jest.fn(),
        saveMetadata: jest.fn(async () => true),
        saveChat: jest.fn(async () => true),
        updateMessageBlock: jest.fn(async () => {}),
        setExtensionPrompt: jest.fn(),
        substituteParams: text => String(text),
        generate: jest.fn(async (_type, options) => {
            if (options?.storyRetryPrefix) return { storySuffix: ' The fog lifted.' };
            context.chat[0].mes += ' The fog lifted.';
        }),
    };
}

beforeEach(() => {
    context = makeContext();
    globalThis.SillyTavern = { getContext: () => context };
});

afterEach(() => {
    delete globalThis.SillyTavern;
});

describe('Story Studio beat route', () => {
    it('drafts a named beat on the Scene Beats connection, not Prose Continuation', async () => {
        const requests = [];
        const stop = api.onStudioRequest(entry => requests.push(entry));
        try {
            await api.continueStory({ hasText: false, direction: 'The fog lifts.', beatId: 'beat-1' });
        } finally {
            stop();
        }
        expect(context.generate).toHaveBeenCalledTimes(1);
        const [type, options] = context.generate.mock.calls[0];
        expect(type).toBe('continue');
        expect(options.connectionProfileId).toBe('beats-profile');
        expect(options.connectionRole).toBe(ROLE_BEATS);
        expect(options.temperature).toBe(1.1);
        const start = requests.find(entry => entry.phase === 'start');
        expect(start).toMatchObject({ kind: 'beat', role: ROLE_BEATS, connectionProfileId: 'beats-profile' });
    });

    it('refuses a selected profile lost during request preparation without editing the passage', async () => {
        const before = structuredClone(context.chat);
        const stop = api.addRequestPreparer(() => { context.extensionSettings.connectionManager.profiles = []; });
        try {
            expect(await api.continueStory()).toBe(false);
            expect(context.generate).not.toHaveBeenCalled();
            expect(context.chat).toEqual(before);
            expect(context.saveChat).not.toHaveBeenCalled();
        } finally { stop(); }
    });

    it('keeps a plain Continue on the Prose Continuation connection', async () => {
        const requests = [];
        const stop = api.onStudioRequest(entry => requests.push(entry));
        try {
            await api.continueStory({ hasText: false, direction: 'Keep going.' });
        } finally {
            stop();
        }
        const [, options] = context.generate.mock.calls[0];
        expect(options.connectionProfileId).toBe('prose-profile');
        expect(options.connectionRole).toBe(ROLE_CONTINUATION);
        expect(requests.find(entry => entry.phase === 'start')).toMatchObject({ kind: 'continue', role: ROLE_CONTINUATION });
    });

    it('sends the role temperature through generateRaw when the role has no saved connection', async () => {
        context.extensionSettings['Neconyan-Story-Mode'].roleBindings[ROLE_PREWRITER] = { temperature: 0.4 };
        context.generateRaw = jest.fn(async () => 'A brief.');
        await expect(api.runRoleRequest(ROLE_PREWRITER, { systemPrompt: 'S', prompt: 'P', responseLength: 64 })).resolves.toBe('A brief.');
        expect(context.generateRaw).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: 'S', prompt: 'P', preserveReasoningBudget: true, temperature: 0.4 }));
    });
});

describe('editing a saved continuation prefix', () => {
    beforeEach(() => {
        context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
        const message = context.chat[0];
        message.extra.reasoning = 'Initial thought.';
        Object.assign(message, { swipe_id: 0, swipes: [message.mes], swipe_info: [{ extra: structuredClone(message.extra) }] });
        context.generate = async () => {
            message.extra.reasoning += ' Another thought.';
            message.mes += ' The fog lifted.';
        };
    });

    async function expectEditedPrefixAfterUndo(expected) {
        expect(await api.undo()).toBeTruthy();
        const message = context.chat[0];
        expect(message.mes).toBe(expected);
        expect(message.swipes[0]).toBe(message.mes);
        expect(message.extra.reasoning).toBe('Initial thought.');
        expect(message.swipe_info[0].extra.reasoning).toBe('Initial thought.');
    }

    it('keeps a selection edit and swipe reasoning on continuation Undo', async () => {
        expect(await api.continueStory()).toBe(true);
        expect(await api.applySelectionEdit({ index: 0, start: 15, end: 21, expected: 'keeper', replacement: 'watchman' })).toBeTruthy();
        await expectEditedPrefixAfterUndo('The lighthouse watchman woke early.');
    });

    it('keeps grouped edits and swipe reasoning on continuation Undo', async () => {
        expect(await api.continueStory()).toBe(true);
        expect(await api.applyManuscriptRevisions([{ find: 'keeper', replace: 'watchman' },
            { find: 'early', replace: 'at dawn' }])).toMatchObject({ applied: 2 });
        await expectEditedPrefixAfterUndo('The lighthouse watchman woke at dawn.');
    });
});

describe('post-unlock Guided generation', () => {
    it('starts one role request after an eligible passage and none after a failed passage', async () => {
        context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
        context.generateRaw = jest.fn(async () => 'Fresh directions.');
        let pending = false;
        let directions;
        const stopTrace = api.onStudioRequest(entry => {
            if (entry.kind === 'continue' && entry.phase === 'end') pending = entry.success;
        });
        const stopUnlock = api.onPassageUnlocked(() => {
            if (!pending) return;
            pending = false;
            directions = api.runRoleRequest('prewriter', { kind: 'directions', prompt: 'Suggest directions' });
        });
        try {
            expect(await api.continueStory()).toBe(true);
            expect(await directions).toBe('Fresh directions.');
            context.generate = async () => {};
            expect(await api.continueStory()).toBe(false);
            expect(context.generateRaw).toHaveBeenCalledTimes(1);
        } finally { stopTrace(); stopUnlock(); }
    });
});

it('keeps selection and redo history out of same-name chats and reused character slots', async () => {
    const a = context;
    a.characters = { 3: { avatar: 'A.png' } };
    a.currentUserHandle = 'alice';
    a.chat[0].mes = 'private';
    expect(await api.applySelectionEdit({ index: 0, start: 0, end: 7, expected: 'private', replacement: 'public' })).toBeTruthy();
    const b = { ...a, currentUserHandle: 'bob', chat: structuredClone(a.chat), characters: { 3: { avatar: 'B.png' } } };
    context = b;
    expect(api.canUndoSelectionEdit()).toBe(false);
    expect(await api.undoSelectionEdit()).toBeNull();
    expect(b.chat[0].mes).toBe('public');
    invalidateSource();
    context = a;
    expect(api.canUndoSelectionEdit()).toBe(false);
    expect(a.chat[0].mes).toBe('public');
});

it('allows local Undo after a saved connection disappears but refuses destructive Retry', async () => {
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
    expect(await api.continueStory()).toBe(true);
    const saved = structuredClone(context.chat);
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = { continuation: { connectionProfileId: 'deleted' } };
    expect(await api.retry()).toBe(false);
    expect(context.chat).toEqual(saved);
    expect(await api.undo()).toBe(true);
    expect(context.chat[0].mes).toBe('The lighthouse keeper woke early.');
});

it('retries the completed beat with its own guidance while leaving another pending beat untouched', async () => {
    const bindings = { [ROLE_BEATS]: { temperature: 0.4 }, [ROLE_CONTINUATION]: { connectionProfileId: 'prose-profile' } };
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = bindings;
    const events = [];
    const stop = api.addRequestPreparer(info => events.push({ ...info }));
    try {
        expect(await api.continueStory({ beatId: 'keeper', direction: 'Light the lantern.' })).toBe(true);
        context.chatMetadata.story_mode = { beats: [{ id: 'other', text: 'Visit the tower.', status: 'pending', anchor: 0 }] };
        expect(api.storyRetryAvailability()).toMatchObject({ available: true, role: ROLE_BEATS });
        expect(await api.retry()).toBe(true);
        expect(events.at(-1)).toMatchObject({ role: ROLE_BEATS, direction: 'Light the lantern.', temperature: 0.4 });
        expect(context.chatMetadata.story_mode.beats[0].status).toBe('pending');
        delete context.chat[0].extra.story_mode.continuations.at(-1).role;
        expect(api.storyRetryAvailability()).toMatchObject({ available: false, role: ROLE_CONTINUATION });
    } finally { stop(); }
});

it.each(['first memory ID', 'replaced memory ID', 'edit', 'unselected alternative', 'replacement object'])(
    'allows only the first host-assigned memory ID during saved swipe preparation (%s)', async change => {
        const message = context.chat[0];
        Object.assign(message, { swipe_id: 0, swipes: [message.mes, 'Second.'] });
        context.swipe = { storyBlockReason: () => '', to: jest.fn(async (_event, _direction, { generationOptions }) => {
            message.mewmory_id = 'host-id';
            generationOptions.validateStoryRoute();
            if (change === 'replaced memory ID') message.mewmory_id = 'another';
            if (change === 'edit') message.mes = 'Edited.';
            if (change === 'unselected alternative') message.swipes[1] = 'Edited.';
            if (change === 'replacement object') context.chat[0] = structuredClone(message);
            generationOptions.validateStoryRoute();
            message.swipes.push('New.');
            message.swipe_id = 2;
            return { native: true, name: 'story.swipe', result: { named: { count: 3, index: 2 } } };
        }) };
        expect(await api.retry()).toBe(change === 'first memory ID');
        expect(message.swipes.length).toBe(change === 'first memory ID' ? 3 : 2);
        expect(context.saveChat).not.toHaveBeenCalled();
    });

it('explains the saved suffix constraint on a user-authored base before invoking the host or saving', async () => {
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
    context.chat[0].is_user = true;
    expect(await api.continueStory()).toBe(true);
    const original = structuredClone(context.chat);
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = { [ROLE_CONTINUATION]: { connectionProfileId: 'prose-profile' } };
    context.saveChat.mockClear();
    context.generate.mockClear();
    expect(api.storyRetryAvailability()).toMatchObject({ available: false, role: ROLE_CONTINUATION, reason: expect.stringContaining('Follow active') });
    expect(await api.retry()).toBe(false);
    expect(context.chat).toEqual(original);
    expect(context.generate).not.toHaveBeenCalled();
    expect(context.saveChat).not.toHaveBeenCalled();
});

it('keeps a concurrent author edit when a projected continuation returns', async () => {
    context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
    context.chat[0].is_user = true;
    expect(await api.continueStory()).toBe(true);
    const text = context.chat[0].mes;
    context.saveChat.mockClear();
    context.generate.mockImplementation(async (_kind, options) => {
        expect(options.storyRetryPrefix.mes).toBe('The lighthouse keeper woke early.');
        expect(context.chat[0].mes).toBe(text);
        context.chat[0].mes = 'An edit made during Retry.';
        return { storySuffix: ' A late ending.' };
    });
    expect(await api.retry()).toBe(false);
    expect(context.chat[0].mes).toBe('An edit made during Retry.');
    expect(context.saveChat).not.toHaveBeenCalled();
});

describe('storyRetryAvailability save watcher', () => {
    it('starts one watcher during a save and dispatches only sbstory:retry-availability-changed when saving clears or switches reasons', () => {
        jest.useFakeTimers();
        const dispatched = [];
        globalThis.window = { dispatchEvent: jest.fn(event => dispatched.push(event.type)) };
        try {
            context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
            let blockReason = api.RETRY_SAVE_REASON;
            context.swipe = { to: jest.fn(), storyBlockReason: () => blockReason };

            expect(api.storyRetryAvailability()).toEqual({ available: false, reason: api.RETRY_SAVE_REASON, role: ROLE_CONTINUATION });
            expect(api.storyRetryAvailability()).toEqual({ available: false, reason: api.RETRY_SAVE_REASON, role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(1);

            jest.advanceTimersByTime(100);
            expect(dispatched).toEqual([]);
            expect(jest.getTimerCount()).toBe(1);

            blockReason = '';
            jest.advanceTimersByTime(100);
            expect(dispatched).toEqual([api.RETRY_AVAILABILITY_EVENT]);
            expect(dispatched).not.toContain('sbstory:role-routing-changed');
            expect(jest.getTimerCount()).toBe(0);

            blockReason = api.RETRY_SAVE_REASON;
            expect(api.storyRetryAvailability()).toEqual({ available: false, reason: api.RETRY_SAVE_REASON, role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(1);

            blockReason = 'Blocked by another condition.';
            jest.advanceTimersByTime(100);
            expect(dispatched).toEqual([api.RETRY_AVAILABILITY_EVENT, api.RETRY_AVAILABILITY_EVENT]);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            api.stopRetrySaveWatch();
            delete globalThis.window;
            jest.useRealTimers();
        }
    });

    it('cancels a pending watcher on forgetSourceHistory() and stopRetrySaveWatch()', () => {
        jest.useFakeTimers();
        const dispatched = [];
        globalThis.window = { dispatchEvent: jest.fn(event => dispatched.push(event.type)) };
        try {
            context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
            context.swipe = { to: jest.fn(), storyBlockReason: () => api.RETRY_SAVE_REASON };

            api.storyRetryAvailability();
            expect(jest.getTimerCount()).toBe(1);
            api.forgetSourceHistory();
            expect(jest.getTimerCount()).toBe(0);
            jest.advanceTimersByTime(500);
            expect(dispatched).toEqual([]);

            api.storyRetryAvailability();
            expect(jest.getTimerCount()).toBe(1);
            api.stopRetrySaveWatch();
            expect(jest.getTimerCount()).toBe(0);
            jest.advanceTimersByTime(500);
            expect(dispatched).toEqual([]);
        } finally {
            api.stopRetrySaveWatch();
            delete globalThis.window;
            jest.useRealTimers();
        }
    });

    it('starts no watcher and stops any running one when available or blocked by a non-save reason', () => {
        jest.useFakeTimers();
        const dispatched = [];
        globalThis.window = { dispatchEvent: jest.fn(event => dispatched.push(event.type)) };
        try {
            context.extensionSettings['Neconyan-Story-Mode'].roleBindings = {};
            let blockReason = '';
            context.swipe = { to: jest.fn(), storyBlockReason: () => blockReason };

            expect(api.storyRetryAvailability()).toEqual({ available: true, reason: '', role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(0);

            blockReason = 'Swipes are unavailable.';
            expect(api.storyRetryAvailability()).toEqual({ available: false, reason: 'Swipes are unavailable.', role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(0);

            blockReason = api.RETRY_SAVE_REASON;
            api.storyRetryAvailability();
            expect(jest.getTimerCount()).toBe(1);
            blockReason = '';
            expect(api.storyRetryAvailability()).toEqual({ available: true, reason: '', role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(0);

            blockReason = api.RETRY_SAVE_REASON;
            api.storyRetryAvailability();
            expect(jest.getTimerCount()).toBe(1);
            blockReason = 'Non-save block.';
            expect(api.storyRetryAvailability()).toEqual({ available: false, reason: 'Non-save block.', role: ROLE_CONTINUATION });
            expect(jest.getTimerCount()).toBe(0);

            jest.advanceTimersByTime(500);
            expect(dispatched).toEqual([]);
        } finally {
            api.stopRetrySaveWatch();
            delete globalThis.window;
            jest.useRealTimers();
        }
    });
});

