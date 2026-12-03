/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { createCreatorDraft } from '../public/scripts/creator/model.js';

let owner = 'owner';
const saveSettings = jest.fn(async () => true);
const extension_settings = {};
jest.unstable_mockModule('../public/script.js', () => ({ getRequestHeaders: () => ({}), adoptServerSettingsWrite: jest.fn(), saveSettings }));
jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => owner }));
jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ extension_settings }));
const invalidateWorldInfoCache = jest.fn();
const updateWorldInfoList = jest.fn(async () => {});
jest.unstable_mockModule('../public/scripts/world-info.js', () => ({ world_info: {}, invalidateWorldInfoCache, updateWorldInfoList }));
const { CreatorSession } = await import('../public/scripts/creator/session.js');

beforeEach(() => {
    owner = 'owner';
    saveSettings.mockReset().mockResolvedValue(true);
    delete extension_settings.neconyan_creator;
    invalidateWorldInfoCache.mockClear();
    updateWorldInfoList.mockReset().mockResolvedValue(true);
    const storage = new Map();
    globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
});

test.each([true, false])('canonical book readback acknowledges saved work even when list refresh succeeds: %s', async refreshed => {
    const session = pendingSession();
    session.migrateGlobalSettings();
    expect(extension_settings.neconyan_creator).toBeUndefined();
    updateWorldInfoList.mockResolvedValue(refreshed);
    session.draft.books = [{ id: 'book', name: 'City/Places', mode: 'copy', data: { entries: {} }, revision: null }];
    session.request = jest.fn(async route => {
        if (route === 'publish') return { operationId: 'operation', avatar: 'Mira.png', revision: 'committed', books: [{ id: 'book', name: 'CityPlaces', revision: 'saved-book', state: 'done' }] };
        if (route === 'character') return { avatar: 'Mira.png', revision: 'committed', card: session.draft.card, extraBooks: [] };
        if (route === 'book') return { name: 'CityPlaces', revision: 'saved-book', data: { entries: {} } };
        if (route === 'save') return { revision: 'adopted' };
        if (route === 'acknowledge') return { acknowledged: true };
        throw new Error(`Unexpected ${route}`);
    });
    const result = await session.publish();
    expect(result.refreshWarning).toBe(refreshed ? undefined : 'Saved resources retained. Reload the page to refresh the lorebook list.');
    expect(session.request).toHaveBeenCalledWith('book', { name: 'CityPlaces' });
    expect(session.draft.books[0].name).toBe('CityPlaces');
    expect(session.pending).toBeNull();
    expect(invalidateWorldInfoCache).toHaveBeenCalledWith('CityPlaces');
    expect(updateWorldInfoList).toHaveBeenCalledTimes(1);
    expect(session.request.mock.calls.map(([route]) => route).slice(-2)).toEqual(['save', 'acknowledge']);
    expect(extension_settings.neconyan_creator.writing.userInstructions).toBe('Pending draft instructions');
    expect(saveSettings).toHaveBeenCalledWith(0, { returnResult: true });
});

test('explicit recovery adopts the server draft before unlocking local edits', async () => {
    const session = pendingSession();
    const recovered = structuredClone(session.draft);
    recovered.source.avatar = 'AlreadySaved.png';
    recovered.journal = { operationId: 'operation', recovered: true, books: [] };
    session.request = jest.fn(async () => ({ draft: recovered, revision: 'recovered' }));
    await session.recoverPublication();
    expect(session.request).toHaveBeenCalledWith('recover', { id: 'draft', operationId: 'operation', expectedRevision: 'draft-revision', packed: true });
    expect(session.draft.source.avatar).toBe('AlreadySaved.png');
    expect(session.pending).toBeNull();
    expect(session.revision).toBe('recovered');
    expect(extension_settings.neconyan_creator.writing.userInstructions).toBe('Pending draft instructions');
    expect(saveSettings).toHaveBeenCalledWith(0, { returnResult: true });
});

