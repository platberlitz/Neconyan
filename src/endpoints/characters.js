import { checkStoryStudioMove, removeStoryStudioSidecar } from './story-studio.js';
import { assertMutableImagePath } from '../managed-image-files.js';
import { registerMemoryReclaimer } from '../memory-pressure.js';
import path from 'node:path';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fsPromises } from 'node:fs';
import { Buffer } from 'node:buffer';
import os from 'node:os';

import express from 'express';
import sanitize from 'sanitize-filename';
import yaml from 'yaml';
import _ from 'lodash';
import mime from 'mime-types';
import { Jimp, JimpMime } from '../jimp.js';
import { readBoundedJimp, safeCrop, safeCover } from '../jimp-safe.js';
import storage from 'node-persist';

import { AVATAR_WIDTH, AVATAR_HEIGHT, DEFAULT_AVATAR_PATH } from '../constants.js';

const AVATAR_CROP_MAX_DIMENSION = 4096;
import { default as validateAvatarUrlMiddleware, getFileNameValidationFunction } from '../middleware/validateFileName.js';
import { deepMerge, humanizedDateTime, tryParse, MemoryLimitedMap, getConfigValue, mutateJsonString, clientRelativePath, getUniqueName, recoverFileWritesInDirectorySync, recoverFileWriteSync, sanitizeSafeCharacterReplacements, tryWriteFileSync } from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.js';
import { parse, read, write } from '../character-card-parser.js';
import { readWorldInfoFile } from './worldinfo.js';
import { invalidateThumbnail, generateThumbnail, thumbnailVersion, thumbnailVersions } from './thumbnails.js';
import { importRisuSprites } from './sprites.js';
import { getUserDirectories } from '../users.js';
import { getChatInfo, roleplayNativeHost } from './chats.js';
import { removeSourceMemory } from '../mewmory/store.js';
import { ByafParser } from '../byaf.js';
import { assertUntrackedRoleplayFiles, roleplayAvatarOwner, roleplayError, roleplayLease, roleplayPathKey, saveRoleplayAccount, validRoleplayAvatar, withRoleplayAccount } from '../roleplay-store.js';
import { commitRoleplayLifecycleLocked, commitSingleChatWriteLocked, forgetRoleplayReceiptLocked, roleplayTrackedInstance } from '../roleplay-lifecycle.js';
import { assertNativeMediaTargetIdle } from '../generation/media-jobs.js';
import { readRoleplayChatLocked, readRoleplayEntityLocked, roleplayEntityContent } from '../generation/roleplay-source.js';
import { CharXParser, persistCharXAssets } from '../charx.js';
import { getSuspiciousEmptyCharacterDefinitionFields } from '../character-save-guard.js';
import { serverDirectory } from '../server-directory.js';
import { forgetSharedScratchpadsLocked, moveSharedScratchpadsLocked } from '../scratchpad/shared-sessions.js';
import { disposalOf, sendLitterboxError, settleFailedMove } from '../litterbox/disposal.js';
import { beginCharacterDeleteLocked, captureCharacter, finishCharacterDeleteLocked, LITTERBOX_KIND_HOOKS } from '../litterbox/kinds.js';
import { noteDeletedForGoodLocked } from '../litterbox/purge.js';
import { assertScratchpadAvatarWriteLocked } from '../scratchpad/images.js';
import { scratchpadAccountBase, withScratchpad } from '../scratchpad/store.js';
import { createFileSummaryCache, createLimiter, fileStatIdentity, sameFileStatIdentity } from '../file-summary-cache.js';
import { applyImportedCharacterPurrks } from '../purrks.js';
import { decodeServerImage } from '../media-codecs.js';
import { getCharacterChatName, getCharacterNickname, normalizeCharacterNickname } from '../character-names.js';
import { defaultSpriteFolderName } from '../../public/scripts/extensions/expressions/sprite-folder.js';
import { CHARACTER_CAST_EXTENSION_KEY, isUnknownCastVersion, normalizeCharacterCast } from '../../public/scripts/character-cast.js';
import { createEntityDateAdded, ensureEntityDateAdded, prepareEntityDateAddedMove, reconcileEntityDateAdded, removeEntityDateAdded, ENTITY_DATE_ADDED_FILE } from '../entity-date-added.js';
import { getEntityLastChat, prepareEntityLastChatMove, readEntityLastChats, removeEntityLastChat, setEntityLastChat } from '../entity-last-chat.js';
import {
    clearChatRecoveryState,
    createCharacterChatTarget,
    isChatRecoverable,
    markChatDeleted,
    parseChatJsonl,
    readChatJsonlStrict,
    runChatRecoveryBestEffort,
} from '../chat-recovery.js';
import {
    buildHomeCharacterCatalog,
    clearHomeCharacterMetadataCache,
    homeCharacterMetadataFromCard,
    installBundledHomeCharacter,
    loadHomeCharacterManifest,
} from '../home-characters.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

/**
 * Imports embedded Risu sprites without letting a bad sprite block the character itself.
 * @param {object} directories User directories
 * @param {object} data Character card data
 */
function importRisuSpritesSafely(directories, data) {
    try {
        importRisuSprites(directories, data);
    } catch (error) {
        console.warn('The character was imported without its embedded sprites:', error?.message ?? error);
    }
}

// With 100 MB limit it would take roughly 3000 characters to reach this limit
const memoryCacheCapacity = getConfigValue('performance.memoryCacheCapacity', '100mb');
const memoryCache = new MemoryLimitedMap(memoryCacheCapacity);

/**
 * A shallow card is rebuilt from every avatar whenever the list cache expires.
 * Keep the card-derived fields while the avatar's change-detection identity is
 * unchanged; chat statistics are recomputed per listing so a saved chat is never
 * stale. This is not a byte hash, and the card reader uses the same identity.
 */
const shallowCardCache = createFileSummaryCache({ maxBytes: 32 * 1024 * 1024, maxEntries: 4096 });
// Remember absence too: most cards are not bundled assistants. Keep only the
// two fields the picker and installer use, rather than retaining full cards.
const assistantMetadataCache = createFileSummaryCache({ maxBytes: 1024 * 1024, maxEntries: 4096 });
const CHARACTER_LIST_PROCESS_CONCURRENCY = 16;
// Stats for every character's chats share one bound, so a large library cannot
// start thousands of file stats at once during a list rebuild.
const CHARACTER_CHAT_STATS_CONCURRENCY = 32;
const CHARACTER_CHAT_STATS_PER_DIRECTORY = 8;
const characterChatStatLimit = createLimiter(CHARACTER_CHAT_STATS_CONCURRENCY);

/**
 * The shallow character list is requested many times per page load (home, search, tags,
 * editor refreshes). Rebuilding it re-reads and re-parses every card, so remember the
 * finished response for a short while and drop it as soon as a card is written.
 * @type {Map<string, {data: object[], probes: Map<string, object>, signature: string, expiresAt: number}>}
 */
const characterListCache = new Map();
registerMemoryReclaimer(() => {
    memoryCache.clear();
    shallowCardCache.clear();
    assistantMetadataCache.clear();
    clearHomeCharacterMetadataCache();
    characterListCache.clear();
});
const CHARACTER_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
const CHARACTER_LIST_CACHE_MAX_USERS = 8;

/**
 * Cheap signature of everything the shallow list is built from: the card
 * directory and the date-added sidecar. Two stat calls replace re-reading
 * and re-parsing every card, and any write that bypasses the explicit
 * invalidations below still changes one of them. The last-chat sidecar is
 * deliberately excluded: a chat switch would otherwise re-stat every chat
 * file of every character, so its pointer is overlaid fresh per request and
 * the switched character's stats are refreshed on the hit path instead.
 * @param {object} directories User directory map
 * @returns {string} Signature of the current inputs
 */
function characterListCacheSignature(directories) {
    const targets = [directories.characters,
        path.join(getEntityDateAddedRoot(directories), ENTITY_DATE_ADDED_FILE)];
    return targets.map(target => {
        try {
            const stat = fs.statSync(target);
            return `${stat.ino}:${stat.size}:${Math.round(stat.mtimeMs)}`;
        } catch {
            return '-';
        }
    }).join('|');
}

/**
 * Returns the cached shallow-list entry for a user, if it is still fresh. The entry
 * carries the list (with each card's own chat pointer as the fallback value) and the
 * last-chat probes taken when it was built.
 * @param {string} handle User handle
 * @param {object} directories User directory map
 * @returns {{data: object[], probes: Map<string, {chat: string, size: number|null, mtimeMs: number|null}>} | undefined}
 */
function getCharacterListCacheEntry(handle, directories) {
    const entry = characterListCache.get(handle);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now() || entry.signature !== characterListCacheSignature(directories)) {
        characterListCache.delete(handle);
        return undefined;
    }
    return entry;
}

/**
 * Snapshots the chat file named by each avatar's last-chat pointer BEFORE the list scan
 * starts, so a probe can never observe a save that the scan's statistics missed: the
 * probe may only lag the statistics behind it. A pointer with no chat file probes as
 * absent, so the hit path refreshes that character.
 * @param {object} directories User directory map
 * @param {string[]} avatars Avatar file names the list is built from
 * @param {Map<string, string>} lastChatByFile Last-chat pointers keyed by avatar file name
 * @returns {Map<string, {chat: string, size: number|null, mtimeMs: number|null}>}
 */
function buildCharacterListChatProbes(directories, avatars, lastChatByFile) {
    const probes = new Map();
    for (const avatar of avatars) {
        const chatName = lastChatByFile.get(avatar);
        if (typeof chatName !== 'string' || chatName === '') continue;
        try {
            const stat = fs.statSync(characterChatProbePath(directories, avatar, chatName));
            probes.set(avatar, { chat: chatName, size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
            probes.set(avatar, { chat: chatName, size: null, mtimeMs: null });
        }
    }
    return probes;
}

/**
 * Overlays the fresh last-chat pointer on freshly built characters without mutating
 * them. A missing pointer keeps the card's own value, matching the original
 * sidecar-over-card fallback.
 * @param {object[]} characters Freshly built characters
 * @param {Map<string, string>} lastChatByFile Last-chat pointers keyed by avatar file name
 * @returns {object[]} Characters for the response
 */
function overlayCharacterListChats(characters, lastChatByFile) {
    return characters.map(character => {
        const chatName = lastChatByFile.get(character.avatar);
        if (chatName === undefined || chatName === null || chatName === character.chat) return character;
        return { ...character, chat: chatName };
    });
}

/** Path of the chat file a last-chat pointer names. */
function characterChatProbePath(directories, avatar, chatName) {
    return path.join(directories.chats, avatar.replace('.png', ''), `${chatName}.jsonl`);
}

/**
 * Overlays the fresh last-chat pointer on every cached character and refreshes the chat
 * statistics of characters whose pointed chat file changed since the last listing.
 * Refreshed statistics and probes are published back into this cache entry, so repeated
 * hits serve the fresh values without rescanning; only a later change rescans again.
 * Cached rows keep the card's own chat pointer as the fallback and are replaced, never
 * mutated, because a row can be a shared shallow-card object.
 * @param {object} directories User directory map
 * @param {{data: object[], probes: Map<string, {chat: string, size: number|null, mtimeMs: number|null}>}} entry Cached list entry
 * @param {Map<string, string>} lastChatByFile Last-chat pointers keyed by avatar file name
 * @returns {Promise<object[]>} Characters for the response
 */
async function applyCharacterListChatOverlay(directories, entry, lastChatByFile) {
    const probes = entry.probes instanceof Map ? entry.probes : new Map();
    const pending = new Map();
    for (const character of entry.data) {
        const chatName = lastChatByFile.get(character.avatar);
        const probe = probes.get(character.avatar);
        if (typeof chatName !== 'string' && !probe) continue;
        if (!probe || probe.chat !== chatName) {
            pending.set(character, chatName);
            continue;
        }
        if (probe.size === null) {
            // The pointed chat was absent at the last refresh; rescan only once it appears.
            try {
                fs.statSync(characterChatProbePath(directories, character.avatar, probe.chat));
            } catch {
                continue;
            }
            pending.set(character, chatName);
            continue;
        }
        try {
            const stat = fs.statSync(characterChatProbePath(directories, character.avatar, probe.chat));
            if (stat.size === probe.size && stat.mtimeMs === probe.mtimeMs) continue;
        } catch { /* the pointed file is gone; refresh this character */ }
        pending.set(character, chatName);
    }

    await Promise.all([...pending].map(async ([character, chatName]) => {
        const avatar = character.avatar;
        try {
            const chatsDirectory = path.join(directories.chats, avatar.replace('.png', ''));
            // Sample the probe BEFORE the scan: it may then only lag the statistics
            // behind it. A save landing between the sample and the scan is already in
            // the fresh statistics and leaves a lagging probe, so the next hit
            // rechecks once instead of hiding the save until the TTL runs out.
            let probe = null;
            if (typeof chatName === 'string' && chatName !== '') {
                try {
                    const stat = fs.statSync(characterChatProbePath(directories, avatar, chatName));
                    probe = { chat: chatName, size: stat.size, mtimeMs: stat.mtimeMs };
                } catch {
                    probe = { chat: chatName, size: null, mtimeMs: null };
                }
            }
            const { chatSize, dateLastChat } = await calculateChatSize(chatsDirectory);
            // Publish the row and its probe as one coherent pair, and only while this
            // refresh still owns the row. A concurrent refresh that finished first has
            // already replaced the row with its own pair, so losing the identity check
            // here discards our statistics AND our probe together. Never publish a lone
            // probe: a newer probe over older statistics could hide a save until the
            // TTL runs out. Writes go to THIS entry object; a rebuild replaces the
            // entry wholesale, so they can never reach a newer entry.
            const index = entry.data.indexOf(character);
            if (index === -1) {
                return;
            }
            entry.data[index] = { ...character, chat_size: chatSize, date_last_chat: dateLastChat };
            if (probe) probes.set(avatar, probe);
            else probes.delete(avatar);
        } catch (error) {
            // A failed recheck keeps the cached statistics instead of failing the listing.
            console.error(`Could not refresh chat statistics: ${avatar}`, error);
        }
    }));

    return entry.data.map(character => {
        const chatName = lastChatByFile.get(character.avatar);
        if (chatName === undefined || chatName === null || chatName === character.chat) return character;
        return { ...character, chat: chatName };
    });
}

/**
 * Stores the shallow list for a user and evicts the oldest entry when the map is full.
 * The list keeps each card's own chat pointer as the fallback value; the fresh sidecar
 * pointer and chat statistics are overlaid per request on shallow copies.
 * @param {string} handle User handle
 * @param {object[]} data Shallow character list
 * @param {object} directories User directory map
 * @param {Map<string, object>} probes Last-chat file probes taken at build time
 * @returns {void}
 */
function setCharacterListCache(handle, data, directories, probes) {
    while (characterListCache.size >= CHARACTER_LIST_CACHE_MAX_USERS && !characterListCache.has(handle)) {
        const oldest = characterListCache.keys().next().value;
        if (oldest === undefined) break;
        characterListCache.delete(oldest);
    }
    characterListCache.set(handle, { data, probes: probes instanceof Map ? probes : new Map(), signature: characterListCacheSignature(directories),
        expiresAt: Date.now() + CHARACTER_LIST_CACHE_TTL_MS });
}

/**
 * Drops the cached list for a user after any card write.
 * @param {string} handle User handle
 * @returns {void}
 */
export function invalidateCharacterListCache(handle) {
    characterListCache.delete(handle);
}
// Some Android devices require tighter memory management
const isAndroid = process.platform === 'android';
// Use shallow character data for the character list
const useShallowCharacters = !!getConfigValue('performance.lazyLoadCharacters', true, 'boolean');
const useDiskCache = !!getConfigValue('performance.useDiskCache', true, 'boolean');
const isChatBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const BULK_MERGE_CONCURRENCY = 8;
const EXTENSION_UNSET_VALUE = '__@@UNSET@@__';
const forbiddenAvatarRegExp = path.sep === '/' ? /[/\x00]/ : /[/\x00\\]/;
const CHARACTER_EMPTY_DEFINITION_SAVE_OVERRIDE = 'allow_empty_definition_save';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const ASSISTANT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const ASSISTANT_MANIFEST_ROOT = path.join(serverDirectory, 'default', 'content', 'assistants');
const ASSISTANT_SPRITE_ROOT = 'Neconyan Assistants';
const ASSISTANT_MARKER = '.neconyan-assistant.json';
const ASSISTANT_EXPRESSION_NAMES = new Set([
    'admiration', 'amusement', 'anger', 'annoyance', 'approval', 'caring', 'confusion', 'curiosity',
    'desire', 'disappointment', 'disapproval', 'disgust', 'embarrassment', 'excitement', 'fear',
    'gratitude', 'grief', 'joy', 'love', 'nervousness', 'neutral', 'optimism', 'pride', 'realization',
    'relief', 'remorse', 'sadness', 'surprise',
]);
const assistantInstallLocks = new Map();
let assistantManifestVersion = 0;

function resolveContainedAssistantPath(root, filePath) {
    const realPath = fs.realpathSync(filePath);
    const relative = path.relative(fs.realpathSync(root), realPath);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error('Assistant files must stay inside their assigned directory');
    }
    return realPath;
}

/**
 * The manifest is bundled application data. Keep the public API driven by this
 * allow-list so request values can never become filesystem paths.
 */
function loadAssistantManifest() {
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(ASSISTANT_MANIFEST_ROOT, 'manifest.json'), 'utf8'));
        assistantManifestVersion = Number.isInteger(manifest.version) ? manifest.version : 0;
        const entries = new Map();
        for (const personality of Array.isArray(manifest.personalities) ? manifest.personalities : []) {
            if (!personality || typeof personality.id !== 'string' || !Array.isArray(personality.variants)) continue;
            for (const variant of personality.variants) {
                if (!variant || typeof variant.id !== 'string' || !ASSISTANT_ID_PATTERN.test(variant.id)) continue;
                const relativeFiles = {
                    card: variant.card,
                    portrait: variant.portrait,
                    expressions: variant.expressions,
                };
                if (!Object.values(relativeFiles).every(value => typeof value === 'string' && !path.isAbsolute(value))) continue;
                const resolveAsset = value => path.resolve(ASSISTANT_MANIFEST_ROOT, value);
                if (!Object.values(relativeFiles).every(value => resolveAsset(value).startsWith(`${ASSISTANT_MANIFEST_ROOT}${path.sep}`))) continue;
                try {
                    Object.values(relativeFiles).forEach(value => resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, resolveAsset(value)));
                    const card = tryParse(read(fs.readFileSync(resolveAsset(variant.card))));
                    const metadata = card?.data?.extensions?.neconyan_assistant;
                    if (metadata?.id !== variant.id || Number(metadata.version) !== assistantManifestVersion) continue;
                } catch {
                    continue;
                }
                entries.set(variant.id, Object.freeze({
                    id: variant.id,
                    personality: personality.id,
                    name: String(personality.name || variant.id),
                    role: String(personality.role || ''),
                    summary: String(personality.summary || ''),
                    gender: String(variant.gender || 'neutral'),
                    pronouns: String(variant.pronouns || ''),
                    bundledVersion: assistantManifestVersion,
                    cardPath: resolveAsset(variant.card),
                    portraitPath: resolveAsset(variant.portrait),
                    portraitVersion: createHash('sha256').update(fs.readFileSync(resolveAsset(variant.portrait))).digest('hex').slice(0, 12),
                    expressionsPath: resolveAsset(variant.expressions),
                }));
            }
        }
        return entries;
    } catch (error) {
        console.error('Failed to load bundled Neconyan assistants.', error);
        return new Map();
    }
}

