import { createHash } from 'node:crypto';
import { canonicalPromptMedia, createPromptMediaContext } from '../public/scripts/prompt-media-policy.js';
/* global globalThis */
import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

// Swapping properties on globalThis leaks into other Jest files in this
// project, so remember the originals and put them back when this suite ends.
const nativeGlobals = {
    fetch: globalThis.fetch,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLElement: globalThis.HTMLElement,
    Event: globalThis.Event,
    document: globalThis.document,
    toastr: globalThis.toastr,
};

afterAll(() => {
    for (const [key, value] of Object.entries(nativeGlobals)) {
        if (value === undefined) {
            delete globalThis[key];
        } else {
            globalThis[key] = value;
        }
    }
});


const sequence = [];
const observeNativeConversationJob = jest.fn();
const refreshConversationStore = jest.fn(async () => null);
let flushResult = true;
const flushConversationStore = jest.fn(async () => { sequence.push('flush'); return flushResult; });
const scheduleInterfaceRefresh = jest.fn();
const clearConversationReplyTarget = jest.fn();
let activeReplyTarget = null;
let branchMessages = [];
let branchCreatedAt = 111;
let submitResponse = { ok: true, body: { job: { id: 'job-1' }, inputDurable: true } };
let fetchCalls = [];
let account = 'alice';
let preflightCalls = 0;
let scenarioAvatar = '';
const bindingRequest = { participants: { 'char.png': { profileId: 'saved', fingerprint: 'a'.repeat(64) } }, acknowledgement: null };

const INPUT_ID = 'sb_conversation_input';

function jsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => (body === null ? '' : JSON.stringify(body)),
        json: async () => body,
    };
}

class FakeTextArea {
    constructor() { this.value = ''; this.disabled = false; }
    dispatchEvent() { return true; }
    focus() {}
}

function makeGlobals() {
    const input = new FakeTextArea();
    globalThis.HTMLTextAreaElement = FakeTextArea;
    globalThis.HTMLInputElement = class {};
    globalThis.HTMLElement = class {};
    globalThis.Event = class { constructor(type) { this.type = type; } };
    globalThis.document = {
        getElementById: id => (id === INPUT_ID ? input : null),
    };
    globalThis.toastr = { warning: jest.fn(), error: jest.fn(), info: jest.fn() };
    globalThis.fetch = jest.fn(async (url, options = {}) => {
        if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
        fetchCalls.push({ url, options });
        sequence.push('fetch');
        return jsonResponse(submitResponse.body, submitResponse.ok ? 200 : submitResponse.status || 500);
    });
    return input;
}

