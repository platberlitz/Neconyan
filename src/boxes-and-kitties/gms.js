// Custom Game Masters: any character card can run the table. The card is read
// once, as data, and only a few description fields are kept. Its prompt fields
// (system prompt, post-history instructions, lorebook, depth prompts) are never read.

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { GM_EXPRESSIONS, GM_SCHEMA } from './content/gm-packs.js';
import { capAtSentence, promptLikeScore, sanitiseText } from './prompts/sanitise.js';
import { clampVoiceSheet } from './prompts/voice.js';
import { sha256Hex } from './rules/canonical.js';
import { fsyncDirectory, readJson, writeJsonAtomic } from './store/files.js';
import { StoreError, assertInside } from './store/paths.js';

export const GM_SOURCE_SCHEMA = 'bk.gm-source/1';
export const CUSTOM_GM_PATTERN = /^gm-[a-z2-7]{10}$/;
export const GM_FILE_PATTERN = /^(portrait|sprite-[a-z]{1,24})\.(png|webp|jpe?g|gif)$/;
export const MAX_CUSTOM_GMS = 24;
const MAX_CARD_BYTES = 25 * 1024 * 1024;
const MAX_SPRITE_BYTES = 4 * 1024 * 1024;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const API_ROOT = 'api/boxes-and-kitties/gms';

/** The only card fields a GM is built from, with their caps. */
// Card text is read whole (Purrsist 8eb4fb1b); only the name has a bound.
// Real instruction lines are still dropped by the sanitiser, and the
// compiler wraps every field as untrusted data.
export const CARD_FIELDS = Object.freeze({
    name: 100,
    description: Infinity,
    personality: Infinity,
    first_mes: Infinity,
    mes_example: Infinity,
    creator_notes: Infinity,
});
const TAG_LIMIT = 12;
const TAG_CHARS = 40;

// Sprite labels a character's expression folder may use, mapped to the GM faces.
// The GM's own names come first, then the classic expression labels.
export const SPRITE_LABELS = Object.freeze({
    neutral: ['neutral', 'default', 'idle', 'calm'],
    pleased: ['pleased', 'joy', 'happy', 'approval', 'optimism', 'relief'],
    smug: ['smug', 'pride', 'amusement', 'joy'],
    flustered: ['flustered', 'embarrassment', 'nervousness', 'blush'],
    worried: ['worried', 'nervousness', 'fear', 'caring'],
    shocked: ['shocked', 'surprise', 'fear', 'realization'],
    wince: ['wince', 'disappointment', 'remorse', 'annoyance'],
    grim: ['grim', 'disapproval', 'anger', 'sadness'],
    laughing: ['laughing', 'amusement', 'joy'],
    thinking: ['thinking', 'curiosity', 'confusion', 'realization'],
    proud: ['proud', 'pride', 'admiration', 'gratitude', 'joy'],
    mourning: ['mourning', 'grief', 'sadness', 'remorse'],
});

const GENERIC_NUDGES = Object.freeze([
    'That reads like doing, not saying. The card decides what you do; give me just the words.',
    'A spoken line is for speaking. Your choice already covers the action. Trim it to the words.',
    'Words only, please. The card you picked does the rest.',
]);

const CUSTOM_DEFAULTS = Object.freeze({
    register: 'in character',
    sentenceRhythm: 'short to medium sentences',
    humour: 'in keeping with the character',
    onPlayerFailure: 'states the facts plainly; does not soften them',
    onPlayerDeath: 'plain, respectful and sad; no jokes',
    onPlayerSuccess: 'pleased for the player',
    kaomoji: 'none',
    speechNudges: GENERIC_NUDGES,
});

export const CUSTOM_GM_COPY = 'This character will run the table in their own voice. The rules stay the same for every GM.';

export function gmsDir(root) {
    return path.join(root, 'gms');
}

export function gmDir(root, gmId) {
    if (!CUSTOM_GM_PATTERN.test(String(gmId))) throw new StoreError(400, 'unknown_gm', 'Choose a Game Master from the list.');
    const dir = path.join(gmsDir(root), gmId);
    assertInside(gmsDir(root), dir);
    return dir;
}

export function newGmId() {
    const bytes = crypto.randomBytes(10);
    return `gm-${[...bytes].map(byte => BASE32[byte & 31]).join('')}`;
}

function text(value, max) {
    return typeof value === 'string' ? value.slice(0, max) : '';
}

/** A card marked as the Neconyan assistant or the Home character cannot run a table. */
export function isReservedCard(card) {
    const extensions = [card?.data?.extensions, card?.extensions];
    return extensions.some(value => value && typeof value === 'object'
        && (Object.hasOwn(value, 'neconyan_assistant') || Object.hasOwn(value, 'neconyan_home_character')));
}

