// Applies cast colour inheritance (cast-colors.js) to the live registry of the open card, or
// of the open group chat, whose members take the colours their own cards already use.
import { clearSpeakerRegexCache } from './attribution.js';
import { CAST_INHERITED_FIELDS, findMemberColorEntry, findRegistryKeyForMember, getCastColorMembers, getCastMembers, getGroupColorMembers, getMissingCastAliases, getNewMemberAliases, getSoloCardsToLoad, matchCastSpeaker, matchColorMember, pickInheritedFields, planCastColorSync, setCastSpeakerResolver } from './cast-colors.js';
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
// Key -> { scope, color, baseColor }; they take the solo colour once it arrives, unless edited.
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

function isProvisional(key, scope) {
    const mark = provisionalEntries.get(key);
    const entry = characterColors[key];
    return !!mark && !!entry && mark.scope === scope?.key && entry.color === mark.color && entry.baseColor === mark.baseColor;
}

function needsSoloColour(member, scope) {
    const key = findRegistryKeyForMember(characterColors, member);
    return !key || isProvisional(key, scope);
}

function getPendingSoloCards(scope, skipMember) {
    return getSoloCardsToLoad({ members: scope.members, colorStore: readColorStore(), skipMember })
        .filter(avatar => !soloCardFiles.has(avatar));
}

function hasGroup(context) {
    return context?.groupId !== undefined && context?.groupId !== null && context?.groupId !== '';
}

/**
 * Whose colours the open chat inherits: a cast card's members (`cast`), or a group chat's
 * member cards and their casts (`group`). `characters` defaults to the library with every
 * solo card file read so far.
 * @returns {{ kind: 'cast'|'group', key: string, members: Array<{ member: object, sources: object[] }> }|null}
 */
function getColorScope(context = getContext(), characters = getLibrary(context)) {
    if (hasGroup(context)) {
        const group = Array.isArray(context.groups) ? context.groups.find(item => String(item?.id) === String(context.groupId)) : null;
        const members = group ? getGroupColorMembers(group, characters) : [];
        return members.length ? { kind: 'group', key: `group:${group.id}`, members } : null;
    }
    const character = getActiveCastCard(context);
    return character ? { kind: 'cast', key: character.avatar, members: getCastColorMembers(character, characters) } : null;
}

