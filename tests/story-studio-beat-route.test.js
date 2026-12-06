/* global globalThis */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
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
            'Neconyan-Story-Mode': {
                roleBindings: {
                    [ROLE_CONTINUATION]: { connectionProfileId: 'prose-profile', temperature: 0.7 },
                    [ROLE_BEATS]: { connectionProfileId: 'beats-profile', temperature: 1.1 },
                },
            },
        },
        generationSupportsRequestControls: true,
        saveSettingsDebounced: jest.fn(),
        saveMetadata: jest.fn(async () => true),
        saveChat: jest.fn(async () => true),
        updateMessageBlock: jest.fn(async () => {}),
        setExtensionPrompt: jest.fn(),
        substituteParams: text => String(text),
        generate: jest.fn(async () => {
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
