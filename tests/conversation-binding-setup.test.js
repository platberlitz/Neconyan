/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';

let account = 'alice';
const saveSettings = jest.fn(async () => true);
const flushConversationStore = jest.fn(async () => true);
await jest.unstable_mockModule('../public/script.js', () => ({
    getRequestHeaders: () => ({}), saveSettings, getActiveGenerationAcknowledgement: () => ({ account, settingsRevision: 2 }),
}));
await jest.unstable_mockModule('../public/scripts/openai.js', () => ({ getActiveNanoGptSamplerEvidence: () => null }));
await jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => account }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/store-sync.js', () => ({
    assertConversationAccount: expected => { if (expected !== account) throw new Error('account_changed'); }, flushConversationStore,
}));
const { registerSettingsSetupTask } = await import('../public/scripts/settings-setup.js');
const { preflightConversationBinding } = await import('../public/scripts/neconyan-conversation/bindings.js');

beforeEach(() => {
    account = 'alice';
    jest.clearAllMocks();
    globalThis.fetch = jest.fn()
        .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'active_settings_ack_required' }) })
        .mockResolvedValue({ ok: true, status: 200, json: async () => ({ participants: {} }) });
});

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('a send waits for first-start settings changes before it saves and confirms the connection', async () => {
    const setup = Promise.withResolvers();
    registerSettingsSetupTask('trim rules', setup.promise);
    const sending = preflightConversationBinding({ mode: 'send' });
    await tick();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(saveSettings).not.toHaveBeenCalled();

    setup.resolve();
    await expect(sending).resolves.toEqual({ participants: {} });
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).acknowledgement).toEqual({ account: 'alice', settingsRevision: 2 });
});

test('a send stops when the account changes while it waits', async () => {
    const setup = Promise.withResolvers();
    registerSettingsSetupTask('trim rules', setup.promise);
    const sending = preflightConversationBinding({ mode: 'send' });
    account = 'bob';
    setup.resolve();
    await expect(sending).rejects.toThrow('account_changed');
    expect(flushConversationStore).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
});
