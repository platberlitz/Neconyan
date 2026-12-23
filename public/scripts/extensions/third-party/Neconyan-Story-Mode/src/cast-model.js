/**
 * The Cast's data rules: what a person is, how much fits, which part of a person a model may
 * see and what a shared file may carry. Pure helpers: no host, no DOM.
 */

export const PRESENCE_MENTIONED = 'mentioned';
export const PRESENCE_ALWAYS = 'always';
export const PRESENCE_OFF = 'off';
export const PRESENCE_LABELS = Object.freeze({
    [PRESENCE_MENTIONED]: 'When mentioned',
    [PRESENCE_ALWAYS]: 'Always',
    [PRESENCE_OFF]: 'Off',
});

/** UTF-8 sizes. `src/story-studio/cast-limits.js` holds the same numbers and refuses a save past them. */
export const CAST_LIMITS = Object.freeze({
    people: 60,
    castBytes: 256 * 1024,
    fieldBytes: 4 * 1024,
    nameBytes: 256,
    aliasBytes: 128,
});

/** Every text field after the name and the aliases, in the order the editor shows them. */
export const CAST_FIELDS = Object.freeze([
    Object.freeze({ id: 'role', label: 'Role in the story' }),
    Object.freeze({ id: 'looks', label: 'Looks' }),
    Object.freeze({ id: 'personality', label: 'Personality' }),
    Object.freeze({ id: 'wants', label: 'Wants' }),
    Object.freeze({ id: 'voice', label: 'Voice' }),
    Object.freeze({ id: 'relationships', label: 'Relationships' }),
    Object.freeze({ id: 'secret', label: 'Secret' }),
    Object.freeze({ id: 'privateNotes', label: 'Private notes' }),
]);

/** The only fields a model may be given. Private notes are missing on purpose. */
export const MODEL_FIELDS = Object.freeze(['role', 'looks', 'personality', 'wants', 'voice', 'relationships', 'secret']);

/** Written on the lorebook entry a person owns, so an entry can be told apart from one added by hand. */
export const CAST_MARK = 'sbstoryCast';

const encoder = new TextEncoder();
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const string = (value) => (typeof value === 'string' ? value : '');
const oneLine = (value) => string(value).replace(/\s+/gu, ' ').trim();
const fold = (value) => oneLine(value).normalize('NFC').toLocaleLowerCase();

export function utf8Bytes(value) {
    return encoder.encode(string(value)).length;
}

let segmenter;

function wholeCharacters(text) {
    segmenter ??= typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
}

/** The start of `text` that fits in `limit` bytes, cut between whole characters: never inside an emoji or an accent. */
export function clipBytes(text, limit) {
    const value = string(text);
    if (utf8Bytes(value) <= limit) return value;
    let used = 0;
    let out = '';
    for (const character of wholeCharacters(value)) {
        used += utf8Bytes(character);
        if (used > limit) break;
        out += character;
    }
    return out;
}

export function fieldLimit(id) {
    return id === 'name' ? CAST_LIMITS.nameBytes : CAST_LIMITS.fieldBytes;
}

const ALIAS_SPLIT = /[,\uFF0C\u3001\n]/u;

/**
 * What a full field keeps after typing at `caret`. Whatever no longer fits is taken from the text
 * just typed or pasted, so the rest of the field stays as it was. Each alias has its own limit.
 */
export function limitInput(id, value, caret = value.length) {
    let start = 0;
    let end = value.length;
    if (id === 'aliases') {
        while (end > caret && ALIAS_SPLIT.test(value.slice(caret, end))) end--;
        start = caret;
        while (start > 0 && !ALIAS_SPLIT.test(value[start - 1])) start--;
        while (start < caret && /\s/u.test(value[start])) start++;
    }
    const limit = id === 'aliases' ? CAST_LIMITS.aliasBytes : fieldLimit(id);
    const used = utf8Bytes(value.slice(start, end));
    if (used <= limit) return { value, caret, full: used === limit };
    const after = clipBytes(value.slice(caret, end), limit);
    const before = clipBytes(value.slice(start, caret), limit - utf8Bytes(after));
    return { value: value.slice(0, start) + before + after + value.slice(end), caret: start + before.length, full: true };
}

