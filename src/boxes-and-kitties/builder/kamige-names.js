// The game names people and places after what they are called, so a new name is a new id.
// Everything a kamige build says about them follows the new one, or renaming somebody
// would take them out of every scene they are in.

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
        if (!place || !action?.skill) return { id: null, place, name };
        const base = `${place.slice(0, 12).replace(/-+$/, '')}-${action.skill}`;
        let id = base;
        for (let copy = 2; used.has(id); copy++) id = `${base}-${copy}`;
        used.add(id);
        return { id, place, name };
    }));
}

/** The people, places and actions of a build with the ids the compiled story gives them. */
export function namesOf(build) {
    const places = idsOf(build.parts.core.value.places, 'place');
    return {
        people: idsOf(build.parts.cast.value.map(person => person.name), 'npc'),
        places,
        actions: actionSlots(build, places).flat().filter(action => action.id),
    };
}

/** What the person who writes calls the people, routes and meters that the checks know by id. */
export function labelsOf(build) {
    const people = Object.fromEntries(namesOf(build).people.filter(person => person.name).map(person => [person.id, person.name]));
    const routes = build.parts.routes.value.routes.map(route => [route.id, route.title || (route.npc === 'solo' ? 'Your own way' : people[route.npc])]);
    const meters = (build.brief.kamige?.meters ?? []).map(meter => [meter.id, meter.name]);
    return Object.fromEntries([...Object.entries(people), ...meters, ...routes].filter(([, name]) => name));
}

/** Which old id became which new one. Somebody taken out of the list became nobody. */
export function renamesBetween(before, after) {
    const words = list => list.map(entry => entry.name).sort().join('\n');
    const inPlace = before.length === after.length && words(before) !== words(after);
    const left = [...after];
    const pairs = before.map((entry, index) => {
        if (inPlace) return [entry.id, after[index].id];
        const at = left.findIndex(other => other.name === entry.name);
        return at < 0 ? null : [entry.id, left.splice(at, 1)[0].id];
    });
    return Object.fromEntries(pairs.filter(pair => pair && pair[0] && pair[1] && pair[0] !== pair[1]));
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function follow(value, renamed, field = null) {
    if (Array.isArray(value)) return value.map(item => follow(item, renamed, field));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, follow(item, renamed, name)]));
    if (typeof value !== 'string') return value;
    const names = PEOPLE.has(field) ? renamed.people : field === 'checked' ? renamed.actions : field === 'place' ? renamed.places : {};
    return Object.hasOwn(names, value) ? names[value] : value;
}

const renamedKeys = (map, names) => Object.fromEntries(Object.entries(map).map(([id, item]) => [Object.hasOwn(names, id) ? names[id] : id, item]));

/** What changed its id since `before`, or null. A kept world's people keep the ids they had. */
export function renamedSince(build, before) {
    if (build.kind !== 'kamige') return null;
    const [old, now] = [namesOf(before), namesOf(build)];
    const people = build.origin?.layout?.cast?.length ? {} : renamesBetween(old.people, now.people);
    const places = renamesBetween(old.places, now.places);
    const [oldSlots, nowSlots] = [actionSlots(before, old.places), actionSlots(build, now.places)];
    const actions = oldSlots.length === nowSlots.length
        ? Object.assign({}, ...oldSlots.map((slot, index) => renamesBetween(slot, nowSlots[index])))
        : renamesBetween(oldSlots.flat(), nowSlots.flat());
    return [people, places, actions].some(names => Object.keys(names).length) ? { people, places, actions } : null;
}

/** The build with everything that named somebody or some place following their new ids. */
export function withRenames(build, before) {
    const renamed = renamedSince(build, before);
    if (!renamed) return build;
    const parts = { ...build.parts };
    for (const part of PARTS) parts[part] = { ...parts[part], value: follow(parts[part].value, renamed) };
    parts.bonds.value = { ...parts.bonds.value, people: renamedKeys(parts.bonds.value.people, renamed.people) };
    const kamige = build.brief.kamige;
    const brief = kamige?.bonded ? { ...build.brief, kamige: { ...kamige, bonded: kamige.bonded.map(id => renamed.people[id] ?? id) } } : build.brief;
    return { ...build, brief, parts };
}
