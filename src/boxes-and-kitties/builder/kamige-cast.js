// The public identities a kamige shares with its writer and with Play. Card text stays in
// gatherMaterial on the server; this selection carries only the ids and names the story uses.
//
// The story names an invited person by an id made from their card's file name, so a different
// card put under that name would take over their bonds, scenes and keepsakes. The build therefore
// remembers who each person was, and every step that reads the cast checks the card against that.

import fs from 'node:fs';
import path from 'node:path';

import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { castGuestIdForAvatar } from '../cast-library.js';
import { cleanField, readCard } from '../gms.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { correctCastItems, getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { CAST_MAX } from '../worldgen/checks.js';
import { resolveAsker } from './ask.js';
import { kamigeSettings } from './kamige-parts.js';
import { NAMED_OWNER } from './notes.js';

/** What a sealed kamige says about an invited person it can no longer name. */
const UNNAMED = { id: null, name: null, role: null };
const GUEST_ID = /c-[0-9a-f]{20}/g;
const PEOPLE_KEPT = 100;
const EARLIER_KEPT = 20;
const CARDS_KEPT = 1000;
const CARD_SETTLED_MS = 20;
/** Names and fingerprints of cards already read, by full path, the longest unused first. Never the picture. */
const cardsRead = new Map();

const roleOf = role => (role === 'starter' ? 'starter' : 'guest');
const stemOf = key => String(key ?? '').replace(/\.png$/i, '');
const spaced = name => String(name ?? '').slice(0, 100).toLowerCase().replace(/\s+/g, ' ').trim();
const lettersOf = name => String(name ?? '').slice(0, 100).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const sameName = (one, other) => lettersOf(one.name) !== '' && lettersOf(one.name) === lettersOf(other.name);

/** One invited person as the story names them. */
export function invitedPerson(item) {
    const avatar = String(item?.avatar ?? item?.key ?? '');
    const name = String(item?.name ?? '').trim();
    if (!avatar || !name) return null;
    return { id: castGuestIdForAvatar(avatar), name, role: roleOf(item.role) };
}

/** The ids of invited people in the story's own words. */
function storyIds(build) {
    const parts = Object.values(build?.parts ?? {}).map(part => part?.value ?? null);
    return new Set(JSON.stringify([parts, build?.brief?.kamige?.bonded ?? []]).match(GUEST_ID) ?? []);
}

/**
 * The people an imported file says its story was written with, who have no card here until they are invited.
 * A card without the story's own id is somebody in it only when its name makes that id. Nobody is guessed.
 * @param {object[]} known the people the build has remembered itself since
 * @returns {{people: object[], waiting: object[], open: Set<string>}} waiting: the cards nobody in the story could be
 *   matched to; open: the ids of those in the story whom the file does not name
 */
function peopleInFile(build, known) {
    const cards = build?.kind === 'kamige' ? (build.setup?.invited ?? []).filter(card => card?.name && card.role !== 'chatroom') : [];
    const imported = build?.kind === 'kamige' && build.origin?.kind === 'import';
    if (!cards.length && !imported) return { people: [], waiting: [], open: new Set() };
    const taken = new Set(known.map(person => person.id));
    const people = cards.filter(card => card.id && !taken.has(card.id));
    const waiting = [];
    const open = storyIds(build);
    for (const { id } of [...known, ...people]) open.delete(id);
    const seen = new Set(known.flatMap(person => [person.cardHash, ...(person.was ?? []).map(entry => entry.cardHash)]));
    const unnamed = cards.filter(card => !card.id && !(card.fingerprint && seen.has(card.fingerprint)));
    for (const card of unnamed) {
        const id = castGuestIdForAvatar(`${card.name}.png`);
        const alone = unnamed.filter(other => sameName(other, card)).length === 1;
        if (alone && open.delete(id)) people.push({ ...card, id });
        else waiting.push(card);
    }
    return {
        people: people.map(({ id, name, role, fingerprint }) => ({
            id, name, role: role === 'main' ? 'starter' : 'guest', key: noFile(id), ...(fingerprint ? { cardHash: fingerprint } : {}), away: 'gone',
        })),
        waiting,
        open,
    };
}

/** The invited people as the build last saved them, for when the selection itself is gone, and those its file came with. */
function remembered(build) {
    const people = savedPeople(build);
    return [...people, ...peopleInFile(build, people).people];
}

function savedPeople(build) {
    return (build?.setup?.castSelection?.people ?? []).flatMap(person => {
        const id = typeof person?.id === 'string' ? person.id : '';
        const name = typeof person?.name === 'string' ? person.name.trim() : '';
        if (!id || !name) return [];
        return [{
            id,
            name,
            role: roleOf(person.role),
            ...(person.key ? { key: person.key } : {}),
            ...(person.cardHash ? { cardHash: person.cardHash } : {}),
            ...(person.was?.length ? { was: person.was } : {}),
            ...(person.away ? { away: person.away } : {}),
        }];
    });
}

/** A selection that is not there is not an error in the build. */
function readSelection(root, id) {
    try {
        return getCastSelection(root, id);
    } catch (error) {
        if (!(error instanceof StoreError) || error.status !== 404) throw error;
        return null;
    }
}

/**
 * The id the story knows a card by. Somebody whose card moved to another file keeps the id they had,
 * and a card later put in their old file gets one of its own.
 */
function idIn(people, key, open = new Set()) {
    const held = people.find(person => person.key === key);
    if (held) return held.id;
    for (let n = 1; ; n++) {
        const id = castGuestIdForAvatar(n === 1 ? key : `${key}/${n}`);
        if (!open.has(id) && !people.some(person => person.id === id && person.key && person.key !== key)) return id;
    }
}

/** The file name kept for somebody whose own file is another person's now. No card is ever there. */
const noFile = id => `${id}.png`;

