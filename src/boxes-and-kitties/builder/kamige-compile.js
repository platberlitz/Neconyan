// Between a kamige build's parts and the story file authoredKamige reads. Both ways are
// plain moves of data: a bundled story turned into parts compiles back to the same story.

import { asksEarlier } from '../rules/loops.js';
import { SCRIPT_SCHEMA } from '../rules/script.js';
import { housePackFor } from '../content/gm-packs.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { ROUTES_SCHEMA, SCENES_SCHEMA } from '../worldgen/kamige.js';
import { kamigeSettings } from './kamige-parts.js';

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const some = value => Object.keys(value ?? {}).length > 0;

/** Every condition that asks about earlier tellings, wherever it stands. */
function remembers(value) {
    if (Array.isArray(value)) return value.some(remembers);
    if (!isObject(value)) return false;
    return asksEarlier(value.when).length > 0 || Object.values(value).some(remembers);
}

/** The words of a kamige: facts with a name and the endings belong to its story, not to the stock world. */
export function kamigeWords(words) {
    const { facts, ...rest } = words;
    delete rest.endings;
    const plain = (facts ?? []).filter(fact => typeof fact === 'string' && fact.trim());
    return plain.length ? { ...rest, facts: plain } : rest;
}

/** The lock as the game reads it, without the answers the Maker only keeps for later. */
const askedLock = ({ said: _said, ...lock }) => lock;

/** The story of a kamige build as authoredKamige reads it, with what the build's own switches refuse. */
export function kamigeWritten(build, { gm = null, invited = [] } = {}) {
    const settings = kamigeSettings(build);
    const value = part => build.parts[part].value;
    const { scenes, flags } = value('scenes');
    const { testimonies, deductions, lostHearing } = value('testimonies');
    const { opens, learned } = settings.loops ? value('loops') : { opens: {}, learned: {} };
    const routes = value('routes');
    const script = value('script');
    const talks = value('talks');
    const endings = value('endings').filter(ending => ending.id).map(({ epilogue, epilogueFacts, ...ending }) => ({
        ...ending,
        epilogueFacts: epilogueFacts?.length ? epilogueFacts : [epilogue],
        ...(learned[ending.id]?.length ? { learned: learned[ending.id] } : {}),
    }));
    const known = list => new Set(list.map(entry => entry.id));
    const errors = [
        ...Object.keys(settings.bonds ? opens : {}).filter(id => !known(routes.routes).has(id)).map(id => `loops.opens.${id}:unknown`),
        ...Object.keys(learned).filter(id => !known(endings).has(id)).map(id => `loops.learned.${id}:unknown`),
        ...(settings.loops ? [] : ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'endings'].filter(part => remembers(value(part))).map(part => `loops:off:${part}`)),
        ...(settings.decisive ? [] : testimonies.filter(hearing => hearing.decisive).map(hearing => `testimony.${hearing.id}:decisive-off`)),
    ];
    const bonded = settings.bonds ? settings.bonded : [];
    const pickedGm = gm ?? (build.setup?.gm ? housePackFor(build.setup.gm) : null);
    const gmName = pickedGm?.displayName || pickedGm?.name;
    const writtenGm = bonded.includes(GM_AVATAR_ID) && pickedGm?.id && gmName ? { id: pickedGm.id, name: gmName } : null;
    const written = {
        focus: settings.focus,
        script: settings.script,
        meters: settings.meters,
        bonded,
        cast: invited.map(({ id, name, role }) => ({ id, name, role })),
        ...(writtenGm ? { gm: writtenGm } : {}),
        people: settings.bonds ? value('bonds').people : {},
        systems: { ...settings.systems, ...(settings.loops ? {} : { loops: false }) },
        facts: value('facts').filter(isObject),
        flags,
        chart: { schema: SCENES_SCHEMA, scenes },
        talks,
        endings,
        ...(settings.bonds ? {
            routes: {
                schema: ROUTES_SCHEMA,
                lock: askedLock(routes.lock),
                routes: routes.routes.map(route => (opens[route.id]?.length ? { ...route, opensAfter: { routes: opens[route.id] } } : route)),
            },
        } : {}),
        ...(settings.script === 'ahead' ? {
            scripts: { schema: SCRIPT_SCHEMA, scenes: script.scenes, ...(some(script.hearts) ? { hearts: script.hearts } : {}) },
            ...(some(script.earlyEndings) ? { earlyEndings: script.earlyEndings } : {}),
        } : {}),
        ...(testimonies.length ? { testimonies } : {}),
        ...(deductions.length ? { deductions } : {}),
        ...(lostHearing !== undefined ? { lostHearing } : {}),
    };
    return { written, errors };
}

