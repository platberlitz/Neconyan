// Reads one character card from the player's library as the start of a story: a campaign or a
// kamige made from what the card already says. Read-only, and no model is called. Card text is
// data written by somebody else, so every field is cleaned here before anything else sees it,
// and the fields that hold orders to a model are named to the player and never handed on.

import fs from 'node:fs';
import path from 'node:path';

import { getCastMacroValue, getCastNames } from '../../../public/scripts/character-cast.js';
import { characterLorebookNames } from '../../../public/scripts/group-member-context.js';
import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { castGuestIdForAvatar, foldSearchText, pickShortVoiceSample } from '../cast-library.js';
import { GENRES } from '../genres.js';
import { cleanField, readCard } from '../gms.js';
import { MAX_ATTACHED_BOOKS, loadLorebookEntries, normalizeLoreConfig } from '../lore.js';
import { normalise, promptLikeScore, PROMPT_LIKE_NOTICE, sanitiseText } from '../prompts/sanitise.js';
import { sha256Hex } from '../rules/canonical.js';
import { StoreError } from '../store/paths.js';
import { BUILD_LORE_TOKENS } from './plan.js';

/** The choice that leaves the first scene to the writer. */
export const NO_OPENING = 'none';

const PLAYER = 'the player';
const FIRST_WORDS = 80;
const TAGS_READ = 100;
const KEYS_READ = 40;
const MACRO_NEST = 20;
const PROMPT_LIKE = 0.5;
/** Prose never packs this many letters into one token, so a longer text cannot fit and is not counted. */
const LETTERS_PER_TOKEN = 8;

const LORE_BANDS = Object.keys(BUILD_LORE_TOKENS);

/** Tags people put on cards, folded, and the genre each one starts a story in. */
const GENRE_TAGS = new Map(Object.entries({
    'high-fantasy': ['high fantasy', 'fantasy', 'epic fantasy', 'medieval', 'medieval fantasy', 'isekai', 'sword and sorcery'],
    'dark-fantasy': ['dark fantasy', 'grimdark'],
    'cosmic-horror': ['cosmic horror', 'lovecraftian', 'eldritch', 'eldritch horror'],
    'gothic-horror': ['gothic horror', 'gothic', 'vampire', 'vampires', 'horror'],
    'cyberpunk': ['cyberpunk'],
    'space-opera': ['space opera', 'sci-fi', 'scifi', 'science fiction', 'space'],
    'post-apocalypse': ['post-apocalypse', 'post apocalypse', 'post-apocalyptic', 'post apocalyptic', 'apocalypse', 'zombie', 'zombies'],
    'noir-detective': ['noir detective', 'noir', 'detective', 'crime'],
    'weird-west': ['weird west', 'western', 'wild west', 'cowboy'],
    'pirate-seas': ['pirate seas', 'pirate', 'pirates'],
    'steampunk': ['steampunk'],
    'urban-fantasy': ['urban fantasy', 'modern fantasy'],
    'wuxia': ['wuxia', 'xianxia', 'cultivation', 'martial arts'],
    'survival-wilderness': ['survival wilderness', 'survival', 'wilderness'],
    'heist-caper': ['heist caper', 'heist', 'caper'],
    'cosy-mystery': ['cosy mystery', 'cozy mystery', 'cosy', 'cozy', 'mystery'],
}).flatMap(([id, tags]) => tags.map(tag => [tag, id])));

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = value => (Array.isArray(value) ? value : []);

