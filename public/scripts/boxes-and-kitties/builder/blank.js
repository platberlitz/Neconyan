// A build with nothing in it: for a new one, and to lay a build under that this version cannot read.

const LIST_PARTS = ['cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes'];

/** A build nobody has saved yet: 'Build a campaign' writes it to the account on the first key. */
export function emptyBuild() {
    const value = part => (LIST_PARTS.includes(part) ? [] : part === 'core' ? { digest: '', places: [], acts: [] } : part === 'opening' ? { direction: '', pinned: null } : {});
    return {
        id: null,
        revision: 0,
        title: '',
        sealed: false,
        brief: { text: '', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: Object.fromEntries(['premise', 'core', 'ally', 'opening', ...LIST_PARTS].map(part => [part, { value: value(part), status: 'empty', locked: false }])),
        proposals: [],
        setup: { gm: null, gmInStory: false, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, tier: null, length: null },
        plays: [],
    };
}

export const overBlank = answer => ({ ...answer, build: { ...emptyBuild(), title: answer.build?.title || '', id: answer.build?.id ?? null } });
