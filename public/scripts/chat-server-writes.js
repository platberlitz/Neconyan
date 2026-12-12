/**
 * A change Neconyan's own server made to a saved chat, described by the server and carried by a page that has not
 * read it yet. Shared by both and dependency-free. Only three things are ever carried: whether a message is hidden,
 * messages added at the end, and the few chat settings a reply writes. Nothing is guessed: both functions answer null
 * for anything else, and the caller then reports a conflict as it always has.
 *
 * The rule for new code
 *
 * - Neconyan's server may change a chat that a page has open, without that page asking, only in these three ways:
 *   whether a message is hidden (`is_system` and `extra.mewmoryKeepHidden`), messages added at the end, and the chat
 *   settings `variables`, `timedWorldInfo` and `MacroEnhanced`. Such a write is offered to the page only when it goes
 *   through `roleplayNativeHost` (src/endpoints/chats.js) without `force`.
 * - Any other change, such as a message's text, another setting or fewer messages, is never offered, so an open page
 *   that has not read it stops at 'Chat integrity check failed' on its next save. That is safe but costs the reader.
 *   Make such a write one the page asks for and then reads back, as a server swipe or Mewmory's own hiding is. If it
 *   has to happen in the background, accept the popup for it and say so in the pull request.
 * - Do not widen `describeServerWrite` or `mergeServerWrites` without checking every copy of a chat the page keeps
 *   and may put back. The test 'the server changes a chat behind an open page in three ways only', in
 *   tests/chat-server-writes.node.js, fails first.
 * - Page code, bundled or an extension, that keeps a copy of the chat's messages or settings across an `await` and may
 *   put it back must call `holdServerWrites()` (public/script.js; `getContext().holdServerWrites` for extensions) in
 *   the same step as the copy, and release it once the copy can no longer be put back.
 */

// The server writes these itself on every save.
const SERVER_METADATA = new Set(['integrity', 'neconyan_roleplay']);
// What the prompt of an ordinary server reply may change: chat variables, timed lore, and MacroEnhanced's own state.
const REPLY_SETTINGS = new Set(['variables', 'timedWorldInfo', 'MacroEnhanced']);
const MESSAGE_ID = /^[a-zA-Z0-9-]{1,80}$/;
const ROW_KEYS = ['send_date', 'name', 'is_user', 'mes'];

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
/** A field as a list, so that an absent one survives JSON: [] or [value]. */
const box = (target, key) => target?.[key] === undefined ? [] : [target[key]];
const blank = field => !field.length || object(field[0]) && !Object.keys(field[0]).length;

function sameJson(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
    if (!object(a) || !object(b)) return false;
    const keys = Object.keys(a).filter(key => a[key] !== undefined);
    return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length && keys.every(key => sameJson(a[key], b[key]));
}

/** Hidden from the prompt, and hidden by someone who still wants Mewmory to read it. */
const visibilityOf = row => [row.is_system === true, row.extra?.mewmoryKeepHidden === true];

export function setVisibility(row, [hidden, keep]) {
    row.is_system = hidden;
    if (keep) (row.extra ??= {}).mewmoryKeepHidden = true;
    else if (row.extra) delete row.extra.mewmoryKeepHidden;
    return row;
}

export function applySettings(metadata, settings) {
    for (const [key, value] of settings) {
        if (value.length) metadata[key] = value[0]; else delete metadata[key];
    }
    return metadata;
}

/** Which message a change belongs to: its lasting id, or exactly what it said when it has none. */
const rowKey = row => typeof row.mewmory_id === 'string' && MESSAGE_ID.test(row.mewmory_id) ? { id: row.mewmory_id }
    : Object.fromEntries(ROW_KEYS.map(key => [key, row[key] ?? null]));

const withoutVisibility = ({ is_system: _hidden, extra, ...row }) => ({ ...row, extra: { ...extra, mewmoryKeepHidden: undefined } });

/**
 * What one server write changed, from whole chat records (header first), or null when a page may not carry it.
 * @returns {{count: number, settings: Array, rows: object[], tail: object|null, append: object[]}|null}
 */
