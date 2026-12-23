// Cast: keeps the people of a story and their lorebook entries in step.
// The people live in this chat's own metadata. Each of them owns one entry in the story's own
// lorebook, written from `renderCastEntry`, so writing goes through the ordinary lorebook scan.

import { createNewWorldInfo, createWorldInfoEntry, loadWorldInfo, saveWorldInfo, world_names } from '../../../../world-info.js';
import * as api from './api.js';
import { CAST_LIMITS, CAST_MARK, castProblem, entryOwner, newPerson, normaliseCast, normalisePerson, OFF_SWITCHES, PRESENCE_ALWAYS, PRESENCE_MENTIONED, PRESENCE_OFF, renderCastEntry, sameName } from './cast-model.js';
import { clearNotice, showNotice } from './notices.js';
import { assertCurrentSource, captureSource, sourceIsCurrent } from './state-contract.js';

const NOTICE = 'cast';
const listeners = new Set();
let queue = Promise.resolve();

const copy = (value) => (value === undefined ? undefined : structuredClone(value));
const capture = () => captureSource(api.ctx());
const check = (source) => assertCurrentSource(source, api.ctx());

/** Runs `listener` after anyone in the open story changed. */
export function onCastChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** One change at a time, so two quick presses can't each write from the same old copy. */
function serial(work) {
    const result = queue.then(work);
    queue = result.catch(() => { });
    return result;
}

/** Settles once every change asked for so far has been written. */
export const castSettled = () => queue;

export function readCast() {
    return normaliseCast(api.getStudioMeta('cast'));
}

export const findPerson = (id, cast = readCast()) => cast.people.find((person) => person.id === id) ?? null;

async function writeCast(source, cast) {
    check(source);
    const next = { ...cast, version: 1, story: source.locator.chatId };
    if (!next.people.length) await api.setStudioMeta({ cast: null });
    else if (await api.setStudioMeta({ cast: next }) !== true) throw new Error('Open a story first.');
    for (const listener of listeners) {
        try {
            listener();
        } catch (error) {
            console.error('[Neconyan-Story-Mode] A cast listener failed:', error);
        }
    }
}

/* The story's lorebook */

function linkedBook() {
    const name = api.ctx().chatMetadata?.world_info;
    return name && world_names.includes(name) ? name : '';
}

async function ensureBook(source) {
    if (linkedBook()) return linkedBook();
    await api.ctx().executeSlashCommandsWithOptions('/getchatbook');
    check(source);
    const book = linkedBook();
    if (!book) throw new Error('This story\'s lorebook could not be made. Try again.');
    return book;
}

/** Applies `change` to the book and saves it. A save that met a newer copy is tried once more on it. */
async function editBook(source, book, change) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const data = await loadWorldInfo(book);
        check(source);
        if (!data?.entries) throw new Error('This story\'s lorebook could not be opened. Try again.');
        const result = change(data);
        if (result === false) return false;
        const saved = await saveWorldInfo(book, data, true);
        if (saved !== null) return result;
        check(source);
    }
    throw new Error('This story\'s lorebook changed somewhere else. Try again.');
}

function findEntry(data, person) {
    const list = Object.values(data.entries);
    const marked = list.find((entry) => entry?.[CAST_MARK] === person.id);
    if (marked) return marked;
    // An older app may have dropped the mark; the number and the name together still say whose it is.
    const numbered = person.loreUid === null ? null : data.entries[person.loreUid];
    return numbered && !numbered[CAST_MARK] && numbered.comment === person.name ? numbered : null;
}

function addEntry(book, data) {
    const entry = createWorldInfoEntry(book, data);
    if (!entry) throw new Error('The Codex entry could not be added. Try again.');
    return entry;
}

const restoreEntry = (source, book, uid, before) => editBook(source, book, (data) => {
    if (before) data.entries[uid] = before;
    else delete data.entries[uid];
}).catch((error) => console.warn('[Neconyan-Story-Mode] A cast entry could not be put back:', error));

/* Changes to one person */

