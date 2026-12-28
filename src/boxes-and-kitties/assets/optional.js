// One catalogue for every optional Boxes & Kitties download: art packs and audio packs.
// The Packs tab, the Hall prompt and Download all read the same totals from here.

import fs from 'node:fs';
import path from 'node:path';

import { sharedCacheDir } from '../store/paths.js';
import { ART_MANIFEST } from '../art/manifest.js';
import { isChapterInstalled, listArtPacks, listOtherInstalledArtVersions } from '../art/packs.js';
import { AUDIO_MANIFEST } from '../audio/manifest.js';
import { audioCredits, isAudioChapterInstalled, listAudioPacks, listOtherInstalledAudioVersions } from '../audio/packs.js';

export const DISK_MARGIN = 1.5;
// The number of packs is part of it, so 'Not now' does not silence packs that came later.
export const CATALOGUE_VERSION = `art-${ART_MANIFEST.artVersion}.${ART_MANIFEST.chapters.length}+audio-${AUDIO_MANIFEST.audioVersion}`;

const GROUPS = Object.freeze([
    Object.freeze({ id: 'table', title: 'Table and Game Masters' }),
    Object.freeze({ id: 'genres', title: 'Genre pictures and sprites' }),
    Object.freeze({ id: 'stories', title: 'Story pictures' }),
    Object.freeze({ id: 'music', title: 'Music' }),
    Object.freeze({ id: 'sfx', title: 'Sound effects' }),
]);

let statfsOverride = null;

function groupFor(pack) {
    if (pack.type === 'audio') return pack.id.startsWith('audio-music-') ? 'music' : 'sfx';
    if (/^(?:story-|covers-stories$|people-workroom$)/.test(pack.id)) return 'stories';
    return pack.id.startsWith('genre-') ? 'genres' : 'table';
}

/** Every optional pack, art first, in manifest order. */
export function listOptionalPacks({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const art = listArtPacks({ dataRoot }).packs.map(pack => ({
        id: pack.id,
        type: 'art',
        title: pack.title,
        bytes: pack.bytes,
        assetCount: pack.assetCount,
        available: Number.isInteger(pack.bytes) && pack.bytes > 0,
        installed: pack.installed,
        installedAt: pack.installedAt,
        installedBytes: pack.installedBytes,
    }));
    const audio = listAudioPacks({ dataRoot }).packs.map(pack => ({
        id: pack.id,
        type: 'audio',
        title: pack.title,
        bytes: pack.bytes,
        assetCount: pack.assetCount,
        available: pack.available,
        installed: pack.installed,
        installedAt: pack.installedAt,
        installedBytes: pack.installedBytes,
    }));
    return [...art, ...audio].map(pack => ({ ...pack, group: groupFor(pack) }));
}

export function isOptionalPackInstalled(pack, dataRoot = globalThis.DATA_ROOT) {
    if (pack.type === 'audio') return isAudioChapterInstalled(pack.id, dataRoot);
    return isChapterInstalled(pack.id, dataRoot);
}

function nearestExistingDir(dir) {
    let current = path.resolve(dir);
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return current;
}

/** Free bytes on the volume that holds the shared cache, or null when the platform cannot say. */
export async function freeDiskBytes(dataRoot = globalThis.DATA_ROOT) {
    const dir = nearestExistingDir(sharedCacheDir(dataRoot));
    if (statfsOverride) return statfsOverride(dir);
    if (typeof fs.promises.statfs !== 'function') return null;
    try {
        const stats = await fs.promises.statfs(dir);
        return Number(stats.bavail) * Number(stats.bsize);
    } catch {
        return null;
    }
}

/** Disk check for a planned download: needs 1.5x the archive bytes so unpacking has room. */
export async function diskCheck(bytes, dataRoot = globalThis.DATA_ROOT) {
    const freeBytes = await freeDiskBytes(dataRoot);
    const neededBytes = Math.ceil(Math.max(0, bytes) * DISK_MARGIN);
    return { freeBytes, neededBytes, enough: freeBytes === null ? true : freeBytes >= neededBytes };
}

/**
 * Unified optional asset catalogue.
 * @param {{ dataRoot?: string, job?: object|null }} [options]
 */
export async function optionalAssetsCatalogue({ dataRoot = globalThis.DATA_ROOT, job = null } = {}) {
    const packs = listOptionalPacks({ dataRoot });
    const offered = packs.filter(pack => pack.available);
    const remaining = offered.filter(pack => !pack.installed);
    const installed = packs.filter(pack => pack.installed);
    const totals = {
        packs: offered.length,
        bytes: offered.reduce((sum, pack) => sum + pack.bytes, 0),
        installedPacks: installed.length,
        installedBytes: installed.reduce((sum, pack) => sum + pack.installedBytes, 0),
        remainingPacks: remaining.length,
        remainingBytes: remaining.reduce((sum, pack) => sum + pack.bytes, 0),
        unavailablePacks: packs.length - offered.length,
    };
    const groups = GROUPS.map(group => ({
        ...group,
        packs: packs.filter(pack => pack.group === group.id).map(pack => pack.id),
    })).filter(group => group.packs.length);
    const otherInstalledVersions = {
        art: listOtherInstalledArtVersions(dataRoot),
        audio: listOtherInstalledAudioVersions(dataRoot),
    };
    return {
        catalogueVersion: CATALOGUE_VERSION,
        artVersion: ART_MANIFEST.artVersion,
        audioVersion: AUDIO_MANIFEST.audioVersion,
        artReleaseTag: ART_MANIFEST.releaseTag,
        audioReleaseTag: AUDIO_MANIFEST.releaseTag,
        totals,
        groups,
        packs,
        disk: await diskCheck(totals.remainingBytes, dataRoot),
        job,
        ...(otherInstalledVersions.art.length || otherInstalledVersions.audio.length ? { otherInstalledVersions } : {}),
    };
}

/** Credits for every installed track, grouped by licence, for the 'Credits and licences' list. */
export function optionalCredits({ dataRoot = globalThis.DATA_ROOT } = {}) {
    return audioCredits({ dataRoot });
}

export const optionalTesting = {
    setStatfs(fn) {
        statfsOverride = typeof fn === 'function' ? fn : null;
    },
    reset() {
        statfsOverride = null;
    },
};
