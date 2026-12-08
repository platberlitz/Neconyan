// Applies cast colour inheritance (cast-colors.js) to the live registry of the open card.
import { clearSpeakerRegexCache } from './attribution.js';
import { CAST_INHERITED_FIELDS, findRegistryKeyForMember, findSoloColorEntry, getCastMembers, getMissingCastAliases, getNewMemberAliases, getSoloCardsToLoad, matchCastSpeaker, pickInheritedFields, planCastColorSync, resolveCastSolo, setCastSpeakerResolver } from './cast-colors.js';
import { saveHistory } from './history.js';
import { applyLiveColorChangesFromSnapshot, captureEffectiveColorSnapshot, repaintDomAfterCharacterDataChange } from './live-colors.js';
import { buildCharacterEntry } from './palettes.js';
import { injectPrompt } from './prompts.js';
import { getContext, getRequestHeaders } from './st-api.js';
import { characterColors, settings } from './state.js';
import { getUserColorDataStore, normalizeImportedColorsForApply, saveData } from './storage.js';
import { normalizeAliases } from './utils.js';

// The character list holds shallow cards without the colours saved in each file, so solo card
// files are read on demand. Avatar -> full card, or null when it could not be read.
const soloCardFiles = new Map();
// Member entries made from a reply's colour while their solo card file was still being read.
// Key -> { card, color, baseColor }; they take the solo colour once it arrives, unless edited.
const provisionalEntries = new Map();

function readCardColors(payload) {
    return normalizeImportedColorsForApply(payload?.colors, payload?.settings?.colorSchemaVersion ?? payload?.version);
}

function readColorStore() {
    try {
        return getUserColorDataStore();
    } catch {
        return {};
    }
}

function getLibrary(context) {
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    return characters.map(character => (character?.shallow && soloCardFiles.get(character.avatar)) || character);
}

function isProvisional(key, card) {
    const mark = provisionalEntries.get(key);
    const entry = characterColors[key];
    return !!mark && !!entry && mark.card === card?.avatar && entry.color === mark.color && entry.baseColor === mark.baseColor;
}

function needsSoloColour(member, card) {
    const key = findRegistryKeyForMember(characterColors, member);
    return !key || isProvisional(key, card);
}

function getPendingSoloCards(character, characters, skipMember) {
    return getSoloCardsToLoad({ character, characters, colorStore: readColorStore(), skipMember })
        .filter(avatar => !soloCardFiles.has(avatar));
}

async function readCardFile(avatar) {
    try {
        const response = await fetch('/api/characters/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar }),
        });
        if (!response.ok) return null;
        const card = await response.json();
        return card && typeof card === 'object' ? { ...card, avatar: card.avatar || avatar } : null;
    } catch {
        return null;
    }
}

/**
 * Reads the solo card files the open cast card still needs. With `reload`, every linked solo
 * card without a colour in its own saved table is read again, so Refresh sees a newer file.
 * @returns {Promise<boolean>} Whether any file was read.
 */
export async function loadCastSoloCards({ reload = false } = {}) {
    const context = getContext();
    const character = getActiveCastCard(context);
    if (!character) return false;
    const avatars = reload
        ? getSoloCardsToLoad({ character, characters: context.characters, colorStore: readColorStore() })
        : getPendingSoloCards(character, getLibrary(context), member => !needsSoloColour(member, character));
    if (!avatars.length) return false;
    const cards = await Promise.all(avatars.map(readCardFile));
    avatars.forEach((avatar, index) => soloCardFiles.set(avatar, cards[index]));
    return cards.some(Boolean);
}

/**
 * The open single-character card when it declares a cast, otherwise null. Group chats keep
 * their own member colours.
 */
export function getActiveCastCard(context = getContext()) {
    if (context?.groupId !== undefined && context?.groupId !== null && context?.groupId !== '') return null;
    const character = context?.characters?.[context?.characterId];
    return getCastMembers(character).length ? character : null;
}

