import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

import { read as readCard } from './character-card-parser.js';
import { serverDirectory } from './server-directory.js';
import { createFileSummaryCache, fileStatIdentity, sameFileStatIdentity } from './file-summary-cache.js';
import { recoverFileWriteSync, tryWriteFileSync } from './util.js';
import { parseSavedWorldInfo } from './world-info-file.js';
import { getExistingWorldInfoFilename, getWorldInfoFilename } from './endpoints/worldinfo.js';
import { writeAuthoringFileLocked } from './authoring-store.js';
import { roleplayAccountBase, roleplayAccountStamp, withRoleplayAccount } from './roleplay-store.js';

export const HOME_CHARACTER_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const HOME_CHARACTER_MANIFEST_ROOT = path.join(serverDirectory, 'default', 'content', 'home-characters');
export const HOME_CHARACTER_SPRITE_ROOT = 'Neconyan Characters';
export const HOME_CHARACTER_MARKER = '.neconyan-home-character.json';
export const HOME_CHARACTER_EXPRESSION_NAMES = Object.freeze([
    'admiration',
    'amusement',
    'anger',
    'annoyance',
    'approval',
    'caring',
    'confusion',
    'curiosity',
    'desire',
    'disappointment',
    'disapproval',
    'disgust',
    'embarrassment',
    'excitement',
    'fear',
    'gratitude',
    'grief',
    'joy',
    'love',
    'nervousness',
    'neutral',
    'optimism',
    'pride',
    'realization',
    'relief',
    'remorse',
    'sadness',
    'surprise',
]);

const HOME_CHARACTER_EXPRESSION_SET = new Set(HOME_CHARACTER_EXPRESSION_NAMES);
const manifestCache = new Map();
const installLocks = new Map();
const homeCharacterMetadataCache = createFileSummaryCache();

/**
 * Clears cached home-character metadata entries read from installed character PNGs.
 */
export function clearHomeCharacterMetadataCache() {
    homeCharacterMetadataCache.clear();
}

/**
 * Clears cached manifest entries (primarily for tests).
 */
export function clearHomeCharacterManifestCache() {
    manifestCache.clear();
}

/**
 * Normalizes a card's `neconyan_home_character` extension object.
 * @param {any} raw Raw extension object
 * @returns {{ id: string, version: string } | null}
 */
export function normalizeHomeCharacterMetadata(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!HOME_CHARACTER_ID_PATTERN.test(id)) return null;
    const version = raw.version !== undefined && raw.version !== null ? String(raw.version).trim() : '';
    return { id, version };
}

/**
 * Extracts normalized `neconyan_home_character` metadata from a parsed character card.
 * Rejects cards carrying `neconyan_assistant` metadata so assistants and home characters stay strictly separate.
 * @param {any} card Parsed character card object
 * @returns {{ id: string, version: string } | null}
 */
export function homeCharacterMetadataFromCard(card) {
    if (card?.data?.extensions?.neconyan_assistant || card?.extensions?.neconyan_assistant) {
        return null;
    }
    return normalizeHomeCharacterMetadata(card?.data?.extensions?.neconyan_home_character);
}

/**
 * Resolves a relative path within the bundled home-character root, refusing traversal or symlink escapes.
 * @param {string} root Manifest root directory
 * @param {string} relativePath Relative asset path
 * @param {{ mustBeDirectory?: boolean }} [options]
 * @returns {string}
 */
function resolveContainedPath(root, relativePath, { mustBeDirectory = false } = {}) {
    if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) {
        throw new Error(`Invalid bundled home-character asset path: ${relativePath}`);
    }
    const realRoot = fs.realpathSync(root);
    const candidate = path.resolve(realRoot, relativePath);
    const relative = path.relative(realRoot, candidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`Bundled home-character asset escapes root: ${relativePath}`);
    }
    const realTarget = fs.realpathSync(candidate);
    const realRelative = path.relative(realRoot, realTarget);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
        throw new Error(`Bundled home-character symlink escapes root: ${relativePath}`);
    }
    const stat = fs.statSync(realTarget);
    if (mustBeDirectory ? !stat.isDirectory() : !stat.isFile()) {
        throw new Error(`Bundled home-character asset has unexpected type: ${relativePath}`);
    }
    return realTarget;
}

