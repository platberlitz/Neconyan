/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const translations = new Map();
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
    getCurrentLocale: () => 'en',
    localizeMessage: text => translations.get(text) ?? String(text ?? ''),
}));

let account = 'alice';
const observers = new Map();
const refresh = jest.fn();
const repaint = jest.fn();
const cancel = jest.fn();
const list = jest.fn();
const review = jest.fn();
const stopPreview = jest.fn();
const preview = jest.fn(() => stopPreview);
jest.unstable_mockModule('../public/scripts/neconyan-conversation/native-preview.js', () => ({ observeNativeConversationPreview: preview }));
jest.unstable_mockModule('../public/scripts/neconyan-assistant-job-review.js', () => ({ reviewAssistantJobChildren: review }));
jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => account }));
jest.unstable_mockModule('../public/scripts/jobs.js', () => ({
    cancelJob: cancel, listJobs: list,
    TERMINAL: new Set(['completed', 'cancelled', 'failed', 'interrupted', 'conflict']),
    observeJob: (id, options) => {
        observers.set(id, options);
        return () => options.onStop();
    },
}));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/store-sync.js', () => ({ refreshConversationStore: refresh }));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-scheduler.js', () => ({ scheduleInterfaceRefresh: repaint }));
const present = jest.fn();
jest.unstable_mockModule('../public/scripts/neconyan-conversation/presentation.js', () => ({ presentPendingConversationClaims: present }));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/media.js', () => ({ getCharacterForAvatar: avatar => avatar === 'alice.png' ? { name: 'Alice' } : null }));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/context.js', () => ({ getConversationGroupById: id => id === 'club' ? { name: 'Book club' } : null }));
const awaited = await import('../public/scripts/neconyan-conversation/awaited-replies.js');
const native = await import('../public/scripts/neconyan-conversation/native-jobs.js');

let dispatched;
let toastr;
beforeEach(() => {
    native.stopNativeConversationObservation();
    observers.clear();
    jest.clearAllMocks();
    account = 'alice';
    dispatched = jest.fn();
    globalThis.dispatchEvent = dispatched;
    toastr = { error: jest.fn(), warning: jest.fn(), info: jest.fn(), success: jest.fn() };
    globalThis.toastr = toastr;
});

afterEach(() => {
    delete globalThis.dispatchEvent;
    delete globalThis.toastr;
});

const events = () => dispatched.mock.calls.map(([event]) => event).filter(event => event.type === 'neconyan:image-input-refused');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('active replies attach one preview and stop it when observation ends', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('stream');
    const observer = observers.get('stream');
    await observer.onSnapshot({ type: 'conversation.reply', state: 'running' });
    await observer.onSnapshot({ type: 'conversation.reply', state: 'running' });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith('stream', 'alice');
    observer.onStop('done');
    expect(stopPreview).toHaveBeenCalledTimes(1);
});

test('discovery reads completions with no active observer and retries presentation on the next discovery', async () => {
    list.mockResolvedValue([{ id: 'finished', type: 'conversation.reply', state: 'completed' }]);
    refresh.mockResolvedValue({ conflict: false });
    await native.resumeNativeConversationObservation();
    expect(observers.size).toBe(0);
    expect(present).toHaveBeenCalledTimes(1);
    await native.resumeNativeConversationObservation();
    expect(present).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(repaint).not.toHaveBeenCalled();
    list.mockReset();
    refresh.mockReset();
});

