// Stock puzzle leads (bk.puzzle/1), built by code from a finished world: one
// shape per pattern, bound to the world's own places, people and facts. A
// bundled scenario may lay its own words (words.puzzles) over the shapes; the
// structure always comes from here. Puzzles are optional side leads: the
// story stays winnable with none of them solved.

import { canonicalJson, sha256Hex } from '../rules/canonical.js';
import { PUZZLE_PATTERNS, PUZZLES_PER_LENGTH } from '../rules/tables/adventure-v1.js';
import { stockHints, stockReveal } from '../rules/puzzle-words.js';

export const PUZZLE_SCHEMA = 'bk.puzzle/1';
export const PUZZLES_MAX = PUZZLES_PER_LENGTH.epic;
// The act each world puzzle belongs to, in order; a campaign takes the first few by length.
export const PUZZLE_ACT_ORDER = Object.freeze([1, 2, 3, 1]);
export const NPC_PATTERNS = Object.freeze(['fetch-and-show', 'trade-chain', 'learn-and-tell', 'distract-and-take', 'proof-of-deed']);
export const OBJECT_PATTERNS = Object.freeze(['combine-and-use', 'password', 'three-part-key']);
export const PUZZLE_TEXT = Object.freeze({ title: 60, goal: 200, name: 48, reveal: 200, hint: 200, routeMin: 12, routeMax: 140 });
export const COSTLY_ROUTE = Object.freeze([{ type: 'supplies', value: -2 }, { type: 'doom', value: 1, source: 'time' }]);

const STOCK = Object.freeze({
    'fetch-and-show': { items: ['Letter of introduction'], objects: [], title: 'Proof for {holder}', goal: '{holder} will help once you can show who you really are.' },
    'trade-chain': { items: ['Purse of old coins', 'Redeemed pledge'], objects: ['Trader\'s counter'], title: 'A Trade for {holder}', goal: '{holder} wants something you do not have yet.' },
    'learn-and-tell': { items: ['Copied page of notes'], objects: [], title: 'What {holder} Should Know', goal: 'Learn what {holder} needs to hear, then bring the proof.' },
    'combine-and-use': { items: ['Key bow', 'Key blade', 'Mended key'], objects: ['Locked hatch'], title: 'The Locked Hatch', goal: 'Find a way through the locked hatch at {placeB}.' },
    'distract-and-take': { items: ['Bottle of strong drink', 'Guarded papers'], objects: [], title: 'Past {holder}', goal: 'Get {holder} looking the other way long enough to take what they guard.' },
    password: { items: ['Scrap with the password'], objects: ['Barred door'], title: 'The Barred Door', goal: 'Learn the word that opens the barred door at {placeB}.' },
    'proof-of-deed': { items: ['Charcoal and paper', 'Rubbing of the old marker'], objects: ['Carved marker stone'], title: 'A Deed for {holder}', goal: 'Do what {holder} asks and bring back proof that it is done.' },
    'three-part-key': { items: ['First key piece', 'Second key piece', 'Third key piece', 'Half-made key', 'Three-part key'], objects: ['Triple lock'], title: 'Three Pieces of a Key', goal: 'Gather the three pieces of the key and open the triple lock at {placeB}.' },
});

const ROUTE_WORDS = Object.freeze({
    // The hero takes whichever of the skills they are best at, as on a finale card.
    npc: { skill: 'Talk {holder} round without the proof they want', costly: 'Pay {holder} off with supplies and lost time', use: { skill: 'persuade', skills: ['persuade', 'deceive', 'intimidate'], band: 'standard', risk: 'medium', stakes: ['nerve'] } },
    object: { skill: 'Force the {object} open with your bare hands', costly: 'Spend supplies and time breaking through the {object}', use: { skill: 'tinker', skills: ['tinker', 'athletics', 'notice'], band: 'standard', risk: 'medium', stakes: ['harm'] } },
});

function hashIndex(seed, label, count) {
    if (!(count > 0)) return 0;
    return Number.parseInt(sha256Hex(`${seed}:${label}`).slice(0, 8), 16) % count;
}

