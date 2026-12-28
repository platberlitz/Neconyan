// Surprise Me (spec 7.5). Code draws every ingredient from the draft's own
// secret seed, so the same seed and press always give the same draw. One
// Architect call may then dress the draw in words; when it cannot, the
// template sentences below write a complete premise on their own. The draw,
// the premise and the twist stay on the server: the browser only ever sees
// the title, the pitch, the genre, the length and the cover.

import crypto from 'node:crypto';

import { KAMIGE_FOCUS } from './builder/kamige-parts.js';
import { BUNDLED_GENRE_IDS, GENRES, genreFor } from './genres.js';
import { OPEN_TABLE_ID } from './rules/open-table.js';
import { pickIndex, rollFor } from './rules/dice.js';
import { SCENARIO_SCHEMA } from './scenarios.js';
import { normaliseCustomPrompt } from './prompts/sanitise.js';
import { PROFILE_ID_PATTERN } from './model-routing.js';
import { MAX_ATTACHED_BOOKS } from './budget.js';

export const SURPRISE_SOURCE = 'surprise';
export const SURPRISE_BRIEF_MAX = 2000;
export const SECONDARY_CHANCE = 30;
export const SURPRISE_TIERS = Object.freeze(['housecat', 'alley-cat', 'feral']);
export const SURPRISE_PLACES = 6;
export const SURPRISE_CAPS = Object.freeze({ title: 80, pitch: 300, setting: 300, playerRole: 200, objective: 200, threat: 200 });

// {ally} {foe} {region} {place1} {place2} {place3} are filled from the draw.
export const SURPRISE_FRAMES = Object.freeze([
    { id: 'escort', title: 'The Road from {region}', hook: 'see {ally} safely from {place1} to {place3}', role: 'A guide sworn to keep {ally} alive', objective: 'Bring {ally} to {place3} before the road closes' },
    { id: 'siege', title: 'The Siege of {region}', hook: 'hold {place1} until help comes', role: 'The last defender anyone trusts', objective: 'Keep {place1} standing until the siege breaks' },
    { id: 'heist', title: 'The {region} Job', hook: 'take what {foe} keeps at {place3}', role: 'A thief with one last debt to pay', objective: 'Slip into {place3} and get out with the prize' },
    { id: 'investigation', title: 'The {region} Inquiry', hook: 'find out what really happened at {place2}', role: 'An investigator nobody asked for', objective: 'Name the truth behind what happened at {place2}' },
    { id: 'pilgrimage', title: 'The Pilgrimage to {region}', hook: 'walk the old way to {place3}', role: 'A pilgrim carrying a promise', objective: 'Reach {place3} and finish the rite' },
    { id: 'escape', title: 'Flight from {region}', hook: 'get out of {region} before {foe} closes it', role: 'A prisoner with a narrow window', objective: 'Escape {region} by way of {place3}' },
    { id: 'hunt', title: 'The Hunt for {foe}', hook: 'track {foe} through {place2} to its end', role: 'A hunter hired by {ally}', objective: 'Run {foe} to ground at {place3}' },
    { id: 'trial', title: 'The Trial at {region}', hook: 'prove {ally} innocent before the verdict', role: 'The only friend {ally} has left', objective: 'Clear the name of {ally} before the judgement' },
    { id: 'rescue', title: 'The Rescue at {region}', hook: 'bring {ally} back from {place3}', role: 'Someone who swore to come back', objective: 'Free {ally} from {place3}' },
    { id: 'delivery', title: 'The {region} Errand', hook: 'carry a sealed parcel to {place3} unopened', role: 'A courier who never asks', objective: 'Deliver the parcel to {place3} intact' },
    { id: 'defence', title: 'The Watch at {region}', hook: 'guard {place1} through the longest night', role: 'A watcher on the last wall', objective: 'Keep {place1} safe until morning' },
    { id: 'infiltration', title: 'The Masque at {region}', hook: 'pass as one of the faithful inside {place2}', role: 'An outsider wearing a borrowed name', objective: 'Learn what {foe} plans inside {place2} and leave alive' },
    { id: 'expedition', title: 'The {region} Expedition', hook: 'map the way past {place2} to {place3}', role: 'The expedition member who reads the land', objective: 'Reach {place3} and bring back proof' },
    { id: 'vendetta', title: 'The {region} Reckoning', hook: 'settle an old score with {foe}', role: 'Someone {foe} wronged long ago', objective: 'Make {foe} answer for it at {place3}' },
    { id: 'quarantine', title: 'Fever in {region}', hook: 'find the source of the sickness before {place1} falls', role: 'A healer stuck inside the cordon', objective: 'Stop the sickness at its source in {place2}' },
    { id: 'inheritance', title: 'The {region} Inheritance', hook: 'claim what was left to you at {place3}', role: 'An heir nobody expected', objective: 'Secure the inheritance waiting at {place3}' },
    { id: 'tournament', title: 'The {region} Contest', hook: 'win a contest {foe} means to rig', role: 'An outsider entered under protest', objective: 'Win the final round at {place3}' },
    { id: 'sabotage', title: 'Sabotage at {region}', hook: 'wreck what {foe} is building at {place3}', role: 'A saboteur working from the inside', objective: 'Break the work at {place3} before it is finished' },
    { id: 'return', title: 'Homecoming to {region}', hook: 'come home to {region} and set it right', role: 'Someone returning after years away', objective: 'Win {region} back from {foe}' },
    { id: 'negotiation', title: 'The {region} Accord', hook: 'broker peace between rivals at {place2}', role: 'An envoy both sides distrust', objective: 'Seal the accord at {place2} before it breaks' },
    { id: 'salvage', title: 'Salvage at {region}', hook: 'recover what was lost at {place3}', role: 'A salvager with a stake in the find', objective: 'Bring the lost thing back from {place3}' },
    { id: 'pursuit', title: 'The {region} Chase', hook: 'catch {foe} before they reach {place3}', role: 'The one person close behind {foe}', objective: 'Stop {foe} short of {place3}' },
    { id: 'haunting', title: 'The Haunting of {region}', hook: 'lay to rest whatever walks {place2}', role: 'Someone the dead seem to know', objective: 'Quiet what walks {place2} for good' },
    { id: 'uprising', title: 'The {region} Rising', hook: 'help the people of {region} throw off {foe}', role: 'A reluctant voice the crowd listens to', objective: 'Break the hold {foe} has on {region}' },
]);