/** 'Mara, the ferrywoman, Old Mara' as a list, without repeats. */
export function splitAliases(value) {
    const seen = new Set();
    const list = Array.isArray(value) ? value : string(value).split(ALIAS_SPLIT);
    return list.map(oneLine).filter((alias) => {
        const key = fold(alias);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return `p_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function newPerson(values = {}) {
    return normalisePerson({ presence: PRESENCE_MENTIONED, source: 'me', updatedAt: Date.now(), ...values, id: newId(), loreUid: null });
}

/** Text is kept whole: what no longer fits is reported by `castProblem`, never cut here. */
export function normalisePerson(raw) {
    if (!isPlain(raw) || !string(raw.id) || !oneLine(raw.name)) return null;
    const person = {
        ...raw,
        id: raw.id,
        name: oneLine(raw.name),
        aliases: splitAliases(raw.aliases ?? []),
        presence: Object.hasOwn(PRESENCE_LABELS, raw.presence) ? raw.presence : PRESENCE_MENTIONED,
        loreUid: Number.isInteger(raw.loreUid) ? raw.loreUid : null,
        source: string(raw.source) || 'me',
        updatedAt: Number(raw.updatedAt) || 0,
    };
    for (const { id } of CAST_FIELDS) person[id] = string(raw[id]).trim();
    return person;
}

export function normaliseCast(raw) {
    const seen = new Set();
    const people = (isPlain(raw) && Array.isArray(raw.people) ? raw.people : []).map(normalisePerson).filter((person) => {
        if (!person || seen.has(person.id)) return false;
        seen.add(person.id);
        return true;
    });
    return { ...(isPlain(raw) ? raw : {}), version: 1, people };
}

export function castBytes(cast) {
    return utf8Bytes(JSON.stringify(cast) ?? '');
}

/** 'Cast space: 62% used'. A cast with anyone in it never reads as empty. */
export function castShare(cast) {
    if (!cast?.people?.length) return 0;
    return Math.min(100, Math.max(1, Math.round((castBytes(cast) / CAST_LIMITS.castBytes) * 100)));
}

/** Why this cast can't be saved, or ''. The server applies the same rules to the same bytes. */
export function castProblem(cast) {
    if (!isPlain(cast)) return '';
    if (castBytes(cast) > CAST_LIMITS.castBytes) return 'This story\'s cast is full. Shorten someone or remove a person, then save again.';
    const people = Array.isArray(cast.people) ? cast.people : [];
    if (people.length > CAST_LIMITS.people) return `A story can hold ${CAST_LIMITS.people} people. Remove someone first.`;
    for (const person of people) {
        if (!isPlain(person)) continue;
        for (const [key, value] of Object.entries(person)) {
            if (key === 'aliases') {
                if (Array.isArray(value) && value.some((alias) => utf8Bytes(alias) > CAST_LIMITS.aliasBytes)) return 'One of the other names is too long. Shorten it, then save again.';
            } else if (utf8Bytes(value) > fieldLimit(key)) {
                return key === 'name' ? 'That name is too long. Shorten it, then save again.' : 'One of the fields is too long. Shorten it, then save again.';
            }
        }
    }
    return '';
}

/** A quick line: a name, then a dash or a comma, then a sentence. 'Jean-Luc - the captain' keeps its hyphen. */
export function parseQuickLine(line) {
    const text = oneLine(line);
    const split = /\s+-+\s+|\s*[\u2013\u2014,\uFF0C\u3001]\s*/u.exec(text);
    if (!split || !split.index) return { name: split ? '' : text, role: '' };
    return { name: text.slice(0, split.index).trim(), role: text.slice(split.index + split[0].length).trim() };
}

export function sameName(person, name) {
    const wanted = fold(name);
    return Boolean(wanted) && [person?.name, ...(person?.aliases ?? [])].some((item) => fold(item) === wanted);
}

/**
 * The only way cast data enters a model call. People switched Off are gone, name and all, and
 * Private notes are gone from everyone. Fields are copied by name, so a field added later stays
 * out until it is listed in `MODEL_FIELDS`.
 */
export function castForModel(cast) {
    return normaliseCast(cast).people.filter((person) => person.presence !== PRESENCE_OFF).map((person) => ({
        id: person.id,
        name: person.name,
        aliases: [...person.aliases],
        presence: person.presence,
        ...Object.fromEntries(MODEL_FIELDS.map((id) => [id, person[id]])),
    }));
}

/** Whether `text` names this person. Scripts written without spaces have no word edges to look for. */
function namesPerson(person, text) {
    return [person.name, ...person.aliases].some((name) => {
        if (!name) return false;
        if (!/^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}\s\p{M}]+$/u.test(name)) return text.toLowerCase().includes(name.toLowerCase());
        const written = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?<![\\p{L}\\p{N}])${written}(?![\\p{L}\\p{N}])`, 'iu').test(text);
    });
}