test('concurrent observations await one follow-up read and retain account-bound cancellation', async () => {
    let releaseFirst;
    let releaseSecond;
    refresh.mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve; }))
        .mockImplementationOnce(() => new Promise(resolve => { releaseSecond = resolve; }));
    for (const id of ['one', 'two', 'three']) native.observeNativeConversationJob(id);
    const promises = [...observers.values()].map(options => options.onSnapshot({}));
    expect(refresh).toHaveBeenCalledTimes(1);
    releaseFirst({ conflict: false, changed: true });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(repaint).not.toHaveBeenCalled();
    releaseSecond({ conflict: false });
    await Promise.all(promises);
    expect(repaint).toHaveBeenCalledTimes(1);
    expect(refresh.mock.calls).toEqual([['alice'], ['alice']]);
    account = 'bob';
    await native.cancelNativeConversationJob('one');
    expect(cancel).toHaveBeenCalledWith('one', { reason: 'Cancelled from Conversation Mode.', account: 'alice' });
    expect(native.isObservingConversationJob('one')).toBe(false);
});

test('a successful readback hands pending presentations to the presenter', async () => {
    refresh.mockResolvedValueOnce({ conflict: false });
    native.observeNativeConversationJob('present');
    await observers.get('present').onSnapshot({});
    expect(present).toHaveBeenCalledWith('alice');
    present.mockClear();
    refresh.mockRejectedValueOnce(Object.assign(new Error('conflict'), { conflict: true }));
    await expect(observers.get('present').onSnapshot({})).rejects.toThrow('conflict');
    expect(present).not.toHaveBeenCalled();
});

test('a pruned job stops observation and reads back its saved effects', async () => {
    let release;
    refresh.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    native.observeNativeConversationJob('gone');
    observers.get('gone').onStop('missing');
    expect(refresh).toHaveBeenCalledWith('alice');
    expect(native.isObservingConversationJob('gone')).toBe(false);
    release({ conflict: false });
    await tick();
    await tick();
    expect(native.isObservingConversationJob('gone')).toBe(false);
    expect(present).toHaveBeenCalledWith('alice');
});

test('a failed pruned-job refresh can be retried by discovery', async () => {
    refresh.mockRejectedValueOnce(new Error('offline'));
    native.observeNativeConversationJob('gone');
    observers.get('gone').onStop('missing');
    await tick();
    await tick();
    expect(native.isObservingConversationJob('gone')).toBe(false);
    expect(present).not.toHaveBeenCalled();
    list.mockResolvedValueOnce([]);
    refresh.mockResolvedValueOnce({ conflict: false });
    await native.resumeNativeConversationObservation();
    expect(present).toHaveBeenCalledWith('alice');
});

test('late lists and readbacks are not adopted after an account change', async () => {
    list.mockImplementationOnce(async () => {
        account = 'bob';
        return [{ id: 'old', type: 'conversation.reply' }];
    });
    await native.resumeNativeConversationObservation();
    expect(observers.size).toBe(0);
    account = 'alice';
    native.observeNativeConversationJob('old');
    refresh.mockImplementationOnce(async () => { account = 'bob'; return { conflict: false }; });
    await expect(observers.get('old').onSnapshot({})).rejects.toThrow('account_changed');
    expect(repaint).not.toHaveBeenCalled();
    observers.get('old').onStop();
    expect(native.isObservingConversationJob('old')).toBe(false);
});

// A composer send is accepted; the reply job then fails if the server refuses an image. This observer is the only reader of that job, so it
// raises the one notice (D11). Any other failure of a reply asked for here is told below; the jobs that a caller waits for report themselves.
const refusedReply = (extra = {}) => ({ id: 'refused', type: 'conversation.reply', state: 'failed',
    error: { message: 'The image cannot be sent as it is. It stays in the gallery.', code: 'ROLEPLAY_IMAGE_INPUT', status: 409 }, ...extra });

test('a reply job refused for an image raises the one notice with the reason from the job, and no toast', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('refused');
    await observers.get('refused').onSnapshot(refusedReply());
    expect(events()).toHaveLength(1);
    expect(events()[0].detail).toEqual({ message: 'The image cannot be sent as it is. It stays in the gallery.' });
    expect(toastr.error).not.toHaveBeenCalled();
    expect(toastr.warning).not.toHaveBeenCalled();
    // The readback of the saved messages still ran.
    expect(refresh).toHaveBeenCalledWith('alice');
});