export function activeCardHasCast() {
    try {
        return !!getActiveCastCard();
    } catch {
        return false;
    }
}

function buildMemberEntry(member, fields, aliases, color, colorMode = 'base') {
    const sourceBase = fields?.baseColor || null;
    let mode = colorMode === 'effective' ? 'effective' : 'base';
    if (fields) mode = sourceBase || !fields.color ? 'base' : 'effective';
    const built = buildCharacterEntry(member.name, {
        color: sourceBase || fields?.color || color,
        colorMode: mode,
        origin: fields ? 'import' : 'detected',
        avoidConflicts: fields ? false : undefined,
        style: fields?.style,
        font: fields?.font,
        gradient: fields?.gradient,
        gradientGenerator: fields?.gradientGenerator,
        aliases,
        ...(fields ? { locked: false } : {}),
        keep: settings.keepCardCharacter !== false,
        dialogueCount: 0,
    });
    return built.entry ? built : null;
}

function addAliases(key, aliases) {
    const entry = characterColors[key];
    if (!entry || !aliases.length) return false;
    const next = normalizeAliases([...(entry.aliases || []), ...aliases]);
    if (next.length === (entry.aliases || []).length) return false;
    entry.aliases = next;
    return true;
}

function copyInheritedFields(target, source) {
    for (const field of CAST_INHERITED_FIELDS) {
        target[field] = source[field];
    }
}

/**
 * First sight of a cast card: members the card has no colour for take their solo card's
 * colour, and every member entry learns the cast aliases. Saved member colours are never
 * replaced. Members whose solo card file is still unread wait (`pending`); read it with
 * loadCastSoloCards() and seed again. `live` repaints messages already on screen.
 * @returns {{ changed: boolean, seeded: string[], seededKeys: string[], pending: boolean }}
 */
export function seedCastColorsForActiveCard({ persist = true, live = false } = {}) {
    const context = getContext();
    const character = getActiveCastCard(context);
    if (!character) return { changed: false, seeded: [], seededKeys: [], pending: false };
    for (const [key, mark] of provisionalEntries) {
        if (mark.card !== character.avatar) provisionalEntries.delete(key);
    }
    const characters = getLibrary(context);
    const pendingAvatars = new Set(getPendingSoloCards(character, characters, member => !needsSoloColour(member, character)));
    const plan = planCastColorSync({
        character,
        characters,
        colorStore: readColorStore(),
        registry: characterColors,
        mode: 'refresh',
        readCardColors,
        pendingAvatars,
    });
    const previousKeys = Object.keys(characterColors);
    const snapshot = live ? captureEffectiveColorSnapshot(previousKeys) : null;
    let changed = false;
    const seeded = [];
    const seededKeys = [];
    for (const item of plan) {
        if (item.action === 'create') {
            const built = buildMemberEntry(item.member, item.fields, item.aliases);
            if (!built || characterColors[built.key]) continue;
            characterColors[built.key] = built.entry;
            seeded.push(item.member.name);
            seededKeys.push(built.key);
            changed = true;
        } else if (item.action === 'update' && isProvisional(item.key, character)) {
            const built = buildMemberEntry(item.member, item.fields, item.aliases);
            if (!built) continue;
            copyInheritedFields(characterColors[item.key], built.entry);
            addAliases(item.key, item.aliases);
            provisionalEntries.delete(item.key);
            seeded.push(item.member.name);
            changed = true;
        } else if (item.key) {
            changed = addAliases(item.key, item.aliases) || changed;
        }
    }
    if (changed) {
        clearSpeakerRegexCache();
        if (snapshot) {
            applyLiveColorChangesFromSnapshot(snapshot, [...new Set([...previousKeys, ...Object.keys(characterColors)])], { saveImmediately: true });
        }
        if (persist) saveData({ preserveEffectiveColors: true });
    }
    return { changed, seeded, seededKeys, pending: pendingAvatars.size > 0 };
}