async function storePerson(source, person, { adoptUid = null } = {}) {
    const cast = readCast();
    const index = cast.people.findIndex((item) => item.id === person.id);
    const people = index < 0 ? [...cast.people, person] : cast.people.map((item) => (item.id === person.id ? person : item));
    // The number the entry will get is part of what is measured, so a cast at its edge fails here.
    const problem = castProblem({ ...cast, people: people.map((item) => (item === person ? { ...item, loreUid: item.loreUid ?? 999999 } : item)), story: source.locator.chatId });
    if (problem) throw new Error(problem);

    const book = await ensureBook(source);
    const wasSent = index >= 0 && cast.people[index].presence !== PRESENCE_OFF;
    const wasOff = index >= 0 && !wasSent;
    let before = null;
    let uid = null;
    await editBook(source, book, (data) => {
        let entry = findEntry(data, person);
        if (!entry && adoptUid !== null) {
            entry = data.entries[adoptUid];
            if (!entry) throw new Error('That Codex entry is gone. Refresh the Codex and try again.');
        }
        before = entry ? copy(entry) : null;
        entry ??= addEntry(book, data);
        uid = entry.uid;
        // Someone coming back from Off is switched on last, once the story itself is saved.
        Object.assign(entry, renderCastEntry(person), wasSent ? {} : OFF_SWITCHES);
    });
    const saved = { ...person, loreUid: uid };
    try {
        await writeCast(source, { ...cast, people: people.map((item) => (item === person ? saved : item)) });
    } catch (error) {
        await restoreEntry(source, book, uid, before);
        throw error;
    }
    if (!wasSent && person.presence !== PRESENCE_OFF) {
        await editBook(source, book, (data) => {
            const entry = findEntry(data, saved);
            if (!entry) return false;
            Object.assign(entry, { disable: false, agentBlacklisted: before?.agentBlacklisted === true && !wasOff });
        });
    }
    return saved;
}

/** Saves a person: a new one without `id`, or the fields given over the person with that `id`. */
export function savePerson(values, { id = '', adoptUid = null } = {}) {
    const source = capture();
    return serial(async () => {
        check(source);
        await settleStory(source);
        const current = id ? findPerson(id) : null;
        if (id && !current) throw new Error('That person is no longer in the cast.');
        if (!id && readCast().people.length >= CAST_LIMITS.people) throw new Error(`A story can hold ${CAST_LIMITS.people} people. Remove someone first.`);
        const person = current ? normalisePerson({ ...current, ...values, id, updatedAt: Date.now() }) : newPerson(values);
        if (!person) throw new Error('Give this person a name first.');
        return storePerson(source, person, { adoptUid });
    });
}

/** Adds copies of people from another story: everyone given, or nobody. */
export function addPeople(list) {
    const source = capture();
    return serial(async () => {
        check(source);
        await settleStory(source);
        const cast = readCast();
        const added = list.map((values) => newPerson({ ...copy(values), updatedAt: Date.now() }));
        if (!added.length || added.includes(null)) throw new Error('Pick someone to copy first.');
        const known = added.find((person) => cast.people.some((item) => sameName(item, person.name)));
        if (known) throw new Error(`${known.name} is already in the cast.`);
        const measured = added.map((person) => ({ ...person, loreUid: 999999 }));
        const problem = castProblem({ ...cast, people: [...cast.people, ...measured], story: source.locator.chatId });
        if (problem) throw new Error(problem);

        const book = await ensureBook(source);
        let saved = [];
        await editBook(source, book, (data) => {
            saved = added.map((person) => ({ ...person, loreUid: Object.assign(addEntry(book, data), renderCastEntry(person), OFF_SWITCHES).uid }));
        });
        const removeEntries = () => editBook(source, book, (data) => {
            for (const person of saved) {
                const entry = findEntry(data, person);
                if (entry) delete data.entries[entry.uid];
            }
        }).catch((error) => console.warn('[Neconyan-Story-Mode] Copied cast entries could not be taken out again:', error));
        try {
            await writeCast(source, { ...cast, people: [...cast.people, ...saved] });
        } catch (error) {
            await removeEntries();
            throw error;
        }
        const on = saved.filter((person) => person.presence !== PRESENCE_OFF);
        if (!on.length) return saved;
        try {
            await editBook(source, book, (data) => {
                for (const person of on) Object.assign(findEntry(data, person) ?? {}, { disable: false, agentBlacklisted: false });
            });
        } catch (error) {
            // A cut-off request (a reload, a lost connection) is no refusal. They are already saved, so they stay, switched off.
            if (error instanceof TypeError) {
                throw new Error('They were copied, but the connection dropped before they were switched on. Open the story again and check who is Off.', { cause: error });
            }
            // They leave the story first and the lorebook second, so nobody stays half added.
            await writeCast(source, cast);
            await removeEntries();
            throw error;
        }
        return saved;
    });
}

