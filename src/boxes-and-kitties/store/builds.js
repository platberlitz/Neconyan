// Campaign builds on disk: one folder per build in builds/<id>/ holding
// build.json (bk.build/2), versions/<n>.json (bk.build-version/1) and a
// world.json cache that is always safe to delete. Every write runs under the
// build's lock and carries the revision it was made against, so two screens
// cannot overwrite each other. A build written by a newer version of Neconyan
// is listed and opened read-only, and is never rewritten or deleted.

import fs from 'node:fs';

import { clone } from '../rules/canonical.js';
import {
    BUILD_CHANGED_MESSAGE,
    BUILD_LIMITS,
    BUILD_VERSION_SCHEMA,
    NEWER_BUILD_NOTICE,
    buildCard,
    migrateBuild,
    newBuild,
    restoredBuild,
    sanitiseBuild,
    validateBuild,
    versionRecord,
} from '../builder/model.js';
import { kamigeReasons, sealedReasons } from '../builder/kamige-reasons.js';
import { listDirectories, readJson, removePath, writeFileAtomic, writeJsonAtomic } from './files.js';
import { withLock } from './lock.js';
import {
    StoreError,
    buildDir,
    buildPath,
    buildVersionPath,
    buildVersionsDir,
    buildWorldPath,
    buildsDir,
    isCampaignId,
    newId,
} from './paths.js';

const VERSION_FILE = /^([1-9]\d{0,5})\.json$/;
const DAMAGED_NOTICE = 'This build file is damaged.';

export function buildLockKey(root, id) {
    return `bk:${root}:build:${id}`;
}

export function buildsLockKey(root) {
    return `bk:${root}:builds`;
}

function nowIso() {
    return new Date().toISOString();
}

export function listBuildIds(root) {
    return listDirectories(buildsDir(root)).filter(isCampaignId);
}

/**
 * Reads one build, migrated to the current schema in memory only.
 * @returns {null | {build: object, readOnly: false, from: number} | {build: object, readOnly: true, notice: string}}
 */
export function readBuild(root, id) {
    if (!isCampaignId(id)) return null;
    const raw = readJson(buildPath(root, id), null, { optional: true });
    if (raw === null) return null;
    const migrated = migrateBuild(raw);
    if (migrated.ok) return { build: { ...migrated.build, id }, readOnly: false, from: migrated.from };
    if (migrated.readOnly) return { build: raw, readOnly: true, notice: migrated.notice };
    throw new StoreError(500, 'bad_schema', DAMAGED_NOTICE);
}

export function requireBuild(root, id) {
    const found = readBuild(root, id);
    if (!found) throw new StoreError(404, 'unknown_build', 'No campaign build has that id.');
    return found;
}

function newerError() {
    return new StoreError(409, 'build_newer', `${NEWER_BUILD_NOTICE}. Update Neconyan to change it.`);
}

function requireWritable(root, id) {
    const found = requireBuild(root, id);
    if (found.readOnly) throw newerError();
    return found.build;
}

function readOnlyCard(id, raw, notice, extra = {}) {
    const title = typeof raw?.title === 'string' ? raw.title.slice(0, 80) : '';
    const updatedAt = typeof raw?.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : null;
    return { id, title, pitch: '', genre: null, length: null, progress: null, sealed: raw?.sealed === true, updatedAt, plays: 0, readOnly: true, notice, ...extra };
}

/**
 * Cards for Mine, newest first, of one kind or of both. A damaged or newer file is listed, never
 * hidden or removed; a damaged one may be of either kind, so both modes show it.
 */
export function listBuilds(root, { kind = null } = {}) {
    const cards = listBuildIds(root).map(id => {
        try {
            const found = readBuild(root, id);
            if (!found) return null;
            if (kind && (found.build.kind ?? 'campaign') !== kind) return null;
            if (found.readOnly) return readOnlyCard(id, found.build, found.notice);
            return buildCard(found.build);
        } catch {
            return readOnlyCard(id, null, DAMAGED_NOTICE, { damaged: true });
        }
    }).filter(Boolean);
    return cards.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.id.localeCompare(b.id));
}

function refuse(errors, { kind = 'campaign', sealed = false } = {}) {
    if (errors.includes('brief:too_long')) {
        throw new StoreError(413, 'brief_too_long', `The brief is longer than ${BUILD_LIMITS.brief.toLocaleString('en-GB')} characters. Shorten it, then save again.`);
    }
    if (errors.some(error => /^parts\.keepsakes\.value\.\d+:/.test(error))) {
        throw new StoreError(400, 'keepsake_bonus', 'A keepsake is a story note and cannot carry a bonus. Remove the bonus, then save again.', { errors });
    }
    if (errors.includes('parts.keepsakes.value:too_many')) {
        throw new StoreError(400, 'too_many_keepsakes', 'Each character can carry up to 4 keepsakes. Remove one, then save again.', { errors });
    }
    if (kind === 'kamige' && sealed) {
        const kept = sealedReasons(errors);
        throw new StoreError(400, 'bad_build', kept.message, { errors: kept.errors });
    }
    if (kind === 'kamige') throw new StoreError(400, 'bad_build', kamigeReasons(errors), { errors });
    throw new StoreError(400, 'bad_build', 'This build holds something the game cannot keep. Reload it and try again.', { errors });
}

