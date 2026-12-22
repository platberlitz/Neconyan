/**
 * Local copies of writing the server has not confirmed, kept in this browser per account and story.
 * The browser database holds them; the smaller key store stands in when that database is refused,
 * and takes the last write while the page is closing. Nothing here touches a story or a model.
 */
const DB_NAME = 'neconyan-meownuscript';
const STORE = 'drafts';
const PREFIX = 'NeconyanMeownuscript_draft:';
const OPEN_TIMEOUT_MS = 3000;
export const DRAFT_LIMIT_BYTES = 256 * 1024;
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** @typedef {{account: string, scope: string, ownerId?: string|null, chatId: string}} DraftScope */

export class DraftRefusedError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = 'DraftRefusedError';
    }
}

/** @param {DraftScope} scope @param {string} field */
export function draftKey(scope, field) {
    return JSON.stringify([scope.account, scope.scope, scope.ownerId ?? '', scope.chatId, field]);
}

function sameStory(record, scope) {
    return record.account === scope.account && record.scope === scope.scope
        && record.ownerId === (scope.ownerId ?? '') && record.chatId === scope.chatId;
}

function isRecord(value) {
    return Boolean(value) && typeof value.key === 'string' && typeof value.account === 'string' && Number.isFinite(value.at);
}

function openDatabase(factory) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The browser database did not open.')), OPEN_TIMEOUT_MS);
        const settle = finish => value => {
            clearTimeout(timer);
            finish(value);
        };
        const request = factory.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
        request.onsuccess = () => settle(resolve)(request.result);
        request.onerror = () => settle(reject)(request.error);
        request.onblocked = () => settle(reject)(new Error('The browser database is blocked.'));
    });
}

