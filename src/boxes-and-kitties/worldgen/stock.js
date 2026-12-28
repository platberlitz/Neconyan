// Stock parts: a complete, playable world built by code alone from a genre
// pack and a premise. Worldgen uses each part as the fallback for a model
// part that failed twice, and Surprise Me uses the whole world when no model
// is connected. The mechanical skeleton mirrors The Lantern Below, which the
// balance suite measures, so a stock world plays in the same bands.

import { canonicalJson, deepFreeze, sha256Hex } from '../rules/canonical.js';
import { memberIdFor } from '../rules/party.js';
import { ENEMY_TEMPLATES } from '../rules/tables/battle-v1.js';
import { complicationPool, genreFor } from '../genres.js';
import { stockPuzzles } from './puzzles.js';

export { buildPuzzles, stockPuzzles } from './puzzles.js';

export const STOCK_LOCATIONS = 6;
export const STOCK_CAST = 6;
export const GOAL_FLAG = 'goal_won';

const TEXT_MAX = 140;

/** Deterministic integer in [0, count) for one labelled draw. */
export function drawIndex(seed, label, count) {
    if (!(count > 0)) return 0;
    return Number.parseInt(sha256Hex(`${seed}:${label}`).slice(0, 8), 16) % count;
}

/** Deterministic shuffle: sorts a copy by a hash of each entry's position. */
export function seededOrder(seed, label, list) {
    return list
        .map((value, index) => ({ value, key: sha256Hex(`${seed}:${label}:${index}`) }))
        .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
        .map(entry => entry.value);
}