// ---- Cleaning ----

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'br', 'center', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr', 'html', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul']);
const INLINE_TAGS = ['a', 'abbr', 'audio', 'b', 'big', 'button', 'canvas', 'cite', 'code', 'col', 'colgroup', 'del', 'dfn', 'em', 'embed', 'font', 'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'link', 'mark', 'marquee', 'meta', 'object', 'option', 'picture', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'select', 'small', 'source', 'span', 'strike', 'strong', 'style', 'sub', 'sup', 'svg', 'template', 'textarea', 'title', 'track', 'tt', 'u', 'var', 'video', 'wbr'];
// Only tags a page is made of. '<Personality>' or 'x < y' is how somebody wrote their card, and stays.
const PAGE_TAG = new RegExp(`</?(${[...BLOCK_TAGS, ...INLINE_TAGS].join('|')})(?=[\\s/>])[^<>]*>`, 'gi');
const STYLED_BLOCK = /<(\/?)(style|script|svg)(?=[\s/>])[^<>]*>/gi;
const CODE_FENCE = /^\s*```+\s*(?:html|css|js|javascript|svg|xml)\s*$/i;
const FENCE_END = /^\s*```+\s*$/;

function readEntities(text) {
    return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(nbsp|amp|lt|gt|quot|apos));/gi, (_match, decimal, hex, word) => {
        if (word) return ENTITIES[word.toLowerCase()];
        const code = decimal ? Number(decimal) : parseInt(hex, 16);
        return code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF) ? '' : String.fromCodePoint(code);
    });
}

function withoutComments(text) {
    const kept = [];
    let from = 0;
    for (let start = text.indexOf('<!--'); start >= 0; start = text.indexOf('<!--', from)) {
        const end = text.indexOf('-->', start + 4);
        if (end < 0) break;
        kept.push(text.slice(from, start));
        from = end + 3;
    }
    return kept.join('') + text.slice(from);
}

function withoutStyledBlocks(text) {
    const kept = [];
    let from = 0;
    let open = null;
    for (const match of text.matchAll(STYLED_BLOCK)) {
        const name = match[2].toLowerCase();
        if (!match[1]) {
            if (!open && !match[0].endsWith('/>')) open = { name, at: match.index };
        } else if (open?.name === name) {
            kept.push(text.slice(from, open.at));
            from = match.index + match[0].length;
            open = null;
        }
    }
    return kept.join('') + text.slice(from);
}

function withoutCodeFences(text) {
    const kept = [];
    let fence = null;
    for (const line of text.split('\n')) {
        if (fence) {
            if (FENCE_END.test(line)) fence = null;
            else fence.push(line);
        } else if (CODE_FENCE.test(line)) {
            fence = [line];
        } else {
            kept.push(line);
        }
    }
    // A fence nobody closed hides nothing: the rest of the card is still prose.
    return [...kept, ...(fence ?? [])].join('\n');
}

