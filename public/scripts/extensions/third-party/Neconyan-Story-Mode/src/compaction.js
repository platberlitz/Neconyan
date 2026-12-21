/**
 * Context budget and chapter compaction.
 *
 * A finished chapter can be summarised by the Librarian; its passages are then hidden from the
 * prompt (`is_system`, flagged `extra.story_mode.compacted` so only Studio ever brings them back)
 * and the summary is sent in their place. Summaries of several chapters can be merged into one
 * era summary. Everything is per chat, in `chat_metadata.story_mode.contextBudget` and
 * `chat_metadata.story_mode.summaries`; the passages themselves are never copied.
 */
import * as api from './api.js';
import { button, h } from './dom.js';
import { assertCurrentSource, captureSource, sourceIsCurrent } from './state-contract.js';
import { STORY_SUMMARIES_KEY } from '../../../../story-prompt-keys.js';
import { CHAT_KEY, countWords, escapeMacros, estimateTokens } from './core.js';
import { renderTemplate, requestState, systemPromptFor } from './prompt-blocks.js';
import { ROLE_LIBRARIAN, ROLE_PREWRITER, resolveRoleRoute } from './routing.js';

export const BUDGET_MODES = Object.freeze(['all', 'passages', 'words', 'tokens']);
export const BUDGET_MODE_LABELS = Object.freeze({
    all: 'Send every passage',
    passages: 'Passages',
    words: 'Words',
    tokens: 'Tokens',
});
export const BUDGET_LIMITS = Object.freeze({
    passages: Object.freeze({ min: 4, max: 5000, fallback: 60 }),
    words: Object.freeze({ min: 500, max: 1000000, fallback: 30000 }),
    tokens: Object.freeze({ min: 500, max: 2000000, fallback: 40000 }),
});
export const DEFAULT_CONTEXT_BUDGET = Object.freeze({ mode: 'all', limit: 0, autoCompactChapters: false });
export const SUMMARY_KINDS = Object.freeze(['chapter', 'era']);
export const MAX_SUMMARY_CHARS = 2400;
export const MAX_SUMMARIES = 200;
export const SUMMARIES_PROMPT_KEY = STORY_SUMMARIES_KEY;
export const SUMMARY_WORDS = Object.freeze({ chapter: 250, era: 350 });

const MAX_TITLE_CHARS = 120;
const MAX_SOURCE_CHARS = 24000;
const SUMMARY_ID = /^[A-Za-z0-9_-]{1,40}$/u;
const POSITION_IN_PROMPT = 0;
const DEFER_MS = 1500;

function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function anchorOf(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
}

// ---------------------------------------------------------------- normalising

export function normalizeContextBudget(raw) {
    const source = isPlain(raw) ? raw : {};
    const mode = BUDGET_MODES.includes(source.mode) ? source.mode : 'all';
    const budget = { mode, limit: 0, autoCompactChapters: source.autoCompactChapters === true };
    if (mode !== 'all') {
        const range = BUDGET_LIMITS[mode];
        const value = Number(source.limit);
        budget.limit = Number.isFinite(value) && value > 0 ? Math.min(range.max, Math.max(range.min, Math.round(value))) : range.fallback;
    }
    const step = source.deferredStep;
    if (isPlain(step) && step.kind === 'summarize' && typeof step.chapterId === 'string' && step.chapterId) {
        budget.deferredStep = { kind: 'summarize', chapterId: step.chapterId.slice(0, 64) };
    }
    return budget;
}

