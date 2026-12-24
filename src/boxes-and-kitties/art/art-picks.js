// The story model's choice of downloaded pictures for a campaign. It sits
// beside the campaign's log rather than in it: a pick only changes what is
// drawn, so it never moves the campaign's sequence number, and a lost file is
// simply chosen again.

import { createHash } from 'node:crypto';

import { readJson, writeJsonAtomic } from '../store/files.js';
import { campaignFile } from '../store/paths.js';
import { ART_PICK_KINDS, artPickTargets, getArtSearchIndex } from './match.js';

const ART_PICKS_SCHEMA = 'bk-art-picks/1';
const PICKS_FILE = 'art-picks.json';
const PICKS_MAX = 400;
export const ART_PICK_BATCH = 12;
// Rough characters per token, and the tokens kept back for rules and people.
const CHARS_PER_TOKEN = 3;
const PROMPT_RESERVE = 3000;

export function readArtPicks(dir) {
    try {
        const picks = readJson(campaignFile(dir, PICKS_FILE), ART_PICKS_SCHEMA, { optional: true })?.picks;
        return picks && typeof picks === 'object' && !Array.isArray(picks) ? picks : {};
    } catch {
        return {};
    }
}

export function saveArtPicks(dir, added) {
    const merged = { ...readArtPicks(dir) };
    for (const [key, record] of Object.entries(added)) {
        delete merged[key];
        merged[key] = record;
    }
    const picks = Object.fromEntries(Object.entries(merged).slice(-PICKS_MAX));
    writeJsonAtomic(campaignFile(dir, PICKS_FILE), { schema: ART_PICKS_SCHEMA, picks });
    return picks;
}

export function installedPacksKey(installedChapters) {
    return createHash('sha256').update([...installedChapters].sort().join('|')).digest('hex').slice(0, 16);
}

/** Pictures the model may choose for these targets, the campaign's own genres first. */
export function artPickCatalogue({ targets, installedChapters, genres = [], inputBudget = null }) {
    const index = getArtSearchIndex();
    const rank = genre => (genres.includes(genre) ? genres.indexOf(genre) : genres.length);
    const entries = [...new Set(targets.map(target => target.type))].flatMap(type => ART_PICK_KINDS[type]
        .flatMap(kind => index.byKind.get(kind) ?? [])
        .filter(entry => entry.genre && installedChapters.has(entry.chapter))
        .map(entry => ({ id: entry.id, type, genre: entry.genre, alt: String(entry.asset?.alt || entry.slugPhrase || '').slice(0, 220) })));
    entries.sort((a, b) => rank(a.genre) - rank(b.genre));
    if (!(inputBudget > 0)) return entries;
    let room = Math.max(0, inputBudget - PROMPT_RESERVE) * CHARS_PER_TOKEN;
    const kept = [];
    for (const entry of entries) {
        room -= entry.id.length + entry.genre.length + entry.alt.length + 8;
        if (room < 0) break;
        kept.push(entry);
    }
    return kept;
}

/** The places and people on stage the model has not chosen a picture for yet. */
export function undecidedArtTargets({ campaign, state, world, installedChapters, assetsManifest = null, picks = {} }) {
    const packs = installedPacksKey(installedChapters);
    const index = getArtSearchIndex();
    const available = new Set(Object.keys(ART_PICK_KINDS).filter(type => ART_PICK_KINDS[type]
        .some(kind => (index.byKind.get(kind) ?? []).some(entry => entry.genre && installedChapters.has(entry.chapter)))));
    return artPickTargets({ campaign, state, world, installedChapters, assetsManifest })
        .filter(target => available.has(target.type))
        .filter(target => picks[target.key]?.who !== target.who || picks[target.key]?.packs !== packs);
}