/** Page markup and styling say how a card looks, never what is in the story. */
function withoutMarkup(text) {
    return withoutCodeFences(withoutStyledBlocks(withoutComments(text)))
        .replace(/!\[[^[\]\n]*\]\([^()\n]*\)/g, '')
        .replace(/\[([^[\]\n]*)\]\((?:https?:|www\.|data:|mailto:|[/#])[^()\n]*\)/gi, '$1')
        .replace(PAGE_TAG, (_match, name) => (BLOCK_TAGS.has(name.toLowerCase()) ? '\n' : ''))
        .replace(/<START>/gi, '\n\n');
}

// Macros whose value belongs to a running chat (time, variables, rolls, the last message) or to
// another field. Their inner words are code, not prose, so nothing of them stays.
const CODE_MACROS = new Set(`
    addglobalvar addvar allchatrange authorsnote availableexpressions availablesprites banned blank cap castcount
    char_version charauthorsnote charcreatornotes chardepthprompt chardescription charfirstmessage charinstruction
    charpersonality charprompt charscenario charversion chatseparator chatstart chatvarexists comment creatornotes
    currentswipeid date datetimeformat decglobalvar decvar defaultauthorsnote defaultsystemprompt deleteglobalvar
    deletevar description dialoguecolors else examplesep exampleseparator firstdisplayedmessageid
    firstincludedmessageid flushchatvar flushglobalvar flushvar getglobalvar getvar globalvarexists greeting groupaway
    groupheard groupnotmuted grouppresent hasextension hasglobalvar hasvar idle_duration idleduration if incglobalvar
    incvar input ismobile isodate isotime lastcharmessage lastgenerationtype lastmessage lastmessageid lastswipeid
    lastusermessage math maxcontext maxcontexttokens maxprompt maxprompttokens maxresponse maxresponsetokens
    mesexamples mesexamplesraw model notchar original outlet persona personaauthorsnote personality reverse roll
    scenario scenelocation setcharpronouns setglobalvar setpronouns setvar substr systemprompt time timediff varexists
    version weekday wi
`.trim().split(/\s+/));
/** These wrap prose they keep, so their closing half takes nothing away. */
const KEEPS_CONTENT = new Set(['if', 'else']);

/** What one macro leaves behind, and the name it opens or closes when it can wrap text. */
function macroWords(inner, { name, cast }) {
    const words = inner.trim();
    if (words === '///') return { text: '', closes: '//' };
    if (words.startsWith('//')) return { text: '', opens: '//' };
    const closer = /^\/\s*([a-z_]\w*)/i.exec(words);
    if (closer) return { text: '', closes: closer[1].toLowerCase() };
    if (/^[.$]\s*[a-z_]/i.test(words)) return { text: '' };
    const called = /^[!?~>#\s]*([a-z_]\w*)/i.exec(words);
    if (!called) return { text: words };
    const macro = called[1].toLowerCase();
    const rest = words.slice(called[0].length);
    if (CODE_MACROS.has(macro) || macro.startsWith('time_utc') || /^instruct[A-Z]/.test(called[1]) || (macro === 'me' && rest.startsWith('-'))) {
        return { text: '', opens: KEEPS_CONTENT.has(macro) ? undefined : macro };
    }
    if (macro === 'random' || macro === 'pick') {
        const options = rest.replace(/^\s*:{0,2}/, '');
        return { text: options.split(options.includes('::') ? '::' : ',').map(option => option.trim()).filter(Boolean).join(' or ') };
    }
    if (rest.trim()) return { text: words };
    if (macro === 'user') return { text: PLAYER };
    if (['char', 'charifnotgroup', 'group'].includes(macro)) return { text: name };
    if (macro === 'cast' || /^char[1-8]$/.test(macro)) return { text: getCastMacroValue(macro, cast, name) };
    if (macro === 'newline') return { text: '\n' };
    if (macro === 'space') return { text: ' ' };
    if (macro === 'trim' || macro === 'noop') return { text: '' };
    return { text: words };
}

/**
 * Resolves the macros of a card, the innermost first. Shared cleaning keeps the inner words of a
 * macro it does not know, which would put 'setvar::mood::angry' into a story; a card is read more
 * strictly here, and the prompts that already use shared cleaning stay as they are.
 */
function resolveMacros(text, who) {
    const frames = [{ parts: [], opened: new Map() }];
    const close = () => {
        const { parts } = frames.pop();
        const parent = frames.at(-1);
        const { text: words, opens, closes } = macroWords(parts.join(''), who);
        if (closes) {
            const places = parent.opened.get(closes) ?? [];
            // A place past the end was itself inside something already taken out.
            while (places.length && places.at(-1) > parent.parts.length) places.pop();
            if (places.length) parent.parts.length = places.pop();
            return;
        }
        if (opens) {
            if (!parent.opened.has(opens)) parent.opened.set(opens, []);
            parent.opened.get(opens).push(parent.parts.length);
        }
        parent.parts.push(words);
    };
    let from = 0;
    for (const match of text.matchAll(/\{+|\}+/g)) {
        const run = match[0].length;
        frames.at(-1).parts.push(text.slice(from, match.index));
        from = match.index + run;
        const pairs = Math.floor(run / 2);
        if (match[0][0] === '{') {
            if (run % 2) frames.at(-1).parts.push('{');
            for (let pair = 0; pair < pairs && frames.length <= MACRO_NEST; pair++) frames.push({ parts: [], opened: new Map() });
        } else {
            for (let pair = 0; pair < pairs && frames.length > 1; pair++) close();
            if (run % 2) frames.at(-1).parts.push('}');
        }
    }
    frames.at(-1).parts.push(text.slice(from));
    return frames.map(frame => frame.parts.join('')).join('');
}

/** A field of the card as plain words, before orders to a model are taken out. */
function plainWords(value, who) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const text = withoutMarkup(normalise(readEntities(normalise(value))))
        .replace(/<user>/gi, () => PLAYER)
        .replace(/<(?:char|bot|charIfNotGroup|group)>/gi, () => who.name)
        .replace(/<\/(?:user|char|bot|charIfNotGroup|group)>/gi, '');
    return resolveMacros(text, who)
        .replace(/[^\S\n]{20,}/g, ' ')
        .replace(/\n(?:[^\S\n]*\n)+/g, '\n\n');
}

/**
 * One field of a card, cleaned for a story.
 * @param {unknown} value
 * @param {{name: string, cast?: string[]}} who the card's name and the cast listed inside it
 */
export function cardProse(value, { name, cast = [] }) {
    return sanitiseText(plainWords(value, { name, cast }), { max: Infinity, user: PLAYER, char: name, stripInstructions: true });
}

// ---- Lore ----

/** World Info can start an entry with lines such as '@@activate', which are switches and not words. */
function withoutDecorators(content) {
    const lines = content.trimStart().split('\n');
    let first = 0;
    while (lines[first]?.startsWith('@@')) first++;
    return { off: lines.slice(0, first).some(line => line.trim() === '@@dont_activate'), content: lines.slice(first).join('\n') };
}

const keyList = value => (Array.isArray(value) ? value : [value]).filter(key => typeof key === 'string' && key.trim()).slice(0, KEYS_READ);

function loreEntry(raw, who) {
    if (!isObject(raw) || typeof raw.content !== 'string' || raw.enabled === false || raw.disable === true) return null;
    const { off, content } = withoutDecorators(raw.content);
    if (off) return null;
    const plain = plainWords(content, who);
    const text = cardProse(content, who);
    if (!text) return null;
    return {
        name: cleanField(raw.name || raw.comment, 100, who.name),
        constant: raw.constant === true,
        keys: keyList(raw.keys ?? raw.key),
        text,
        promptLike: promptLikeScore(plain) >= PROMPT_LIKE,
    };
}

const LETTER = /[\p{L}\p{N}]/u;
// Written without spaces between words, so a trigger word is looked for anywhere.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** A test for whether a trigger word appears in the text, as a whole word where the script has them. */
function wordFinder(text) {
    const hay = foldSearchText(text);
    const words = new Set(hay.match(/[\p{L}\p{N}]+/gu) ?? []);
    return key => {
        // A pattern from a card is never run: a bad one could hold the server up.
        if (/^\/.+\/[a-z]*$/is.test(key.trim())) return false;
        const needle = foldSearchText(key);
        if (!needle) return false;
        if (UNSPACED.test(needle)) return hay.includes(needle);
        const first = needle.match(/[\p{L}\p{N}]+/u)?.[0];
        if (first && !words.has(first)) return false;
        for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
            const before = LETTER.test(needle[0]) && LETTER.test(hay[at - 1] ?? '');
            const after = LETTER.test(needle.at(-1)) && LETTER.test(hay[at + needle.length] ?? '');
            if (!before && !after) return true;
        }
        return false;
    };
}

/** What is always true first, then what the start of the story mentions, then the book's own order. */
function orderLore(entries, about) {
    const mentioned = wordFinder(about);
    const rank = entry => (entry.constant ? 0 : entry.keys.some(mentioned) ? 1 : 2);
    return entries.map((entry, index) => ({ entry, index, rank: rank(entry) }))
        .sort((one, other) => one.rank - other.rank || one.index - other.index)
        .map(item => item.entry);
}

/** How many tokens each entry takes, and which of the writer's three sizes it fits in. */
function packLore(entries, count) {
    const left = { ...BUILD_LORE_TOKENS };
    return entries.map(entry => {
        const room = Math.max(...LORE_BANDS.map(band => left[band]));
        const tokens = entry.text.length > room * LETTERS_PER_TOKEN ? null : count(entry.text);
        const fits = LORE_BANDS.filter(band => tokens !== null && tokens <= left[band]);
        for (const band of fits) left[band] -= tokens;
        return { ...entry, tokens, fits };
    });
}

async function linkedBookNames(directories, avatar, extensions) {
    let charLore = [];
    try {
        const settings = JSON.parse(await fs.promises.readFile(path.join(directories.root, 'settings.json'), 'utf8'));
        charLore = { ...settings, ...settings?.world_info_settings }.world_info?.charLore;
    } catch {
        // An account with no settings yet has no further books linked to the character.
    }
    return characterLorebookNames({ data: { extensions } }, avatar, charLore);
}

// ---- The card ----

const NOT_USED = Object.freeze({
    systemPrompt: uiText('System prompt'),
    postHistory: uiText('Post-history instructions'),
    depthNote: uiText('Depth note'),
    creatorNotes: uiText('Creator notes'),
    regexScripts: uiText('Regex scripts'),
    assets: uiText('Other assets'),
});

function notUsed(raw, extensions) {
    const filled = value => (typeof value === 'string' ? value.trim() !== '' : isObject(value) ? Object.values(value).some(filled) : false);
    const present = {
        systemPrompt: filled(raw('system_prompt')),
        postHistory: filled(raw('post_history_instructions')),
        depthNote: filled(extensions.depth_prompt?.prompt),
        creatorNotes: filled(raw('creator_notes')) || filled(raw('creatorcomment')) || filled(raw('creator_notes_multilingual')),
        regexScripts: listOf(extensions.regex_scripts).length > 0,
        // Every V3 card may list its own portrait as its main asset, which is used.
        assets: listOf(raw('assets')).some(asset => isObject(asset) && !(asset.type === 'icon' && asset.name === 'main')),
    };
    return Object.keys(NOT_USED).filter(id => present[id]);
}

function genreOf(tags) {
    for (const tag of tags) {
        const id = GENRE_TAGS.get(foldSearchText(tag));
        if (id && Object.hasOwn(GENRES, id)) return id;
    }
    return null;
}

/** A card from the library, refused in plain words when it belongs to an assistant, by name when it is one of several. */
export async function readLibraryCard(directories, avatar, { guest = false } = {}) {
    try {
        return await readCard(directories, avatar);
    } catch (error) {
        const name = guest && error instanceof StoreError ? cleanField(error.cardName, 100) || avatar.replace(/\.png$/i, '') : '';
        if (error?.code !== 'reserved_character') {
            if (!name) throw error;
            throw new StoreError(error.status, error.code, formatLocaleSlots(uiText('The card of ${0} could not be read. Take them out and try again.'), name));
        }
        if (name) throw new StoreError(400, 'assistant_card', formatLocaleSlots(uiText('${0} cannot come along in a story. Take them out and try again.'), name));
        throw new StoreError(400, 'assistant_card', uiText('A story cannot be made from this character. Choose another one from your library.'));
    }
}

/** One card as it was read, with its prose and its greetings cleaned for a story. */
async function openCard(directories, avatar) {
    const { fields, card, spec, cardHash } = await readLibraryCard(directories, avatar);
    const data = isObject(card.data) ? card.data : {};
    const raw = key => (Object.hasOwn(data, key) ? data[key] : card[key]);
    const extensions = [data.extensions, card.extensions].find(isObject) ?? {};
    const name = cleanField(fields.name, 100) || 'Invited Guest';
    const cast = getCastNames({ avatar, data: { extensions } }).map(member => cleanField(member, 100)).filter(Boolean);
    const who = { name, cast };
    const texts = {
        description: raw('description'),
        personality: raw('personality'),
        scenario: raw('scenario'),
        examples: raw('mes_example'),
    };
    const greetings = [
        { id: 'first', kind: 'first', value: raw('first_mes') },
        ...listOf(raw('alternate_greetings')).map((value, index) => ({ id: `alternate-${index + 1}`, kind: 'alternate', value })),
        ...listOf(raw('group_only_greetings')).map((value, index) => ({ id: `group-${index + 1}`, kind: 'group', value })),
    ];
    const material = Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, cardProse(value, who)]));
    const spoken = greetings.map(({ id, kind, value }) => ({ id, kind, text: cardProse(value, who) })).filter(item => item.text);
    return { spec, cardHash, raw, extensions, name, cast, who, material, spoken, written: [...Object.values(texts), ...greetings.map(item => item.value)] };
}