/** Cleans, checks and writes a whole record. The caller holds the build's lock. */
function writeChecked(root, id, record) {
    const { build, errors } = sanitiseBuild(record);
    if (!build) refuse(['build:type']);
    if (errors.length) refuse(errors, build);
    const problems = validateBuild(build);
    if (problems.length) refuse(problems, build);
    // A long script has many short lines, so a kamige is stored without indentation, which would double it.
    const isKamige = build.kind === 'kamige';
    const text = `${JSON.stringify(build, null, isKamige ? 0 : 2)}\n`;
    if (Buffer.byteLength(text, 'utf8') > BUILD_LIMITS.bytes) {
        throw new StoreError(413, 'build_too_large', isKamige
            ? 'This build is larger than 2 MiB, the most one build can hold. Shorten some scenes of the script, then save again.'
            : 'This build is larger than 2 MiB, the most one build can hold. Shorten or remove a long part, such as a Bible entry, then save again.');
    }
    fs.mkdirSync(buildDir(root, id), { recursive: true });
    writeFileAtomic(buildPath(root, id), text);
    return build;
}

/**
 * Makes a new build. At 40 builds the player is told to delete one first.
 * @param {string} root feature root
 * @param {{kind?: 'campaign'|'kamige', title?: string, origin?: object, sealed?: boolean, brief?: object, setup?: object, parts?: object}} [init]
 */
export async function createBuild(root, init = {}, { at = nowIso(), id = newId(), seed = newId(), replacing = 0 } = {}) {
    return withLock(buildsLockKey(root), async () => {
        if (listBuildIds(root).length - replacing >= BUILD_LIMITS.builds) {
            const shared = init.kind === 'kamige' || listBuilds(root, { kind: 'kamige' }).some(card => card.kind === 'kamige');
            throw new StoreError(409, 'build_limit', `You have ${BUILD_LIMITS.builds} ${shared ? 'builds, campaigns and kamige together' : 'campaign builds'}, the most the game keeps. Delete one you no longer need, then try again.`);
        }
        if (readJson(buildPath(root, id), null, { optional: true })) throw new StoreError(409, 'build_exists', 'A build with that id already exists.');
        const { build, errors } = newBuild({ ...init, id, seed, at });
        if (!build || errors.length) refuse(errors, init);
        return withLock(buildLockKey(root, id), async () => writeChecked(root, id, build));
    });
}

/**
 * Changes a build under its lock. `revision` is the revision the change was
 * made against; a different one is refused with 409 build_changed. A job that
 * only appends suggestions may leave it out. A re-sent save whose saveId
 * already landed returns the saved build instead of failing. The kind is
 * fixed when a build is made, so a change to it is ignored.
 * @param {(build: object) => object|Promise<object>} mutate gets a copy, returns the next record
 */
export async function updateBuild(root, id, { revision, at = nowIso(), saveId = null } = {}, mutate) {
    return withLock(buildLockKey(root, id), async () => {
        const current = requireWritable(root, id);
        if (saveId && current.saveId === saveId) return current;
        if (revision !== undefined && revision !== current.revision) {
            throw new StoreError(409, 'build_changed', BUILD_CHANGED_MESSAGE, { revision: current.revision });
        }
        const next = await mutate(clone(current));
        return writeChecked(root, id, {
            ...next,
            id,
            kind: current.kind,
            revision: current.revision + 1,
            saveId: saveId ?? null,
            createdAt: current.createdAt,
            updatedAt: at,
        });
    });
}

/**
 * Notes a campaign begun from a build. Playing changes nothing the player
 * wrote, so the revision and the time it was last changed stay as they are
 * and a builder screen open elsewhere can keep saving.
 */
export async function notePlay(root, id, play, max) {
    return withLock(buildLockKey(root, id), async () => {
        const current = requireWritable(root, id);
        return writeChecked(root, id, { ...current, plays: [...current.plays, play].slice(-max) });
    });
}

/** Saves a whole record sent by the builder screen. */
export async function writeBuild(root, id, next, { revision, at, saveId } = {}) {
    if (!Number.isInteger(revision)) throw new StoreError(400, 'bad_revision', 'A save needs the revision it was made against.');
    return updateBuild(root, id, { revision, at, saveId }, () => next);
}

/**
 * Deletes a build and its versions. Campaigns started from it are untouched. With `only`, a build it does not
 * hold for at that moment stays as it is. `onRemoved` runs before anything else can touch the build.
 */
