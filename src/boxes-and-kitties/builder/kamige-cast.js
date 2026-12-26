// The public identities a kamige shares with its writer and with Play. Card text stays in
// gatherMaterial on the server; this selection carries only the ids and names the story uses.
//
// The story names an invited person by an id made from their card's file name, so a different
// card put under that name would take over their bonds, scenes and keepsakes. The build therefore
// remembers who each person was, and every step that reads the cast checks the card against that.

import { castGuestIdForAvatar } from '../cast-library.js';
import { cleanField, readCard } from '../gms.js';
import { correctCastItems, getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { resolveAsker } from './ask.js';

/** What a sealed kamige says about an invited person it can no longer name. */
const UNNAMED = { id: null, name: null, role: null };
const GUEST_ID = /c-[0-9a-f]{20}/g;
const PEOPLE_KEPT = 100;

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

/** The invited people as the build last saved them, for when the selection itself is gone. */
function remembered(build) {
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
function idIn(people, key) {
    const own = castGuestIdForAvatar(key);
    const held = people.find(person => person.key === key);
    if (held) return held.id;
    return people.some(person => person.id === own && person.key && person.key !== key) ? castGuestIdForAvatar(`${key}/2`) : own;
}

/** Every invited person the story itself names. A keepsake names its owner by card. */
function storyPeople(build, saved) {
    const parts = Object.values(build?.parts ?? {}).map(part => part?.value ?? null);
    const words = JSON.stringify([parts, build?.brief?.kamige?.bonded ?? []]);
    const owners = (build?.parts?.keepsakes?.value ?? []).map(item => item?.owner).filter(owner => /\.png$/i.test(String(owner ?? '')));
    return new Set([...words.match(GUEST_ID) ?? [], ...owners.map(owner => idIn(saved, owner))]);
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
    // Somebody who moved to another file and was taken out again gives up their old file.
    const keys = new Set(items.map(item => item.key));
    const holders = saved.map(person => (person.key && !keys.has(person.key) ? { ...person, key: undefined } : person));
    const before = new Map(saved.map(person => [person.id, person]));
    const named = storyPeople(build, saved);
    const traces = cardTraces(build, saved);
    return items.flatMap(item => {
        const found = invitedPerson(item);
        if (!found) return [];
        const key = item.key;
        const live = { ...found, id: idIn(holders, key) };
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

/** The name on a card and its fingerprint, as the frozen cast has them, or why there is none. */
async function cardOf(directories, key) {
    try {
        const { fields, cardHash } = await readCard(directories, key);
        return { name: cleanField(fields.name, 100) || 'Invited Guest', cardHash };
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
    if (changed && !(changed === 'unsure' && person.repicked)) return { ...person, reason: changed };
    return { ...person, name: card.name, cardHash: card.cardHash };
}

/**
 * Renaming a character, or importing them again, gives their card another file. When the player has
 * taken somebody the story needs out of the invitation, or lost it, and their own card is gone or
 * holds somebody else, the one newly invited card with their fingerprint or their name is them.
 * Two that could be are never chosen between, and a namesake beside the original is somebody new.
 * @returns {Promise<{moved: Map<string, object>, lost: Set<string>, unclear: Set<string>}>} the remembered person each
 *   new card file belongs to, the ids of those whose own card is no longer theirs, and the files that could be somebody's
 */
async function movedPeople(live, saved, named, traces, directories) {
    const here = new Set(live.map(person => person.id));
    const newcomers = live.filter(person => !person.known && !person.reason);
    const claims = [];
    const lost = new Set();
    for (const person of saved.filter(entry => !here.has(entry.id) && named.has(entry.id))) {
        const key = person.key ?? traces.get(person.id)?.key;
        if (!key) continue;
        const own = await cardOf(directories, key);
        const changed = own.reason ? null : cardChanged({ ...person, key, sure: Boolean(person.cardHash) }, own);
        if (own.reason ? own.reason !== 'card' : !changed) continue;
        // One that was only ever doubtful can still be taken out and invited again as it is.
        if (changed !== 'unsure') lost.add(person.id);
        const same = newcomers.filter(card => person.cardHash && card.cardHash === person.cardHash);
        const found = same.length ? same : newcomers.filter(card => sameName(card, person));
        claims.push(...found.map(card => ({ file: card.key, person: { ...person, key }, only: found.length === 1 })));
    }
    const certain = claims.filter(claim => claim.only && claims.filter(other => other.file === claim.file).length === 1);
    const moved = new Map(certain.map(({ file, person }) => [file, person]));
    return { moved, lost, unclear: new Set(claims.map(claim => claim.file).filter(file => !moved.has(file))) };
}

/** The build with a moved card's notes, checks and keepsakes under its new file. The answers stay as they were. */
function withMovedCards(build, moved) {
    if (!moved.size) return build;
    const files = new Map([...moved].map(([key, person]) => [person.key, key]));
    const fileOf = key => files.get(key) ?? key;
    const { keepsakes } = build.parts;
    const { interview, setup } = build;
    return {
        ...build,
        ...(Array.isArray(interview?.characterChecks) ? {
            interview: { ...interview, characterChecks: interview.characterChecks.map(check => (check?.subject?.kind === 'card' ? { ...check, subject: { ...check.subject, key: fileOf(check.subject.key) } } : check)) },
        } : {}),
        parts: Array.isArray(keepsakes?.value) ? { ...build.parts, keepsakes: { ...keepsakes, value: keepsakes.value.map(item => ({ ...item, owner: fileOf(item.owner) })) } } : build.parts,
        setup: { ...setup, ...(setup.castFit ? { castFit: Object.fromEntries(Object.entries(setup.castFit).map(([key, note]) => [fileOf(key), note])) } : {}) },
    };
}

/** The invited people, and everybody the story needs who is not among them. */
function readInvited(root, build) {
    const id = build.kind === 'kamige' ? build.setup?.castSelection?.id : null;
    if (!root || !id) return { people: [], absent: [] };
    const saved = remembered(build);
    const named = storyPeople(build, saved);
    const traces = cardTraces(build, saved);
    const selection = readSelection(root, id);
    const people = selection ? livePeople(selection.items ?? [], saved, build) : [];
    const here = new Set([...people, ...saved].map(person => person.id));
    const nameless = [...named].filter(guest => !here.has(guest)).map(guest => ({ ...UNNAMED, ...traces.get(guest), id: guest }));
    if (!selection) {
        const gone = saved.filter(person => person.away !== 'left').map(person => ({ ...person, key: person.key ?? traces.get(person.id)?.key }));
        return { people: [], absent: gone.length || nameless.length ? [...gone, ...nameless] : [UNNAMED] };
    }
    const live = new Set(people.map(person => person.id));
    const missing = saved.filter(person => person.away === 'gone' && named.has(person.id) && !live.has(person.id))
        .map(person => (people.filter(card => !card.known && sameName(card, person)).length > 1 ? { ...person, reason: 'several' } : person));
    return { people, absent: [...missing, ...nameless] };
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
    const { people, absent } = readInvited(root, build);
    if (!directories) return castOf(people, absent);
    // An older build never wrote down a name, but the very card its character check was made on still says it.
    const named = async person => {
        if (person.name || !person.cardHash) return person;
        const card = await cardOf(directories, person.key);
        return card.cardHash === person.cardHash ? { ...person, name: card.name } : person;
    };
    return castOf(await inTurn(people, person => withCard(person, directories)), await inTurn(absent, named));
}

/** The people Play hands to Begin, and whether the story cannot do without them. */
export function castForBegin(build, people) {
    const named = storyPeople(build, remembered(build));
    return people.map(({ id, key, name, role, cardHash }) => ({ id, key, name, role, ...(cardHash ? { cardHash } : {}), needed: named.has(id) }));
}

/** What a screen may see of the people a build is missing. A sealed kamige says that somebody is, never who. */
export function publicMissing(build, missing) {
    return build.sealed ? (missing.length ? [{ ...UNNAMED }] : []) : missing;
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
    const ref = setup?.castSelection;
    if (!ref?.id) return build;
    const before = earlier?.setup?.castSelection ?? null;
    // The picker keeps one selection for a build and makes another only when that is gone. A new one knows nobody's part.
    const swapped = Boolean(before?.id) && before.id !== ref.id && !copy;
    const saved = remembered(earlier).map(person => (swapped ? { away: 'gone', ...person } : person));
    const selection = readSelection(root, ref.id);
    if (!selection) return { ...build, setup: { ...setup, castSelection: { ...ref, people: saved } } };

    const named = storyPeople(build, saved);
    const found = livePeople(selection.items ?? [], saved, earlier ?? build);
    const read = directories ? await inTurn(found, person => withCard(person, directories)) : found;
    const { moved, lost, unclear } = directories
        ? await movedPeople(read, saved, named, cardTraces(earlier ?? build, saved), directories)
        : { moved: new Map(), lost: new Set(), unclear: new Set() };
    const live = read.map(person => {
        const was = moved.get(person.key);
        return was ? { ...person, id: was.id, role: was.role === 'starter' ? 'starter' : person.role, prev: was } : person;
    });
    // Cards that could each be the same missing person stay unwritten, so the one the player keeps can still be them.
    const people = live.filter(person => !unclear.has(person.key)).map(person => {
        if (person.reason && person.prev) return { ...person.prev, key: person.key, role: person.role };
        const { id, key, name, role, cardHash } = person;
        return { id, name, role, key, ...(cardHash && !person.reason ? { cardHash } : {}) };
    });
    const put = live.filter(person => !person.reason && (person.name !== person.item.name || person.role !== person.item.role));
    const settled = put.length ? correctCastItems(root, ref.id, put) : selection;

    const here = new Set(people.map(person => person.id));
    const kept = saved.filter(person => !here.has(person.id) && named.has(person.id))
        .map(person => ({ ...person, away: person.away ?? (lost.has(person.id) ? 'gone' : 'left') }));
    const all = [...people, ...kept];
    if (all.length > PEOPLE_KEPT) all.sort((a, b) => Number(named.has(b.id)) - Number(named.has(a.id)));
    const next = withMovedCards(build, moved);
    return { ...next, setup: { ...next.setup, castSelection: { id: ref.id, revision: settled.revision, manifestHash: settled.manifestHash, people: all.slice(0, PEOPLE_KEPT) } } };
}

function listNames(names) {
    return names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What is wrong with some invited people, and what puts it right. */
function castTrouble(people, reason, sealed) {
    const names = sealed ? [] : people.map(person => person.name).filter(Boolean);
    const files = sealed ? [] : people.map(person => person.key).filter(Boolean);
    const one = people.length === 1 || sealed;
    const cards = names.length ? `${listNames(names)}'s card${one ? '' : 's'}` : 'An invited character\'s card';
    const where = files.length ? ` (${listNames(files)})` : '';
    const swap = `take ${one ? 'it' : 'them'} out under Bring along and invite the card${one ? '' : 's'} with the same name${one ? '' : 's'}`;
    if (reason === 'card') return [`${cards} ${one ? 'is' : 'are'} no longer in your library`, `put ${one ? 'it' : 'them'} back${where}, or ${swap}`];
    if (reason === 'unreadable') return [`${cards}${where} cannot be read`, `put ${one ? 'a working copy' : 'working copies'} back`];
    if (reason === 'replaced') return [`${cards}${where} now ${one ? 'holds a different character' : 'hold different characters'}`, `put the original card${one ? '' : 's'} back, change ${one ? 'its name' : 'their names'} back if you only renamed ${one ? 'it' : 'them'}, or ${swap}`];
    if (reason === 'several') return [`more than one invited card could be ${names.length ? listNames(names) : 'an invited character'}`, 'keep only the right one under Bring along'];
    if (reason === 'unsure') return [`${cards}${where} may not be the character${one ? '' : 's'} you first invited`, `put the original card${one ? '' : 's'} back, or take ${one ? 'it' : 'them'} out under Bring along and invite ${one ? 'it' : 'them'} again`];
    const who = names.length ? listNames(names) : files.length ? `The character${files.length === 1 ? '' : 's'} from ${listNames(files)}` : 'An invited character';
    return [`${who} can no longer be found in your library`, `${names.length === 1 ? `invite ${names[0]} again` : 'invite them again'} on the Brief tab, under Bring along`];
}

function troubles(problems, sealed) {
    const named = problems.filter(person => !person.reason && person.name);
    const nameless = problems.filter(person => !person.reason && !person.name);
    const groups = sealed ? [problems.filter(person => !person.reason)] : [named, nameless];
    return [
        ...groups.filter(group => group.length).map(group => castTrouble(group, null, sealed)),
        ...['card', 'unreadable', 'replaced', 'unsure', 'several'].flatMap(reason => {
            const people = problems.filter(person => person.reason === reason);
            return people.length ? [castTrouble(people, reason, sealed)] : [];
        }),
    ];
}

/** What the writer is told when an invited person can no longer be found, or their card is somebody else's. */
export function castMissingMessage(problems, { sealed = false } = {}) {
    const found = troubles(problems, sealed);
    const what = found.map(([text]) => text).join('; ');
    // Older builds never wrote down who was a main character.
    const unsaid = !sealed && problems.some(person => person.id && !person.role) ? ' This build does not say who was a main character and who a guest, so choose that again too.' : '';
    return `${what.slice(0, 1).toUpperCase()}${what.slice(1)}, so this kamige cannot be written or played until you ${found.map(([, fix]) => fix).join(', and ')}.${unsaid} Nothing you have written has been changed.`;
}

export function castMissingError(problems, options) {
    return new StoreError(409, 'cast_selection_missing', castMissingMessage(problems, options));
}

const PLAY_AGAIN = 'Go back to the build and press Play again to bring them back.';

/** Begin's refusal when the setup's own list of invited people is gone. */
export function lostCastError() {
    return new StoreError(409, 'cast_selection_missing', `This setup no longer has its invited characters, so the kamige cannot begin. ${PLAY_AGAIN}`);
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
        const names = sealed ? [] : left.map(person => person.name);
        throw new StoreError(409, 'cast_selection_missing', `${names.length ? listNames(names) : 'An invited character'} ${names.length > 1 ? 'are' : 'is'} part of this story but ${names.length > 1 ? 'are' : 'is'} not in this setup, so the kamige cannot begin. ${PLAY_AGAIN}`);
    }
    const problems = items.flatMap(item => {
        const person = people.get(item.id);
        const member = members.get(item.id);
        if (!member) return [{ ...item, name: person?.name ?? item.name, reason: 'card' }];
        const changed = person && cardChanged({ ...person, sure: true }, member);
        return changed ? [{ ...person, reason: changed }] : [];
    });
    if (problems.length) {
        const found = troubles(problems, sealed);
        throw new StoreError(409, 'cast_selection_missing', `${found.map(([what]) => what).join('; ')}, so this kamige cannot begin until you ${found.map(([, fix]) => fix).join(', and ')}. Then press Begin again.`);
    }
    // A list made afresh at Setup knows nobody's part in the story; one the player changed there does.
    if (selection && selection.id !== copyId) {
        for (const member of members.values()) if (people.get(member.id)?.role === 'starter') member.role = 'starter';
    }
}