/** An invited character's own words, cleaned as strictly as the card a story is made from. */
export async function readCardWords(directories, avatar) {
    const { cardHash, name, material, spoken } = await openCard(directories, avatar);
    const first = spoken.find(item => item.id === 'first')?.text ?? '';
    return { cardHash, name, ...material, greetings: spoken.map(item => item.text), voice: pickShortVoiceSample({ examples: material.examples, firstMessage: first }, name) };
}

/** An opening is known by its words, so one that moved on the card is still found and an edited one is not mistaken. */
export function openingHash(text) {
    return sha256Hex(text);
}

/**
 * Everything a story may use from one card, cleaned, with the lore in the order it is packed.
 * @param {object} directories the account's folders
 * @param {string} avatar the card's file name in the library
 * @param {object} [options]
 * @param {string} [options.opening] an opening's id, or NO_OPENING; the first message when left out
 * @param {string|null} [options.hash] the opening's openingHash; it is then looked for by its words
 * @param {boolean} [options.embedded] whether the lorebook inside the card is used
 * @param {string[]|null} [options.books] the linked books to use; all of them when null
 * @param {(text: string) => number} [options.countTokens]
 */
export async function readCardSource(directories, avatar, { opening, hash = null, embedded = true, books = null, countTokens } = {}) {
    const { spec, cardHash, raw, extensions, name, cast, who, material, spoken, written } = await openCard(directories, avatar);
    // Written for a chat with several characters, so they are listed apart and offered once several are chosen.
    const openings = spoken.filter(item => item.kind !== 'group');
    const groupOpenings = spoken.filter(item => item.kind === 'group');
    const chosen = opening ?? openings[0]?.id ?? NO_OPENING;
    const same = hash && chosen !== NO_OPENING ? spoken.filter(item => openingHash(item.text) === hash) : null;
    const start = (same ?? spoken).find(item => item.id === chosen) ?? same?.[0] ?? null;
    if (!start && chosen !== NO_OPENING) throw new StoreError(400, 'unknown_opening', hash ? uiText('That opening was changed on the card, or taken off it. Choose an opening again.') : uiText('Choose an opening from the list.'));

    const book = isObject(raw('character_book')) ? raw('character_book') : null;
    const inside = listOf(book?.entries).map(entry => loreEntry(entry, who)).filter(Boolean);
    const linked = await linkedBookNames(directories, avatar, extensions);
    const named = linked.filter(item => normalizeLoreConfig({ books: [item] })?.books?.length);
    const readable = named.slice(0, MAX_ATTACHED_BOOKS);
    const loaded = await loadLorebookEntries(directories, readable);
    const gone = new Set(loaded.missing);
    const outside = readable.filter(item => !gone.has(item.trim())).map(item => ({
        name: item,
        fingerprint: sha256Hex(JSON.stringify(loaded.entries.filter(entry => entry.world === item.trim()))),
        entries: loaded.entries.filter(entry => entry.world === item.trim()).map(entry => loreEntry(entry, who)).filter(Boolean),
    }));

    const seen = new Set();
    const wanted = [
        ...(embedded ? inside.map(entry => ({ ...entry, book: null })) : []),
        ...outside.filter(item => books === null || books.includes(item.name)).flatMap(item => item.entries.map(entry => ({ ...entry, book: item.name }))),
    // A card brought into the app often has the same book inside it and linked to it.
    ].filter(entry => !seen.has(entry.text) && seen.add(entry.text));

    if (!material.description && !material.scenario && !spoken.length && !wanted.length) {
        throw new StoreError(400, 'card_too_little', uiText('This card has too little written to build from.'));
    }
    const count = countTokens ?? (wanted.length ? (await (await import('../../mewmory/tokens.js')).getCounter('o200k_base')).count : null);
    const lore = packLore(orderLore(wanted, [material.scenario, start?.text, material.description].filter(Boolean).join('\n')), count);

    const person = Object.values(material).some(Boolean) || spoken.length > 0;
    const promptLike = written
        .some(value => promptLikeScore(plainWords(value, who)) >= PROMPT_LIKE) || wanted.some(entry => entry.promptLike);
    const tags = listOf(raw('tags')).slice(0, TAGS_READ).map(tag => cleanField(tag, 40)).filter(Boolean);

    return {
        card: avatar,
        id: castGuestIdForAvatar(avatar),
        name,
        nickname: cleanField(raw('nickname'), 100, name),
        spec,
        fingerprint: cardHash,
        cast,
        // A card that plays several people is invited as one, and nobody can be bonded with in it.
        bondable: cast.length < 2,
        ...material,
        openings,
        groupOpenings,
        opening: start?.id ?? NO_OPENING,
        openingHash: start ? openingHash(start.text) : null,
        tags,
        genre: genreOf(tags),
        roles: person ? ['character', 'world'] : ['world'],
        embedded: book ? { name: cleanField(book.name, 100, name), entries: inside.length, used: embedded } : null,
        books: outside.map(item => ({ name: item.name, fingerprint: item.fingerprint, entries: item.entries.length, used: books === null || books.includes(item.name) })),
        missingBooks: linked.filter(item => !readable.includes(item) ? !named.includes(item) : gone.has(item.trim())).map(item => cleanField(item, 100, name)).filter(Boolean),
        booksOverLimit: named.length - readable.length,
        lore: lore.map(({ book: from, name: title, constant, text, tokens, fits }) => ({ book: from, name: title, constant, text, tokens, fits })),
        notUsed: notUsed(raw, extensions),
        promptLike,
    };
}