function pendingSession() {
    const session = new CreatorSession();
    session.draft = createCreatorDraft({ id: 'draft', card: { data: { name: 'Mira' } } });
    session.draft.writing = { userInstructions: 'Pending draft instructions' };
    session.revision = 'draft-revision';
    session.pending = { id: 'draft', expectedRevision: 'draft-revision', operationId: 'operation', copy: false };
    return session;
}

test('a later character edit retains the original draft and recoverable receipt', async () => {
    const session = pendingSession();
    const before = structuredClone(session.draft);
    session.request = jest.fn(async route => {
        if (route === 'publish') return { operationId: 'canonical', avatar: 'Mira.png', revision: 'committed', books: [] };
        if (route === 'character') return { avatar: 'Mira.png', revision: 'later', card: { data: { name: 'Someone edited Mira' } } };
        throw new Error(`Unexpected ${route}`);
    });
    await expect(session.publish()).rejects.toThrow('character changed again');
    expect(session.draft).toEqual(before);
    expect(session.pending.operationId).toBe('canonical');
    expect(session.publishing).toBe(false);
});

test('Resume refuses a newer draft revision before adopting the frozen card', async () => {
    const session = pendingSession();
    session.revision = 'edited-on-another-device';
    session.draft.card.data.description = 'Newer edits';
    session.request = jest.fn();
    await expect(session.publish()).rejects.toThrow('Recover for comparison');
    expect(session.draft.card.data.description).toBe('Newer edits');
    expect(session.request).not.toHaveBeenCalled();
});

test('An adoption conflict keeps local content and its receipt intact', async () => {
    const session = pendingSession();
    const before = structuredClone(session.draft);
    session.request = jest.fn(async route => {
        if (route === 'publish') return { operationId: 'operation', avatar: 'Mira.png', revision: 'committed', books: [] };
        if (route === 'character') return { avatar: 'Mira.png', revision: 'committed', card: { ...before.card, data: { ...before.card.data, description: 'Frozen publication' } }, extraBooks: [] };
        if (route === 'save') throw new Error('Draft conflict');
        throw new Error(`Unexpected ${route}`);
    });
    await expect(session.publish()).rejects.toThrow('Draft conflict');
    expect(session.draft).toEqual(before);
    expect(session.pending.operationId).toBe('operation');
});

test('Retrying a lost acknowledgement preserves edits made after adoption', async () => {
    const session = pendingSession();
    session.revision = 'adopted-and-edited';
    session.draft.source = { avatar: 'Mira.png', revision: 'committed' };
    session.draft.journal = { operationId: 'operation', avatar: 'Mira.png', revision: 'committed', state: 'done', books: [] };
    session.draft.card.data.description = 'Newer edits';
    session.request = jest.fn(async route => {
        if (route === 'acknowledge') return { acknowledged: true };
        throw new Error(`Unexpected ${route}`);
    });
    await session.publish();
    expect(session.draft.card.data.description).toBe('Newer edits');
    expect(session.pending).toBeNull();
    expect(session.request).toHaveBeenCalledTimes(1);
    expect(extension_settings.neconyan_creator.writing.userInstructions).toBe('Pending draft instructions');
    expect(saveSettings).toHaveBeenCalledWith(0, { returnResult: true });
});

test('Opening the server version preserves the previous local recovery copy', async () => {
    const session = pendingSession();
    session.draft.card.data.description = 'Unsaved local work';
    session.remember();
    const remote = structuredClone(session.draft);
    remote.card.data.description = 'Server work';
    session.request = jest.fn(async () => ({ draft: remote, revision: 'remote', publication: null }));
    await session.open('draft');
    expect(session.draft.card.data.description).toBe('Server work');
    expect(session.recovery(true).draft.card.data.description).toBe('Unsaved local work');
});