/** The browser database as a small record store. */
export function databaseBackend(factory) {
    let opening = null;
    async function run(mode, action) {
        opening ??= openDatabase(factory);
        let database;
        try {
            database = await opening;
        } catch (error) {
            opening = null;
            throw error;
        }
        database.onversionchange = () => {
            database.close();
            opening = null;
        };
        return new Promise((resolve, reject) => {
            const transaction = database.transaction(STORE, mode);
            const request = action(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
        });
    }
    return {
        get: key => run('readonly', store => store.get(key)),
        set: record => run('readwrite', store => store.put(record)),
        delete: key => run('readwrite', store => store.delete(key)),
        all: () => run('readonly', store => store.getAll()),
    };
}

/** The browser's key store with the same shape, but every call answers at once. */
export function keyStoreBackend(storage) {
    const parse = (text) => {
        try {
            const value = JSON.parse(text);
            return isRecord(value) ? value : undefined;
        } catch {
            return undefined;
        }
    };
    return {
        get: key => parse(storage.getItem(PREFIX + key)),
        set: record => storage.setItem(PREFIX + record.key, JSON.stringify(record)),
        delete: key => storage.removeItem(PREFIX + key),
        all: () => Array.from({ length: storage.length }, (_, index) => storage.key(index))
            .filter(key => key?.startsWith(PREFIX))
            .map(key => parse(storage.getItem(key)))
            .filter(Boolean),
    };
}

/** @param {{database?: object|null, keyStore?: object|null, now?: () => number}} [options] */
export function createDraftStore({ database = null, keyStore = null, now = Date.now } = {}) {
    let queue = Promise.resolve();
    const inOrder = (task) => {
        const result = queue.then(task);
        queue = result.catch(() => {});
        return result;
    };
    const quietly = (task) => {
        try {
            return task();
        } catch {
            return undefined;
        }
    };

    function makeRecord(scope, field, value) {
        const record = { key: draftKey(scope, field), account: scope.account, scope: scope.scope, ownerId: scope.ownerId ?? '', chatId: scope.chatId, field, value, at: now() };
        if (new TextEncoder().encode(JSON.stringify(value)).length > DRAFT_LIMIT_BYTES) {
            throw new DraftRefusedError('This draft is too large for a local copy.');
        }
        return record;
    }

    async function everyRecord() {
        const stored = database ? await database.all().catch(() => []) : [];
        return [...stored.filter(isRecord), ...(quietly(() => keyStore?.all()) ?? [])];
    }

    async function removeWhere(matches) {
        for (const record of await everyRecord()) {
            if (!matches(record)) continue;
            quietly(() => keyStore?.delete(record.key));
            await database?.delete(record.key).catch(() => {});
        }
    }

    return {
        /** Keeps `value`; rejects when this browser holds no copy of it. */
        async put(scope, field, value) {
            const record = makeRecord(scope, field, value);
            return inOrder(async () => {
                if (database) {
                    try {
                        await database.set(record);
                        const spare = quietly(() => keyStore?.get(record.key));
                        if (spare && spare.at <= record.at) quietly(() => keyStore.delete(record.key));
                        return record;
                    } catch (error) {
                        if (!keyStore) throw new DraftRefusedError('This browser refused a local copy.', { cause: error });
                    }
                }
                if (!keyStore) throw new DraftRefusedError('This browser has nowhere to keep a local copy.');
                try {
                    keyStore.set(record);
                } catch (error) {
                    throw new DraftRefusedError('This browser refused a local copy.', { cause: error });
                }
                return record;
            });
        },
        /** For a page that is closing: written before this returns. */
        putNow(scope, field, value) {
            return quietly(() => {
                keyStore?.set(makeRecord(scope, field, value));
                return Boolean(keyStore);
            }) ?? false;
        },
        get(scope, field) {
            const key = draftKey(scope, field);
            return inOrder(async () => {
                const stored = database ? await database.get(key).catch(() => undefined) : undefined;
                const spare = quietly(() => keyStore?.get(key));
                const newest = [stored, spare].filter(isRecord).sort((a, b) => b.at - a.at)[0];
                return newest && now() - newest.at <= DRAFT_MAX_AGE_MS ? newest : null;
            });
        },
        /** Whether another story of this account holds a draft that starts with `text`. */
        heldElsewhere(scope, field, text) {
            return inOrder(async () => (await everyRecord()).some(record => record.account === scope.account && record.field === field
                && !sameStory(record, scope) && typeof record.value === 'string' && record.value.startsWith(text)));
        },
        remove(scope, field) {
            const key = draftKey(scope, field);
            quietly(() => keyStore?.delete(key));
            return inOrder(async () => {
                await database?.delete(key).catch(() => {});
            });
        },
        removeStory: scope => inOrder(() => removeWhere(record => sameStory(record, scope))),
        removeAccount: account => inOrder(() => removeWhere(record => record.account === account)),
        removeExpired: () => inOrder(() => removeWhere(record => now() - record.at > DRAFT_MAX_AGE_MS)),
    };
}

let shared = null;

/** This browser's store. Reading `localStorage` itself can throw when site data is blocked. */
export function draftStore() {
    if (shared) return shared;
    let database = null;
    let keyStore = null;
    try {
        if (globalThis.indexedDB) database = databaseBackend(globalThis.indexedDB);
    } catch {
        // The key store stands in.
    }
    try {
        if (globalThis.localStorage) keyStore = keyStoreBackend(globalThis.localStorage);
    } catch {
        // Every put reports the refusal.
    }
    shared = createDraftStore({ database, keyStore });
    return shared;
}

/** What identifies a passage's writing, small enough to keep for a whole story. */
export function passageText(message) {
    return { mes: String(message?.mes ?? ''), name: String(message?.name ?? ''), is_user: Boolean(message?.is_user) };
}

/**
 * The passages of `attempted` that the server's copy lacks. `base` is the confirmed text a passage
 * replaces, or null when it is new, so it can later be put back in the right place.
 * @param {Array<{mes: string}>} confirmed @param {object[]} attempted
 */
export function changedPassages(confirmed, attempted) {
    const next = attempted.map(passageText);
    const same = (a, b) => a.mes === b.mes && a.is_user === b.is_user;
    let start = 0;
    while (start < confirmed.length && start < next.length && same(confirmed[start], next[start])) start++;
    let end = 0;
    while (end < confirmed.length - start && end < next.length - start
        && same(confirmed[confirmed.length - 1 - end], next[next.length - 1 - end])) end++;
    const replaced = confirmed.slice(start, confirmed.length - end);
    const changed = next.slice(start, next.length - end);
    return changed
        .map((passage, offset) => ({ ...passage, index: start + offset, base: replaced.length === changed.length ? replaced[offset].mes : null }))
        .filter(passage => passage.mes.trim() && passage.mes !== passage.base);
}