/** The one person still waiting for a card here whom a keepsake from a file names as its owner. */
function ownerInFile(owner, people) {
    const name = NAMED_OWNER.exec(String(owner ?? ''))?.[1];
    const found = name ? people.filter(person => sameName(person, { name })) : [];
    return found.length === 1 && found[0].key === noFile(found[0].id) ? found[0] : null;
}

/** Every invited person the story itself names. A keepsake names its owner by card, or by name when it came in a file. */
function storyPeople(build, saved) {
    const owners = (build?.parts?.keepsakes?.value ?? []).map(item => item?.owner)
        .map(owner => (/\.png$/i.test(String(owner ?? '')) && !NAMED_OWNER.test(owner) ? idIn(saved, owner) : ownerInFile(owner, saved)?.id));
    return new Set([...storyIds(build), ...owners.filter(Boolean)]);
}

/** The card files a build names outside its cast, with the fingerprint a character check was made on. */
function cardTraces(build, saved) {
    const traces = new Map();
    const note = (key, cardHash = null) => {
        if (!/\.png$/i.test(String(key ?? ''))) return;
        const id = idIn(saved, key);
        traces.set(id, { key, cardHash: cardHash ?? traces.get(id)?.cardHash ?? null });
    };
    for (const item of build?.parts?.keepsakes?.value ?? []) note(item?.owner);
    for (const key of Object.keys(build?.setup?.castFit ?? {})) note(key);
    for (const check of build?.interview?.characterChecks ?? []) if (check?.subject?.kind === 'card') note(check.subject.key, check.subject.cardHash);
    return traces;
}

/**
 * Whether a card is still the person the build remembers: the same card, or an edited one that
 * kept its name. Older builds only kept a picked card's file name, which says less, so there the
 * card's own name has to fit it.
 * @returns {'replaced'|'unsure'|null} what is wrong, or null when it is them
 */
export function cardChanged(person, card) {
    if (person.cardHash && person.cardHash === card.cardHash) return null;
    const was = lettersOf(person.name);
    const is = lettersOf(card.name);
    if (was || is ? was === is : spaced(person.name) === spaced(card.name)) return null;
    if (person.sure || person.name !== stemOf(person.key)) return 'replaced';
    return was && is && (was.includes(is) || is.includes(was)) ? null : 'unsure';
}

/** The people in a selection, each with what the build remembers of them. */
function livePeople(items, saved, build) {
    const before = new Map(saved.map(person => [person.id, person]));
    const named = storyPeople(build, saved);
    const traces = cardTraces(build, saved);
    const { open } = peopleInFile(build, savedPeople(build));
    return items.flatMap(item => {
        const found = invitedPerson(item);
        if (!found) return [];
        const key = item.key;
        // A card in the first file of somebody who has moved on is matched to them like any other new one.
        // A file name says nothing about somebody whom the imported file does not name.
        const live = { ...found, id: idIn(saved, key, open) };
        const prev = before.get(live.id) ?? null;
        // A name that is only the file's name was never read off the card.
        const name = [prev?.name, live.name].find(text => text && text !== stemOf(key)) ?? prev?.name ?? live.name;
        const cardHash = prev?.cardHash ?? traces.get(live.id)?.cardHash ?? null;
        return [{
            id: live.id,
            key,
            name: prev?.cardHash ? prev.name : name,
            // Somebody who had gone missing comes back as who they were; otherwise the player's choice stands.
            role: prev?.away === 'gone' && prev.role === 'starter' ? 'starter' : live.role,
            ...(cardHash ? { cardHash } : {}),
            ...(prev?.was ? { was: prev.was } : {}),
            sure: Boolean(prev?.cardHash),
            // A person the story has never named may be anybody; so may one the player took out
            // and picked again, when nothing but a file name was ever known of them.
            known: Boolean(prev) || named.has(live.id),
            repicked: prev?.away === 'left',
            item,
            prev,
        }];
    });
}

/** Which file this is and when it last changed, or null when it cannot be looked at. */
function markOf(file) {
    try {
        const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
        return { text: [dev, ino, size, mtimeNs, ctimeNs].join(':'), changed: Number(ctimeNs / 1_000_000n) };
    } catch {
        return null;
    }
}

/** The name on a card and its fingerprint, as the frozen cast has them, or why there is none. */
async function cardOf(directories, key) {
    const file = path.resolve(String(directories?.characters ?? ''), String(key ?? ''));
    const mark = markOf(file);
    const known = cardsRead.get(file);
    cardsRead.delete(file);
    if (known && known.mark === mark?.text) {
        cardsRead.set(file, known);
        return { name: known.name, cardHash: known.cardHash };
    }
    try {
        const { fields, cardHash } = await readCard(directories, key);
        const card = { name: cleanField(fields.name, 100) || 'Invited Guest', cardHash };
        // A second change within one tick of the disk's clock would look the same, so a card that
        // has only just changed is read again next time.
        if (mark && markOf(file)?.text === mark.text && Date.now() - mark.changed >= CARD_SETTLED_MS) {
            cardsRead.set(file, { ...card, mark: mark.text });
            if (cardsRead.size > CARDS_KEPT) cardsRead.delete(cardsRead.keys().next().value);
        }
        return card;
    } catch (error) {
        if (!(error instanceof StoreError)) throw error;
        return { reason: error.code === 'no_character' ? 'card' : 'unreadable' };
    }
}

/** One card after another: a long guest list read at once would hold every picture in memory together. */
async function inTurn(people, read) {
    const done = [];
    for (const person of people) done.push(await read(person));
    return done;
}

async function withCard(person, directories) {
    const card = await cardOf(directories, person.key);
    if (card.reason) return { ...person, reason: card.reason };
    const changed = person.known ? cardChanged(person, card) : null;
    if (changed && !(changed === 'unsure' && person.repicked)) return { ...person, reason: changed, there: card };
    return { ...person, name: card.name, cardHash: card.cardHash };
}

/** The very card a person had when last saved, or else the latest earlier one that is among these. */
function sameCard(person, cards, except = null) {
    const hashes = [person.cardHash, ...(person.was ?? []).map(entry => entry.cardHash).reverse()];
    const hash = hashes.find(entry => entry && entry !== except && cards.some(card => card.cardHash === entry));
    return hash ? cards.filter(card => card.cardHash === hash) : [];
}

