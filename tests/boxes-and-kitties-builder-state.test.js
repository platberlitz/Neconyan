import { beforeAll, describe, expect, test } from '@jest/globals';

// The Campaign Builder's autosave (plan 1.8 and 3.7): the device copy within 150 ms, the account
// save 500 ms after the last key or 5 s after the first, keepalive when the page goes away, the
// copy offered back after a lost save, revision conflicts, chips, locks and limits.

let state;

beforeAll(async () => {
    state = await import('../public/scripts/boxes-and-kitties/builder/state.js');
});

const ID = 'abcdefghijklmnopqrst';

function clock() {
    let time = 1000;
    let next = 0;
    const queue = new Map();
    const timers = {
        setTimeout(fn, ms = 0) {
            next += 1;
            queue.set(next, { fn, at: time + ms });
            return next;
        },
        clearTimeout(id) {
            queue.delete(id);
        },
    };
    return {
        timers,
        now: () => time,
        pending: () => queue.size,
        async advance(ms) {
            const end = time + ms;
            for (;;) {
                const due = [...queue.entries()].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                queue.delete(due[0]);
                time = due[1].at;
                due[1].fn();
                for (let i = 0; i < 5; i += 1) await Promise.resolve();
            }
            time = end;
            for (let i = 0; i < 5; i += 1) await Promise.resolve();
        },
    };
}

function memoryStorage() {
    const data = new Map();
    return {
        data,
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: key => data.delete(key),
    };
}

function part(value, status = 'empty', locked = false) {
    return { value, status, locked, by: null, at: null, basis: null };
}