/**
 * Picks the description fields from a V1, V2 or V3 card. Nothing else is copied:
 * prompt overrides, greetings, lorebooks and extensions stay behind.
 */
export function extractCardFields(card) {
    const source = card && typeof card === 'object' ? card : {};
    const data = source.data && typeof source.data === 'object' ? source.data : {};
    const pick = key => text(Object.hasOwn(data, key) ? data[key] : source[key], CARD_FIELDS[key]);
    const tags = Array.isArray(data.tags) ? data.tags : (Array.isArray(source.tags) ? source.tags : []);
    return {
        name: pick('name').trim(),
        description: pick('description'),
        personality: pick('personality'),
        firstMessage: pick('first_mes'),
        examples: pick('mes_example'),
        creatorNotes: pick('creator_notes'),
        tags: tags.filter(tag => typeof tag === 'string').slice(0, TAG_LIMIT).map(tag => tag.slice(0, TAG_CHARS)),
    };
}

function cardSpec(card) {
    const spec = typeof card?.spec === 'string' ? card.spec : '';
    return /^chara_card_v[23]$/.test(spec) ? spec : 'chara_card_v1';
}

/** One card field, cleaned as untrusted description. */
export function cleanField(value, max, name) {
    return sanitiseText(value, { max, char: name || 'the Game Master', user: 'the player', stripInstructions: true });
}

/** The card text the Architect reads, each field wrapped as data by the compiler. */
export function cardEvidence(fields) {
    const name = cleanField(fields.name, 100) || 'the Game Master';
    const entries = [
        ['name', name, 100],
        ['description', fields.description, Infinity],
        ['personality', fields.personality, Infinity],
        ['first message', fields.firstMessage, Infinity],
        ['examples', fields.examples, Infinity],
        ['creator notes', fields.creatorNotes, Infinity],
        ['tags', (fields.tags ?? []).join(', '), 400],
    ];
    return entries
        .map(([field, value, max]) => ({ field, text: field === 'name' ? value : cleanField(value, max, name) }))
        .filter(entry => entry.text);
}

function quotedLines(examples, name) {
    const found = [];
    const pattern = /["\u201c]([^"\u201d\n]{8,200})["\u201d]/g;
    let match;
    while ((match = pattern.exec(String(examples ?? ''))) && found.length < 2) {
        const line = cleanField(match[1], 160, name);
        if (line && promptLikeScore(line) < 0.5) found.push(line);
    }
    return found;
}

/**
 * The Voice Sheet used when no model is set or adaptation fails: the start of the
 * description as identity, two quoted lines as samples and plain defaults.
 */
export function fallbackVoiceSheet(fields) {
    const name = cleanField(fields?.name, 100) || 'This Game Master';
    const description = cleanField(fields?.description, 600, name);
    const opening = description ? capAtSentence(description, 200) : '';
    // The sanitiser keeps card prose whole now, so a rule-rigging opening is screened here as cleanVoiceLine does.
    const identity = opening && promptLikeScore(opening) < 0.5 ? opening : `${name}, a guest Game Master.`;
    return clampVoiceSheet({
        ...CUSTOM_DEFAULTS,
        identity,
        sampleLines: quotedLines(fields?.examples, name),
    });
}

/**
 * Cleans a Voice Sheet a model wrote from card text. Every string is treated as
 * description again; a field that reads like instructions is dropped and the
 * fallback value takes its place.
 */
export function cleanVoiceLine(value, name) {
    const line = cleanField(typeof value === 'string' ? value : '', 400, name);
    return line && promptLikeScore(line) < 0.5 ? line : '';
}

export function cleanVoiceSheet(input, fallback, name) {
    const source = input && typeof input === 'object' ? input : {};
    const clean = value => cleanVoiceLine(value, name);
    const cleanList = value => (Array.isArray(value) ? value.map(clean).filter(Boolean) : []);
    const asides = source.asides && typeof source.asides === 'object' ? source.asides : {};
    return clampVoiceSheet({
        identity: clean(source.identity),
        register: clean(source.register),
        narrationPerson: source.narrationPerson,
        sentenceRhythm: clean(source.sentenceRhythm),
        humour: clean(source.humour),
        tics: cleanList(source.tics),
        asides: { frequency: asides.frequency, maxPerTurn: asides.maxPerTurn, style: clean(asides.style) },
        onPlayerFailure: clean(source.onPlayerFailure),
        onPlayerDeath: clean(source.onPlayerDeath),
        onPlayerSuccess: clean(source.onPlayerSuccess),
        tabooPhrases: cleanList(source.tabooPhrases),
        sampleLines: cleanList(source.sampleLines),
        titleForPlayer: clean(source.titleForPlayer),
        kaomoji: source.kaomoji,
        speechNudges: GENERIC_NUDGES,
    }, fallback);
}