/** The cards that could be this person: the very same card, or else every one with their name. */
function matching(person, cards) {
    const same = sameCard(person, cards);
    return same.length ? same : cards.filter(card => sameName(card, person));
}

/** Whether a changed card is somebody else's in spite of its name: people of one name can have each other's files. */
function traded(person, held, others) {
    if (!person.cardHash || held === person.cardHash) return false;
    return others.some(other => other.id !== person.id && other.cardHash
        && (other.cardHash === held || (other.held === person.cardHash && other.held !== other.cardHash)));
}

/**
 * A card that kept its name is taken for an edited one, unless the cards themselves say otherwise:
 * it is the very card of somebody else, the person's own is in a file invited beside it, or somebody
 * of that name has just been invited too.
 */
function withoutMixUps(live, saved, named) {
    const heldOf = person => (person.reason ? person.there?.cardHash : person.cardHash);
    const files = new Map(live.map(person => [person.id, heldOf(person)]));
    const others = saved.map(person => ({ ...person, held: files.get(person.id) }));
    const strangers = live.filter(person => !person.reason && !named.has(person.id));
    const rivalled = ({ prev, cardHash }) => sameCard(prev, strangers, cardHash).length > 0
        || (cardHash !== prev.cardHash && strangers.some(card => !card.known && sameName(card, prev)));
    return live.map(person => {
        const { prev } = person;
        if (person.reason || !prev?.cardHash) return person;
        const reason = traded(prev, person.cardHash, others) ? 'replaced' : named.has(person.id) && rivalled(person) ? 'several' : null;
        return reason ? { ...person, name: prev.name, cardHash: prev.cardHash, reason, there: { name: person.name, cardHash: person.cardHash } } : person;
    });
}

/**
 * Who no longer has their old file, because it holds somebody else and the player has changed the
 * invitation since: anybody who had been taken out of it, anybody the story does not need, and
 * people whose files were swapped, when each of their cards is certainly in the file of another.
 * @param {boolean} touched whether the invitation changed since the build was last saved
 */
function withoutFile(live, named, touched) {
    const replaced = live.filter(person => person.reason === 'replaced' && person.prev);
    const out = replaced.filter(person => person.prev.away || (touched && !named.has(person.id)));
    if (!touched) return out;
    const cards = [...live.filter(person => !person.known && !person.reason), ...replaced.map(person => ({ ...person.there, key: person.key }))];
    const claims = replaced.filter(person => !out.includes(person)).flatMap(person => {
        const found = matching(person, cards);
        const holder = found.length === 1 ? replaced.find(other => other.key === found[0].key) : null;
        return holder ? [{ person, holder }] : [];
    });
    let swapped = claims.filter(claim => claims.filter(other => other.holder === claim.holder).length === 1);
    for (let before = -1; before !== swapped.length;) {
        before = swapped.length;
        const free = [...out, ...swapped.map(claim => claim.person)];
        swapped = swapped.filter(claim => free.includes(claim.holder));
    }
    return [...out, ...swapped.map(claim => claim.person)];
}

/**
 * Renaming a character, or importing them again, gives their card another file. When the player has
 * taken somebody the story needs out of the invitation, or lost it, their old file keeps its claim
 * only while it holds the very card they had. Otherwise the one invited card with their fingerprint
 * or their name is them, whoever is in the old file.
 * Two that could be are never chosen between, and a namesake beside the original is somebody new.
 * @returns {Promise<{moved: Map<string, object>, lost: Set<string>, unclear: Set<string>}>} the remembered person
 *   each new card file belongs to, the ids of those whose own card is no longer theirs, and the files that could be
 *   somebody's
 */
async function movedPeople(live, saved, named, traces, directories) {
    const here = new Set(live.map(person => person.id));
    const newcomers = live.filter(person => !person.known && !person.reason);
    const strangers = live.filter(person => !person.reason && !named.has(person.id));
    const could = (person, others, except) => {
        const same = sameCard(person, strangers, except);
        return { exact: same.length > 0, found: same.length ? same : others.filter(card => sameName(card, person)) };
    };
    const claims = [];
    const lost = new Set();
    for (const person of saved.filter(entry => !here.has(entry.id) && named.has(entry.id))) {
        const key = person.key ?? traces.get(person.id)?.key;
        if (!key) continue;
        const own = await cardOf(directories, key);
        const changed = own.reason ? null : cardChanged({ ...person, key, sure: Boolean(person.cardHash) }, own);
        const theirs = !own.reason && (person.cardHash ? own.cardHash === person.cardHash : !changed);
        const { exact, found } = could(person, newcomers.some(card => sameName(card, person)) ? newcomers : strangers, own.cardHash);
        if (theirs && !exact) continue;
        // One that was only ever doubtful can still be taken out and invited again as it is, and so can an edited one.
        if (found.length ? changed !== 'unsure' : own.reason === 'card' || changed === 'replaced') lost.add(person.id);
        claims.push(...found.map(card => ({ file: card.key, person: { ...person, key }, exact, only: found.length === 1 })));
    }
    // A new file invited before the old one is taken out waits, and is them once it is.
    for (const person of live.filter(entry => ['card', 'replaced', 'several'].includes(entry.reason) && named.has(entry.id))) {
        const { exact, found } = could(person, newcomers);
        claims.push(...found.map(card => ({ file: card.key, person, exact, only: false })));
    }
    // Somebody's very card is theirs before it is anybody's by name.
    const rivals = claim => claims.filter(other => other !== claim && other.file === claim.file && (other.exact || !claim.exact));
    const certain = claims.filter(claim => claim.only && !rivals(claim).length);
    const moved = new Map(certain.map(({ file, person }) => [file, person]));
    return { moved, lost, unclear: new Set(claims.map(claim => claim.file).filter(file => !moved.has(file))) };
}

