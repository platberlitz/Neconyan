// Keeping a start as a campaign build (plan 2.2, 2.7): 'Keep this surprise'
// keeps a Surprise Me draw, 'Keep as a build' a campaign's beginning and
// 'Build out' a scenario's whole world. The world's words become the build's
// parts, and the layout the world was laid out with (its worldgen seed, its
// people's ids and its cover) goes on the build's origin unchanged
// (model.js layoutOf), so the kept words compile back to the same world.
// Pure: the callers read drafts, campaigns and scenarios.

import { OPEN_TABLE_ID } from '../rules/open-table.js';

/** The longest opening a build keeps word for word (the opening part's own cap). */
export const KEPT_OPENING_MAX = 8000;

/**
 * Whether the world's battles kept their stock foes as laid out: a bundled or
 * wholly stock world may give one kind of foe its own weaknesses in each
 * battle, where a written bestiary gives each kind one set.
 */
function stockFoes(world) {
    const kinds = new Map((world?.sealed?.bestiary ?? []).map(entry => [String(entry.name).toLowerCase(), JSON.stringify([entry.weak, entry.resist])]));
    return (world?.sealed?.encounters ?? []).some(encounter => (encounter.enemies ?? []).some(enemy => {
        const kind = kinds.get(String(enemy.name).toLowerCase());
        return kind !== undefined && kind !== JSON.stringify([enemy.weak, enemy.resist]);
    }));
}

/** How the world was laid out, for origin.layout. */
export function keptLayout(input, world) {
    return {
        seed: String(input?.seed ?? ''),
        cast: (world?.sealed?.cast ?? []).slice(0, 6).map(person => person.id),
        cover: world?.public?.cover ?? null,
        ...(stockFoes(world) ? { foes: 'stock' } : {}),
    };
}

/**
 * A lead's words: its shape, holder and every line, laid over the same puzzle
 * shapes again when compiled. The holder is named by id, which stays one
 * person even where a world gives two people the same name.
 */
function leadWords(lead) {
    const holder = lead.holder?.npc ?? null;
    const flag = (lead.rewards ?? []).find(reward => reward?.type === 'flag.set')?.id;
    return {
        pattern: lead.pattern,
        act: lead.act,
        ...(holder ? { holder } : {}),
        title: lead.title,
        goal: lead.goal,
        items: (lead.items ?? []).map(item => item.name),
        objects: (lead.objects ?? []).map(item => item.name),
        reveals: (lead.steps ?? []).map(step => step.reveal),
        hints: lead.hints ?? [],
        skill: lead.routes?.skill?.text ?? '',
        costly: lead.routes?.costly?.text ?? '',
        ...(flag ? { flag } : {}),
    };
}

/**
 * The world's words as build parts, each 'Drafted' by whoever made the world.
 * @param {object} world a bk.world/1 record
 * @param {{by: {kind: string, label?: string}, at?: string|null}} options
 */
export function keptParts(world, { by, at = null }) {
    const sealed = world.sealed ?? {};
    // An older world can lack a piece; the compile check then keeps the premise only.
    const all = key => (Array.isArray(sealed[key]) ? sealed[key] : []);
    const own = !all('allies').length;
    const value = {
        core: { digest: sealed.digest ?? '', places: all('locations').map(place => place.name), acts: all('acts').map(act => ({ title: act.title, goal: act.goal, beats: act.beats })) },
        cast: all('cast').slice(0, 6).map(person => ({ name: person.name, role: person.role, secret: person.secret, disposition: person.disposition })),
        places: all('locations').map(place => ({ about: '', actions: (place.affordances ?? []).map(entry => entry.text) })),
        loot: all('acts').flatMap(act => (act.lootTable ?? []).map(item => item.name)),
        calamities: all('calamities').map(card => ({ title: card.title, mustDepict: card.mustDepict })),
        finale: all('finale').map(entry => entry.text),
        endings: all('endings').map(ending => ({ title: ending.title, epilogue: ending.epilogueFacts?.[0] ?? '' })),
        facts: all('facts').map(fact => fact.text),
        encounters: all('encounters').map(encounter => ({ title: encounter.title, prompt: encounter.prompt, foes: (encounter.enemies ?? []).map(enemy => enemy.name) })),
        bestiary: all('bestiary').map(entry => ({ look: entry.look, weak: entry.weak, resist: entry.resist })),
        puzzles: all('puzzles').map(leadWords),
        ...(own ? {} : { ally: { name: sealed.allies[0].name, about: sealed.allies[0].about } }),
    };
    return Object.fromEntries(Object.entries(value).map(([part, words]) => [part, { value: words, status: 'drafted', by, at }]));
}

/**
 * The premise a kept world compiles from: the setting, role and objective as
 * the world shows them, so a default the world filled in stays the same.
 * @param {object} world
 * @param {object} input the worldgen input the world was laid out with
 * @param {{title?: string, pitch?: string, length?: string|null, recommendedTier?: string|null, notes?: string}} [extra]
 */
export function keptPremise(world, input, { title, pitch, length = null, recommendedTier = null, notes = '' } = {}) {
    const shown = world?.public ?? {};
    return {
        title: title || shown.title || input?.title || '',
        pitch: pitch || shown.pitch || input?.pitch || '',
        genre: input?.genreId ?? null,
        secondaryGenre: input?.genreId === OPEN_TABLE_ID ? null : input?.secondaryId ?? null,
        length,
        recommendedTier,
        intensity: input?.intensity ?? null,
        setting: shown.setting ?? input?.premise?.setting ?? '',
        playerRole: shown.playerRole ?? input?.premise?.playerRole ?? '',
        objective: shown.objective ?? input?.premise?.objective ?? '',
        threat: input?.premise?.threat ?? '',
        notes,
    };
}

/** The opening part: a first scene kept word for word when it fits, or nothing. */
export function keptOpening(text) {
    const scene = typeof text === 'string' ? text.trim() : '';
    return { direction: '', pinned: scene && scene.length <= KEPT_OPENING_MAX ? { text: scene } : null };
}

/**
 * What a kept build is made from: the premise, every world part, the opening
 * and the layout. Without a world (a draw not written yet, or a campaign begun
 * before worlds kept their layout) only the premise is kept and the rest is
 * written at Play.
 * @param {{world?: object|null, input: object, premise: object, opening?: string|null, by: object, at?: string|null}} source
 */
export function keptBuild({ world = null, input, premise, opening = null, by, at = null }) {
    const parts = { premise: { value: premise, status: 'drafted', by, at } };
    if (world) Object.assign(parts, keptParts(world, { by, at }));
    if (opening && keptOpening(opening).pinned) parts.opening = { value: keptOpening(opening), status: 'drafted', by, at };
    if (!input?.seed) return { parts, layout: null };
    return { parts, layout: world ? keptLayout(input, world) : { seed: String(input.seed), cast: [], cover: input.cover ?? null } };
}