test('the notice is raised once for one job, even when its terminal snapshot is read again after a failed readback', async () => {
    native.observeNativeConversationJob('refused');
    const observer = observers.get('refused');
    refresh.mockRejectedValueOnce(Object.assign(new Error('conflict'), { conflict: true }));
    await expect(observer.onSnapshot(refusedReply())).rejects.toThrow('conflict');
    expect(events()).toHaveLength(1);
    refresh.mockResolvedValue({ conflict: false });
    await observer.onSnapshot(refusedReply());
    await observer.onSnapshot(refusedReply());
    expect(events()).toHaveLength(1);
    // Another job that is refused gets its own notice.
    native.observeNativeConversationJob('refused-again');
    await observers.get('refused-again').onSnapshot(refusedReply({ id: 'refused-again' }));
    expect(events()).toHaveLength(2);
});

test('a job error that carries the issue keeps its fields in the notice', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('refused');
    const imageIssue = { reason: 'invalid-policy', index: -1, mediaIndex: -1, actions: ['review', 'display-only', 'caption'] };
    await observers.get('refused').onSnapshot(refusedReply({ error: { message: 'Words.', code: 'ROLEPLAY_IMAGE_INPUT', status: 409, imageIssue } }));
    expect(events().map(event => event.detail)).toEqual([{ ...imageIssue, message: 'Words.' }]);
});

test('a reply job that is still running or completed raises nothing', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('refused');
    const observer = observers.get('refused');
    await observer.onSnapshot(refusedReply({ state: 'running' }));
    await observer.onSnapshot(refusedReply({ state: 'waiting' }));
    await observer.onSnapshot(refusedReply({ state: 'completed' }));
    expect(events()).toHaveLength(0);
});