/**
 * The Refresh cast colours button: every member whose solo card has a colour takes it again,
 * overwriting the card's copy. Members without a solo colour keep what they have.
 * @returns {Promise<{ status: 'no-cast'|'no-colours'|'updated', updated: string[], skipped: string[] }>}
 */
export async function refreshCastColorsForActiveCard() {
    const startCard = getActiveCastCard();
    if (!startCard) return { status: 'no-cast', updated: [], skipped: [] };
    await loadCastSoloCards({ reload: true });
    const context = getContext();
    const character = getActiveCastCard(context);
    if (!character) return { status: 'no-cast', updated: [], skipped: [] };
    // The card the button was pressed on was closed while its solo cards were read.
    if (character.avatar !== startCard.avatar) return { status: 'card-changed', updated: [], skipped: [] };
    const plan = planCastColorSync({
        character,
        characters: getLibrary(context),
        colorStore: readColorStore(),
        registry: characterColors,
        mode: 'refresh',
        readCardColors,
    });
    const updates = plan.filter(item => item.action === 'create' || item.action === 'update');
    const skipped = plan.filter(item => item.action === 'keep' || item.action === 'skip').map(item => item.member.name);
    if (!updates.length) return { status: 'no-colours', updated: [], skipped };

    const previousKeys = Object.keys(characterColors);
    const snapshot = captureEffectiveColorSnapshot(previousKeys);
    const updated = [];
    for (const item of updates) {
        const existing = item.key ? characterColors[item.key] : null;
        const built = buildMemberEntry(item.member, item.fields, item.aliases);
        if (!built) continue;
        if (existing) {
            copyInheritedFields(existing, built.entry);
            addAliases(item.key, item.aliases);
            provisionalEntries.delete(item.key);
        } else {
            characterColors[built.key] = built.entry;
        }
        updated.push(item.member.name);
    }
    for (const item of plan) {
        if (item.action === 'keep' && item.key) addAliases(item.key, item.aliases);
    }
    clearSpeakerRegexCache();
    applyLiveColorChangesFromSnapshot(
        snapshot,
        [...new Set([...previousKeys, ...Object.keys(characterColors)])],
        { saveImmediately: true },
    );
    saveHistory();
    saveData({ preserveEffectiveColors: true });
    injectPrompt();
    repaintDomAfterCharacterDataChange(0);
    return { status: 'updated', updated, skipped };
}

/**
 * Detected speaker -> cast member. A reply that names a member by alias or by the linked solo
 * card's name joins that member's entry instead of starting a second colour.
 */
function resolveCastSpeakerEntry(name, color, options = {}) {
    const context = getContext();
    const character = getActiveCastCard(context);
    if (!character) return null;
    const member = matchCastSpeaker(character, name, context.characters);
    if (!member) return null;
    const existingKey = findRegistryKeyForMember(characterColors, member);
    const extraNames = [name];
    if (existingKey) {
        const aliases = getMissingCastAliases(characterColors, existingKey, { name: member.name, aliases: [...(member.aliases || []), ...extraNames] });
        addAliases(existingKey, aliases);
        return { key: existingKey, entry: characterColors[existingKey], created: false };
    }
    const characters = getLibrary(context);
    const solo = resolveCastSolo(member, character, characters);
    const pending = !!solo && getPendingSoloCards(character, characters, other => other.name !== member.name).includes(solo.avatar);
    const found = solo && !pending ? findSoloColorEntry({ member, solo, colorStore: readColorStore(), readCardColors }) : null;
    const fields = found ? pickInheritedFields(found.entry) : null;
    const aliases = getNewMemberAliases(characterColors, member, extraNames);
    const built = buildMemberEntry(member, fields, aliases, color, options.colorMode);
    if (!built) return null;
    characterColors[built.key] = built.entry;
    if (pending) provisionalEntries.set(built.key, { card: character.avatar, color: built.entry.color, baseColor: built.entry.baseColor });
    return { key: built.key, entry: built.entry, created: true };
}

setCastSpeakerResolver(resolveCastSpeakerEntry);
