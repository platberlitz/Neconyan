// A build on the builder screen and its autosave (plan 1.8, 3.7): device copy
// in 150 ms, account 500 ms after the last key or 5 s after the first, changed
// parts only. A refused save keeps the device copy. While a job writes, a save
// refused as stale reads the build again once and goes again (state.recover).

export const DEVICE_COPY_MS = 150;
export const SAVE_DELAY_MS = 500;
export const SAVE_MAX_WAIT_MS = 5000;
export const BRIEF_MAX = 8000;
export const BUILD_CHANGED = 'This build changed on another screen. Reload it and try again.';
export const BRIEF_TOO_LONG = 'The brief is longer than 8,000 characters. Shorten it, then save again.';
export const SAVE_FAILED = 'This build could not be saved to your account. Try again in a moment.';
export const SAVE_TEXT = Object.freeze({ saved: 'Saved', saving: 'Saving...', device: 'Saved on this device only' });
export const CHIP_TEXT = Object.freeze({ empty: 'Empty', drafted: 'Drafted', edited: 'Edited by you', locked: 'Locked', stale: 'Needs another look' });
export const copyKey = id => `neconyan:boxes-and-kitties:build-copy:v1:${id || 'new'}`;

const IGNORED = { premise: ['length', 'recommendedTier', 'intensity', 'secondaryGenre'] };

function blank(value, ignore = []) {
    if (value === null || value === undefined || typeof value !== 'string' && typeof value !== 'object') return true;
    if (typeof value === 'string') return !value.trim();
    if (Array.isArray(value)) return value.every(item => blank(item));
    return Object.keys(value).filter(key => !ignore.includes(key)).every(key => blank(value[key]));
}

/** The server's rule for an empty part. */
export const isEmptyValue = (part, value) => blank(value, IGNORED[part]);

const fields = change => Object.keys(change || {}).filter(key => key !== 'saveId' && (key !== 'parts' || Object.keys(change.parts).length));
const hasAny = change => fields(change).length > 0;

/** Newer changes over older ones, part by part. A merge always drops the save id. */
function merge(older, newer) {
    const out = { ...older, ...newer };
    if (older?.parts || newer?.parts) out.parts = { ...older?.parts, ...newer?.parts };
    delete out.saveId;
    return out;
}

// Blank leaves drop out, so the server's filled-in defaults match what was typed.
function lenient(value) {
    if (value === null || value === undefined || value === '') return undefined;
    if (typeof value !== 'object') return value;
    const entries = Array.isArray(value)
        ? value.map(lenient).filter(item => item !== undefined).map((item, at) => [at, item])
        : Object.keys(value).sort().map(key => [key, lenient(value[key])]).filter(([, item]) => item !== undefined);
    if (!entries.length) return undefined;
    return Array.isArray(value) ? entries.map(([, item]) => item) : Object.fromEntries(entries);
}

