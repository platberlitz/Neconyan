// Pinned Boxes & Kitties audio manifest: bundled core loops and SFX, optional audio
// chapters, per-track titles and licence credits. Dependency-free like art/manifest.js.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const AUDIO_MANIFEST_SHA256 = '37f89a9ceee21a95e8fed4ec99dabe6d0fba0382353cff5fd5d6928b751b797f';
export const AUDIO_MANIFEST_PATH = fileURLToPath(new URL('./manifest-v1.json', import.meta.url));
export const AUDIO_CORE_DIR = fileURLToPath(new URL('../../../public/audio/boxes-and-kitties/core/', import.meta.url));

const rawManifestBytes = fs.readFileSync(AUDIO_MANIFEST_PATH);
export const AUDIO_MANIFEST_ACTUAL_SHA256 = crypto.createHash('sha256').update(rawManifestBytes).digest('hex');

export const AUDIO_KINDS = Object.freeze(['music', 'sfx']);
export const AUDIO_LICENCES = Object.freeze(['CC0-1.0', 'CC-BY-4.0']);
export const SAFE_MP3_NAME = /^[a-z0-9][a-z0-9-]*\.mp3$/;

function parseManifest(bytes) {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || parsed.schema !== 'bk.audio-manifest/1' || !Array.isArray(parsed.core)
        || !Array.isArray(parsed.chapters) || !Array.isArray(parsed.assets)) {
        throw new Error('Boxes & Kitties audio manifest is invalid.');
    }
    for (const asset of parsed.assets) {
        if (!AUDIO_KINDS.includes(asset.kind) || !SAFE_MP3_NAME.test(asset.file)) {
            throw new Error(`Boxes & Kitties audio asset "${asset.id}" is invalid.`);
        }
        if (!AUDIO_LICENCES.includes(asset.provenance?.licence)) {
            throw new Error(`Boxes & Kitties audio asset "${asset.id}" has an unsupported licence.`);
        }
    }
    return Object.freeze(parsed);
}

export const AUDIO_MANIFEST = parseManifest(rawManifestBytes);
export const AUDIO_CHAPTER_MAP = new Map(AUDIO_MANIFEST.chapters.map(chapter => [chapter.id, chapter]));
export const AUDIO_ASSET_MAP = new Map(AUDIO_MANIFEST.assets.map(asset => [asset.id, asset]));
export const CORE_AUDIO_ASSETS = Object.freeze(AUDIO_MANIFEST.assets.filter(asset => asset.chapter === 'core'));

export function audioAssetsForChapter(chapterId, manifest = AUDIO_MANIFEST) {
    return manifest.assets.filter(asset => asset.chapter === chapterId);
}

export function familyForGenre(genreKey, manifest = AUDIO_MANIFEST) {
    for (const [family, genres] of Object.entries(manifest.genreFamilies ?? {})) {
        if (Array.isArray(genres) && genres.includes(genreKey)) return family;
    }
    return null;
}

export function licenceInfo(licence, manifest = AUDIO_MANIFEST) {
    const entry = manifest.licences?.[licence];
    return {
        id: licence,
        title: entry?.title ?? licence,
        url: entry?.url ?? null,
        attribution: Boolean(entry?.attribution),
    };
}

/** Flat attribution files every published chapter carries beside its MP3s. */
export const AUDIO_META_ENTRIES = Object.freeze(['CREDITS.json', 'LICENSE.txt']);

export function isAudioPackEntryName(name) {
    return SAFE_MP3_NAME.test(name) || AUDIO_META_ENTRIES.includes(name);
}

function decodeUtf8(buffer) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        return null;
    }
}

/** MP3 entries must look like MP3s; CREDITS.json must be a JSON object; LICENSE.txt plain UTF-8 text. */
export function isAudioPackEntryContent(buffer, name) {
    if (name === 'CREDITS.json') {
        const text = decodeUtf8(buffer);
        if (text === null) return false;
        try {
            const parsed = JSON.parse(text);
            return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
        } catch {
            return false;
        }
    }
    if (name === 'LICENSE.txt') {
        const text = decodeUtf8(buffer);
        return text !== null && !text.includes('\0');
    }
    return isMp3Bytes(buffer);
}

/** True when the bytes start like an MP3: an ID3v2 tag or an MPEG audio frame sync. */
export function isMp3Bytes(buffer) {
    if (!buffer || buffer.length < 3) return false;
    if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) return true;
    return buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
}
