/**
 * Debug trace: what each Studio request actually sent.
 *
 * Every Continue, beat, Prewriter, Librarian, Selection and directions request leaves one entry:
 * who answered it, the prompt (cut to a preview), the lore that activated, what Mewmory recalled,
 * the reasoning and how long it took. Entries live in memory only, the last 20 per chat, and are
 * gone after a reload.
 */
import { recallPromiseCount } from '../../../../mewmory/in-chat.js';
import * as api from './api.js';
import { button, h } from './dom.js';
import { estimateTokens } from './core.js';
import { renderPromptBlocksPanel } from './prompt-blocks.js';

export const TRACE_SIZE = 20;
export const PROMPT_PREVIEW_CHARS = 6000;
export const REASONING_PREVIEW_CHARS = 3000;
export const MAX_LORE_ENTRIES = 40;
export const TRACE_KINDS = Object.freeze(['continue', 'beat', 'prewriter', 'refine', 'selection', 'librarian', 'directions']);
export const TRACE_KIND_LABELS = Object.freeze({
    continue: 'Continue',
    beat: 'Scene beat',
    prewriter: 'Prewriter',
    refine: 'Refine',
    selection: 'Selection',
    librarian: 'Librarian',
    directions: 'Directions',
});

/** A fixed-size list that drops its oldest entry when full. */
export class RingBuffer {
    constructor(size = TRACE_SIZE) {
        this.size = Math.max(1, Math.floor(size));
        this.items = [];
    }

    push(item) {
        this.items.push(item);
        if (this.items.length > this.size) this.items.splice(0, this.items.length - this.size);
        return item;
    }

    toArray() {
        return [...this.items];
    }

    clear() {
        this.items = [];
    }

    get length() {
        return this.items.length;
    }
}

const traces = new Map();
const lastLore = new Map();
const lastLoreAt = new Map();
const changeListeners = new Set();

function bounded(value, max) {
    const text = String(value ?? '');
    return text.length > max ? `${text.slice(0, max)}\n[\u2026 ${text.length - max} more characters]` : text;
}

function currentChatKey() {
    try {
        return api.chatKey?.() || 'none';
    } catch {
        return 'none';
    }
}

function notify() {
    for (const listener of changeListeners) {
        try {
            listener();
        } catch (error) {
            console.warn('[Story Mode] Debug trace listener failed', error);
        }
    }
}

export function onTraceChange(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

/** A short, display-safe copy of one activated World Info entry. */
export function loreEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const keys = (Array.isArray(raw.key) ? raw.key : (Array.isArray(raw.keys) ? raw.keys : []))
        .map((key) => String(key).slice(0, 60)).filter(Boolean).slice(0, 6);
    return {
        uid: raw.uid ?? null,
        world: String(raw.world ?? '').slice(0, 120),
        comment: String(raw.comment ?? raw.title ?? '').slice(0, 160),
        keys,
        constant: raw.constant === true,
    };
}

export function loreList(entries) {
    return (Array.isArray(entries) ? entries : []).map(loreEntry).filter(Boolean).slice(0, MAX_LORE_ENTRIES);
}

/** What Mewmory recalled for a reply, from the summary it stamps on the message. */
export function recallSnapshot(message) {
    const recall = message?.extra?.mewmoryRecall;
    if (!recall || typeof recall !== 'object') return null;
    const records = Array.isArray(recall.records) ? recall.records : [];
    return {
        memories: records.length,
        passages: Number.isSafeInteger(recall.passages) ? recall.passages : 0,
        promises: recallPromiseCount(recall),
    };
}

/** The reasoning Studio kept for a passage, newest first part last. */
export function reasoningText(message) {
    let list = [];
    try {
        list = api.getMessageReasonings?.(message) ?? [];
    } catch {
        list = [];
    }
    if (!list.length) list = Array.isArray(message?.extra?.story_mode?.reasonings) ? message.extra.story_mode.reasonings : [];
    const host = message?.extra?.reasoning;
    const parts = list.map((item) => String(item?.text ?? '').trim()).filter(Boolean);
    if (!parts.length && typeof host === 'string' && host.trim()) parts.push(host.trim());
    return bounded(parts.join('\n\n'), REASONING_PREVIEW_CHARS);
}