export const THREAT_TYPES = Object.freeze([
    { id: 'cult', line: 'leads a circle of believers who want the same thing you do' },
    { id: 'tyrant', line: 'rules this place and will not share it' },
    { id: 'rival', line: 'wants the prize first and plays dirty' },
    { id: 'monster', line: 'is something that should not be walking about' },
    { id: 'plague', line: 'spreads a sickness nobody can name' },
    { id: 'conspiracy', line: 'pulls strings from behind friendly faces' },
    { id: 'curse', line: 'carries a curse that spreads to whoever comes close' },
    { id: 'storm', line: 'rides ahead of a storm that is closing in' },
    { id: 'machine', line: 'commands a machine that does not stop' },
    { id: 'betrayal', line: 'was once your friend and has not forgotten' },
    { id: 'debt', line: 'holds a debt that comes due tonight' },
    { id: 'hunger', line: 'is hungry, and this place is full of food' },
]);

export const TWIST_TYPES = Object.freeze([
    { id: 'patron', text: 'The one who sent you wants you to fail.' },
    { id: 'ally-false', text: '{ally} has been working for {foe} all along.' },
    { id: 'foe-right', text: '{foe} is trying to stop something worse.' },
    { id: 'prize-false', text: 'The prize everyone wants is a fake.' },
    { id: 'already-dead', text: 'Someone everyone talks about died long ago.' },
    { id: 'twins', text: 'There are two of {foe}, and only one is guilty.' },
    { id: 'you-did-it', text: 'You were here before and you started this.' },
    { id: 'sceptic-key', text: '{sceptic} holds the answer and does not know it.' },
    { id: 'clock-false', text: 'The deadline was invented to rush you.' },
    { id: 'place-alive', text: '{place3} itself is part of the danger.' },
    { id: 'old-pact', text: 'An old pact binds {foe} to {ally}.' },
    { id: 'heir', text: '{ally} is the rightful heir and is hunted for it.' },
    { id: 'double-cross', text: 'A second party waits to take everything at the end.' },
    { id: 'mercy', text: '{foe} can be turned, if someone listens.' },
    { id: 'price', text: 'Winning will cost something you did not mean to give.' },
    { id: 'echo', text: 'This has all happened before, and ended badly.' },
]);