function assertAvatarName(avatar) {
    if (typeof avatar !== 'string' || !/^[^/\\\0]{1,200}\.png$/i.test(avatar) || avatar.startsWith('.')
        || path.basename(avatar) !== avatar) {
        throw new StoreError(400, 'bad_avatar', 'Choose a character from the list.');
    }
    return avatar;
}

/** Reads a card file once and returns its kept fields, hash and image bytes. */
export async function readCard(directories, avatar) {
    const charactersDir = directories?.characters;
    if (typeof charactersDir !== 'string') throw new StoreError(400, 'no_characters', 'Characters are not available on this account.');
    const file = path.join(charactersDir, assertAvatarName(avatar));
    assertInside(charactersDir, file);
    let bytes;
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_CARD_BYTES) throw new Error('size');
        bytes = fs.readFileSync(file);
    } catch {
        throw new StoreError(404, 'no_character', 'That character could not be found.');
    }
    let card;
    try {
        const { read } = await import('../character-card-parser.js');
        card = JSON.parse(read(bytes));
    } catch {
        throw new StoreError(400, 'bad_card', 'That character card could not be read.');
    }
    if (isReservedCard(card)) throw Object.assign(new StoreError(400, 'reserved_character', 'That character cannot run the table.'), { cardName: extractCardFields(card).name });
    const fields = extractCardFields(card);
    if (!fields.name) throw new StoreError(400, 'bad_card', 'That character card has no name.');
    return { fields, card, spec: cardSpec(card), cardHash: sha256Hex(bytes), bytes };
}

// The avatar without its text chunks, so the card's prompt fields never travel with the image.
async function portraitBytes(bytes) {
    try {
        const [{ default: extract }, { default: encode }] = await Promise.all([
            import('png-chunks-extract'),
            import('../png/encode.js'),
        ]);
        const chunks = extract(new Uint8Array(bytes)).filter(chunk => !['tEXt', 'iTXt', 'zTXt'].includes(chunk.name));
        return Buffer.from(encode(chunks));
    } catch {
        return null;
    }
}

/**
 * Finds the character's expression sprites (P2-01). Uses the sprites list that
 * GET /api/sprites/get serves, so the labels match what the Expressions panel shows.
 */
export async function listCharacterSprites(directories, avatar) {
    try {
        const [{ listSpriteFiles, spriteFolderParts }] = await Promise.all([import('../generation/sprite-storage.js')]);
        const folder = avatar.replace(/\.png$/i, '');
        const parts = spriteFolderParts(folder);
        if (!parts) return [];
        return listSpriteFiles(directories, folder).map(entry => {
            const file = decodeURIComponent(String(entry.path).split('?')[0].split('/').pop() ?? '');
            return { label: String(entry.label ?? '').toLowerCase(), file: path.join(directories.characters, ...parts, file) };
        });
    } catch {
        return [];
    }
}

/** Matches listed sprites to GM faces; each source file is copied once. */
export function matchSprites(listed) {
    const byLabel = new Map();
    for (const entry of listed ?? []) {
        const label = String(entry?.label ?? '').toLowerCase();
        const ext = path.extname(String(entry?.file ?? '')).slice(1).toLowerCase();
        if (!/^[a-z]{1,24}$/.test(label) || !/^(png|webp|jpe?g|gif)$/.test(ext) || byLabel.has(label)) continue;
        byLabel.set(label, { label, file: entry.file, ext });
    }
    const faces = {};
    for (const expression of GM_EXPRESSIONS) {
        const hit = (SPRITE_LABELS[expression] ?? [expression]).map(label => byLabel.get(label)).find(Boolean);
        if (hit) faces[expression] = hit;
    }
    return faces;
}

function writeFileSafe(file, bytes) {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, file);
}

function copySprites(dir, faces) {
    const copied = new Map();
    for (const hit of Object.values(faces)) {
        if (copied.has(hit.label)) continue;
        try {
            const stat = fs.statSync(hit.file);
            if (!stat.isFile() || stat.size > MAX_SPRITE_BYTES) continue;
            const name = `sprite-${hit.label}.${hit.ext === 'jpeg' ? 'jpg' : hit.ext}`;
            writeFileSafe(path.join(dir, name), fs.readFileSync(hit.file));
            copied.set(hit.label, name);
        } catch {
            // A sprite that cannot be read leaves that face on the portrait.
        }
    }
    return copied;
}