/** The build with a moved card's notes, checks and keepsakes under its new file. The answers stay as they were. */
function withMovedCards(build, moved) {
    if (!moved.size) return build;
    const files = new Map([...moved].map(([key, person]) => [person.key, key]));
    const fileOf = key => files.get(key) ?? key;
    // What was noted about the new file while nobody knew whose it was gives way to what is known of them.
    const stays = key => files.has(key) || !moved.has(key);
    const people = remembered(build);
    const waiting = [...people.filter(person => ![...moved.values()].some(other => other.id === person.id)), ...moved.values()];
    const ownerOf = owner => fileOf(ownerInFile(owner, waiting)?.key ?? owner);
    const { keepsakes } = build.parts;
    const { interview, setup } = build;
    return {
        ...build,
        ...(Array.isArray(interview?.characterChecks) ? {
            interview: { ...interview, characterChecks: interview.characterChecks.filter(check => check?.subject?.kind !== 'card' || stays(check.subject.key)).map(check => (check?.subject?.kind === 'card' ? { ...check, subject: { ...check.subject, key: fileOf(check.subject.key) } } : check)) },
        } : {}),
        parts: Array.isArray(keepsakes?.value) ? { ...build.parts, keepsakes: { ...keepsakes, value: keepsakes.value.map(item => ({ ...item, owner: ownerOf(item.owner) })) } } : build.parts,
        setup: { ...setup, ...(setup.castFit ? { castFit: Object.fromEntries(Object.entries(setup.castFit).filter(([key]) => stays(key)).map(([key, note]) => [fileOf(key), note])) } : {}) },
    };
}

/** A person's earlier fingerprints and the one they have now, each with what the player allowed on it. */
function notedCards(build, person) {
    const was = person.was ?? [];
    if (!person.cardHash || was.some(entry => entry.cardHash === person.cardHash)) return was;
    const checks = (build.interview?.characterChecks ?? []).filter(check => check?.decision === 'allow' && check.subject?.kind === 'card'
        && check.subject.key === person.key && check.subject.cardHash === person.cardHash);
    return [...was, { cardHash: person.cardHash, ...(checks.length ? { checks } : {}) }].slice(-EARLIER_KEPT);
}

/** The fingerprints a person had before this card. */
function earlierCards(build, person, cardHash) {
    const was = person.was ?? [];
    const at = was.findIndex(entry => entry.cardHash === cardHash);
    if (at >= 0) return was.slice(0, at);
    return !cardHash || person.cardHash === cardHash ? was : notedCards(build, person);
}

/** What was allowed on a person's very card, once that card is theirs again. Each answer is still held against the card. */
function withEarlierAnswers(build, live) {
    let checks = build.interview?.characterChecks;
    if (!Array.isArray(checks)) return build;
    for (const { key, cardHash, reason, prev } of live) {
        const entry = reason ? null : prev?.was?.find(item => item.cardHash === cardHash);
        for (const check of entry?.checks ?? []) {
            const next = Math.max(0, ...checks.map(item => Number(/^check-(\d+)$/.exec(item?.id)?.[1] ?? 0))) + 1;
            checks = [
                ...checks.filter(item => item?.subject?.kind !== 'card' || item.subject.key !== key || item.trait !== check.trait),
                { ...check, id: `check-${next}`, subject: { ...check.subject, key } },
            ];
        }
    }
    return checks === build.interview.characterChecks ? build : { ...build, interview: { ...build.interview, characterChecks: checks } };
}

/** The invited people, and everybody the story needs who is not among them. */
function readInvited(root, build) {
    const id = build.kind === 'kamige' ? build.setup?.castSelection?.id : null;
    const inFile = peopleInFile(build, savedPeople(build));
    if (!root || (!id && !inFile.people.length && !inFile.open.size)) return { people: [], absent: [], saved: [], named: new Set() };
    const saved = remembered(build);
    const named = storyPeople(build, saved);
    const traces = cardTraces(build, saved);
    const selection = id ? readSelection(root, id) : null;
    const people = selection ? livePeople(selection.items ?? [], saved, build) : [];
    const here = new Set([...people, ...saved].map(person => person.id));
    const nameless = [...named].filter(guest => !here.has(guest)).map(guest => ({ ...UNNAMED, ...traces.get(guest), id: guest, ...(inFile.open.size ? { reason: 'unsaid' } : {}) }));
    if (!selection) {
        // Somebody a file only lists, whom its story never names, is not missed.
        const gone = saved.filter(person => person.away !== 'left' && (named.has(person.id) || person.key !== noFile(person.id)))
            .map(person => ({ ...person, key: person.key ?? traces.get(person.id)?.key }));
        return { people: [], absent: gone.length || nameless.length || !id ? [...gone, ...nameless] : [UNNAMED], saved, named };
    }
    const live = new Set(people.map(person => person.id));
    const missing = saved.filter(person => person.away === 'gone' && named.has(person.id) && !live.has(person.id))
        .map(person => (people.filter(card => !card.known && sameName(card, person)).length > 1 ? { ...person, reason: 'several' } : person));
    return { people, absent: [...missing, ...nameless], saved, named };
}

const publicPerson = ({ id, name, role }) => ({ id, name, role });

function castOf(people, absent) {
    const problems = [...people.filter(person => person.reason), ...absent];
    return {
        invited: [...people, ...absent.filter(person => person.name)].map(publicPerson),
        missing: problems.map(person => ({ ...publicPerson(person), ...(person.reason ? { reason: person.reason } : {}) })),
        problems,
        people,
    };
}

/**
 * The invited cast checked against the cards themselves.
 * @returns {Promise<{invited: object[], missing: object[], problems: object[], people: object[]}>} `problems` and
 *   `people` carry file names and fingerprints, and never leave the server
 */