test('Opening a library card resumes its latest draft instead of creating duplicates', async () => {
    const session = new CreatorSession();
    const draft = createCreatorDraft({ id: 'existing', avatar: 'Mira.png', card: { data: { name: 'Mira' } } });
    session.request = jest.fn(async route => {
        if (route === 'list') return { drafts: [{ id: 'existing', avatar: 'Mira.png', updatedAt: '2026-11-03' }] };
        if (route === 'get') return { draft, revision: 'saved', publication: null };
        throw new Error(`Unexpected ${route}`);
    });
    await session.create('Mira.png');
    expect(session.draft.id).toBe('existing');
    expect(session.request.mock.calls.map(([route]) => route)).toEqual(['list', 'get']);
});

test('Edits made during an open request cannot be replaced by its response', async () => {
    const session = pendingSession();
    const remote = structuredClone(session.draft);
    session.request = jest.fn(async () => {
        session.draft = structuredClone(session.draft);
        session.draft.card.data.description = 'Typed while loading';
        return { draft: remote, revision: 'remote', publication: null };
    });
    await expect(session.open('draft')).rejects.toThrow('local draft changed');
    expect(session.draft.card.data.description).toBe('Typed while loading');
});

test('a later book edit cannot attach its revision to the older local book', async () => {
    const session = pendingSession();
    session.draft.books = [{ id: 'book', name: 'City', mode: 'copy', data: { entries: {} }, revision: null }];
    const before = structuredClone(session.draft);
    session.request = jest.fn(async route => {
        if (route === 'publish') return { operationId: 'canonical', avatar: 'Mira.png', revision: 'committed', books: [{ name: 'City', revision: 'saved-book' }] };
        if (route === 'character') return { avatar: 'Mira.png', revision: 'committed', card: before.card };
        if (route === 'book') return { name: 'City', revision: 'later-book', data: { entries: { 0: { content: 'Another edit' } } } };
        throw new Error(`Unexpected ${route}`);
    });
    await expect(session.publish()).rejects.toThrow('City changed again');
    expect(session.draft).toEqual(before);
    expect(session.pending).not.toBeNull();
});

test('only a definite missing receipt unlocks an unsuccessful publication', async () => {
    const session = pendingSession();
    session.request = jest.fn(async route => {
        throw Object.assign(new Error(route), { status: route === 'receipt' ? 503 : 409 });
    });
    await expect(session.publish()).rejects.toThrow('publish');
    expect(session.pending).not.toBeNull();
    session.request = jest.fn(async route => {
        throw Object.assign(new Error(route), { status: route === 'receipt' ? 404 : 409 });
    });
    await expect(session.publish()).rejects.toThrow('publish');
    expect(session.pending).toBeNull();
});

test('opening a character with an unreadable book keeps the previous draft intact', async () => {
    const session = pendingSession();
    session.pending = null;
    const before = structuredClone(session.draft);
    session.request = jest.fn(async route => {
        if (route === 'character') return { card: { data: { name: 'Other', extensions: { world: 'City' } } }, avatar: 'Other.png', revision: 'other' };
        throw Object.assign(new Error('Book unavailable'), { status: 503 });
    });
    await expect(session.create('Other.png')).rejects.toThrow('Book unavailable');
    expect(session.draft).toEqual(before);
    expect(session.revision).toBe('draft-revision');
});