function spriteMap(gmId, faces, copied, portrait) {
    const sprites = {};
    for (const expression of GM_EXPRESSIONS) {
        const name = copied.get(faces[expression]?.label);
        if (name) sprites[expression] = `${API_ROOT}/${gmId}/${name}`;
        else if (portrait) sprites[expression] = `${API_ROOT}/${gmId}/portrait.png`;
    }
    return sprites;
}

export function readGmPack(root, gmId) {
    const pack = readJson(path.join(gmDir(root, gmId), 'gm.json'), GM_SCHEMA, { optional: true });
    if (!pack || pack.kind !== 'custom' || pack.id !== gmId) return null;
    return pack;
}

export function writeGmPack(root, pack) {
    writeJsonAtomic(path.join(gmDir(root, pack.id), 'gm.json'), pack);
}

export function readGmSource(root, gmId) {
    return readJson(path.join(gmDir(root, gmId), 'source.json'), GM_SOURCE_SCHEMA, { optional: true });
}

export function listCustomGms(root) {
    let names = [];
    try {
        names = fs.readdirSync(gmsDir(root));
    } catch {
        return [];
    }
    const packs = [];
    for (const name of names) {
        if (!CUSTOM_GM_PATTERN.test(name)) continue;
        try {
            const pack = readGmPack(root, name);
            if (pack) packs.push(pack);
        } catch {
            // A damaged GM is left out of the list.
        }
    }
    return packs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** The file path of a served GM image, or null. */
export function gmFilePath(root, gmId, file) {
    if (!CUSTOM_GM_PATTERN.test(String(gmId)) || !GM_FILE_PATTERN.test(String(file))) return null;
    const target = path.join(gmDir(root, gmId), file);
    assertInside(gmsDir(root), target);
    return fs.existsSync(target) ? target : null;
}

/**
 * Copies a card into a new custom GM: kept fields, avatar and matching sprites,
 * with the fallback Voice Sheet so the GM can run a table straight away.
 * The adaptation job later replaces the Voice Sheet when a model is set.
 */
export async function importCardGm(root, directories, avatar, { at, listSprites = listCharacterSprites } = {}) {
    const card = await readCard(directories, avatar);
    const existing = listCustomGms(root);
    const same = existing.find(pack => pack.source?.cardHash === card.cardHash);
    if (same) return { pack: same, created: false };
    if (existing.length >= MAX_CUSTOM_GMS) {
        throw new StoreError(409, 'too_many_gms', `Up to ${MAX_CUSTOM_GMS} characters can run tables. Remove one first.`);
    }
    const gmId = newGmId();
    const dir = gmDir(root, gmId);
    fs.mkdirSync(dir, { recursive: true });
    const portrait = await portraitBytes(card.bytes);
    if (portrait) writeFileSafe(path.join(dir, 'portrait.png'), portrait);
    const faces = matchSprites(await listSprites(directories, avatar));
    const copied = copySprites(dir, faces);
    fsyncDirectory(dir);
    const name = cleanField(card.fields.name, 60) || 'Guest';
    const notice = Object.values(card.fields).some(value => typeof value === 'string' && promptLikeScore(value) > 0.5);
    writeJsonAtomic(path.join(dir, 'source.json'), {
        schema: GM_SOURCE_SCHEMA,
        avatar,
        cardHash: card.cardHash,
        importedAt: at,
        spec: card.spec,
        fields: card.fields,
        sprites: [...copied.entries()].map(([label, file]) => ({ label, file })),
    });
    const pack = {
        schema: GM_SCHEMA,
        id: gmId,
        kind: 'custom',
        status: 'adapting',
        voiceSource: 'fallback',
        createdAt: at,
        displayName: name,
        pronouns: '',
        tagline: 'Runs the table in their own voice.',
        voiceSheet: fallbackVoiceSheet(card.fields),
        avatarNpc: { role: 'support', health: 14, skills: { notice: 40, persuade: 40, melee: 30 } },
        portrait: portrait ? `${API_ROOT}/${gmId}/portrait.png` : null,
        expressions: [...GM_EXPRESSIONS],
        sprites: spriteMap(gmId, faces, copied, Boolean(portrait)),
        frame: 'portrait',
        kittylessDisplayName: name,
        notice,
        source: { avatar, cardHash: card.cardHash, importedAt: at, spec: card.spec },
    };
    writeGmPack(root, pack);
    return { pack, created: true };
}
