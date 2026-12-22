import { describe, expect, test } from '@jest/globals';
import {
    changedPassages, createDraftStore, DRAFT_LIMIT_BYTES, DRAFT_MAX_AGE_MS, draftKey, DraftRefusedError, keyStoreBackend, passageText,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/drafts.js';

const STORY = { account: 'mara', scope: 'standalone', ownerId: '', chatId: 'ms_0123456789abcdef' };

function memoryStorage({ full = false } = {}) {
    const items = new Map();
    return {
        items,
        get length() { return items.size; },
        key: index => [...items.keys()][index] ?? null,
        getItem: key => items.get(key) ?? null,
        setItem(key, value) {
            if (full) throw new Error('QuotaExceededError');
            items.set(key, String(value));
        },
        removeItem: key => items.delete(key),
    };
}

function memoryDatabase({ broken = false } = {}) {
    const records = new Map();
    const run = action => broken ? Promise.reject(new Error('Refused.')) : Promise.resolve().then(action);
    return {
        records,
        get: key => run(() => records.get(key)),
        set: record => run(() => records.set(record.key, structuredClone(record))),
        delete: key => run(() => records.delete(key)),
        all: () => run(() => [...records.values()]),
    };
}

function stores(options = {}) {
    const database = options.database === undefined ? memoryDatabase() : options.database;
    const storage = options.storage === undefined ? memoryStorage() : options.storage;
    const clock = { at: 1000 };
    const drafts = createDraftStore({ database, keyStore: storage ? keyStoreBackend(storage) : null, now: () => clock.at });
    return { database, storage, clock, drafts };
}

describe('local drafts', () => {
    test('a draft belongs to one account, one story and one field', async () => {
        const { drafts } = stores();
        await drafts.put(STORY, 'text', 'The lamp was out.');
        expect((await drafts.get(STORY, 'text')).value).toBe('The lamp was out.');
        for (const other of [
            { ...STORY, account: 'ines' },
            { ...STORY, chatId: 'ms_fedcba9876543210' },
            { ...STORY, scope: 'character' },
            { ...STORY, ownerId: 'nova.png' },
        ]) expect(await drafts.get(other, 'text')).toBeNull();
        expect(await drafts.get(STORY, 'passages')).toBeNull();
        expect(draftKey({ ...STORY, account: 'a","b' }, 'text')).not.toBe(draftKey({ ...STORY, account: 'a', scope: 'b' }, 'text'));
    });

    test('text the app put back is recognised as another story\'s', async () => {
        const { drafts } = stores();
        const other = { ...STORY, chatId: 'ms_fedcba9876543210' };
        await drafts.put(STORY, 'text', 'The lamp was out.');
        expect(await drafts.heldElsewhere(other, 'text', 'The lamp was out.')).toBe(true);
        expect(await drafts.heldElsewhere(other, 'text', 'The lamp was')).toBe(true);
        expect(await drafts.heldElsewhere(other, 'text', 'The lamp was out. More.')).toBe(false);
        expect(await drafts.heldElsewhere(STORY, 'text', 'The lamp was out.')).toBe(false);
        expect(await drafts.heldElsewhere({ ...other, account: 'ines' }, 'text', 'The lamp was out.')).toBe(false);
    });

    test('the key store stands in when the browser database is refused', async () => {
        const { drafts, storage } = stores({ database: memoryDatabase({ broken: true }) });
        await drafts.put(STORY, 'text', 'Still here.');
        expect(storage.items.size).toBe(1);
        expect((await drafts.get(STORY, 'text')).value).toBe('Still here.');
        await drafts.remove(STORY, 'text');
        expect(await drafts.get(STORY, 'text')).toBeNull();
    });

    test('a browser that keeps nothing says so', async () => {
        const full = stores({ database: memoryDatabase({ broken: true }), storage: memoryStorage({ full: true }) });
        await expect(full.drafts.put(STORY, 'text', 'Lost?')).rejects.toBeInstanceOf(DraftRefusedError);
        expect(full.drafts.putNow(STORY, 'text', 'Lost?')).toBe(false);
        const none = stores({ database: null, storage: null });
        await expect(none.drafts.put(STORY, 'text', 'Lost?')).rejects.toBeInstanceOf(DraftRefusedError);
        expect(none.drafts.putNow(STORY, 'text', 'Lost?')).toBe(false);
    });

    test('the size limit counts UTF-8 bytes and never cuts the text', async () => {
        const { drafts, database, storage } = stores();
        const fits = '灯'.repeat(Math.floor((DRAFT_LIMIT_BYTES - 2) / 3));
        await drafts.put(STORY, 'text', fits);
        await expect(drafts.put(STORY, 'text', `${fits}灯`)).rejects.toBeInstanceOf(DraftRefusedError);
        expect(drafts.putNow(STORY, 'text', `${fits}灯`)).toBe(false);
        expect(storage.items.size).toBe(0);
        expect(database.records.size).toBe(1);
        expect((await drafts.get(STORY, 'text')).value).toBe(fits);
    });

    test('the copy written while the page closed wins, until a newer one replaces it', async () => {
        const { drafts, clock, storage } = stores();
        await drafts.put(STORY, 'text', 'one');
        clock.at += 10;
        expect(drafts.putNow(STORY, 'text', 'one two')).toBe(true);
        expect((await drafts.get(STORY, 'text')).value).toBe('one two');
        clock.at += 10;
        await drafts.put(STORY, 'text', 'one two three');
        expect(storage.items.size).toBe(0);
        expect((await drafts.get(STORY, 'text')).value).toBe('one two three');
    });

    test('a removal asked for after a write still wins', async () => {
        const { drafts, database } = stores();
        const writing = drafts.put(STORY, 'text', 'Going.');
        await drafts.remove(STORY, 'text');
        await writing;
        expect(database.records.size).toBe(0);
    });

    test('deleting a story, resetting an account and thirty days each clear only their own', async () => {
        const { drafts, clock, storage } = stores();
        const second = { ...STORY, chatId: 'ms_fedcba9876543210' };
        const other = { ...STORY, account: 'ines' };
        storage.setItem('someone-elses-setting', 'kept');
        for (const scope of [STORY, second, other]) await drafts.put(scope, 'text', scope.chatId);
        await drafts.put(STORY, 'passages', []);
        drafts.putNow(STORY, 'text', 'closing');

        await drafts.removeStory(STORY);
        expect(await drafts.get(STORY, 'text')).toBeNull();
        expect(await drafts.get(STORY, 'passages')).toBeNull();
        expect(await drafts.get(second, 'text')).not.toBeNull();

        await drafts.removeAccount('mara');
        expect(await drafts.get(second, 'text')).toBeNull();
        expect(await drafts.get(other, 'text')).not.toBeNull();

        clock.at += DRAFT_MAX_AGE_MS + 1;
        expect(await drafts.get(other, 'text')).toBeNull();
        await drafts.removeExpired();
        clock.at = 1000;
        expect(await drafts.get(other, 'text')).toBeNull();
        expect(storage.getItem('someone-elses-setting')).toBe('kept');
    });

    test('a damaged copy is ignored', async () => {
        const { drafts, storage } = stores({ database: null });
        storage.setItem(`NeconyanMeownuscript_draft:${draftKey(STORY, 'text')}`, '{"key":');
        expect(await drafts.get(STORY, 'text')).toBeNull();
        await expect(drafts.removeExpired()).resolves.toBeUndefined();
    });
});

describe('passages the server has not confirmed', () => {
    const passage = (mes, is_user = true) => ({ mes, name: 'Mara', is_user });
    const confirmed = [passage('One.'), passage('Two.', false), passage('Three.')].map(passageText);

    test('names an added, a changed and an inserted passage', () => {
        expect(changedPassages(confirmed, [...confirmed, passage('Four.')])).toEqual([{ ...passage('Four.'), index: 3, base: null }]);
        expect(changedPassages(confirmed, [confirmed[0], passage('Two, again.', false), confirmed[2]]))
            .toEqual([{ ...passage('Two, again.', false), index: 1, base: 'Two.' }]);
        expect(changedPassages(confirmed, [confirmed[0], passage('New.'), confirmed[1], confirmed[2]]))
            .toEqual([{ ...passage('New.'), index: 1, base: null }]);
    });

    test('has nothing to keep for an unchanged story, a removal or a blank passage', () => {
        expect(changedPassages(confirmed, confirmed)).toEqual([]);
        expect(changedPassages(confirmed, confirmed.slice(0, 2))).toEqual([]);
        expect(changedPassages(confirmed, [...confirmed, passage('  ')])).toEqual([]);
    });
});