test('global preferences migrate once, survive opening old drafts and save to the account', async () => {
    const session = new CreatorSession();
    const old = createCreatorDraft({ id: 'old' });
    old.writing = { prompts: { grounded: '' }, askQuestionsFirst: false, userInstructions: 'Shared instructions' };
    old.card.data.creator = 'Author';
    session.request = jest.fn(async () => ({ draft: structuredClone(old), revision: 'old-revision' }));
    await session.open('old');
    expect(extension_settings.neconyan_creator.writing.userInstructions).toBe('Shared instructions');
    expect(saveSettings).toHaveBeenCalledWith(0, { returnResult: true });
    session.draft.writing.askQuestionsFirst = true;
    session.draft.card.data.creator = 'New author';
    session.updateGlobalSettings(session.draft);
    session.request = jest.fn(async route => route === 'save' ? { revision: 'saved' } : { draft: structuredClone(old), revision: 'old-revision' });
    await session.create();
    expect(session.draft.card.data.creator).toBe('New author');
    expect(session.draft.writing.askQuestionsFirst).toBe(true);
    expect(session.draft.writing.prompts.grounded).toBe('');
    // Opening the old server copy must not replace the current account preferences.
    session.draft = null;
    globalThis.localStorage.setItem(session.recoveryKey, 'null');
    await session.open('old');
    expect(session.draft.card.data.creator).toBe('New author');
    expect(session.draft.writing.askQuestionsFirst).toBe(true);
});

test('opening a library card keeps its author and never seeds the account Creator name from it', async () => {
    const session = new CreatorSession();
    const library = createCreatorDraft({ id: 'library', avatar: 'Mira.png', card: { data: { name: 'Mira', creator: 'Card author' } } });
    library.writing = { userInstructions: 'Card instructions' };
    session.request = jest.fn(async () => ({ draft: structuredClone(library), revision: 'library-revision' }));
    await session.open('library');
    expect(extension_settings.neconyan_creator).toBeUndefined();
    expect(session.draft.card.data.creator).toBe('Card author');
    session.updateGlobalSettings(createCreatorDraft({ id: 'account', card: { data: { creator: 'Account author' } } }));
    session.draft = null;
    globalThis.localStorage.setItem(session.recoveryKey, 'null');
    await session.open('library');
    expect(session.draft.card.data.creator).toBe('Card author');
    // A writing preference changed on a library card does not share that card's author.
    session.draft.writing.askQuestionsFirst = true;
    session.updateGlobalSettings(session.draft);
    expect(extension_settings.neconyan_creator).toMatchObject({ creator: 'Account author', writing: { askQuestionsFirst: true } });
    // Picking the author on purpose still shares it.
    session.updateGlobalSettings(session.draft, { shareCreator: true });
    expect(extension_settings.neconyan_creator.creator).toBe('Card author');
    const blank = createCreatorDraft({ id: 'blank', avatar: 'Blank.png', card: { data: { name: 'Blank', creator: '' } } });
    session.request = jest.fn(async () => ({ draft: structuredClone(blank), revision: 'blank-revision' }));
    session.draft = null;
    globalThis.localStorage.setItem(session.recoveryKey, 'null');
    await session.open('blank');
    expect(session.draft.card.data.creator).toBe('Card author');
});

test('restored backups use account preferences but pending publications stay frozen', () => {
    const session = new CreatorSession();
    const draft = createCreatorDraft({ id: 'backup' });
    draft.card.data.creator = 'Backup author';
    session.updateGlobalSettings({ ...draft, card: { data: { creator: 'Account author' } } });
    session.restore({ draft, revision: null, pending: null });
    expect(session.draft.card.data.creator).toBe('Account author');
    session.restore({ draft, revision: 'frozen', pending: { operationId: 'pending' } });
    expect(session.draft.card.data.creator).toBe('Backup author');
});

test('failed account settings saves remain retryable and never report draft success', async () => {
    const session = new CreatorSession();
    session.draft = createCreatorDraft({ id: 'save' });
    session.updateGlobalSettings(session.draft);
    session.request = jest.fn(async () => ({ revision: 'saved' }));
    saveSettings.mockResolvedValueOnce(false);
    await expect(session.save()).rejects.toThrow('Catelier settings could not be saved');
    expect(session.request).not.toHaveBeenCalled();
    await session.save();
    expect(saveSettings).toHaveBeenCalledTimes(2);
    expect(session.revision).toBe('saved');
    owner = 'other-account';
    expect(() => session.updateGlobalSettings(session.draft)).toThrow('account changed');
    expect(() => session.applyGlobalSettings()).toThrow('account changed');
});

