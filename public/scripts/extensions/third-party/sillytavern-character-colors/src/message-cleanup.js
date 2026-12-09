import { isHostSystemOrToolMessage } from './attribution-store.js';
import { stripAllColorMetadataLines } from './color-blocks.js';
import { refreshMessageDom } from './dom-engine.js';
import { areChatBindingsEqual, captureChatBinding, queueChatSave } from './live-colors.js';
import { getContext } from './st-api.js';
import { HTML_RAW_OR_CODE_ELEMENTS, findHtmlTagRanges, toast } from './utils.js';

// Fenced code, inline code, HTML comments and tags, consumed in source order
// (the same tokenizer countFontColorOccurrencesFromText uses).
const STORY_MARKUP_TOKENS = /(^ {0,3}(`{3,}(?![^\r\n]*`)|~{3,})[^\r\n]*(?:\r?\n|$))|(`+)|<!--(?:[\s\S]*?-->|[\s\S]*$)|<\/?[A-Za-z][A-Za-z0-9:-]*(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gm;

const FONT_TAG_PATTERN = /<(\/?)font\b[^<>]*>/gi;
const COLOR_ONLY_FONT_TAG = /^<font\s+color\s*=\s*(["']?)#?[0-9a-f]{3,8}\1\s*>$/i;

/** Remove font tags whose only job is a color, with their closing tags; other font tags stay. */
export function stripColorFontTags(text) {
    const source = String(text ?? '');
    if (!/<font\b/i.test(source)) return source;
    const stack = [];
    let result = '';
    let cursor = 0;
    let match;
    FONT_TAG_PATTERN.lastIndex = 0;
    while ((match = FONT_TAG_PATTERN.exec(source))) {
        let remove = false;
        if (match[1]) {
            if (stack.length) remove = stack.pop();
        } else {
            remove = COLOR_ONLY_FONT_TAG.test(match[0]);
            stack.push(remove);
        }
        if (!remove) continue;
        result += source.slice(cursor, match.index);
        cursor = match.index + match[0].length;
    }
    return cursor ? result + source.slice(cursor) : source;
}

export function cleanColorMarkupText(text, options = {}) {
    const withoutLines = stripAllColorMetadataLines(text);
    return options.fontTags ? stripColorFontTags(withoutLines) : withoutLines;
}

function isCleanableMessage(msg) {
    // User messages are never written by this extension, and tool or system
    // messages have their own repair action.
    return !!msg && !msg.is_user && !isHostSystemOrToolMessage(msg);
}

/** Clean every character message and swipe in place; returns what changed so it can be undone. */
export function cleanChatColorMarkup(chat, options = {}) {
    const report = { changes: [], messageCount: 0, swipeCount: 0 };
    if (!Array.isArray(chat)) return report;
    chat.forEach((msg, index) => {
        if (!isCleanableMessage(msg)) return;
        const mes = typeof msg.mes === 'string' ? msg.mes : null;
        const cleanedMes = mes === null ? null : cleanColorMarkupText(mes, options);
        const swipes = Array.isArray(msg.swipes) ? msg.swipes : null;
        const cleanedSwipes = swipes?.map(swipe => (typeof swipe === 'string' ? cleanColorMarkupText(swipe, options) : swipe));
        const changedSwipes = swipes ? cleanedSwipes.filter((swipe, i) => swipe !== swipes[i]).length : 0;
        const mesChanged = mes !== null && cleanedMes !== mes;
        if (!mesChanged && !changedSwipes) return;
        report.changes.push({ index, message: msg, mes, swipes: swipes ? [...swipes] : null });
        if (mesChanged) msg.mes = cleanedMes;
        if (changedSwipes) msg.swipes = cleanedSwipes;
        report.messageCount++;
        report.swipeCount += changedSwipes;
    });
    return report;
}

function backslashesBefore(source, index) {
    let count = 0;
    for (let i = index - 1; source[i] === '\\'; i--) count++;
    return count;
}

/** Split text into story text, HTML tags and code ranges, in source order. */
function splitStoryMarkup(source) {
    const parts = [];
    let cursor = 0;
    const take = (end, kind) => {
        if (end > cursor) parts.push({ start: cursor, end, kind });
        cursor = Math.max(cursor, end);
    };
    const tokens = new RegExp(STORY_MARKUP_TOKENS.source, 'gm');
    for (let token; (token = tokens.exec(source));) {
        if (backslashesBefore(source, token.index) % 2) continue;
        if (token[2] || token[3]) {
            const delimiter = token[2] || token[3];
            const close = token[2]
                ? new RegExp(`^ {0,3}${delimiter[0]}{${delimiter.length},}[ \\t]*\\r?$`, 'gm')
                : new RegExp('(?<!`)' + delimiter + '(?!`)', 'g');
            close.lastIndex = tokens.lastIndex;
            const closing = close.exec(source);
            // Unmatched backticks are literal text; an unclosed fence runs to the end.
            if (!closing && token[3]) continue;
            take(token.index, 'text');
            take(closing ? closing.index + closing[0].length : source.length, 'code');
            tokens.lastIndex = cursor;
            continue;
        }
        take(token.index, 'text');
        if (token[0].startsWith('<!--')) {
            take(tokens.lastIndex, 'code');
            continue;
        }
        const tag = findHtmlTagRanges(token[0])[0];
        if (tag && !tag.closing && HTML_RAW_OR_CODE_ELEMENTS.has(tag.name)) {
            const close = new RegExp(`<\\/\\s*${tag.name}\\s*>`, 'gi');
            close.lastIndex = tokens.lastIndex;
            const closing = close.exec(source);
            take(closing ? closing.index + closing[0].length : source.length, 'code');
            tokens.lastIndex = cursor;
            continue;
        }
        take(tokens.lastIndex, 'tag');
    }
    take(source.length, 'text');
    return parts;
}

/**
 * Turn the \" an older Agents bug saved into plain quotes, in story text and tags only.
 * A message changes only when every quote in its story text carries one backslash, which
 * is how the bug left it; any plain quote or \\" there means the backslashes might be
 * meant, so the message stays as it is. Code is never touched.
 */
export function repairEscapedQuotesText(text) {
    const source = String(text ?? '');
    if (!source.includes('\\"')) return source;
    const fixes = [];
    for (const part of splitStoryMarkup(source)) {
        if (part.kind === 'code') continue;
        for (let i = source.indexOf('"', part.start); i !== -1 && i < part.end; i = source.indexOf('"', i + 1)) {
            const slashes = backslashesBefore(source, i);
            if (slashes === 1) fixes.push(i - 1);
            else if (part.kind === 'text') return source;
        }
    }
    if (!fixes.length) return source;
    let result = '';
    let cursor = 0;
    for (const at of fixes) {
        result += source.slice(cursor, at);
        cursor = at + 1;
    }
    return result + source.slice(cursor);
}

/** Repair escaped quotes in each character message and the swipe it shows; other swipes stay. */
export function repairChatEscapedQuotes(chat) {
    const report = { changes: [], messageCount: 0, swipeCount: 0 };
    if (!Array.isArray(chat)) return report;
    chat.forEach((msg, index) => {
        if (!isCleanableMessage(msg) || typeof msg.mes !== 'string') return;
        const repaired = repairEscapedQuotesText(msg.mes);
        if (repaired === msg.mes) return;
        const swipes = Array.isArray(msg.swipes) ? msg.swipes : null;
        const swipeId = Number(msg.swipe_id ?? 0);
        report.changes.push({ index, message: msg, mes: msg.mes, swipes: swipes ? [...swipes] : null });
        if (swipes?.[swipeId] === msg.mes) {
            msg.swipes = swipes.map((swipe, i) => (i === swipeId ? repaired : swipe));
        }
        msg.mes = repaired;
        report.messageCount++;
    });
    return report;
}

/** How many messages repairChatEscapedQuotes would change, without changing them. */
export function countChatEscapedQuoteRepairs(chat) {
    if (!Array.isArray(chat)) return 0;
    return chat.filter(msg => isCleanableMessage(msg)
        && typeof msg.mes === 'string'
        && repairEscapedQuotesText(msg.mes) !== msg.mes).length;
}

export function restoreChatColorMarkup(chat, changes) {
    const restored = [];
    for (const change of changes || []) {
        const msg = chat?.[change.index];
        if (msg !== change.message) continue;
        if (change.mes !== null) msg.mes = change.mes;
        if (change.swipes) msg.swipes = [...change.swipes];
        restored.push(change.index);
    }
    return restored;
}

async function refreshMessages(chat, indices) {
    for (const index of indices) await refreshMessageDom(index, chat[index]);
}

/** Clean the open chat, save it, redraw the changed messages and offer an undo. */
export async function applyChatColorMarkupCleanup(options = {}) {
    const chat = getContext()?.chat;
    const binding = captureChatBinding();
    const report = cleanChatColorMarkup(chat, options);
    if (!report.messageCount) {
        if (!options.silent) toast.info(options.fontTags ? 'No messages had color lines or color tags to remove.' : 'No messages had color lines to remove.');
        return { ...report, undo: null };
    }
    return saveChatTextChanges(chat, binding, report);
}

/** Repair escaped quotes in the open chat, save it, redraw the changed messages and offer an undo. */
export async function applyEscapedQuoteRepair() {
    const chat = getContext()?.chat;
    const binding = captureChatBinding();
    const report = repairChatEscapedQuotes(chat);
    if (!report.messageCount) return { ...report, undo: null };
    return saveChatTextChanges(chat, binding, report);
}

async function saveChatTextChanges(chat, binding, report) {
    queueChatSave();
    await refreshMessages(chat, report.changes.map(change => change.index));

    const undo = async () => {
        if (!areChatBindingsEqual(binding, captureChatBinding())) {
            toast.warning('The chat changed, so the cleanup was not undone.');
            return false;
        }
        const restored = restoreChatColorMarkup(getContext()?.chat, report.changes);
        if (!restored.length) return false;
        queueChatSave();
        await refreshMessages(getContext()?.chat, restored);
        toast.info(restored.length === 1
            ? `Restored ${restored.length} message.`
            : `Restored ${restored.length} messages.`);
        return true;
    };
    return { ...report, undo };
}