/**
 * Lists valid canonical `.webp` expression sprites present in a bundled expressions directory.
 * @param {string} expressionsPath Resolved expressions directory path
 * @returns {string[]} Sorted filenames (e.g. `['joy.webp', 'neutral.webp']`)
 */
export function listBundledHomeCharacterSprites(expressionsPath) {
    if (!expressionsPath || !fs.existsSync(expressionsPath)) return [];
    let entries;
    try {
        entries = fs.readdirSync(expressionsPath, { withFileTypes: true });
    } catch {
        return [];
    }
    const sprites = [];
    for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (ext !== '.webp') continue;
        const stem = path.basename(entry.name, ext).toLowerCase();
        if (!HOME_CHARACTER_EXPRESSION_SET.has(stem)) continue;
        sprites.push(entry.name);
    }
    return sprites.sort((a, b) => a.localeCompare(b));
}

/**
 * Loads and validates the bundled home-character manifest.
 * @param {{ manifestRoot?: string }} [options]
 * @returns {{ version: number, characters: Array<object>, byId: Map<string, object> }}
 */
export function loadHomeCharacterManifest({ manifestRoot = HOME_CHARACTER_MANIFEST_ROOT } = {}) {
    const resolvedRoot = path.resolve(manifestRoot);
    const cached = manifestCache.get(resolvedRoot);
    if (cached) return cached;

    const manifestPath = path.join(resolvedRoot, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
        const empty = { version: 1, characters: [], byId: new Map() };
        manifestCache.set(resolvedRoot, empty);
        return empty;
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest || !Array.isArray(manifest.characters)) {
        throw new Error('Bundled home-character manifest must contain a characters array.');
    }

    const characters = [];
    const byId = new Map();

    for (const rawEntry of manifest.characters) {
        const id = typeof rawEntry?.id === 'string' ? rawEntry.id.trim() : '';
        if (!HOME_CHARACTER_ID_PATTERN.test(id)) {
            throw new Error(`Invalid bundled home-character id: ${rawEntry?.id}`);
        }
        if (byId.has(id)) {
            throw new Error(`Duplicate bundled home-character id: ${id}`);
        }
        const version = typeof rawEntry.version === 'string' && rawEntry.version.trim()
            ? rawEntry.version.trim()
            : '';
        if (!version) {
            throw new Error(`Bundled home-character ${id} is missing version.`);
        }
        const cardPath = resolveContainedPath(resolvedRoot, rawEntry.card);
        const portraitPath = resolveContainedPath(resolvedRoot, rawEntry.portrait || rawEntry.card);
        const cardJsonPath = rawEntry.cardJson ? resolveContainedPath(resolvedRoot, rawEntry.cardJson) : null;
        const lorebookPath = rawEntry.lorebook ? resolveContainedPath(resolvedRoot, rawEntry.lorebook) : null;
        const expressionsPath = rawEntry.expressions
            ? resolveContainedPath(resolvedRoot, rawEntry.expressions, { mustBeDirectory: true })
            : null;

        // Verify card PNG carries the expected non-assistant home-character marker.
        const cardText = readCard(fs.readFileSync(cardPath));
        const parsedCard = JSON.parse(cardText);
        if (parsedCard?.data?.extensions?.neconyan_assistant || parsedCard?.extensions?.neconyan_assistant) {
            throw new Error(`Bundled home-character ${id} must not carry neconyan_assistant metadata.`);
        }
        const marker = homeCharacterMetadataFromCard(parsedCard);
        if (!marker || marker.id !== id || marker.version !== version) {
            throw new Error(`Bundled home-character ${id} card marker does not match manifest.`);
        }

        let lorebookEntryCount = Number(rawEntry.lorebookEntryCount) || 0;
        if (lorebookPath) {
            const parsedLorebook = parseSavedWorldInfo(fs.readFileSync(lorebookPath, 'utf8'));
            if (!parsedLorebook || typeof parsedLorebook.entries !== 'object' || parsedLorebook.entries === null) {
                throw new Error(`Bundled home-character ${id} lorebook is invalid.`);
            }
            lorebookEntryCount = Object.keys(parsedLorebook.entries).length;
        }

        const portraitVersion = createHash('sha256')
            .update(fs.readFileSync(portraitPath))
            .digest('hex')
            .slice(0, 12);

        const lorebookName = typeof rawEntry.lorebookName === 'string' && rawEntry.lorebookName.trim()
            ? rawEntry.lorebookName.trim()
            : (typeof parsedCard?.data?.extensions?.world === 'string' ? parsedCard.data.extensions.world.trim() : '');

        const entry = Object.freeze({
            id,
            version,
            name: typeof rawEntry.name === 'string' && rawEntry.name.trim() ? rawEntry.name.trim() : String(parsedCard?.data?.name || id),
            creator: typeof rawEntry.creator === 'string' ? rawEntry.creator.trim() : String(parsedCard?.data?.creator || ''),
            tagline: typeof rawEntry.tagline === 'string' ? rawEntry.tagline.trim() : '',
            summary: typeof rawEntry.summary === 'string' ? rawEntry.summary.trim() : '',
            tags: Array.isArray(rawEntry.tags) ? rawEntry.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim()) : [],
            alternateGreetingCount: Number.isFinite(Number(rawEntry.alternateGreetingCount))
                ? Number(rawEntry.alternateGreetingCount)
                : (Array.isArray(parsedCard?.data?.alternate_greetings) ? parsedCard.data.alternate_greetings.length : 0),
            purrksCount: Number.isFinite(Number(rawEntry.purrksCount))
                ? Number(rawEntry.purrksCount)
                : (Array.isArray(parsedCard?.data?.extensions?.neconyan_purrks?.items) ? parsedCard.data.extensions.neconyan_purrks.items.length : 0),
            lorebookName,
            lorebookEntryCount,
            portraitVersion,
            cardPath,
            cardJsonPath,
            portraitPath,
            lorebookPath,
            expressionsPath,
        });

        characters.push(entry);
        byId.set(id, entry);
    }

    const result = {
        version: Number(manifest.version) || 1,
        characters: Object.freeze(characters),
        byId,
    };
    manifestCache.set(resolvedRoot, result);
    return result;
}