const assistantManifest = loadAssistantManifest();

async function getInstalledAssistantRecords(request) {
    recoverFileWritesInDirectorySync(request.user.directories.characters);
    const avatars = getAssistantCharacterFiles(request);
    // Metadata reads (stat plus a PNG parse on a miss) are independent per file, so a
    // bounded batch runs them together; records keep the sorted avatar order.
    const metadataLimit = createLimiter(16);
    const metadatas = await Promise.all(avatars.map(avatar => metadataLimit(() =>
        readAssistantMetadata(path.join(request.user.directories.characters, avatar), { recovered: true }))));
    const records = [];
    for (const [index, metadata] of metadatas.entries()) {
        const assistant = assistantManifest.get(String(metadata?.id || ''));
        if (!assistant) continue;
        const avatar = avatars[index];
        const version = Number.isFinite(Number(metadata.version)) ? Number(metadata.version) : 0;
        records.push({
            id: assistant.id,
            avatar,
            version,
            bundledVersion: assistant.bundledVersion,
            updateAvailable: version < assistant.bundledVersion,
        });
    }
    return records;
}

async function assistantUiCatalog(request) {
    const personalities = new Map();
    const installed = await getInstalledAssistantRecords(request);
    for (const entry of assistantManifest.values()) {
        if (!personalities.has(entry.personality)) {
            personalities.set(entry.personality, {
                id: entry.personality,
                name: entry.name,
                role: entry.role,
                summary: entry.summary,
                variants: [],
            });
        }
        personalities.get(entry.personality).variants.push({
            id: entry.id,
            gender: entry.gender,
            pronouns: entry.pronouns,
            portrait: `/api/characters/assistants/${entry.id}/portrait?v=${entry.portraitVersion}`,
            bundledVersion: entry.bundledVersion,
            installed: installed.filter(record => record.id === entry.id),
        });
    }
    return [...personalities.values()].map(personality => ({
        ...personality,
        variants: personality.variants.sort((a, b) => a.gender.localeCompare(b.gender)),
    }));
}

function assistantMetadataFromCard(card) {
    const metadata = card?.data?.extensions?.neconyan_assistant;
    return metadata && typeof metadata.id === 'string' ? { id: metadata.id, version: metadata.version } : null;
}

async function readAssistantMetadata(filePath, { recovered = false } = {}) {
    try {
        if (!recovered) recoverFileWriteSync(filePath);
        const key = path.resolve(filePath);
        const identity = fileStatIdentity(fs.statSync(filePath));
        const cached = assistantMetadataCache.get(key, identity);
        if (cached !== undefined) return cached;
        const card = JSON.parse(await readCharacterData(filePath));
        const result = assistantMetadataFromCard(card);
        if (sameFileStatIdentity(identity, fileStatIdentity(fs.statSync(filePath)))) {
            assistantMetadataCache.set(key, identity, result);
        }
        return result;
    } catch {
        return null;
    }
}

function getAssistantCharacterFiles(request) {
    try {
        return fs.readdirSync(request.user.directories.characters, { withFileTypes: true })
            .filter(entry => entry.isFile() && path.extname(entry.name).toLowerCase() === '.png')
            .map(entry => entry.name)
            .sort((a, b) => a.localeCompare(b));
    } catch {
        return [];
    }
}

async function findInstalledAssistant(request, assistantId, preferredAvatar) {
    const files = getAssistantCharacterFiles(request);
    const ordered = [];
    if (typeof preferredAvatar === 'string' && path.basename(preferredAvatar) === preferredAvatar && path.extname(preferredAvatar).toLowerCase() === '.png') {
        if (files.includes(preferredAvatar)) ordered.push(preferredAvatar);
    }
    ordered.push(...files.filter(file => !ordered.includes(file)));
    for (const file of ordered) {
        const metadata = await readAssistantMetadata(path.join(request.user.directories.characters, file));
        if (metadata?.id === assistantId) return file;
    }
    return null;
}

function getAssistantSpriteRoot(request) {
    return path.join(request.user.directories.characters, ASSISTANT_SPRITE_ROOT);
}

async function findManagedAssistantSprite(request, assistantId, version = null, { updateCopy = null } = {}) {
    const root = getAssistantSpriteRoot(request);
    let entries;
    try {
        entries = (await fsPromises.readdir(root, { withFileTypes: true }))
            .filter(entry => entry.isDirectory())
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
        return null;
    }
    for (const entry of entries) {
        try {
            const markerPath = resolveContainedAssistantPath(request.user.directories.characters, path.join(root, entry.name, ASSISTANT_MARKER));
            const marker = JSON.parse(await fsPromises.readFile(markerPath, 'utf8'));
            if (marker?.id === assistantId
                && (version === null || Number(marker.version) === version)
                && (updateCopy === null || Boolean(marker.updateCopy) === updateCopy)) return entry.name;
        } catch {
            // Unmarked folders are user-owned and are never replaced.
        }
    }
    return null;
}

async function createAssistantSpritePack(request, assistant, { version = 1, forceNew = false } = {}) {
    const requestedRoot = getAssistantSpriteRoot(request);
    await fsPromises.mkdir(requestedRoot, { recursive: true });
    const root = resolveContainedAssistantPath(request.user.directories.characters, requestedRoot);
    const expressionsPath = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, assistant.expressionsPath);
    if (!fs.statSync(expressionsPath).isDirectory()) {
        throw new Error(`Missing expressions for assistant ${assistant.id}`);
    }

    const existing = await findManagedAssistantSprite(
        request,
        assistant.id,
        forceNew ? version : null,
        { updateCopy: forceNew ? true : null },
    );
    if (existing) return { path: `${ASSISTANT_SPRITE_ROOT}/${existing}`, created: false };

    const baseName = assistant.id;
    let suffix = 0;
    for (;;) {
        const folderName = suffix === 0 ? baseName : `${baseName}-${suffix}`;
        const target = path.join(root, folderName);
        if (fs.lstatSync(target, { throwIfNoEntry: false })) {
            suffix += 1;
            continue;
        }
        const temporary = await fsPromises.mkdtemp(path.join(root, `.${folderName}.tmp-`));
        try {
            const files = (await fsPromises.readdir(expressionsPath, { withFileTypes: true }))
                .filter(entry => entry.isFile() && /\.(?:webp|png|jpe?g)$/i.test(entry.name));
            const expressionNames = files.map(file => path.parse(file.name).name);
            if (files.length !== ASSISTANT_EXPRESSION_NAMES.size
                || new Set(expressionNames).size !== ASSISTANT_EXPRESSION_NAMES.size
                || expressionNames.some(name => !ASSISTANT_EXPRESSION_NAMES.has(name))) {
                throw new Error(`Assistant ${assistant.id} must contain exactly ${ASSISTANT_EXPRESSION_NAMES.size} canonical expressions`);
            }
            files.sort((left, right) => left.name.localeCompare(right.name));
            for (const file of files) {
                const sourcePath = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, path.join(expressionsPath, file.name));
                await fsPromises.copyFile(sourcePath, path.join(temporary, file.name));
            }
            await fsPromises.writeFile(path.join(temporary, ASSISTANT_MARKER), JSON.stringify({
                id: assistant.id,
                version,
                updateCopy: forceNew,
                managedBy: 'neconyan',
            }, null, 2));
            try {
                await fsPromises.rename(temporary, target);
            } catch (error) {
                if (error?.code === 'EEXIST') {
                    suffix += 1;
                    continue;
                }
                throw error;
            }
            return { path: `${ASSISTANT_SPRITE_ROOT}/${folderName}`, created: true };
        } finally {
            await fsPromises.rm(temporary, { recursive: true, force: true }).catch(() => {});
        }
    }
}

async function withAssistantInstallLock(key, operation) {
    const previous = assistantInstallLocks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    assistantInstallLocks.set(key, current);
    try {
        return await current;
    } finally {
        if (assistantInstallLocks.get(key) === current) assistantInstallLocks.delete(key);
    }
}

async function installBundledAssistant(request, assistant, preferredAvatar) {
    const profileKey = request.user?.directories?.root
        || request.user?.profile?.handle
        || request.user?.profile?.id
        || 'default';
    return withAssistantInstallLock(`${profileKey}:${assistant.id}`, async () => {
        const cardPath = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, assistant.cardPath);
        const spriteFolder = (await createAssistantSpritePack(request, assistant, { version: assistant.bundledVersion })).path;
        let avatar = await findInstalledAssistant(request, assistant.id, preferredAvatar);
        const created = !avatar;
        if (!avatar) {
            const temporaryRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neconyan-assistant-'));
            const temporaryCard = path.join(temporaryRoot, 'assistant.png');
            try {
                await fsPromises.copyFile(cardPath, temporaryCard);
                avatar = await importFromPng(temporaryCard, { request }, undefined, { preserveAssistantMetadata: true });
            } finally {
                await fsPromises.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
            }
            if (!avatar) throw new Error(`Failed to install assistant ${assistant.id}`);
            if (path.extname(avatar).toLowerCase() !== '.png') avatar = `${avatar}.png`;
        }
        return { id: assistant.id, avatar, spriteFolder, created, bundledVersion: assistant.bundledVersion };
    });
}

async function updateBundledAssistantCopy(request, assistant, installedAvatar) {
    const profileKey = request.user?.directories?.root
        || request.user?.profile?.handle
        || request.user?.profile?.id
        || 'default';
    return withAssistantInstallLock(`${profileKey}:${assistant.id}`, async () => {
        if (typeof installedAvatar !== 'string' || path.basename(installedAvatar) !== installedAvatar || path.extname(installedAvatar).toLowerCase() !== '.png') {
            const error = new Error('The installed assistant avatar is invalid.');
            error.code = 'ASSISTANT_UPDATE_INVALID_AVATAR';
            throw error;
        }

        const installedPath = resolveCharacterAvatarPath(request.user.directories.characters, installedAvatar);
        if (!installedPath || !fs.existsSync(installedPath)) {
            const error = new Error('The installed assistant copy was not found.');
            error.code = 'ASSISTANT_UPDATE_NOT_FOUND';
            throw error;
        }
        const installedMetadata = await readAssistantMetadata(installedPath);
        if (installedMetadata?.id !== assistant.id) {
            const error = new Error('The installed avatar does not belong to this assistant variant.');
            error.code = 'ASSISTANT_UPDATE_NOT_FOUND';
            throw error;
        }
        if (Number(installedMetadata.version) >= assistant.bundledVersion) {
            const error = new Error(uiText('This assistant copy is already up to date.'));
            error.code = 'ASSISTANT_UPDATE_NOT_AVAILABLE';
            throw error;
        }

        // Scan explicitly so retries reuse a copy whose card import already
        // committed before the response was lost.
        let retryAvatar = null;
        for (const avatar of await getAssistantCharacterFiles(request)) {
            if (avatar === installedAvatar) continue;
            const metadata = await readAssistantMetadata(path.join(request.user.directories.characters, avatar));
            if (metadata?.id === assistant.id && Number(metadata.version) >= assistant.bundledVersion) {
                retryAvatar = avatar;
                break;
            }
        }
        if (retryAvatar) {
            const sprite = await createAssistantSpritePack(request, assistant, { version: assistant.bundledVersion, forceNew: true });
            return { id: assistant.id, avatar: retryAvatar, spriteFolder: sprite.path, updated: false, previousAvatar: installedAvatar, bundledVersion: assistant.bundledVersion };
        }

        const cardPath = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, assistant.cardPath);
        const sprite = await createAssistantSpritePack(request, assistant, { version: assistant.bundledVersion, forceNew: true });
        let temporaryRoot;
        try {
            temporaryRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neconyan-assistant-update-'));
            const temporaryCard = path.join(temporaryRoot, 'assistant.png');
            await fsPromises.copyFile(cardPath, temporaryCard);
            const avatar = await importFromPng(temporaryCard, { request }, undefined, { preserveAssistantMetadata: true });
            if (!avatar) throw new Error(`Failed to import updated assistant ${assistant.id}`);
            const normalizedAvatar = path.extname(avatar).toLowerCase() === '.png' ? avatar : `${avatar}.png`;
            if (normalizedAvatar === installedAvatar) throw new Error('The updated assistant would overwrite the installed copy.');
            return { id: assistant.id, avatar: normalizedAvatar, spriteFolder: sprite.path, updated: true, previousAvatar: installedAvatar, bundledVersion: assistant.bundledVersion };
        } catch (error) {
            if (sprite.created) {
                await fsPromises.rm(path.join(request.user.directories.characters, sprite.path), { recursive: true, force: true }).catch(() => {});
            }
            throw error;
        } finally {
            if (temporaryRoot) await fsPromises.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
        }
    });
}
const getPngFileName = fileName => path.extname(fileName).toLowerCase() === '.png'
    ? fileName
    : `${fileName}.png`;
// Neconyan: allow POSIX-valid character names while keeping avatar access inside the character folder.
export const sanitiseFilenameForWindows = (filename) => process.platform === 'win32'
    ? sanitize(filename, { replacement: sanitizeSafeCharacterReplacements }) || 'character'
    : filename;
const resolveCharacterAvatarPath = (directory, avatar) => {
    if (avatar.includes('\0') || path.basename(avatar) !== avatar || path.extname(avatar).toLowerCase() !== '.png') {
        return null;
    }

    const charactersDirectory = path.resolve(directory);
    const avatarPath = path.resolve(charactersDirectory, avatar);
    return path.dirname(avatarPath) === charactersDirectory ? avatarPath : null;
};
const getEntityDateAddedRoot = directories => directories.root || path.dirname(directories.characters);
const getCharacterDateAddedFallback = stat => [stat.ctimeMs, stat.birthtimeMs, stat.mtimeMs]
    .find(timestamp => Number.isFinite(timestamp) && timestamp > 0) ?? Date.now();
const isPngBuffer = buffer => buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
const isSameFile = (firstPath, secondPath) => {
    if (path.resolve(firstPath) === path.resolve(secondPath)) {
        return true;
    }

    try {
        const firstStats = fs.statSync(firstPath, { bigint: true });
        const secondStats = fs.statSync(secondPath, { bigint: true });
        return firstStats.dev === secondStats.dev && firstStats.ino !== 0n && firstStats.ino === secondStats.ino;
    } catch {
        return false;
    }
};

class DiskCache {
    /**
     * @type {string}
     * @readonly
     */
    static DIRECTORY = 'characters';

    /**
     * @type {number}
     * @readonly
     */
    static SYNC_INTERVAL = 5 * 60 * 1000;

    /** @type {import('node-persist').LocalStorage} */
    #instance;

    /** @type {NodeJS.Timeout} */
    #syncInterval;

    /**
     * Queue of user handles to sync.
     * @type {Set<string>}
     * @readonly
     */
    syncQueue = new Set();

    /**
     * Path to the cache directory.
     * @returns {string}
     */
    get cachePath() {
        return path.join(globalThis.DATA_ROOT, '_cache', DiskCache.DIRECTORY);
    }