export async function verifyInvitedCast(root, build, directories = null) {
    const { people, absent, saved, named: needed } = readInvited(root, build);
    if (!directories) return castOf(people, absent);
    // An older build never wrote down a name, but the very card its character check was made on still says it.
    const named = async person => {
        if (person.name || !person.cardHash) return person;
        const card = await cardOf(directories, person.key);
        return card.cardHash === person.cardHash ? { ...person, name: card.name } : person;
    };
    const live = withoutMixUps(await inTurn(people, person => withCard(person, directories)), saved, needed);
    return castOf(live, await whichCards(await inTurn(absent, named), live, directories));
}

/** With `which`, the file of somebody to be invited again, when a namesake is invited and their own card is still there. */
async function whichCards(absent, live, directories) {
    return inTurn(absent, async person => {
        if (person.reason || !person.name || !person.key || !person.cardHash || !live.some(other => sameName(other, person))) return person;
        return (await cardOf(directories, person.key)).cardHash === person.cardHash ? { ...person, which: person.key } : person;
    });
}

/**
 * The people a kamige's file names: everybody invited, and everybody the story still needs or its own file came with.
 * Each has the id the story knows them by, because a name alone cannot tell two people apart.
 */
export async function castForFile(root, build, directories) {
    const { people } = await verifyInvitedCast(root, build, directories);
    const saved = remembered(build);
    const named = storyPeople(build, saved);
    const here = new Set(people.map(person => person.id));
    const all = [...people, ...saved.filter(person => !here.has(person.id) && (named.has(person.id) || person.key === noFile(person.id)))];
    return {
        people: all.map(({ id, key, name, role, cardHash }) => ({
            id, key, name, role: role === 'starter' ? 'main' : 'guest', fingerprint: cardHash ?? null,
            ...(all.some(other => other.id !== id && sameName(other, { name })) ? { owner: noFile(id) } : {}),
        })),
        waiting: peopleInFile(build, savedPeople(build)).waiting,
    };
}

/** The people Play hands to Begin, and whether the story cannot do without them. */
export function castForBegin(build, people) {
    const named = storyPeople(build, remembered(build));
    return people.map(({ id, key, name, role, cardHash }) => ({ id, key, name, role, ...(cardHash ? { cardHash } : {}), needed: named.has(id) }));
}

/** Whether this person is so far only a name in the file a kamige came from. Nobody can invite them without being told that name. */
const onlyNamedInFile = person => Boolean(person.name) && person.key === noFile(person.id);

/**
 * What a screen may see of the people a build is missing. A sealed kamige says that somebody is and never who,
 * except for the people its player has to invite because the file brought no more than their names.
 */
export function publicMissing(build, { missing, problems }) {
    if (!build.sealed) return missing;
    const named = problems.filter(onlyNamedInFile);
    return [...named.map(({ name }) => ({ ...UNNAMED, name })), ...(problems.length > named.length ? [{ ...UNNAMED }] : [])];
}

/** Options shared by the chooser, drafting, exact checks and Play, without a look at the cards themselves. */
export function kamigeCast(root, build, { gm } = {}) {
    const { people, absent } = readInvited(root, build);
    const { invited, missing, problems } = castOf(people, absent);
    return { gm: gm === undefined ? resolveAsker(root, build)?.gm ?? null : gm, invited, missing, problems };
}

/**
 * The build a save keeps, with who was invited, by name, role and card. A person whose card is missing
 * or holds somebody else stays as they were, and so does anybody the story still names. Names and
 * roles put right here are put right in the selection too, so every screen shows the same ones.
 * @param {object|null} earlier the build as it was before this save
 * @param {{copy?: boolean}} [options] copy: the selection is a copy of the earlier one, not a new choice
 */
export async function withInvitedCast(root, build, earlier, directories = null, { copy = false } = {}) {
    const { setup } = build;
    const before = earlier?.setup?.castSelection ?? null;
    // The picker names no selection once nobody is left in it. The people the story needs are still remembered there.
    const emptied = !setup?.castSelection?.id && before?.id && !copy ? readSelection(root, before.id) : null;
    const ref = emptied && !emptied.items?.length ? before : setup?.castSelection;
    if (!ref?.id) return build;
    // The picker keeps one selection for a build and makes another only when that is gone. A new one knows nobody's part.
    const swapped = Boolean(before?.id) && before.id !== ref.id && !copy;
    let saved = remembered(earlier).map(person => (swapped ? { away: 'gone', ...person } : person));
    const selection = readSelection(root, ref.id);
    if (!selection) return { ...build, setup: { ...setup, castSelection: { ...ref, people: saved } } };

    const named = storyPeople(build, saved);
    let source = earlier ?? build;
    const look = async () => {
        const found = livePeople(selection.items ?? [], saved, source);
        return directories ? withoutMixUps(await inTurn(found, person => withCard(person, directories)), saved, named) : found;
    };
    let read = await look();
    const without = new Map(withoutFile(read, named, selection.revision !== before?.revision).map(person => [person.id, person]));
    if (without.size) {
        const emptied = new Map([...without.values()].map(person => [noFile(person.id), { ...person, key: person.prev.key ?? person.key }]));
        build = withMovedCards(build, emptied);
        source = withMovedCards(source, emptied);
        saved = saved.filter(person => !without.has(person.id) || named.has(person.id))
            .map(person => (without.has(person.id) ? { ...person, key: noFile(person.id), away: 'gone' } : person));
        read = await look();
    }
    const { moved, lost, unclear } = directories
        ? await movedPeople(read, saved, named, cardTraces(source, saved), directories)
        : { moved: new Map(), lost: new Set(), unclear: new Set() };
    const live = read.map(person => {
        const was = moved.get(person.key);
        return was ? { ...person, id: was.id, role: was.role === 'starter' ? 'starter' : person.role, prev: was } : person;
    });
    // Cards that could each be the same missing person stay unwritten, so the one the player keeps can still be them.
    const people = live.filter(person => !unclear.has(person.key)).map(person => {
        if (person.reason && person.prev) return { ...person.prev, key: person.key, role: person.role };
        const { id, key, name, role, cardHash, prev } = person;
        const was = prev ? earlierCards(source, prev, cardHash) : [];
        return { id, name, role, key, ...(cardHash && !person.reason ? { cardHash } : {}), ...(was.length ? { was } : {}) };
    });
    const put = live.filter(person => !person.reason && (person.name !== person.item.name || person.role !== person.item.role));
    const settled = put.length ? correctCastItems(root, ref.id, put) : selection;

    const here = new Set(people.map(person => person.id));
    const kept = saved.filter(person => !here.has(person.id) && named.has(person.id))
        .map(person => {
            const was = notedCards(source, person);
            // What was allowed on somebody's card comes back with that very card.
            return { ...person, ...(was.length ? { was } : {}), away: lost.has(person.id) ? 'gone' : person.away ?? 'left' };
        });
    const all = [...people, ...kept];
    if (all.length > PEOPLE_KEPT) all.sort((a, b) => Number(named.has(b.id)) - Number(named.has(a.id)));
    const next = withEarlierAnswers(withMovedCards(build, moved), live);
    return { ...next, setup: { ...next.setup, castSelection: { id: ref.id, revision: settled.revision, manifestHash: settled.manifestHash, people: all.slice(0, PEOPLE_KEPT) } } };
}