/**
 * Reads `neconyan_home_character` metadata from a user's character PNG file, using a stat-keyed cache.
 * @param {string} filePath Absolute path to a character PNG file
 * @param {{ recovered?: boolean, readCharacterData?: (filePath: string) => Promise<string | undefined> }} [options]
 * @returns {Promise<{ id: string, version: string } | null>}
 */
export async function readHomeCharacterMetadata(filePath, { recovered = false, readCharacterData } = {}) {
    try {
        if (!recovered) recoverFileWriteSync(filePath);
        const key = path.resolve(filePath);
        const identity = fileStatIdentity(fs.statSync(filePath));
        const cached = homeCharacterMetadataCache.get(key, identity);
        if (cached !== undefined) return cached;

        const raw = typeof readCharacterData === 'function'
            ? await readCharacterData(filePath)
            : readCard(await fsPromises.readFile(filePath));
        const card = raw ? JSON.parse(raw) : null;
        const result = homeCharacterMetadataFromCard(card);
        if (sameFileStatIdentity(identity, fileStatIdentity(fs.statSync(filePath)))) {
            homeCharacterMetadataCache.set(key, identity, result);
        }
        return result;
    } catch {
        return null;
    }
}

/**
 * Lists `.png` character filenames in a user's characters directory.
 * @param {object} directories User directories
 * @returns {string[]}
 */
