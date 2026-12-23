// The account's own Chatroom styles, chatroom-styles.json, bk.chatroom-styles/1:
// styles the player wrote, and the built-in platforms' prompts where they were
// changed. It belongs to Boxes & Kitties alone; the Chatroom Agent's settings
// are never read or written. Rooms, feeds and builds hold a style's id only,
// so its words stay in this one file. A missing or damaged file reads as
// nothing custom, and a file from a newer version is never written over.

import {
    CHATROOM_BUILTIN_STYLES,
    CHATROOM_CUSTOM_STYLES_MAX_ITEMS,
    CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS,
    CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS,
    CHATROOM_SITE_PROMPT_MAX_CHARS,
    normalizeChatroomCustomStylePrompt,
    normalizeChatroomSitePrompts,
} from '../../../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';
import { DEFAULT_ROOM_STYLE, isRoomStyle } from '../modules/chatroom.js';
import { readJson, writeJsonAtomic } from './files.js';
import { withLock } from './lock.js';
import { CUSTOM_STYLE_PREFIX, StoreError, chatroomStylesPath, isCustomStyleId, newId } from './paths.js';
import { CHATROOM_STYLES_SCHEMA } from './schemas.js';

export const STYLE_LIMITS = Object.freeze({
    styles: CHATROOM_CUSTOM_STYLES_MAX_ITEMS,
    name: CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS,
    prompt: CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS,
    platformPrompt: CHATROOM_SITE_PROMPT_MAX_CHARS,
});
export const NEW_STYLE_LOOK = 'mixed';
export const STYLES_NEWER_NOTICE = 'Your Chatroom styles were saved by a newer version of Neconyan. Update Neconyan to use or change them.';
export const STYLES_UNREADABLE_NOTICE = 'Your Chatroom styles could not be read, so they cannot be changed right now. Try again.';

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g; // eslint-disable-line no-control-regex
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const plain = value => (typeof value === 'string' ? value.replace(CONTROL, '') : '');
const cleanName = value => plain(value).replace(/\s+/g, ' ').trim();
/** Names that read the same count as the same: 'discord/twitch' is 'Discord / Twitch'. */
const nameKey = name => name.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]+/gu, '');
const BUILTIN_NAMES = new Set(CHATROOM_BUILTIN_STYLES.flatMap(style => [style.id, style.label, style.styleHeader]).map(nameKey));

/** A style id a room, feed or build may hold; whether this account still has it is for resolveStyle to say. */
export function isStyleId(id) {
    return isRoomStyle(id) || isCustomStyleId(id);
}

function cleanStyles(saved) {
    const seen = new Set();
    return (Array.isArray(saved) ? saved : []).flatMap(item => {
        if (!isObject(item) || !isCustomStyleId(item.id) || seen.has(item.id)) return [];
        const name = cleanName(item.name).slice(0, STYLE_LIMITS.name).trim();
        const prompt = normalizeChatroomCustomStylePrompt(plain(item.prompt));
        if (!name || !prompt) return [];
        seen.add(item.id);
        return [{ id: item.id, name, prompt, look: isRoomStyle(item.look) ? item.look : NEW_STYLE_LOOK }];
    }).slice(0, STYLE_LIMITS.styles);
}

// Only what differs from stock is kept.
const cleanPrompts = saved => normalizeChatroomSitePrompts(isObject(saved)
    ? Object.fromEntries(Object.entries(saved).filter(([id]) => isRoomStyle(id)).map(([id, text]) => [id, plain(text)]))
    : null);

/**
 * The account's styles. Never throws, so a room plays on whatever happened to
 * the file; `locked` is why it may not be written, for a newer or unreadable one.
 * @returns {{revision: number, prompts: Record<string, string>, styles: object[], locked: {code: string, notice: string}|null}}
 */
export function readStyles(root) {
    let saved = null;
    let locked = null;
    try {
        saved = readJson(chatroomStylesPath(root), CHATROOM_STYLES_SCHEMA, { optional: true });
    } catch (error) {
        if (error?.code === 'unsupported_schema') locked = { code: 'chatroom_styles_newer', notice: STYLES_NEWER_NOTICE };
        else if (error?.code !== 'bad_json' && error?.code !== 'bad_schema') locked = { code: 'chatroom_styles_unreadable', notice: STYLES_UNREADABLE_NOTICE };
    }
    return {
        revision: Number.isInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0,
        prompts: cleanPrompts(saved?.prompts),
        styles: cleanStyles(saved?.styles),
        locked,
    };
}

/**
 * What a style id means in this account now: its look, and the player's own
 * text when there is any (null for a stock prompt). A style this account does
 * not have is In-World.
 */
export function resolveStyle(library, id) {
    const custom = library.styles.find(style => style.id === id);
    if (custom) return { id, look: custom.look, name: custom.name, prompt: custom.prompt, missing: false };
    const style = isRoomStyle(id) ? id : DEFAULT_ROOM_STYLE;
    return { id: style, look: style, name: null, prompt: library.prompts[style] ?? null, missing: style !== id };
}

