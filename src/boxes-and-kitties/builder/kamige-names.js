// The game names people and places after what they are called, so a new name is a new id.
// Everything a kamige build says about them follows the new one, or renaming somebody
// would take them out of every scene they are in.

import { kamigeSettings } from './kamige-parts.js';
import { housePackFor } from '../content/gm-packs.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { slugify } from '../worldgen/stock.js';

const PARTS = Object.freeze(['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'loops', 'endings']);
const PEOPLE = new Set(['npc', 'speaker', 'present']);

function idsOf(names, fallback) {
    const used = new Set();
    return names.map((name, index) => {
        const base = slugify(String(name ?? '').slice(0, 48), `${fallback}-${index + 1}`);
        let id = base;
        for (let copy = 2; used.has(id); copy++) id = `${base}-${copy}`;
        used.add(id);
        return { id, name: name ?? '' };
    });
}

/** Every action place by place, named after its place and skill as the compiler does it. One without a skill has no id yet. */
function actionSlots(build, places) {
    const used = new Set();
    return build.parts.places.value.map((slot, index) => (slot?.actions ?? []).map(action => {
        const place = places[index]?.id;
        const name = (typeof action === 'string' ? action : action?.text) ?? '';
        if (!place || !action?.skill) return { id: null, place, name, key: action?.key };
        const base = `${place.slice(0, 12).replace(/-+$/, '')}-${action.skill}`;
        let id = base;
        for (let copy = 2; used.has(id); copy++) id = `${base}-${copy}`;
        used.add(id);
        return { id, place, name, key: action.key };
    }));
}

/** The people, places and actions of a build with the ids the compiled story gives them. */
export function namesOf(build, { gm = null, invited = [] } = {}) {
    const places = idsOf(build.parts.core.value.places, 'place');
    const people = idsOf(build.parts.cast.value.map(person => person.name), 'npc');
    const used = new Set(people.map(person => person.id));
    for (const person of invited) {
        if (!person?.id || !person?.name || used.has(person.id)) continue;
        used.add(person.id);
        people.push({ id: person.id, name: person.name, role: person.role === 'starter' ? 'starter' : 'guest' });
    }
    const pickedGm = gm ?? (build.setup?.gm ? housePackFor(build.setup.gm) : null);
    const gmName = pickedGm?.displayName || pickedGm?.name;
    if (build.setup?.gmInStory && gmName && !used.has(GM_AVATAR_ID)) {
        people.push({ id: GM_AVATAR_ID, name: gmName, role: 'Game Master' });
    }
    return {
        people,
        places,
        actions: actionSlots(build, places).flat().filter(action => action.id).map(({ id, place, name }) => ({ id, place, name })),
    };
}

/** Everybody's name by id: use this wherever a person is meant. */
export function peopleOf(build, gm = null, invited = []) {
    const people = Object.fromEntries(namesOf(build, { gm, invited }).people.filter(person => person.name).map(person => [person.id, person.name]));
    const pickedGm = gm ?? (build.setup?.gm ? housePackFor(build.setup.gm) : null);
    // Named whenever a Game Master is picked, so what is left behind after they were turned out of the story can still be named.
    if (pickedGm?.displayName || pickedGm?.name) {
        people[GM_AVATAR_ID] = pickedGm.displayName || pickedGm.name;
    }
    return people;
}

/** Where `labelsOf` keeps a route. Its id is often that of its person, and no id holds a colon. */
export const routeKey = id => `route:${id}`;

/**
 * What the person who writes calls the people, routes and meters that the checks know by id.
 * A bare id is never a route: that one stands under its `routeKey`.
 */
export function labelsOf(build, gm = null, invited = []) {
    const people = peopleOf(build, gm, invited);
    const routes = build.parts.routes.value.routes.filter(route => route?.id).map(route => [routeKey(route.id), route.title || (route.npc === 'solo' ? 'Your own way' : people[route.npc])]);
    const meters = kamigeSettings(build).meters.map(meter => [meter.id, meter.name]);
    const { scenes } = build.parts.scenes.value;
    const { testimonies, deductions } = build.parts.testimonies.value;
    const written = [
        ...scenes.flatMap(scene => (scene.decisions ?? []).map(decision => [decision.id, decision.prompt])),
        ...Object.values(build.parts.talks.value).flat().map(line => [line.id, line.label]),
        ...deductions.map(entry => [entry.id, entry.question]),
        ...[...scenes, ...testimonies, ...build.parts.endings.value].map(entry => [entry.id, entry.title]),
    ];
    return Object.fromEntries([...written, ...Object.entries(people), ...meters, ...routes].filter(([id, name]) => id && name));
}

/**
 * The build with a key for every person and action that has none. The key stays when the name, the
 * skill or the order changes, so it says who is who; it is not part of what somebody wrote.
 * A list that comes back without keys takes them from `before`, by name and then in turn.
 */
export function withKeys(build, before = null) {
    if (build.kind !== 'kamige') return build;
    const nameIn = entry => entry?.name ?? entry?.text;
    const fill = (list, old = []) => {
        const seen = new Set();
        const keys = list.map(entry => (entry?.key && !seen.has(entry.key) ? (seen.add(entry.key), entry.key) : null));
        const give = (index, key) => { keys[index] = key; seen.add(key); };
        const bare = () => keys.flatMap((key, index) => (key ? [] : [index]));
        const left = () => old.filter(entry => entry.key && !seen.has(entry.key));
        for (const index of bare()) {
            const same = left().find(entry => nameIn(entry) === nameIn(list[index]));
            if (same) give(index, same.key);
        }
        const [rest, others] = [bare(), left()];
        if (rest.length === others.length) rest.forEach((index, at) => give(index, others[at].key));
        const used = new Set([...seen, ...old.map(entry => entry.key)]);
        let n = 1;
        for (const index of bare()) {
            while (used.has(`k${n}`)) n += 1;
            used.add(`k${n}`);
            give(index, `k${n}`);
        }
        return list.map((entry, index) => (isObject(entry) && entry.key !== keys[index] ? { ...entry, key: keys[index] } : entry));
    };
    const { cast, places } = build.parts;
    return { ...build, parts: { ...build.parts,
        cast: { ...cast, value: fill(cast.value, before?.parts.cast.value) },
        places: { ...places, value: places.value.map((place, at) => ({ ...place, actions: fill(place.actions ?? [], before?.parts.places.value[at]?.actions) })) },
    } };
}

/** Who is who in two lists: by key, then by name, then in turn when as many are left without a key. */
function pairsOf(before, after) {
    const found = new Map();
    const left = new Set(after);
    const take = (entry, other) => {
        if (!other) return;
        found.set(entry, other);
        left.delete(other);
    };
    const open = () => before.filter(entry => !found.has(entry));
    const plain = () => [...left].filter(entry => !entry.key);
    for (const entry of before) if (entry.key) take(entry, [...left].find(other => other.key === entry.key));
    for (const entry of open()) take(entry, plain().find(other => other.name === entry.name));
    const [rest, others] = [open(), plain()];
    if (rest.length === others.length) rest.forEach((entry, index) => take(entry, others[index]));
    return found;
}

/** Which old id became which new one. One that was taken out leaves its id to nobody else. */
export function renamesBetween(before, after) {
    const pairs = pairsOf(before, after);
    return Object.fromEntries(before.flatMap(entry => {
        const now = pairs.get(entry);
        const next = now ? now.id : after.some(other => other.id === entry.id && (!other.name || other.name !== entry.name || [...pairs.values()].includes(other))) ? `${entry.id}-gone` : entry.id;
        return entry.id && next && next !== entry.id ? [[entry.id, next]] : [];
    }));
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function follow(value, renamed, field = null) {
    if (Array.isArray(value)) return (field === 'present' ? value.filter(id => !renamed.gone.includes(id)) : value).map(item => follow(item, renamed, field));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, follow(item, renamed, name)]));
    if (typeof value !== 'string') return value;
    const names = PEOPLE.has(field) ? renamed.people : field === 'checked' ? renamed.actions : field === 'place' ? renamed.places : {};
    return Object.hasOwn(names, value) ? names[value] : value;
}