function getUserCharacterPngFiles(directories) {
    try {
        return fs.readdirSync(directories.characters, { withFileTypes: true })
            .filter(entry => entry.isFile() && path.extname(entry.name).toLowerCase() === '.png')
            .map(entry => entry.name)
            .sort((a, b) => a.localeCompare(b));
    } catch {
        return [];
    }
}

/**
 * Finds an already-installed copy of a bundled home character by its `neconyan_home_character.id`.
 * Checks `preferredAvatar` first and falls back to scanning all `.png` cards so renames survive.
 * @param {object} directories User directories
 * @param {string} characterId Bundled home character ID
 * @param {string} [preferredAvatar] Optional cached avatar filename hint
 * @param {{ readCharacterData?: (filePath: string) => Promise<string | undefined> }} [options]
 * @returns {Promise<{ avatar: string, metadata: { id: string, version: string } } | null>}
 */
export async function findInstalledHomeCharacter(directories, characterId, preferredAvatar = '', { readCharacterData } = {}) {
    const files = getUserCharacterPngFiles(directories);
    const ordered = [];
    if (
        typeof preferredAvatar === 'string'
        && path.basename(preferredAvatar) === preferredAvatar
        && path.extname(preferredAvatar).toLowerCase() === '.png'
        && files.includes(preferredAvatar)
    ) {
        ordered.push(preferredAvatar);
    }
    ordered.push(...files.filter(file => !ordered.includes(file)));

    for (const file of ordered) {
        const metadata = await readHomeCharacterMetadata(path.join(directories.characters, file), { readCharacterData });
        if (metadata?.id === characterId) {
            return { avatar: file, metadata };
        }
    }
    return null;
}

/**
 * Reads a managed sprite folder marker if valid and matching `characterId`.
 * @param {string} folderPath Candidate sprite directory path
 * @param {string} characterId Expected character id
 * @returns {Promise<object | null>}
 */
async function readManagedSpriteMarker(folderPath, characterId) {
    try {
        const marker = JSON.parse(await fsPromises.readFile(path.join(folderPath, HOME_CHARACTER_MARKER), 'utf8'));
        if (marker?.id === characterId) return marker;
    } catch {
        // Unmarked or unreadable folder is treated as user-owned.
    }
    return null;
}

/**
 * Finds an existing managed sprite folder owned by this bundled home character.
 * @param {object} directories User directories
 * @param {string} characterId Bundled home character ID
 * @returns {Promise<{ folderName: string, folderPath: string, relativePath: string, marker: object } | null>}
 */
async function findManagedSpriteFolder(directories, characterId) {
    const spriteRoot = path.join(directories.characters, HOME_CHARACTER_SPRITE_ROOT);
    let entries;
    try {
        entries = (await fsPromises.readdir(spriteRoot, { withFileTypes: true }))
            .filter(entry => entry.isDirectory())
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
        return null;
    }

    for (const entry of entries) {
        const folderPath = path.join(spriteRoot, entry.name);
        const marker = await readManagedSpriteMarker(folderPath, characterId);
        if (marker) {
            return {
                folderName: entry.name,
                folderPath,
                relativePath: path.posix.join(HOME_CHARACTER_SPRITE_ROOT, entry.name),
                marker,
            };
        }
    }
    return null;
}

/**
 * Provisions or syncs the managed expression sprite pack under `characters/Neconyan Characters/<id>`.
 * - Never overwrites an unmarked user-created folder (picks `<id>-1`, `<id>-2`, ... instead).
 * - Gracefully returns an empty `path` when no bundled `.webp` sprites exist yet.
 * - Syncs newly added bundled sprites into an existing managed folder without removing user files.
 * @param {object} directories User directories
 * @param {object} entry Validated manifest entry
 * @returns {Promise<{ path: string, created: boolean, spriteCount: number, complete: boolean }>}
 */