describe('a reply the person asked for that fails', () => {
    const EMPTY = 'The model sent an empty reply. Try again, or choose another model in Connections.';
    const TOLD = [`Alice could not finish the reply. ${EMPTY}`, 'Reply failed', { escapeHtml: true }];
    const failed = (extra = {}) => refusedReply({ id: 'asked', intent: { target: { avatar: 'alice.png' } },
        error: { message: EMPTY, code: 'CONVERSATION_EMPTY_REPLY', status: 502, speakers: ['Alice'] }, ...extra });
    const silent = () => { for (const method of ['error', 'warning', 'info', 'success']) expect(toastr[method]).not.toHaveBeenCalled(); };
    /** One look at the job by this page. */
    const look = async job => {
        list.mockResolvedValue([job]);
        await native.resumeNativeConversationObservation();
        const observer = observers.get(job.id);
        observers.delete(job.id);
        await observer?.onSnapshot(job);
        observer?.onStop('done');
    };
    let saved;
    let count = 0;
    let id;

    beforeEach(() => {
        saved = new Map();
        // The page remembers what it told for as long as it is open, so each case has its own reply.
        id = `asked-${count += 1}`;
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } });
        refresh.mockResolvedValue({ conflict: false });
    });

    afterEach(() => {
        delete globalThis.localStorage;
        delete globalThis.document;
        translations.clear();
    });

    for (const state of ['failed', 'interrupted', 'conflict']) test(`${state} is told once, however often the job is read again`, async () => {
        awaited.awaitReply(id, 'alice');
        native.observeNativeConversationJob(id);
        refresh.mockRejectedValueOnce(new Error('offline'));
        await expect(observers.get(id).onSnapshot(failed({ id, state }))).rejects.toThrow('offline');
        await observers.get(id).onSnapshot(failed({ id, state }));
        observers.get(id).onStop('done');
        observers.delete(id);
        await look(failed({ id, state }));
        expect(toastr.error.mock.calls).toEqual([TOLD]);
    });

    test('a reply nobody here asked for, a stopped one, a finished one and one with no reason stay quiet', async () => {
        native.observeNativeConversationJob(id);
        await observers.get(id).onSnapshot(failed({ id }));
        for (const [index, extra] of [{ state: 'cancelled' }, { state: 'completed' }, { error: null }].entries()) {
            awaited.awaitReply(`${id}-${index}`, 'alice');
            await look(failed({ id: `${id}-${index}`, ...extra }));
        }
        silent();
        expect([...saved.values()]).toEqual(['[]']);
    });

    test('a failure with its own notice gets only that one', async () => {
        const errors = [{ code: 'GENERATION_BLOCKED', message: 'Blocked.' }, { code: 'ROLEPLAY_IMAGE_INPUT', message: 'Image.' }, { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'Effort.' }];
        for (const [index, error] of errors.entries()) {
            awaited.awaitReply(`${id}-${index}`, 'alice');
            await look(failed({ id: `${id}-${index}`, error }));
        }
        expect(toastr.warning).toHaveBeenCalledTimes(1);
        expect(events()).toHaveLength(1);
        expect(toastr.error.mock.calls).toEqual([['Effort.', 'Reply not sent']]);
        expect([...saved.values()]).toEqual(['[]']);
    });

    test('the notice names who did not reply, and shows only text the server made safe', async () => {
        const words = async (key, extra) => {
            awaited.awaitReply(`${id}-${key}`, 'alice');
            await look(failed({ id: `${id}-${key}`, ...extra }));
            return toastr.error.mock.lastCall[0];
        };
        const raw = { message: 'EACCES: permission denied, open \'/srv/data/settings.json\'', code: 'EACCES' };
        expect(await words('two', { error: { message: 'Overloaded', speakers: ['Bob', 'Cleo'] } })).toBe('Bob, Cleo could not finish the reply. Overloaded');
        expect(await words('dropped', { error: { message: 'terminated', speakers: ['Bob'] } }))
            .toBe('Bob could not finish the reply. The connection to the AI provider failed (\'terminated\'). Neconyan itself is still connected. Wait a moment, then try again.');
        expect(await words('none', { error: { message: '', speakers: ['Bob'] } })).toBe('Bob could not finish the reply. Try again.');
        expect(await words('raw', { error: raw })).toBe('Alice could not finish the reply. Try again.');
        expect(await words('group', { error: raw, intent: { target: { avatar: 'alice.png', groupId: 'club' } } })).toBe('Book club could not finish the reply. Try again.');
        expect(await words('gone', { error: raw, intent: { target: { avatar: 'deleted.png' } } })).toBe('Someone could not finish the reply. Try again.');
    });

    test('a server sentence is translated inside the notice, and a provider\'s own words stay as written', async () => {
        const german = 'Das Modell hat eine leere Antwort gesendet.';
        translations.set(EMPTY, german);
        awaited.awaitReply(id, 'alice');
        await look(failed({ id }));
        awaited.awaitReply(`${id}-provider`, 'alice');
        await look(failed({ id: `${id}-provider`, error: { message: 'Overloaded', speakers: ['Alice'] } }));
        expect(toastr.error.mock.calls.map(([message]) => message)).toEqual([
            `Alice could not finish the reply. ${german}`, 'Alice could not finish the reply. Overloaded']);
    });

    test('a reply that failed while no page was looking is told on the next look, once across tabs', async () => {
        awaited.awaitReply(id, 'alice');
        globalThis.document = { visibilityState: 'hidden' };
        await look(failed({ id }));
        silent();
        globalThis.document = { visibilityState: 'visible' };
        native.observeNativeConversationJob(id);
        // Another tab takes it off the shared list first.
        const pending = new Map(saved);
        saved.set([...saved.keys()][0], '[]');
        await observers.get(id).onSnapshot(failed({ id }));
        silent();
        for (const [key, value] of pending) saved.set(key, value);
        await observers.get(id).onSnapshot(failed({ id }));
        expect(toastr.error.mock.calls).toEqual([TOLD]);
    });

    describe('sent from another tab, or before a reload', () => {
        const KEY = 'neconyan-conversation-awaited-replies:alice';
        beforeEach(() => {
            jest.useFakeTimers();
            saved.set(KEY, JSON.stringify([id]));
        });
        afterEach(() => {
            jest.useRealTimers();
            jest.restoreAllMocks();
        });

        test('the tab that sent it tells at once', async () => {
            awaited.awaitReply(id, 'alice');
            await look(failed({ id }));
            expect(toastr.error.mock.calls).toEqual([TOLD]);
            expect(jest.getTimerCount()).toBe(0);
        });

        for (const [random, wait] of [[0, 1000], [0.5, 2000], [0.9995, 2999]]) test(`a tab that did not send it tells it after ${wait} ms, and holds nothing else up`, async () => {
            jest.spyOn(Math, 'random').mockReturnValue(random);
            await look(failed({ id }));
            expect(refresh).toHaveBeenCalled();
            expect(native.isObservingConversationJob(id)).toBe(false);
            jest.advanceTimersByTime(wait - 1);
            silent();
            expect(saved.get(KEY)).toBe(JSON.stringify([id]));
            jest.advanceTimersByTime(1);
            expect(toastr.error.mock.calls).toEqual([TOLD]);
            expect(saved.get(KEY)).toBe('[]');
        });

        test('it stays silent when another tab told it during the wait', async () => {
            await look(failed({ id }));
            saved.set(KEY, '[]');
            expect(jest.getTimerCount()).toBe(1);
            jest.runAllTimers();
            silent();
        });

        test('a page hidden during the wait stays silent and leaves it for the next look', async () => {
            await look(failed({ id }));
            globalThis.document = { visibilityState: 'hidden' };
            jest.runAllTimers();
            silent();
            expect(saved.get(KEY)).toBe(JSON.stringify([id]));
            globalThis.document = { visibilityState: 'visible' };
            await look(failed({ id }));
            jest.runAllTimers();
            expect(toastr.error.mock.calls).toEqual([TOLD]);
        });

        test('another account during the wait stays silent', async () => {
            await look(failed({ id }));
            account = 'bob';
            jest.runAllTimers();
            silent();
            expect(saved.get(KEY)).toBe(JSON.stringify([id]));
        });

        test('a job observed again during the wait starts no second one', async () => {
            await look(failed({ id }));
            await look(failed({ id }));
            expect(jest.getTimerCount()).toBe(1);
            jest.runAllTimers();
            expect(toastr.error.mock.calls).toEqual([TOLD]);
        });

        test('a quiet ending leaves the list at once', async () => {
            await look(failed({ id, state: 'cancelled' }));
            expect(saved.get(KEY)).toBe('[]');
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    for (const [name, broken] of [
        ['without storage', () => { delete globalThis.localStorage; }],
        ['with storage that is full', () => { globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); }; }],
    ]) test(`${name} the page still tells its own failure once`, async () => {
        awaited.awaitReply('kept-earlier', 'alice');
        broken();
        awaited.awaitReply(id, 'alice');
        for (let index = 0; index < 4; index += 1) await look(failed({ id }));
        expect(toastr.error.mock.calls).toEqual([TOLD]);
    });

    test('a reply that cannot be taken off the list is not told again', async () => {
        awaited.awaitReply(id, 'alice');
        globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
        for (let index = 0; index < 4; index += 1) await look(failed({ id }));
        expect(toastr.error.mock.calls).toEqual([TOLD]);
    });
});