/** Notes about people with every line that names somebody who is Off taken out. */
export function withoutOffPeople(cast, text) {
    const off = normaliseCast(cast).people.filter((person) => person.presence === PRESENCE_OFF);
    if (!off.length) return String(text ?? '');
    return String(text ?? '').split('\n').filter((line) => !off.some((person) => namesPerson(person, line))).join('\n').trim();
}

/** Whether a name belongs to someone switched Off. */
export function isOffName(cast, name) {
    return normaliseCast(cast).people.some((person) => person.presence === PRESENCE_OFF && sameName(person, name));
}

const PROMPT_LABELS = Object.freeze({
    role: 'Role in the story',
    looks: 'Looks',
    personality: 'Personality',
    wants: 'Wants',
    voice: 'Voice',
    relationships: 'Relationships',
    secret: 'Secret (the reader does not know this yet)',
});

/** One person as plain lines, built only from the fields a model may see. */
export function describePerson(person) {
    const lines = [`Name: ${person.name}`];
    if (person.aliases?.length) lines.push(`Also called: ${person.aliases.join(', ')}`);
    for (const id of MODEL_FIELDS) {
        if (string(person[id]).trim()) lines.push(`${PROMPT_LABELS[id]}: ${person[id].trim()}`);
    }
    return lines.join('\n');
}

/** The Assistant, Scratchpad and Catelier read switched-off entries too, so Off also hides the entry from them. */
export const OFF_SWITCHES = Object.freeze({ disable: true, agentBlacklisted: true });

/** A key between slashes is read as a pattern, and a name is never one. */
const plainKey = (name) => (/^\/.*\/[a-z]*$/iu.test(name) ? name.replace(/^\/+|\/+[a-z]*$/giu, '').trim() || name.replaceAll('/', ' ').trim() : name);

/** The one function that writes a person into the story's lorebook. It never reads Private notes. */
export function renderCastEntry(person) {
    const off = person.presence === PRESENCE_OFF;
    return {
        key: splitAliases([person.name, ...(person.aliases ?? [])].map(plainKey)),
        keysecondary: [],
        comment: person.name,
        content: describePerson(person),
        constant: person.presence === PRESENCE_ALWAYS,
        ...(off ? OFF_SWITCHES : { disable: false }),
        // 'Al' must not wake up on 'also', and another entry's text must not count as a mention.
        matchWholeWords: true,
        excludeRecursion: true,
        [CAST_MARK]: person.id,
    };
}