    /**
     * Returns the list of hashed keys in the cache.
     * @returns {string[]}
     */
    get hashedKeys() {
        return fs.readdirSync(this.cachePath);
    }

    /**
     * Processes the synchronization queue.
     * @returns {Promise<void>}
     */
    async #syncCacheEntries() {
        try {
            if (!useDiskCache || this.syncQueue.size === 0) {
                return;
            }

            const directories = [...this.syncQueue].map(entry => getUserDirectories(entry));
            this.syncQueue.clear();

            await this.verify(directories);
        } catch (error) {
            console.error('Error while synchronizing cache entries:', error);
        }
    }

    /**
     * Gets the disk cache instance.
     * @returns {Promise<import('node-persist').LocalStorage>}
     */
    async instance() {
        if (this.#instance) {
            return this.#instance;
        }

        this.#instance = storage.create({
            dir: this.cachePath,
            ttl: false,
            forgiveParseErrors: true,
            expiredInterval: 0,
            // @ts-ignore
            maxFileDescriptors: 100,
        });
        await this.#instance.init();
        this.#syncInterval = setInterval(this.#syncCacheEntries.bind(this), DiskCache.SYNC_INTERVAL);
        return this.#instance;
    }

    /**
     * Verifies disk cache size and prunes it if necessary.
     * @param {import('../users.js').UserDirectoryList[]} directoriesList List of user directories
     * @returns {Promise<void>}
     */
    async verify(directoriesList) {
        try {
            if (!useDiskCache) {
                return;
            }

            const cache = await this.instance();
            const validKeys = new Set();
            for (const dir of directoriesList) {
                const files = fs.readdirSync(dir.characters, { withFileTypes: true });
                for (const file of files.filter(f => f.isFile() && path.extname(f.name) === '.png')) {
                    const filePath = path.join(dir.characters, file.name);
                    const cacheKey = getCacheKey(filePath);
                    validKeys.add(path.parse(cache.getDatumPath(cacheKey)).base);
                }
            }
            for (const key of this.hashedKeys) {
                if (!validKeys.has(key)) {
                    await cache.removeItem(key);
                }
            }
        } catch (error) {
            console.error('Error while verifying disk cache:', error);
        }
    }

    dispose() {
        if (this.#syncInterval) {
            clearInterval(this.#syncInterval);
        }
    }
}

export const diskCache = new DiskCache();

/**
 * Gets the cache key for the specified image file. The key includes the same
 * change-detection identity used by the shallow-card cache, because a
 * same-size replacement can restore the modification time. It still does not
 * prove the bytes are unchanged; it only makes such a replacement miss the
 * card caches.
 * @param {string} inputFile - Path to the image file
 * @returns {string} - Cache key
 */
function getCacheKey(inputFile) {
    if (fs.existsSync(inputFile)) {
        const stat = fs.statSync(inputFile);
        return `${inputFile}-${stat.dev}-${stat.ino}-${stat.size}-${stat.mtimeMs}-${stat.ctimeMs}`;
    }

    return inputFile;
}

/**
 * Reads the character card from the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {string} inputFormat - 'png'
 * @returns {Promise<string | undefined>} - Character card data
 */
async function readCharacterData(inputFile, inputFormat = 'png') {
    recoverFileWriteSync(inputFile);
    const cacheKey = getCacheKey(inputFile);
    if (memoryCache.has(cacheKey)) {
        return memoryCache.get(cacheKey);
    }
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            const cachedData = await cache.getItem(cacheKey);
            if (cachedData) {
                return cachedData;
            }
        } catch (error) {
            console.warn('Error while reading from disk cache:', error);
        }
    }

    const result = await parse(inputFile, inputFormat);
    !isAndroid && memoryCache.set(cacheKey, result);
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            await cache.setItem(cacheKey, result);
        } catch (error) {
            console.warn('Error while writing to disk cache:', error);
        }
    }
    return result;
}

function characterBase(request) {
    return { owner: request.user.profile.handle, directories: request.user.directories };
}

function isDamagedCard(error) {
    return error?.code === 'ROLEPLAY_SOURCE_DAMAGED';
}

/**
 * Every card write routes through here: protected cards change by recorded lifecycle steps, and
 * unreadable ordinary-storage cards keep the legacy writer only after proving nothing protected is touched.
 * @param {import('express').Request} request
 * @param {string} avatar Card file name
 * @param {Buffer} bytes New card bytes
 * @param {() => void} legacyWrite Ordinary-storage writer
 */
/**
 * Refuses a conditional card write when the installed PNG no longer has the revision the caller checked.
 * Runs inside the account lease so no other writer can land between the check and the write.
 * @param {import('express').Request} request
 * @param {string} filename
 */
function assertExpectedCardRevision(request, filename) {
    const expected = request.body?.expected_revision;
    if (expected === undefined || expected === '') return;
    if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
        throw roleplayError('ROLEPLAY_CHARACTER_REVISION_INVALID', 'The expected character revision is not valid.', 400);
    }
    let bytes = null;
    try {
        bytes = fs.readFileSync(filename);
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== expected) {
        throw roleplayError('ROLEPLAY_CHARACTER_CHANGED', uiText('The character changed after it was checked.'), 409);
    }
}

function assertCharacterWriteLocked(lease, request, avatar, filename) {
    assertNativeMediaTargetIdle(lease, { kind: 'character', id: avatar });
    if (request.body?.scratchpad_avatar_review !== undefined) {
        try { assertScratchpadAvatarWriteLocked(lease, request.body.scratchpad_avatar_review, avatar, request.body.expected_revision); } catch (error) { throw roleplayError('ROLEPLAY_SCRATCHPAD_AVATAR_CHANGED', error.message, [400, 409].includes(error.status) ? error.status : 409); }
    }
    assertExpectedCardRevision(request, filename);
}

function publishCharacterCard(request, avatar, bytes, legacyWrite) {
    const filename = path.join(request.user.directories.characters, avatar);
    return withRoleplayAccount(characterBase(request), null, lease => {
        assertCharacterWriteLocked(lease, request, avatar, filename);
        let valid = true;
        try {
            roleplayEntityContent('character', avatar, bytes, { storage: true });
        } catch (error) {
            if (!isDamagedCard(error)) throw error;
            valid = false;
        }
        const existing = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
        if (request[importCreatesCard] && existing) throw roleplayError('ROLEPLAY_CHARACTER_CHANGED', 'Another card now occupies this import destination. Import the card again.', 409);
        if (!validRoleplayAvatar(avatar) || (existing && (!existing.isFile() || existing.nlink !== 1n))) {
            // Odd names and aliased paths cannot be protected; the guard still refuses a protected physical file.
            assertUntrackedRoleplayFiles(lease, [filename]);
            return legacyWrite();
        }
        let tracked = Boolean(roleplayTrackedInstance(lease, 'character', { avatar }));
        if (!tracked && valid && fs.existsSync(filename)) {
            try {
                if (readRoleplayEntityLocked(lease, 'character', avatar, { storage: true }).changed) saveRoleplayAccount(lease);
                tracked = true;
            } catch (error) {
                if (!isDamagedCard(error)) throw error;
            }
        }
        if (tracked && !valid) throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', 'The character card is not valid.', 422);
        if (!tracked && (!valid || fs.existsSync(filename))) {
            assertUntrackedRoleplayFiles(lease, [filename]);
            return legacyWrite();
        }
        const op = tracked ? 'update' : 'create';
        // ponytail: server-generated keys; browser card writes are not retried with a stable key yet.
        return commitRoleplayLifecycleLocked(lease, {
            action: `character-${op}`,
            intent: { avatar, rawHash: createHash('sha256').update(bytes).digest('hex') },
            steps: [{ op, kind: 'character', locator: { avatar }, bytes }],
        });
    });
}

/**
 * Refuses a card file name that is not a plain file directly inside the characters folder.
 * @param {string} charactersDirectory
 * @param {string} fileName
 * @param {string} target
 */
function assertCharacterCardTarget(charactersDirectory, fileName, target) {
    const root = path.resolve(charactersDirectory);
    const resolved = path.resolve(target);
    const stem = fileName.replace(/\.png$/i, '');
    if (path.basename(fileName) !== fileName || !stem || stem === '.' || stem === '..' || path.dirname(resolved) !== root) {
        throw new Error('Invalid character card file name.');
    }
}

/**
 * Writes the character card to the specified image file.
 * @param {string|Buffer} inputFile - Path to the image file or image buffer
 * @param {string} data - Character card data
 * @param {string} outputFile - Target image file name, with or without a PNG extension
 * @param {import('express').Request} request - Express request obejct
 * @param {Crop|undefined} crop - Crop parameters
 * @param {{preserveDateAdded?: boolean, preserveFileIdentity?: boolean, requireDecodable?: boolean}} [writeOptions]
 * @returns {Promise<boolean>} - True if the operation was successful
 */
async function writeCharacterData(inputFile, data, outputFile, request, crop = undefined, { preserveDateAdded = false, preserveFileIdentity = false, requireDecodable = false } = {}) {
    try {
        const outputImageName = getPngFileName(outputFile);
        const outputImagePath = path.join(request.user.directories.characters, outputImageName);
        assertCharacterCardTarget(request.user.directories.characters, outputImageName, outputImagePath);
        const fileExists = fs.existsSync(outputImagePath);
        let expectedFileIdentity;
        let shouldPreserveFileIdentity = preserveFileIdentity;
        let shouldReplaceFileOnly = false;

        if (preserveFileIdentity && !fileExists) {
            throw new Error(`Character card does not exist: ${outputImageName}`);
        }

        if (preserveFileIdentity) {
            recoverFileWriteSync(outputImagePath);
            const activeFileStats = fs.lstatSync(outputImagePath, { bigint: true });
            shouldPreserveFileIdentity = activeFileStats.isFile() && activeFileStats.nlink === 1n;
            shouldReplaceFileOnly = !activeFileStats.isFile() || activeFileStats.nlink !== 1n;
            expectedFileIdentity = { dev: activeFileStats.dev, ino: activeFileStats.ino };
        }

        /**
         * Read the image, resize, and save it as a PNG into the buffer.
         * @returns {Promise<Buffer>} Image buffer
         */
        const getInputImage = async () => {
            try {
                let rawImage;
                // Neconyan: metadata-only card edits must not rebuild an existing PNG through Jimp.
                const editsExistingCard = typeof inputFile === 'string' && isSameFile(inputFile, outputImagePath);
                if (editsExistingCard && (crop === undefined || crop === null)) {
                    rawImage = await fsPromises.readFile(inputFile);
                    if (isPngBuffer(rawImage)) {
                        return rawImage;
                    }
                }

                if (Buffer.isBuffer(inputFile)) {
                    return await parseImageBuffer(inputFile, crop);
                }
                if (rawImage) {
                    return await parseImageBuffer(rawImage, crop);
                }

                return await tryReadImage(inputFile, crop);
            } catch (error) {
                // A reviewed Scratchpad picture must be refused, never silently replaced by the default avatar.
                if (requireDecodable) throw error;
                const message = Buffer.isBuffer(inputFile) ? 'Failed to read image buffer.' : `Failed to read image: ${inputFile}.`;
                console.warn(message, 'Using a fallback image.', error);
                return await fs.promises.readFile(DEFAULT_AVATAR_PATH);
            }
        };

        const inputImage = await getInputImage();

        // Get the chunks
        const outputImage = write(inputImage, data);
        const operationTime = Date.now();
        const migrationFallback = fileExists ? getCharacterDateAddedFallback(fs.statSync(outputImagePath)) : operationTime;

        if (preserveFileIdentity) {
            if (fs.readFileSync(outputImagePath).equals(outputImage)) {
                const unchanged = withRoleplayAccount(characterBase(request), null, lease => {
                    assertCharacterWriteLocked(lease, request, outputImageName, outputImagePath);
                    return fs.readFileSync(outputImagePath).equals(outputImage);
                });
                if (unchanged) return true;
            }
        }

        // Reset the cache only when the card actually changed.
        // Buffer inputs are written under outputImagePath, so match on that path.
        const cachePathPrefix = Buffer.isBuffer(inputFile) ? outputImagePath : inputFile;
        for (const key of [...memoryCache.keys()]) {
            if (key === cachePathPrefix || key.startsWith(`${cachePathPrefix}-`)) {
                memoryCache.delete(key);
            }
        }
        invalidateCharacterListCache(request.user.profile.handle);
        if (useDiskCache && !Buffer.isBuffer(inputFile)) {
            diskCache.syncQueue.add(request.user.profile.handle);
        }

        if (fileExists) {
            ensureEntityDateAdded(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, migrationFallback, operationTime);
        }
        publishCharacterCard(request, outputImageName, outputImage, () => tryWriteFileSync(outputImagePath, outputImage, undefined, {
            preserveFileIdentity: shouldPreserveFileIdentity,
            expectedFileIdentity,
            replaceFileOnly: shouldReplaceFileOnly,
        }));
        // A protected card is published by renaming a staged file into place, which lands after
        // the invalidation above, so drop the list again in case it was rebuilt in between.
        invalidateCharacterListCache(request.user.profile.handle);
        if (!fileExists) {
            try {
                if (preserveDateAdded) {
                    ensureEntityDateAdded(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, operationTime, operationTime);
                } else {
                    createEntityDateAdded(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, operationTime);
                }
            } catch (metadataError) {
                console.error('Could not record date-added metadata after creating a character.', metadataError);
            }
        }
        return true;
    } catch (err) {
        if ((request[importCreatesCard] !== undefined || request.body?.expected_revision !== undefined) && String(err?.code).startsWith('ROLEPLAY_')) throw err;
        console.error(err);
        return false;
    }
}

function deleteUnsetSentinels(value) {
    if (!value || typeof value !== 'object') {
        return;
    }

    for (const key of Object.keys(value)) {
        if (value[key] === EXTENSION_UNSET_VALUE) {
            delete value[key];
            continue;
        }

        deleteUnsetSentinels(value[key]);
    }
}

function applyUnsetSentinels(target, update, prefix = '') {
    if (!update || typeof update !== 'object') {
        return;
    }

    for (const [key, value] of Object.entries(update)) {
        const nextPath = prefix ? `${prefix}.${key}` : key;
        if (value === EXTENSION_UNSET_VALUE) {
            _.unset(target, nextPath);
            continue;
        }

        applyUnsetSentinels(target, value, nextPath);
    }
}

/**
 * Cleans a cast sent to merge-attributes in place. A cast with no usable member becomes the
 * unset sentinel so the key is removed; a cast from a newer format is kept as sent.
 * @param {object} update Merge update, already cloned.
 * @param {string} selfAvatar File name of the card being updated.
 * @returns {object|null} Cast value that replaces the stored one, or null when the update
 *   does not set a cast.
 */
function prepareCastUpdate(update, selfAvatar) {
    const extensions = update?.data?.extensions;
    if (!extensions || typeof extensions !== 'object' || !Object.hasOwn(extensions, CHARACTER_CAST_EXTENSION_KEY)) {
        return null;
    }
    const value = extensions[CHARACTER_CAST_EXTENSION_KEY];
    if (value === EXTENSION_UNSET_VALUE) {
        return null;
    }
    if (isUnknownCastVersion(value)) {
        return structuredClone(value);
    }
    const cast = normalizeCharacterCast(value, { selfAvatar });
    extensions[CHARACTER_CAST_EXTENSION_KEY] = cast ?? EXTENSION_UNSET_VALUE;
    return cast;
}

export async function mergeCharacterUpdate(avatarPath, avatar, updateData, request, shouldSkip = () => false) {
    const pngStringData = await readCharacterData(avatarPath);

    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file.' };
    }

    let character = JSON.parse(pngStringData);

    if (shouldSkip(character)) {
        return { ok: false, skipped: true };
    }

    const update = structuredClone(updateData);
    _.unset(update, 'json_data');
    _.unset(update, 'avatar');
    _.unset(update, 'expected_revision');
    if (update.ch_nickname !== undefined) {
        update.data ??= {};
        if (update.data.nickname === undefined) {
            update.data.nickname = update.ch_nickname;
        }
        _.unset(update, 'ch_nickname');
    }
    if (update.nickname !== undefined) {
        update.data ??= {};
        if (update.data.nickname === undefined) {
            update.data.nickname = update.nickname;
        }
        _.unset(update, 'nickname');
    }
    _.unset(character, 'json_data');
    const castUpdate = prepareCastUpdate(update, avatar);

    const beforeMerge = structuredClone(character);
    character = deepMerge(character, update);
    applyUnsetSentinels(character, update);
    deleteUnsetSentinels(character);
    if (castUpdate) {
        // A cast replaces the stored one whole, so dropped members and aliases stay dropped.
        _.set(character, ['data', 'extensions', CHARACTER_CAST_EXTENSION_KEY], castUpdate);
    }
    if (character.data && Object.hasOwn(character.data, 'nickname')) {
        const trimmedNickname = normalizeCharacterNickname(character.data.nickname);
        if (trimmedNickname) {
            character.data.nickname = trimmedNickname;
        } else {
            delete character.data.nickname;
        }
    }

    // Neconyan: writing re-encodes the whole PNG and drops the character caches,
    // so a merge that changed nothing must not touch the file.
    if (_.isEqual(character, beforeMerge)) {
        if (request.body?.expected_revision !== undefined) {
            withRoleplayAccount(characterBase(request), null, () => assertExpectedCardRevision(request, avatarPath));
        }
        return { ok: true, unchanged: true };
    }

    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, error: validator.lastValidationError ?? 'Validation failed' };
    }

    const writeSucceeded = await writeCharacterData(avatarPath, JSON.stringify(character), avatar, request, undefined, { preserveFileIdentity: true });
    if (!writeSucceeded) {
        return { ok: false, error: 'Failed to write character data.' };
    }
    return { ok: true };
}