/**
 * A restored version whose people are looked for where the build has them now. When a card in a version's file is no
 * longer the one it recorded, and the build knows that person under another file, the present invitation stays: the
 * version's own would invite whoever is in the old file.
 */
export async function withCardsMovedSince(restored, current, directories) {
    const ref = current?.setup?.castSelection;
    if (!ref?.id || !restored.setup?.castSelection?.id) return restored;
    const then = remembered(restored);
    const now = new Map(remembered(current).filter(person => !person.away).map(person => [person.id, person]));
    const moved = new Map();
    let gone = false;
    for (const person of then) {
        const known = now.get(person.id);
        const key = known?.key;
        if (!key || !person.key || !person.cardHash || key === person.key) continue;
        const card = await cardOf(directories, key);
        if (card.reason || (card.cardHash !== person.cardHash && cardChanged({ ...known, sure: true }, card))) continue;
        moved.set(key, person);
        gone ||= (await cardOf(directories, person.key)).cardHash !== person.cardHash;
    }
    if (!gone) return restored;
    const next = withMovedCards(restored, moved);
    const people = [...(ref.people ?? []), ...then.filter(person => !now.has(person.id)).map(person => ({ ...person, away: person.away ?? 'left' }))];
    const once = people.filter((person, at) => people.findLastIndex(other => other.id === person.id) === at);
    return { ...next, setup: { ...next.setup, castSelection: { ...ref, people: once } } };
}

/** What is wrong with an invited person and what puts it right: about one, about several, and when nobody may be named. */
const CAST_WRITE = {
    gone: {
        one: uiText('${0} can no longer be found in your library, so this kamige cannot be written or played until you invite ${1} again on the Brief tab, under Bring along.'),
        many: uiText('These invited characters can no longer be found in your library, so this kamige cannot be written or played until you invite them again on the Brief tab, under Bring along: ${0}.'),
        unnamed: uiText('An invited character can no longer be found in your library, so this kamige cannot be written or played until you invite them again on the Brief tab, under Bring along.'),
    },
    // Older builds kept a card's file without a name.
    file: {
        one: uiText('The character from ${0} can no longer be found in your library, so this kamige cannot be written or played until you invite them again on the Brief tab, under Bring along.'),
        many: uiText('The characters from these files can no longer be found in your library, so this kamige cannot be written or played until you invite them again on the Brief tab, under Bring along: ${0}.'),
    },
    card: {
        one: uiText('${0}\'s card is no longer in your library, so this kamige cannot be written or played until you put it back (${1}), or take it out under Bring along and invite the card with the same name.'),
        many: uiText('The cards of these invited characters are no longer in your library, so this kamige cannot be written or played until you put them back, or take them out under Bring along and invite the cards with the same names: ${0}.'),
        unnamed: uiText('An invited character\'s card is no longer in your library, so this kamige cannot be written or played until you put it back, or take it out under Bring along and invite the card with the same name.'),
    },
    unreadable: {
        one: uiText('${0}\'s card (${1}) cannot be read, so this kamige cannot be written or played until you put a working copy back.'),
        many: uiText('The cards of these invited characters cannot be read, so this kamige cannot be written or played until you put working copies back: ${0}.'),
        unnamed: uiText('An invited character\'s card cannot be read, so this kamige cannot be written or played until you put a working copy back.'),
    },
    replaced: {
        one: uiText('${0}\'s card (${1}) now holds a different character, so this kamige cannot be written or played until you put the original card back, change its name back if you only renamed it, or take it out under Bring along and invite the card with the same name.'),
        many: uiText('The cards of these invited characters now hold different characters, so this kamige cannot be written or played until you put the original cards back, change their names back if you only renamed them, or take them out under Bring along and invite the cards with the same names: ${0}.'),
        unnamed: uiText('An invited character\'s card now holds a different character, so this kamige cannot be written or played until you put the original card back, change its name back if you only renamed it, or take it out under Bring along and invite the card with the same name.'),
    },
    unsure: {
        one: uiText('${0}\'s card (${1}) may not be the character you first invited, so this kamige cannot be written or played until you put the original card back, or take it out under Bring along and invite it again.'),
        many: uiText('The cards of these invited characters may not be the characters you first invited, so this kamige cannot be written or played until you put the original cards back, or take them out under Bring along and invite them again: ${0}.'),
        unnamed: uiText('An invited character\'s card may not be the character you first invited, so this kamige cannot be written or played until you put the original card back, or take it out under Bring along and invite it again.'),
    },
    several: {
        one: uiText('More than one invited card could be ${0}, so this kamige cannot be written or played until you keep only the right one under Bring along.'),
        many: uiText('More than one invited card could be each of these characters, so this kamige cannot be written or played until you keep only the right ones under Bring along: ${0}.'),
        unnamed: uiText('More than one invited card could be an invited character, so this kamige cannot be written or played until you keep only the right one under Bring along.'),
    },
};
const CAST_BEGIN = {
    unreadable: {
        one: uiText('${0}\'s card (${1}) cannot be read, so this kamige cannot begin until you put a working copy back.'),
        many: uiText('The cards of these invited characters cannot be read, so this kamige cannot begin until you put working copies back: ${0}.'),
        unnamed: uiText('An invited character\'s card cannot be read, so this kamige cannot begin until you put a working copy back.'),
    },
    card: {
        one: uiText('${0}\'s card is no longer in your library, so this kamige cannot begin until you put it back (${1}), or take it out under Bring along and invite the card with the same name.'),
        many: uiText('The cards of these invited characters are no longer in your library, so this kamige cannot begin until you put them back, or take them out under Bring along and invite the cards with the same names: ${0}.'),
        unnamed: uiText('An invited character\'s card is no longer in your library, so this kamige cannot begin until you put it back, or take it out under Bring along and invite the card with the same name.'),
    },
    replaced: {
        one: uiText('${0}\'s card (${1}) now holds a different character, so this kamige cannot begin until you put the original card back, change its name back if you only renamed it, or take it out under Bring along and invite the card with the same name.'),
        many: uiText('The cards of these invited characters now hold different characters, so this kamige cannot begin until you put the original cards back, change their names back if you only renamed them, or take them out under Bring along and invite the cards with the same names: ${0}.'),
        unnamed: uiText('An invited character\'s card now holds a different character, so this kamige cannot begin until you put the original card back, change its name back if you only renamed it, or take it out under Bring along and invite the card with the same name.'),
    },
};
const CAST_LEFT = {
    one: uiText('${0} is part of this story but is not in this setup, so the kamige cannot begin.'),
    many: uiText('These characters are part of this story but are not in this setup, so the kamige cannot begin: ${0}.'),
    unnamed: uiText('An invited character is part of this story but is not in this setup, so the kamige cannot begin.'),
};
const CAST_OUT = {
    one: uiText('${0} is part of this story but is no longer invited, so this kamige cannot be played until you invite ${1} again on the Brief tab, under Bring along.'),
    many: uiText('These characters are part of this story but are no longer invited, so this kamige cannot be played until you invite them again on the Brief tab, under Bring along: ${0}.'),
    unnamed: uiText('An invited character is part of this story but is no longer invited, so this kamige cannot be played until you invite them again on the Brief tab, under Bring along.'),
};
const UNCHANGED = uiText('Nothing you have written has been changed.');
const BEGIN_AGAIN = uiText('Then press Begin again.');
const PLAY_AGAIN = uiText('Go back to the build and press Play again to bring them back.');