test.each([
    [413, '<html><body>PayloadTooLargeError: request entity too large</body></html>', 'This request is too large for the server. Make it smaller and try again.', 'PAYLOAD_TOO_LARGE'],
    [502, '<html><body>Bad gateway</body></html>', 'Catelier could not finish this request. The server answered with HTTP 502.', undefined],
    [200, '<!doctype html><title>Login</title>', 'Catelier could not read the server’s answer. Your local draft is still available. Try again.', 'CREATOR_UNREADABLE'],
])('a %s answer that is not JSON becomes a plain error instead of a parse failure', async (status, body, message, code) => {
    const session = new CreatorSession();
    const fetch = jest.fn(async () => new Response(body, { status, headers: { 'Content-Type': 'text/html' } }));
    globalThis.fetch = fetch;
    try {
        const error = await session.request('save', { draft: {} }).catch(caught => caught);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe(message);
        expect(error.code).toBe(code);
        expect(error.status).toBe(status);
    } finally {
        delete globalThis.fetch;
    }
});

test('JSON errors from the server keep their message and code', async () => {
    const session = new CreatorSession();
    globalThis.fetch = jest.fn(async () => Response.json({ error: 'This request is too large for the server. Make it smaller and try again.', code: 'PAYLOAD_TOO_LARGE' }, { status: 413 }));
    try {
        await expect(session.request('save')).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413, message: 'This request is too large for the server. Make it smaller and try again.' });
    } finally {
        delete globalThis.fetch;
    }
});

test('a damaged local recovery copy is reported, does not block opening and can be discarded', async () => {
    const session = new CreatorSession();
    globalThis.localStorage.setItem(session.recoveryKey, '{"draft": {"schema": 1, "id": "broken"');
    expect(session.recovery()).toMatchObject({ damaged: true, previous: false });
    globalThis.localStorage.setItem(`${session.recoveryKey}:previous`, JSON.stringify({ draft: { schema: 99 } }));
    expect(session.recovery(true)).toMatchObject({ damaged: true, previous: true });
    const draft = createCreatorDraft({ id: 'saved', card: { data: { name: 'Mira' } } });
    session.request = jest.fn(async () => ({ draft: structuredClone(draft), revision: 'saved-revision', publication: null }));
    await session.open('saved');
    expect(session.draft.id).toBe('saved');
    session.discardRecovery(true);
    expect(session.recovery(true)).toBeNull();
    expect(session.recovery().draft.id).toBe('saved');
});

test('a damaged local recovery copy can be read exactly as stored without discarding it, and Discard still works', () => {
    const session = new CreatorSession();
    const damaged = '{"draft": {"schema": 1, "id": "broken", "card": {"data": {"name": "Mïra\u00a0\ud83d\udc31';
    globalThis.localStorage.setItem(session.recoveryKey, damaged);
    expect(session.recoveryText()).toBe(damaged);
    expect(session.recoveryText()).toBe(damaged);
    expect(session.recovery()).toMatchObject({ damaged: true, previous: false });
    expect(globalThis.localStorage.getItem(session.recoveryKey)).toBe(damaged);
    expect(session.recoveryText(true)).toBeNull();
    session.discardRecovery();
    expect(session.recoveryText()).toBeNull();
    expect(session.recovery()).toBeNull();
    globalThis.localStorage.getItem = () => { throw new Error('Storage is blocked.'); };
    expect(session.recoveryText()).toBeNull();
    owner = 'someone-else';
    expect(() => session.recoveryText()).toThrow();
});