/**
 * @typedef {Object} Crop
 * @property {number} x X-coordinate
 * @property {number} y Y-coordinate
 * @property {number} width Width
 * @property {number} height Height
 * @property {boolean} want_resize Resize the image to the standard avatar size
 */

/**
 * Applies avatar crop and resize operations to an image.
 * I couldn't fix the type issue, so the first argument has {any} type.
 * @param {object} jimp Jimp image instance
 * @param {Crop|undefined} [crop] Crop parameters
 * @returns {Promise<Buffer>} Processed image buffer
 */
export async function applyAvatarCropResize(jimp, crop) {
    if (!(jimp instanceof Jimp)) {
        throw new TypeError('Expected a Jimp instance');
    }

    const image = /** @type {InstanceType<typeof Jimp>} */ (jimp);
    let finalWidth = image.bitmap.width, finalHeight = image.bitmap.height;

    // Apply crop if defined
    if (crop && typeof crop == 'object' && [crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) {
        safeCrop(image, { x: crop.x, y: crop.y, w: crop.width, h: crop.height });
        // Apply standard resize if requested
        if (crop.want_resize) {
            finalWidth = AVATAR_WIDTH;
            finalHeight = AVATAR_HEIGHT;
        } else {
            // Use the clamped crop size, shrunk to fit the cap and never enlarged.
            const croppedWidth = image.bitmap.width, croppedHeight = image.bitmap.height;
            const scale = Math.min(1, AVATAR_CROP_MAX_DIMENSION / croppedWidth, AVATAR_CROP_MAX_DIMENSION / croppedHeight);
            finalWidth = Math.max(1, Math.round(croppedWidth * scale));
            finalHeight = Math.max(1, Math.round(croppedHeight * scale));
        }
    }

    safeCover(image, { w: finalWidth, h: finalHeight });
    return await image.getBuffer(JimpMime.png);
}

/**
 * Parses an image buffer and applies crop if defined.
 * @param {Buffer} buffer Buffer of the image
 * @param {Crop|undefined} [crop] Crop parameters
 * @returns {Promise<Buffer>} Image buffer
 */
async function parseImageBuffer(buffer, crop) {
    const image = await readBoundedJimp(buffer);
    return await applyAvatarCropResize(image, crop);
}

/**
 * Reads an image file and applies crop if defined.
 * @param {string} imgPath Path to the image file
 * @param {Crop|undefined} crop Crop parameters
 * @returns {Promise<Buffer>} Image buffer
 */
async function tryReadImage(imgPath, crop) {
    try {
        const rawImg = await readBoundedJimp(imgPath);
        return await applyAvatarCropResize(rawImg, crop);
    } catch (error) {
        // If it's an unsupported type of image (APNG) - just read the file as buffer
        console.error(`Failed to read image: ${imgPath}`, error);
        return fs.readFileSync(imgPath);
    }
}

/**
 * calculateChatSize - Calculates the total chat size for a given character.
 * Directory reads and stats are asynchronous and bounded so a large library
 * does not block the event loop. A chat removed since readdir is skipped; other
 * errors keep the existing fallback for that character.
 *
 * @param  {string} charDir The directory where the chats are stored.
 * @return {Promise<{chatSize: number, dateLastChat: number}>} The total chat size.
 */
const calculateChatSize = async (charDir) => {
    let chats;
    try {
        chats = await characterChatStatLimit(() => fs.promises.readdir(charDir));
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return { chatSize: 0, dateLastChat: 0 };
        }
        throw error;
    }

    let chatSize = 0;
    let dateLastChat = 0;
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(CHARACTER_CHAT_STATS_PER_DIRECTORY, chats.length) }, async () => {
        while (nextIndex < chats.length) {
            const chat = chats[nextIndex];
            nextIndex++;
            let chatStat;
            try {
                chatStat = await characterChatStatLimit(() => fs.promises.stat(path.join(charDir, chat)));
            } catch (error) {
                if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
                    continue;
                }
                throw error;
            }
            chatSize += chatStat.size;
            dateLastChat = Math.max(dateLastChat, chatStat.mtimeMs);
        }
    });
    const results = await Promise.allSettled(workers);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) {
        throw failed.reason;
    }

    return { chatSize, dateLastChat };
};

// Calculate the total string length of the data object
const calculateDataSize = (data) => {
    return typeof data === 'object' ? Object.values(data).reduce((acc, val) => acc + String(val).length, 0) : 0;
};

/**
 * Only get fields that are used to display the character list.
 * @param {object} character Character object
 * @returns {{shallow: true, [key: string]: any}} Shallow character
 */
export const toShallow = (character) => {
    const nickname = getCharacterNickname(character);
    const homeCharacterMetadata = homeCharacterMetadataFromCard(character);
    const cast = normalizeCharacterCast(character.data?.extensions?.[CHARACTER_CAST_EXTENSION_KEY], { selfAvatar: character.avatar ?? null });
    return {
        shallow: true,
        name: character.name,
        avatar: character.avatar,
        chat: character.chat,
        fav: character.fav,
        date_added: character.date_added,
        create_date: character.create_date,
        date_last_chat: character.date_last_chat,
        chat_size: character.chat_size,
        data_size: character.data_size,
        tags: character.tags,
        data: {
            name: _.get(character, 'data.name', ''),
            ...(nickname ? { nickname } : {}),
            character_version: _.get(character, 'data.character_version', ''),
            creator: _.get(character, 'data.creator', ''),
            creator_notes: _.get(character, 'data.creator_notes', ''),
            tags: _.get(character, 'data.tags', []),
            extensions: {
                fav: _.get(character, 'data.extensions.fav', false),
                world: _.get(character, 'data.extensions.world', ''),
                ...(character.data?.extensions?.neconyan_group_role === 'narrator' ? { neconyan_group_role: 'narrator' } : {}),
                ...(_.get(character, 'data.extensions.neconyan_assistant.id') ? {
                    neconyan_assistant: { id: character.data.extensions.neconyan_assistant.id },
                } : {}),
                ...(homeCharacterMetadata ? {
                    neconyan_home_character: { id: homeCharacterMetadata.id },
                } : {}),
                ...(cast ? { [CHARACTER_CAST_EXTENSION_KEY]: cast } : {}),
            },
        },
    };
};

/**
 * processCharacter - Process a given character, read its data and calculate its statistics.
 *
 * @param  {string} item The name of the character.
 * @param  {import('../users.js').UserDirectoryList} directories User directories
 * @param  {object} options Options for the character processing
 * @param  {boolean} options.shallow If true, only return the core character's metadata
 * @param  {fs.Stats} [options.fileStat] Preloaded character file metadata
 * @return {Promise<object>}     A Promise that resolves when the character processing is done.
 */
const processCharacter = async (item, directories, { shallow, fileStat }) => {
    try {
        const imgFile = path.join(directories.characters, item);
        const chatsDirectory = path.join(directories.chats, item.replace('.png', ''));
        const cardCacheIdentity = shallow && fileStat ? fileStatIdentity(fileStat) : null;
        if (cardCacheIdentity) {
            const cached = shallowCardCache.get(imgFile, cardCacheIdentity);
            if (cached) {
                const { chatSize, dateLastChat } = await calculateChatSize(chatsDirectory);
                cached.chat_size = chatSize;
                cached.date_last_chat = dateLastChat;
                return cached;
            }
        }

        const imgData = await readCharacterData(imgFile);
        if (imgData === undefined) throw new Error('Failed to read character file');

        const parsedCard = JSON.parse(imgData);
        if (cardCacheIdentity && sameFileStatIdentity(cardCacheIdentity, fileStatIdentity(fs.statSync(imgFile)))) {
            // Reuse both assistant and non-assistant results on the following Home request.
            assistantMetadataCache.set(path.resolve(imgFile), cardCacheIdentity, assistantMetadataFromCard(parsedCard));
        }
        let jsonObject = getCharaCardV2(parsedCard, directories, false);
        jsonObject.avatar = item;
        const character = jsonObject;
        character.json_data = imgData;
        const charStat = fileStat ?? fs.statSync(path.join(directories.characters, item));
        character.date_added = getCharacterDateAddedFallback(charStat);
        character.create_date = jsonObject.create_date || new Date(Math.round(charStat.ctimeMs)).toISOString();

        const { chatSize, dateLastChat } = await calculateChatSize(chatsDirectory);
        character.chat_size = chatSize;
        character.date_last_chat = dateLastChat;
        character.data_size = calculateDataSize(jsonObject?.data);
        const result = shallow ? toShallow(character) : character;
        if (cardCacheIdentity) {
            // The cache takes its own copy; /all overlays date_added and the
            // sidecar chat on the object returned to this caller.
            shallowCardCache.set(imgFile, cardCacheIdentity, result);
        }
        return result;
    } catch (err) {
        console.error(`Could not process character: ${item}`);

        if (err instanceof SyntaxError) {
            console.error(`${item} does not contain a valid JSON object.`);
        } else {
            console.error('An unexpected error occurred: ', err);
        }

        return {
            date_added: 0,
            date_last_chat: 0,
            chat_size: 0,
        };
    }
};

/**
 * Convert a character object to Spec V2 format.
 * @param {object} jsonObject Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {boolean} hoistDate Will set the chat and create_date fields to the current date if they are missing
 * @returns {object} Character object in Spec V2 format
 */
function getCharaCardV2(jsonObject, directories, hoistDate = true) {
    if (jsonObject.spec === undefined) {
        jsonObject = convertToV2(jsonObject, directories);

        if (hoistDate && !jsonObject.create_date) {
            jsonObject.create_date = new Date().toISOString();
        }
    } else {
        jsonObject = readFromV2(jsonObject);
    }
    return jsonObject;
}

/**
 * Convert a character object to Spec V2 format.
 * @param {object} char Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns {object} Character object in Spec V2 format
 */
function convertToV2(char, directories) {
    // Simulate incoming data from frontend form
    const result = charaFormatData({
        json_data: JSON.stringify(char),
        ch_name: char.name,
        ...(char.data?.nickname !== undefined || char.nickname !== undefined
            ? { ch_nickname: char.data?.nickname ?? char.nickname }
            : {}),
        description: char.description,
        personality: char.personality,
        scenario: char.scenario,
        first_mes: char.first_mes,
        mes_example: char.mes_example,
        creator_notes: char.creatorcomment,
        talkativeness: char.talkativeness,
        fav: char.fav,
        creator: char.creator,
        tags: char.tags,
        depth_prompt_prompt: char.depth_prompt_prompt,
        depth_prompt_depth: char.depth_prompt_depth,
        depth_prompt_role: char.depth_prompt_role,
        world: char.world ?? char.data?.extensions?.world,
    }, directories);

    result.chat = char.chat ?? defaultCharacterChatName(char.name);
    result.create_date = char.create_date;

    return result;
}

/**
 * Removes fields that are not meant to be shared.
 */
export function unsetPrivateFields(char, { preserveAssistantMetadata = false, preserveHomeCharacterMetadata = false } = {}) {
    _.set(char, 'fav', false);
    _.set(char, 'data.extensions.fav', false);
    _.unset(char, 'chat');
    if (!preserveAssistantMetadata) {
        _.unset(char, 'data.extensions.neconyan_assistant');
        _.unset(char, 'extensions.neconyan_assistant');
    }
    if (!preserveHomeCharacterMetadata) {
        _.unset(char, 'data.extensions.neconyan_home_character');
        _.unset(char, 'extensions.neconyan_home_character');
    }
}

function readFromV2(char) {
    if (_.isUndefined(char.data)) {
        console.warn(`Char ${char.name} has Spec v2 data missing`);
        return char;
    }

    // If 'json_data' was already saved, don't let it propagate
    _.unset(char, 'json_data');

    const fieldMappings = {
        name: 'name',
        description: 'description',
        personality: 'personality',
        scenario: 'scenario',
        first_mes: 'first_mes',
        mes_example: 'mes_example',
        talkativeness: 'extensions.talkativeness',
        fav: 'extensions.fav',
        tags: 'tags',
    };

    _.forEach(fieldMappings, (v2Path, charField) => {
        //console.info(`Migrating field: ${charField} from ${v2Path}`);
        const v2Value = _.get(char.data, v2Path);
        if (_.isUndefined(v2Value)) {
            let defaultValue = undefined;

            // Backfill default values for missing ST extension fields
            if (v2Path === 'extensions.talkativeness') {
                defaultValue = 0.5;
            }

            if (v2Path === 'extensions.fav') {
                defaultValue = false;
            }

            if (!_.isUndefined(defaultValue)) {
                //console.warn(`Spec v2 extension data missing for field: ${charField}, using default value: ${defaultValue}`);
                char[charField] = defaultValue;
            } else {
                console.warn(`Char ${char.name} has Spec v2 data missing for unknown field: ${charField}`);
                return;
            }
        }
        if (!_.isUndefined(char[charField]) && !_.isUndefined(v2Value) && String(char[charField]) !== String(v2Value)) {
            console.warn(`Char ${char.name} has Spec v2 data mismatch with Spec v1 for field: ${charField}`, char[charField], v2Value);
        }
        char[charField] = v2Value;
    });

    char.chat = char.chat ?? defaultCharacterChatName(char.name);

    return char;
}

/**
 * Names a new character's first chat. Chat file names keep only file-safe characters, even when the card's Display name has others.
 * @param {unknown} name Display name
 * @returns {string}
 */
function defaultCharacterChatName(name) {
    return `${sanitize(String(name ?? '')) || 'character'} - ${humanizedDateTime()}`;
}

/**
 * Format character data to Spec V2 format.
 * @param {object} data Character data
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string|null} [selfAvatar] File name of the card, so its cast cannot link to itself
 * @returns
 */
export function charaFormatData(data, directories, selfAvatar = data?.avatar_url ?? null) {
    // This is supposed to save all the foreign keys that ST doesn't care about
    const char = tryParse(data.json_data) || {};

    // Prevent erroneous 'json_data' recursive saving
    _.unset(char, 'json_data');

    // Checks if data.alternate_greetings is an array, a string, or neither, and acts accordingly. (expected to be an array of strings)
    const getAlternateGreetings = data => {
        if (Array.isArray(data.alternate_greetings)) return data.alternate_greetings;
        if (typeof data.alternate_greetings === 'string') return [data.alternate_greetings];
        return [];
    };

    // Spec V1 fields
    _.set(char, 'name', data.ch_name);
    _.set(char, 'description', data.description || '');
    _.set(char, 'personality', data.personality || '');
    _.set(char, 'scenario', data.scenario || '');
    _.set(char, 'first_mes', data.first_mes || '');
    _.set(char, 'mes_example', data.mes_example || '');

    // Old ST extension fields (for backward compatibility, will be deprecated)
    _.set(char, 'creatorcomment', data.creator_notes || '');
    _.set(char, 'avatar', 'none');
    _.set(char, 'chat', defaultCharacterChatName(data.ch_name));
    _.set(char, 'talkativeness', data.talkativeness || 0.5);
    _.set(char, 'fav', data.fav == 'true');
    _.set(char, 'tags', typeof data.tags == 'string' ? (data.tags.split(',').map(x => x.trim()).filter(x => x)) : data.tags || []);

    // Spec V2 fields
    _.set(char, 'spec', 'chara_card_v2');
    _.set(char, 'spec_version', '2.0');
    _.set(char, 'data.name', data.ch_name);
    const hasNicknameInput = data.ch_nickname !== undefined || data.nickname !== undefined;
    if (hasNicknameInput) {
        const rawNickname = data.ch_nickname !== undefined ? data.ch_nickname : data.nickname;
        const trimmedNickname = normalizeCharacterNickname(rawNickname);
        if (trimmedNickname) {
            _.set(char, 'data.nickname', trimmedNickname);
        } else {
            _.unset(char, 'data.nickname');
        }
        _.unset(char, 'nickname');
    } else {
        const existingNickname = normalizeCharacterNickname(char.data?.nickname);
        if (existingNickname) {
            _.set(char, 'data.nickname', existingNickname);
        } else {
            _.unset(char, 'data.nickname');
        }
    }
    _.set(char, 'data.description', data.description || '');
    _.set(char, 'data.personality', data.personality || '');
    _.set(char, 'data.scenario', data.scenario || '');
    _.set(char, 'data.first_mes', data.first_mes || '');
    _.set(char, 'data.mes_example', data.mes_example || '');

    // New V2 fields
    _.set(char, 'data.creator_notes', data.creator_notes || '');
    _.set(char, 'data.system_prompt', data.system_prompt || '');
    _.set(char, 'data.post_history_instructions', data.post_history_instructions || '');
    _.set(char, 'data.tags', typeof data.tags == 'string' ? (data.tags.split(',').map(x => x.trim()).filter(x => x)) : data.tags || []);
    _.set(char, 'data.creator', data.creator || '');
    _.set(char, 'data.character_version', data.character_version || '');
    _.set(char, 'data.alternate_greetings', getAlternateGreetings(data));

    // ST extension fields to V2 object
    _.set(char, 'data.extensions.talkativeness', data.talkativeness || 0.5);
    _.set(char, 'data.extensions.fav', data.fav == 'true');
    _.set(char, 'data.extensions.world', data.world || '');

    // Spec extension: depth prompt
    const depth_default = 4;
    const role_default = 'system';
    const depth_value = !isNaN(Number(data.depth_prompt_depth)) ? Number(data.depth_prompt_depth) : depth_default;
    const role_value = data.depth_prompt_role ?? role_default;
    _.set(char, 'data.extensions.depth_prompt.prompt', data.depth_prompt_prompt ?? '');
    _.set(char, 'data.extensions.depth_prompt.depth', depth_value);
    _.set(char, 'data.extensions.depth_prompt.role', role_value);

    if (data.world) {
        try {
            const file = readWorldInfoFile(directories, data.world, false);

            // File was imported - save it to the character book
            if (file?.originalData && Array.isArray(file.originalData.entries)) {
                const originalData = structuredClone(file.originalData);
                originalData.extensions ??= {};
                _.set(char, 'data.character_book', originalData);
            } else if (file && file.entries) {
                // File was not imported - convert the world info to the character book
                _.set(char, 'data.character_book', convertWorldInfoToCharacterBook(data.world, file.entries, file.extensions));
            }
        } catch {
            console.warn(`Failed to read world info file: ${data.world}. Character book will not be available.`);
        }
    }

    if (data.extensions) {
        try {
            const extensions = JSON.parse(data.extensions);
            // Deep merge the extensions object
            _.set(char, 'data.extensions', deepMerge(char.data.extensions, extensions));
            if (extensions && typeof extensions === 'object' && Object.hasOwn(extensions, CHARACTER_CAST_EXTENSION_KEY)) {
                // A submitted cast replaces the stored one whole, so removed members stay removed.
                char.data.extensions[CHARACTER_CAST_EXTENSION_KEY] = structuredClone(extensions[CHARACTER_CAST_EXTENSION_KEY]);
            }
        } catch {
            console.warn(`Failed to parse extensions JSON: ${data.extensions}`);
        }
    }

    normalizeCardCast(char, selfAvatar);
    return char;
}