/** Whole sentences, one to a line, so that a page can translate each of them. */
const castError = sentences => new StoreError(409, 'cast_selection_missing', sentences.join('\n'));

/** One sentence about these people. Without a name in `names` nobody is named. */
function castSentence(texts, names, files = []) {
    if (!names.length) return texts.unnamed;
    if (names.length === 1) return formatLocaleSlots(texts.one, names[0], files[0] ?? names[0]);
    return formatLocaleSlots(texts.many, names.map((name, at) => (files[at] ? `${name} (${files[at]})` : name)).join(', '));
}

/** One sentence about these people, asking for them to be invited again, with the file where a name alone does not say which card. */
function inviteAgain(texts, people) {
    return castSentence(texts, people.map(person => person.name), people.map(({ name, which }) => (which && people.length === 1 ? `${name} (${which})` : which)));
}

/** One sentence for each kind of trouble, with everybody it is about. */
function troubles(problems, sealed, texts) {
    const lost = problems.filter(person => !person.reason);
    const mayName = person => !sealed || onlyNamedInFile(person);
    const named = lost.filter(person => person.name && mayName(person));
    const nameless = lost.filter(person => !named.includes(person));
    const files = sealed ? [] : nameless.map(person => person.key).filter(Boolean);
    // Not everybody may be named here, so it has to be said that these are different people.
    const apart = sealed && new Set(problems.map(person => person.reason ?? (named.includes(person) ? 'named' : ''))).size > 1;
    return [
        ...(apart ? [uiText('More than one invited character needs putting right, and each point here is about a different one.')] : []),
        ...(named.length ? [inviteAgain(texts.gone, named)] : []),
        ...(nameless.length ? [files.length ? castSentence(texts.file, files) : texts.gone.unnamed] : []),
        ...['card', 'unreadable', 'replaced', 'unsure', 'several'].flatMap(reason => {
            const people = problems.filter(person => person.reason === reason);
            if (!people.length) return [];
            const known = people.filter(person => (person.name || person.key) && mayName(person));
            return [castSentence(texts[reason], known.map(person => person.name || person.key), reason === 'several' ? [] : known.map(person => person.key))];
        }),
    ];
}

/** What the writer is told when an invited person can no longer be found, or their card is somebody else's. */
export function castMissingMessage(problems, { sealed = false } = {}) {
    // Older builds never wrote down who was a main character.
    const unsaid = !sealed && problems.some(person => person.id && !person.role && person.reason !== 'unsaid');
    return [
        ...(problems.some(person => person.reason === 'unsaid')
            ? [uiText('The file this kamige came from does not say which of its invited characters is which, so this kamige cannot be written or played. Export it again where it was made, then import the new file.')]
            : []),
        ...troubles(problems, sealed, CAST_WRITE),
        ...(unsaid ? [uiText('This build does not say who was a main character and who a guest, so choose that again too.')] : []),
        UNCHANGED,
    ].join('\n');
}

/** Play's refusal when the story still needs somebody the player has taken out of the invitation, or null when it does not. */
export async function leftOutError(build, invited, directories) {
    const here = new Set(invited.map(person => person.id));
    const saved = remembered(build);
    const named = storyPeople(build, saved);
    const out = saved.filter(person => named.has(person.id) && !here.has(person.id));
    if (!out.length) return null;
    return castError([inviteAgain(CAST_OUT, build.sealed ? [] : await whichCards(out, invited, directories)), UNCHANGED]);
}