/** What an entry written by hand says about a person, for Move to cast. Null when it is too long for one field. */
export function personFromEntry(entry) {
    const content = string(entry?.content).trim();
    if (utf8Bytes(content) > CAST_LIMITS.fieldBytes) return null;
    const keys = splitAliases((Array.isArray(entry?.key) ? entry.key : []).filter((key) => plainKey(string(key)) === key));
    const name = oneLine(entry?.comment) || keys[0] || '';
    const short = content.length <= 160 && !content.includes('\n');
    return {
        name,
        aliases: keys.filter((key) => fold(key) !== fold(name)),
        [short ? 'role' : 'looks']: content,
        presence: entry?.disable === true ? PRESENCE_OFF : entry?.constant === true ? PRESENCE_ALWAYS : PRESENCE_MENTIONED,
        source: 'codex',
    };
}

/** The person who owns a lorebook entry, or null for an entry written by hand. */
export function entryOwner(cast, entry) {
    const id = string(entry?.[CAST_MARK]);
    return (id && cast?.people?.find((person) => person.id === id)) || null;
}

export function hasPrivateParts(cast) {
    return normaliseCast(cast).people.some((person) => person.presence === PRESENCE_OFF || person.privateNotes);
}

/** The cast as a shared file may carry it, or null when nobody is left. */
export function castForExport(cast, { includePrivate = false } = {}) {
    const people = normaliseCast(cast).people.filter((person) => includePrivate || person.presence !== PRESENCE_OFF).map((person) => {
        const out = {};
        for (const id of ['id', 'name', 'aliases', ...CAST_FIELDS.map((item) => item.id), 'presence', 'source', 'updatedAt']) {
            if (id !== 'privateNotes' || includePrivate) out[id] = person[id];
        }
        return out;
    });
    return people.length ? { version: 1, people } : null;
}

/** Lorebook entries for a shared file: those of people switched Off stay home unless they were asked for. */
export function loreForExport(entries, cast, { includePrivate = false } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    if (includePrivate) return list;
    const known = normaliseCast(cast);
    return list.filter((entry) => {
        if (!string(entry?.[CAST_MARK])) return true;
        const person = entryOwner(known, entry);
        return person ? person.presence !== PRESENCE_OFF : entry.disable !== true;
    });
}

/* Help from a model */

/** The fields Fill in for me may draft: all but the private ones. */
export const FILL_FIELDS = MODEL_FIELDS;
const CANDIDATE_COUNT = 3;

function parseJson(reply, open, close) {
    const text = string(reply);
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(text.slice(start, end + 1));
    } catch {
        return null;
    }
}

const modelText = (value, limit) => clipBytes(typeof value === 'string' ? value.trim() : Array.isArray(value) ? value.filter((item) => typeof item === 'string').join('\n').trim() : '', limit);

/** Drafts by field from a reply. Only the fields that were asked for come back. */
export function parseFill(reply, wanted) {
    const data = parseJson(reply, '{', '}');
    if (!isPlain(data)) return {};
    const out = {};
    for (const id of wanted) {
        const text = FILL_FIELDS.includes(id) ? modelText(data[id], CAST_LIMITS.fieldBytes) : '';
        if (text) out[id] = text;
    }
    return out;
}

/** Up to three people from a reply, without anyone the story already has. */
export function parseCandidates(reply, cast) {
    const data = parseJson(reply, '[', ']');
    const known = normaliseCast(cast).people;
    const out = [];
    for (const item of Array.isArray(data) ? data : []) {
        const name = clipBytes(oneLine(item?.name), CAST_LIMITS.nameBytes);
        if (!name || known.some((person) => sameName(person, name)) || out.some((person) => sameName(person, name))) continue;
        out.push({ name, role: modelText(item.role, CAST_LIMITS.fieldBytes), personality: modelText(item.personality, CAST_LIMITS.fieldBytes), wants: modelText(item.wants, CAST_LIMITS.fieldBytes) });
        if (out.length === CANDIDATE_COUNT) break;
    }
    return out;
}