test('a damaged previous local recovery copy can be read exactly as stored without clearing it, and Clear still works', () => {
    const session = new CreatorSession();
    const current = JSON.stringify({ draft: createCreatorDraft({ id: 'current', card: { data: { name: 'Mira' } } }), revision: null, pending: null });
    const damaged = '{"draft": {"schema": 1, "id": "older", "card": {"data": {"name": "Mïra\u00a0\ud83d\udc31';
    const previousKey = `${session.recoveryKey}:previous`;
    globalThis.localStorage.setItem(session.recoveryKey, current);
    globalThis.localStorage.setItem(previousKey, damaged);
    expect(session.recoveryText(true)).toBe(damaged);
    expect(session.recoveryText(true)).toBe(damaged);
    expect(session.recovery(true)).toMatchObject({ damaged: true, previous: true });
    expect(globalThis.localStorage.getItem(previousKey)).toBe(damaged);
    expect(session.recoveryText()).toBe(current);
    session.discardRecovery(true);
    expect(session.recoveryText(true)).toBeNull();
    expect(session.recovery(true)).toBeNull();
    expect(globalThis.localStorage.getItem(session.recoveryKey)).toBe(current);
    expect(session.recovery()).toMatchObject({ draft: { id: 'current' } });
    globalThis.localStorage.setItem(previousKey, damaged);
    globalThis.localStorage.getItem = () => { throw new Error('Storage is blocked.'); };
    expect(session.recoveryText(true)).toBeNull();
    owner = 'someone-else';
    expect(() => session.recoveryText(true)).toThrow();
});

test('ordinary drafts are saved and kept on the device in the plain format older versions read', async () => {
    const session = new CreatorSession();
    session.draft = createCreatorDraft({ id: 'plain', card: { data: { name: 'Mira' } } });
    session.revision = 'before';
    const sent = [];
    session.request = jest.fn(async (route, body) => { sent.push(body); return { revision: 'after' }; });
    const saving = session.save();
    session.draft.card.data.name = 'Changed after the click';
    await saving;
    expect(sent[0].draft.$creatorPack).toBeUndefined();
    expect(sent[0].draft.card.data.name).toBe('Mira');
    const stored = JSON.parse(globalThis.localStorage.getItem(session.recoveryKey));
    expect(stored.draft.$creatorPack).toBeUndefined();
    expect(stored.draft.card.data.name).toBe('Changed after the click');
});

test('any save restarts the autosave wait, so the next edit does not save at once', async () => {
    const { creatorAutosaveDelay, CREATOR_AUTOSAVE_DELAY } = await import('../public/scripts/creator/autosave.js');
    const session = new CreatorSession();
    session.draft = createCreatorDraft({ id: 'waiting', card: { data: { name: 'Mira' } } });
    session.request = jest.fn(async () => ({ revision: 'after' }));
    // Typing began long ago, then a server request saved the draft directly and cleared the autosave timer.
    session.unsavedSince = Date.now() - 60000;
    await session.save();
    expect(session.unsavedSince).toBeNull();
    const now = Date.now();
    session.unsavedSince ??= now;
    expect(creatorAutosaveDelay(session.unsavedSince, now)).toBe(CREATOR_AUTOSAVE_DELAY);
});

test('local recovery and saves carry the compact draft and open it unchanged', async () => {
    const session = new CreatorSession();
    const entries = Object.fromEntries(Array.from({ length: 1200 }, (_, uid) => [uid, { uid, key: [`key ${uid}`], comment: `Entry ${uid}`, content: `Lore ${uid} `.repeat(240) }]));
    session.draft = createCreatorDraft({ id: 'packed', card: { data: { name: 'Mira' } } });
    session.draft.books.push({ id: 'book', name: 'City', mode: 'linked', data: { entries }, original: structuredClone({ entries }), revision: 'book-revision' });
    session.revision = 'before';
    const sent = [];
    session.request = jest.fn(async (route, body) => { sent.push(body); return { revision: 'after' }; });
    await session.save();
    expect(sent[0].draft.$creatorPack).toBe(1);
    expect(JSON.stringify(sent[0].draft).length).toBeLessThan(JSON.stringify(session.draft).length * 0.7);
    const stored = JSON.parse(globalThis.localStorage.getItem(session.recoveryKey));
    expect(stored.draft.$creatorPack).toBe(1);
    expect(session.recovery().draft).toEqual(session.draft);
    expect(session.revision).toBe('after');
});