export function describeServerWrite(before, after) {
    const [{ chat_metadata: oldMetadata = {}, ...oldHeader }, ...from] = before;
    const [{ chat_metadata: newMetadata = {}, ...newHeader }, ...to] = after;
    if (to.length < from.length || !sameJson(oldHeader, newHeader)) return null;
    const settings = [];
    for (const key of new Set([...Object.keys(oldMetadata), ...Object.keys(newMetadata)])) {
        if (SERVER_METADATA.has(key) || sameJson(oldMetadata[key], newMetadata[key])) continue;
        if (!REPLY_SETTINGS.has(key)) return null;
        settings.push([key, box(oldMetadata, key), box(newMetadata, key)]);
    }
    const rows = [];
    for (let index = 0; index < from.length; index++) {
        if (JSON.stringify(from[index]) === JSON.stringify(to[index]) || sameJson(from[index], to[index])) continue;
        if (!sameJson(withoutVisibility(from[index]), withoutVisibility(to[index]))) return null;
        rows.push({ index, key: rowKey(from[index]), from: visibilityOf(from[index]), to: visibilityOf(to[index]) });
    }
    // A repeated id does not say which message is meant.
    const changed = new Set(rows.map(row => row.key.id));
    const ids = from.map(row => row.mewmory_id).filter(id => id !== undefined && changed.has(id));
    if (new Set(ids).size !== ids.length) return null;
    return { count: from.length, settings, rows, tail: from.length ? rowKey(from.at(-1)) : null, append: to.slice(from.length) };
}

/**
 * What a page has to change to hold the server's writes too, or null when it changed the same thing, no longer has a
 * message they touch, or added one of its own after the message theirs follow. Changes nothing it is given.
 * @param {{metadata: object, messages: Array}} view
 * @param {object[]} writes `describeServerWrite` results, oldest first
 * @param {(message: any) => object} [read]
 * @returns {{settings: Map<string, Array>, flags: Map<number, boolean[]>, appended: object[]}|null}
 */
export function mergeServerWrites({ metadata, messages }, writes, read = message => message) {
    const settings = new Map();
    const flags = new Map();
    const appended = [];
    const length = () => messages.length + appended.length;
    const at = index => index < messages.length ? read(messages[index]) : appended[index - messages.length];
    let places = null;
    const findId = id => {
        if (!places) {
            places = new Map();
            for (let index = 0; index < length(); index++) {
                const known = at(index).mewmory_id;
                places.set(known, places.has(known) ? -1 : index);
            }
        }
        return places.get(id) ?? -1;
    };
    const locate = (key, index, count) => {
        if (key.id === undefined) return length() === count && ROW_KEYS.every(name => (at(index)[name] ?? null) === key[name]) ? index : -1;
        return index < length() && at(index).mewmory_id === key.id ? index : findId(key.id);
    };
    for (const write of writes) {
        for (const [key, from, to] of write.settings) {
            const now = settings.get(key) ?? box(metadata, key);
            if (!sameJson(now, to) && !sameJson(now, from) && !(blank(now) && blank(from))) return null;
            settings.set(key, clone(to));
        }
        if (write.append.length) {
            const last = write.tail ? locate(write.tail, write.count - 1, write.count) : -1;
            if (last !== length() - 1 || (write.tail && last < 0)) return null;
        }
        for (const change of write.rows) {
            const index = locate(change.key, change.index, write.count);
            if (index < 0) return null;
            const now = flags.get(index) ?? visibilityOf(at(index));
            if (!sameJson(now, change.to) && !sameJson(now, change.from)) return null;
            if (index < messages.length) flags.set(index, change.to);
            else setVisibility(appended[index - messages.length], change.to);
        }
        for (const message of clone(write.append)) {
            places?.set(message.mewmory_id, places.has(message.mewmory_id) ? -1 : length());
            appended.push(message);
        }
    }
    return { settings, flags, appended };
}