/**
 * As much of the story as the Album needs, without compiling: which endings there are and
 * what opens them. The Hall reads this, so it must stay cheap.
 */
export function kamigeOutline(build) {
    const { endings, routes, systems } = kamigeWritten(build).written;
    return { sealed: { endings, kamige: { systems, ...(routes ? { routes } : {}) } } };
}

/** A story file (bk.kamige-file) as what a new kamige build is made from. */
export function buildFromKamige({ scenario, card, words, kamige }) {
    const { scripts, routes, endings } = kamige;
    const by = { kind: 'scenario', label: '' };
    const values = {
        premise: {
            title: scenario.title, pitch: scenario.pitch, genre: scenario.genre, secondaryGenre: scenario.secondaryGenre ?? null, length: scenario.length,
            recommendedTier: scenario.recommendedTier, intensity: scenario.content?.intensity ?? null, ...scenario.premise, notes: scenario.notes ?? '',
            ...(card?.description ? { description: card.description } : {}),
        },
        core: { digest: words.core.digest, places: words.core.places, acts: words.core.acts },
        cast: words.cast.people.map(({ name, role, secret }) => ({ name, role, secret, disposition: null })),
        places: words.places.places.map(({ actions }) => ({ about: '', actions })),
        loot: words.loot?.items,
        finale: words.finale.actions,
        facts: [...words.facts ?? [], ...kamige.facts ?? []],
        endings: endings.map(({ learned: _learned, ...ending }) => ending),
        scenes: { scenes: kamige.chart.scenes, flags: kamige.flags ?? [] },
        talks: kamige.talks,
        testimonies: {
            testimonies: kamige.testimonies ?? [],
            deductions: kamige.deductions ?? [],
            ...(Object.hasOwn(kamige, 'lostHearing') ? { lostHearing: kamige.lostHearing } : {}),
        },
        bonds: { people: kamige.people ?? {} },
        routes: routes ? { lock: routes.lock, routes: routes.routes.map(({ opensAfter: _opensAfter, ...route }) => route) } : undefined,
        loops: {
            opens: Object.fromEntries((routes?.routes ?? []).filter(route => route.opensAfter).map(route => [route.id, route.opensAfter.routes])),
            learned: Object.fromEntries(endings.filter(ending => ending.learned?.length).map(ending => [ending.id, ending.learned])),
        },
        script: scripts ? { scenes: scripts.scenes, hearts: scripts.hearts ?? {}, earlyEndings: kamige.earlyEndings ?? {} } : undefined,
    };
    const { focus, script, meters, bonded, systems } = kamige;
    return {
        kind: 'kamige',
        title: scenario.title,
        brief: { text: '', genres: [], mode: 'auto', kamige: { focus, script, meters, bonded, bonds: Boolean(routes), decisive: (kamige.testimonies ?? []).some(hearing => hearing.decisive === true), systems } },
        origin: { kind: 'scenario', scenarioId: scenario.id, layout: { seed: `bundled|${scenario.id}`, cover: scenario.cover ?? null } },
        parts: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined).map(([part, value]) => [part, { value, status: 'drafted', by }])),
    };
}