test('a save sent as the page closes asks the browser to keep it alive only when the draft fits under the 64 KiB keepalive cap', async () => {
    const sent = [];
    globalThis.fetch = jest.fn(async (url, init) => {
        sent.push(init);
        return Response.json({ owner, revision: `r${sent.length}` });
    });
    try {
        const session = new CreatorSession();
        session.draft = createCreatorDraft({ id: 'closing', card: { data: { name: 'Mira' } } });
        await session.save({ keepalive: true });
        session.draft.card.data.description = 'x'.repeat(70000);
        await session.save({ keepalive: true });
        // Short in characters but over the cap in UTF-8 bytes.
        session.draft.card.data.description = 'é'.repeat(34000);
        await session.save({ keepalive: true });
        session.draft.card.data.description = 'typed normally';
        await session.save();
        expect(sent.map(init => init.keepalive === true)).toEqual([true, false, false, false]);
        // The large drafts still go out at once, whole, in an ordinary request.
        expect(JSON.parse(sent[1].body).draft.card.data.description).toHaveLength(70000);
        expect(session.revision).toBe('r4');
    } finally {
        delete globalThis.fetch;
    }
});

test('a save the page never heard back about keeps its id with the device copy, so recovering builds on it', async () => {
    const sent = [];
    const closing = new CreatorSession();
    closing.draft = createCreatorDraft({ id: 'landed', card: { data: { name: 'Mira' } } });
    closing.revision = 'r0';
    closing.request = jest.fn((route, body) => { sent.push(body); return new Promise(() => {}); });
    void closing.save({ keepalive: true });
    // The device copy is written before the request goes, together with the save's id.
    const kept = JSON.parse(globalThis.localStorage.getItem(closing.recoveryKey));
    expect(kept.draft.card.data.name).toBe('Mira');
    expect(kept.revision).toBe('r0');
    expect(kept.unconfirmed).toHaveLength(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent[0]).toMatchObject({ expectedRevision: 'r0', saveId: kept.unconfirmed[0], unconfirmed: kept.unconfirmed });

    // The page closed before the answer; the next visit recovers the device copy and keeps typing.
    const reopened = new CreatorSession();
    reopened.restore(reopened.recovery());
    reopened.draft.card.data.name = 'Mira Last';
    reopened.request = jest.fn(async (route, body) => { sent.push(body); return { revision: 'r2' }; });
    await reopened.save();
    expect(sent[1].expectedRevision).toBe('r0');
    expect(sent[1].unconfirmed).toEqual([kept.unconfirmed[0], sent[1].saveId]);
    // Once the account answers, the device copy is back to the plain format.
    const settled = JSON.parse(globalThis.localStorage.getItem(reopened.recoveryKey));
    expect(settled).toEqual({ draft: expect.any(Object), revision: 'r2', pending: null });
    expect(reopened.unconfirmed).toEqual([]);
});

test('a failed save keeps its id, and an answer settles every earlier save', async () => {
    const session = new CreatorSession();
    session.draft = createCreatorDraft({ id: 'retry', card: { data: { name: 'Mira' } } });
    session.revision = 'r0';
    const sent = [];
    session.request = jest.fn(async (route, body) => { sent.push(body); throw new Error('offline'); });
    await expect(session.save()).rejects.toThrow('offline');
    expect(JSON.parse(globalThis.localStorage.getItem(session.recoveryKey)).unconfirmed).toEqual([sent[0].saveId]);
    session.request = jest.fn(async (route, body) => { sent.push(body); return { revision: 'r1' }; });
    await session.save();
    expect(sent[1].unconfirmed).toEqual([sent[0].saveId, sent[1].saveId]);
    expect(session.unconfirmed).toEqual([]);
    expect(new Set(sent.map(body => body.saveId)).size).toBe(2);
});