/** Formats a chat-completion prompt (role/content list) or plain text for the preview. */
export function promptText(prompt) {
    if (typeof prompt === 'string') return prompt;
    if (!Array.isArray(prompt)) return '';
    return prompt.map((message) => {
        const content = Array.isArray(message?.content)
            ? message.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
            : String(message?.content ?? '');
        return `[${message?.role ?? 'system'}] ${content}`;
    }).join('\n\n');
}

export function normalizeEntry(raw = {}) {
    const prompt = String(raw.prompt ?? '');
    const kind = TRACE_KINDS.includes(raw.kind) ? raw.kind : 'continue';
    const temperature = Number(raw.temperature);
    return {
        id: raw.id ?? `trace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Number.isFinite(raw.timestamp) ? raw.timestamp : Date.now(),
        kind,
        role: String(raw.role ?? ''),
        profile: String(raw.profile ?? raw.connectionProfileId ?? ''),
        preset: String(raw.preset ?? raw.presetName ?? ''),
        temperature: raw.temperature === null || raw.temperature === undefined || !Number.isFinite(temperature) ? null : temperature,
        promptPreview: bounded(prompt, PROMPT_PREVIEW_CHARS),
        tokenEstimate: Number.isFinite(raw.tokenEstimate) ? raw.tokenEstimate : estimateTokens(prompt),
        lore: loreList(raw.lore),
        dryRunLore: raw.dryRunLore ? loreList(raw.dryRunLore) : null,
        recall: raw.recall ?? null,
        reasoning: bounded(raw.reasoning ?? '', REASONING_PREVIEW_CHARS),
        elapsedMs: Number.isFinite(raw.elapsedMs) ? Math.max(0, Math.round(raw.elapsedMs)) : null,
        success: raw.success !== false,
        error: raw.error ? String(raw.error).slice(0, 400) : '',
    };
}

export function getTrace(chatKey = currentChatKey()) {
    return traces.get(chatKey)?.toArray() ?? [];
}

export function recordEntry(raw, chatKey = currentChatKey()) {
    let buffer = traces.get(chatKey);
    if (!buffer) {
        buffer = new RingBuffer(TRACE_SIZE);
        traces.set(chatKey, buffer);
    }
    const entry = buffer.push(normalizeEntry(raw));
    notify();
    return entry;
}

export function clearTrace(chatKey = currentChatKey()) {
    traces.delete(chatKey);
    notify();
}

/** The World Info entries that activated for the last generation in this chat. */
export function getLastActivatedLore(chatKey = currentChatKey()) {
    return [...(lastLore.get(chatKey) ?? [])];
}

/**
 * The last activation for the Codex trace: `{ entries, at }` once a send in this chat has been
 * scanned, or null before that, so the Codex keeps showing its estimate until a real send.
 */
export function lastActivation(chatKey = currentChatKey()) {
    if (!lastLore.has(chatKey)) return null;
    return { entries: getLastActivatedLore(chatKey), at: lastLoreAt.get(chatKey) ?? null };
}

/** A dry run of World Info, when the host offers one. Resolves to null otherwise. */
export async function simulateLore() {
    const simulate = api.ctx?.()?.simulateWorldInfo;
    if (typeof simulate !== 'function') return null;
    try {
        const result = await simulate();
        return loreList(Array.isArray(result) ? result : (result?.entries ?? result?.activated ?? []));
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------- host and Studio events

/** Host events seen while a Studio request runs, keyed by the request's start time. */
const pending = new Map();
let hostPrompt = '';
let hostLore = [];

export function onWorldInfoActivated(entries) {
    const list = loreList(entries);
    lastLore.set(currentChatKey(), list);
    lastLoreAt.set(currentChatKey(), Date.now());
    hostLore = list;
}

export function onPromptCombined(data) {
    if (data?.dryRun) return;
    const prompt = data?.prompt ?? data?.finalPrompt;
    if (typeof prompt === 'string' && prompt) hostPrompt = prompt;
}

export function onChatCompletionPromptReady(data) {
    if (data?.dryRun || !Array.isArray(data?.chat)) return;
    hostPrompt = promptText(data.chat);
}

function requestKey(entry) {
    return `${entry.chatKey ?? ''}:${entry.kind ?? ''}:${entry.startedAt ?? ''}`;
}

/** Turns Studio's start and end events into one trace entry. */
export function onStudioRequest(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const key = requestKey(entry);
    if (entry.phase === 'start') {
        hostPrompt = '';
        hostLore = [];
        pending.set(key, { startedAt: entry.startedAt ?? Date.now() });
        return null;
    }
    if (entry.phase !== 'end') return null;
    pending.delete(key);
    const message = Number.isInteger(entry.mesId) ? api.ctx?.()?.chat?.[entry.mesId] : null;
    const ownPrompt = typeof entry.prompt === 'string' && entry.prompt;
    const recorded = recordEntry({
        timestamp: entry.startedAt ?? Date.now(),
        kind: entry.kind,
        role: entry.role,
        profile: entry.connectionProfileId,
        preset: entry.presetName,
        temperature: entry.temperature,
        prompt: ownPrompt || hostPrompt || (entry.direction ? `Direction: ${entry.direction}` : ''),
        lore: ownPrompt ? [] : hostLore,
        recall: recallSnapshot(message),
        reasoning: message ? reasoningText(message) : '',
        elapsedMs: entry.elapsedMs,
        success: entry.success,
        error: entry.error?.message ?? entry.error ?? '',
    }, entry.chatKey || currentChatKey());
    hostPrompt = '';
    hostLore = [];
    return recorded;
}

let stopInstall = null;

/** Starts listening to the host and to Studio. Safe to call more than once. */
export function install() {
    if (stopInstall) return stopInstall;
    const context = api.ctx?.();
    const source = context?.eventSource;
    const types = context?.eventTypes ?? context?.event_types ?? {};
    const handlers = [
        [types.WORLD_INFO_ACTIVATED, onWorldInfoActivated],
        [types.GENERATE_AFTER_COMBINE_PROMPTS, onPromptCombined],
        [types.CHAT_COMPLETION_PROMPT_READY, onChatCompletionPromptReady],
    ].filter(([type]) => type);
    for (const [type, handler] of handlers) source?.on?.(type, handler);
    const stopStudio = api.onStudioRequest?.(onStudioRequest) ?? (() => {});
    stopInstall = () => {
        for (const [type, handler] of handlers) source?.removeListener?.(type, handler);
        stopStudio();
        stopInstall = null;
    };
    return stopInstall;
}

// ---------------------------------------------------------------- panels

function formatTime(timestamp) {
    try {
        return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
        return '';
    }
}

function detailRow(label, value) {
    const row = h('div', 'sbstory-debug-row');
    row.append(h('dt', 'sbstory-debug-label', label), h('dd', 'sbstory-debug-value', value, { 'data-i18n-ignore': true }));
    return row;
}

function loreNode(title, entries) {
    const box = h('div', 'sbstory-debug-lore');
    box.append(h('h5', 'sbstory-debug-heading', title));
    if (!entries.length) {
        box.append(h('p', 'sbstory-debug-empty', 'No lore activated.'));
        return box;
    }
    const list = h('ul', 'sbstory-debug-lore-list');
    list.append(...entries.map((entry) => h('li', 'sbstory-debug-lore-entry', [entry.comment || entry.keys.join(', ') || `Entry ${entry.uid ?? ''}`, entry.world].filter(Boolean).join(' \u00b7 '), { 'data-i18n-ignore': true })));
    box.append(list);
    return box;
}

function entryNode(entry) {
    const item = h('details', 'sbstory-debug-entry', '', { dataset: { kind: entry.kind, success: String(entry.success) } });
    const label = [
        TRACE_KIND_LABELS[entry.kind] ?? entry.kind,
        formatTime(entry.timestamp),
        entry.elapsedMs !== null ? `${(entry.elapsedMs / 1000).toFixed(1)} s` : '',
        entry.success ? '' : 'Failed',
    ].filter(Boolean).join(' \u00b7 ');
    item.append(h('summary', 'sbstory-debug-entry-head', label));
    const details = h('dl', 'sbstory-debug-details');
    details.append(
        detailRow('Role', entry.role || 'continuation'),
        detailRow('Connection', entry.profile || 'Active connection'),
        detailRow('Preset', entry.preset || 'Active preset'),
        detailRow('Temperature', entry.temperature === null ? 'Preset' : String(entry.temperature)),
        detailRow('Prompt size', `About ${entry.tokenEstimate.toLocaleString()} tokens`),
    );
    if (entry.recall) {
        details.append(detailRow('Mewmory', `${entry.recall.memories} memories, ${entry.recall.passages} passages`));
    }
    if (entry.error) details.append(detailRow('Error', entry.error));
    item.append(details, loreNode('Activated lore', entry.lore));
    if (entry.dryRunLore) item.append(loreNode('Lore check (dry run)', entry.dryRunLore));
    if (entry.reasoning) {
        item.append(h('h5', 'sbstory-debug-heading', 'Reasoning'), h('pre', 'sbstory-debug-pre', entry.reasoning, { 'data-i18n-ignore': true }));
    }
    item.append(h('h5', 'sbstory-debug-heading', 'Prompt'), h('pre', 'sbstory-debug-pre', entry.promptPreview || 'Not captured.', { 'data-i18n-ignore': true }));
    return item;
}

/** Renders the trace for the open chat, newest first. Returns a cleanup function. */
export function renderDebugInspector(container, hooks = {}) {
    if (!container) return () => {};
    const notifyToast = hooks.toast ?? api.toast;
    const root = h('div', 'sbstory-debug');
    const header = h('div', 'sbstory-debug-header');
    const note = h('p', 'sbstory-debug-note', 'The last 20 requests in this chat. The trace is cleared when the page reloads.');
    const check = button('Check lore now', {
        className: 'sbstory-debug-check',
        title: 'Run World Info without sending anything',
        onClick: async () => {
            const result = await simulateLore();
            if (!result) {
                notifyToast('info', 'This version cannot check lore without sending a request.');
                return;
            }
            recordEntry({ kind: 'continue', role: 'lore check', prompt: '', dryRunLore: result, elapsedMs: 0 });
        },
    });
    const clear = button('Clear trace', { className: 'sbstory-debug-clear', onClick: () => clearTrace() });
    header.append(note, check, clear);
    const list = h('div', 'sbstory-debug-list');
    root.append(header, list);
    container.replaceChildren(root);

    function draw() {
        const entries = getTrace().reverse();
        clear.disabled = entries.length === 0;
        list.replaceChildren(...(entries.length
            ? entries.map(entryNode)
            : [h('p', 'sbstory-debug-empty', 'Nothing yet. Continue the story or use a Studio tool to see what was sent.')]));
    }

    const stop = onTraceChange(draw);
    draw();
    return () => {
        stop();
        root.remove();
    };
}

export const PROMPTS_DEBUG_TABS = Object.freeze([
    Object.freeze({ id: 'prompts', label: 'Prompt Blocks', render: renderPromptBlocksPanel }),
    Object.freeze({ id: 'debug', label: 'Debug Trace', render: renderDebugInspector }),
]);

/** The Prompts & Debug inspector tab: Prompt Blocks and Debug Trace sub-tabs. */
export function renderPromptsDebugTab(container, hooks = {}) {
    if (!container) return () => {};
    let current = PROMPTS_DEBUG_TABS.some((tab) => tab.id === hooks.tab) ? hooks.tab : 'prompts';
    let cleanup = () => {};
    const root = h('div', 'sbstory-prompts-debug');
    // menu_button buttons lose any role we set (a11y.js rewrites it), so this is a pressed-button group.
    const tabs = h('div', 'sbstory-prompts-debug-tabs', '', { role: 'group', 'aria-label': 'Prompts and debug' });
    const panel = h('div', 'sbstory-prompts-debug-panel', '', { role: 'region', 'aria-label': 'Prompts and debug' });
    const buttons = PROMPTS_DEBUG_TABS.map((tab) => button(tab.label, {
        className: 'sbstory-prompts-debug-tab',
        attrs: { 'data-sbstory-subtab': tab.id },
        onClick: () => show(tab.id),
    }));
    tabs.append(...buttons);
    root.append(tabs, panel);
    container.replaceChildren(root);

    function show(id) {
        current = id;
        cleanup();
        buttons.forEach((node, index) => {
            const selected = PROMPTS_DEBUG_TABS[index].id === id;
            node.setAttribute('aria-pressed', String(selected));
        });
        const tab = PROMPTS_DEBUG_TABS.find((item) => item.id === id);
        cleanup = tab.render(panel, hooks) ?? (() => {});
    }

    show(current);
    return Object.assign(() => {
        cleanup();
        root.remove();
    }, { show, get tab() { return current; } });
}
