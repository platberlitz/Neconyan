// What the Maker's frame needs only for a kamige: its tabs, its names and a blank build.

import { button, h } from '../ui.js';

export const TABS = ['Brief', 'Questions', 'Premise', 'World', 'cast', 'Scenes', 'Puzzles', 'Routes', 'Story', 'Opening', 'Party'];
export const TITLE = 'New kamige';
export const MAKER = 'Kamige Maker';
export const TABS_LABEL = 'Kamige build parts';
/** The parts on the tabs a campaign does not have. */
export const TAB_PARTS = {
    scenes: ['scenes', 'talks', 'script'],
    puzzles: ['testimonies'],
    routes: ['bonds', 'routes', 'loops'],
};

/** What the shared tabs and the bar say in a kamige. */
export const SAY = {
    write: 'Write the kamige', review: 'Check the kamige',
    sample: 'Write a sample scene', sampleTitle: 'Sample scene', sampleDone: 'A sample scene is waiting on the Opening card.', sampleFailed: c => `The sample scene was not written: ${c}.`, noSample: c => `No sample scene: ${c}.`,
    raised: 'Raised while the kamige was being written.', allow: 'Allow for this kamige', noQuestions: 'No questions yet. Answers are optional: you can write the kamige at any time.',
};
export const NAMES = { scenes: 'the scenes', talks: 'the lines', script: 'the script', testimonies: 'the testimonies', bonds: 'the bonds', routes: 'the routes', loops: 'the later tellings' };

/** The parts a model could still write; the account knows which laid-out parts hold no word yet. */
export const toWrite = state => (state.build.sealed ? [] : state.answer?.toWrite ?? Object.keys(state.build.parts).filter(part => state.chip(part) === 'empty'));
/** Those the story cannot start without. */
export const needsWords = state => toWrite(state).filter(part => !['ally', 'bible', 'calamities', 'encounters', 'bestiary', 'loops', 'opening', 'keepsakes', 'puzzles'].includes(part));

/** The model jobs only a kamige has. */
export const models = state => ({
    jobs: [['scenes', 'Scenes and choices'], ['testimony', 'Testimony and puzzles'], ['routes', 'Routes and bonds'], ...(state.brief().kamige?.script === 'ahead' ? [['script', 'Full script']] : [])],
    think: 'Gives the questions, the chapters, the scenes and the check longer. Every step follows the thinking level set on each connection profile. Slower, and most providers bill thinking as output.',
});

/** The progress line; lines and scripts take several steps each, so steps are counted. */
export function progress({ action, progress: { running, thinking, done, total, resumed, counted } }, list) {
    if (action === 'review') return `Checking the kamige: ${done} of ${total} questions answered`;
    if (action === 'sample-opening') return 'Writing a sample scene...';
    // `counted`: the server still knows the stopped job's count, so this one goes on from it.
    if (counted) return `Carrying on with ${list || 'the kamige'}: ${done} of ${total} steps done`;
    if (resumed) return `Carrying on with ${list || 'the kamige'}: ${done} of ${total} remaining steps done`;
    if (!list) return `Writing the kamige: ${done} of ${total} steps done`;
    return thinking && running.some(part => part === 'core' || part === 'scenes') ? `Thinking about ${list}: ${done} of ${total} steps done` : `Writing ${list}: ${done} of ${total} steps done`;
}

const CODES = new Set('id key act kind place present route required checked testimony deduction when effects tags npc speaker expression tag class priority scene pattern skill skills band risk stakes reward rewards evidence statement next mode stage learned recalls said start disposition'.split(' '));
const lines = value => (value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, item]) => (CODES.has(key) ? [] : lines(item)))
    : typeof value === 'string' && value.trim() ? [value.trim()] : []);

/** A suggestion as the words that are new in it, without the game's own ids. */
export function words(after, before) {
    const had = new Set(lines(before));
    const all = lines(after);
    const fresh = all.filter(line => !had.has(line));
    return (fresh.length ? fresh : all).join('\n');
}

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

/** A button that opens the place a problem is about. */
export const lead = (ctx, problem) => button('Open it', { iconName: 'fa-arrow-right', className: 'bk-bld-lead', onclick: () => {
    const { tab, card } = placeOf(problem, ctx.state);
    ctx.seek = problem.id === 'bonds';
    void ctx.select(tab, card ? { card } : null);
} });

/** Why Play refused, one line each, with a button that opens the place. */
export function problems(ctx, list) {
    if (!list?.length) return null;
    return [h('h3', { class: 'bk-bld-card-title', text: NEEDS }), h('ul', { class: 'bk-bld-findings-list' }, list.map(problem => h('li', { class: 'bk-bld-finding' }, [
        h('p', { 'data-i18n-ignore': 'true', text: problem.text }),
        lead(ctx, problem),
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
export function tell({ state, localizeMessage }, place) {
    let last, box;
    state.subscribe(() => {
        const notices = state.answer?.notices;
        if (!notices || notices === last) return;
        last = notices;
        box?.remove();
        box = h('div', { class: 'bk-bld-recover', role: 'alert', dataset: { bkBldTold: 'true' } }, [
            // Whole sentences, with the player's own names in them left as written.
            ...notices.map(text => h('p', { 'data-i18n-ignore': 'true', text: localizeMessage?.(text) ?? text })),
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