export async function provisionHomeCharacterSpritePack(directories, entry) {
    const sprites = listBundledHomeCharacterSprites(entry.expressionsPath);
    if (sprites.length === 0) {
        const existing = await findManagedSpriteFolder(directories, entry.id);
        return {
            path: existing ? existing.relativePath : '',
            created: false,
            spriteCount: 0,
            complete: false,
        };
    }

    const spriteRoot = path.join(directories.characters, HOME_CHARACTER_SPRITE_ROOT);
    await fsPromises.mkdir(spriteRoot, { recursive: true });

    const existing = await findManagedSpriteFolder(directories, entry.id);
    if (existing) {
        let syncedAny = false;
        for (const spriteName of sprites) {
            const targetPath = path.join(existing.folderPath, spriteName);
            if (!fs.existsSync(targetPath)) {
                await fsPromises.copyFile(path.join(entry.expressionsPath, spriteName), targetPath);
                syncedAny = true;
            }
        }
        if (syncedAny || existing.marker?.version !== entry.version || existing.marker?.spriteCount !== sprites.length) {
            const markerPayload = JSON.stringify({
                id: entry.id,
                version: entry.version,
                spriteCount: sprites.length,
            }, null, 2);
            tryWriteFileSync(path.join(existing.folderPath, HOME_CHARACTER_MARKER), `${markerPayload}\n`);
        }
        return {
            path: existing.relativePath,
            created: false,
            spriteCount: sprites.length,
            complete: sprites.length === HOME_CHARACTER_EXPRESSION_NAMES.length,
        };
    }

    let suffix = 0;
    while (suffix < 1000) {
        const folderName = suffix === 0 ? entry.id : `${entry.id}-${suffix}`;
        const targetDir = path.join(spriteRoot, folderName);
        if (fs.existsSync(targetDir)) {
            suffix += 1;
            continue;
        }

        const tempDir = await fsPromises.mkdtemp(path.join(spriteRoot, `.${entry.id}-tmp-`));
        try {
            for (const spriteName of sprites) {
                await fsPromises.copyFile(
                    path.join(entry.expressionsPath, spriteName),
                    path.join(tempDir, spriteName),
                );
            }
            const markerPayload = JSON.stringify({
                id: entry.id,
                version: entry.version,
                spriteCount: sprites.length,
            }, null, 2);
            await fsPromises.writeFile(path.join(tempDir, HOME_CHARACTER_MARKER), `${markerPayload}\n`, 'utf8');
            await fsPromises.rename(tempDir, targetDir);
            return {
                path: path.posix.join(HOME_CHARACTER_SPRITE_ROOT, folderName),
                created: true,
                spriteCount: sprites.length,
                complete: sprites.length === HOME_CHARACTER_EXPRESSION_NAMES.length,
            };
        } catch (error) {
            await fsPromises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') {
                suffix += 1;
                continue;
            }
            throw error;
        }
    }

    throw new Error(`Could not allocate a managed sprite folder for bundled home character ${entry.id}.`);
}

/**
 * Idempotently creates the bundled standalone lorebook in `directories.worlds` ONLY when no world
 * with `entry.lorebookName` already exists. Never overwrites or duplicates an existing lorebook.
 * @param {object} request Express request (with `request.user.directories`)
 * @param {object} entry Validated manifest entry
 * @returns {Promise<{ lorebookName: string, created: boolean }>}
 */
export async function ensureHomeCharacterLorebook(request, entry) {
    const lorebookName = entry.lorebookName;
    if (!entry.lorebookPath || !lorebookName) {
        return { lorebookName: '', created: false };
    }

    const directories = request.user.directories;
    const writeIfMissing = lease => {
        const existingFilename = getExistingWorldInfoFilename(directories, lorebookName);
        if (existingFilename) {
            return { lorebookName, created: false };
        }
        const rawText = fs.readFileSync(entry.lorebookPath, 'utf8');
        const parsed = parseSavedWorldInfo(rawText);
        if (!parsed || typeof parsed.entries !== 'object' || parsed.entries === null) {
            throw new Error(`Bundled lorebook for ${entry.id} is invalid.`);
        }
        const filename = getWorldInfoFilename(lorebookName);
        const filePath = path.join(directories.worlds, filename);
        const serialized = JSON.stringify(parsed, null, 2);
        if (lease) {
            writeAuthoringFileLocked(lease, filePath, serialized);
        } else {
            fs.mkdirSync(directories.worlds, { recursive: true });
            tryWriteFileSync(filePath, serialized);
        }
        return { lorebookName, created: true };
    };

    const base = roleplayAccountBase(directories);
    if (base && (!request.user?.profile?.handle || base.owner === request.user.profile.handle)) {
        return withRoleplayAccount(base, roleplayAccountStamp(base), lease => writeIfMissing(lease));
    }
    return writeIfMissing(null);
}