test('the rewrite, selfie, schedule and summary jobs are not reported here, because the call that started them reports them', async () => {
    refresh.mockResolvedValue({ conflict: false });
    for (const type of ['conversation.rewrite', 'conversation.selfie', 'conversation.schedule', 'conversation.summary']) {
        native.observeNativeConversationJob(type);
        await observers.get(type).onSnapshot(refusedReply({ id: type, type }));
    }
    expect(events()).toHaveLength(0);
});

// The notice opens the review for the thread the job was for. The job record names it: the character, group, persona and branch of its
// intent.target, and the branch's createdAt on job.target (the record has no lifetimeSeed). Nothing is read from the page when the job fails.
const jobFor = (target, createdAt, extra = {}) => refusedReply({ intent: { mode: 'send', target }, target: { kind: 'conversation', id: 'thread-key', branchId: target.branchId, createdAt }, ...extra });

test('a refused reply job carries the thread and branch its record names, and the account that watches it', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('refused');
    await observers.get('refused').onSnapshot(jobFor({ avatar: 'a.png', groupId: '', personaId: 'user-default.png', branchId: 'main' }, 111));
    expect(events().map(event => event.detail.origin)).toEqual([{ workspace: 'conversation', account: 'alice', avatar: 'a.png', groupId: '', personaId: 'user-default.png', branchId: 'main', createdAt: '111' }]);
});