export function newSummaryId(taken = new Set()) {
    let id;
    do {
        id = `sum-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    } while (taken.has(id));
    return id;
}

export function normalizeSummary(raw) {
    if (!isPlain(raw)) return null;
    const text = String(raw.text ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, MAX_SUMMARY_CHARS);
    const fromAnchor = anchorOf(raw.fromAnchor);
    const toAnchor = anchorOf(raw.toAnchor);
    if (!text || fromAnchor === null || toAnchor === null || toAnchor < fromAnchor) return null;
    const chapterIds = [...new Set((Array.isArray(raw.chapterIds) ? raw.chapterIds : [])
        .filter((id) => typeof id === 'string' && id)
        .map((id) => id.slice(0, 64)))];
    return {
        id: typeof raw.id === 'string' && SUMMARY_ID.test(raw.id) ? raw.id : newSummaryId(),
        kind: SUMMARY_KINDS.includes(raw.kind) ? raw.kind : 'chapter',
        chapterIds,
        fromAnchor,
        toAnchor,
        title: String(raw.title ?? '').replace(/\s+/gu, ' ').trim().slice(0, MAX_TITLE_CHARS),
        text,
        pinned: raw.pinned === true,
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    };
}

export function normalizeSummaries(raw) {
    const seen = new Set();
    const list = [];
    for (const item of Array.isArray(raw) ? raw : []) {
        const summary = normalizeSummary(item);
        if (!summary) continue;
        if (seen.has(summary.id)) summary.id = newSummaryId(seen);
        seen.add(summary.id);
        list.push(summary);
    }
    return list.sort((a, b) => a.fromAnchor - b.fromAnchor || a.toAnchor - b.toAnchor).slice(0, MAX_SUMMARIES);
}

export function getContextBudget() {
    return normalizeContextBudget(api.getStudioMeta?.('contextBudget'));
}

export async function saveContextBudget(patch) {
    const next = normalizeContextBudget({ ...getContextBudget(), ...patch });
    const isDefault = next.mode === 'all' && !next.autoCompactChapters && !next.deferredStep;
    await api.setStudioMeta({ contextBudget: isDefault ? null : next });
    return next;
}

export function getSummaries() {
    return normalizeSummaries(api.getStudioMeta?.('summaries'));
}

export async function saveSummaries(list) {
    const next = normalizeSummaries(list);
    await api.setStudioMeta({ summaries: next.length ? next : null });
    return next;
}

// ---------------------------------------------------------------- chapters and passages

function chatList() {
    const chat = api.ctx?.()?.chat;
    return Array.isArray(chat) ? chat : [];
}

export function chapters(outline = api.getStoryMeta?.()?.outline ?? []) {
    return (Array.isArray(outline) ? outline : []).filter((entry) => entry?.kind === 'chapter').sort((a, b) => a.anchor - b.anchor);
}

/** A chapter's message range: its anchor up to the message before the next chapter. */
export function chapterRange(chapterId, { outline, chatLength = chatList().length } = {}) {
    const list = chapters(outline);
    const index = list.findIndex((entry) => entry.id === chapterId);
    if (index < 0) return null;
    const chapter = list[index];
    const next = list[index + 1];
    const to = (next ? next.anchor : chatLength) - 1;
    if (to < chapter.anchor) return null;
    return { chapter, from: chapter.anchor, to, last: !next };
}

export function isCompacted(message) {
    return message?.extra?.story_mode?.compacted === true;
}

/** Indices in `from..to` that hold story text: visible ones, or ones Studio compacted. */
export function storyIndices(from, to, chat = chatList()) {
    const indices = [];
    for (let index = Math.max(0, from); index <= Math.min(to, chat.length - 1); index++) {
        const message = chat[index];
        if (!message || !String(message.mes ?? '').trim()) continue;
        if (message.is_system && !isCompacted(message)) continue;
        indices.push(index);
    }
    return indices;
}

function sourceText(indices, chat = chatList()) {
    const parts = indices.map((index) => String(chat[index]?.mes ?? '').trim());
    let text = parts.join('\n\n');
    if (text.length > MAX_SOURCE_CHARS) {
        const half = Math.floor(MAX_SOURCE_CHARS / 2);
        text = `${text.slice(0, half)}\n\n[\u2026]\n\n${text.slice(text.length - half)}`;
    }
    return text;
}

function syncMessageNode(index, hidden) {
    const node = globalThis.document?.querySelector?.(`#chat .mes[mesid="${index}"]`);
    node?.setAttribute('is_system', String(hidden));
}

function captureCompaction(from, to) {
    const context = api.ctx();
    const source = captureSource(context);
    const revision = () => JSON.stringify([chapters(), getSummaries(), context.chat.slice(from, to + 1)]);
    const before = revision();
    const passages = context.chat.slice(from, to + 1);
    return () => {
        assertCurrentSource(source, api.ctx());
        if (passages.some((message, index) => message !== context.chat[from + index]) || revision() !== before) {
            throw new Error('The chapter changed. Read it again before summarising.');
        }
    };
}

/** Publish metadata and passage visibility together through one confirmed host save. */
async function commitCompaction(indices, on, summaries, chat = chatList(), clearStep = false) {
    const context = api.ctx();
    const source = captureSource(context);
    if (chat !== source.chat) throw new Error('The open story changed.');
    const meta = context.chatMetadata;
    const previous = meta?.[CHAT_KEY];
    const next = { ...previous };
    if (summaries !== undefined) {
        if (!meta) throw new Error('The chapter metadata is unavailable.');
        if (summaries.length > MAX_SUMMARIES) throw new Error('The story already has 200 summaries. Remove a summary before adding another.');
        if (summaries.length) {
            next.summaries = normalizeSummaries(summaries);
            if (next.summaries.length !== summaries.length) throw new Error('The chapter summaries could not be kept together.');
        } else {
            delete next.summaries;
        }
        if (clearStep && next.contextBudget) {
            next.contextBudget = { ...next.contextBudget };
            delete next.contextBudget.deferredStep;
        }
        meta[CHAT_KEY] = next;
    }
    const changed = [];
    for (const index of indices) {
        const message = chat[index];
        if (!message) continue;
        if (on) {
            if (message.is_system) continue;
            changed.push({ index, message, isSystem: message.is_system, extra: message.extra });
            message.is_system = true;
            message.extra = { ...message.extra, story_mode: { ...message.extra?.story_mode, compacted: true } };
        } else {
            if (!isCompacted(message)) continue;
            changed.push({ index, message, isSystem: message.is_system, extra: message.extra });
            const storyMode = { ...message.extra.story_mode };
            delete storyMode.compacted;
            const extra = { ...message.extra };
            if (Object.keys(storyMode).length) extra.story_mode = storyMode;
            else delete extra.story_mode;
            message.is_system = Boolean(message.extra.mewmoryKeepHidden);
            message.extra = extra;
        }
    }
    if (!changed.length && summaries === undefined) return 0;
    for (const entry of changed) {
        entry.hidden = entry.message.is_system;
        entry.stagedCompacted = entry.message.extra?.story_mode?.compacted;
    }
    const stagedSummaries = JSON.stringify(next.summaries);
    try {
        if (await context.saveChat({ throwOnError: true }) !== true) throw new Error('Save declined.');
        assertCurrentSource(source, api.ctx());
    } catch (error) {
        const current = meta?.[CHAT_KEY];
        if (summaries !== undefined && current && current.summaries === next.summaries && JSON.stringify(current.summaries) === stagedSummaries) {
            if (previous?.summaries === undefined) delete current.summaries;
            else current.summaries = previous.summaries;
            if (clearStep && current.contextBudget === next.contextBudget && !current.contextBudget?.deferredStep && previous?.contextBudget?.deferredStep) {
                current.contextBudget.deferredStep = previous.contextBudget.deferredStep;
            }
            if (previous === undefined && !Object.keys(current).length) delete meta[CHAT_KEY];
        }
        for (const entry of changed) {
            const { message } = entry;
            if (chat[entry.index] !== message || message.extra?.story_mode?.compacted !== entry.stagedCompacted) continue;
            if (message.is_system === entry.hidden) {
                if (message.extra?.mewmoryKeepHidden && !entry.extra?.mewmoryKeepHidden) message.is_system = true;
                else if (entry.isSystem === undefined) delete message.is_system;
                else message.is_system = entry.isSystem;
            }
            if (entry.extra?.story_mode && Object.hasOwn(entry.extra.story_mode, 'compacted')) {
                message.extra ??= {};
                message.extra.story_mode ??= {};
                message.extra.story_mode.compacted = entry.extra.story_mode.compacted;
            } else if (message.extra?.story_mode) {
                delete message.extra.story_mode.compacted;
                if (!Object.keys(message.extra.story_mode).length && !entry.extra?.story_mode) delete message.extra.story_mode;
            }
            if (!entry.extra && message.extra && !Object.keys(message.extra).length) delete message.extra;
        }
        throw new Error('The chat could not be saved, so nothing was hidden or restored.', { cause: error });
    }
    for (const entry of changed) syncMessageNode(entry.index, entry.hidden);
    return changed.length;
}

export function setCompacted(indices, on, chat = chatList()) {
    return commitCompaction(indices, on, undefined, chat);
}

// ---------------------------------------------------------------- summaries in requests

/** A summary counts while any passage it covers is still compacted. */
export function isSummaryActive(summary, chat = chatList()) {
    for (let index = summary.fromAnchor; index <= Math.min(summary.toAnchor, chat.length - 1); index++) {
        if (isCompacted(chat[index])) return true;
    }
    return false;
}

/** Active summaries that end before message `mesId`, oldest first. */
export function summariesBefore(mesId, { summaries = getSummaries(), chat = chatList() } = {}) {
    const limit = Number.isInteger(mesId) ? mesId : chat.length;
    return summaries.filter((summary) => summary.toAnchor < limit && isSummaryActive(summary, chat));
}

export function summaryBlock(list) {
    if (!list.length) return '';
    const parts = list.map((summary) => [summary.title && `${summary.title}:`, summary.text].filter(Boolean).join('\n'));
    return escapeMacros(`[Earlier in the story, summarised]\n${parts.join('\n\n')}`);
}

/** The active summaries as one block of text, newest kept when over `maxChars`. */
export function summaryDigest(maxChars = 2000, options = {}) {
    const list = summariesBefore(null, options);
    const kept = [];
    let size = 0;
    for (let index = list.length - 1; index >= 0; index--) {
        const entry = list[index];
        const piece = [entry.title && `${entry.title}:`, entry.text].filter(Boolean).join('\n');
        if (size + piece.length > maxChars && kept.length) break;
        kept.unshift(piece.slice(0, maxChars));
        size += piece.length + 2;
    }
    return kept.join('\n\n');
}

/** Sets or clears the summaries page prompt for a request that continues after `mesId`. */
export function applySummaries(mesId = null) {
    const context = api.ctx?.();
    if (typeof context?.setExtensionPrompt !== 'function') return '';
    const value = summaryBlock(summariesBefore(mesId));
    context.setExtensionPrompt(SUMMARIES_PROMPT_KEY, value, POSITION_IN_PROMPT, 0, false, 0);
    return value;
}

// ---------------------------------------------------------------- Librarian requests

/** The Librarian, or the Prewriter when only that role has a saved connection. */
export function librarianRole(settings = api.getSettings()) {
    if (resolveRoleRoute(settings, ROLE_LIBRARIAN).connectionProfileId) return ROLE_LIBRARIAN;
    if (resolveRoleRoute(settings, ROLE_PREWRITER).connectionProfileId) return ROLE_PREWRITER;
    return ROLE_LIBRARIAN;
}

function cleanSummary(reply) {
    return String(reply ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, '')
        .replace(/\r\n?/gu, '\n')
        .trim()
        .slice(0, MAX_SUMMARY_CHARS);
}

async function requestSummary({ title, passages, words, signal, background = false }) {
    const role = librarianRole();
    const promptRole = role === ROLE_PREWRITER ? 'prewriter' : 'librarian';
    const reply = await api.runRoleRequest(role, {
        kind: 'librarian',
        background,
        systemPrompt: systemPromptFor(promptRole, requestState({ role: promptRole })),
        prompt: renderTemplate('summarizeChapter', { words: String(words), title, passages }),
        responseLength: Math.ceil(words * 2),
        signal,
    });
    const text = cleanSummary(reply);
    if (!text) throw new Error('The Librarian sent back an empty summary. Try again.');
    return text;
}

/**
 * Summarises a chapter and, unless `compact` is false, hides its passages from the prompt.
 * An existing summary for the chapter is replaced. Resolves to the saved summary.
 */
export async function summarizeChapter(chapterId, { compact = true, signal, background = false, words = SUMMARY_WORDS.chapter } = {}) {
    const range = chapterRange(chapterId);
    if (!range) throw new Error('That chapter has no passages yet.');
    const indices = storyIndices(range.from, range.to);
    if (!indices.length) throw new Error('That chapter has no passages yet.');
    const existing = getSummaries();
    const kept = existing.filter((summary) => !(summary.kind === 'chapter' && summary.chapterIds.includes(chapterId)));
    if (kept.length >= MAX_SUMMARIES) throw new Error('The story already has 200 summaries. Remove a summary before adding another.');
    const check = captureCompaction(range.from, range.to);
    const text = await requestSummary({ title: range.chapter.title, passages: sourceText(indices), words, signal, background });
    signal?.throwIfAborted();
    check();
    const summary = normalizeSummary({
        id: newSummaryId(new Set(existing.map((item) => item.id))),
        kind: 'chapter',
        chapterIds: [chapterId],
        fromAnchor: range.from,
        toAnchor: range.to,
        title: range.chapter.title,
        text,
        pinned: existing.find((item) => item.kind === 'chapter' && item.chapterIds.includes(chapterId))?.pinned ?? false,
        updatedAt: Date.now(),
    });
    await commitCompaction(compact ? indices : [], true, [...kept, summary], chatList(), background);
    return summary;
}

/** Merges unpinned summaries into one era summary. Pinned summaries stay as they are. */
export async function compactEra(summaryIds, { signal, words = SUMMARY_WORDS.era } = {}) {
    const wanted = new Set(summaryIds ?? []);
    const existing = getSummaries();
    const chosen = existing.filter((summary) => wanted.has(summary.id) && !summary.pinned);
    if (chosen.length < 2) throw new Error('Pick at least two unpinned summaries to merge.');
    const title = chosen.map((summary) => summary.title).filter(Boolean).join(', ').slice(0, MAX_TITLE_CHARS) || 'Earlier chapters';
    const passages = chosen.map((summary) => [summary.title && `${summary.title}:`, summary.text].filter(Boolean).join('\n')).join('\n\n');
    const check = captureCompaction(Math.min(...chosen.map(item => item.fromAnchor)), Math.max(...chosen.map(item => item.toAnchor)));
    const text = await requestSummary({ title, passages, words, signal });
    signal?.throwIfAborted();
    check();
    const era = normalizeSummary({
        id: newSummaryId(new Set(existing.map((item) => item.id))),
        kind: 'era',
        chapterIds: chosen.flatMap((summary) => summary.chapterIds),
        fromAnchor: Math.min(...chosen.map((summary) => summary.fromAnchor)),
        toAnchor: Math.max(...chosen.map((summary) => summary.toAnchor)),
        title,
        text,
        pinned: false,
        updatedAt: Date.now(),
    });
    const ids = new Set(chosen.map((summary) => summary.id));
    await commitCompaction([], false, [...existing.filter((summary) => !ids.has(summary.id)), era]);
    return era;
}

/** Brings a chapter's passages back into the prompt. Its summary is kept for later. */
export async function uncompactChapter(chapterId) {
    const range = chapterRange(chapterId);
    if (!range) return 0;
    return setCompacted(storyIndices(range.from, range.to), false);
}

/** Deletes a summary and restores every passage it covered. */
export async function removeSummary(summaryId) {
    const existing = getSummaries();
    const summary = existing.find((item) => item.id === summaryId);
    if (!summary) return false;
    const kept = existing.filter(item => item.id !== summaryId);
    const restore = storyIndices(summary.fromAnchor, summary.toAnchor).filter(index =>
        !kept.some(item => index >= item.fromAnchor && index <= item.toAnchor));
    await commitCompaction(restore, false, kept);
    return true;
}

export async function setSummaryPinned(summaryId, pinned) {
    const list = getSummaries().map((item) => (item.id === summaryId ? { ...item, pinned: Boolean(pinned) } : item));
    return saveSummaries(list);
}

// ---------------------------------------------------------------- budget

/** How much of the budget the visible story uses. */
export function contextUsage(budget = getContextBudget(), chat = chatList()) {
    const visible = chat.filter((message) => message && !message.is_system && String(message.mes ?? '').trim());
    const text = visible.map((message) => String(message.mes ?? '')).join('\n\n');
    const locale = globalThis.navigator?.language?.split('-')[0];
    const counts = {
        passages: visible.length,
        words: countWords(text, locale),
        tokens: estimateTokens(text),
    };
    const used = budget.mode === 'all' ? counts.words : counts[budget.mode];
    return { ...counts, mode: budget.mode, limit: budget.limit, used, over: budget.mode !== 'all' && used > budget.limit };
}

/** The oldest finished chapter that still has visible passages and no summary yet. */
export function nextChapterToCompact(outline, summaries = getSummaries(), chat = chatList()) {
    const covered = new Set(summaries.flatMap((summary) => summary.chapterIds));
    for (const chapter of chapters(outline)) {
        if (covered.has(chapter.id)) continue;
        const range = chapterRange(chapter.id, { outline, chatLength: chat.length });
        if (!range || range.last) continue;
        const indices = storyIndices(range.from, range.to, chat);
        if (indices.some((index) => !chat[index].is_system)) return chapter.id;
    }
    return null;
}

let deferTimer = null;
let compacting = null;

export function cancelDeferredStep() {
    clearTimeout(deferTimer);
    deferTimer = null;
    compacting?.abort();
    compacting = null;
}

export async function runDeferredStep() {
    deferTimer = null;
    if (compacting || api.isBusy() || !api.isEnabled()) return false;
    const step = getContextBudget().deferredStep;
    if (!step || !resolveRoleRoute(api.getSettings(), librarianRole()).connectionProfileId) return false;
    const controller = new AbortController();
    const source = captureSource(api.ctx());
    compacting = controller;
    try {
        await summarizeChapter(step.chapterId, { background: true, signal: controller.signal });
        return true;
    } catch (error) {
        if (sourceIsCurrent(source, api.ctx()) && error.name !== 'AbortError') api.toast?.('warning', error.message);
        return false;
    } finally {
        if (compacting === controller) compacting = null;
    }
}

export function scheduleDeferredStep() {
    if (deferTimer || !api.isEnabled() || typeof setTimeout !== 'function') return;
    const source = captureSource(api.ctx());
    deferTimer = setTimeout(() => {
        deferTimer = null;
        if (sourceIsCurrent(source, api.ctx())) void runDeferredStep();
    }, DEFER_MS);
}

/** After a passage lands, queues the oldest finished chapter when the story is over budget. */
export async function checkBudget() {
    const budget = getContextBudget();
    if (budget.deferredStep) {
        scheduleDeferredStep();
        return null;
    }
    if (!budget.autoCompactChapters || budget.mode === 'all') return null;
    if (!contextUsage(budget).over) return null;
    const chapterId = nextChapterToCompact(api.getStoryMeta?.()?.outline ?? []);
    if (!chapterId) return null;
    await saveContextBudget({ deferredStep: { kind: 'summarize', chapterId } });
    scheduleDeferredStep();
    return chapterId;
}

let stopInstall = null;

/** Sends summaries with every Continue and checks the budget after each passage. */
export function install() {
    if (stopInstall) return stopInstall;
    const stopPreparer = api.addRequestPreparer?.(() => {
        applySummaries();
    }) ?? (() => {});
    const stopListener = api.onStudioRequest?.((entry) => {
        if (entry.phase !== 'end' || !entry.success) return;
        if (!['continue', 'retry', 'beat'].includes(entry.kind)) return;
        checkBudget().catch(() => {});
    }) ?? (() => {});
    if (getContextBudget().deferredStep) scheduleDeferredStep();
    stopInstall = () => {
        stopPreparer();
        stopListener();
        cancelDeferredStep();
        api.ctx?.()?.setExtensionPrompt?.(SUMMARIES_PROMPT_KEY, '', POSITION_IN_PROMPT, 0);
        stopInstall = null;
    };
    return stopInstall;
}

// ---------------------------------------------------------------- footer

function formatNumber(value) {
    try {
        return Number(value).toLocaleString();
    } catch {
        return String(value);
    }
}

export function usageLabel(usage) {
    if (usage.mode === 'all') return `${formatNumber(usage.words)} words in the prompt`;
    const unit = { passages: 'passages', words: 'words', tokens: 'tokens (estimate)' }[usage.mode];
    return `${formatNumber(usage.used)} of ${formatNumber(usage.limit)} ${unit}`;
}

/**
 * Renders the context budget footer (for `#sbstory-binder-budget-slot`): budget mode, limit,
 * auto-compaction, usage and the chapter summaries. Returns a cleanup function.
 */
export function renderContextBudgetFooter(container, hooks = {}) {
    if (!container) return () => {};
    const notify = hooks.toast ?? api.toast;
    let busy = false;
    let disposed = false;
    const selected = new Set();

    const root = h('div', 'sbstory-budget');
    const usageLine = h('p', 'sbstory-budget-usage', '', { 'aria-live': 'polite' });
    const mode = h('select', 'sbstory-select sbstory-budget-mode', '', { 'aria-label': 'Context budget' });
    mode.append(...BUDGET_MODES.map((value) => h('option', '', BUDGET_MODE_LABELS[value], { value })));
    const limit = h('input', 'text_pole sbstory-budget-limit', '', { type: 'number', inputmode: 'numeric', 'aria-label': 'Budget limit' });
    const auto = h('input', 'sbstory-budget-auto', '', { type: 'checkbox' });
    const autoLabel = h('label', 'sbstory-budget-auto-label');
    autoLabel.append(auto, h('span', '', 'Summarise old chapters automatically'));
    const controls = h('div', 'sbstory-budget-controls');
    controls.append(mode, limit, autoLabel);
    const list = h('div', 'sbstory-budget-summaries');
    const chapterList = h('div', 'sbstory-budget-chapters');
    const merge = button('Merge into one era', { className: 'sbstory-budget-merge', onClick: () => mergeSelected() });
    root.append(usageLine, controls, chapterList, list, merge);
    container.replaceChildren(root);

    async function act(task, failure) {
        if (busy) return;
        busy = true;
        draw();
        try {
            await task();
        } catch (error) {
            if (!disposed) notify('error', error?.message || failure);
        } finally {
            busy = false;
            if (!disposed) draw();
        }
    }

    function commitBudget(patch) {
        act(() => saveContextBudget(patch), 'The context budget could not be saved.');
    }

    mode.addEventListener('change', () => commitBudget({ mode: mode.value, limit: null }));
    limit.addEventListener('change', () => commitBudget({ limit: limit.value }));
    auto.addEventListener('change', () => commitBudget({ autoCompactChapters: auto.checked }));

    function mergeSelected() {
        act(async () => {
            await compactEra([...selected]);
            selected.clear();
        }, 'The summaries could not be merged.');
    }

    function drawChapters() {
        let outline = [];
        try {
            outline = api.getStoryMeta?.()?.outline ?? [];
        } catch {
            outline = [];
        }
        const summaries = getSummaries();
        const covered = new Set(summaries.flatMap((summary) => summary.chapterIds));
        const rows = chapters(outline).map((chapter) => {
            const row = h('div', 'sbstory-budget-chapter', '', { dataset: { sbstoryChapter: chapter.id } });
            row.append(h('span', 'sbstory-budget-chapter-title', chapter.title || 'Untitled chapter'));
            const compacted = (() => {
                const range = chapterRange(chapter.id, { outline });
                return range ? storyIndices(range.from, range.to).some((index) => isCompacted(chatList()[index])) : false;
            })();
            if (compacted) {
                row.append(button('Show passages', { className: 'sbstory-budget-restore', disabled: busy, onClick: () => act(() => uncompactChapter(chapter.id), 'The passages could not be restored.') }));
            } else {
                row.append(button(covered.has(chapter.id) ? 'Summarise again' : 'Summarise', {
                    className: 'sbstory-budget-summarise',
                    disabled: busy,
                    onClick: () => act(() => summarizeChapter(chapter.id), 'The chapter could not be summarised.'),
                }));
            }
            return row;
        });
        chapterList.replaceChildren(...rows);
        chapterList.hidden = rows.length === 0;
    }

    function drawSummaries() {
        const summaries = getSummaries();
        for (const id of selected) {
            if (!summaries.some((summary) => summary.id === id)) selected.delete(id);
        }
        list.replaceChildren(...summaries.map((summary) => {
            const item = h('details', 'sbstory-budget-summary', '', { dataset: { sbstorySummary: summary.id, kind: summary.kind } });
            const head = h('summary', 'sbstory-budget-summary-head');
            const pick = h('input', 'sbstory-budget-summary-pick', '', {
                type: 'checkbox',
                'aria-label': `Merge ${summary.title || 'this summary'}`,
                disabled: summary.pinned || busy,
            });
            pick.checked = selected.has(summary.id);
            pick.addEventListener('click', (event) => event.stopPropagation());
            pick.addEventListener('change', () => {
                if (pick.checked) selected.add(summary.id);
                else selected.delete(summary.id);
                merge.disabled = busy || selected.size < 2;
            });
            const pickTarget = h('label', 'sbstory-budget-summary-pick-target');
            pickTarget.addEventListener('click', (event) => event.stopPropagation());
            pickTarget.append(pick);
            head.append(pickTarget, h('span', 'sbstory-budget-summary-title', `${summary.kind === 'era' ? 'Era: ' : ''}${summary.title || 'Untitled'}`));
            const actions = h('div', 'sbstory-budget-summary-actions');
            actions.append(
                button(summary.pinned ? 'Unpin' : 'Pin', {
                    className: 'sbstory-budget-pin',
                    pressed: summary.pinned,
                    disabled: busy,
                    onClick: () => act(() => setSummaryPinned(summary.id, !summary.pinned), 'The summary could not be saved.'),
                }),
                button('Delete', {
                    className: 'sbstory-budget-delete',
                    disabled: busy,
                    title: 'Delete this summary and show its passages again',
                    onClick: () => act(() => removeSummary(summary.id), 'The summary could not be deleted.'),
                }),
            );
            item.append(head, h('p', 'sbstory-budget-summary-text', summary.text, { 'data-i18n-ignore': true }), actions);
            return item;
        }));
        list.hidden = summaries.length === 0;
        merge.hidden = summaries.length < 2;
        merge.disabled = busy || selected.size < 2;
    }

    function draw() {
        const budget = getContextBudget();
        mode.value = budget.mode;
        mode.disabled = busy;
        limit.hidden = budget.mode === 'all';
        if (budget.mode !== 'all') {
            const range = BUDGET_LIMITS[budget.mode];
            limit.min = String(range.min);
            limit.max = String(range.max);
            if (globalThis.document?.activeElement !== limit) limit.value = String(budget.limit);
        }
        auto.checked = budget.autoCompactChapters;
        auto.disabled = busy || budget.mode === 'all';
        const usage = contextUsage(budget);
        usageLine.textContent = usageLabel(usage);
        usageLine.dataset.over = String(usage.over);
        drawChapters();
        drawSummaries();
    }

    const stopListener = api.onStudioRequest?.((entry) => {
        if (entry.phase === 'end' && !disposed) draw();
    }) ?? (() => {});

    draw();
    return () => {
        disposed = true;
        stopListener();
        root.remove();
    };
}