/** Every style to pick from: ids, labels and looks, never a prompt. */
export function styleChoices(library) {
    return [
        ...CHATROOM_BUILTIN_STYLES.map(({ id, label }) => ({ id, label, look: id, custom: false })),
        ...library.styles.map(({ id, name, look }) => ({ id, label: name, look, custom: true })),
    ];
}

export function listStyles(root) {
    const library = readStyles(root);
    return { revision: library.revision, styles: styleChoices(library) };
}

/** The style editor's view, the only one that holds prompts. */
export function styleLibrary(root, library = readStyles(root)) {
    return {
        revision: library.revision,
        readOnly: library.locked !== null,
        ...(library.locked ? { notice: library.locked.notice } : {}),
        platforms: CHATROOM_BUILTIN_STYLES.map(({ id, label, prompt }) => ({
            id, label, changed: Object.hasOwn(library.prompts, id), prompt: library.prompts[id] ?? prompt, stockPrompt: prompt,
        })),
        styles: library.styles,
        limits: STYLE_LIMITS,
    };
}

// One change under the library's own lock, against the revision it was made from.
function changeStyles(root, revision, work) {
    return withLock(`bk:${root}:chatroom-styles`, () => {
        const library = readStyles(root);
        if (library.locked) throw new StoreError(409, library.locked.code, library.locked.notice);
        if (revision !== library.revision) {
            throw new StoreError(409, 'chatroom_styles_changed', 'Your Chatroom styles changed on another screen. Here are the latest.', { chatroomStyles: styleLibrary(root, library) });
        }
        const next = { ...library, ...work(library), revision: revision + 1 };
        writeJsonAtomic(chatroomStylesPath(root), { schema: CHATROOM_STYLES_SCHEMA, revision: next.revision, styles: next.styles, prompts: next.prompts });
        return styleLibrary(root, next);
    });
}

function checkedPrompt(value, max) {
    const text = plain(value).replace(/\r\n?/g, '\n').trim();
    if (!VISIBLE.test(text)) throw new StoreError(400, 'bad_style_prompt', 'Write the instructions first.');
    if (text.length > max) throw new StoreError(400, 'style_prompt_too_long', `The instructions can be up to ${max.toLocaleString('en-GB')} characters. Shorten them, then save again.`);
    return text;
}

function checkedName(library, value, id = null) {
    const name = cleanName(value);
    if (!VISIBLE.test(name)) throw new StoreError(400, 'bad_style_name', 'Give the style a name.');
    if (name.length > STYLE_LIMITS.name) throw new StoreError(400, 'style_name_too_long', `A style's name can be up to ${STYLE_LIMITS.name} characters.`);
    const key = nameKey(name);
    if (BUILTIN_NAMES.has(key) || library.styles.some(style => style.id !== id && nameKey(style.name) === key)) {
        throw new StoreError(409, 'style_name_taken', 'Another Chatroom style already has that name. Pick a different one.');
    }
    return name;
}

function requireStyle(library, id) {
    const style = library.styles.find(entry => entry.id === id);
    if (!style) throw new StoreError(404, 'unknown_chatroom_style', 'That Chatroom style no longer exists.');
    return style;
}

export async function addStyle(root, { revision, name, prompt, look = NEW_STYLE_LOOK }) {
    const id = `${CUSTOM_STYLE_PREFIX}${newId()}`;
    const library = await changeStyles(root, revision, current => {
        if (current.styles.length >= STYLE_LIMITS.styles) {
            throw new StoreError(409, 'chatroom_style_limit', `You have ${STYLE_LIMITS.styles} Chatroom styles of your own, the most the game keeps. Delete one you no longer need, then try again.`);
        }
        return { styles: [...current.styles, { id, name: checkedName(current, name), prompt: checkedPrompt(prompt, STYLE_LIMITS.prompt), look }] };
    });
    return { ...library, styleId: id };
}

export function updateStyle(root, id, { revision, name, prompt, look }) {
    return changeStyles(root, revision, library => {
        const style = requireStyle(library, id);
        const next = {
            ...style,
            ...(name === undefined ? {} : { name: checkedName(library, name, id) }),
            ...(prompt === undefined ? {} : { prompt: checkedPrompt(prompt, STYLE_LIMITS.prompt) }),
            ...(look === undefined ? {} : { look }),
        };
        return { styles: library.styles.map(entry => (entry === style ? next : entry)) };
    });
}

/** Rooms and builds that name it keep its id and run on In-World. */
export function removeStyle(root, id, { revision }) {
    return changeStyles(root, revision, library => {
        const style = requireStyle(library, id);
        return { styles: library.styles.filter(entry => entry !== style) };
    });
}

/** The player's own text for a platform; the stock text saved again counts as no change. */
export function setPlatformPrompt(root, { revision, platform, prompt }) {
    return changeStyles(root, revision, library => ({
        prompts: cleanPrompts({ ...library.prompts, [platform]: checkedPrompt(prompt, STYLE_LIMITS.platformPrompt) }),
    }));
}

/** Back to stock: one platform, or all nine for null. */
export function resetPlatformPrompt(root, { revision, platform }) {
    return changeStyles(root, revision, library => ({
        prompts: platform === null ? {} : Object.fromEntries(Object.entries(library.prompts).filter(([id]) => id !== platform)),
    }));
}