function firstWords(text) {
    const line = text.replace(/\s+/g, ' ').trim();
    const letters = [...line.slice(0, FIRST_WORDS * 2 + 2)];
    if (letters.length <= FIRST_WORDS) return line;
    const cut = letters.slice(0, FIRST_WORDS).join('');
    const space = cut.lastIndexOf(' ');
    return `${(space > FIRST_WORDS / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:…]+$/, '')}…`;
}

/** What the player is shown before a story is made: the choices and what is left out, not the card's text. */
export function cardSheet(source) {
    const total = source.lore.length;
    const fits = LORE_BANDS.map(band => source.lore.filter(entry => entry.fits.includes(band)).length);
    const [least, most] = [Math.min(...fits), Math.max(...fits)];
    // Which of the sizes applies is only known once a model writes, so the player is told the range.
    const notice = least === total ? null
        : least === most ? formatLocaleSlots(uiText('This lorebook is large: ${0} of ${1} entries fit while writing.'), least, total)
            : formatLocaleSlots(uiText('This lorebook is large: ${0} to ${1} of ${2} entries fit while writing, depending on your model.'), least, most, total);
    const listed = item => ({ id: item.id, kind: item.kind, words: firstWords(item.text), hash: openingHash(item.text) });
    const notices = [
        ...(source.promptLike ? [PROMPT_LIKE_NOTICE] : []),
        ...source.missingBooks.map(book => formatLocaleSlots(uiText('The linked lorebook "${0}" is not in your account, so it is left out.'), book)),
        ...(source.booksOverLimit ? [formatLocaleSlots(uiText('Only the first ${0} linked lorebooks are used.'), MAX_ATTACHED_BOOKS)] : []),
    ];
    return {
        card: source.card,
        id: source.id,
        name: source.name,
        nickname: source.nickname,
        fingerprint: source.fingerprint,
        cast: source.cast,
        bondable: source.bondable,
        openings: source.openings.map(listed),
        groupOpenings: source.groupOpenings.map(listed),
        opening: source.opening,
        openingHash: source.openingHash,
        genre: source.genre ? { id: source.genre, label: GENRES[source.genre].label } : null,
        roles: source.roles,
        embedded: source.embedded,
        books: source.books,
        missingBooks: source.missingBooks,
        lore: { entries: total, bands: Object.fromEntries(LORE_BANDS.map((band, index) => [band, { fits: fits[index] }])), notice },
        notUsed: source.notUsed.map(id => ({ id, label: NOT_USED[id] })),
        notices,
    };
}