export function slugify(text, fallback) {
    const slug = String(text ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
        .replace(/-+$/g, '');
    return slug.length >= 2 && /^[a-z]/.test(slug) ? slug : fallback;
}

function uniqueId(base, used) {
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
    used.add(id);
    return id;
}

function capital(text) {
    const value = String(text ?? '').trim();
    return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function cap(text, max = TEXT_MAX) {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length <= max ? value : value.slice(0, max).replace(/\s+\S*$/, '').trim();
}

function the(seedPhrase) {
    return `the ${String(seedPhrase ?? '').trim()}`;
}

// Location skeleton: exits, worse exits and the five affordances of each
// slot, copied from the measured world. {seed} is the place's seed phrase.
const LOCATION_SKELETON = Object.freeze([
    {
        links: [1, 2], worse: 2, tags: ['outdoors'],
        affordances: [
            { skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Watch who comes and goes around {seed}' },
            { skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Push hard through {seed} towards the trouble' },
            { skill: 'deceive', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['info'], text: 'Pass yourself off as a local and ask about {threat}' },
            { skill: 'survival', band: 'standard', risk: 'medium', stakes: ['resource'], reward: ['progress'], text: 'Follow the trail the trouble left across {seed}' },
            { skill: 'tinker', band: 'easy', risk: 'low', stakes: ['time'], reward: ['loot'], text: 'Pick through what was left behind at {seed}' },
        ],
    },
    {
        links: [0], worse: 0, tags: ['indoors'],
        affordances: [
            { skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'ally', flag: 'trust', text: 'Win {ally} over to your side' },
            { skill: 'lore', band: 'standard', risk: 'low', stakes: ['nerve'], reward: ['info'], text: 'Study the old records kept at {seed}' },
            { skill: 'tinker', band: 'hard', risk: 'medium', stakes: ['time'], reward: ['progress'], text: 'Open the locked store at {seed}' },
            { skill: 'intimidate', band: 'standard', risk: 'medium', stakes: ['relationship'], reward: ['progress'], npc: 'ally', text: 'Lean on {ally} for what they are hiding' },
            { skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['position'], text: 'Find a quiet corner of {seed} to watch from' },
        ],
    },
    {
        links: [0, 3], worse: 0, tags: ['outdoors'],
        affordances: [
            { skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Climb past the worst of {seed}' },
            { skill: 'lore', band: 'standard', risk: 'medium', stakes: ['nerve'], reward: ['info'], text: 'Read the signs of {threat} at {seed}' },
            { skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Slip through {seed} without being seen' },
            { skill: 'tinker', band: 'standard', risk: 'medium', stakes: ['resource'], reward: ['loot'], text: 'Salvage something useful from {seed}' },
            { skill: 'survival', band: 'standard', risk: 'medium', stakes: ['time'], reward: ['progress'], text: 'Find the safe way across {seed}' },
        ],
    },
    {
        links: [2, 5], worse: 2, tags: ['indoors'],
        affordances: [
            { skill: 'athletics', band: 'hard', risk: 'high', stakes: ['harm'], reward: ['progress'], text: 'Force the last stretch of {seed}' },
            { skill: 'notice', band: 'standard', risk: 'low', stakes: ['nerve'], reward: ['info'], text: 'Spot what does not belong at {seed}' },
            { skill: 'melee', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Fight your way to the high ground at {seed}' },
            { skill: 'lore', band: 'standard', risk: 'medium', stakes: ['nerve'], reward: ['progress'], flag: 'secret', text: 'Piece together the secret hidden at {seed}' },
            { skill: 'survival', band: 'easy', risk: 'low', stakes: ['resource'], reward: ['recover'], text: 'Rest and patch yourself up at {seed}' },
        ],
    },
    {
        links: [5], worse: 2, tags: ['indoors'],
        affordances: [
            { skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'sceptic', text: 'Convince {sceptic} that the danger is real' },
            { skill: 'athletics', band: 'standard', risk: 'high', stakes: ['harm'], reward: ['progress'], text: 'Break through the barrier at {seed}' },
            { skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['progress'], text: 'Creep past the watchers at {seed}' },
            { skill: 'deceive', band: 'hard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Lay a false trail through {seed}' },
            { skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Search {seed} for a way forward' },
        ],
    },
    {
        links: [3], worse: 3, tags: ['indoors'],
        affordances: [
            { skill: 'tinker', band: 'standard', risk: 'high', stakes: ['time'], reward: ['progress'], text: 'Sabotage what keeps {threat} going' },
            { skill: 'intimidate', band: 'hard', risk: 'high', stakes: ['relationship'], reward: ['position'], npc: 'foe', text: 'Stare down {foe}' },
            { skill: 'ranged', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Strike from range across {seed}' },
            { skill: 'defence', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Hold your ground at {seed}' },
            { skill: 'survival', band: 'easy', risk: 'low', stakes: ['nerve'], reward: ['recover'], text: 'Catch your breath before the end' },
        ],
    },
]);

const ACT_SKELETON = Object.freeze([
    { n: 1, locations: [0, 1], risk: 'medium', title: 'Arrival at {place0}', goal: 'Learn what {threat} wants and who stands in the way', push: 'Force the first real lead out of {place0}' },
    { n: 2, locations: [2, 3], risk: 'medium', title: 'The Road to {place3}', goal: 'Reach the heart of the trouble before it closes', push: 'Press on through {place2} whatever it costs' },
    { n: 3, locations: [4, 5], risk: 'high', title: 'The Reckoning at {place5}', goal: '{objective}', push: 'Throw everything at the last door in {place5}' },
]);

const ACT_BEATS = Object.freeze([
    ['The first sign of {threat} shows itself', 'Someone at {place1} knows more than they say', 'A choice: dig deeper or move on'],
    ['The way to {place3} turns dangerous', 'An old secret surfaces', 'The enemy notices you'],
    ['The last stretch to {place5}', 'Everything you learned comes due', 'The final confrontation'],
]);

const CONSUMABLE_NAMES = Object.freeze({
    'heal-8': 'Field dressing',
    'steady-3': 'Steadying draught',
    'cure:bleeding': 'Bandage roll',
    'supplies-2': 'Spare provisions',
    'cure:frightened': 'Lucky token',
    'boost-15': 'Hard-won charm',
});

const LOOT_SKELETON = Object.freeze([
    [
        { tag: 'tool', skill: 'notice', value: 10 },
        { tag: 'clothing', skill: 'survival', value: 5 },
        { consumable: 'heal-8' },
        { tag: 'tool', skill: 'tinker', value: 10 },
        { consumable: 'steady-3' },
    ],
    [
        { tag: 'tool', skill: 'athletics', value: 10 },
        { tag: 'document', skill: 'survival', value: 10 },
        { consumable: 'cure:bleeding' },
        { consumable: 'supplies-2' },
        { consumable: 'cure:frightened' },
    ],
    [
        { tag: 'tool', skill: 'notice', value: 15 },
        { tag: 'weapon', skill: 'melee', value: 10 },
        { consumable: 'boost-15' },
        { consumable: 'heal-8' },
    ],
]);

const FINALE_SKELETON = Object.freeze([
    { key: 'endure', skill: 'survival', skills: ['survival', 'defence'], stakes: ['harm'], text: 'Weather the worst of {threat} and keep going' },
    { key: 'undo', skill: 'tinker', skills: ['tinker', 'notice'], stakes: ['time'], text: 'Find the weak point that holds {threat} together and break it' },
    { key: 'face', skill: 'melee', skills: ['melee', 'intimidate', 'deceive'], stakes: ['harm'], text: 'Face {foe} head on' },
    { key: 'words', skill: 'lore', skills: ['lore', 'persuade'], stakes: ['nerve'], text: 'Use what you learned to turn {threat} aside' },
    { key: 'dash', skill: 'athletics', skills: ['athletics', 'ranged', 'stealth'], stakes: ['harm'], text: 'Make a desperate run for the heart of {place5}' },
]);

function fill(template, words) {
    return String(template).replace(/\{(\w+)\}/g, (match, key) => (key in words ? words[key] : match));
}

/** Resolves the inputs every part needs: the premise, places, names and seed. */
export function stockContext({ genreId, secondaryId = null, premise = {}, title, pitch, seed, intensity, cover = null, seeds: authored = null }) {
    const genre = genreFor(genreId);
    const secondary = secondaryId ? genreFor(secondaryId) : null;
    const key = String(seed ?? '');
    const seeds = seededOrder(key, 'location-seeds', genre.locationSeeds).slice(0, STOCK_LOCATIONS);
    const authoredPlaces = (authored?.locations ?? []).filter(name => typeof name === 'string' && name.trim()).map(name => name.trim());
    const authoredPeople = (authored?.cast ?? []).map(person => (typeof person === 'string' ? person : person?.name)).filter(name => typeof name === 'string' && name.trim()).map(name => name.trim());
    const placeNames = [...authoredPlaces, ...seededOrder(key, 'place-names', [
        ...genre.namingBank.places,
        ...(secondary?.namingBank.places ?? []),
    ])];
    const people = [...authoredPeople, ...seededOrder(key, 'people', [
        ...genre.namingBank.people,
        ...(secondary?.namingBank.people ?? []),
    ])];
    const places = seeds.map((seedPhrase, index) => ({
        name: cap(capital(placeNames[index] ?? seedPhrase), 48),
        seed: seedPhrase,
    }));
    const threat = cap(premise.threat || `the ${genre.enemyArchetypes[0].name.toLowerCase()} and those behind them`, 200);
    const full = {
        setting: cap(premise.setting || `${places[0].name}, ${the(places[0].seed)}, where ${threat} has taken hold`, 300),
        playerRole: cap(premise.playerRole || 'a stranger with nothing to lose and a reason to stay', 200),
        objective: cap(premise.objective || `Put an end to ${threat}`, 200),
        threat,
    };
    return {
        genre,
        secondary,
        seed: key,
        intensity: intensity ?? genre.content.defaultIntensity,
        premise: full,
        title: cap(title || `${places[5].name}`, 80),
        pitch: cap(pitch || `${full.objective}.`, 300),
        cover,
        places,
        people,
    };
}

function words(ctx, cast = null) {
    const names = cast ? Object.fromEntries(['ally', 'sceptic', 'foe'].map(role => [role, cast.find(entry => entry.slot === role)?.name ?? 'them'])) : {};
    return {
        threat: ctx.premise.threat,
        objective: ctx.premise.objective,
        ...Object.fromEntries(ctx.places.map((place, index) => [`place${index}`, place.name])),
        ...names,
    };
}

/** Location ids, one per stock place, in graph order. */
export function stockPlaceIds(ctx) {
    const used = new Set();
    return ctx.places.map((place, index) => uniqueId(slugify(place.name, `place-${index + 1}`), used));
}

/** Six NPCs: the key ally, a sceptic, the face of the threat and three locals. */
export function stockCast(ctx) {
    const used = new Set();
    const placeIds = stockPlaceIds(ctx);
    const allies = seededOrder(ctx.seed, 'ally-archetypes', ctx.genre.allyArchetypes);
    const elites = ctx.genre.enemyArchetypes.filter(entry => entry.template === 'elite');
    const foeArchetype = elites[drawIndex(ctx.seed, 'foe', elites.length)] ?? ctx.genre.enemyArchetypes[0];
    const slots = [
        { slot: 'ally', archetype: allies[0], disposition: 'wary', key: true, location: 1, health: 20 },
        { slot: 'sceptic', archetype: allies[1] ?? allies[0], disposition: 'neutral', key: false, location: 4, health: 16 },
        { slot: 'foe', archetype: foeArchetype, disposition: 'hostile', key: false, location: 5, health: 30 },
        { slot: 'local', archetype: allies[2] ?? allies[0], disposition: 'neutral', key: false, location: 0, health: 16 },
        { slot: 'local', archetype: allies[3] ?? allies[1] ?? allies[0], disposition: 'wary', key: false, location: 2, health: 16 },
        { slot: 'local', archetype: allies[4] ?? allies[0], disposition: 'neutral', key: false, location: 3, health: 16 },
    ];
    return slots.map((entry, index) => {
        const name = cap(ctx.people[index] ?? `${capital(entry.archetype.name)} ${index + 1}`, 48);
        const id = uniqueId(slugify(name, `npc-${index + 1}`), used);
        return {
            slot: entry.slot,
            id,
            name,
            role: cap(entry.archetype.name.toLowerCase(), 60),
            archetype: entry.archetype.id,
            sprite: `bk-art/npc-${id}`,
            disposition: entry.disposition,
            secret: entry.slot === 'foe'
                ? cap(`Serves ${ctx.premise.threat} and knows how it ends`, 200)
                : entry.slot === 'ally'
                    ? cap(`Has seen ${ctx.premise.threat} before and kept quiet about it`, 200)
                    : cap(entry.archetype.about ?? 'Knows more than they say', 200),
            health: entry.health,
            key: entry.key,
            location: placeIds[entry.location],
            ...(entry.slot === 'ally' ? { recruitable: { when: { flag: trustFlagFor(id) }, role: 'support' } } : {}),
        };
    });
}

/** The skill a campaign tests for the action in this position of this place, or null where it uses none. */
export function slotSkill(place, at) {
    return LOCATION_SKELETON[place]?.affordances[at]?.skill ?? null;
}

/** Six places in the measured graph; the slot index stands in for each exit. */
export function stockLocations(ctx, cast, flags) {
    const ids = stockPlaceIds(ctx);
    const npcIds = Object.fromEntries(cast.filter(entry => entry.slot !== 'local').map(entry => [entry.slot, entry.id]));
    const fills = words(ctx, cast);
    // Shared by every place: two names with the same first twelve letters
    // ('The Harbour Office', 'The Harbour Gate') must not give two actions one id.
    const affordanceIds = new Set();
    return LOCATION_SKELETON.map((slot, index) => {
        const place = ctx.places[index];
        return {
            id: ids[index],
            name: place.name,
            tags: [...slot.tags, slugify(place.seed.split(' ').at(-1), 'place')],
            art: `bk-art/loc-${ids[index]}`,
            links: slot.links.map(link => ids[link]),
            worseExit: ids[slot.worse],
            affordances: slot.affordances.map(affordance => {
                const entry = {
                    id: uniqueId(`${ids[index].slice(0, 12).replace(/-+$/, '')}-${affordance.skill}`, affordanceIds),
                    skill: affordance.skill,
                    band: affordance.band,
                    risk: affordance.risk,
                    stakes: [...affordance.stakes],
                    reward: [...affordance.reward],
                    text: cap(fill(affordance.text, { ...fills, seed: the(place.seed) })),
                };
                if (affordance.npc) entry.npc = npcIds[affordance.npc];
                if (affordance.flag === 'trust') entry.flagOnSuccess = flags.trust;
                if (affordance.flag === 'secret') entry.flagOnSuccess = flags.secret;
                return entry;
            }),
        };
    });
}

function lootName(theme, index) {
    const value = theme[index % theme.length] ?? 'kit';
    return cap(capital(value), 48);
}

/** Three loot tables built from the genre's loot theme. */
export function stockLoot(ctx) {
    const theme = seededOrder(ctx.seed, 'loot-theme', ctx.genre.lootTheme);
    const used = new Set();
    let toolIndex = 0;
    return LOOT_SKELETON.map(table => table.map(slot => {
        if (slot.consumable) {
            const name = CONSUMABLE_NAMES[slot.consumable];
            const id = uniqueId(slugify(name, 'consumable'), used);
            return { id, name, tags: ['consumable'], uses: 1, consumable: slot.consumable };
        }
        const name = lootName(theme, toolIndex);
        toolIndex += 1;
        const id = uniqueId(slugify(name, `item-${toolIndex}`), used);
        return { id, name, tags: [slot.tag], bonus: { skill: slot.skill, value: slot.value }, uses: null };
    }));
}

export function stockActs(ctx, locations, loot) {
    const fills = words(ctx);
    return ACT_SKELETON.map((act, index) => ({
        n: act.n,
        title: cap(fill(act.title, fills), 60),
        goal: cap(fill(act.goal, fills), 200),
        locations: act.locations.map(slot => locations[slot].id),
        pushOn: {
            id: `push-${act.n}`,
            skill: 'athletics',
            band: 'standard',
            risk: act.risk,
            stakes: ['harm'],
            reward: ['progress'],
            text: cap(fill(act.push, fills)),
        },
        beats: ACT_BEATS[index].map(beat => cap(fill(beat, fills), 160)),
        lootTable: loot[index],
    }));
}

/** Ten complications: five major and five minor cards drawn by seed. */
export function stockCalamities(ctx) {
    const pool = complicationPool(ctx.genre.id, { secondaryId: ctx.secondary?.id ?? null, intensity: ctx.intensity });
    const major = seededOrder(ctx.seed, 'calamity-major', pool.filter(card => !card.minor));
    const minor = seededOrder(ctx.seed, 'calamity-minor', pool.filter(card => card.minor));
    const picked = [...major.slice(0, 5), ...minor.slice(0, 5)];
    for (const card of seededOrder(ctx.seed, 'calamity-rest', pool)) {
        if (picked.length >= 10) break;
        if (!picked.includes(card)) picked.push(card);
    }
    return picked.map((card, index) => ({
        id: `cal-${String(index + 1).padStart(2, '0')}-${card.id}`.slice(0, 48),
        stake: card.stake,
        minor: card.minor,
        title: card.title,
        effects: card.effects.map(effect => ({ ...effect })),
        mustDepict: card.mustDepict,
        intensity: card.intensity ?? 'mild',
    }));
}

export function stockFinale(ctx, cast) {
    const fills = words(ctx, cast);
    return FINALE_SKELETON.map(entry => ({
        id: `fin-${entry.key}`,
        skill: entry.skill,
        skills: [...entry.skills],
        stakes: [...entry.stakes],
        reward: ['progress'],
        flagOnSuccess: GOAL_FLAG,
        text: cap(fill(entry.text, fills)),
    }));
}

export function stockFacts(ctx, cast) {
    const fills = words(ctx, cast);
    const lines = [
        `${ctx.premise.setting}.`,
        'The trouble began long before anyone admits.',
        '{ally} has been covering for someone.',
        'The old records at {place1} were altered.',
        '{foe} is not acting alone.',
        'There is a hidden way into {place5}.',
        '{sceptic} saw the first sign and was not believed.',
        'The threat can be ended, but not without a price.',
        'Someone close by profits from {threat}.',
    ];
    return lines.map((line, index) => ({
        id: `f${index}`,
        text: cap(capital(fill(line, fills)), 200),
        hidden: index > 0,
    }));
}

export function stockEncounters(ctx, locations) {
    const enemies = ctx.genre.enemyArchetypes;
    const byTemplate = template => enemies.filter(entry => entry.template === template);
    const pick = (template, label) => {
        const list = byTemplate(template).length ? byTemplate(template) : enemies;
        return list[drawIndex(ctx.seed, label, list.length)];
    };
    const enemy = (archetype, template, count, extra = {}) => ({
        template,
        name: cap(capital(archetype.name), 48),
        count,
        tags: [slugify(archetype.id, 'foe')],
        weak: extra.weak ?? [],
        resist: extra.resist ?? [],
    });
    const leader = pick('elite', 'enc-leader');
    const minion = pick('minion', 'enc-minion');
    const rival = pick('elite', 'enc-rival');
    const runner = pick('skirmisher', 'enc-runner');
    return [
        {
            id: 'enc-first-blood',
            title: cap(`Trouble at ${locations[0].name}`, 60),
            prompt: cap(`${capital(leader.name)} and their followers block the way at ${locations[0].name}.`, 200),
            act: 1,
            location: locations[0].id,
            frame: 'fight',
            risk: 'high',
            enemies: [enemy(leader, 'elite', 1, { weak: ['ranged'] }), enemy(minion, 'minion', 2)],
            escape: 'standard',
            onYield: 'foes_yielded',
            captureBranch: 'taken_captive',
            rewards: {
                objective: 2,
                flag: 'foes_scattered',
                fact: 'f1',
                loot: { key: 'battle-trophy', id: 'battle-trophy', name: cap(`${capital(leader.name)}'s weapon`, 48), tags: ['tool'], bonus: { skill: 'melee', value: 5 }, uses: null },
            },
            arena: {
                tags: [...locations[0].tags],
                hazard: null,
                affordances: [
                    { id: 'topple', label: 'Topple the cover', text: 'Shove the nearest cover onto them', skill: 'athletics', band: 'standard', effect: { on: 'foe', harm: 'light', status: 'staggered' } },
                    { id: 'snare', label: 'Snare their legs', text: 'Snag a loose line or cable round their legs', skill: 'tinker', band: 'hard', effect: { on: 'foe', status: 'pinned' } },
                    { id: 'glare', label: 'Blind them', text: 'Throw light or grit into their eyes', skill: 'notice', band: 'standard', effect: { on: 'foes', status: 'marked' } },
                ],
            },
        },
        {
            id: 'enc-showdown',
            title: cap(`The Stand at ${locations[3].name}`, 60),
            prompt: cap(`${capital(rival.name)} holds ${locations[3].name} and will not simply let you pass.`, 200),
            act: 2,
            location: locations[3].id,
            frame: 'showdown',
            risk: 'high',
            enemies: [enemy(rival, 'elite', 1, { weak: ['persuade'], resist: ['intimidate'] }), enemy(minion, 'minion', 2)],
            escape: 'standard',
            onYield: 'rivals_stood_aside',
            captureBranch: null,
            rewards: { objective: 2, flag: 'rivals_stood_aside', fact: 'f3' },
            objective: { label: 'Slip past', text: 'Slip past while they argue among themselves', skill: 'stealth', band: 'standard', need: 3 },
            arena: {
                tags: [...locations[3].tags],
                hazard: null,
                affordances: [
                    { id: 'unnerve', label: 'Unnerve them', text: 'Tell them what you know about what is coming', skill: 'lore', band: 'standard', effect: { on: 'foes', status: 'frightened' } },
                    { id: 'hold', label: 'Hold the doorway', text: 'Plant yourself in the doorway and refuse to move', skill: 'defence', band: 'standard', effect: { on: 'self', guard: 6 } },
                ],
            },
        },
        {
            id: 'enc-pursuit',
            title: cap(`Pursuit through ${locations[2].name}`, 60),
            prompt: cap(`${capital(runner.name)} gives chase through ${locations[2].name}.`, 200),
            act: 2,
            location: locations[2].id,
            frame: 'chase',
            risk: 'high',
            enemies: [enemy(runner, 'skirmisher', 2, { weak: ['survival'] })],
            escape: 'hard',
            onYield: null,
            captureBranch: null,
            rewards: { objective: 2, fact: 'f5' },
            objective: { label: 'Cut them off', text: 'Take the side way and get ahead of them', skill: 'survival', band: 'standard', need: 3 },
            arena: {
                tags: [...locations[2].tags],
                hazard: null,
                affordances: [
                    { id: 'high-ground', label: 'Take the high ground', text: 'Scramble up where they cannot follow fast', skill: 'athletics', band: 'standard', effect: { on: 'self', status: 'advantage' } },
                    { id: 'trip', label: 'Trip the leader', text: 'Send something tumbling into the leader\'s path', skill: 'tinker', band: 'standard', effect: { on: 'foe', harm: 'light', status: 'weakened' } },
                ],
            },
        },
    ];
}

/** One bestiary entry per kind of foe the encounters field, in first-seen order. */
export function stockBestiary(ctx, encounters) {
    const seen = new Map();
    for (const encounter of encounters) {
        for (const enemy of encounter.enemies ?? []) {
            const key = enemy.name.toLowerCase();
            if (seen.has(key)) continue;
            const archetype = ctx.genre.enemyArchetypes.find(entry => capital(entry.name).toLowerCase() === key);
            seen.set(key, {
                id: `b-${slugify(enemy.name, `foe-${seen.size + 1}`)}`,
                template: enemy.template,
                name: enemy.name,
                look: cap(archetype?.about ?? `${enemy.name}, the kind of trouble ${ctx.places[0].name} knows too well`, 160),
                tags: [...(enemy.tags ?? [])],
                weak: [...(enemy.weak ?? [])],
                resist: [...(enemy.resist ?? [])],
                intents: [...new Set((ENEMY_TEMPLATES[enemy.template]?.pattern ?? []).map(entry => entry.kind))],
            });
        }
    }
    return [...seen.values()];
}

export function stockAllies(ctx) {
    const archetypes = seededOrder(ctx.seed, 'striker', ctx.genre.allyArchetypes);
    const archetype = archetypes.at(-1);
    const name = cap(ctx.people[STOCK_CAST] ?? capital(archetype.name), 48);
    return [{
        id: memberIdFor(`ally-${name}`, 'ally-striker'),
        name,
        role: 'striker',
        joinsAct: 1,
        loyalty: 5,
        about: cap(archetype.about ?? `${capital(archetype.name)} who joins the fight`, 200),
    }];
}

function trustFlagFor(id) {
    return `${id.replace(/-/g, '_').slice(0, 20)}_trusts_you`;
}

export function stockFlags(cast) {
    const ally = cast.find(entry => entry.slot === 'ally');
    const trust = trustFlagFor(ally.id);
    return {
        trust,
        secret: 'secret_learned',
        list: [
            { id: GOAL_FLAG, label: 'The goal is won' },
            { id: trust, label: cap(`${ally.name} trusts you`, 60) },
            { id: 'secret_learned', label: 'You learned the secret' },
            { id: 'foes_scattered', label: 'The first foes are scattered' },
            { id: 'foes_yielded', label: 'The first foes surrendered' },
            { id: 'taken_captive', label: 'You were taken captive' },
            { id: 'rivals_stood_aside', label: 'The rivals stood aside' },
        ],
    };
}

export function stockEndings(ctx, flags) {
    const flavour = ctx.genre.endingsFlavour;
    const place0 = ctx.places[0].name;
    const place5 = ctx.places[5].name;
    return [
        { id: 'end-triumph', class: 'triumph', priority: 10, title: cap(`The Whole Truth of ${place5}`, 60), when: { all: [{ flag: GOAL_FLAG }, { flag: flags.secret }] }, epilogueFacts: [flavour.triumph] },
        { id: 'end-victory', class: 'victory', priority: 10, title: cap(`Dawn over ${place0}`, 60), when: { all: [{ flag: GOAL_FLAG }, { flag: flags.trust }] }, epilogueFacts: [flavour.victory] },
        { id: 'end-pyrrhic', class: 'pyrrhic', priority: 10, title: cap(`What ${place5} Cost`, 60), when: { all: [{ flag: GOAL_FLAG }, { stat: 'scars', op: '>=', value: 1 }] }, epilogueFacts: [flavour.pyrrhic] },
        { id: 'end-defeat', class: 'defeat', priority: 5, title: cap(`${place0} Falls`, 60), when: { not: { flag: GOAL_FLAG } }, epilogueFacts: [flavour.defeat] },
    ];
}

export function stockPublic(ctx) {
    return {
        title: ctx.title,
        pitch: ctx.pitch,
        setting: ctx.premise.setting,
        playerRole: ctx.premise.playerRole,
        objective: ctx.premise.objective,
        cover: ctx.cover ?? `bk-art/cover-${ctx.genre.id}`,
        genreLabel: ctx.genre.label,
    };
}

export function stockDigest(ctx) {
    return cap(`${ctx.premise.setting}. The player is ${ctx.premise.playerRole}. ${ctx.premise.objective}. The threat: ${ctx.premise.threat}.`, 600);
}

/** Every stock part, keyed by the worldgen part it replaces. */
export function stockParts(input) {
    const ctx = stockContext(input);
    const cast = stockCast(ctx);
    const flags = stockFlags(cast);
    const locations = stockLocations(ctx, cast, flags);
    const loot = stockLoot(ctx);
    const encounters = stockEncounters(ctx, locations);
    return {
        ctx,
        core: { public: stockPublic(ctx), digest: stockDigest(ctx), flags: flags.list },
        cast,
        locations,
        acts: stockActs(ctx, locations, loot),
        calamities: stockCalamities(ctx),
        finale: stockFinale(ctx, cast),
        facts: stockFacts(ctx, cast),
        encounters,
        bestiary: stockBestiary(ctx, encounters),
        allies: stockAllies(ctx),
        endings: stockEndings(ctx, flags),
    };
}

/**
 * Joins parts into a bk.world/1 record; cast slot markers are dropped. The
 * world's puzzle leads are drawn last, from the finished places and people.
 */
export function assembleWorld(parts, { source = 'stock', stockUsed = [], madeBy = { kind: 'stock' } } = {}) {
    const world = {
        schema: 'bk.world/1',
        public: { ...parts.core.public },
        sealed: {
            digest: parts.core.digest,
            locations: parts.locations,
            cast: parts.cast.map(({ slot, ...entry }) => entry),
            acts: parts.acts,
            flags: parts.core.flags,
            allies: parts.allies,
            encounters: parts.encounters,
            bestiary: parts.bestiary ?? [],
            endings: parts.endings,
            calamities: parts.calamities,
            finale: parts.finale,
            facts: parts.facts,
            loreDigest: '',
            researchDigest: '',
        },
        checks: { source, stockUsed: [...stockUsed] },
        madeBy,
    };
    world.sealed.puzzles = Array.isArray(parts.puzzles) ? parts.puzzles : stockPuzzles(world.sealed);
    return world;
}

/** A whole world from stock parts only: deterministic for the same input. */
export function stockWorld(input) {
    const parts = stockParts(input);
    const world = assembleWorld(parts, { stockUsed: ['all'] });
    world.checks.inputHash = sha256Hex(canonicalJson({ ...input, premise: input.premise ?? {} }));
    return deepFreeze(world);
}
