import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { QIG_STYLES } from '../../public/scripts/extensions/quick-image-gen/lib/styles.js';
import { deepFreeze } from './rules/canonical.js';
import { OPEN_TABLE, OPEN_TABLE_ID } from './rules/open-table.js';
import { SIGNATURE_IDS, signatureFor } from './rules/signature.js';
import { ATTRIBUTES, SKILLS, STAKES, STATUSES } from './rules/tables/v1.js';

export const GENRE_SCHEMA = 'bk.genre/1';
export const GENRES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'default', 'content', 'boxes-and-kitties', 'genres');
export const BUNDLED_GENRE_IDS = Object.freeze([
    'high-fantasy',
    'dark-fantasy',
    'cosmic-horror',
    'gothic-horror',
    'cyberpunk',
    'space-opera',
    'post-apocalypse',
    'noir-detective',
    'weird-west',
    'pirate-seas',
    'steampunk',
    'urban-fantasy',
    'wuxia',
    'survival-wilderness',
    'heist-caper',
    'cosy-mystery',
]);
// Genres only a kamige uses. They are found by name but never listed, so
// campaign setup, the gallery and 'Surprise me' are the same without them.
export const KAMIGE_GENRE_IDS = Object.freeze(['romance']);
export const DECK_SIZE = 20;
export const MIN_MINOR_CARDS = 4;
export const SECONDARY_DECK_SHARE = 10;
export const INTENSITIES = Object.freeze(['mild', 'dark', 'grim']);
export const QIG_STYLE_IDS = Object.freeze(Object.keys(QIG_STYLES));
export const ENDING_CLASSES = Object.freeze(['triumph', 'victory', 'pyrrhic', 'defeat', 'broken', 'death']);
export const ENEMY_TEMPLATES = Object.freeze(['minion', 'skirmisher', 'elite']);