/** Moves a person between When mentioned, Always and Off. Only the switches of their entry change. */
export function setPresence(id, presence) {
    const source = capture();
    return serial(async () => {
        check(source);
        await settleStory(source);
        const cast = readCast();
        const current = findPerson(id, cast);
        if (!current) throw new Error('That person is no longer in the cast.');
        if (current.presence === presence) return current;
        const person = { ...current, presence, updatedAt: Date.now() };
        const book = linkedBook();
        const switches = (entry) => Object.assign(entry, { constant: presence === PRESENCE_ALWAYS }, presence === PRESENCE_OFF ? OFF_SWITCHES : { disable: false });
        let before = null;
        // Off reaches the lorebook first and On reaches it last, so a half-finished change never sends.
        if (book && presence === PRESENCE_OFF) {
            await editBook(source, book, (data) => {
                const entry = findEntry(data, person);
                if (!entry) return false;
                before = copy(entry);
                switches(entry);
            });
        } else if (current.presence === PRESENCE_OFF) {
            return storePerson(source, person);
        }
        try {
            await writeCast(source, { ...cast, people: cast.people.map((item) => (item.id === id ? person : item)) });
        } catch (error) {
            if (before) await restoreEntry(source, book, before.uid, before);
            throw error;
        }
        if (book && presence !== PRESENCE_OFF) {
            await editBook(source, book, (data) => {
                const entry = findEntry(data, person);
                if (!entry) return false;
                switches(entry);
            });
        }
        return person;
    });
}

/** Removes a person and the lorebook entry they own. */
export function deletePerson(id) {
    const source = capture();
    return serial(async () => {
        check(source);
        await settleStory(source);
        const cast = readCast();
        const person = findPerson(id, cast);
        if (!person) return;
        const book = linkedBook();
        let before = null;
        if (book) {
            await editBook(source, book, (data) => {
                const entry = findEntry(data, person);
                if (!entry) return false;
                before = copy(entry);
                delete data.entries[entry.uid];
            });
        }
        try {
            await writeCast(source, { ...cast, people: cast.people.filter((item) => item.id !== id) });
        } catch (error) {
            if (before) await restoreEntry(source, book, before.uid, before);
            throw error;
        }
    });
}

/* A copied story, and entries changed outside the Cast */

/** Whether the story these entries were written for still exists beside this one. */
async function otherStoryExists(source, chatId) {
    const context = api.ctx();
    if (context.standaloneStory) return true;
    if (source.locator.groupId) {
        const group = context.groups?.find((item) => String(item.id) === String(source.locator.groupId));
        return Boolean(group?.chats?.includes(chatId));
    }
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ avatar_url: source.locator.characterAvatar, simple: true }),
        signal: source.signal,
    });
    check(source);
    const chats = response.ok ? await response.json() : null;
    check(source);
    if (!Array.isArray(chats)) throw new Error('This story\'s cast could not be checked. Reload the page and try again.');
    return chats.some((item) => String(item.file_name ?? '').replace(/\.jsonl$/u, '') === chatId);
}

function freeBookName(chatId) {
    const base = `Chat Book ${chatId}`.replace(/[^a-z0-9 -]/giu, '_').replace(/_{2,}/gu, '_').slice(0, 58).trim();
    const taken = new Set(world_names.map((name) => name.toLowerCase()));
    for (let number = 1; ; number++) {
        const name = number === 1 ? base : `${base} ${number}`;
        if (!taken.has(name.toLowerCase())) return name;
    }
}

/**
 * A duplicate or a branch starts out pointing at the first story's lorebook. It gets its own
 * copy, so switching someone Off in one story can't switch them Off, or on, in the other.
 */
async function forkBook(source, cast) {
    const from = linkedBook();
    if (!from) return writeCast(source, cast);
    const original = await loadWorldInfo(from);
    check(source);
    if (!original?.entries) throw new Error('This story\'s lorebook could not be copied. Try again.');
    const name = freeBookName(source.locator.chatId);
    if (!await createNewWorldInfo(name)) throw new Error('This story\'s lorebook could not be copied. Try again.');
    check(source);
    const uids = new Map();
    await editBook(source, name, (data) => {
        data.entries = copy(original.entries);
        for (const entry of Object.values(data.entries)) {
            if (entry[CAST_MARK] && !entryOwner(cast, entry)) delete data.entries[entry.uid];
        }
        for (const person of cast.people) {
            let entry = findEntry(data, person);
            // Off without an entry stays that way: turning them on writes a new one.
            if (!entry && person.presence === PRESENCE_OFF) continue;
            entry ??= addEntry(name, data);
            Object.assign(entry, renderCastEntry(person));
            uids.set(person.id, entry.uid);
        }
    });
    const meta = api.ctx().chatMetadata;
    meta.world_info = name;
    try {
        await writeCast(source, { ...cast, people: cast.people.map((person) => ({ ...person, loreUid: uids.get(person.id) ?? null })) });
    } catch (error) {
        if (meta.world_info === name) meta.world_info = from;
        throw error;
    }
}