function seeded(seed, label, list) {
    return list
        .map((value, index) => ({ value, key: sha256Hex(`${seed}:${label}:${index}`) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(entry => entry.value);
}

function fill(template, words) {
    return String(template).replace(/\{(\w+)\}/g, (match, key) => (key in words ? words[key] : match));
}

const text = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const lowerFirst = value => (/^[A-Z][a-z]/.test(value) && !/\s[A-Z]/.test(value) ? value[0].toLowerCase() + value.slice(1) : value);

/** The seed a world's stock puzzles are drawn with: the same world always gives the same leads. */
export function worldPuzzleSeed(sealed) {
    return sha256Hex(canonicalJson({
        digest: sealed?.digest ?? '',
        cast: (sealed?.cast ?? []).map(member => member?.id ?? null),
        locations: (sealed?.locations ?? []).map(place => place?.id ?? null),
        acts: (sealed?.acts ?? []).map(act => [act?.n ?? null, ...(act?.locations ?? [])]),
    }));
}

const keyItem = (key, name) => ({ key, name, tags: ['key'], kind: 'key' });
const add = item => ({ type: 'item.add', item: keyItem(item.key, item.name) });
const lose = item => ({ type: 'item.lose', key: item.key, pocket: true });
const arrive = (id, site, effects) => ({ id, trigger: { type: 'arrive', site }, effects });

/** Steps per pattern, bound to real ids. K are the key items, O the objects. */
const SHAPES = Object.freeze({
    'fetch-and-show': ({ A, H, K }) => [
        arrive('s1', A, [add(K[0])]),
        { id: 's2', trigger: { type: 'show', item: K[0].key, npc: H }, effects: [] },
    ],
    'trade-chain': ({ A, H, K, O }) => [
        arrive('s1', A, [add(K[0])]),
        { id: 's2', trigger: { type: 'use-on', item: K[0].key, object: O[0].id }, effects: [lose(K[0]), add(K[1])] },
        { id: 's3', trigger: { type: 'give', item: K[1].key, npc: H }, effects: [lose(K[1])] },
    ],
    'learn-and-tell': ({ A, H, K, fact }) => [
        arrive('s1', A, [...(fact ? [{ type: 'fact.reveal', id: fact }] : []), add(K[0])]),
        { id: 's2', trigger: { type: 'show', item: K[0].key, npc: H }, effects: [] },
    ],
    'combine-and-use': ({ A, K, O }) => [
        arrive('s1', A, [add(K[0]), add(K[1])]),
        { id: 's2', trigger: { type: 'combine', item: K[0].key, withItem: K[1].key }, effects: [lose(K[0]), lose(K[1]), add(K[2])] },
        { id: 's3', trigger: { type: 'use-on', item: K[2].key, object: O[0].id }, effects: [] },
    ],
    'distract-and-take': ({ A, H, K }) => [
        arrive('s1', A, [add(K[0])]),
        { id: 's2', trigger: { type: 'give', item: K[0].key, npc: H }, effects: [lose(K[0]), add(K[1])] },
    ],
    password: ({ A, K, O, fact }) => [
        arrive('s1', A, [...(fact ? [{ type: 'fact.reveal', id: fact }] : []), add(K[0])]),
        { id: 's2', trigger: { type: 'use-on', item: K[0].key, object: O[0].id }, effects: [] },
    ],
    'proof-of-deed': ({ A, H, K, O }) => [
        arrive('s1', A, [add(K[0])]),
        { id: 's2', trigger: { type: 'use-on', item: K[0].key, object: O[0].id }, effects: [add(K[1])] },
        { id: 's3', trigger: { type: 'show', item: K[1].key, npc: H }, effects: [] },
    ],
    'three-part-key': ({ A, B, K, O }) => [
        arrive('s1', A, [add(K[0])]),
        arrive('s2', B, [add(K[1]), add(K[2])]),
        { id: 's3', trigger: { type: 'combine', item: K[0].key, withItem: K[1].key }, effects: [lose(K[0]), lose(K[1]), add(K[3])] },
        { id: 's4', trigger: { type: 'combine', item: K[3].key, withItem: K[2].key }, effects: [lose(K[3]), lose(K[2]), add(K[4])] },
        { id: 's5', trigger: { type: 'use-on', item: K[4].key, object: O[0].id }, effects: [] },
    ],
});

// Where each pattern keeps its one object: at the first place of the act or the second.
const OBJECT_SITE = Object.freeze({ 'trade-chain': 'A', 'proof-of-deed': 'A', 'combine-and-use': 'B', password: 'B', 'three-part-key': 'B' });

function resolveHolder(cast, wanted) {
    const value = text(wanted).toLowerCase();
    if (!value) return null;
    return cast.find(member => member.id === value || text(member.name).toLowerCase() === value) ?? null;
}

function wordText(errors, where, value, max, min = 1) {
    if (value === undefined || value === null) return null;
    const clean = text(value);
    if (clean.length < min || clean.length > max) {
        errors.push(`${where}:text`);
        return null;
    }
    return clean;
}

/**
 * Builds up to four puzzle leads for a world.
 * @param {object} sealed the world's sealed part (acts, cast, locations, facts, flags)
 * @param {{seed?: string, words?: object[]|null, count?: number, ids?: string[]|null, usedFacts?: string[]}} [options]
 *   ids name the leads (default pz-1, pz-2, ...); usedFacts are facts other leads already teach.
 * @returns {{puzzles: object[], errors: string[]}}
 */
export function buildPuzzles(sealed, { seed = null, words = null, count = PUZZLES_MAX, ids = null, usedFacts: taken = [] } = {}) {
    const errors = [];
    const key = seed ?? worldPuzzleSeed(sealed);
    const acts = Array.isArray(sealed?.acts) ? sealed.acts : [];
    const cast = (Array.isArray(sealed?.cast) ? sealed.cast : []).filter(member => typeof member?.id === 'string');
    const places = new Map((Array.isArray(sealed?.locations) ? sealed.locations : []).map(place => [place?.id, text(place?.name) || place?.id]));
    const hiddenFacts = (Array.isArray(sealed?.facts) ? sealed.facts : []).filter(fact => fact?.hidden && typeof fact.id === 'string').map(fact => fact.id);
    const flags = new Set((Array.isArray(sealed?.flags) ? sealed.flags : []).map(flag => flag?.id));
    const encounters = new Set((Array.isArray(sealed?.encounters) ? sealed.encounters : []).map(entry => entry?.id));
    if (words !== null && words !== undefined && !Array.isArray(words)) errors.push('puzzles:type');
    const wordList = Array.isArray(words) ? words : [];
    if (wordList.length > PUZZLES_MAX) errors.push('puzzles:count');
    const used = new Set();
    const usedFacts = new Set(taken);
    const puzzles = [];
    for (let n = 0; n < Math.min(count, PUZZLES_MAX); n += 1) {
        const word = wordList[n] && typeof wordList[n] === 'object' ? wordList[n] : null;
        const where = `puzzles.${n}`;
        const id = ids?.[n] ?? `pz-${n + 1}`;
        const actN = Number.isInteger(word?.act) ? word.act : PUZZLE_ACT_ORDER[n];
        const act = acts.find(entry => entry?.n === actN);
        const locations = (act?.locations ?? []).filter(location => places.has(location));
        if (!locations.length) {
            if (word) errors.push(`${where}:act`);
            continue;
        }
        const [A, B = A] = locations;
        const nearby = seeded(key, `${id}:holder`, cast.filter(member => locations.includes(member.location) && member.disposition !== 'hostile'));
        let holder = nearby[0] ?? null;
        if (word?.holder !== undefined) {
            holder = resolveHolder(cast, word.holder);
            if (!holder) errors.push(`${where}:holder`);
        }
        let pattern = null;
        if (word?.pattern !== undefined) {
            if (!PUZZLE_PATTERNS.includes(word.pattern)) errors.push(`${where}:pattern`);
            else if (NPC_PATTERNS.includes(word.pattern) && !holder) errors.push(`${where}:holder`);
            else pattern = word.pattern;
        }
        if (!pattern) {
            const candidates = seeded(key, `${id}:pattern`, holder ? [...PUZZLE_PATTERNS] : [...OBJECT_PATTERNS]);
            pattern = candidates.find(entry => !used.has(entry)) ?? candidates[0];
        }
        used.add(pattern);
        const npcHolder = NPC_PATTERNS.includes(pattern) ? holder : null;
        const stock = STOCK[pattern];
        const itemNames = stock.items.map((name, index) => wordText(errors, `${where}.items.${index}`, word?.items?.[index], PUZZLE_TEXT.name) ?? name);
        const objectNames = stock.objects.map((name, index) => wordText(errors, `${where}.objects.${index}`, word?.objects?.[index], PUZZLE_TEXT.name) ?? name);
        const K = itemNames.map((name, index) => ({ key: `${id}-k${index + 1}`, name }));
        const objectSite = OBJECT_SITE[pattern] === 'A' ? A : B;
        const O = objectNames.map((name, index) => ({ id: `${id}-o${index + 1}`, name, site: objectSite }));
        const factPool = hiddenFacts.filter(fact => !usedFacts.has(fact));
        const fact = factPool.length ? factPool[hashIndex(key, `${id}:fact`, factPool.length)] : null;
        const steps = SHAPES[pattern]({ A, B, H: npcHolder?.id ?? null, K, O, fact });
        if (steps.some(step => step.effects.some(effect => effect.type === 'fact.reveal'))) usedFacts.add(fact);
        const holderName = npcHolder ? text(npcHolder.name) || npcHolder.id : O[0]?.name ?? '';
        const fills = { holder: holderName, placeA: places.get(A), placeB: places.get(B), object: lowerFirst(O[0]?.name ?? '') };
        const def = {
            schema: PUZZLE_SCHEMA,
            id,
            title: wordText(errors, `${where}.title`, word?.title, PUZZLE_TEXT.title) ?? fill(stock.title, fills).slice(0, PUZZLE_TEXT.title),
            goal: wordText(errors, `${where}.goal`, word?.goal, PUZZLE_TEXT.goal) ?? fill(stock.goal, fills).slice(0, PUZZLE_TEXT.goal),
            act: actN,
            site: A,
            holder: npcHolder ? { npc: npcHolder.id } : { object: O[0].id },
            pattern,
            labels: {
                npcs: npcHolder ? { [npcHolder.id]: holderName } : {},
                places: Object.fromEntries([...new Set([A, B])].map(place => [place, places.get(place)])),
            },
            items: K.map(item => ({ key: item.key, name: item.name })),
            objects: O,
            steps,
            routes: null,
            hints: [],
            recipes: steps.filter(step => step.trigger.type === 'combine').map(step => ({
                a: step.trigger.item,
                b: step.trigger.withItem,
                makes: step.effects.find(effect => effect.type === 'item.add')?.item?.key ?? null,
            })),
            rewards: npcHolder ? [{ type: 'npc.disposition', npc: npcHolder.id, value: 1 }] : [],
        };
        if (word?.flag !== undefined) {
            if (typeof word.flag === 'string' && flags.has(word.flag)) def.rewards.push({ type: 'flag.set', id: word.flag });
            else errors.push(`${where}:flag`);
        }
        def.steps = steps.map((step, index) => ({
            ...step,
            reveal: wordText(errors, `${where}.reveals.${index}`, word?.reveals?.[index], PUZZLE_TEXT.reveal) ?? stockReveal(def, step),
        }));
        def.hints = def.steps.map((step, index) => {
            const stockPair = stockHints(def, step);
            const pair = Array.isArray(word?.hints?.[index]) ? word.hints[index] : [];
            return [0, 1].map(level => wordText(errors, `${where}.hints.${index}.${level}`, pair[level], PUZZLE_TEXT.hint) ?? stockPair[level]);
        });
        const lock = def.steps[def.steps.length - 1];
        // A scenario may tie the lead to one of its fights: solving it removes or softens that fight.
        if (word?.encounter !== undefined) {
            const tie = word.encounter;
            if (tie && encounters.has(tie.id) && ['remove', 'soften'].includes(tie.effect)) lock.encounter = { id: tie.id, effect: tie.effect };
            else errors.push(`${where}:encounter`);
        }
        const routeWords = npcHolder ? ROUTE_WORDS.npc : ROUTE_WORDS.object;
        const lockSite = npcHolder ? (npcHolder.location ?? A) : (lock.trigger.type === 'use-on' ? O[0].site : lock.trigger.site ?? A);
        def.routes = {
            skill: {
                step: lock.id,
                site: lockSite,
                ...routeWords.use,
                skills: [...routeWords.use.skills],
                stakes: [...routeWords.use.stakes],
                text: wordText(errors, `${where}.skill`, word?.skill, PUZZLE_TEXT.routeMax, PUZZLE_TEXT.routeMin) ?? fill(routeWords.skill, fills),
            },
            costly: {
                step: lock.id,
                site: lockSite,
                effects: COSTLY_ROUTE.map(effect => ({ ...effect })),
                text: wordText(errors, `${where}.costly`, word?.costly, PUZZLE_TEXT.routeMax, PUZZLE_TEXT.routeMin) ?? fill(routeWords.costly, fills),
            },
        };
        puzzles.push(def);
    }
    return { puzzles, errors: [...new Set(errors)] };
}

/** Stock leads for a world (words optional); see buildPuzzles. */
export function stockPuzzles(sealed, options = {}) {
    return buildPuzzles(sealed, options).puzzles;
}