function counterDraw(seed, draftId, roll) {
    let n = 0;
    return count => {
        n += 1;
        return pickIndex(rollFor(seed, draftId, roll, `surprise:${n}`), count);
    };
}

function chance(draw) {
    return draw(100) + 1;
}

function pickDistinct(draw, list, count) {
    const pool = [...new Set(list)];
    const picked = [];
    while (picked.length < count && pool.length) {
        picked.push(pool.splice(draw(pool.length), 1)[0]);
    }
    return picked;
}

function allowedGenres(genres) {
    const wanted = Array.isArray(genres) ? genres.filter(id => typeof id === 'string' && GENRES[id]) : [];
    return wanted.length ? BUNDLED_GENRE_IDS.filter(id => wanted.includes(id)) : BUNDLED_GENRE_IDS.filter(id => GENRES[id]);
}

/**
 * The account's Surprise Me connection: null (never chosen), { kind: 'prep' }
 * (the scenario prep model) or { kind: 'profile', profileId }.
 */
export function isSurpriseProfile(value) {
    if (value === null) return true;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (value.kind === 'prep') return keys.length === 1;
    return value.kind === 'profile' && keys.length === 2 && typeof value.profileId === 'string' && PROFILE_ID_PATTERN.test(value.profileId);
}

export function normaliseSurpriseProfile(value) {
    if (!isSurpriseProfile(value) || value === null) return null;
    return value.kind === 'prep' ? { kind: 'prep' } : { kind: 'profile', profileId: value.profileId };
}

/**
 * Cleans the Surprise Me options a request may carry.
 * @param {object} [options]
 * @param {string[]} [gmIds] Game Master ids the account can use
 */
export function surpriseOptions(options = {}, gmIds = []) {
    const genres = allowedGenres(options?.genres);
    const picked = {
        genres: genres.length === BUNDLED_GENRE_IDS.length ? [] : genres,
        gm: options?.gm === true && gmIds.length > 0,
        tier: options?.tier === true,
        ironcat: options?.tier === true && options?.ironcat === true,
    };
    // Surprise Me can run on its own saved connection profile; the account's
    // usual Preparation chain stays behind it.
    if (typeof options?.profileId === 'string' && PROFILE_ID_PATTERN.test(options.profileId)) {
        picked.profileId = options.profileId;
    }
    // A typed brief makes the surprise a directed one: the model writes the
    // whole premise from the brief, and a failure is shown rather than hidden.
    const instructions = typeof options?.instructions === 'string'
        ? normaliseCustomPrompt(options.instructions, SURPRISE_BRIEF_MAX)
        : '';
    if (!instructions) return picked;
    picked.instructions = instructions;
    if (options.random === true) picked.random = true;
    if (options.stock === true) picked.stock = true;
    const setup = options.setup;
    if (setup && typeof setup === 'object') {
        const books = Array.isArray(setup.lore?.books) ? setup.lore.books.filter(book => typeof book === 'string' && book).slice(0, MAX_ATTACHED_BOOKS) : [];
        const cast = setup.castSelection;
        const persona = setup.persona;
        picked.setup = {
            gmInStory: setup.gmInStory === true,
            ...(cast?.id ? { castSelection: { id: cast.id, revision: cast.revision, manifestHash: cast.manifestHash } } : {}),
            ...(books.length ? { lore: { books, pathfinder: setup.lore.pathfinder !== false } } : {}),
            ...(typeof persona?.id === 'string' && persona.id ? {
                persona: {
                    id: persona.id,
                    noteIds: Array.isArray(persona.noteIds) ? persona.noteIds.filter(id => typeof id === 'string' && id) : [],
                    ...(typeof persona.campaignNotes === 'string' && persona.campaignNotes.trim() ? { campaignNotes: persona.campaignNotes } : {}),
                },
            } : {}),
        };
    }
    return picked;
}