function build(extra = {}) {
    return {
        id: ID,
        revision: 3,
        title: 'The Salt Road',
        sealed: false,
        brief: { text: 'Smugglers on a frozen coast', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: {
            premise: part({ title: 'The Salt Road', pitch: '', genre: null, secondaryGenre: null, length: null, recommendedTier: null, intensity: null, setting: '', playerRole: '', objective: '', threat: '', notes: '' }, 'drafted'),
            core: part({ digest: '', places: [], acts: [] }),
            ally: part({ name: '', about: '' }, 'stale'),
            cast: part([], 'empty', true),
        },
        proposals: [],
        setup: { gm: null, persona: { id: null, noteIds: [] }, castFit: {}, lore: { books: [], pathfinder: true }, levels: { enabled: true, startLevel: 1, pace: 'standard' } },
        ...extra,
    };
}

function fakeApi({ save, create } = {}) {
    const calls = [];
    const api = {
        calls,
        async save(id, body) {
            calls.push({ op: 'save', id, body });
            if (save) return save(id, body, calls);
            return { build: { ...build(), revision: body.revision + 1 } };
        },
        async create(body) {
            calls.push({ op: 'create', body });
            if (create) return create(body, calls);
            return { build: { ...build(), id: ID, revision: 1 } };
        },
        keepalive(method, path, body) {
            calls.push({ op: 'keepalive', method, path, body });
            return true;
        },
    };
    return api;
}

function harness(options = {}) {
    const time = clock();
    const storage = options.storage ?? memoryStorage();
    const api = fakeApi(options.api);
    const model = state.createBuildState({ build: options.build ?? build(), api, storage, timers: time.timers, now: time.now });
    return { time, storage, api, model };
}

describe('Campaign Builder autosave', () => {
    test('writes the device copy within 150 ms of a key and before the account save', async () => {
        const { time, storage, api, model } = harness();
        model.editPart('premise', { ...model.value('premise'), pitch: 'A thaw that never comes.' });
        expect(storage.getItem(state.copyKey(ID))).toBeNull();
        await time.advance(149);
        expect(storage.getItem(state.copyKey(ID))).toBeNull();
        await time.advance(1);
        const copy = JSON.parse(storage.getItem(state.copyKey(ID)));
        expect(copy).toMatchObject({ v: 1, id: ID, revision: 3 });
        expect(copy.pending.parts.premise.pitch).toBe('A thaw that never comes.');
        expect(api.calls).toEqual([]);
        expect(model.statusText()).toBe('Saving...');
    });

    test('saves to the account 500 ms after the last key, with only the changed part', async () => {
        const { time, storage, api, model } = harness();
        model.editPart('premise', { ...model.value('premise'), pitch: 'A' });
        await time.advance(300);
        model.editPart('premise', { ...model.value('premise'), pitch: 'Ab' });
        await time.advance(499);
        expect(api.calls).toHaveLength(0);
        await time.advance(1);
        expect(api.calls).toHaveLength(1);
        const body = api.calls[0].body;
        expect(Object.keys(body).sort()).toEqual(['parts', 'revision', 'saveId']);
        // The route takes each changed part whole, as { value }.
        expect(Object.keys(body.parts)).toEqual(['premise']);
        expect(Object.keys(body.parts.premise)).toEqual(['value']);
        expect(body.parts.premise.value.pitch).toBe('Ab');
        expect(body.revision).toBe(3);
        expect(body.saveId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(model.build.revision).toBe(4);
        expect(model.statusText()).toBe('Saved');
        expect(storage.getItem(state.copyKey(ID))).toBeNull();
    });

    test('saves 5 s after the first key even while typing never pauses', async () => {
        const { time, api, model } = harness();
        for (let step = 0; step < 24; step += 1) {
            model.editBrief({ text: `Smugglers ${step}` });
            await time.advance(250);
            if (api.calls.length) break;
        }
        expect(api.calls).toHaveLength(1);
        expect(time.now() - 1000).toBeLessThanOrEqual(state.SAVE_MAX_WAIT_MS + 250);
        expect(time.now() - 1000).toBeGreaterThanOrEqual(state.SAVE_MAX_WAIT_MS);
        expect(api.calls[0].body.brief.text).toMatch(/^Smugglers \d+$/);
    });

    test('typing during a save is kept and sent in the next save', async () => {
        let release;
        const { time, api, model } = harness({ api: { save: (_id, body) => new Promise(resolve => { release = () => resolve({ build: { ...build(), revision: body.revision + 1 } }); }) } });
        model.editBrief({ text: 'one' });
        await time.advance(500);
        expect(api.calls).toHaveLength(1);
        model.editBrief({ text: 'one two' });
        expect(model.brief().text).toBe('one two');
        release();
        await time.advance(0);
        await time.advance(0);
        expect(api.calls).toHaveLength(2);
        expect(api.calls[1].body.brief.text).toBe('one two');
        expect(api.calls[1].body.revision).toBe(4);
        release();
        await time.advance(0);
        expect(model.statusText()).toBe('Saved');
    });

    test('sends what is waiting with keepalive when the page goes away', () => {
        const { storage, api, model } = harness();
        model.editTitle('The Salt Road Retold');
        expect(model.sendOnExit()).toBe(true);
        const sent = api.calls.find(call => call.op === 'keepalive');
        expect(sent).toMatchObject({ method: 'PUT', path: `/builds/${ID}` });
        expect(sent.body).toMatchObject({ revision: 3, title: 'The Salt Road Retold' });
        expect(sent.body.saveId).toMatch(/^[A-Za-z0-9_-]+$/);
        // The device copy is written at once, in case the browser drops the request.
        expect(JSON.parse(storage.getItem(state.copyKey(ID))).pending.title).toBe('The Salt Road Retold');
    });

    test('sends nothing on pagehide when everything is saved', () => {
        const { api, model } = harness();
        expect(model.sendOnExit()).toBe(false);
        expect(api.calls).toEqual([]);
    });

    test('a revision conflict stops autosave, says so and keeps the device copy', async () => {
        const conflict = Object.assign(new Error(state.BUILD_CHANGED), { status: 409, code: 'build_changed' });
        const { time, storage, api, model } = harness({ api: { save: () => Promise.reject(conflict) } });
        model.editBrief({ text: 'Mine, not theirs' });
        await time.advance(500);
        expect(model.conflict).toBe(true);
        expect(model.message).toBe('This build changed on another screen. Reload it and try again.');
        expect(model.statusText()).toBe('Saved on this device only');
        expect(JSON.parse(storage.getItem(state.copyKey(ID))).pending.brief.text).toBe('Mine, not theirs');
        model.editBrief({ text: 'Mine, not theirs, again' });
        await time.advance(6000);
        expect(api.calls).toHaveLength(1);
        expect(model.sendOnExit()).toBe(false);
    });

    test('a dropped connection keeps the copy, says so and tries again with the same save id', async () => {
        let fail = true;
        const { time, storage, api, model } = harness({
            api: {
                save: (_id, body) => (fail ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ build: { ...build(), revision: body.revision + 1 } })),
            },
        });
        model.editBrief({ text: 'Lost on the ferry' });
        await time.advance(500);
        expect(model.statusText()).toBe('Saved on this device only');
        expect(model.message).toBe(state.SAVE_FAILED);
        expect(storage.getItem(state.copyKey(ID))).not.toBeNull();
        fail = false;
        await time.advance(state.SAVE_MAX_WAIT_MS);
        expect(api.calls).toHaveLength(2);
        expect(api.calls[1].body.saveId).toBe(api.calls[0].body.saveId);
        expect(model.statusText()).toBe('Saved');
        expect(storage.getItem(state.copyKey(ID))).toBeNull();
    });

    test('a refused save shows the server reason, such as the 2 MiB limit', async () => {
        const tooLarge = Object.assign(new Error('This build is larger than 2 MiB, the most one build can hold. Shorten or remove a long part, such as a Bible entry, then save again.'), { status: 413, code: 'build_too_large' });
        const { time, model } = harness({ api: { save: () => Promise.reject(tooLarge) } });
        model.editPart('core', { digest: 'x'.repeat(1200), places: [], acts: [] });
        await time.advance(500);
        expect(model.status).toBe('error');
        expect(model.message).toMatch(/larger than 2 MiB/);
        expect(model.statusText()).toBe('Saved on this device only');
    });

    test('refuses to send a brief over 8,000 characters', async () => {
        const { time, api, model } = harness();
        model.editBrief({ text: 'x'.repeat(state.BRIEF_MAX + 1) });
        await time.advance(500);
        expect(api.calls).toEqual([]);
        expect(model.message).toBe('The brief is longer than 8,000 characters. Shorten it, then save again.');
        model.editBrief({ text: 'x'.repeat(state.BRIEF_MAX) });
        await time.advance(500);
        expect(api.calls).toHaveLength(1);
        expect(model.message).toBe('');
    });

    test('a new build reaches the account on its first key: create, then its parts', async () => {
        const fresh = { ...build(), id: null, revision: 0, title: '' };
        const { time, storage, api, model } = harness({ build: fresh });
        expect(model.statusText()).toBe('');
        model.editBrief({ text: 'A lighthouse' });
        model.editPart('premise', { title: 'Lamp' });
        await time.advance(150);
        expect(JSON.parse(storage.getItem(state.copyKey(null))).pending.brief.text).toBe('A lighthouse');
        await time.advance(350);
        expect(api.calls[0]).toMatchObject({ op: 'create', body: { origin: 'mine', brief: { text: 'A lighthouse' } } });
        expect(api.calls[0].body.parts).toBeUndefined();
        await time.advance(0);
        expect(api.calls[1]).toMatchObject({ op: 'save', id: ID, body: { revision: 1 } });
        expect(api.calls[1].body.parts).toEqual({ premise: { value: { title: 'Lamp' } } });
        expect(model.id).toBe(ID);
        expect(storage.getItem(state.copyKey(null))).toBeNull();
    });

    test('flush sends at once and waits for a save already on its way', async () => {
        const { time, api, model } = harness();
        model.editBrief({ text: 'Now' });
        await model.flush();
        expect(api.calls).toHaveLength(1);
        expect(time.pending()).toBeLessThanOrEqual(1);
    });
});