/** A duplicated blank story already has its own lorebook, so it only needs to be claimed. */
async function claimBook(source, cast, book) {
    await editBook(source, book, (data) => {
        const strays = Object.keys(data.entries).filter((uid) => data.entries[uid][CAST_MARK] && !entryOwner(cast, data.entries[uid]));
        for (const uid of strays) delete data.entries[uid];
        return strays.length > 0;
    });
    await writeCast(source, cast);
}

/** Makes sure the entries the open story writes to are its own before anything is written. */
async function settleStory(source) {
    const cast = readCast();
    const story = source.locator.chatId;
    if (!cast.people.length || !cast.story || cast.story === story) return;
    const book = linkedBook();
    const own = `Chat Book ${story}`;
    if (api.ctx().standaloneStory && (book === own || book.startsWith(`${own} `))) await claimBook(source, cast, book);
    else if (await otherStoryExists(source, cast.story)) await forkBook(source, cast);
    else await writeCast(source, cast);
}

const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Follows what was done to the entries outside the Cast. The safer of the two answers wins. */
async function followEntries(source) {
    const cast = readCast();
    if (!cast.people.length) return;
    const book = linkedBook();
    const data = book ? await loadWorldInfo(book) : { entries: {} };
    check(source);
    // A lorebook that would not open says nothing about the people in it.
    if (!data?.entries) return;
    const gone = [];
    const off = [];
    const woken = [];
    const exposed = [];
    const people = cast.people.map((person) => {
        const entry = findEntry(data, person);
        if (!entry) {
            if (person.presence !== PRESENCE_OFF) gone.push(person.name);
            return person.presence === PRESENCE_OFF && person.loreUid === null ? person : { ...person, presence: PRESENCE_OFF, loreUid: null };
        }
        if (person.presence === PRESENCE_OFF) {
            if (entry.disable !== true) woken.push(person);
            if (entry.disable !== true || entry.agentBlacklisted !== true) exposed.push(person);
            return person.loreUid === entry.uid ? person : { ...person, loreUid: entry.uid };
        }
        const presence = entry.disable === true ? PRESENCE_OFF : entry.constant === true ? PRESENCE_ALWAYS : PRESENCE_MENTIONED;
        if (presence === PRESENCE_OFF) {
            off.push(person.name);
            exposed.push(person);
        }
        return presence === person.presence && person.loreUid === entry.uid ? person : { ...person, presence, loreUid: entry.uid };
    });
    if (exposed.length) {
        await editBook(source, book, (fresh) => {
            for (const person of exposed) {
                const entry = findEntry(fresh, person);
                if (entry) Object.assign(entry, OFF_SWITCHES);
            }
        });
    }
    if (people.some((person, index) => person !== cast.people[index])) await writeCast(source, { ...cast, people });
    const lines = [];
    if (gone.length) lines.push(gone.length === 1 ? `The Codex entry for ${gone[0]} is gone, so they're Off in the Cast now.` : `The Codex entries for ${listNames(gone)} are gone, so they're Off in the Cast now.`);
    if (off.length) lines.push(`${listNames(off)} ${off.length === 1 ? 'was' : 'were'} switched off in the lorebook, so they're Off in the Cast now.`);
    if (woken.length) lines.push(`${listNames(woken.map((person) => person.name))} ${woken.length === 1 ? 'is' : 'are'} Off in the Cast, so the lorebook entry stays off. Turn them on in the Cast.`);
    if (lines.length) showNotice(NOTICE, { text: lines.join(' '), tone: 'warning', actions: [{ label: 'OK', onClick: () => clearNotice(NOTICE) }] });
}

/** Brings the cast and the lorebook back in step. Runs when a story opens and when a lorebook changes. */
export function reconcileCast() {
    const source = capture();
    return serial(async () => {
        if (!sourceIsCurrent(source, api.ctx()) || !source.locator.chatId) return;
        await settleStory(source);
        await followEntries(source);
    });
}