/**
 * Draws the ingredients of a surprise scenario. Pure: the same seed, draft id
 * and press always give the same draw.
 * @param {{seed: string, draftId: string, roll?: number, options?: object, gmIds?: string[]}} input
 */
export function drawSurprise({ seed, draftId, roll = 0, options = {}, gmIds = [] }) {
    const draw = counterDraw(seed, draftId, roll);
    const genres = allowedGenres(options.genres);
    // A typed brief is the player's own world: a style pack joins only when
    // they named one. The built-in sample keeps a drawn pack.
    const ownWorld = Boolean(options.instructions) && !options.stock && !options.genres?.length;
    const drawn = genres[draw(genres.length)];
    const genreId = ownWorld ? OPEN_TABLE_ID : drawn;
    const genre = genreFor(genreId);
    const others = BUNDLED_GENRE_IDS.filter(id => id !== genreId && GENRES[id]);
    const mixed = chance(draw) <= SECONDARY_CHANCE ? others[draw(others.length)] : null;
    const secondaryGenre = ownWorld ? null : mixed;
    const frame = SURPRISE_FRAMES[draw(SURPRISE_FRAMES.length)];
    const threat = THREAT_TYPES[draw(THREAT_TYPES.length)];
    const twist = TWIST_TYPES[draw(TWIST_TYPES.length)];
    const places = pickDistinct(draw, genre.locationSeeds, SURPRISE_PLACES);
    const region = genre.namingBank.places[draw(genre.namingBank.places.length)];
    const [ally, sceptic, foe] = pickDistinct(draw, genre.namingBank.people, 3);
    const allyKind = genre.allyArchetypes[draw(genre.allyArchetypes.length)].name;
    const foeKind = genre.enemyArchetypes[draw(genre.enemyArchetypes.length)].name;
    const lengthRoll = chance(draw);
    const length = lengthRoll <= 30 ? 'short' : lengthRoll <= 80 ? 'standard' : 'long';
    const tiers = options.ironcat ? [...SURPRISE_TIERS, 'ironcat'] : SURPRISE_TIERS;
    const tier = options.tier ? tiers[draw(tiers.length)] : null;
    const gm = options.gm && gmIds.length ? gmIds[draw(gmIds.length)] : null;
    return {
        roll,
        genre: genreId,
        secondaryGenre,
        frame: frame.id,
        threat: threat.id,
        twist: twist.id,
        places,
        region,
        cast: [
            { name: ally, kind: allyKind, slot: 'ally', disposition: 'wary' },
            { name: sceptic, kind: 'local', slot: 'sceptic', disposition: 'neutral' },
            { name: foe, kind: foeKind, slot: 'foe', disposition: 'hostile' },
        ],
        length,
        tier,
        gm,
    };
}

function capital(text) {
    return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function bare(text) {
    return String(text).replace(/^the\s+/i, '');
}

function article(text) {
    const word = String(text).trim();
    if (/^the\s/i.test(word)) return word.replace(/^The\s/, 'the ');
    return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word.toLowerCase()}`;
}

function cap(text, max) {
    const value = String(text).replace(/\s+/g, ' ').trim();
    if (value.length <= max) return value;
    const cut = value.slice(0, max);
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    return stop > max / 2 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' ')).trim()}.`;
}

function fill(template, draws) {
    const [ally, sceptic, foe] = draws.cast;
    const values = {
        ally: ally.name,
        sceptic: sceptic.name,
        foe: foe.name,
        region: draws.region,
        place1: `the ${draws.places[0]}`,
        place2: `the ${draws.places[3] ?? draws.places[1]}`,
        place3: `the ${draws.places[5] ?? draws.places.at(-1)}`,
    };
    return template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
}

function listed(items) {
    return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join('');
}