export async function removeBuild(root, id, { only = null, onRemoved = null } = {}) {
    return withLock(buildLockKey(root, id), async () => {
        let found = null;
        try {
            found = readBuild(root, id);
        } catch (error) {
            // A damaged file can still be deleted; only a newer one is kept.
            if (error?.code !== 'bad_json' && error?.code !== 'bad_schema') throw error;
            found = { readOnly: false };
        }
        if (!found) throw new StoreError(404, 'unknown_build', 'No campaign build has that id.');
        if (found.readOnly) throw newerError();
        if (only && !(found.build && only(found.build))) return { id, removed: false };
        removePath(buildDir(root, id));
        onRemoved?.();
        return { id, removed: true };
    });
}

// ---------------------------------------------------------------- versions

function versionNumbers(root, id) {
    let names;
    try {
        names = fs.readdirSync(buildVersionsDir(root, id));
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return names.map(name => VERSION_FILE.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
}

function versionMeta(root, id, n) {
    try {
        const raw = readJson(buildVersionPath(root, id, n), null);
        if (raw?.schema !== BUILD_VERSION_SCHEMA) return { n, name: typeof raw?.name === 'string' ? raw.name.slice(0, 80) : '', at: null, readOnly: true, notice: NEWER_BUILD_NOTICE };
        return { n, name: String(raw.name ?? ''), at: raw.at ?? null, readOnly: false };
    } catch {
        return { n, name: '', at: null, readOnly: true, notice: DAMAGED_NOTICE };
    }
}

export function listBuildVersions(root, id) {
    requireBuild(root, id);
    return versionNumbers(root, id).map(n => versionMeta(root, id, n));
}

/** One version, its build migrated in memory. */
export function readBuildVersion(root, id, n) {
    const raw = readJson(buildVersionPath(root, id, n), BUILD_VERSION_SCHEMA, { optional: true });
    if (!raw) throw new StoreError(404, 'unknown_version', 'That version is no longer kept.');
    const migrated = migrateBuild(raw.build);
    if (!migrated.ok) throw migrated.readOnly ? newerError() : new StoreError(500, 'bad_schema', 'That version is damaged.');
    return { n, name: raw.name, at: raw.at, build: migrated.build };
}

function versionLimit(message) {
    return new StoreError(409, 'version_limit', message);
}

function writeVersion(root, id, build, { name, at }) {
    const numbers = versionNumbers(root, id);
    const n = (numbers.at(-1) ?? 0) + 1;
    const record = versionRecord(build, { n, name, at });
    writeJsonAtomic(buildVersionPath(root, id, n), record);
    return { n, name: record.name, at: record.at, readOnly: false };
}

/** 'Save a version': a full snapshot. At 20 the player is asked to delete one; nothing is dropped. */
export async function saveBuildVersion(root, id, { name = '', at = nowIso() } = {}) {
    return withLock(buildLockKey(root, id), async () => {
        const current = requireWritable(root, id);
        if (versionNumbers(root, id).length >= BUILD_LIMITS.versions) {
            throw versionLimit(`This build already keeps ${BUILD_LIMITS.versions} versions. Delete one you no longer need, then save again.`);
        }
        return writeVersion(root, id, current, { name, at });
    });
}

/**
 * Restores a version. The current state is saved as a version first, so a
 * restore can itself be undone. `settle` may put the restored build right before it is written.
 */
export async function restoreBuildVersion(root, id, n, { revision, at = nowIso(), settle = build => build } = {}) {
    if (!Number.isInteger(revision)) throw new StoreError(400, 'bad_revision', 'A restore needs the revision it was made against.');
    return withLock(buildLockKey(root, id), async () => {
        const current = requireWritable(root, id);
        if (revision !== current.revision) throw new StoreError(409, 'build_changed', BUILD_CHANGED_MESSAGE, { revision: current.revision });
        const version = readBuildVersion(root, id, n);
        if (versionNumbers(root, id).length >= BUILD_LIMITS.versions) {
            throw versionLimit(`Restoring first saves the current build as a version, and this build already keeps ${BUILD_LIMITS.versions}. Delete one, then try again.`);
        }
        const restored = await settle(restoredBuild(current, version.build, { at }), current);
        const before = writeVersion(root, id, current, { name: `Before restoring ${version.name}`.slice(0, 80), at });
        const build = writeChecked(root, id, { ...restored, revision: current.revision + 1, updatedAt: at });
        return { build, snapshot: before };
    });
}

export async function deleteBuildVersion(root, id, n) {
    return withLock(buildLockKey(root, id), async () => {
        requireWritable(root, id);
        const file = buildVersionPath(root, id, n);
        if (!fs.existsSync(file)) throw new StoreError(404, 'unknown_version', 'That version is no longer kept.');
        fs.rmSync(file, { force: true });
        return { n, removed: true };
    });
}

// ---------------------------------------------------------------- compiled world cache

export function readBuildWorld(root, id) {
    try {
        return readJson(buildWorldPath(root, id), 'bk.world/1', { optional: true });
    } catch {
        return null;
    }
}

export function writeBuildWorld(root, id, world) {
    writeJsonAtomic(buildWorldPath(root, id), world);
}

export function dropBuildWorld(root, id) {
    fs.rmSync(buildWorldPath(root, id), { force: true });
}