test('a group thread keeps its group id, and a job record that names no group is a solo thread', async () => {
    refresh.mockResolvedValue({ conflict: false });
    native.observeNativeConversationJob('refused');
    await observers.get('refused').onSnapshot(jobFor({ avatar: 'a.png', groupId: 'group-7', personaId: 'user-default.png', branchId: 'br_1' }, 222));
    native.observeNativeConversationJob('refused-again');
    await observers.get('refused-again').onSnapshot(jobFor({ avatar: 'b.png', personaId: 'user-default.png', branchId: 'main' }, 333, { id: 'refused-again' }));
    expect(events().map(event => event.detail.origin)).toMatchObject([{ avatar: 'a.png', groupId: 'group-7', branchId: 'br_1' }, { avatar: 'b.png', groupId: '', branchId: 'main' }]);
});

test('the origin is the job\'s own: a job watched under another account carries that account, and a record with no thread carries no origin', async () => {
    refresh.mockResolvedValue({ conflict: false });
    account = 'bob';
    native.observeNativeConversationJob('refused', 'bob');
    await observers.get('refused').onSnapshot(jobFor({ avatar: 'a.png', groupId: '', personaId: 'p.png', branchId: 'main' }, 1));
    native.observeNativeConversationJob('bare', 'bob');
    await observers.get('bare').onSnapshot(refusedReply({ id: 'bare' }));
    expect(events().map(event => event.detail.origin?.account)).toEqual(['bob', undefined]);
    expect(events()[1].detail).not.toHaveProperty('origin');
});

test('a reply refused for its Reasoning Effort says why once', async () => {
    refresh.mockResolvedValue({ conflict: false });
    const message = 'Extra High is not available for this model. Choose Low or High in Reasoning Effort, then try again.';
    native.observeNativeConversationJob('refused-effort');
    const failed = { type: 'conversation.reply', state: 'failed', error: { code: 'UNSUPPORTED_REASONING_EFFORT', message } };
    await observers.get('refused-effort').onSnapshot(failed);
    await observers.get('refused-effort').onSnapshot(failed);
    expect(toastr.error.mock.calls).toEqual([[message, 'Reply not sent']]);
});

test('background work that finished between two looks still says it stepped Reasoning Effort down, once', async () => {
    account = 'step-down';
    refresh.mockResolvedValue({ conflict: false });
    const job = (id, model, state = 'completed') => ({ id, type: 'creator.reply', state, reasoningStepDowns: [{ model, requested: 'xhigh', sent: 'high' }] });
    list.mockResolvedValue([job('old', 'acme/old')]);
    await native.resumeNativeConversationObservation();
    await tick();
    expect(toastr.info).not.toHaveBeenCalled();
    list.mockResolvedValue([job('old', 'acme/old'), job('new', 'acme/new')]);
    await native.resumeNativeConversationObservation();
    await native.resumeNativeConversationObservation();
    await tick();
    expect(toastr.info.mock.calls.map(([text]) => text)).toEqual(['Reasoning Effort Extra High is not available for acme/new, so background work used High instead.']);
});