function sentence(text) {
    const value = capital(String(text).trim());
    return /[.!?]$/.test(value) ? value : `${value}.`;
}

/**
 * Writes a complete premise from the draw with fixed sentences, so Surprise Me
 * never fails outright.
 */
export function templateSurprise(draws) {
    const frame = SURPRISE_FRAMES.find(entry => entry.id === draws.frame) ?? SURPRISE_FRAMES[0];
    const threat = THREAT_TYPES.find(entry => entry.id === draws.threat) ?? THREAT_TYPES[0];
    const twist = TWIST_TYPES.find(entry => entry.id === draws.twist) ?? TWIST_TYPES[0];
    const foe = draws.cast[2];
    const genre = genreFor(draws.genre);
    const titleDraws = { ...draws, region: bare(draws.region), cast: draws.cast };
    const foeLine = `${foe.name}, ${article(foe.kind)}, ${threat.line}`;
    return {
        title: cap(capital(fill(frame.title, titleDraws)), SURPRISE_CAPS.title),
        pitch: cap(`${sentence(`Someone has to ${fill(frame.hook, draws)}, and it falls to you`)} ${sentence(foeLine)}`, SURPRISE_CAPS.pitch),
        setting: cap(`${sentence(`${capital(draws.region)}, by way of ${listed(draws.places.slice(0, 3).map(place => `the ${place}`))}`)} ${genre.pitch}`, SURPRISE_CAPS.setting),
        playerRole: cap(sentence(fill(frame.role, draws)), SURPRISE_CAPS.playerRole),
        objective: cap(sentence(fill(frame.objective, draws)), SURPRISE_CAPS.objective),
        threat: cap(`${sentence(foeLine)} ${sentence(fill(twist.text, draws))}`, SURPRISE_CAPS.threat),
    };
}

/**
 * What a surprise kamige starts from, drawn from its build's own seed: a genre,
 * a focus, and an idea only the model that writes it reads. Pure.
 */
export function kamigeSurprise(buildSeed, genres = []) {
    const seed = crypto.createHash('sha256').update(`surprise|${buildSeed}`).digest('hex');
    const draws = drawSurprise({ seed, draftId: 'kamige', options: { genres } });
    const words = templateSurprise(draws);
    const [first, second] = draws.cast;
    return {
        genre: draws.genre,
        focus: KAMIGE_FOCUS[pickIndex(rollFor(seed, 'kamige', 1, 'surprise:1'), KAMIGE_FOCUS.length)],
        idea: [
            'Write a story nobody has seen before from these ingredients. Change whatever a better story needs.',
            `Setting: ${words.setting}`,
            `The player: ${words.playerRole}`,
            `What they are after: ${words.objective}`,
            `What stands in the way: ${words.threat}`,
            `People who may appear: ${first.name} and ${second.name}.`,
        ].join('\n'),
    };
}

/**
 * Builds the sealed scenario a surprise draft plays.
 * @param {object} draws from drawSurprise
 * @param {object} words title, pitch and the four premise lines
 */
export function surpriseScenario(draws, words) {
    const genre = genreFor(draws.genre);
    return {
        schema: SCENARIO_SCHEMA,
        id: 'draft',
        source: SURPRISE_SOURCE,
        title: words.title,
        cover: null,
        genre: draws.genre,
        secondaryGenre: draws.secondaryGenre,
        pitch: words.pitch,
        length: draws.length,
        recommendedTier: draws.tier ?? 'alley-cat',
        content: { intensity: genre.content.defaultIntensity },
        premise: {
            setting: words.setting,
            playerRole: words.playerRole,
            objective: words.objective,
            threat: words.threat,
        },
        notes: words.notes ?? '',
        locks: { genre: false, length: false, tier: false },
        seeds: {
            locations: (words.places ?? draws.places).map(place => capital(place).slice(0, 48)),
            cast: words.locals ?? draws.cast.map(person => ({ name: person.name, role: person.kind === 'local' ? 'local' : person.kind.slice(0, 60), disposition: person.disposition })),
        },
        prebuiltWorld: null,
        spoilerSealed: true,
    };
}
