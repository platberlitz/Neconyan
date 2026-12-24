// What the Maker's frame needs only for a kamige: its tabs, its names and a blank build.

import { button, h } from '../ui.js';

/** Only a model can fill 'Questions' in a kamige, so that tab is not there yet. */
export const TABS = ['Brief', 'Premise', 'World', 'cast', 'Scenes', 'Puzzles', 'Routes', 'Story', 'Opening', 'Party'];
export const TITLE = 'New kamige';
export const MAKER = 'Kamige Maker';
export const TABS_LABEL = 'Kamige build parts';
/** The parts on the tabs a campaign does not have. */
export const TAB_PARTS = {
    scenes: ['scenes', 'talks', 'script'],
    puzzles: ['testimonies'],
    routes: ['bonds', 'routes', 'loops'],
};

/** A blank build made a kamige. Its copy on this device never mixes with a new campaign's. */
export function emptyKamige(build) {
    const parts = Object.values(TAB_PARTS).flat().map(part => [part, { value: {}, status: 'empty', locked: false }]);
    return { ...build, kind: 'kamige', draft: 'new-kamige', brief: { ...build.brief, kamige: { decisive: false } }, parts: { ...build.parts, ...Object.fromEntries(parts) } };
}

/** The editors of a tab: every tab with fields of a kamige's own. */
export const load = id => (['scenes', 'puzzles', 'routes', 'world', 'cast', 'story', 'opening', 'party'].includes(id) ? import('./kamige-parts.js') : null);

export const SEALED = 'Sealed until the story ends.';
export const NEEDS = 'What still needs work';

const CARDS = {
    brief: ['brief'], premise: ['premise', 'premise'], core: ['world', 'truth'], places: ['world', 'places'], facts: ['world', 'facts'], cast: ['cast', 'people'],
    loot: ['story', 'loot'], finale: ['story', 'finale'], endings: ['story', 'endings'], scenes: ['scenes', 'layout'], talks: ['scenes', 'layout'], script: ['scenes', 'layout'],
    testimonies: ['puzzles', 'puzzle-list'], bonds: ['routes'], routes: ['routes', 'routes'], loops: ['routes', 'loops'],
};

/** The tab and the card a problem is about. */
export function placeOf({ part, id = '' }, state) {
    const [tab, card] = CARDS[part] ?? ['brief'];
    if (part === 'core' && String(id).startsWith('act')) return { tab: 'story', card: 'chapters' };
    const near = list => (list ?? []).map(entry => entry.id).filter(own => String(id).startsWith(own)).sort((a, b) => b.length - a.length)[0];
    if (tab === 'scenes') return { tab, card: near(state.value('scenes')?.scenes) ?? card };
    if (tab === 'puzzles') return { tab, card: near([...(state.value('testimonies')?.testimonies ?? []), ...(state.value('testimonies')?.deductions ?? [])]) ?? card };
    if (part === 'bonds') return { tab, card: `bond-${near(state.names?.people) ?? state.brief().kamige?.bonded?.[0]}` };
    return { tab, card };
}

/** Why Play refused, one line each, with a button that opens the place. */
export function problems(ctx, list) {
    if (!list?.length) return null;
    return [h('h3', { class: 'bk-bld-card-title', text: NEEDS }), h('ul', { class: 'bk-bld-findings-list' }, list.map(problem => h('li', { class: 'bk-bld-finding' }, [
        h('p', { 'data-i18n-ignore': 'true', text: problem.text }),
        button('Open it', { iconName: 'fa-arrow-right', className: 'bk-bld-lead', onclick: () => {
            const { tab, card } = placeOf(problem, ctx.state);
            ctx.seek = problem.id === 'bonds';
            void ctx.select(tab, card ? { card } : null);
        } }),
    ])))];
}

/** Rewrites words not sent yet after a new name changed the ids they use. */
export function follow(pending, { people = {}, places = {}, actions = {} }) {
    const maps = { npc: people, speaker: people, present: people, bonded: people, place: places, checked: actions };
    const walk = (value, map) => {
        if (typeof value === 'string') return map?.[value] ?? value;
        if (Array.isArray(value)) return value.map(item => walk(item, map));
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'people' && !Array.isArray(item)
            ? Object.fromEntries(Object.entries(item).map(([id, person]) => [people[id] ?? id, walk(person)]))
            : walk(item, typeof item === 'string' || Array.isArray(item) ? maps[key] : undefined)]));
    };
    const { cast, core, places: own, ...parts } = pending.parts ?? {};
    const kept = Object.fromEntries(Object.entries({ cast, core, places: own }).filter(([, value]) => value !== undefined));
    return {
        ...pending,
        ...(pending.parts && { parts: { ...walk(parts), ...kept } }),
        ...(pending.brief && { brief: { ...pending.brief, ...(pending.brief.kamige && { kamige: walk(pending.brief.kamige) }) } }),
    };
}

/** Says above `place` what the server changed by itself, until it is pressed away. */
export function tell(state, place) {
    let last, box;
    state.subscribe(() => {
        const notices = state.answer?.notices;
        if (!notices || notices === last) return;
        last = notices;
        box?.remove();
        box = h('div', { class: 'bk-bld-recover', role: 'alert', dataset: { bkBldTold: 'true' } }, [
            h('p', { 'data-i18n-ignore': 'true', text: notices.join(' ') }),
            button('Got it', { onclick: () => box.remove() }),
        ]);
        place.before(box);
    });
}

/** Without bonds there are no routes to write. */
export function hides(id, state) {
    const { focus, bonds } = state.brief().kamige ?? {};
    return id === 'routes' && focus === 'mystery' && !bonds;
}