describe('Campaign Builder device copy', () => {
    test('a copy that differs from the account is offered back and restores as pending typing', async () => {
        const storage = memoryStorage();
        storage.setItem(state.copyKey(ID), JSON.stringify({ v: 1, id: ID, revision: 3, at: 1, pending: { brief: { text: 'Unsent words', genres: [], mode: 'auto' } } }));
        const copy = state.readCopy(storage, ID);
        expect(copy.pending.brief.text).toBe('Unsent words');
        expect(state.copyDiffers(copy, build())).toBe(true);
        const { time, api, model } = harness({ storage });
        model.restore(copy);
        expect(model.brief().text).toBe('Unsent words');
        await time.advance(500);
        expect(api.calls[0].body.brief.text).toBe('Unsent words');
    });

    test('a copy the account already holds (a keepalive save landed) does not differ', () => {
        const saved = build();
        const copy = { v: 1, pending: { parts: { premise: { title: 'The Salt Road', pitch: '' } }, title: 'The Salt Road' } };
        expect(state.copyDiffers(copy, saved)).toBe(false);
        expect(state.copyDiffers({ v: 1, pending: { parts: { premise: { title: 'Changed' } } } }, saved)).toBe(true);
    });

    test('a damaged or empty copy reads as none, and refused storage never breaks typing', async () => {
        const storage = memoryStorage();
        storage.setItem(state.copyKey(ID), '{ not json');
        expect(state.readCopy(storage, ID)).toBeNull();
        storage.setItem(state.copyKey(ID), JSON.stringify({ v: 1, pending: {} }));
        expect(state.readCopy(storage, ID)).toBeNull();
        const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
        expect(state.readCopy(refusing, ID)).toBeNull();
        const { time, api, model } = harness({ storage: refusing });
        model.editBrief({ text: 'Still saves' });
        await time.advance(500);
        expect(api.calls).toHaveLength(1);
        expect(model.statusText()).toBe('Saved');
    });
});