async function loadAttachments() {
    await jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => account }));
    await jest.unstable_mockModule('../public/scripts/openai.js', () => ({ getActiveNanoGptSamplerEvidence: () => null }));
    await jest.unstable_mockModule('../public/scripts/prompt-media-client.js', () => ({
        promptAttachmentHash: value => createHash('sha256').update(canonicalPromptMedia(value)).digest('hex'),
        browserPromptMediaContext: (metadata = {}) => createPromptMediaContext({}, metadata),
    }));
    await jest.unstable_mockModule('../public/script.js', () => ({
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf' }),
        getActiveGenerationAcknowledgement: jest.fn(),
        saveSettings: jest.fn(),
        is_send_press: false,
    }));
    await jest.unstable_mockModule('../public/scripts/constants.js', () => ({ MEDIA_DISPLAY: { LIST: 'list' } }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/constants.js', () => ({
        CHROME_IDS: { input: INPUT_ID, send: 'sb_conversation_send', fileInput: 'sb_conversation_file_input', attachmentPreview: 'sb_conversation_attachment_preview' },
        CONVERSATION_ATTACHMENT_ALLOWED_EXTENSIONS: ['.txt'],
        CONVERSATION_ATTACHMENT_MAX_BYTES: 1024,
        CONVERSATION_ATTACHMENT_MAX_FILES: 3,
        SAFE_TOAST_OPTIONS: {},
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/context.js', () => ({
        getConversationGroupIdForAvatar: () => '',
        getConversationPersonaId: () => 'persona-a.png',
        getConversationThreadStore: () => ({ activeBranchId: 'b1', branches: { b1: { id: 'b1', createdAt: branchCreatedAt, messages: branchMessages } } }),
        getCurrentCharAvatar: () => 'char.png',
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/native-jobs.js', () => ({ observeNativeConversationJob }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/personas.js', () => ({
        getConversationPersonaName: () => 'You',
        getConversationScenarioAvatar: () => scenarioAvatar,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/prompt.js', () => ({ formatConversationFileSize: () => '' }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-scheduler.js', () => ({ scheduleInterfaceRefresh }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-utils.js', () => ({ escapeHtmlText: value => String(value) }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/settings-store.js', () => ({ getSettings: () => ({ enabled: true }), saveSettings: jest.fn() }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/shared-helpers.js', () => ({ formatPromptText: value => String(value || '') }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/state.js', () => ({ conversationState: { conversationUploadActive: false, conversationReplyTarget: null } }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/store-sync.js', () => ({
        assertConversationAccount: captured => { if (captured !== account) throw new Error('account_changed'); },
        flushConversationStore, refreshConversationStore,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/thread-store.js', () => ({
        getConversationAttachmentSummary: () => '',
        getConversationFileAttachments: () => [],
        getConversationMediaAttachments: () => [],
        getConversationThread: () => branchMessages,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/timeline-render.js', () => ({
        clearConversationReplyTarget,
        getActiveConversationReplyTarget: () => activeReplyTarget,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/timeline-slash-commands.js', () => ({ handleConversationSlashAction: jest.fn() }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/typing.js', () => ({ splitChatroomMessages: text => String(text).split(/\n\s*\n/).map(part => part.trim()).filter(Boolean) }));
    // The shared reply notice brings the translator, which does not load here.
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
        getCurrentLocale: () => 'en',
        localizeMessage: text => String(text ?? ''),
        t: (strings, ...values) => String.raw({ raw: strings }, ...values),
        translate: text => text,
    }));
    return import('../public/scripts/neconyan-conversation/attachments.js');
}

function sentPayloads() {
    return fetchCalls.map(call => JSON.parse(call.options.body));
}

// Moves the fake clock in small steps, letting the send run in between, until it has finished.
async function advanceUntil(done, budgetMs = 10000) {
    for (let waited = 0; waited < budgetMs && !done(); waited += 100) {
        for (let turn = 0; turn < 10; turn++) await Promise.resolve();
        await jest.advanceTimersByTimeAsync(100);
    }
}

// The app's fetch while the server cannot be reached: the preflight is answered and the first `lost` submissions are lost (all of them by default).
function loseEverySubmission(lost = Infinity) {
    globalThis.fetch = jest.fn(async (url, options = {}) => {
        if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
        fetchCalls.push({ url, options, at: Date.now() });
        if (fetchCalls.length <= lost) throw new TypeError('Load failed');
        return jsonResponse({ job: { id: 'job-9' }, inputDurable: true, created: false });
    });
}

describe('durable Conversation composer', () => {
    let input;

    beforeEach(() => {
        jest.resetModules();
        sequence.length = 0;
        fetchCalls = [];
        preflightCalls = 0;
        account = 'alice';
        observeNativeConversationJob.mockClear();
        refreshConversationStore.mockClear();
        scheduleInterfaceRefresh.mockClear();
        clearConversationReplyTarget.mockClear();
        flushResult = true;
        activeReplyTarget = null;
        branchMessages = [{ id: 'u0', role: 'user', mes: 'earlier' }];
        branchCreatedAt = 111;
        submitResponse = { ok: true, body: { job: { id: 'job-1' }, inputDurable: true } };
        input = makeGlobals();
    });

    test('a composer send is flushed to the server before acceptance and never appends locally', async () => {
        const { submitConversationInput } = await loadAttachments();
        const { isAwaited } = await import('../public/scripts/neconyan-conversation/awaited-replies.js');
        // A failure can still be told when the page is lost while it waits for the store.
        let noted = false;
        refreshConversationStore.mockImplementationOnce(async () => { noted = isAwaited('job-1', 'alice'); });
        input.value = 'Hello there';
        await submitConversationInput();
        expect(noted).toBe(true);

        const payloads = sentPayloads();
        expect(payloads).toHaveLength(1);
        expect(payloads[0].mode).toBe('send');
        expect(payloads[0].messages).toEqual([{ mes: 'Hello there', extra: { conversation_mode_user: true } }]);
        expect(payloads[0].branchCreatedAt).toBe('111');
        expect(payloads[0].bindingRequest).toEqual(bindingRequest);
        expect(preflightCalls).toBe(1);
        expect(typeof payloads[0].submissionKey).toBe('string');
        // The store reaches the server before the submission does.
        expect(sequence.indexOf('flush')).toBeLessThan(sequence.indexOf('fetch'));
        // The submitted draft is cleared, the job is observed, and the timeline refreshes.
        expect(input.value).toBe('');
        expect(observeNativeConversationJob).toHaveBeenCalledWith('job-1', 'alice');
        expect(fetchCalls[0].options.headers['X-Neconyan-Account']).toBe('alice');
        expect(refreshConversationStore).toHaveBeenCalled();
    });

    test('Send is repainted as busy before the upload starts, since a tap while it is in flight is ignored', async () => {
        const { submitConversationInput } = await loadAttachments();
        const { conversationState } = await import('../public/scripts/neconyan-conversation/state.js');
        let refreshesBeforeUpload;
        flushConversationStore.mockImplementationOnce(async () => {
            expect(conversationState.conversationUploadActive).toBe(true);
            refreshesBeforeUpload = [...scheduleInterfaceRefresh.mock.calls];
            return true;
        });
        input.value = 'Busy now';
        await submitConversationInput();

        expect(refreshesBeforeUpload).toEqual([[{ syncControls: false }]]);
        expect(conversationState.conversationUploadActive).toBe(false);
        expect(scheduleInterfaceRefresh).toHaveBeenLastCalledWith({ syncControls: true });
    });

    test('a rejected flush keeps the draft and sends nothing', async () => {
        flushResult = false;
        const { submitConversationInput } = await loadAttachments();
        input.value = 'Do not lose me';
        await submitConversationInput();

        expect(fetchCalls).toHaveLength(0);
        expect(input.value).toBe('Do not lose me');
        expect(observeNativeConversationJob).not.toHaveBeenCalled();
    });

    test('a changed account during the flush keeps the draft without submitting or observing', async () => {
        const { submitConversationInput } = await loadAttachments();
        flushConversationStore.mockImplementationOnce(async captured => {
            expect(captured).toBe('alice');
            account = 'bob';
            return true;
        });
        input.value = 'Private draft';
        await submitConversationInput();
        expect(input.value).toBe('Private draft');
        expect(fetchCalls).toHaveLength(0);
        expect(observeNativeConversationJob).not.toHaveBeenCalled();
    });

    test('a lost acceptance answer is asked again with the same request, so the send is neither duplicated nor reported as not sent', async () => {
        const { submitConversationInput } = await loadAttachments();
        // A phone that suspends the page while the request is in flight rejects it after it was sent.
        globalThis.fetch = jest.fn(async (url, options = {}) => {
            if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
            fetchCalls.push({ url, options });
            sequence.push('fetch');
            if (fetchCalls.length === 1) throw new TypeError('Load failed');
            return jsonResponse({ job: { id: 'job-9' }, inputDurable: true, created: false });
        });
        input.value = 'Sent from a phone';
        await submitConversationInput();

        // The server takes a key once, so the exact request goes again at once and its job is watched.
        const payloads = sentPayloads();
        expect(payloads).toHaveLength(2);
        expect(payloads[1]).toEqual(payloads[0]);
        expect(preflightCalls).toBe(1);
        expect(observeNativeConversationJob).toHaveBeenCalledWith('job-9', 'alice');
        expect(input.value).toBe('');
        // Nothing claims the reply was not sent while the server may be writing it.
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
    });

    test('while the server cannot be reached the request is tried again at once, one second on and two seconds after that, and the answer ends it', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        try {
            const { submitConversationInput } = await loadAttachments();
            // Lost three times (now, at once, a second later), then answered two seconds on.
            loseEverySubmission(3);
            let done = false;
            input.value = 'Sent from a phone';
            submitConversationInput().then(() => { done = true; });
            await advanceUntil(() => done);

            expect(done).toBe(true);
            const stamps = fetchCalls.map(call => call.at);
            expect(fetchCalls).toHaveLength(4);
            expect(stamps[1] - stamps[0]).toBe(0);
            expect(stamps[2] - stamps[1]).toBe(1000);
            expect(stamps[3] - stamps[2]).toBe(2000);
            expect(sentPayloads().every(payload => JSON.stringify(payload) === JSON.stringify(sentPayloads()[0]))).toBe(true);
            expect(observeNativeConversationJob).toHaveBeenCalledWith('job-9', 'alice');
            expect(input.value).toBe('');
            expect(globalThis.toastr.error).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    test('when the server cannot be asked at all the send is reported as not confirmed, never as not sent, and the same draft replays the same request', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        try {
            const { submitConversationInput } = await loadAttachments();
            loseEverySubmission();
            let done = false;
            input.value = 'Kept draft';
            submitConversationInput().then(() => { done = true; });
            await advanceUntil(() => done);

            expect(done).toBe(true);
            expect(fetchCalls).toHaveLength(4);
            expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
            expect(globalThis.toastr.error).toHaveBeenCalledWith(expect.stringContaining('could not confirm whether this reply started'), 'Reply not confirmed');
            expect(globalThis.toastr.error).not.toHaveBeenCalledWith(expect.anything(), 'Reply not sent');
            // The draft stays, nothing is watched, and Send is released.
            expect(input.value).toBe('Kept draft');
            expect(observeNativeConversationJob).not.toHaveBeenCalled();
            expect(scheduleInterfaceRefresh).toHaveBeenLastCalledWith({ syncControls: true });

            // Back online: the identical send replays the same request and key instead of a second message.
            globalThis.fetch = jest.fn(async (url, options = {}) => {
                if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
                fetchCalls.push({ url, options });
                return jsonResponse({ job: { id: 'job-9' }, inputDurable: true, created: false });
            });
            await submitConversationInput();
            const payloads = sentPayloads();
            expect(payloads).toHaveLength(5);
            expect(payloads[4]).toEqual(payloads[0]);
            expect(preflightCalls).toBe(1);
            expect(input.value).toBe('');
            expect(observeNativeConversationJob).toHaveBeenCalledWith('job-9', 'alice');
        } finally {
            jest.useRealTimers();
        }
    });

    test('an answer of any status is final: a refusal is shown as before and is never asked about again', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        try {
            const { submitConversationInput } = await loadAttachments();
            // The first answer is lost and the server then refuses the request for real.
            globalThis.fetch = jest.fn(async (url, options = {}) => {
                if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
                fetchCalls.push({ url, options });
                if (fetchCalls.length === 1) throw new TypeError('Load failed');
                return jsonResponse({ error: 'submission_conflict' }, 409);
            });
            let done = false;
            input.value = 'Refused in the end';
            submitConversationInput().then(() => { done = true; });
            await advanceUntil(() => done);

            expect(done).toBe(true);
            expect(fetchCalls).toHaveLength(2);
            expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
            expect(globalThis.toastr.error).toHaveBeenCalledWith('The Conversation reply could not be sent.', 'Reply not sent');
            expect(input.value).toBe('Refused in the end');
            expect(observeNativeConversationJob).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    test('a rate limit on a repeat says nothing about the first request, so it is asked again and the answer ends it', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        try {
            const { submitConversationInput } = await loadAttachments();
            // The first answer is lost; the repeat is rate limited although the server took the work; the next repeat is answered.
            globalThis.fetch = jest.fn(async (url, options = {}) => {
                if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
                fetchCalls.push({ url, options });
                if (fetchCalls.length === 1) throw new TypeError('Load failed');
                if (fetchCalls.length === 2) return jsonResponse({ error: 'rate_limit_exceeded' }, 429);
                return jsonResponse({ job: { id: 'job-9' }, inputDurable: true, created: false });
            });
            let done = false;
            input.value = 'Sent from a phone';
            submitConversationInput().then(() => { done = true; });
            await advanceUntil(() => done);

            expect(done).toBe(true);
            expect(fetchCalls).toHaveLength(3);
            expect(globalThis.toastr.error).not.toHaveBeenCalled();
            expect(observeNativeConversationJob).toHaveBeenCalledWith('job-9', 'alice');
            expect(input.value).toBe('');
        } finally {
            jest.useRealTimers();
        }
    });

    test('a rate limit the server answers first time is final, and one on every repeat still ends as not confirmed', async () => {
        const first = await loadAttachments();
        submitResponse = { ok: false, status: 429, body: { error: 'rate_limit_exceeded', message: 'Too many message send requests. Please wait before trying again.' } };
        input.value = 'Refused';
        await first.submitConversationInput();
        expect(fetchCalls).toHaveLength(1);
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Too many message send requests. Please wait before trying again.', 'Reply not sent');
        expect(input.value).toBe('Refused');

        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        try {
            globalThis.toastr.error.mockClear();
            globalThis.fetch = jest.fn(async (url, options = {}) => {
                if (url.endsWith('/binding/preflight')) { preflightCalls++; return jsonResponse(bindingRequest); }
                fetchCalls.push({ url, options });
                if (fetchCalls.length === 2) throw new TypeError('Load failed');
                return jsonResponse({ error: 'rate_limit_exceeded' }, 429);
            });
            let done = false;
            submitResponse = { ok: true, body: { job: { id: 'job-1' }, inputDurable: true } };
            input.value = 'Kept draft';
            first.submitConversationInput().then(() => { done = true; });
            await advanceUntil(() => done);

            // Every repeat was refused for asking too often, so the first request is still unconfirmed and the draft replays it.
            expect(done).toBe(true);
            expect(fetchCalls).toHaveLength(5);
            expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
            expect(globalThis.toastr.error).toHaveBeenCalledWith(expect.stringContaining('could not confirm whether this reply started'), 'Reply not confirmed');
            expect(input.value).toBe('Kept draft');
            expect(observeNativeConversationJob).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    test('a refusal the server answers first time is shown at once, without asking again', async () => {
        const { submitConversationInput } = await loadAttachments();
        submitResponse = { ok: false, status: 500, body: { error: 'network' } };
        input.value = 'Refused';
        await submitConversationInput();
        expect(fetchCalls).toHaveLength(1);
        expect(globalThis.toastr.error).toHaveBeenCalledWith('The Conversation reply could not be sent.', 'Reply not sent');
        expect(input.value).toBe('Refused');
    });

    test('a forced reply posts a reply submission with the last user message anchor', async () => {
        const { submitConversationInput } = await loadAttachments();
        input.value = '';
        await submitConversationInput();

        const payloads = sentPayloads();
        expect(payloads).toHaveLength(1);
        expect(payloads[0].mode).toBe('reply');
        expect(payloads[0].force).toBe(true);
        expect(payloads[0].triggers.map(trigger => trigger.messageId)).toEqual(['u0']);
    });

    test('an active scenario avatar is stamped onto submitted user message extras', async () => {
        scenarioAvatar = '/user/images/persona-notes/persona-note-winter.png';
        try {
            const { submitConversationInput } = await loadAttachments();
            input.value = 'Winter check';
            await submitConversationInput();

            const payloads = sentPayloads();
            expect(payloads).toHaveLength(1);
            expect(payloads[0].messages[0].extra.scenario_avatar).toBe('/user/images/persona-notes/persona-note-winter.png');
        } finally {
            scenarioAvatar = '';
        }
    });
});
