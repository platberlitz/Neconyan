// Shared version-matching and legacy-preservation helpers for Boxes & Kitties optional packs.
// Kept dependency-free so art and audio pack loaders can enforce identical collision guards.

import fs from 'node:fs';
import path from 'node:path';

const STABLE_SEMVER = /^\d+\.\d+\.\d+$/;
const DEV_VERSION_HINT = /(?:dev|alpha|beta|rc|local|test|nightly|canary|snapshot|preview)/i;

// Older tags previously published in platberlitz/neconyan-bk-art.
// Kept solely to recognise and protect legacy on-disk installations after the clean art-v1.0.0 / audio-v1.0.0 releases.
export const LEGACY_RELEASE_TAGS = Object.freeze([
    'v1.0.0',
    'v1.0.1',
    'v1.0.2',
    'v1.0.3',
    'v1.1.0',
    'v1.2.0',
    'v1.3.0',
]);

/**
 * Checks whether an installed `.pack.json` receipt agrees with the current manifest chapter.
 * Fields omitted by older or synthetic receipts are skipped unless `requireSha256` is true.
 * Present fields that disagree always return `{ ok: false, reason }`.
 */
export function isPackReceiptMatch(receipt, expected, { requireSha256 = false } = {}) {
    if (!receipt || typeof receipt !== 'object') {
        return requireSha256 ? { ok: false, reason: 'missing_receipt' } : { ok: true, reason: null };
    }
    if (receipt.version && expected.version && receipt.version !== expected.version) {
        return { ok: false, reason: 'version_mismatch' };
    }
    if (requireSha256 && (!receipt.sha256 || !expected.sha256)) {
        return { ok: false, reason: 'missing_sha256' };
    }
    if (receipt.sha256 && expected.sha256 && receipt.sha256 !== expected.sha256) {
        return { ok: false, reason: 'sha256_mismatch' };
    }
    if (receipt.releaseTag && expected.releaseTag && receipt.releaseTag !== expected.releaseTag) {
        return { ok: false, reason: 'release_tag_mismatch' };
    }
    if (receipt.catalogueRevision !== undefined && receipt.catalogueRevision !== null
        && expected.catalogueRevision !== undefined && expected.catalogueRevision !== null
        && receipt.catalogueRevision !== expected.catalogueRevision) {
        return { ok: false, reason: 'revision_mismatch' };
    }
    return { ok: true, reason: null };
}

/** True when a version folder name looks like a development, test or prerelease build. */
export function isDevelopmentVersionName(versionName) {
    const clean = String(versionName || '').trim();
    if (!clean) return false;
    return !STABLE_SEMVER.test(clean) || DEV_VERSION_HINT.test(clean);
}

/**
 * Read-only scan of sibling version directories under `art-packs/` or `audio-packs/`.
 * Preserves existing 1.3.0, 1.1.0, legacy 1.0.x and development installs untouched on disk.
 */
export function scanOtherInstalledVersions(parentDir, currentVersion, validChapterIds) {
    if (!parentDir) return [];
    let versionEntries;
    try {
        versionEntries = fs.readdirSync(parentDir, { withFileTypes: true });
    } catch {
        return [];
    }
    const validSet = validChapterIds && typeof validChapterIds.has === 'function'
        ? validChapterIds
        : new Set(validChapterIds || []);
    const found = [];
    for (const entry of versionEntries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name.startsWith('.tmp-') || entry.name.startsWith('.old-')) continue;
        if (entry.name === currentVersion) continue;
        const versionDir = path.join(parentDir, entry.name);
        let chapterEntries;
        try {
            chapterEntries = fs.readdirSync(versionDir, { withFileTypes: true });
        } catch {
            continue;
        }
        const chapters = [];
        let bytes = 0;
        const releaseTags = new Set();
        for (const ch of chapterEntries) {
            if (!ch.isDirectory() || ch.name.startsWith('.')) continue;
            if (validSet.size && !validSet.has(ch.name)) continue;
            chapters.push(ch.name);
            try {
                const raw = fs.readFileSync(path.join(versionDir, ch.name, '.pack.json'), 'utf8');
                const parsed = JSON.parse(raw);
                if (Number.isInteger(parsed?.bytes) && parsed.bytes > 0) bytes += parsed.bytes;
                if (typeof parsed?.releaseTag === 'string' && parsed.releaseTag) releaseTags.add(parsed.releaseTag);
            } catch {
                // Missing or unreadable receipt still preserves the folder listing.
            }
        }
        if (!chapters.length) continue;
        chapters.sort();
        found.push({
            version: entry.name,
            chapterCount: chapters.length,
            chapters,
            bytes,
            releaseTags: [...releaseTags].sort(),
            isDevelopment: isDevelopmentVersionName(entry.name),
        });
    }
    return found.sort((a, b) => a.version.localeCompare(b.version));
}
