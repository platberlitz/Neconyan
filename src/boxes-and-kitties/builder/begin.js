// Playing a campaign build (plan 1.9, 2.3, 3.11). 'Play' turns the build into
// an ordinary setup: a complete build compiles to its world at once, with no
// model call; a partial one hands its parts to the worldgen run pinned, so
// only the missing parts are written. Begin then follows the usual setup path
// and the build is never used up: each campaign only adds a line to `plays`.
// The setup holds its own copy of the words, so a later edit to the build
// changes no campaign that has already started.

import { uiText } from '../../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { readCard } from '../gms.js';
import { resolveAsker } from './ask.js';
import { missingOpeningCast } from '../narration-verify.js';
import { clone } from '../rules/canonical.js';
import { OPEN_TABLE_ID } from '../rules/open-table.js';
import { worldgenInput } from '../worldgen/run.js';
import { stockAllies, stockContext } from '../worldgen/stock.js';
import { cleanLine } from '../modules/json-reply.js';
import * as store from '../store/builds.js';
import { createCastSelection, getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { compileBuild, lastingFaults, layoutCast } from './compile.js';
import { labelsOf } from './kamige-names.js';
import { castForBegin, castMissingError, crowdedError, crowdedSetupError, leftOutError, lostInvitesError, verifyInvitedCast } from './kamige-cast.js';
import { bondsClash } from './kamige-meters.js';
import { kamigeSettings } from './kamige-parts.js';
import { linesMissing, unfinishedParts, withPlainLines } from './kamige-run.js';
import { kamigeProblems, kamigeReasons, missingProblems } from './kamige-reasons.js';
import { BUILD_COUNTS, isLooseSurprise } from './model.js';
import { campaignBible, campaignOpeningDirection } from './notes.js';

export const PREMISE_FIRST_MESSAGE = 'This build needs its premise before it can be played. Open it and write the premise first.';
export const PART_LABELS = Object.freeze({
    premise: 'the premise', core: 'the chapters', cast: 'the cast', places: 'the places', loot: 'the loot',
    calamities: 'the complications', finale: 'the finale', endings: 'the endings', facts: 'the facts',
    ally: 'the starting ally', encounters: 'the encounters', bestiary: 'the creatures', puzzles: 'the leads', world: 'the world',
    brief: 'the brief', scenes: 'the scenes', talks: 'the lines', script: 'the script', testimonies: 'the testimonies', bonds: 'the bonds', routes: 'the routes', loops: 'the loops',
});

/** 'Mira', 'Mira and Hesketh', 'Mira, Hesketh and Ines': names exactly as written. */
export function namesList(names) {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
}

/**
 * The worldgen input a partial build is written over: the compiled input,
 * with the build's own place and people names as seeds, as a complete build
 * compiles them. A starting ally written without its cast keeps its place
 * after six stand-in names the model then replaces.
 */
function pinnedInput(input, words, kept = null) {
    const fields = { ...input };
    delete fields.hash;
    const people = kept ?? (Array.isArray(words.cast?.people) ? words.cast.people.map(person => person.name) : null);
    const cast = words.ally?.name
        ? [...(people ?? stockContext(fields).people.slice(0, 6)), words.ally.name]
        : people ?? [];
    return worldgenInput({ ...fields, seeds: { locations: words.core?.places ?? [], cast: cast.filter(name => typeof name === 'string') } });
}

/**
 * Who travels with the player from the start, as the Begin terms list it for
 * a bundled scenario: from the compiled world, or for a partial build the
 * ally the world will be laid out with (the build's own words when it wrote
 * them). The player's own world has none.
 */
function startingAllies(compiled, input) {
    const show = ally => ({ id: ally.id, name: ally.name, role: ally.role || 'ally', about: ally.about || '' });
    if (compiled.world) return (compiled.world.sealed.allies ?? []).filter(ally => Number(ally.joinsAct) === 1).map(show);
    if (input.genreId === OPEN_TABLE_ID) return [];
    const [stock] = stockAllies(stockContext(input));
    return [show({ ...stock, about: cleanLine(compiled.words.ally?.about, 200) || stock.about })];
}

/** Nothing in a sealed kamige can be put right where it stands, so its refusal leads to an open copy. */
function sealedFaults(build, parts) {
    return formatLocaleSlots(isLooseSurprise(build)
        ? uiText('This sealed kamige cannot be played as it is. What needs another look: ${0}. Draw a new surprise, or press \'Keep this surprise\' and then \'Build it with me\' on its card to put it right in an open copy.')
        : uiText('This sealed kamige cannot be played as it is. What needs another look: ${0}. Press \'Build it with me\' on its card, put it right in the open copy, then play the copy.'), parts);
}

/**
 * What a setup started from this build holds. Pure.
 * @returns {{scenario: object, world: object|null, input: object, play: {id: string, version: number,
 *   input: object, pinned: object, missing: string[], opening: string|null, bible: object[], keepsakes: object[]}}}
 */
export function playPlan(build, options = {}) {
    const compiled = compileBuild(build, options);
    const kamige = build.kind === 'kamige';
    if (!kamige && compiled.missing.includes('premise')) throw new StoreError(409, 'needs_premise', PREMISE_FIRST_MESSAGE);
    const clash = kamige && !build.sealed ? bondsClash(build) : null;
    if (clash) throw new StoreError(409, 'build_invalid', kamigeReasons([clash]), { errors: [clash], problems: kamigeProblems([clash]) });
    // Lines no scene needs are not asked of a person: a kamige plays without them.
    const missing = kamige && !compiled.ok ? unfinishedParts(build).filter(part => part !== 'talks' || build.parts.talks.status !== 'empty' || linesMissing(build)) : [];
    // What writing the rest would not put right is said before anything is written.
    const trial = missing.length ? withPlainLines(build, options) : build;
    const lasting = missing.length ? lastingFaults(trial, trial === build ? missing : missing.filter(part => part !== 'talks'), options) : [];
    const errors = lasting.length ? lasting : compiled.errors;
    // A part that is there but has gaps leads to the gap itself; a sealed kamige has no place to lead to.
    if (missing.length && !lasting.length && (compiled.missing.length || build.sealed || linesMissing(build))) {
        throw new StoreError(409, 'build_unfinished', `This kamige still needs ${namesList(missing.map(part => PART_LABELS[part]))} before it can be played. Open it, write those parts, then press Play again.`, { problems: missingProblems(missing), unfinished: true });
    }
    if (kamige && errors.length && !build.sealed) {
        const names = labelsOf(build, options.gm ?? null, options.invited ?? []);
        throw new StoreError(409, 'build_invalid', kamigeReasons(errors.map(error => error.code), 3, names), {
            errors: errors.map(error => `${error.part}:${error.code}`).slice(0, 40),
            problems: kamigeProblems(errors.map(error => error.code), names),
            ...(missing.length && !lasting.length ? { unfinished: true } : {}),
        });
    }
    if (!compiled.scenario || errors.length) {
        const parts = namesList([...new Set(errors.map(error => PART_LABELS[error.part] ?? error.part))]);
        if (kamige) throw new StoreError(409, 'build_invalid', sealedFaults(build, parts), { errors: errors.map(error => error.part).slice(0, 40) });
        throw new StoreError(409, 'build_invalid', `Some of this build needs another look before it can be played: ${parts}. Open it, fix those parts, then press Play again.`, {
            errors: errors.map(error => `${error.part}:${error.code}`).slice(0, 40),
        });
    }
    const input = compiled.ok ? compiled.input : pinnedInput(compiled.input, compiled.words, layoutCast(build));
    // A kamige written ahead opens on its own script; its sample scene is only the style guide.
    const opening = kamige && kamigeSettings(build).script === 'ahead' ? null : build.parts.opening.value.pinned?.text || null;
    const direction = campaignOpeningDirection(build.parts.opening.value.direction);
    const sealed = build.sealed === true;
    const allies = sealed || kamige ? [] : startingAllies(compiled, input);
    return {
        scenario: { ...compiled.scenario, spoilerSealed: sealed, ...(allies.length ? { startingAllies: allies } : {}) },
        world: compiled.ok ? compiled.world : null,
        input,
        play: {
            id: build.id,
            version: build.revision,
            input,
            pinned: compiled.ok ? {} : clone(compiled.words),
            missing: compiled.missing,
            opening,
            ...(direction ? { direction } : {}),
            ...(kamige && kamigeSettings(build).exactNumbers ? { exactMeters: true } : {}),
            // The setup's own copy, frozen into the campaign at Begin (milestone M11).
            bible: campaignBible(build.parts.bible.value),
            keepsakes: clone(build.parts.keepsakes.value),
        },
    };
}

/** Invited characters by key, or null when the selection is gone. */
function selectionByKey(root, id) {
    try {
        return new Map(getCastSelection(root, id).items.map(item => [item.key, item]));
    } catch {
        return null;
    }
}

/**
 * Everybody who comes along when Play is pressed, in a copy for this setup
 * alone: Begin uses up the selection it is given, and the build keeps its own.
 * The build's people are joined by the ones the player invited in Setup, whose
 * role for somebody in both stands. Whoever the player took out since an
 * earlier Play stays out. A build's selection that is gone is played without.
 * `castFrom` remembers whom the build brought, and in which role, so the next
 * Play can tell them from the player's own.
 * @param {object} input
 * @param {{id: string}|null} input.ref the build's selection
 * @param {object[]|null} [input.people] a kamige's invited people as they were checked, whose names and roles the copy takes
 * @param {string|null} [input.invitedId] the selection Setup held when Play was pressed
 * @param {object[]} [input.drafts] every setup there is
 * @param {object|null} [input.kept] the setup an earlier Play of this build left
 * @param {object|null} [input.kamige] the kamige being played, which has room for only so many
 * @returns {{cast: object|null, castFrom: object[], setAside?: object[]}}
 */
export function playCast(root, { ref, people = null, invitedId = null, drafts = [], kept = null, kamige = null }) {
    const plays = draft => (draft?.build ? [...(draft.build.setAside ?? []), draft.build] : []);
    const holds = play => play.cast?.id === invitedId;
    const listed = play => (play?.items ? new Map(play.items.map(item => [item.key, item])) : play?.cast && selectionByKey(root, play.cast.id));
    const source = invitedId ? drafts.flatMap(plays).find(holds) : null;
    const invited = invitedId ? listed(source ?? { cast: { id: invitedId } }) : new Map();
    if (!invited) throw lostInvitesError();
    const lent = new Set((source?.castFrom ?? []).filter(person => !person.own).map(person => person.key));
    const own = new Map([...invited].filter(([key]) => !lent.has(key)));
    // Only a selection that came from a Play carries on from the earlier one.
    const last = source ? plays(kept).find(holds) ?? kept?.build : null;
    const edits = (play, list) => (list ? (play?.castFrom ?? []).flatMap(person => {
        const role = list.get(person.key)?.role ?? null;
        return person.edited || role !== person.role ? [[person.key, role]] : [];
    }) : []);
    // The currently open Setup wins for a shared card, even on a build's first Play.
    const changes = new Map([...edits(last, listed(last)), ...edits(source, invited)]);
    const checked = new Map((people ?? []).map(person => [person.key, person]));

    const items = new Map();
    const castFrom = [];
    for (const item of (ref ? selectionByKey(root, ref.id) : null)?.values() ?? []) {
        const { name, role } = checked.get(item.key) ?? item;
        const edited = changes.has(item.key);
        const keptRole = own.get(item.key)?.role ?? (edited ? changes.get(item.key) : role);
        castFrom.push({ key: item.key, role, ...(own.has(item.key) ? { own: true } : {}), ...(edited ? { edited: true } : {}) });
        if (keptRole) items.set(item.key, { ...item, name, role: keptRole });
    }
    for (const [key, item] of own) if (!items.has(key)) items.set(key, item);
    // The builder's sheet editor makes this setup again without naming a list, while Setup still holds the one before.
    const aside = invitedId ? null : listed(kept?.build);
    const setAside = aside ? { setAside: [...(kept.build.setAside ?? []), { cast: { id: kept.build.cast.id }, castFrom: kept.build.castFrom ?? [], items: [...aside.values()] }].slice(-4) } : {};
    if (!items.size && !invitedId) return { cast: null, castFrom, ...setAside };
    const crowded = kamige && crowdedSetupError(kamige, items.size);
    if (crowded) throw crowded;
    const copy = createCastSelection(root, { items: [...items.values()] });
    const starters = [...items.values()].filter(item => item.role === 'starter').length;
    return { cast: { id: copy.id, revision: copy.revision, manifestHash: copy.manifestHash, count: items.size, starters, guests: items.size - starters }, castFrom, ...setAside };
}

/**
 * The extra Chatroom characters a build brings along (plan 10.9). Chatroom
 * on/off and style follow the player's global settings; an extra character
 * whose card is not in this account is left out and named in `left`.
 */
export async function playChatroom(_root, directories, { extraCards = [], invited = [] } = {}) {
    const here = await Promise.all(extraCards.map(card => readCard(directories, card.key).then(() => true, () => false)));
    return {
        extraCards: extraCards.filter((_, at) => here[at]).map(card => card.key),
        left: [
            ...extraCards.filter((_, at) => !here[at]).map(card => card.name || card.key.replace(/\.png$/i, '')),
            ...invited.filter(card => card.role === 'chatroom').map(card => card.name),
        ],
    };
}

/** What Setup's terms note about a build's extra Chatroom characters. */
export function chatroomTerms(_root, room) {
    return { extraCount: room?.extraCards?.length ?? 0, left: room?.left ?? [] };
}

/** Reads a build for 'Play'. A build made by a newer version is refused, and so is a kamige without everybody it invited. */
export async function playPlanFor(root, id, directories = null) {
    const found = store.requireBuild(root, id);
    if (found.readOnly) throw new StoreError(409, 'build_newer', `${found.notice}. Update Neconyan to play it.`);
    const cast = await verifyInvitedCast(root, found.build, directories);
    if (cast.problems.length) throw castMissingError(cast.problems, { sealed: found.build.sealed });
    const { castSelection, sheet, levels, persona, chatroom, invited } = found.build.setup;
    const gm = resolveAsker(root, found.build)?.gm ?? null;
    // What Begin holds the setup against. It stays on the server.
    const people = found.build.kind === 'kamige' ? castForBegin(found.build, cast.people) : null;
    let plan;
    try {
        plan = playPlan(found.build, { gm, invited: cast.invited });
    } catch (error) {
        // Nobody is taken out by writing the rest, so too many people are named before it starts.
        if (!people || !['build_invalid', 'build_unfinished'].includes(error?.code)) throw error;
        throw crowdedError(found.build, cast.invited) ?? await leftOutError(found.build, cast.invited, directories) ?? error;
    }
    return { ...plan, people, kamige: people && found.build, castRef: castSelection, sheet: sheet ?? null, levels: levels ?? null, persona: persona ?? null, room: { ...chatroom, invited } };
}

/**
 * Notes a campaign begun from a build in its `plays` list, without a new
 * revision: the player's words are left as they were. A build deleted since
 * 'Play' was pressed has nothing to note.
 */
export async function recordPlay(root, play, campaignId, { at = new Date().toISOString() } = {}) {
    if (!play?.id || !campaignId) return null;
    try {
        return await store.notePlay(root, play.id, { campaignId, version: play.version, startedAt: at }, BUILD_COUNTS.plays);
    } catch (error) {
        if (error?.status === 404 || error?.code === 'build_newer') return null;
        throw error;
    }
}

/**
 * A kept opening is used word for word only when every main character the
 * opening must show is in it, the check a written opening passes too.
 * @param {string} text
 * @param {{id: string, name: string}[]} openingCast
 * @returns {string[]} the names it leaves out
 */
export function openingLeavesOut(text, openingCast = []) {
    return missingOpeningCast(null, text, { openingCast }).map(member => member.name);
}