describe('Campaign Builder chips, locks and sealed builds', () => {
    test('chips follow the server status until the player types, and a lock wins', () => {
        const { model } = harness();
        expect(model.chip('premise')).toBe('drafted');
        expect(model.chip('ally')).toBe('stale');
        expect(model.chip('core')).toBe('empty');
        expect(model.chip('cast')).toBe('locked');
        model.editPart('core', { digest: 'The lighthouse keeper is the smuggler.', places: [], acts: [] });
        expect(model.chip('core')).toBe('edited');
        model.editPart('core', { digest: '   ', places: ['', ''], acts: [] });
        expect(model.chip('core')).toBe('empty');
        model.editPart('cast', [{ name: 'Mara' }]);
        expect(model.chip('cast')).toBe('locked');
        expect(Object.values(state.CHIP_TEXT)).toEqual(['Empty', 'Drafted', 'Edited by you', 'Locked', 'Needs another look']);
    });

    test('the empty rule matches the server: premise choices alone do not fill a part', () => {
        expect(state.isEmptyValue('premise', { length: 'short', intensity: 'dark', title: '' })).toBe(true);
        expect(state.isEmptyValue('premise', { title: 'x' })).toBe(false);
        expect(state.isEmptyValue('cast', [{ name: '', disposition: 'neutral' }])).toBe(false);
        expect(state.isEmptyValue('opening', { direction: '', pinned: null })).toBe(true);
    });

    test('a sealed build takes the brief and setup but no part or title', async () => {
        const { time, api, model } = harness({ build: build({ sealed: true }) });
        model.editPart('premise', { title: 'Peek' });
        model.editTitle('Peek');
        expect(model.dirty).toBe(false);
        model.editSetup({ gm: 'beau' });
        await time.advance(500);
        expect(Object.keys(api.calls[0].body).sort()).toEqual(['revision', 'saveId', 'setup']);
        expect(api.calls[0].body.setup.gm).toBe('beau');
        expect(api.calls[0].body.setup.levels).toEqual({ enabled: true, startLevel: 1, pace: 'standard' });
    });

    test('a read-only build never saves', async () => {
        const time = clock();
        const api = fakeApi();
        const model = state.createBuildState({ build: build(), api, storage: memoryStorage(), timers: time.timers, now: time.now, readOnly: true });
        model.editBrief({ text: 'no' });
        await time.advance(6000);
        expect(api.calls).toEqual([]);
        expect(model.sendOnExit()).toBe(false);
    });
});