/** Play's refusal when more people are invited than a story has room for beside its own, or null when they fit. */
export function crowdedError(build, invited) {
    const { bonds, bonded } = kamigeSettings(build);
    const gm = bonds && bonded.includes(GM_AVATAR_ID);
    const own = (build.parts.cast.value ?? []).length + (gm ? 1 : 0);
    if (own + invited.length <= CAST_MAX) return null;
    if (build.sealed && own > CAST_MAX) return castError([uiText('This sealed kamige has more people than a kamige has room for. Press \'Build it with me\' on its card, take somebody out on the Cast tab of the open copy, then play the copy.')]);
    // Nobody can be told to take the others out when it is the story's own people who fill it.
    if (invited.length <= (gm ? 1 : 2)) {
        return castError([
            build.sealed
                ? uiText('A kamige has room for eight people, and this one already has its own. Take somebody out on the Brief tab, under Bring along, then press Play again.')
                : uiText('A kamige has room for eight people, counting invited characters and a Game Master who is somebody to bond with. Take somebody out on the Cast tab, or on the Brief tab under Bring along, then press Play again.'),
            UNCHANGED,
        ]);
    }
    return castError([
        gm
            ? uiText('A kamige has room for one invited character when your Game Master is somebody to bond with. Take the others out on the Brief tab, under Bring along, then press Play again.')
            : uiText('A kamige has room for two invited characters, main characters and guests together. Take the others out on the Brief tab, under Bring along, then press Play again.'),
        UNCHANGED,
    ]);
}

/** Play's refusal when the people invited in Setup and the kamige's own leave no room, or null when they fit. */
export function crowdedSetupError(build, count) {
    const { bonds, bonded } = kamigeSettings(build);
    const gm = bonds && bonded.includes(GM_AVATAR_ID);
    if ((build.parts.cast.value ?? []).length + (gm ? 1 : 0) + count <= CAST_MAX) return null;
    return castError([gm
        ? uiText('A kamige has room for one invited character when your Game Master is somebody to bond with, counting anybody it brings itself. Take somebody out under Invite characters from your library, then press Play again.')
        : uiText('A kamige has room for two invited characters, counting anybody it brings itself. Take somebody out under Invite characters from your library, then press Play again.')]);
}

/** Begin's refusal when an invited card cannot be read. */
export async function unreadableCastError(expected, items, directories, sealed = false) {
    const people = await inTurn(items, async item => ({ ...(expected.find(person => person.key === item.key) ?? invitedPerson(item)), key: item.key, reason: (await cardOf(directories, item.key)).reason }));
    const problems = people.filter(person => person.reason);
    return castError([...(problems.length ? troubles(problems, sealed, CAST_BEGIN) : [CAST_BEGIN.unreadable.unnamed]), BEGIN_AGAIN]);
}

export function castMissingError(problems, options) {
    return new StoreError(409, 'cast_selection_missing', castMissingMessage(problems, options));
}

/** Begin's refusal when the setup's own list of invited people is gone. */
export function lostCastError() {
    return castError([uiText('This setup no longer has its invited characters, so the kamige cannot begin.'), PLAY_AGAIN]);
}

/** Refusal when the characters the player invited in Setup cannot be found any more. */
export function lostInvitesError() {
    return new StoreError(404, 'unknown_cast_selection', uiText('This setup no longer has the characters you invited. Invite them again, then try again.'));
}

/**
 * The frozen cast a kamige begins with, checked against the people Play handed over: everybody in
 * the setup has to be in it as themselves, and so does everybody the story names.
 * @param {object[]} expected castForBegin's list, kept with the setup
 * @param {{selection: object|null, manifest: object|null, copyId: string|null, sealed: boolean}} setup
 */
export function assertBeginCast(expected, { selection, manifest, copyId = null, sealed = false }) {
    const people = new Map(expected.map(person => [person.id, person]));
    // The story names people by the ids Play gave them, whatever file their card is in now.
    for (const member of manifest?.members ?? []) member.id = idIn(expected, member.key);
    const members = new Map((manifest?.members ?? []).map(member => [member.id, member]));
    const items = (selection?.items ?? []).map(item => ({ ...invitedPerson(item), id: idIn(expected, item.key), key: item.key }));
    const chosen = new Set(items.map(item => item.id));
    const left = expected.filter(person => person.needed && !chosen.has(person.id));
    if (left.length) {
        throw castError([castSentence(CAST_LEFT, sealed ? [] : left.map(person => person.name)), PLAY_AGAIN]);
    }
    const held = expected.map(person => ({ ...person, held: members.get(person.id)?.cardHash }));
    const problems = items.flatMap(item => {
        const person = people.get(item.id);
        const member = members.get(item.id);
        if (!member) return [{ ...item, name: person?.name ?? item.name, reason: 'card' }];
        const changed = person && (cardChanged({ ...person, sure: true }, member) ?? (traded(person, member.cardHash, held) ? 'replaced' : null));
        return changed ? [{ ...person, reason: changed }] : [];
    });
    if (problems.length) {
        throw castError([...troubles(problems, sealed, CAST_BEGIN), BEGIN_AGAIN]);
    }
    // A list made afresh at Setup knows nobody's part in the story; one the player changed there does.
    if (selection && selection.id !== copyId) {
        for (const member of members.values()) if (people.get(member.id)?.role === 'starter') member.role = 'starter';
    }
}

/**
 * The story's own list of people, brought in line with the list the player begins with: whoever was
 * taken out since Play wrote it is gone from it, and the rest have the role chosen for them.
 */
export function followBeginCast(world, expected, manifest) {
    const invited = new Set(expected.map(person => person.id));
    const roles = new Map((manifest?.members ?? []).map(member => [member.id, member.role]));
    world.sealed.cast = world.sealed.cast.filter(person => !invited.has(person.id) || roles.has(person.id))
        .map(person => (invited.has(person.id) ? { ...person, role: roles.get(person.id) } : person));
}