const renamedKeys = (map, { people: names, gone }) => Object.fromEntries(Object.entries(map).filter(([id]) => !gone.includes(id)).map(([id, item]) => [Object.hasOwn(names, id) ? names[id] : id, item]));

/** What changed its id since `before`, or null. A kept world's people keep the ids they had. */
export function renamedSince(build, before) {
    if (build.kind !== 'kamige') return null;
    // A Game Master has one fixed id, so they never rename and never count as gone when they leave or change.
    const [old, now] = [namesOf(before), namesOf(build)].map(names => ({ ...names, people: names.people.filter(person => person.id !== GM_AVATAR_ID) }));
    const keyed = (list, keys) => list.map((entry, index) => ({ ...entry, key: keys[index]?.key }));
    const [were, are] = [keyed(old.people, before.parts.cast.value), keyed(now.people, build.parts.cast.value)];
    const kept = Boolean(build.origin?.layout?.cast?.length);
    const people = kept ? {} : renamesBetween(were, are);
    const pairs = kept ? null : pairsOf(were, are);
    const gone = kept ? [] : were.filter(person => !pairs.has(person)).map(person => person.id);
    // A place is the row it stands in.
    const rowed = list => list.map((entry, index) => ({ ...entry, key: `row-${index}` }));
    const places = renamesBetween(rowed(old.places), rowed(now.places));
    const [oldSlots, nowSlots] = [actionSlots(before, old.places), actionSlots(build, now.places)];
    const actions = oldSlots.length === nowSlots.length
        ? Object.assign({}, ...oldSlots.map((slot, index) => renamesBetween(slot, nowSlots[index])))
        : renamesBetween(oldSlots.flat(), nowSlots.flat());
    return gone.length || [people, places, actions].some(names => Object.keys(names).length) ? { people, places, actions, gone } : null;
}

/** The build with everything that named somebody or some place following their new ids. */
export function withRenames(build, before) {
    const renamed = renamedSince(build, before);
    if (!renamed) return build;
    const parts = { ...build.parts };
    for (const part of PARTS) parts[part] = { ...parts[part], value: follow(parts[part].value, renamed) };
    parts.bonds.value = { ...parts.bonds.value, people: renamedKeys(parts.bonds.value.people, renamed) };
    const kamige = build.brief.kamige;
    const brief = kamige?.bonded ? { ...build.brief, kamige: { ...kamige, bonded: kamige.bonded.filter(id => !renamed.gone.includes(id)).map(id => renamed.people[id] ?? id) } } : build.brief;
    return { ...build, brief, parts };
}