/** 'cast' on a cast card, 'group' in a group chat with members, otherwise null. */
export function getActiveColorScopeKind() {
    try {
        return getColorScope()?.kind ?? null;
    } catch {
        return null;
    }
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
 * Reads the solo card files the open cast card or group chat still needs. With `reload`, every
 * linked card without a colour in its own saved table is read again, so Refresh sees a newer file.
 * @returns {Promise<boolean>} Whether any file was read.
 */
export async function loadCastSoloCards({ reload = false } = {}) {
    const context = getContext();
    const scope = reload ? getColorScope(context, context.characters) : getColorScope(context);
    if (!scope) return false;
    const avatars = reload
        ? getSoloCardsToLoad({ members: scope.members, colorStore: readColorStore() })
        : getPendingSoloCards(scope, member => !needsSoloColour(member, scope));
    if (!avatars.length) return false;
    const cards = await Promise.all(avatars.map(readCardFile));
    avatars.forEach((avatar, index) => soloCardFiles.set(avatar, cards[index]));
    return cards.some(Boolean);
}

/**
 * The open single-character card when it declares a cast, otherwise null. Group chats take
 * their colours from getColorScope() instead.
 */
export function getActiveCastCard(context = getContext()) {
    if (hasGroup(context)) return null;
    const character = context?.characters?.[context?.characterId];
    return getCastMembers(character).length ? character : null;
}

export function activeCardHasCast() {
    return getActiveColorScopeKind() !== null;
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
 * First sight of a cast card or group chat: members it has no colour for take their own
 * card's colour, and every member entry learns the cast aliases. Saved member colours are never
 * replaced. Members whose card file is still unread wait (`pending`); read it with
 * loadCastSoloCards() and seed again. `live` repaints messages already on screen.
 * @returns {{ changed: boolean, seeded: string[], seededKeys: string[], pending: boolean }}
 */
export function seedCastColorsForActiveCard({ persist = true, live = false } = {}) {
    const scope = getColorScope();
    if (!scope) return { changed: false, seeded: [], seededKeys: [], pending: false };
    for (const [key, mark] of provisionalEntries) {
        if (mark.scope !== scope.key) provisionalEntries.delete(key);
    }
    const pendingAvatars = new Set(getPendingSoloCards(scope, member => !needsSoloColour(member, scope)));
    const plan = planCastColorSync({
        members: scope.members,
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
        } else if (item.action === 'update' && isProvisional(item.key, scope)) {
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
 * The Refresh cast colours and Refresh member colours buttons: every member whose own card has
 * a colour takes it again, overwriting the open chat's copy. Members without one keep theirs.
 * @returns {Promise<{ status: 'no-cast'|'card-changed'|'no-colours'|'updated', kind?: 'cast'|'group', updated: string[], skipped: string[] }>}
 */
export async function refreshCastColorsForActiveCard() {
    const start = getColorScope();
    if (!start) return { status: 'no-cast', updated: [], skipped: [] };
    await loadCastSoloCards({ reload: true });
    const scope = getColorScope();
    if (!scope) return { status: 'no-cast', kind: start.kind, updated: [], skipped: [] };
    // The card or group the button was pressed on was closed while its cards were read.
    if (scope.key !== start.key) return { status: 'card-changed', kind: start.kind, updated: [], skipped: [] };
    const plan = planCastColorSync({
        members: scope.members,
        colorStore: readColorStore(),
        registry: characterColors,
        mode: 'refresh',
        readCardColors,
    });
    const updates = plan.filter(item => item.action === 'create' || item.action === 'update');
    const skipped = plan.filter(item => item.action === 'keep' || item.action === 'skip').map(item => item.member.name);
    if (!updates.length) return { status: 'no-colours', kind: scope.kind, updated: [], skipped };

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
    return { status: 'updated', kind: scope.kind, updated, skipped };
}

function matchSpeaker(scope, context, name) {
    if (scope.kind === 'group') return matchColorMember(scope.members, name);
    const member = matchCastSpeaker(getActiveCastCard(context), name, context.characters);
    return member ? scope.members.find(item => item.member.name === member.name) ?? null : null;
}

/**
 * Detected speaker -> cast or group member. A reply that names a member by alias or by its own
 * card's name joins that member's entry instead of starting a second colour.
 */
function resolveCastSpeakerEntry(name, color, options = {}) {
    const context = getContext();
    const scope = getColorScope(context);
    if (!scope) return null;
    const matched = matchSpeaker(scope, context, name);
    if (!matched) return null;
    const { member, sources } = matched;
    const existingKey = findRegistryKeyForMember(characterColors, member);
    const extraNames = [name];
    if (existingKey) {
        const aliases = getMissingCastAliases(characterColors, existingKey, { name: member.name, aliases: [...(member.aliases || []), ...extraNames] });
        addAliases(existingKey, aliases);
        return { key: existingKey, entry: characterColors[existingKey], created: false };
    }
    const pendingAvatars = getPendingSoloCards(scope, other => other.name !== member.name);
    const pending = sources.some(source => pendingAvatars.includes(source.card?.avatar));
    const found = sources.length && !pending ? findMemberColorEntry({ sources, colorStore: readColorStore(), readCardColors }) : null;
    const fields = found ? pickInheritedFields(found.entry) : null;
    const aliases = getNewMemberAliases(characterColors, member, extraNames);
    const built = buildMemberEntry(member, fields, aliases, color, options.colorMode);
    if (!built) return null;
    characterColors[built.key] = built.entry;
    if (pending) provisionalEntries.set(built.key, { scope: scope.key, color: built.entry.color, baseColor: built.entry.baseColor });
    return { key: built.key, entry: built.entry, created: true };
}

setCastSpeakerResolver(resolveCastSpeakerEntry);