// While a job writes the build (plan 3.7), the screen reads the build after every step and its next
// save carries that revision; a save that still lands stale reads once more and goes again.
describe('Campaign Builder saves while a job writes', () => {
    test('adopting a newer build keeps typing that is still waiting, and an older answer never replaces it', async () => {
        const { time, api, model } = harness({ api: { save: (_id, body) => ({ build: { ...build(), revision: body.revision + 1 } }) } });
        model.editBrief({ text: 'Typed meanwhile' });
        model.adopt(build({ revision: 7, parts: { ...build().parts, core: part({ digest: 'The tide hides a road.', places: [], acts: [] }, 'drafted') } }));
        expect(model.build.revision).toBe(7);
        expect(model.brief().text).toBe('Typed meanwhile');
        expect(model.chip('core')).toBe('drafted');
        model.adopt(build({ revision: 5 }));
        expect(model.build.revision).toBe(7);
        await time.advance(500);
        expect(api.calls[0].body.revision).toBe(7);
        expect(model.build.revision).toBe(8);
    });

    test('a stale save while a job writes reads the build again once and goes again', async () => {
        const conflict = Object.assign(new Error(state.BUILD_CHANGED), { status: 409, code: 'build_changed' });
        let refused = 0;
        let newest = 9;
        const save = (_id, body) => {
            if (body.revision >= newest) return Promise.resolve({ build: { ...build(), revision: body.revision + 1 } });
            refused += 1;
            return Promise.reject(conflict);
        };
        const { time, api, model } = harness({ api: { save } });
        model.recover = async () => build({ revision: 9 });
        model.editBrief({ text: 'Mine' });
        await time.advance(500);
        await time.advance(0);
        expect(refused).toBe(1);
        expect(model.conflict).toBe(false);
        expect(api.calls.map(call => call.body.revision)).toEqual([3, 9]);
        expect(api.calls[1].body.brief.text).toBe('Mine');
        expect(model.statusText()).toBe('Saved');
        // Without a job writing, a stale save is a real conflict again.
        model.recover = null;
        newest = 99;
        model.editBrief({ text: 'Mine again' });
        await time.advance(500);
        expect(refused).toBe(2);
        expect(model.conflict).toBe(true);
        expect(model.message).toBe('This build changed on another screen. Reload it and try again.');
    });

    test('answers are sent over the newest rounds, so a round a job added is kept', async () => {
        const round = id => ({ id, step: 'questions', askedBy: null, greeting: '', voiceFailed: null, questions: [{ id: 'q-1', plain: 'Q?', voiced: null, suggestions: [], answer: '', skipped: false }] });
        const { time, api, model } = harness({ build: build({ interview: { rounds: [round('round-1')], characterChecks: [] } }) });
        model.rebase = (fresh, mine) => ({ ...fresh, rounds: fresh.rounds.map(item => ({ ...item, questions: item.questions.map(question => ({ ...question, answer: mine.rounds.find(own => own.id === item.id)?.questions[0].answer ?? question.answer })) })) });
        const next = JSON.parse(JSON.stringify(model.interview()));
        next.rounds[0].questions[0].answer = 'Yes';
        model.editInterview(next);
        model.adopt(build({ revision: 4, interview: { rounds: [round('round-1'), round('round-2')], characterChecks: [] } }));
        expect(model.interview().rounds.map(item => item.id)).toEqual(['round-1', 'round-2']);
        await time.advance(500);
        expect(api.calls[0].body.interview.rounds.map(item => [item.id, item.questions[0].answer])).toEqual([['round-1', 'Yes'], ['round-2', '']]);
    });
});