/**
 * Cleans the card's cast in place, removing it when no member survives. A cast from a newer
 * format is left untouched.
 * @param {object} char Character card
 * @param {string|null|undefined} selfAvatar File name of the card itself
 */
function normalizeCardCast(char, selfAvatar) {
    const extensions = char?.data?.extensions;
    if (!extensions || typeof extensions !== 'object' || !Object.hasOwn(extensions, CHARACTER_CAST_EXTENSION_KEY)) {
        return;
    }
    const value = extensions[CHARACTER_CAST_EXTENSION_KEY];
    if (isUnknownCastVersion(value)) {
        return;
    }
    const cast = normalizeCharacterCast(value, { selfAvatar: typeof selfAvatar === 'string' ? selfAvatar : null });
    if (cast) {
        extensions[CHARACTER_CAST_EXTENSION_KEY] = cast;
    } else {
        delete extensions[CHARACTER_CAST_EXTENSION_KEY];
    }
}

/**
 * @param {string} name Name of World Info file
 * @param {object} entries Entries object
 * @param {object} [extensions] Book extensions
 */
function convertWorldInfoToCharacterBook(name, entries, extensions = {}) {
    /** @type {{ entries: object[]; name: string; extensions: object }} */
    // Neconyan: native book metadata, including waypoint layouts, travels with embedded cards.
    const result = { entries: [], name, extensions: structuredClone(extensions ?? {}) };
    const sortedEntries = Object.values(entries).sort((a, b) => (a.displayIndex ?? a.uid ?? 0) - (b.displayIndex ?? b.uid ?? 0));

    for (const entry of sortedEntries) {
        const allKeys = [...(entry.key ?? []), ...(entry.keysecondary ?? [])];
        const parseRegexKey = key => {
            const match = String(key).match(/^\/([\s\S]+)\/([gimsuy]*)$/);
            if (!match) {
                return null;
            }
            for (let index = 0; index < match[1].length; index++) {
                if (match[1][index] !== '/') {
                    continue;
                }
                let backslashes = 0;
                for (let cursor = index - 1; cursor >= 0 && match[1][cursor] === '\\'; cursor--) {
                    backslashes++;
                }
                if (backslashes % 2 === 0) {
                    return null;
                }
            }
            try {
                RegExp(match[1], match[2]);
                return match;
            } catch {
                return null;
            }
        };
        const parsedKeys = allKeys.map(parseRegexKey);
        const useRegex = allKeys.length > 0 && parsedKeys.every(Boolean);
        const serializeKey = key => {
            if (!useRegex) {
                return key;
            }
            const match = parseRegexKey(key);
            if (match?.[2]) {
                return key;
            }
            return match?.[1]?.replace(/(\\*)\//g, (_slash, backslashes) => `${backslashes.slice(0, -1)}/`) ?? key;
        };

        const originalEntry = {
            id: entry.uid,
            keys: (entry.key ?? []).map(serializeKey),
            secondary_keys: (entry.keysecondary ?? []).map(serializeKey),
            comment: entry.comment,
            content: entry.content,
            constant: entry.constant,
            selective: entry.selective,
            insertion_order: entry.order,
            enabled: !entry.disable,
            position: entry.position == 0 ? 'before_char' : 'after_char',
            use_regex: useRegex,
            case_sensitive: entry.caseSensitive ?? null,
            extensions: {
                ...entry.extensions,
                position: entry.position,
                exclude_recursion: entry.excludeRecursion,
                display_index: entry.displayIndex,
                probability: entry.probability ?? null,
                useProbability: entry.useProbability ?? false,
                depth: entry.depth ?? 4,
                selectiveLogic: entry.selectiveLogic ?? 0,
                outlet_name: entry.outletName ?? '',
                group: entry.group ?? '',
                group_override: entry.groupOverride ?? false,
                group_weight: entry.groupWeight ?? null,
                prevent_recursion: entry.preventRecursion ?? false,
                delay_until_recursion: entry.delayUntilRecursion ?? false,
                scan_depth: entry.scanDepth ?? null,
                match_whole_words: entry.matchWholeWords ?? null,
                use_group_scoring: entry.useGroupScoring ?? false,
                case_sensitive: entry.caseSensitive ?? null,
                automation_id: entry.automationId ?? '',
                role: entry.role ?? 0,
                vectorized: entry.vectorized ?? false,
                sticky: entry.sticky ?? null,
                cooldown: entry.cooldown ?? null,
                delay: entry.delay ?? null,
                match_persona_description: entry.matchPersonaDescription ?? false,
                match_character_description: entry.matchCharacterDescription ?? false,
                match_character_personality: entry.matchCharacterPersonality ?? false,
                match_character_depth_prompt: entry.matchCharacterDepthPrompt ?? false,
                match_scenario: entry.matchScenario ?? false,
                match_creator_notes: entry.matchCreatorNotes ?? false,
                triggers: entry.triggers ?? [],
                ignore_budget: entry.ignoreBudget ?? false,
                agent_blacklisted: entry.agentBlacklisted ?? false,
                exclude_natural_activation: entry.excludeNaturalActivation ?? false,
            },
        };

        if (entry.characterFilter !== undefined) {
            originalEntry.character_filter = entry.characterFilter;
        }

        result.entries.push(originalEntry);
    }

    return result;
}

/**
 * Heuristic Purrks extraction runs only when the import dialog asks for it, so bundled
 * assistant installs and extension imports keep their cards unchanged.
 * @param {import('express').Request} request
 * @returns {boolean}
 */
function shouldAutoExtractImportedPurrks(request) {
    const raw = String(request?.body?.auto_purrks ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1';
}

/**
 * Import a character from a YAML file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromYaml(uploadPath, context, preservedFileName) {
    const fileText = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(uploadPath));
    fs.unlinkSync(uploadPath);
    const yamlData = yaml.parse(fileText);
    console.info('Importing from YAML');
    yamlData.name = sanitize(yamlData.name);
    const fileName = preservedFileName || getPngName(yamlData.name, context.request.user.directories, context.request);
    let char = convertToV2({
        'name': yamlData.name,
        'description': yamlData.context ?? '',
        'first_mes': yamlData.greeting ?? '',
        'create_date': new Date().toISOString(),
        'chat': `${yamlData.name} - ${humanizedDateTime()}`,
        'personality': '',
        'creatorcomment': '',
        'avatar': 'none',
        'mes_example': '',
        'scenario': '',
        'talkativeness': 0.5,
        'creator': '',
        'tags': '',
    }, context.request.user.directories);
    applyImportedCharacterPurrks(char, { autoExtract: shouldAutoExtractImportedPurrks(context.request) });
    const result = await writeCharacterData(DEFAULT_AVATAR_PATH, JSON.stringify(char), fileName, context.request);
    return result ? fileName : '';
}

/**
 * Imports a character card from CharX (ZIP) file.
 * @param {string} uploadPath
 * @param {object} params
 * @param {import('express').Request} params.request
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromCharX(uploadPath, { request }, preservedFileName) {
    const fileBuffer = fs.readFileSync(uploadPath);
    // Create a properly-sized ArrayBuffer (Node's buffer pool can cause oversized .buffer)
    const data = fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength);
    fs.unlinkSync(uploadPath);

    const parser = new CharXParser(data);
    const { card, avatar, auxiliaryAssets, extractedBuffers } = await parser.parse();

    // Apply standard character transformations
    let processedCard = readFromV2(card);
    unsetPrivateFields(processedCard);
    processedCard.create_date = new Date().toISOString();
    applyImportedCharacterPurrks(processedCard, { autoExtract: shouldAutoExtractImportedPurrks(request) });

    const fileName = preservedFileName || getPngName(sanitize(String(processedCard.name ?? '')) || 'character', request.user.directories, request);
    // Assets go where the sprite system looks for this card by default, not under the unique file name.
    const spriteFolder = defaultSpriteFolderName(processedCard.name, `${fileName}.png`);
    const characterFolder = spriteFolder.includes('/') ? fileName : spriteFolder;

    if (auxiliaryAssets.length > 0) {
        try {
            const summary = persistCharXAssets(auxiliaryAssets, extractedBuffers, request.user.directories, characterFolder);
            if (summary.sprites || summary.backgrounds || summary.misc) {
                console.log(`CharX: Imported ${summary.sprites} sprite(s), ${summary.backgrounds} background(s), ${summary.misc} misc asset(s) for ${characterFolder}`);
            }
        } catch (error) {
            console.warn(`CharX: Failed to persist auxiliary assets for ${characterFolder}`, error);
        }
    }

    const result = await writeCharacterData(avatar, JSON.stringify(processedCard), fileName, request);
    return result ? fileName : '';
}

const BYAF_ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.apng', '.avif', '.bmp', '.jfif']);

function normalizeByafImageExtension(rawPath) {
    const ext = path.extname(String(rawPath ?? '')).toLowerCase();
    return BYAF_ALLOWED_IMAGE_EXTENSIONS.has(ext) ? ext : null;
}

async function importFromByaf(uploadPath, { request }, preservedFileName) {
    const buffer = await fsPromises.readFile(uploadPath);
    const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    await fsPromises.unlink(uploadPath);
    console.info('Importing from BYAF');

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    unsetPrivateFields(card);
    applyImportedCharacterPurrks(card, { autoExtract: shouldAutoExtractImportedPurrks(request) });
    const sanitizedNameCandidate = sanitize(byafData.character.displayName || card.name, { replacement: sanitizeSafeCharacterReplacements }) || 'character';
    const fileName = preservedFileName || getPngName(sanitizedNameCandidate, request.user.directories, request);

    // Don't import chats and images if the character is being replaced or updated, instead of newly imported.
    if (!preservedFileName) {
        /**
         * @param {Partial<ByafScenario>} scenario
        */
        const createChatAsCurrentPersona = (scenario) => {
            const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported.jsonl`, { replacement: sanitizeSafeCharacterReplacements });
            const chat = ByafParser.getChatFromScenario(scenario, request.body.user_name, getCharacterChatName(card), byafData.chatBackgrounds);
            publishByafChat(request, fileName, chatName, chat);
            console.log(`Created ${chatName} chat from BYAF import`);
            return chatName;
        };

        // Upload backgrounds
        for (const bg of byafData.chatBackgrounds) {
            const extension = normalizeByafImageExtension(bg.paths?.[0]);
            if (!extension) {
                console.warn('Skipping BYAF background with unsupported image extension:', bg.paths?.[0]);
                bg.name = '';
                continue;
            }
            const baseName = `${path.basename(fileName)}_bg`;
            const filePath = path.join(request.user.directories.userImages, fileName);
            if (!fs.existsSync(filePath)) fs.mkdirSync(filePath, { recursive: true });
            const file = getUniqueName(baseName, (name) => fs.existsSync(path.join(filePath, `${name}${extension}`)));
            if (Buffer.isBuffer(bg.data)) {
                const newFile = `${file}${extension}`;
                assertMutableImagePath(request.user.directories, path.join(filePath, newFile));
                tryWriteFileSync(path.join(filePath, newFile), bg.data);
                bg.name = clientRelativePath(request.user.directories.root, path.join(filePath, newFile)); // Update background name to the new file
                console.log(`Created ${newFile} background from BYAF import`);
            }
        }

        const chats = [];
        // Create chats for each scenario
        if (Array.isArray(byafData.scenarios)) {
            for (const scenario of byafData.scenarios) {
                chats.push(createChatAsCurrentPersona(scenario));
            }
        }

        // Update the default chat if there are any so we open to an existing chat instead of creating a new one and opening that.
        if (chats.length > 0) {
            card.chat = path.basename(chats[0], path.extname(chats[0]));
        }

        // Save alternate icons for the character.
        const altFolderName = sanitize(card.name) || sanitize(fileName);
        if (altFolderName) {
            for (const icon of byafData.images.slice(1)) {
                // BYAF does not support character expressions, so using the same structure will not result in conflicts,
                // even if the expression system did not tolerate additional icons that are not mapped to expressions.
                // This will not yet allow changing icons within the UI but at least the icons will be available for manual selection, rather than being lost.
                const extension = normalizeByafImageExtension(icon.filename);
                if (!extension) {
                    console.warn('Skipping BYAF alternate icon with unsupported image extension:', icon.filename);
                    continue;
                }
                const altImagesFolder = path.join(request.user.directories.characters, altFolderName);
                if (!fs.existsSync(altImagesFolder)) fs.mkdirSync(altImagesFolder, { recursive: true });
                const file = getUniqueName(`${sanitize(icon.label, { replacement: sanitizeSafeCharacterReplacements }) || 'alt'}`, (name) => fs.existsSync(path.join(altImagesFolder, `${name}${extension}`)));
                if (Buffer.isBuffer(icon.image)) {
                    tryWriteFileSync(path.join(altImagesFolder, `${file}${extension}`), icon.image);
                    console.log(`Created ${file}${extension} alternate icon from BYAF import`);
                }
            }
        }
    }

    const result = await writeCharacterData(byafData.images[0].image, JSON.stringify(card), fileName, request);

    return result ? fileName : '';
}

/** BYAF scenarios enter through the same recorded chat creation used by other native imports. */
export function publishByafChat(request, fileName, chatName, chat) {
    const locator = { group: false, avatar: `${fileName}.png`, chat: path.parse(chatName).name };
    const parsed = parseChatJsonl(Buffer.from(chat, 'utf8'));
    if (parsed.status !== 'ok') throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', 'The BYAF chat is not valid JSONL.', 422);
    return withRoleplayAccount(characterBase(request), null, lease => {
        const { state } = roleplayLease(lease);
        const vacancy = state.paths[roleplayPathKey(state, 'chat', locator)]?.generation ?? 0;
        const operationKey = randomUUID();
        const result = commitSingleChatWriteLocked(lease, { operationKey, sourceKind: 'storage', mode: 'create',
            destination: locator, expectedVacancy: vacancy, records: parsed.records,
            backup: { deferBackup: true } }, roleplayNativeHost);
        forgetRoleplayReceiptLocked(lease, 'chat-write', operationKey);
        return result;
    });
}

/**
 * Import a character from a JSON file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromJson(uploadPath, { request }, preservedFileName) {
    const data = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(uploadPath));
    fs.unlinkSync(uploadPath);

    let jsonData = JSON.parse(data);

    if (jsonData.spec !== undefined) {
        console.info(`Importing from ${jsonData.spec} json`);
        importRisuSpritesSafely(request.user.directories, jsonData);
        unsetPrivateFields(jsonData);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        applyImportedCharacterPurrks(jsonData, { autoExtract: shouldAutoExtractImportedPurrks(request) });
        const pngName = preservedFileName || getPngName(sanitize(String(jsonData.data?.name || jsonData.name || '')) || 'character', request.user.directories, request);
        const char = JSON.stringify(jsonData);
        const result = await writeCharacterData(DEFAULT_AVATAR_PATH, char, pngName, request);
        return result ? pngName : '';
    } else if (jsonData.name !== undefined) {
        console.info('Importing from v1 json');
        jsonData.name = sanitize(jsonData.name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        const pngName = preservedFileName || getPngName(jsonData.name, request.user.directories, request);
        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'chat': jsonData.name + ' - ' + humanizedDateTime(),
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        applyImportedCharacterPurrks(char, { autoExtract: shouldAutoExtractImportedPurrks(request) });
        let charJSON = JSON.stringify(char);
        const result = await writeCharacterData(DEFAULT_AVATAR_PATH, charJSON, pngName, request);
        return result ? pngName : '';
    } else if (jsonData.char_name !== undefined) {
        //json Pygmalion notepad
        console.info('Importing from gradio json');
        jsonData.char_name = sanitize(jsonData.char_name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        const pngName = preservedFileName || getPngName(jsonData.char_name, request.user.directories, request);
        let char = {
            'name': jsonData.char_name,
            'description': jsonData.char_persona ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': '',
            'first_mes': jsonData.char_greeting ?? '',
            'avatar': 'none',
            'chat': jsonData.char_name + ' - ' + humanizedDateTime(),
            'mes_example': jsonData.example_dialogue ?? '',
            'scenario': jsonData.world_scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        applyImportedCharacterPurrks(char, { autoExtract: shouldAutoExtractImportedPurrks(request) });
        const charJSON = JSON.stringify(char);
        const result = await writeCharacterData(DEFAULT_AVATAR_PATH, charJSON, pngName, request);
        return result ? pngName : '';
    }

    return '';
}

/**
 * Import a character from a PNG file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromPng(uploadPath, { request }, preservedFileName, { preserveAssistantMetadata = false, preserveHomeCharacterMetadata = false } = {}) {
    const imgData = await readCharacterData(uploadPath);
    if (imgData === undefined) throw new Error('Failed to read character data');

    let jsonData = JSON.parse(imgData);

    const pngName = preservedFileName || getPngName(sanitize(String(jsonData.data?.name || jsonData.name || '')) || 'character', request.user.directories, request);

    if (jsonData.spec !== undefined) {
        console.info(`Found a ${jsonData.spec} character file.`);
        importRisuSpritesSafely(request.user.directories, jsonData);
        unsetPrivateFields(jsonData, { preserveAssistantMetadata, preserveHomeCharacterMetadata });
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        applyImportedCharacterPurrks(jsonData, { autoExtract: shouldAutoExtractImportedPurrks(request) });
        const char = JSON.stringify(jsonData);
        const result = await writeCharacterData(uploadPath, char, pngName, request);
        fs.unlinkSync(uploadPath);
        return result ? pngName : '';
    } else if (jsonData.name !== undefined) {
        console.info('Found a v1 character file.');

        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }

        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'chat': defaultCharacterChatName(jsonData.name),
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        applyImportedCharacterPurrks(char, { autoExtract: shouldAutoExtractImportedPurrks(request) });
        const charJSON = JSON.stringify(char);
        const result = await writeCharacterData(uploadPath, charJSON, pngName, request);
        fs.unlinkSync(uploadPath);
        return result ? pngName : '';
    }

    return '';
}

export const router = express.Router();

/**
 * Returns the deliberately small catalog used by Neconyan Home. Card contents
 * stay private until the user chooses a variant.
 */
router.get('/assistants', async function (request, response) {
    response.json({ version: assistantManifestVersion, personalities: await assistantUiCatalog(request) });
});

router.get('/assistants/:id/portrait', function (request, response) {
    const assistant = assistantManifest.get(String(request.params.id));
    if (!assistant) {
        return response.sendStatus(404);
    }
    try {
        const portraitPath = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, assistant.portraitPath);
        return response.sendFile(portraitPath, { headers: { 'Cache-Control': 'public, max-age=3600' } });
    } catch {
        return response.sendStatus(404);
    }
});

router.get('/assistants/:id/expressions/:expression', function (request, response) {
    const assistant = assistantManifest.get(String(request.params.id));
    const expression = String(request.params.expression);
    if (!assistant || !ASSISTANT_EXPRESSION_NAMES.has(expression)) return response.sendStatus(404);
    try {
        const file = resolveContainedAssistantPath(ASSISTANT_MANIFEST_ROOT, path.join(assistant.expressionsPath, `${expression}.webp`));
        return response.sendFile(file, { headers: { 'Cache-Control': 'public, max-age=3600' } });
    } catch {
        return response.sendStatus(404);
    }
});

router.post('/assistants/install', async function (request, response) {
    const assistantId = typeof request.body?.id === 'string' ? request.body.id : '';
    const assistant = assistantManifest.get(assistantId);
    if (!assistant) return response.status(400).json({ error: 'Unknown assistant variant.' });

    try {
        const result = await installBundledAssistant(request, assistant, request.body?.preferred_avatar);
        return response.json(result);
    } catch (error) {
        console.error(`Failed to install Neconyan assistant ${assistantId}.`, error);
        return response.status(500).json({ error: uiText('Assistant could not be installed.') });
    }
});

router.post('/assistants/update-copy', async function (request, response) {
    const assistantId = typeof request.body?.id === 'string' ? request.body.id : '';
    const installedAvatar = typeof request.body?.avatar === 'string' ? request.body.avatar : '';
    const assistant = assistantManifest.get(assistantId);
    if (!assistant) return response.status(400).json({ error: 'Unknown assistant variant.' });

    try {
        const result = await updateBundledAssistantCopy(request, assistant, installedAvatar);
        return response.json(result);
    } catch (error) {
        if (error?.code === 'ASSISTANT_UPDATE_NOT_FOUND' || error?.code === 'ASSISTANT_UPDATE_INVALID_AVATAR') {
            return response.status(404).json({ error: error.message });
        }
        if (error?.code === 'ASSISTANT_UPDATE_NOT_AVAILABLE') {
            return response.status(409).json({ error: error.message });
        }
        console.error(`Failed to update Neconyan assistant ${assistantId}.`, error);
        return response.status(500).json({ error: uiText('Assistant copy could not be updated.') });
    }
});

/**
 * Returns bundled non-assistant Home roleplay characters without creating or modifying user files.
 */
router.get('/home', async function (request, response) {
    try {
        return response.json(await buildHomeCharacterCatalog(request, { readCharacterData }));
    } catch (error) {
        console.error('Failed to load bundled Home characters catalog.', error);
        return response.status(500).json({ error: 'Home characters could not be loaded.' });
    }
});

router.get('/home/:id/portrait', function (request, response) {
    try {
        const manifest = loadHomeCharacterManifest();
        const entry = manifest.byId.get(String(request.params.id));
        if (!entry) {
            return response.sendStatus(404);
        }
        const cacheControl = request.query?.v === entry.portraitVersion
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600';
        return response.sendFile(entry.portraitPath, { headers: { 'Cache-Control': cacheControl } });
    } catch {
        return response.sendStatus(404);
    }
});

router.post('/home/install', async function (request, response) {
    const characterId = typeof request.body?.id === 'string' ? request.body.id.trim() : '';
    const preferredAvatar = typeof request.body?.preferred_avatar === 'string' ? request.body.preferred_avatar : '';
    if (!characterId) {
        return response.status(400).json({ error: 'Unknown Home character.' });
    }
    try {
        const result = await installBundledHomeCharacter(request, characterId, preferredAvatar, {
            importFromPng,
            readCharacterData,
        });
        return response.json(result);
    } catch (error) {
        if (error?.code === 'HOME_CHARACTER_NOT_FOUND') {
            return response.status(400).json({ error: 'Unknown Home character.' });
        }
        console.error(`Failed to install bundled Home character ${characterId}.`, error);
        return response.status(500).json({ error: uiText('Character could not be opened.') });
    }
});

/**
 * Trims a Display name sent by the browser. Returns '' when the name has no file-safe characters
 * left, such as a name made only of spaces or dots.
 * @param {unknown} value Requested name
 * @returns {string} Trimmed name, or '' when it cannot be used
 */
function requestedCharacterName(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    const fileSafeName = sanitize(name);
    return fileSafeName && !/^\.+$/.test(fileSafeName) ? name : '';
}

router.post('/create', getFileNameValidationFunction('file_name'), async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);

        const rawName = requestedCharacterName(request.body.ch_name);
        if (!rawName) {
            return response.sendStatus(400);
        }
        const sanitizedName = sanitize(rawName);
        request.body.ch_name = rawName;

        const requestedInternalName = typeof request.body.file_name === 'string' ? sanitize(request.body.file_name) : '';
        if (request.body.file_name && !requestedInternalName) {
            return response.sendStatus(400);
        }
        const internalName = requestedInternalName || getPngName(sanitizedName, request.user.directories);
        if (!internalName) {
            return response.sendStatus(400);
        }
        const avatarName = `${internalName}.png`;
        const char = JSON.stringify(charaFormatData(request.body, request.user.directories, avatarName));
        const chatsPath = path.join(request.user.directories.chats, internalName);

        if (!fs.existsSync(chatsPath)) fs.mkdirSync(chatsPath);

        if (!request.file) {
            const result = await writeCharacterData(DEFAULT_AVATAR_PATH, char, internalName, request);
            if (!result) {
                return response.status(500).send('Failed to write character data');
            }
            return response.send(avatarName);
        } else {
            const crop = tryParse(request.query.crop);
            const uploadPath = path.join(request.file.destination, request.file.filename);
            const result = await writeCharacterData(uploadPath, char, internalName, request, crop);
            fs.unlinkSync(uploadPath);
            if (!result) {
                return response.status(500).send('Failed to write character data');
            }
            return response.send(avatarName);
        }
    } catch (err) {
        console.error(err);
        response.sendStatus(500);
    }
});

function characterChatTarget(request, owner, filename) {
    return createCharacterChatTarget({
        chatsDirectory: request.user.directories.chats,
        backupDirectory: request.user.directories.backups,
        owner,
        filename,
        maxRecoveryStates: maxTotalChatBackups,
    });
}

function characterLifecycleHost(request) {
    return {
        backups: isChatBackupEnabled,
        recoveryTarget: locator => characterChatTarget(request, roleplayAvatarOwner(locator.avatar), locator.chat + '.jsonl'),
    };
}

function sendCharacterRoleplayError(response, error) {
    const code = String(error?.code || 'ROLEPLAY_IO_ERROR');
    const uncertain = error?.roleplayWritePending || ['ROLEPLAY_RECOVERY_REQUIRED', 'ROLEPLAY_ACCOUNT_UNAVAILABLE', 'ROLEPLAY_IO_ERROR'].includes(code)
        || code.startsWith('ROLEPLAY_STORE_') && code !== 'ROLEPLAY_STORE_FULL';
    const status = uncertain ? 503 : code === 'ROLEPLAY_STORE_FULL' ? 507 : error?.status || 409;
    if (status >= 500) console.error(error);
    return response.status(status).send({ error: code.slice(9).toLowerCase(), code });
}

/**
 * Enrols and lists the readable chats of one character; unreadable or foreign files stay ordinary leftovers.
 */
function characterChats(lease, request, avatar) {
    const directory = path.join(request.user.directories.chats, roleplayAvatarOwner(avatar));
    const tracked = [];
    const untracked = [];
    const vanished = [];
    const loose = [];
    let changed = false;
    for (const entry of fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }) : []) {
        if (!entry.isFile() || path.extname(entry.name) !== '.jsonl') continue;
        const locator = { group: false, chat: path.parse(entry.name).name, avatar };
        try {
            changed = readRoleplayChatLocked(lease, locator).changed || changed;
            tracked.push(locator);
        } catch (error) {
            if (isLooseFile(lease, 'chat', locator, error)) loose.push(path.join(directory, entry.name));
            else if (['ROLEPLAY_SOURCE_DAMAGED', 'ROLEPLAY_FOREIGN_SOURCE', 'ROLEPLAY_INVALID'].includes(error?.code)) untracked.push(locator);
            else throw error;
        }
    }
    if (changed) saveRoleplayAccount(lease);
    // Recorded chats whose files vanished out of band are still this character's; they retire rather than move.
    for (const resource of Object.values(roleplayLease(lease).state.resources)) {
        const { locator } = resource;
        if (resource.kind === 'chat' && resource.status === 'live' && !locator.group && locator.avatar === avatar
            && !tracked.some(item => item.chat === locator.chat)) vanished.push({ ...locator });
    }
    return { tracked, untracked, vanished, loose };
}

/**
 * A hard-linked or oversized file the store never recorded cannot be enrolled or observed as one file;
 * it stays an ordinary leftover and is removed as one after the recorded work.
 */
function isLooseFile(lease, kind, locator, error) {
    return error?.code === 'ROLEPLAY_STORE_DAMAGED' && !roleplayTrackedInstance(lease, kind, locator);
}

/** Enrols a readable card: 'tracked', 'damaged' when it cannot be parsed, or 'loose' (see isLooseFile). */
function enrolCharacterCard(lease, avatar) {
    if (roleplayTrackedInstance(lease, 'character', { avatar })) return 'tracked';
    try {
        if (readRoleplayEntityLocked(lease, 'character', avatar, { storage: true }).changed) saveRoleplayAccount(lease);
        return 'tracked';
    } catch (error) {
        if (isLooseFile(lease, 'character', { avatar }, error)) return 'loose';
        if (!isDamagedCard(error)) throw error;
        return 'damaged';
    }
}

function looseCardTask(lease, avatar, filename) {
    assertUntrackedRoleplayFiles(lease, [filename]);
    const stats = fs.lstatSync(filename, { bigint: true });
    return { task: 'loose-card-remove', avatar,
        physical: { dev: String(stats.dev), ino: String(stats.ino), birthtimeNs: String(stats.birthtimeNs) } };
}

// ponytail: server-generated keys; the browser does not retry renames with a stable key yet.
function renameCharacterCard(request, oldAvatar, newAvatar, bytes) {
    return withRoleplayAccount(characterBase(request), null, lease => {
        assertNativeMediaTargetIdle(lease, { kind: 'character', id: oldAvatar });
        assertNativeMediaTargetIdle(lease, { kind: 'character', id: newAvatar });
        const card = enrolCharacterCard(lease, oldAvatar);
        if (card === 'damaged') throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', 'The character card cannot be read.', 422);
        const { tracked, untracked, loose, vanished } = characterChats(lease, request, oldAvatar);
        const sidecars = [...tracked, ...untracked, ...loose.map(file => ({ group: false, avatar: oldAvatar, chat: path.parse(file).name }))];
        const moves = sidecars.map(from => ({ task: 'studio-rename', from, to: { ...from, avatar: newAvatar } }));
        for (const move of moves) checkStoryStudioMove(request.user.directories, move.from, move.to);
        const looseCard = card === 'loose' ? looseCardTask(lease, oldAvatar, path.join(request.user.directories.characters, oldAvatar)) : null;
        const result = commitRoleplayLifecycleLocked(lease, {
            action: 'character-rename',
            intent: { from: oldAvatar, to: newAvatar },
            steps: [
                { op: 'create', kind: 'character', locator: { avatar: newAvatar }, bytes },
                ...tracked.map(locator => ({ op: 'move', kind: 'chat', locator, destination: { ...locator, avatar: newAvatar } })),
                ...vanished.map(locator => ({ op: 'delete', kind: 'chat', locator })),
                ...card === 'tracked' ? [{ op: 'delete', kind: 'character', locator: { avatar: oldAvatar } }] : [],
            ],
            auxiliary: [
                { task: 'character-memory-rename', from: oldAvatar, to: newAvatar },
                { task: 'chat-folder-move', from: oldAvatar, to: newAvatar },
                ...moves,
                ...looseCard ? [looseCard] : [],
                { task: 'date-added-remove', entity: 'characters', id: oldAvatar },
            ],
        }, characterLifecycleHost(request));
        try { moveSharedScratchpadsLocked(lease, { kind: 'character', from: oldAvatar, to: newAvatar }); } catch (error) {
            console.warn('Could not move shared Scratchpad files after character rename.', error);
        }
        return result;
    });
}

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    if (typeof request.body?.avatar_url !== 'string' || !request.body.avatar_url
        || typeof request.body.new_name !== 'string' || !request.body.new_name) {
        return response.sendStatus(400);
    }

    const oldAvatarName = request.body.avatar_url;
    const newName = requestedCharacterName(request.body.new_name);
    if (!newName) {
        return response.status(400).send('Error: invalid name.');
    }
    const newInternalName = getPngName(sanitize(newName), request.user.directories);
    const newAvatarName = `${newInternalName}.png`;

    const oldAvatarPath = path.join(request.user.directories.characters, oldAvatarName);
    const newAvatarPath = path.join(request.user.directories.characters, newAvatarName);

    const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
    let dateAddedMoved = false;
    let oldDateAdded;
    let operationTime;

    try {
        operationTime = Date.now();
        oldDateAdded = ensureEntityDateAdded(
            dateAddedRoot,
            'characters',
            oldAvatarName,
            getCharacterDateAddedFallback(fs.statSync(oldAvatarPath)),
            operationTime,
        );
        prepareEntityDateAddedMove(dateAddedRoot, 'characters', oldAvatarName, newAvatarName, oldDateAdded, operationTime);
        dateAddedMoved = true;

        // Read old file, replace name int it
        const rawOldData = await readCharacterData(oldAvatarPath);
        if (rawOldData === undefined) throw new Error('Failed to read character file');

        const oldData = getCharaCardV2(JSON.parse(rawOldData), request.user.directories);
        // Neconyan: carry the sidecar's last opened chat onto the new avatar name,
        // falling back to the card for installs that predate the sidecar.
        prepareEntityLastChatMove(dateAddedRoot, oldAvatarName, newAvatarName, oldData?.chat);
        _.set(oldData, 'data.name', newName);
        _.set(oldData, 'name', newName);
        const newData = JSON.stringify(oldData);

        const oldBytes = await fsPromises.readFile(oldAvatarPath);
        renameCharacterCard(request, oldAvatarName, newAvatarName, write(oldBytes, newData));
        invalidateCharacterListCache(request.user.profile.handle);

        // Return new avatar name to ST
        return response.send({ avatar: newAvatarName });
    } catch (err) {
        if (dateAddedMoved && !err?.roleplayWritePending && fs.existsSync(oldAvatarPath) && !fs.existsSync(newAvatarPath)) {
            try {
                removeEntityDateAdded(dateAddedRoot, 'characters', newAvatarName, operationTime);
                removeEntityLastChat(dateAddedRoot, newAvatarName);
            } catch (rollbackError) {
                console.error('Could not clean up date-added metadata after a failed character rename.', rollbackError);
            }
        }
        if (err?.roleplayWritePending || String(err?.code).startsWith('ROLEPLAY_')) return sendCharacterRoleplayError(response, err);
        console.error(err);
        return response.sendStatus(500);
    }
});

router.post('/edit', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body) {
        console.warn('Error: no response body detected');
        response.status(400).send('Error: no response body detected');
        return;
    }

    const name = requestedCharacterName(request.body.ch_name);
    if (!name) {
        console.warn('Error: invalid name.');
        response.status(400).send('Error: invalid name.');
        return;
    }
    request.body.ch_name = name;

    if (typeof request.body.avatar_url !== 'string' || !request.body.avatar_url) {
        response.status(400).send('Error: invalid avatar.');
        return;
    }

    const avatarPath = path.join(request.user.directories.characters, request.body.avatar_url);

    if (request.body[CHARACTER_EMPTY_DEFINITION_SAVE_OVERRIDE] !== 'true') {
        try {
            const currentCharacter = tryParse(await readCharacterData(avatarPath));
            const suspiciousEmptyFields = getSuspiciousEmptyCharacterDefinitionFields(currentCharacter, request.body);

            if (suspiciousEmptyFields.length > 0) {
                const fieldList = suspiciousEmptyFields.map(field => field.label).join(', ');
                const message = [
                    'Neconyan blocked this character save because previously populated definition fields were submitted empty:',
                    `${fieldList}.`,
                    'Reload the page before editing this character again, or confirm the save if you intentionally cleared those fields.',
                ].join(' ');

                console.warn(`Blocked suspicious empty character definition save for ${request.body.avatar_url}: ${fieldList}`);
                response.status(409).send(message);
                return;
            }
        } catch (err) {
            console.warn('Could not inspect existing character data before edit save.', err);
        }
    }

    const targetFile = request.body.avatar_url;

    try {
        let char = charaFormatData(request.body, request.user.directories);
        char.chat = request.body.chat;
        char.create_date = request.body.create_date;
        char = JSON.stringify(char);
        let writeSucceeded;
        if (!request.file) {
            writeSucceeded = await writeCharacterData(avatarPath, char, targetFile, request, undefined, { preserveFileIdentity: true });
        } else {
            const crop = tryParse(request.query.crop);
            const newAvatarPath = path.join(request.file.destination, request.file.filename);
            invalidateThumbnail(request.user.directories, 'avatar', request.body.avatar_url);
            writeSucceeded = await writeCharacterData(newAvatarPath, char, targetFile, request, crop, { preserveFileIdentity: true });
            fs.unlinkSync(newAvatarPath);
        }
        if (!writeSucceeded) throw new Error('Failed to write character data.');

        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred, character edit invalidated.', err);
        return response.sendStatus(500);
    }
});

router.post('/edit-avatar', validateAvatarUrlMiddleware, async function (request, response) {
    const uploadPath = request.file ? path.join(request.file.destination, request.file.filename) : null;
    try {
        if (!request.body || !request.body.avatar_url) {
            return response.status(400).send('Error: no avatar_url in request body');
        }

        // A Scratchpad avatar review installs the server's own saved picture, never bytes sent by the browser.
        const review = request.body.scratchpad_avatar_review;
        let sourceInput = uploadPath;
        if (review !== undefined) {
            const bytes = withScratchpad(scratchpadAccountBase(request), lease =>
                assertScratchpadAvatarWriteLocked(lease, review, request.body.avatar_url, request.body.expected_revision));
            try { await decodeServerImage(bytes); } catch {
                return response.status(409).json({ message: uiText('The saved avatar picture could not be used. Review it again.') });
            }
            sourceInput = bytes;
        } else if (!request.file) {
            return response.status(400).send('Error: no file uploaded');
        } else if (!fs.existsSync(sourceInput)) {
            return response.status(400).send('Error: uploaded file does not exist');
        }
        const characterPath = path.join(request.user.directories.characters, request.body.avatar_url);
        if (!fs.existsSync(characterPath)) {
            return response.status(400).send('Error: character file does not exist');
        }
        const data = await readCharacterData(characterPath);
        if (!data) {
            return response.status(400).send('Error: failed to read character data');
        }

        const crop = tryParse(request.query.crop);
        const fileName = request.body.avatar_url;
        const writeSucceeded = await writeCharacterData(sourceInput, data, fileName, request, crop,
            { preserveFileIdentity: true, requireDecodable: review !== undefined });

        if (!writeSucceeded) throw new Error('Failed to write character avatar data.');

        // Reset thumbnail cache
        invalidateThumbnail(request.user.directories, 'avatar', request.body.avatar_url);

        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while editing avatar', err);
        const status = [400, 409].includes(err?.status) ? err.status : 500;
        return response.status(status).json({ message: status === 500 ? uiText('The character avatar could not be saved.') : err.message });
    } finally {
        if (uploadPath) {
            try { fs.unlinkSync(uploadPath); } catch (error) {
                if (error.code !== 'ENOENT') console.warn('Could not remove the temporary avatar upload.', error);
            }
        }
    }
});

/**
 * Handle a POST request to edit a character attribute.
 *
 * This function reads the character data from a file, updates the specified attribute,
 * and writes the updated data back to the file.
 *
 * @param {Object} request - The HTTP request object.
 * @param {Object} response - The HTTP response object.
 * @returns {void}
 */
router.post('/edit-attribute', validateAvatarUrlMiddleware, async function (request, response) {
    console.debug(request.body);
    if (!request.body) {
        console.warn('Error: no response body detected');
        return response.status(400).send('Error: no response body detected');
    }

    if (request.body.ch_name === '' || request.body.ch_name === undefined || request.body.ch_name === '.') {
        console.warn('Error: invalid name.');
        return response.status(400).send('Error: invalid name.');
    }

    if (request.body.field === 'json_data') {
        console.warn('Error: cannot edit json_data field.');
        return response.status(400).send('Error: cannot edit json_data field.');
    }

    try {
        const avatarPath = path.join(request.user.directories.characters, request.body.avatar_url);
        withRoleplayAccount(characterBase(request), null, lease => assertNativeMediaTargetIdle(lease,
            { kind: 'character', id: request.body.avatar_url }));
        const charJSON = await readCharacterData(avatarPath);
        if (typeof charJSON !== 'string') throw new Error('Failed to read character file');

        const char = JSON.parse(charJSON);
        if (request.body.field === 'nickname') {
            const trimmedNickname = normalizeCharacterNickname(request.body.value);
            char.data ??= {};
            if (trimmedNickname) {
                char.data.nickname = trimmedNickname;
            } else {
                delete char.data.nickname;
            }
            delete char.nickname;
        } else {
            //check if the field exists
            if (char[request.body.field] === undefined && char.data[request.body.field] === undefined) {
                console.warn('Error: invalid field.');
                response.status(400).send('Error: invalid field.');
                return;
            }
            char[request.body.field] = request.body.value;
            char.data[request.body.field] = request.body.value;
        }
        let newCharJSON = JSON.stringify(char);
        const targetFile = request.body.avatar_url;
        const writeSucceeded = await writeCharacterData(avatarPath, newCharJSON, targetFile, request, undefined, { preserveFileIdentity: true });
        if (!writeSucceeded) throw new Error('Failed to write character data.');
        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred, character edit invalidated.', err);
        return response.sendStatus(err?.status === 409 ? 409 : 500);
    }
});

/**
 * Handle a POST request to edit character properties.
 *
 * Merges the request body with the selected character and
 * validates the result against TavernCard V2 specification.
 *
 * @param {Object} request - The HTTP request object.
 * @param {Object} response - The HTTP response object.
 *
 * @returns {void}
 * */
router.post('/merge-attributes', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        if (Array.isArray(request.body.avatars)) {
            const { avatars, data, filter } = request.body;

            if (!_.isPlainObject(data)) {
                return response.status(400).send({ message: 'No valid update data provided.' });
            }

            let targetAvatars;
            if (avatars.length > 0) {
                for (const avatar of avatars) {
                    if (typeof avatar !== 'string' || forbiddenAvatarRegExp.test(avatar) || path.extname(avatar).toLowerCase() !== '.png') {
                        return response.status(400).send({ message: `Invalid avatar filename: ${avatar}` });
                    }
                }
                targetAvatars = avatars;
            } else {
                const files = fs.readdirSync(request.user.directories.characters);
                targetAvatars = files.filter(file => path.extname(file).toLowerCase() === '.png');
            }

            const updated = [];
            const skipped = [];
            const failed = [];

            const processOne = async (avatar) => {
                const avatarPath = path.join(request.user.directories.characters, avatar);

                try {
                    let shouldSkip = () => false;

                    if (filter && typeof filter.path === 'string') {
                        shouldSkip = (character) => _.get(character, filter.path) === undefined;
                    }

                    const result = await mergeCharacterUpdate(avatarPath, avatar, data, request, shouldSkip);
                    if (result.ok) {
                        updated.push(avatar);
                    } else if (result.skipped) {
                        skipped.push(avatar);
                    } else {
                        console.warn(`Bulk merge failed for ${avatar}:`, result.error);
                        failed.push(avatar);
                    }
                } catch (error) {
                    console.error(`Bulk merge failed for ${avatar}:`, error);
                    failed.push(avatar);
                }
            };

            for (let i = 0; i < targetAvatars.length; i += BULK_MERGE_CONCURRENCY) {
                const batch = targetAvatars.slice(i, i + BULK_MERGE_CONCURRENCY);
                await Promise.allSettled(batch.map(processOne));
            }

            return response.send({ updated, skipped, failed });
        }

        const update = request.body;
        const avatarPath = path.join(request.user.directories.characters, update.avatar);

        const result = await mergeCharacterUpdate(avatarPath, update.avatar, update, request);
        if (result.ok) {
            response.sendStatus(200);
        } else {
            console.warn(result.error);
            response.status(400).send({ message: formatLocaleSlots(uiText('Validation failed for ${0}'), String(update.avatar)), error: result.error });
        }
    } catch (exception) {
        if (exception?.roleplayWritePending || String(exception?.code).startsWith('ROLEPLAY_')) return sendCharacterRoleplayError(response, exception);
        console.error('Unexpected error while saving character.', exception);
        response.status(500).send({ message: 'Unexpected error while saving character.' });
    }
});

// Neconyan: recording which chat a character last had open must not rewrite the
// card. Upstream routes this through /merge-attributes, which re-encodes the PNG
// on every chat switch and resets the file's timestamps.
router.post('/last-chat', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        const avatar = request.body?.avatar;
        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send({ message: 'No avatar provided.' });
        }

        const chatName = request.body?.chat;
        if (chatName !== undefined && chatName !== null && typeof chatName !== 'string') {
            return response.status(400).send({ message: 'Invalid chat name provided.' });
        }

        setEntityLastChat(getEntityDateAddedRoot(request.user.directories), avatar, chatName ?? '');
        return response.sendStatus(200);
    } catch (exception) {
        console.error('Could not save the last opened chat.', exception);
        return response.status(500).send({ message: 'Unexpected error while saving the last opened chat.' });
    }
});

// ponytail: server-generated keys; the browser does not retry deletions with a stable key yet.
/** With a Litterbox `item` the originals go only after a last look at the copy, and the memory they own stays until the item is purged. */
function deleteCharacterCard(request, avatar, avatarPath, chatsDirectory, deleteChats, item = null) {
    return withRoleplayAccount(characterBase(request), null, lease => {
        assertNativeMediaTargetIdle(lease, { kind: 'character', id: avatar });
        assertExpectedCardRevision(request, avatarPath);
        if (item) beginCharacterDeleteLocked(lease, item);
        const card = enrolCharacterCard(lease, avatar);
        const cardTracked = card === 'tracked';
        const chats = deleteChats ? characterChats(lease, request, avatar) : { tracked: [], untracked: [], vanished: [], loose: [] };
        chats.tracked.push(...chats.vanished);
        const looseCard = card === 'loose' ? looseCardTask(lease, avatar, avatarPath) : null;
        const all = [...chats.tracked, ...chats.untracked];
        const sidecars = [...all, ...chats.loose.map(file => ({ group: false, avatar, chat: path.parse(file).name }))];
        if (!cardTracked && !chats.tracked.length) {
            const chatFiles = all.map(locator => path.join(chatsDirectory, locator.chat + '.jsonl'));
            assertUntrackedRoleplayFiles(lease, [avatarPath, ...chatFiles, ...chats.loose]);
            const targets = all.map(locator => characterChatTarget(request, roleplayAvatarOwner(avatar), locator.chat + '.jsonl'));
            if (deleteChats) {
                for (const target of isChatBackupEnabled ? targets : []) {
                    runChatRecoveryBestEffort(() => markChatDeleted(target), 'Failed to mark chat recovery state for deletion; continuing with character deletion.');
                }
                fs.rmSync(chatsDirectory, { recursive: true, force: true });
                for (const locator of sidecars) removeStoryStudioSidecar(request.user.directories, locator);
                for (const target of targets) {
                    runChatRecoveryBestEffort(() => clearChatRecoveryState(target), 'Failed to clear chat recovery state after character deletion.');
                }
            }
            fs.unlinkSync(avatarPath);
            try { forgetSharedScratchpadsLocked(lease, { kind: 'character', id: avatar }); } catch (error) {
                console.warn('Could not remove shared Scratchpad files after character deletion.', error);
            }
            if (item) return finishCharacterDeleteLocked(lease, item);
            removeSourceMemory(request.user.directories, { avatar, deleteChats });
            return null;
        }
        const result = commitRoleplayLifecycleLocked(lease, {
            action: 'character-delete',
            intent: { avatar, deleteChats },
            steps: [
                ...card === 'loose' ? [] : [{ op: cardTracked ? 'delete' : 'discard', kind: 'character', locator: { avatar } }],
                ...chats.tracked.map(locator => ({ op: 'delete', kind: 'chat', locator })),
                ...chats.untracked.map(locator => ({ op: 'discard', kind: 'chat', locator })),
            ],
            auxiliary: [
                ...all.map(locator => ({ task: 'chat-recovery-clear', locator })),
                ...sidecars.map(locator => ({ task: 'studio-remove', locator })),
                ...item ? [] : [{ task: 'source-memory-remove', avatar, world: '', deleteChats }],
                ...deleteChats ? [{ task: 'chat-folder-remove', avatar }] : [],
                ...looseCard ? [looseCard] : [],
            ],
        }, characterLifecycleHost(request));
        try { forgetSharedScratchpadsLocked(lease, { kind: 'character', id: avatar }); } catch (error) {
            console.warn('Could not remove shared Scratchpad files after character deletion.', error);
        }
        return item ? finishCharacterDeleteLocked(lease, item) : result;
    });
}

router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    const avatar = request.body?.avatar_url;
    if (typeof avatar !== 'string' || !avatar) {
        return response.sendStatus(400);
    }

    const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatar);
    if (!avatarPath) {
        console.error('Malicious filename prevented');
        return response.sendStatus(403);
    }

    try {
        recoverFileWriteSync(avatarPath);
    } catch (error) {
        console.error('Could not recover character before deletion.', error);
        return response.sendStatus(500);
    }
    if (!fs.existsSync(avatarPath)) {
        return response.sendStatus(400);
    }

    const dir_name = avatar.replace('.png', '');
    const chatsRoot = path.resolve(request.user.directories.chats);
    const chatsDirectory = path.resolve(chatsRoot, dir_name);

    if (!dir_name.length || path.dirname(chatsDirectory) !== chatsRoot) {
        console.error('Malicious dirname prevented');
        return response.sendStatus(403);
    }

    const deleteChats = request.body.delete_chats == true;
    let item = null;
    let litterbox = null;
    try {
        if (disposalOf(request) === 'litterbox') item = await captureCharacter({ base: characterBase(request), avatar, deleteChats, batch: request.body.batch });
        const result = deleteCharacterCard(request, avatar, avatarPath, chatsDirectory, deleteChats, item);
        if (item) litterbox = result;
    } catch (error) {
        if (item) settleFailedMove(characterBase(request), item, LITTERBOX_KIND_HOOKS, { host: roleplayNativeHost });
        if (sendLitterboxError(response, error)) return;
        if (error?.roleplayWritePending || String(error?.code).startsWith('ROLEPLAY_')) return sendCharacterRoleplayError(response, error);
        console.error('Could not delete character.', error);
        return response.sendStatus(500);
    }
    try {
        removeEntityDateAdded(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            avatar,
        );
    } catch (metadataError) {
        console.error('Could not remove date-added metadata after character deletion.', metadataError);
    }
    try {
        removeEntityLastChat(getEntityDateAddedRoot(request.user.directories), avatar);
    } catch (metadataError) {
        console.error('Could not remove last-chat metadata after character deletion.', metadataError);
    }
    if (!litterbox && request.body.disposal !== 'internal') {
        try {
            withRoleplayAccount(characterBase(request), null, lease => noteDeletedForGoodLocked(lease, { kind: 'character', target: avatar }));
        } catch (error) {
            console.error('Could not leave word for the Time Machine after character deletion.', error);
        }
    }
    invalidateThumbnail(request.user.directories, 'avatar', avatar);
    invalidateCharacterListCache(request.user.profile.handle);

    return litterbox ? response.json({ ok: true, litterbox }) : response.sendStatus(200);
});

/**
 * HTTP POST endpoint for the "/api/characters/regenerate-thumbnail" route.
 *
 * Invalidates the cached avatar thumbnail for a character and regenerates it from the original avatar file.
 *
 * @param {import("express").Request} request The HTTP request object. Body: `{ avatar_url: string }`
 * @param {import("express").Response} response The HTTP response object.
 */
router.post('/regenerate-thumbnail', validateAvatarUrlMiddleware, async function (request, response) {
    const avatar = request.body?.avatar_url;
    if (typeof avatar !== 'string' || !avatar) {
        return response.sendStatus(400);
    }

    const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatar);
    if (!avatarPath) {
        console.error('Malicious filename prevented');
        return response.sendStatus(403);
    }

    if (!fs.existsSync(avatarPath)) {
        return response.status(404).json({ error: 'Character avatar file not found.' });
    }

    try {
        invalidateThumbnail(request.user.directories, 'avatar', avatar);
        const result = await generateThumbnail(request.user.directories, 'avatar', avatar, true);
        return response.json({
            ok: true,
            regenerated: result.path !== null,
            aspectRatio: result.aspectRatio,
        });
    } catch (error) {
        console.error('Failed to regenerate thumbnail for', avatar, error);
        return response.status(500).json({ error: 'Failed to regenerate thumbnail.' });
    }
});

/** Adds picture labels to a list answer without storing them in the cached list. */
function withThumbnailVersions(directories, characters) {
    const versions = thumbnailVersions(directories, 'avatar', characters.map(character => character.avatar));
    return characters.map(character => ({ ...character, thumbnail_version: versions[character.avatar] }));
}

/**
 * HTTP POST endpoint for the "/api/characters/all" route.
 *
 * This endpoint is responsible for reading character files from the `charactersPath` directory,
 * parsing character data, calculating stats for each character and responding with the data.
 * Stats are calculated only on the first run, on subsequent runs the stats are fetched from
 * the `charStats` variable.
 * The stats are calculated by the `calculateStats` function.
 * The characters are processed by the `processCharacter` function.
 *
 * @param  {import("express").Request} request The HTTP request object.
 * @param  {import("express").Response} response The HTTP response object.
 * @return {void}
 */
router.post('/all', async function (request, response) {
    try {
        recoverFileWritesInDirectorySync(request.user.directories.characters);
        const lastChatByFile = readEntityLastChats(getEntityDateAddedRoot(request.user.directories));
        const cachedEntry = useShallowCharacters ? getCharacterListCacheEntry(request.user.profile.handle, request.user.directories) : undefined;
        if (cachedEntry) {
            // Cache hit: overlay the fresh last-chat pointer on shallow copies and
            // refresh only the characters whose pointed chat file changed, so a chat
            // switch or a saved message never serves stale sizes.
            const data = await applyCharacterListChatOverlay(request.user.directories, cachedEntry, lastChatByFile);
            return response.send(withThumbnailVersions(request.user.directories, data));
        }
        const files = fs.readdirSync(request.user.directories.characters);
        const pngFiles = files.filter(file => file.endsWith('.png'));
        const fileStats = new Map();
        const dateAddedEntries = pngFiles.map(file => {
            try {
                const fileStat = fs.statSync(path.join(request.user.directories.characters, file));
                fileStats.set(file, fileStat);
                return { id: file, fallback: getCharacterDateAddedFallback(fileStat) };
            } catch {
                return null;
            }
        }).filter(Boolean);
        const dateAddedByFile = reconcileEntityDateAdded(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            dateAddedEntries,
        );
        // Neconyan: capture the initial probes BEFORE the scan tasks start, so a probe
        // can never observe a save that the statistics it is stored beside missed.
        const initialProbes = useShallowCharacters
            ? buildCharacterListChatProbes(request.user.directories, pngFiles, lastChatByFile)
            : undefined;
        const characters = new Array(pngFiles.length);
        let nextIndex = 0;
        const workers = Array.from({ length: Math.min(CHARACTER_LIST_PROCESS_CONCURRENCY, pngFiles.length) }, async () => {
            while (nextIndex < pngFiles.length) {
                const index = nextIndex;
                nextIndex++;
                const file = pngFiles[index];
                characters[index] = await processCharacter(file, request.user.directories, {
                    shallow: useShallowCharacters,
                    fileStat: fileStats.get(file),
                });
            }
        });
        await Promise.all(workers);
        const data = characters.filter(c => c.name);
        // Neconyan: the sidecar owns the date added. The last-chat pointer is NOT baked
        // into the cached objects: each card keeps its own pointer as the fallback, and
        // the sidecar value is overlaid per request below so later switches and seeds
        // are reflected on cache hits.
        for (const character of data) {
            character.date_added = dateAddedByFile.get(character.avatar);
        }
        if (useShallowCharacters) {
            setCharacterListCache(request.user.profile.handle, data, request.user.directories, initialProbes);
        }
        return response.send(withThumbnailVersions(request.user.directories, overlayCharacterListChats(data, lastChatByFile)));
    } catch (err) {
        console.error(err);
        const isRangeError = err instanceof RangeError;
        response.status(500).send({ overflow: isRangeError, error: true });
    }
});

router.post('/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);
        const item = request.body.avatar_url;
        const filePath = path.join(request.user.directories.characters, item);

        if (!fs.existsSync(filePath)) {
            return response.sendStatus(404);
        }

        // A review needs the data and revision from the same bytes, without the browser or card caches.
        if (request.body.with_revision === true) {
            const snapshot = withRoleplayAccount(characterBase(request), null, () => {
                recoverFileWriteSync(filePath);
                const bytes = fs.readFileSync(filePath);
                const jsonData = read(bytes);
                return {
                    character: { ...getCharaCardV2(JSON.parse(jsonData), request.user.directories, false), avatar: item, json_data: jsonData },
                    revision: createHash('sha256').update(bytes).digest('hex'),
                };
            });
            return response.set('X-Character-Revision', snapshot.revision).send(snapshot.character);
        }

        const data = await processCharacter(item, request.user.directories, { shallow: false });
        let fileStat;
        try {
            fileStat = fs.statSync(filePath);
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return response.sendStatus(404);
            }
            throw error;
        }
        const dateAddedByFile = reconcileEntityDateAdded(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            [{ id: item, fallback: getCharacterDateAddedFallback(fileStat) }],
        );
        data.date_added = dateAddedByFile.get(item);
        if (data.date_added === undefined) {
            return response.sendStatus(404);
        }
        // Neconyan: see the sidecar overlay in POST /all.
        data.chat = getEntityLastChat(getEntityDateAddedRoot(request.user.directories), item) ?? data.chat;

        return response.send({ ...data, thumbnail_version: thumbnailVersion(request.user.directories, 'avatar', item, fileStat) });
    } catch (err) {
        console.error(err);
        response.sendStatus(500);
    }
});

router.post('/chats', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const expectedOwner = request.get('X-Neconyan-Account');
        if (expectedOwner && expectedOwner !== request.user?.profile?.handle) {
            return response.status(409).send({ error: 'account_changed', code: 'ROLEPLAY_ACCOUNT_CHANGED' });
        }
        if (!request.body) return response.sendStatus(400);

        const characterDirectory = (request.body.avatar_url).replace('.png', '');
        const chatsDirectory = path.join(request.user.directories.chats, characterDirectory);
        const requestedFileName = request.body.file_name
            ? sanitize(`${String(request.body.file_name).replace(/\.jsonl$/i, '')}.jsonl`)
            : '';
        const recoveryTarget = requestedFileName
            ? createCharacterChatTarget({
                chatsDirectory: request.user.directories.chats,
                backupDirectory: request.user.directories.backups,
                owner: characterDirectory,
                filename: requestedFileName,
                maxRecoveryStates: maxTotalChatBackups,
            })
            : null;

        if (!fs.existsSync(chatsDirectory)) {
            if (isChatBackupEnabled && recoveryTarget && isChatRecoverable(recoveryTarget)) {
                return response.send([{ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 }]);
            }
            return response.send({ error: true });
        }

        const files = fs.readdirSync(chatsDirectory, { withFileTypes: true });
        const jsonFiles = files.filter(file => file.isFile() && path.extname(file.name) === '.jsonl').map(file => file.name);

        if (jsonFiles.length === 0) {
            if (isChatBackupEnabled && recoveryTarget && isChatRecoverable(recoveryTarget)) {
                return response.send([{ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 }]);
            }
            return response.send([]);
        }

        if (request.body.simple) {
            return response.send(jsonFiles.map(file => ({ file_name: file, file_id: path.parse(file).name })));
        }

        const jsonFilesPromise = jsonFiles.map((file) => {
            const withMetadata = !!request.body.metadata;
            const pathToFile = path.join(request.user.directories.chats, characterDirectory, file);
            return getChatInfo(pathToFile, {}, withMetadata);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise)).filter(x => x.status === 'fulfilled').map(x => x.value);
        const validFiles = chatData.filter(i => i.file_name);

        if (recoveryTarget && !validFiles.some(file => file.file_name === requestedFileName)) {
            // Neconyan: retain the persisted target so the strict load endpoint can recover or reject it.
            const requestedChat = readChatJsonlStrict(recoveryTarget.activePath);
            const hasRecoverableSnapshot = isChatBackupEnabled && isChatRecoverable(recoveryTarget);
            if ((requestedChat.status === 'corrupt' && requestedChat.data !== null) || hasRecoverableSnapshot) {
                validFiles.push({ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 });
            }
        }

        return response.send(validFiles);
    } catch (error) {
        // Neconyan: a listing failure must be distinguishable from a character that has no chats yet.
        console.error(error);
        return response.status(500).send({ error: true });
    }
});

const pendingImportNames = new Set();
const importReservedName = Symbol('importReservedName');
const importCreatesCard = Symbol('importCreatesCard');

/**
 * Gets an available PNG name and reserves it for an import until its request finishes.
 * @param {string} file File name
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {import('express').Request} [request] Import request
 * @returns {string} The name for the uploaded PNG file
 */
function getPngName(file, directories, request) {
    // Neconyan: Windows forbids <>:"/\|?* in file names, so sanitise imports there. POSIX keeps pipes.
    file = sanitiseFilenameForWindows(file);
    // A name such as '..' or 'a/b' must never leave the characters folder.
    if (typeof file !== 'string' || path.basename(file) !== file || /^\.*$/.test(file) || file.includes('\0')) {
        file = sanitize(String(file ?? ''), { replacement: sanitizeSafeCharacterReplacements }) || 'character';
    }
    let i = 1;
    const baseName = file;
    const filename = () => path.join(directories.characters, `${file}.png`);
    while (fs.existsSync(filename()) || pendingImportNames.has(filename())) {
        file = baseName + i;
        i++;
    }
    if (request) {
        request[importReservedName] = filename();
        pendingImportNames.add(filename());
    }
    return file;
}

/**
 * Gets the preserved name for the uploaded file if the request is valid.
 * @param {import("express").Request} request - Express request object
 * @returns {string | undefined} - The preserved name if the request is valid, otherwise undefined
 */
function getPreservedName(request) {
    if (typeof request.body.preserved_name !== 'string' || request.body.preserved_name.length === 0) {
        return undefined;
    }
    // Neconyan: preserved names bypass getPngName, so sanitise them for Windows too.
    return sanitiseFilenameForWindows(path.parse(request.body.preserved_name).name) || undefined;
}

router.post('/import', async function (request, response) {
    if (!request.body || !request.file) return response.sendStatus(400);

    const uploadPath = path.join(request.file.destination, request.file.filename);
    try {
        const format = request.body.file_type;
        const preservedFileName = getPreservedName(request);
        request[importCreatesCard] = !preservedFileName;
        if (preservedFileName) {
            recoverFileWriteSync(path.join(request.user.directories.characters, `${preservedFileName}.png`));
        }
        if (request.body.expected_revision !== undefined && request.body.expected_revision !== '') {
            // The same check runs again inside the account lease when the card is published.
            if (!preservedFileName) throw roleplayError('ROLEPLAY_CHARACTER_REVISION_INVALID', 'An expected revision needs the character it replaces.', 400);
            assertExpectedCardRevision(request, path.join(request.user.directories.characters, `${preservedFileName}.png`));
        }
        const formatImportFunctions = {
            'yaml': importFromYaml,
            'yml': importFromYaml,
            'json': importFromJson,
            'png': importFromPng,
            'charx': importFromCharX,
            'byaf': importFromByaf,
        };
        const importFunction = Object.hasOwn(formatImportFunctions, format) ? formatImportFunctions[format] : null;

        if (!importFunction) {
            throw new Error(`Unsupported format: ${format}`);
        }

        const fileName = await importFunction(uploadPath, { request, response }, preservedFileName);

        if (!fileName) {
            console.warn('Failed to import character');
            return response.sendStatus(400);
        }

        if (preservedFileName) {
            invalidateThumbnail(request.user.directories, 'avatar', `${preservedFileName}.png`);
        }

        response.send({ file_name: fileName });
    } catch (err) {
        if (String(err?.code).startsWith('ROLEPLAY_')) return sendCharacterRoleplayError(response, err);
        console.error(err);
        response.send({ error: true });
    } finally {
        pendingImportNames.delete(request[importReservedName]);
        fs.rmSync(uploadPath, { force: true });
    }
});

router.post('/duplicate', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body.avatar_url) {
            console.warn('avatar URL not found in request body');
            console.debug(request.body);
            return response.sendStatus(400);
        }
        let filename = path.join(request.user.directories.characters, sanitize(request.body.avatar_url));
        if (!fs.existsSync(filename)) {
            console.error('file for dupe not found', filename);
            return response.sendStatus(404);
        }
        let suffix = 1;
        let newFilename = filename;

        // If filename ends with a _number, increment the number
        const nameParts = path.basename(filename, path.extname(filename)).split('_');
        const lastPart = nameParts[nameParts.length - 1];

        let baseName;

        if (!isNaN(Number(lastPart)) && nameParts.length > 1) {
            suffix = parseInt(lastPart) + 1;
            baseName = nameParts.slice(0, -1).join('_'); // construct baseName without suffix
        } else {
            baseName = nameParts.join('_'); // original filename is completely the baseName
        }

        newFilename = path.join(request.user.directories.characters, `${baseName}_${suffix}${path.extname(filename)}`);

        while (fs.existsSync(newFilename)) {
            let suffixStr = '_' + suffix;
            newFilename = path.join(request.user.directories.characters, `${baseName}${suffixStr}${path.extname(filename)}`);
            suffix++;
        }

        const operationTime = Date.now();
        const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
        const newAvatarName = path.basename(newFilename);
        recoverFileWriteSync(filename);
        const bytes = fs.readFileSync(filename);
        publishCharacterCard(request, newAvatarName, bytes, () => tryWriteFileSync(newFilename, bytes, undefined, { expectedFileAbsent: true }));
        try {
            createEntityDateAdded(dateAddedRoot, 'characters', newAvatarName, operationTime);
        } catch (metadataError) {
            console.error('Could not record date-added metadata after duplicating a character.', metadataError);
        }
        invalidateCharacterListCache(request.user.profile.handle);
        console.info(`${filename} was copied to ${newFilename}`);
        response.send({ path: path.parse(newFilename).base });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body.format || !request.body.avatar_url) {
            return response.sendStatus(400);
        }

        let filename = path.join(request.user.directories.characters, sanitize(request.body.avatar_url));

        if (!fs.existsSync(filename)) {
            return response.sendStatus(404);
        }

        switch (request.body.format) {
            case 'png': {
                recoverFileWriteSync(filename);
                const rawBuffer = await fsPromises.readFile(filename);
                const rawData = read(rawBuffer);
                const mutatedData = mutateJsonString(rawData, unsetPrivateFields);
                const mutatedBuffer = write(rawBuffer, mutatedData);
                const contentType = mime.lookup(filename) || 'image/png';
                response.setHeader('Content-Type', contentType);
                response.setHeader('Content-Disposition', `attachment; filename="${encodeURI(path.basename(filename))}"`);
                return response.send(mutatedBuffer);
            }
            case 'json': {
                try {
                    const json = await readCharacterData(filename);
                    if (json === undefined) return response.sendStatus(400);
                    const jsonObject = getCharaCardV2(JSON.parse(json), request.user.directories);
                    unsetPrivateFields(jsonObject);
                    return response.type('json').send(JSON.stringify(jsonObject, null, 4));
                } catch {
                    return response.sendStatus(400);
                }
            }
        }

        return response.sendStatus(400);
    } catch (err) {
        console.error('Character export failed', err);
        response.sendStatus(500);
    }
});