const SLUG = /^[a-z][a-z0-9-]{1,47}$/;
const CARD_ID = /^[a-z][a-z0-9-]{1,47}$/;
const CARD_STATUSES = Object.keys(STATUSES);

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max, min = 1) {
    return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function textList(value, { min, max, each }) {
    return Array.isArray(value) && value.length >= min && value.length <= max && value.every(entry => text(entry, each));
}

/**
 * Checks one Calamity card effect against the closed list a card may use.
 * Cards only ever cost the player: positive Health or Resolve is not allowed.
 */
export function cardEffectErrors(effect) {
    if (!isPlainObject(effect)) return ['effect_shape'];
    switch (effect.type) {
        case 'status.add':
            return CARD_STATUSES.includes(effect.id) ? [] : ['effect_status'];
        case 'doom':
            return Number.isInteger(effect.value) && effect.value >= 1 && effect.value <= 2 ? [] : ['effect_value'];
        case 'health':
            return Number.isInteger(effect.value) && effect.value <= -1 && effect.value >= -8 ? [] : ['effect_value'];
        case 'resolve':
            return Number.isInteger(effect.value) && effect.value <= -1 && effect.value >= -6 ? [] : ['effect_value'];
        case 'supplies':
            return Number.isInteger(effect.value) && effect.value <= -1 && effect.value >= -3 ? [] : ['effect_value'];
        case 'item.lose':
        case 'item.damage':
            return effect.pick === 'best-tool' ? [] : ['effect_pick'];
        default:
            return ['effect_type'];
    }
}

/**
 * Checks one complication card. Returns a list of error codes.
 */
export function cardErrors(card) {
    const errors = [];
    if (!isPlainObject(card)) return ['card_shape'];
    if (!CARD_ID.test(card.id ?? '')) errors.push('card_id');
    if (!STAKES.includes(card.stake)) errors.push('card_stake');
    if (typeof card.minor !== 'boolean') errors.push('card_minor');
    if (!text(card.title, 60)) errors.push('card_title');
    if (!text(card.mustDepict, 200)) errors.push('card_depict');
    if (card.intensity !== undefined && !INTENSITIES.includes(card.intensity)) errors.push('card_intensity');
    if (!Array.isArray(card.effects) || card.effects.length < 1 || card.effects.length > 3) {
        errors.push('card_effects');
    } else {
        for (const effect of card.effects) errors.push(...cardEffectErrors(effect));
    }
    return errors;
}

function archetypeErrors(list, code, { min, templates }) {
    if (!Array.isArray(list) || list.length < min || list.length > 12) return [code];
    const ids = new Set();
    for (const entry of list) {
        if (!isPlainObject(entry) || !SLUG.test(entry.id ?? '') || !text(entry.name, 48) || ids.has(entry.id)) return [code];
        if (templates && !templates.includes(entry.template)) return [code];
        if (entry.about !== undefined && !text(entry.about, 200)) return [code];
        ids.add(entry.id);
    }
    return [];
}

/**
 * Validates a genre pack against bk.genre/1 (07 §7.2.1).
 * @param {unknown} pack
 * @param {{fileId?: string}} [options]
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateGenre(pack, { fileId } = {}) {
    const errors = [];
    if (!isPlainObject(pack)) return { ok: false, errors: ['not_an_object'] };
    if (pack.schema !== GENRE_SCHEMA) errors.push('schema');
    if (!SLUG.test(pack.id ?? '')) errors.push('id');
    if (fileId && pack.id !== fileId) errors.push('id_file');
    if (!text(pack.label, 40)) errors.push('label');
    if (!text(pack.pitch, 240)) errors.push('pitch');
    if (!textList(pack.toneWords, { min: 3, max: 8, each: 24 })) errors.push('toneWords');
    if (!text(pack.narrationGuide, 600)) errors.push('narrationGuide');

    const skills = Array.isArray(pack.skills) ? pack.skills : [];
    if (skills.length !== 3) errors.push('skills_count');
    const skillIds = new Set();
    for (const skill of skills) {
        if (!isPlainObject(skill) || !SLUG.test(skill.id ?? '') || SKILLS[skill.id] || skillIds.has(skill.id)) errors.push('skill_id');
        else skillIds.add(skill.id);
        if (!text(skill?.label, 24)) errors.push('skill_label');
        if (!ATTRIBUTES.includes(skill?.attribute)) errors.push('skill_attribute');
    }

    const vitals = pack.vitalLabels;
    if (!isPlainObject(vitals) || !['health', 'resolve', 'supplies'].every(key => text(vitals[key], 24))) errors.push('vitalLabels');
    const clocks = pack.clockLabels;
    if (!isPlainObject(clocks) || !['doom', 'objective'].every(key => text(clocks[key], 32))) errors.push('clockLabels');
    if (!Array.isArray(pack.statusPool) || pack.statusPool.length < 3 || pack.statusPool.some(id => !STATUSES[id])) errors.push('statusPool');

    const mechanics = pack.mechanics;
    if (!isPlainObject(mechanics)) {
        errors.push('mechanics');
    } else {
        if (!SIGNATURE_IDS.includes(mechanics.signatureRule)) errors.push('signatureRule');
        if (!(typeof mechanics.doomRate === 'number' && mechanics.doomRate >= 0.5 && mechanics.doomRate <= 1.5)) errors.push('doomRate');
        const mix = mechanics.harmMix;
        const mixOk = isPlainObject(mix)
            && Object.keys(mix).every(key => key === 'health' || key === 'resolve')
            && [mix.health, mix.resolve].every(value => typeof value === 'number' && value >= 0 && value <= 1)
            && Math.abs(mix.health + mix.resolve - 1) < 1e-9;
        if (!mixOk) errors.push('harmMix');
        if (mechanics.startingSupplies !== undefined && !(Number.isInteger(mechanics.startingSupplies) && mechanics.startingSupplies >= 0 && mechanics.startingSupplies <= 4)) {
            errors.push('startingSupplies');
        }
    }

    const deck = Array.isArray(pack.complicationDeck) ? pack.complicationDeck : [];
    if (deck.length !== DECK_SIZE) errors.push('deck_size');
    if (deck.filter(card => card?.minor === true).length < MIN_MINOR_CARDS) errors.push('deck_minor');
    const cardIds = new Set();
    for (const card of deck) {
        for (const code of cardErrors(card)) errors.push(code);
        if (cardIds.has(card?.id)) errors.push('card_duplicate');
        cardIds.add(card?.id);
    }
    if (!STAKES.every(stake => deck.some(card => card?.stake === stake))) errors.push('deck_stakes');

    errors.push(...archetypeErrors(pack.enemyArchetypes, 'enemyArchetypes', { min: 3, templates: ENEMY_TEMPLATES }));
    errors.push(...archetypeErrors(pack.allyArchetypes, 'allyArchetypes', { min: 2 }));
    if (!textList(pack.lootTheme, { min: 3, max: 12, each: 40 })) errors.push('lootTheme');
    if (!textList(pack.locationSeeds, { min: 6, max: 16, each: 48 })) errors.push('locationSeeds');
    const names = pack.namingBank;
    if (!isPlainObject(names) || !textList(names.people, { min: 8, max: 60, each: 40 }) || !textList(names.places, { min: 6, max: 60, each: 40 })) {
        errors.push('namingBank');
    }
    const flavour = pack.endingsFlavour;
    if (!isPlainObject(flavour) || !ENDING_CLASSES.every(key => text(flavour[key], 200))
        || (flavour.forfeit !== undefined && !text(flavour.forfeit, 200))) {
        errors.push('endingsFlavour');
    }

    const art = pack.art;
    if (!isPlainObject(art)) {
        errors.push('art');
    } else {
        if (!QIG_STYLE_IDS.includes(art.qigStyle)) errors.push('qigStyle');
        if (!textList(art.promptFragments, { min: 2, max: 12, each: 80 })) errors.push('promptFragments');
        if (!textList(art.negativeFragments, { min: 1, max: 12, each: 80 })) errors.push('negativeFragments');
        if (!textList(art.backgroundSet, { min: 1, max: 16, each: 48 })) errors.push('backgroundSet');
        if (!textList(art.spriteSet, { min: 1, max: 16, each: 48 })) errors.push('spriteSet');
        const tint = art.atmosphere;
        const tintOk = isPlainObject(tint)
            && Number.isInteger(tint.hue) && tint.hue >= 0 && tint.hue <= 359
            && typeof tint.strength === 'number' && tint.strength >= 0 && tint.strength <= 1;
        if (!tintOk) errors.push('atmosphere');
    }

    const content = pack.content;
    if (!isPlainObject(content) || !Array.isArray(content.allowed) || !content.allowed.length
        || content.allowed.some(level => !INTENSITIES.includes(level)) || !content.allowed.includes(content.defaultIntensity)) {
        errors.push('content');
    }
    return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/**
 * Reads every bundled pack. Packs that fail validation are left out and
 * listed in `rejected`, so one broken file never stops the Hall.
 */
export function loadGenres(dir = GENRES_DIR, ids = BUNDLED_GENRE_IDS) {
    const genres = {};
    const rejected = [];
    for (const id of ids) {
        let pack;
        try {
            pack = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
        } catch (error) {
            rejected.push({ id, errors: [error?.code === 'ENOENT' ? 'missing' : 'unreadable'] });
            continue;
        }
        const result = validateGenre(pack, { fileId: id });
        if (result.ok) genres[id] = pack;
        else rejected.push({ id, errors: result.errors });
    }
    return { genres: deepFreeze(genres), rejected: Object.freeze(rejected) };
}

const LOADED = loadGenres();

export const GENRES = LOADED.genres;
export const REJECTED_GENRES = LOADED.rejected;
export const KAMIGE_GENRES = loadGenres(GENRES_DIR, KAMIGE_GENRE_IDS).genres;

// The rules-only kit for the player's own world. It is never listed as a
// style pack, so it is never offered or picked by name.
const OPEN = validateGenre(OPEN_TABLE).ok ? deepFreeze(structuredClone(OPEN_TABLE)) : null;

export function genreFor(id) {
    const genre = id === OPEN_TABLE_ID ? OPEN : GENRES[id] ?? KAMIGE_GENRES[id];
    if (!genre) throw new RangeError(`Unknown genre: ${id}`);
    return genre;
}

/** A written genre pack, a kamige's own included; undefined for the open table and unknown ids. */
export function knownGenre(id) {
    return GENRES[id] ?? KAMIGE_GENRES[id];
}

// Whether a campaign may use this genre: the kamige-only ones are left out.
export function hasCampaignGenre(id) {
    return hasGenre(id) && !Object.hasOwn(KAMIGE_GENRES, id);
}

export function hasGenre(id) {
    return (id === OPEN_TABLE_ID && Boolean(OPEN)) || Object.hasOwn(GENRES, id) || Object.hasOwn(KAMIGE_GENRES, id);
}

/**
 * A campaign plays the player's own world when it was begun with no style
 * pack. Campaigns saved before the split (no schema) always used a pack.
 */
export function isCustomWorld(frozen) {
    return frozen?.worldMode === 'custom' || (!frozen?.schema && frozen?.genre === OPEN_TABLE_ID);
}

/** The numbers and labels a campaign plays by. */
export function rulesFor(frozen) {
    return genreFor(frozen?.rulesKit || frozen?.genre || OPEN_TABLE_ID);
}

/** The art and tone pack the player chose by name, or null for their own world. */
export function styleFor(frozen) {
    if (isCustomWorld(frozen)) return null;
    const id = frozen?.schema >= 2 ? frozen?.stylePack : frozen?.genre;
    return id && hasGenre(id) && id !== OPEN_TABLE_ID ? genreFor(id) : null;
}

/**
 * Whether the table shows the player's own look: a custom world, or a saved
 * campaign switched to it. The GM keeps the classic dress and the stage stays
 * neutral unless the player picks an outfit or a picture.
 */
export function ownLook(frozen, table) {
    return isCustomWorld(frozen) || table?.ownLook === true;
}

/** The wardrobe key the GM outfit resolves against: 'custom' for an own look. */
export function lookKeyFor(frozen, table) {
    if (ownLook(frozen, table)) return 'custom';
    return frozen?.wardrobeGenre || frozen?.genre || null;
}

/**
 * The list the setup screen offers: public fields only.
 */
export function genreSummaries() {
    return Object.values(GENRES).map(genre => ({
        id: genre.id,
        label: genre.label,
        pitch: genre.pitch,
        toneWords: [...genre.toneWords],
        signature: { id: genre.mechanics.signatureRule, terms: signatureFor(genre.mechanics.signatureRule).terms },
        vitalLabels: { ...genre.vitalLabels },
        clockLabels: { ...genre.clockLabels },
        content: { defaultIntensity: genre.content.defaultIntensity, allowed: [...genre.content.allowed] },
        atmosphere: { ...genre.art.atmosphere },
    }));
}

/**
 * Cards a campaign may draw from: the primary deck plus half of the
 * secondary deck (07 §7.2.4), filtered by content intensity (07 §7.6).
 */
export function complicationPool(primaryId, { secondaryId = null, intensity = 'grim' } = {}) {
    const primary = genreFor(primaryId);
    const limit = INTENSITIES.indexOf(INTENSITIES.includes(intensity) ? intensity : 'grim');
    const allowed = card => INTENSITIES.indexOf(card.intensity ?? 'mild') <= limit;
    const cards = primary.complicationDeck.filter(allowed);
    if (secondaryId && secondaryId !== primaryId && hasGenre(secondaryId)) {
        const seen = new Set(cards.map(card => card.id));
        const extra = genreFor(secondaryId).complicationDeck.filter(card => allowed(card) && !seen.has(card.id));
        cards.push(...extra.slice(0, SECONDARY_DECK_SHARE));
    }
    return cards;
}
