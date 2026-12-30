// Read-only library character index and safe card reader for Boxes & Kitties.
// Never mutates the account's Roleplay character cards or settings.json.

import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';

import { cleanField, readCard } from './gms.js';
import { capAtSentence, promptLikeScore } from './prompts/sanitise.js';
import { sha256Hex } from './rules/canonical.js';
import { StoreError } from './store/paths.js';

const DEFAULT_LIMIT = 48;
const MAX_LIMIT = 100;
const TAG_LIMIT = 12;
const TAG_CHARS = 40;
// A voice sample is one quoted line picked from the card, not the card itself.
const CAST_VOICE_CHARS = 240;

const indexCache = new Map();

/**
 * Matches Chatroom/Meower search folding: Turkish dotted/dotless I, NFKD with
 * combining marks stripped, NFKC lowercase, collapsed whitespace.
 */
export function foldSearchText(value) {
    return String(value ?? '')
        .replace(/[\u0130\u0131]/g, 'i')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function castGuestIdForAvatar(avatar) {
    return `c-${sha256Hex(`bk-cast-id/1\n${String(avatar ?? '')}`).slice(0, 20)}`;
}

function readAccountTagMap(directories) {
    const root = directories?.root;
    if (typeof root !== 'string') return { mtimeMs: 0, byAvatar: new Map() };
    const file = path.join(root, 'settings.json');
    let stat;
    try {
        stat = fs.statSync(file);
    } catch {
        return { mtimeMs: 0, byAvatar: new Map() };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const tags = Array.isArray(parsed?.tags) ? parsed.tags : [];
        const tagNames = new Map();
        for (const tag of tags) {
            if (tag && typeof tag.id === 'string' && typeof tag.name === 'string' && tag.name.trim()) {
                tagNames.set(tag.id, tag.name.trim().slice(0, TAG_CHARS));
            }
        }
        const byAvatar = new Map();
        const tagMap = parsed?.tag_map && typeof parsed.tag_map === 'object' ? parsed.tag_map : {};
        for (const [avatar, ids] of Object.entries(tagMap)) {
            if (!Array.isArray(ids)) continue;
            const resolved = [];
            for (const id of ids) {
                const name = tagNames.get(id);
                if (name && !resolved.includes(name)) resolved.push(name);
            }
            if (resolved.length) byAvatar.set(avatar, resolved);
        }
        return { mtimeMs: stat.mtimeMs, byAvatar };
    } catch {
        return { mtimeMs: stat.mtimeMs, byAvatar: new Map() };
    }
}

function mergeTags(cardTags, accountTags) {
    const out = [];
    const seen = new Set();
    const sources = [
        ...(Array.isArray(accountTags) ? accountTags : []),
        ...(Array.isArray(cardTags) ? cardTags : []),
    ];
    for (const raw of sources) {
        const text = typeof raw === 'string'
            ? raw
            : raw && typeof raw === 'object' && typeof raw.tag === 'string'
                ? raw.tag
                : '';
        const clean = text.trim().slice(0, TAG_CHARS);
        if (!clean) continue;
        const folded = foldSearchText(clean);
        if (!folded || seen.has(folded)) continue;
        seen.add(folded);
        out.push(clean);
        if (out.length >= TAG_LIMIT) break;
    }
    return out;
}

async function buildLibraryIndex(directories) {
    const charactersDir = directories?.characters;
    if (typeof charactersDir !== 'string') {
        return { revision: 'empty', entries: [], allTags: [] };
    }
    let dirEntries = [];
    try {
        dirEntries = fs.readdirSync(charactersDir, { withFileTypes: true });
    } catch {
        return { revision: 'empty', entries: [], allTags: [] };
    }

    const existing = indexCache.get(charactersDir) ?? { files: new Map(), settingsMtime: -1, tagByAvatar: new Map() };
    let settingsMtime = 0;
    try {
        settingsMtime = fs.statSync(path.join(directories.root, 'settings.json')).mtimeMs;
    } catch {
        settingsMtime = 0;
    }
    if (settingsMtime !== existing.settingsMtime) {
        const loaded = readAccountTagMap(directories);
        existing.settingsMtime = loaded.mtimeMs;
        existing.tagByAvatar = loaded.byAvatar;
    }

    const nextFiles = new Map();
    const entries = [];
    const tagCounts = new Map();

    for (const dirent of dirEntries) {
        if (!dirent.isFile()) continue;
        const avatar = dirent.name;
        if (avatar.startsWith('.') || !/\.png$/i.test(avatar)) continue;
        const filePath = path.join(charactersDir, avatar);
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch {
            continue;
        }
        const sig = `${stat.mtimeMs}:${stat.size}`;
        let cached = existing.files.get(avatar);
        if (!cached || cached.sig !== sig) {
            try {
                const parsed = await readCard(directories, avatar);
                cached = {
                    sig,
                    ok: true,
                    avatar,
                    name: parsed.fields.name,
                    cardTags: parsed.fields.tags,
                };
            } catch {
                cached = { sig, ok: false };
            }
        }
        nextFiles.set(avatar, cached);
        if (!cached.ok) continue;

        const tags = mergeTags(cached.cardTags, existing.tagByAvatar.get(avatar));
        const foldedTags = tags.map(foldSearchText);
        const name = cached.name;
        const foldedName = foldSearchText(name);
        const foldedAvatar = foldSearchText(avatar);
        const searchBlob = `${foldedName} ${foldedAvatar} ${foldedTags.join(' ')}`.trim();
        for (const tag of tags) {
            tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
        entries.push({
            key: avatar,
            avatar,
            name,
            tags,
            available: true,
            _foldedName: foldedName,
            _foldedTags: foldedTags,
            _searchBlob: searchBlob,
        });
    }

    entries.sort((a, b) => a._foldedName.localeCompare(b._foldedName) || a.avatar.localeCompare(b.avatar));
    const allTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 60)
        .map(([tag]) => tag);

    const revSeed = `${existing.settingsMtime}|${entries.map(e => `${e.avatar}:${nextFiles.get(e.avatar)?.sig}:${e.tags.join(',')}`).join('|')}`;
    const revision = sha256Hex(revSeed).slice(0, 16);
    existing.files = nextFiles;
    indexCache.set(charactersDir, existing);

    return { revision, entries, allTags };
}

function encodeCursor(offset) {
    return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
    if (!cursor || typeof cursor !== 'string') return 0;
    try {
        const parsed = Number.parseInt(Buffer.from(cursor, 'base64url').toString('utf8'), 10);
        return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    } catch {
        return 0;
    }
}

export async function listCastLibrary(directories, { q = '', tag = '', cursor = '', limit = DEFAULT_LIMIT } = {}) {
    const capped = Math.max(1, Math.min(MAX_LIMIT, Number.isInteger(limit) ? limit : DEFAULT_LIMIT));
    const { revision, entries, allTags } = await buildLibraryIndex(directories);
    const foldedQuery = foldSearchText(q);
    const foldedTag = foldSearchText(tag);
    const tokens = foldedQuery ? foldedQuery.split(' ').filter(Boolean) : [];

    const matchedEntries = entries.filter(entry => {
        if (foldedTag && !entry._foldedTags.includes(foldedTag)) return false;
        if (!tokens.length) return true;
        return tokens.every(token => entry._searchBlob.includes(token));
    });

    const offset = decodeCursor(cursor);
    const slice = matchedEntries.slice(offset, offset + capped);
    const nextOffset = offset + slice.length;
    const next = nextOffset < matchedEntries.length ? encodeCursor(nextOffset) : null;

    return {
        revision,
        items: slice.map(({ key, avatar, name, tags, available }) => ({ key, avatar, name, tags, available })),
        next,
        total: entries.length,
        matched: matchedEntries.length,
        allTags,
    };
}

export async function listAllMatchingKeys(directories, { q = '', tag = '' } = {}) {
    const { revision, entries } = await buildLibraryIndex(directories);
    const foldedQuery = foldSearchText(q);
    const foldedTag = foldSearchText(tag);
    const tokens = foldedQuery ? foldedQuery.split(' ').filter(Boolean) : [];
    const matched = entries.filter(entry => {
        if (foldedTag && !entry._foldedTags.includes(foldedTag)) return false;
        if (!tokens.length) return true;
        return tokens.every(token => entry._searchBlob.includes(token));
    });
    return {
        revision,
        items: matched.map(({ key, avatar, name, tags }) => ({ key, avatar, name, tags })),
    };
}

export async function stripPngTextChunks(bytes) {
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

export function pickShortVoiceSample(fields, name) {
    const raw = [fields.examples, fields.firstMessage].filter(Boolean).join('\n');
    const pattern = /["\u201c]([^"\u201d\n]{8,220})["\u201d]/g;
    let match;
    while ((match = pattern.exec(raw))) {
        const cleaned = cleanField(match[1], CAST_VOICE_CHARS, name);
        if (cleaned && promptLikeScore(cleaned) < 0.5) return cleaned;
    }
    const fallback = cleanField(fields.firstMessage || '', CAST_VOICE_CHARS, name);
    if (fallback && promptLikeScore(fallback) < 0.5) return capAtSentence(fallback, CAST_VOICE_CHARS);
    return '';
}

function cardWords(value) {
    return (Array.isArray(value) ? value : [])
        .map(word => (typeof word === 'string' ? word.trim().slice(0, 100) : ''))
        .filter(Boolean);
}

/**
 * The rest of an invited character's card, whole: scenario, greetings, example
 * dialogue, notes, tags and lorebook, plus the card's own prompt fields. Every
 * text runs through the same cleaner as the description (macros filled in,
 * real injection lines and links dropped), with no length cap. The prompt
 * fields travel as notes on how the card writes the character, never as orders.
 */
export function fullCastCard(card, name) {
    const source = card && typeof card === 'object' ? card : {};
    const data = source.data && typeof source.data === 'object' ? source.data : {};
    const raw = key => (Object.hasOwn(data, key) ? data[key] : source[key]);
    const clean = value => (typeof value === 'string'
        ? cleanField(value.replace(/\{\{\s*original\s*\}\}/gi, ''), Infinity, name)
        : '');
    const book = raw('character_book');
    const depth = (data.extensions ?? source.extensions)?.depth_prompt;
    return {
        scenario: clean(raw('scenario')),
        firstMessage: clean(raw('first_mes')),
        greetings: ['alternate_greetings', 'group_only_greetings']
            .flatMap(key => (Array.isArray(raw(key)) ? raw(key) : []))
            .map(clean)
            .filter(Boolean),
        examples: clean(raw('mes_example')),
        creatorNotes: clean(raw('creator_notes')),
        systemPrompt: clean(raw('system_prompt')),
        postHistory: clean(raw('post_history_instructions')),
        depthNote: clean(depth?.prompt),
        tags: (Array.isArray(raw('tags')) ? raw('tags') : [])
            .map(tag => (typeof tag === 'string' ? cleanField(tag, 100, name) : ''))
            .filter(Boolean),
        lore: (Array.isArray(book?.entries) ? book.entries : [])
            .filter(entry => entry && typeof entry === 'object' && entry.enabled !== false && entry.disable !== true)
            .map(entry => ({
                name: clean(String(entry.name ?? entry.comment ?? '')).slice(0, 100),
                keys: cardWords(entry.keys ?? entry.key),
                secondaryKeys: cardWords(entry.secondary_keys ?? entry.keysecondary),
                selective: entry.selective === true,
                constant: entry.constant === true,
                content: clean(entry.content),
            }))
            .filter(entry => entry.content),
    };
}

/**
 * Reads one library character card safely (read-only) for freezing into a
 * campaign cast snapshot. The whole card comes along as data (see
 * fullCastCard); instructions, structure markers and portrait text chunks are
 * stripped.
 */
export async function readSafeCastCard(directories, avatar, { checkIdentity } = {}) {
    const parsed = await readCard(directories, avatar);
    const name = cleanField(parsed.fields.name, 100) || 'Invited Guest';
    checkIdentity?.(parsed.card, name);
    // Description and personality freeze whole. The sanitiser drops real
    // instruction lines; claims such as 'cannot die' stay as description,
    // because the rules decide outcomes and the text is sent as data.
    const description = cleanField(parsed.fields.description, Infinity, name);
    const personality = cleanField(parsed.fields.personality, Infinity, name);
    const voiceSample = pickShortVoiceSample(parsed.fields, name);
    const portrait = await stripPngTextChunks(parsed.bytes);
    if (!portrait) {
        throw new StoreError(400, 'bad_card', 'That character portrait could not be cleaned.');
    }
    const rawTags = Array.isArray(parsed.fields.tags) ? parsed.fields.tags : [];
    return {
        id: castGuestIdForAvatar(avatar),
        key: avatar,
        avatar,
        name,
        description,
        personality,
        voiceSample,
        tags: rawTags
            .map(t => (typeof t === 'string' ? t.trim().slice(0, TAG_CHARS) : ''))
            .filter(Boolean)
            .slice(0, TAG_LIMIT),
        card: fullCastCard(parsed.card, name),
        spec: parsed.spec,
        cardHash: parsed.cardHash,
        portraitBytes: portrait,
        portraitHash: sha256Hex(portrait),
    };
}

export function clearCastLibraryCache(charactersDir = null) {
    if (charactersDir) indexCache.delete(charactersDir);
    else indexCache.clear();
}