/**
 * Serializes concurrent install operations for the same `(account, characterId)` key.
 * Mirrors `withAssistantInstallLock` (`src/endpoints/characters.js`): the chained promise is the
 * only one kept in the map and every caller awaits it inside `try/finally`, so a rejected
 * operation never leaves a promise without a rejection handler. An unhandled rejection is
 * fatal in this server (`src/crash-diagnostics.js`), so the lock entry is released in `finally`
 * rather than through a detached `finally()` chain.
 * @template T
 * @param {string} key Lock key
 * @param {() => Promise<T>} operation Async operation
 * @returns {Promise<T>}
 */
async function withHomeCharacterInstallLock(key, operation) {
    const previous = installLocks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    installLocks.set(key, current);
    try {
        return await current;
    } finally {
        if (installLocks.get(key) === current) {
            installLocks.delete(key);
        }
    }
}

/**
 * Builds the public catalog payload returned by `GET /api/characters/home`.
 * Does NOT create or mutate any user files.
 * @param {object} request Express request
 * @param {{ manifestRoot?: string, readCharacterData?: (filePath: string) => Promise<string | undefined> }} [options]
 * @returns {Promise<{ version: number, characters: Array<object> }>}
 */
export async function buildHomeCharacterCatalog(request, { manifestRoot = HOME_CHARACTER_MANIFEST_ROOT, readCharacterData } = {}) {
    const manifest = loadHomeCharacterManifest({ manifestRoot });
    const directories = request.user?.directories;
    const characters = [];

    for (const entry of manifest.characters) {
        const installed = directories
            ? await findInstalledHomeCharacter(directories, entry.id, '', { readCharacterData })
            : null;
        const sprites = listBundledHomeCharacterSprites(entry.expressionsPath);
        characters.push({
            id: entry.id,
            version: entry.version,
            name: entry.name,
            creator: entry.creator,
            tagline: entry.tagline,
            summary: entry.summary,
            tags: entry.tags,
            alternateGreetingCount: entry.alternateGreetingCount,
            purrksCount: entry.purrksCount,
            lorebookName: entry.lorebookName,
            lorebookEntryCount: entry.lorebookEntryCount,
            spriteCount: sprites.length,
            portraitUrl: `/api/characters/home/${encodeURIComponent(entry.id)}/portrait?v=${entry.portraitVersion}`,
            installed: Boolean(installed),
            installedAvatar: installed?.avatar || null,
        });
    }

    return {
        version: manifest.version,
        characters,
    };
}

/**
 * Lazily installs (or returns an already-installed copy of) a bundled Home roleplay character.
 * - Never runs at boot; only invoked when the user explicitly opens the character from Home.
 * - Reuses an existing installed card without creating duplicates or clobbering user edits.
 * - The card never exists without its lorebook. A fresh install (or deliberate re-open after
 *   delete) creates the standalone lorebook first (idempotently, only if missing), then provisions
 *   the managed sprite folder, then imports the bundled card. When the lorebook step fails,
 *   nothing has been written. When the card import fails, the sprite folder it provisioned is
 *   removed. A lorebook created before a failed card import stays: it is a standalone file the
 *   next open reuses, like a lorebook that outlives a deleted character.
 * - Opening an already-installed card syncs the managed sprite folder and restores the lorebook
 *   only if its file is missing, so an interrupted install heals on the next open and a lorebook
 *   the user keeps is never replaced.
 * @param {object} request Express request
 * @param {string} characterId Bundled home character id
 * @param {string} [preferredAvatar] Optional cached avatar filename hint
 * @param {{ importFromPng: Function, manifestRoot?: string, readCharacterData?: Function, ensureLorebook?: Function }} dependencies
 *     `ensureLorebook` defaults to {@link ensureHomeCharacterLorebook} and exists as an override for tests.
 * @returns {Promise<{ id: string, version: string, created: boolean, avatar: string, spriteFolder: string, spriteCount: number, lorebookName: string, lorebookCreated: boolean }>}
 */