// The route takes each part as { value }; pending changes keep the bare value.
const wire = ({ parts, ...rest }) => (parts ? { ...rest, parts: Object.fromEntries(Object.entries(parts).map(([part, value]) => [part, { value }])) } : rest);
const same = (a, b) => JSON.stringify(lenient(a) ?? null) === JSON.stringify(lenient(b) ?? null);
let saves = 0;
const newSaveId = () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${(saves += 1).toString(36)}`;

/** Typing on this device that never reached the account, or null. */
export function readCopy(storage, id) {
    try {
        const copy = JSON.parse(storage?.getItem(copyKey(id)) || 'null');
        return copy?.v === 1 && hasAny(copy.pending) ? copy : null;
    } catch {
        return null;
    }
}

/** True when the copy holds words the account does not (a save sent as the page closed may have landed). */
export function copyDiffers(copy, build) {
    const pending = copy?.pending || {};
    if (['title', 'brief', 'interview', 'setup'].some(key => pending[key] !== undefined && !same(pending[key], build[key]))) return true;
    return Object.entries(pending.parts || {}).some(([part, value]) => !same(value, build.parts?.[part]?.value));
}

function localStore() {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

export function createBuildState({ build, api, storage = localStore(), timers = globalThis, now = () => Date.now(), origin = 'mine', readOnly = false }) {
    let server = build;
    let pending = {};
    let sending = null;
    let firstAt = 0;
    let saveTimer = null;
    let copyTimer = null;
    let inflight = null;
    let conflict = false;
    let status = server.id ? 'saved' : 'idle';
    let message = '';
    let again = false;
    const listeners = new Set();
    const view = () => merge(sending, pending);
    const newer = answer => {
        if (answer?.build) [state.answer, state.names] = [answer, answer.names ?? state.names];
        return answer?.build?.revision >= server.revision ? answer.build : server;
    };
    // Answers ride over the newest rounds (questions.js sets rebase), so a round a job added survives.
    const answers = change => (change?.interview && state.rebase ? { ...change, interview: state.rebase(server.interview, change.interview) } : change);
    const own = (change, key) => Boolean(change) && Object.hasOwn(change, key);
    const notify = () => [...listeners].forEach(listener => listener(state));
    const store = (fn) => {
        try {
            fn();
        } catch { /* Private browsing can refuse storage; the account save still runs. */ }
    };

    function writeCopy() {
        timers.clearTimeout(copyTimer);
        copyTimer = null;
        const { saveId, ...all } = view();
        void saveId;
        store(() => (hasAny(all)
            ? storage?.setItem(copyKey(server.id || server.draft), JSON.stringify({ v: 1, id: server.id, revision: server.revision, at: now(), pending: all }))
            : storage?.removeItem(copyKey(server.id || server.draft))));
    }

    function schedule(delay = null) {
        if (conflict || readOnly) return;
        const at = now();
        firstAt ||= at;
        timers.clearTimeout(saveTimer);
        saveTimer = timers.setTimeout(() => void run(), delay ?? Math.max(0, Math.min(SAVE_DELAY_MS, firstAt + SAVE_MAX_WAIT_MS - at)));
    }

    function createBody(change) {
        const body = { origin, kind: server.kind };
        for (const key of ['title', 'brief', 'setup']) if (change[key] !== undefined) body[key] = change[key];
        return body;
    }

    function fail(error, sent) {
        // The same words may go again under the same id; new words need a new one.
        const retryId = hasAny(pending) ? null : sent.saveId;
        pending = merge(sent, pending);
        if (retryId) pending.saveId = retryId;
        if (error?.code === 'build_changed' && state.recover && !again) {
            again = true;
            void state.recover().then(state.adopt, () => {}).finally(() => schedule(0));
        } else if (error?.code === 'build_changed') {
            conflict = true;
            status = 'conflict';
            message = BUILD_CHANGED;
        } else {
            status = error?.status ? 'error' : 'device';
            message = (error?.status && error.message) || SAVE_FAILED;
            if (!error?.status) schedule(SAVE_MAX_WAIT_MS);
        }
        writeCopy();
    }

    function run() {
        timers.clearTimeout(saveTimer);
        saveTimer = null;
        if (inflight) return inflight;
        if (conflict || readOnly || !hasAny(pending)) return Promise.resolve(false);
        if (String(view().brief?.text ?? '').length > BRIEF_MAX) {
            status = 'error';
            message = BRIEF_TOO_LONG;
            writeCopy();
            notify();
            return Promise.resolve(false);
        }
        const sent = sending = { ...pending, saveId: pending.saveId || newSaveId() };
        pending = {};
        firstAt = 0;
        status = 'saving';
        notify();
        inflight = (async () => {
            try {
                if (server.id) {
                    const { saveId, ...body } = sent;
                    const answer = await api.save(server.id, { revision: server.revision, saveId, ...wire(answers(body)) });
                    server = newer(answer);
                    // A new name changes ids that waiting words may use.
                    if (answer.renamed) pending = state.follow?.(pending, answer.renamed) ?? pending;
                } else {
                    const { draft } = server;
                    server = newer(await api.create(createBody(sent)));
                    store(() => storage?.removeItem(copyKey(draft)));
                    // A new build takes its parts and answers in the save that follows.
                    pending = merge({ ...(sent.parts && { parts: sent.parts }), ...(sent.interview && { interview: sent.interview }) }, pending);
                }
                sending = null;
                again = false;
                if (hasAny(pending)) {
                    writeCopy();
                    schedule(0);
                } else {
                    writeCopy();
                    status = 'saved';
                    message = '';
                }
                return true;
            } catch (error) {
                sending = null;
                fail(error, sent);
                return false;
            } finally {
                inflight = null;
                notify();
            }
        })();
        return inflight;
    }

    function edit(change) {
        if (readOnly) return;
        pending = merge(pending, change);
        copyTimer ||= timers.setTimeout(writeCopy, DEVICE_COPY_MS);
        if (!conflict) {
            schedule();
            status = 'saving';
            message = '';
        }
        notify();
    }

    const state = {
        get build() { return server; },
        get id() { return server.id ?? null; },
        get status() { return status; },
        get message() { return message; },
        get conflict() { return conflict; },
        get readOnly() { return readOnly; },
        get dirty() { return hasAny(view()); },
        statusText: () => (status === 'idle' ? '' : SAVE_TEXT[status] ?? SAVE_TEXT.device),
        value(part) {
            const current = view();
            return own(current.parts, part) ? current.parts[part] : server.parts?.[part]?.value;
        },
        title: () => (own(view(), 'title') ? view().title : server.title || ''),
        brief: () => view().brief ?? server.brief,
        setup: () => view().setup ?? server.setup,
        interview: () => answers(view()).interview ?? server.interview,
        chip(part) {
            const record = server.parts?.[part];
            const current = view();
            if (record?.locked) return 'locked';
            if (own(current.parts, part)) return isEmptyValue(part, current.parts[part]) ? 'empty' : 'edited';
            return record?.status ?? 'empty';
        },
        editPart: (part, value) => server.sealed || edit({ parts: { [part]: value } }),
        editTitle: title => server.sealed || edit({ title }),
        editBrief: patch => edit({ brief: { ...state.brief(), ...patch } }),
        editSetup: patch => edit({ setup: { ...state.setup(), ...patch } }),
        editInterview: next => edit({ interview: next }),
        /** Sends what is waiting now, after any save already on its way. */
        async flush() {
            timers.clearTimeout(saveTimer);
            if (inflight) await inflight;
            return run();
        },
        /** The page is going away: keep the copy and let the browser finish one last save. */
        sendOnExit() {
            writeCopy();
            const { saveId, ...all } = view();
            void saveId;
            if (conflict || readOnly || !hasAny(all)) return false;
            if (!server.id) return api.keepalive('POST', '/builds', createBody(all));
            return api.keepalive('PUT', `/builds/${server.id}`, { revision: server.revision, saveId: newSaveId(), ...wire(answers(all)) });
        },
        /** A newer copy from the account (a job's checkpoint, a suggestion used); typing still waiting stays on top. */
        adopt(fresh, answer) {
            server = newer({ ...answer, build: fresh });
            notify();
        },
        restore: copy => copy?.pending && edit(copy.pending),
        discardCopy: () => store(() => storage?.removeItem(copyKey(server.id || server.draft))),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        dispose() {
            timers.clearTimeout(saveTimer);
            timers.clearTimeout(copyTimer);
            listeners.clear();
        },
    };
    return state;
}