export async function installBundledHomeCharacter(request, characterId, preferredAvatar, { importFromPng, manifestRoot = HOME_CHARACTER_MANIFEST_ROOT, readCharacterData, ensureLorebook = ensureHomeCharacterLorebook } = {}) {
    const manifest = loadHomeCharacterManifest({ manifestRoot });
    const entry = manifest.byId.get(characterId);
    if (!entry) {
        const error = new Error(`Unknown bundled home character: ${characterId}`);
        error.code = 'HOME_CHARACTER_NOT_FOUND';
        error.status = 404;
        throw error;
    }

    // Same derivation as `installBundledAssistant` (`src/endpoints/characters.js`).
    const accountKey = request.user?.directories?.root
        || request.user?.profile?.handle
        || request.user?.profile?.id
        || 'default';
    return withHomeCharacterInstallLock(`${accountKey}:${entry.id}`, async () => {
        const existing = await findInstalledHomeCharacter(request.user.directories, entry.id, preferredAvatar, { readCharacterData });
        if (existing) {
            const spritePack = await provisionHomeCharacterSpritePack(request.user.directories, entry);
            const lorebookResult = await ensureLorebook(request, entry);
            return {
                id: entry.id,
                version: entry.version,
                created: false,
                avatar: existing.avatar,
                spriteFolder: spritePack.path,
                spriteCount: spritePack.spriteCount,
                lorebookName: lorebookResult.lorebookName,
                lorebookCreated: lorebookResult.created,
            };
        }

        let spritePack = null;
        let temporaryRoot = null;
        try {
            // Lorebook first: if this throws, nothing has been written yet (see the JSDoc).
            const lorebookResult = await ensureLorebook(request, entry);
            spritePack = await provisionHomeCharacterSpritePack(request.user.directories, entry);
            temporaryRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neconyan-home-character-'));
            const temporaryCard = path.join(temporaryRoot, `${entry.id}.png`);
            await fsPromises.copyFile(entry.cardPath, temporaryCard);
            const importedName = await importFromPng(temporaryCard, { request }, undefined, {
                preserveHomeCharacterMetadata: true,
            });
            if (!importedName) {
                throw new Error(`Failed to import bundled home character ${entry.id}.`);
            }
            const normalizedAvatar = path.extname(importedName).toLowerCase() === '.png'
                ? importedName
                : `${importedName}.png`;

            return {
                id: entry.id,
                version: entry.version,
                created: true,
                avatar: normalizedAvatar,
                spriteFolder: spritePack.path,
                spriteCount: spritePack.spriteCount,
                lorebookName: lorebookResult.lorebookName,
                lorebookCreated: lorebookResult.created,
            };
        } catch (error) {
            if (spritePack?.created && spritePack.path) {
                const charactersRoot = request.user.directories.characters;
                await fsPromises.rm(path.join(charactersRoot, spritePack.path), {
                    recursive: true,
                    force: true,
                }).catch(() => {});
                // Drop the shared sprite root too when this install left it empty. `rmdir` refuses
                // a folder that still holds anything, so other packs are never touched.
                await fsPromises.rmdir(path.join(charactersRoot, HOME_CHARACTER_SPRITE_ROOT)).catch(() => {});
            }
            throw error;
        } finally {
            if (temporaryRoot) {
                await fsPromises.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
            }
        }
    });
}
