/**
 * The Librarian: a consistency check that reads new passages against the story's lore and
 * reports contradictions, lore suggestions and a timeline of events.
 *
 * Send-lock safety: the check never runs inside a generation listener. A finished reply only
 * schedules a deferred check, and that check waits until the host is idle and aborts as soon
 * as a new generation starts.
 *
 * The module has no static host imports, so its rules load under Node for tests. Host
 * modules are reached through `deps` or loaded lazily at the point of use.
 */
import { diffStats, diffWords } from './diff.js';
import { captureSource, sourceIsCurrent } from './state-contract.js';
import { createScopedSlice } from './scoped-slice.js';
import { captureRoleRoute } from './routing.js';
import { textRevision } from './core.js';
import { styleUrl } from './dom.js';
import { CAST_MARK } from './cast-model.js';

export { STATE_GET_URL, STATE_SAVE_URL, fetchStudioState, saveStudioState, stateLocator as stateIdentity } from './state-contract.js';
export const ROLE_LIBRARIAN = 'librarian';
export const LIBRARIAN_PANEL = 'librarian';
export const LIBRARIAN_TABS = Object.freeze([
    Object.freeze({ id: 'continuity', label: 'Continuity' }),
    Object.freeze({ id: 'memory', label: 'Memory' }),
    Object.freeze({ id: 'timeline', label: 'Timeline' }),
]);
export const LIBRARIAN_LIMITS = Object.freeze({
    contradictions: 60,
    suggestions: 60,
    timeline: 200,
    activity: 12,
    passages: 8,
    passageChars: 6000,
    promptChars: 48000,
    loreEntries: 40,
    loreChars: 1200,
    text: 2000,
    excerpt: 400,
    keywords: 12,
});
export const CONTRADICTION_STATUSES = Object.freeze(['open', 'fixed', 'dismissed']);
export const SUGGESTION_STATUSES = Object.freeze(['pending', 'applied', 'dismissed']);
export const SUGGESTION_TARGETS = Object.freeze(['world-info', 'mewmory']);
const DEFAULT_DELAY_MS = 4000;
const IDLE_RETRY_MS = 1500;
const IDLE_RETRIES = 40;
const MAX_TOKENS = 1600;

// ---------------------------------------------------------------- pure helpers

function clean(value, max = LIBRARIAN_LIMITS.text) {
    return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, max);
}

function intOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
}

function fold(value) {
    return clean(value, 400).toLowerCase().replace(/\s+/gu, ' ');
}

function stamp(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}

let idCounter = 0;
export function librarianId(prefix, seed = '') {
    idCounter = (idCounter + 1) % 1e6;
    const tail = seed ? fold(seed).replace(/[^a-z0-9]+/gu, '-').slice(0, 24) : '';
    return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}${tail ? `-${tail}` : ''}`;
}

function keywordList(value) {
    const list = Array.isArray(value) ? value : String(value ?? '').split(',');
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const key = clean(item, 80);
        if (!key || seen.has(key.toLowerCase())) continue;
        seen.add(key.toLowerCase());
        out.push(key);
        if (out.length >= LIBRARIAN_LIMITS.keywords) break;
    }
    return out;
}

export function normaliseContradiction(item, now = Date.now()) {
    if (!item || typeof item !== 'object') return null;
    const description = clean(item.description ?? item.issue ?? item.problem);
    if (!description) return null;
    return {
        ...(Array.isArray(item.sourceMesIds) ? { sourceMesIds: item.sourceMesIds.filter(Number.isInteger).slice(0, LIBRARIAN_LIMITS.passages) } : {}),
        id: clean(item.id, 120) || librarianId('c', description),
        mesId: intOrNull(item.mesId ?? item.passage ?? item.mes_id),
        excerpt: clean(item.excerpt ?? item.quote, LIBRARIAN_LIMITS.excerpt),
        description,
        suggestedFix: clean(item.suggestedFix ?? item.fix ?? item.suggestion),
        status: CONTRADICTION_STATUSES.includes(item.status) ? item.status : 'open',
        createdAt: stamp(item.createdAt, now),
    };
}

export function normaliseSuggestion(item, now = Date.now()) {
    if (!item || typeof item !== 'object') return null;
    const name = clean(item.name ?? item.title, 120);
    const content = clean(item.content ?? item.text, LIBRARIAN_LIMITS.text);
    if (!name || !content) return null;
    const target = SUGGESTION_TARGETS.includes(item.target) ? item.target : /mew|memory/iu.test(String(item.target ?? '')) ? 'mewmory' : 'world-info';
    return {
        ...(Array.isArray(item.sourceMesIds) ? { sourceMesIds: item.sourceMesIds.filter(Number.isInteger).slice(0, LIBRARIAN_LIMITS.passages) } : {}),
        id: clean(item.id, 120) || librarianId('s', name),
        target,
        name,
        keywords: keywordList(item.keywords ?? item.keys ?? [name]),
        content,
        previousContent: item.previousContent == null ? null : String(item.previousContent).slice(0, LIBRARIAN_LIMITS.text * 2),
        reason: clean(item.reason, 400),
        world: clean(item.world, 200),
        uid: item.uid ?? null,
        mesId: intOrNull(item.mesId),
        status: SUGGESTION_STATUSES.includes(item.status) ? item.status : 'pending',
        createdAt: stamp(item.createdAt, now),
    };
}

export function normaliseTimelineEvent(item, index = 0) {
    if (!item || typeof item !== 'object') return null;
    const event = clean(item.event ?? item.description ?? item.text, 400);
    if (!event) return null;
    return {
        ...(Array.isArray(item.sourceMesIds) ? { sourceMesIds: item.sourceMesIds.filter(Number.isInteger).slice(0, LIBRARIAN_LIMITS.passages) } : {}),
        id: clean(item.id, 120) || librarianId('t', event),
        mesId: intOrNull(item.mesId ?? item.passage),
        when: clean(item.when ?? item.time, 120),
        event,
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : index,
    };
}

function normaliseActivity(item) {
    if (!item || typeof item !== 'object') return null;
    return {
        at: stamp(item.at, Date.now()),
        mesId: intOrNull(item.mesId),
        passages: Math.max(0, Math.trunc(Number(item.passages) || 0)),
        contradictions: Math.max(0, Math.trunc(Number(item.contradictions) || 0)),
        suggestions: Math.max(0, Math.trunc(Number(item.suggestions) || 0)),
        events: Math.max(0, Math.trunc(Number(item.events) || 0)),
        durationMs: Math.max(0, Math.trunc(Number(item.durationMs) || 0)),
        error: clean(item.error, 200),
    };
}

export function emptyLibrarianState() {
    return { version: 1, contradictions: [], suggestions: [], timelineEvents: [], activity: [], passageRevisions: {}, lastAnalyzedMesId: null };
}

function keepNewest(list, limit, isLive) {
    if (list.length <= limit) return list;
    const live = list.filter(isLive);
    const rest = list.filter((item) => !isLive(item));
    const room = Math.max(0, limit - live.length);
    return [...live.slice(-limit), ...rest.slice(-room)].sort((a, b) => a.createdAt - b.createdAt).slice(-limit);
}

function sortTimeline(events) {
    return [...events].sort((a, b) => (a.mesId ?? Infinity) - (b.mesId ?? Infinity) || a.order - b.order);
}

/** A clean, bounded Librarian state from whatever the server or an old version stored. */
export function normaliseLibrarianState(value) {
    const source = value && typeof value === 'object' ? value : {};
    const list = (items, fn) => (Array.isArray(items) ? items : []).map(fn).filter(Boolean);
    return {
        version: 1,
        ...(typeof source.rollingSummary === 'string' ? { rollingSummary: source.rollingSummary } : {}),
        ...(typeof source.lastAnalyzedRev === 'string' || Number.isFinite(source.lastAnalyzedRev) ? { lastAnalyzedRev: source.lastAnalyzedRev } : {}),
        ...(source.structuredState && typeof source.structuredState === 'object' && !Array.isArray(source.structuredState)
            ? { structuredState: structuredClone(source.structuredState) } : {}),
        ...(Array.isArray(source.activityLog) ? { activityLog: structuredClone(source.activityLog) } : {}),
        contradictions: keepNewest(list(source.contradictions, (item) => normaliseContradiction(item)), LIBRARIAN_LIMITS.contradictions, (item) => item.status === 'open'),
        suggestions: keepNewest(list(source.suggestions, (item) => normaliseSuggestion(item)), LIBRARIAN_LIMITS.suggestions, (item) => item.status === 'pending'),
        timelineEvents: sortTimeline(list(source.timelineEvents, normaliseTimelineEvent)).slice(-LIBRARIAN_LIMITS.timeline),
        activity: list(source.activity, normaliseActivity).slice(-LIBRARIAN_LIMITS.activity),
        passageRevisions: Object.fromEntries(Object.entries(source.passageRevisions ?? {}).filter(([key, value]) => /^(0|[1-9]\d*)$/u.test(key) && typeof value === 'string')),
        lastAnalyzedMesId: intOrNull(source.lastAnalyzedMesId),
    };
}

/** The integer badge counts Story Studio shows on the Librarian tab. */
export function librarianCounts(state) {
    return {
        openContradictions: (state?.contradictions ?? []).filter((item) => item.status === 'open').length,
        pendingSuggestions: (state?.suggestions ?? []).filter((item) => item.status === 'pending').length,
    };
}

/** The passages a check reads: those after the last analysed one, or the latest few for a manual check. */
export function passagesToAnalyse(passages, { after = null, revisions = null, limit = LIBRARIAN_LIMITS.passages, all = false } = {}) {
    const list = (Array.isArray(passages) ? passages : [])
        .map((item) => ({ mesId: intOrNull(item?.mesId), text: String(item?.text ?? '') }))
        .filter((item) => item.mesId !== null && item.text.trim());
    const fresh = revisions && !all ? list.filter(item => revisions[item.mesId] !== textRevision(item.text))
        : all || after === null ? list : list.filter(item => item.mesId > after);
    return fresh.slice(-limit);
}

export const LIBRARIAN_SYSTEM = [
    'You are the Librarian for a novel in progress. Read the new passages against the established lore and memory.',
    'Report contradictions with the lore, earlier passages or the timeline, each with the passage number, a short exact excerpt, a plain-language description and a suggested fix.',
    'Suggest lore updates for characters, places and facts the passages establish: target "world-info" for lorebook entries, "mewmory" for things the story should remember. When updating an existing entry, give its full new content.',
    'List the story events in the order they happen, with the passage number and in-story time when known.',
    'Reply with one JSON object: {"contradictions":[{"mesId":0,"excerpt":"","description":"","suggestedFix":""}],"suggestions":[{"target":"world-info","name":"","keywords":[""],"content":"","reason":""}],"timeline":[{"mesId":0,"when":"","event":""}]}.',
].join(' ');

/** The Librarian request: system rules plus the passages, lore and open items to read. */
export function buildLibrarianPrompt({ passages = [], lore = [], memory = '', summaries = '', state = null } = {}) {
    const parts = [];
    // An entry that is switched off stays out of every request, the Librarian's too.
    const loreRows = (Array.isArray(lore) ? lore : []).filter((entry) => entry?.disable !== true).slice(0, LIBRARIAN_LIMITS.loreEntries)
        .map((entry) => {
            const keys = Array.isArray(entry?.key) ? entry.key.join(', ') : '';
            const title = clean(entry?.comment || entry?.displayName || entry?.key?.[0] || 'Entry', 120);
            return `- ${title}${keys ? ` (keys: ${keys})` : ''}: ${clean(entry?.content, LIBRARIAN_LIMITS.loreChars)}`;
        });
    if (loreRows.length) parts.push('[Lore]', ...loreRows, '');
    if (clean(memory)) parts.push('[Memory]', clean(memory, 6000), '');
    if (clean(summaries)) parts.push('[Earlier chapters]', clean(summaries, 6000), '');
    const open = (state?.contradictions ?? []).filter((item) => item.status === 'open').slice(-10);
    if (open.length) parts.push('[Already reported, do not repeat]', ...open.map((item) => `- #${item.mesId ?? '?'}: ${item.description}`), '');
    parts.push('[New passages]');
    for (const passage of passages) parts.push(`Passage #${passage.mesId}:`, clean(passage.text, LIBRARIAN_LIMITS.passageChars), '');
    let user = parts.join('\n').trim();
    if (user.length > LIBRARIAN_LIMITS.promptChars) user = user.slice(user.length - LIBRARIAN_LIMITS.promptChars);
    return { system: LIBRARIAN_SYSTEM, user };
}

function jsonBlock(text) {
    const source = String(text ?? '');
    const fence = source.match(/```(?:json)?\s*\n([\s\S]*?)\n```/u);
    const body = fence ? fence[1] : source;
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(body.slice(start, end + 1));
    } catch {
        return null;
    }
}

/** The contradictions, suggestions and timeline from a model reply. Throws when the reply holds no JSON. */
export function parseLibrarianReply(text, now = Date.now()) {
    const data = jsonBlock(text);
    if (!data || typeof data !== 'object') throw new Error('The Librarian reply was not readable. Try the check again.');
    const list = (value) => (Array.isArray(value) ? value : []);
    return {
        contradictions: list(data.contradictions).map((item) => normaliseContradiction(item, now)).filter(Boolean),
        suggestions: list(data.suggestions ?? data.lore).map((item) => normaliseSuggestion(item, now)).filter(Boolean),
        timelineEvents: list(data.timeline ?? data.timelineEvents ?? data.events).map(normaliseTimelineEvent).filter(Boolean),
    };
}

/** The lorebook entry a suggestion updates, matched on its name or keywords. */
export function matchLoreEntry(suggestion, lore) {
    const names = new Set([suggestion?.name, ...(suggestion?.keywords ?? [])].map(fold).filter(Boolean));
    return (Array.isArray(lore) ? lore : []).find((entry) => entry && [entry.comment, entry.displayName, ...(Array.isArray(entry.key) ? entry.key : [])]
        .some((name) => names.has(fold(name)))) ?? null;
}

/**
 * A new state with one analysis folded in: duplicates dropped, world-info suggestions tied to
 * the entry they update (with its current content for the diff), and one activity row added.
 */
export function mergeAnalysis(state, analysis, { lore = [], mesId = null, passages = 0, durationMs = 0, now = Date.now() } = {}) {
    const base = normaliseLibrarianState(state);
    const seenContradictions = new Set(base.contradictions.map((item) => `${item.mesId}\u0000${fold(item.description)}`));
    const contradictions = [...base.contradictions];
    let addedContradictions = 0;
    for (const item of analysis?.contradictions ?? []) {
        const key = `${item.mesId}\u0000${fold(item.description)}`;
        if (seenContradictions.has(key)) continue;
        seenContradictions.add(key);
        contradictions.push({ ...item, status: 'open', createdAt: now });
        addedContradictions++;
    }
    const suggestions = [...base.suggestions];
    let addedSuggestions = 0;
    for (const item of analysis?.suggestions ?? []) {
        const duplicate = suggestions.findIndex((existing) => existing.status === 'pending' && existing.target === item.target && fold(existing.name) === fold(item.name));
        const next = { ...item, world: '', uid: null, previousContent: null, status: 'pending', createdAt: now };
        if (item.target === 'world-info') {
            const entry = matchLoreEntry(item, lore);
            if (entry) {
                next.world = String(entry.world ?? '');
                next.uid = entry.uid ?? null;
                next.previousContent = String(entry.content ?? '');
                next.keywords = keywordList([...(Array.isArray(entry.key) ? entry.key : []), ...item.keywords]);
            } else {
                next.previousContent = null;
            }
            if (next.previousContent !== null && next.previousContent.trim() === next.content.trim()) continue;
        }
        if (duplicate >= 0) suggestions[duplicate] = { ...next, id: suggestions[duplicate].id };
        else {
            suggestions.push(next);
            addedSuggestions++;
        }
    }
    const seenEvents = new Set(base.timelineEvents.map((item) => `${item.mesId}\u0000${fold(item.event)}`));
    const timelineEvents = [...base.timelineEvents];
    let addedEvents = 0;
    for (const item of analysis?.timelineEvents ?? []) {
        const key = `${item.mesId}\u0000${fold(item.event)}`;
        if (seenEvents.has(key)) continue;
        seenEvents.add(key);
        timelineEvents.push({ ...item, order: timelineEvents.length });
        addedEvents++;
    }
    return normaliseLibrarianState({
        ...base,
        contradictions,
        suggestions,
        timelineEvents,
        lastAnalyzedMesId: Math.max(base.lastAnalyzedMesId ?? -1, intOrNull(mesId) ?? -1) >= 0 ? Math.max(base.lastAnalyzedMesId ?? -1, intOrNull(mesId) ?? -1) : null,
        activity: [...base.activity, { at: now, mesId, passages, contradictions: addedContradictions, suggestions: addedSuggestions, events: addedEvents, durationMs }],
    });
}

/** A new state with one contradiction or suggestion set to `status`. */
export function setItemStatus(state, kind, id, status) {
    const base = normaliseLibrarianState(state);
    const field = kind === 'suggestion' ? 'suggestions' : 'contradictions';
    const allowed = kind === 'suggestion' ? SUGGESTION_STATUSES : CONTRADICTION_STATUSES;
    if (!allowed.includes(status)) return base;
    return { ...base, [field]: base[field].map((item) => (item.id === id ? { ...item, status } : item)) };
}

/** Word-level diff rows for a suggestion's preview: what the entry says now against the proposal. */
export function suggestionDiff(suggestion) {
    const before = String(suggestion?.previousContent ?? '');
    const after = String(suggestion?.content ?? '');
    const segments = diffWords(before, after);
    return { segments, stats: diffStats(segments), isNew: suggestion?.previousContent == null };
}

/** A Mewmory entity record built from a suggestion, ready for `record/save`. */
export function mewmoryRecordFromSuggestion(suggestion) {
    const slug = fold(suggestion?.name).replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60) || 'entity';
    return {
        id: `entity:${slug}`,
        kind: 'entity',
        entityId: slug,
        name: clean(suggestion?.name, 200),
        aliases: keywordList(suggestion?.keywords).filter((key) => fold(key) !== fold(suggestion?.name)).slice(0, 20),
        text: clean(suggestion?.content, 32000),
        significance: 'low',
        refs: [],
    };
}

/** True when nothing is generating: the body flag is clear and the host reports no busy send. */
export function hostIsIdle({ doc = globalThis.document, isBusy = null } = {}) {
    if (doc?.body?.dataset?.generating === 'true') return false;
    try {
        if (typeof isBusy === 'function' && isBusy()) return false;
    } catch {
        return false;
    }
    return true;
}

/**
 * A deferred, abortable check. `schedule()` returns at once (never await it inside a
 * generation listener); the check runs after `delayMs`, waits while the host is busy, and
 * `abort()` cancels both the wait and a running request through its `AbortSignal`.
 */
export function createLibrarianScheduler({ run, isIdle = () => hostIsIdle(), delayMs = DEFAULT_DELAY_MS, retryMs = IDLE_RETRY_MS, retries = IDLE_RETRIES, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), onError = null } = {}) {
    let controller = null;
    let timer = null;
    let running = null;
    function clear() {
        if (timer !== null) clearTimer(timer);
        timer = null;
    }
    function abort() {
        clear();
        controller?.abort();
        controller = null;
    }
    function tick(own, left) {
        timer = null;
        if (own.signal.aborted || controller !== own) return;
        if (!isIdle()) {
            if (left <= 0) {
                controller = null;
                return;
            }
            timer = setTimer(() => tick(own, left - 1), retryMs);
            return;
        }
        running = Promise.resolve()
            .then(() => run({ signal: own.signal }))
            .catch((error) => {
                if (!own.signal.aborted) onError?.(error);
            })
            .finally(() => {
                if (controller === own) controller = null;
                running = null;
            });
    }
    function schedule() {
        abort();
        const own = new AbortController();
        controller = own;
        timer = setTimer(() => tick(own, retries), delayMs);
    }
    return {
        schedule,
        abort,
        get pending() {
            return controller !== null;
        },
        get running() {
            return running;
        },
    };
}

function replyText(raw) {
    if (typeof raw === 'string') return raw;
    return String(raw?.content ?? raw?.text ?? raw?.message?.content ?? '');
}

/**
 * One request for a Story Studio role: through the role's saved connection profile with
 * `ConnectionManagerRequestService` (its temperature applied), or the current connection
 * through `generateRaw` with the reasoning budget preserved.
 */
export async function sendRoleRequest({ guard = () => true, context, getContext = () => context, role, system, user = '', messages = null, maxTokens = MAX_TOKENS, signal, binding = null, temperature = null, loadService = null }) {
    const checkSource = () => {
        if (signal?.aborted || !guard()) throw new Error('The open story changed. Try again.');
    };
    const ready = getContext()?.extensionSettings ? captureRoleRoute(getContext, binding ?? {}, checkSource) : checkSource;
    ready();
    const profileId = binding?.connectionProfileId || '';
    const wanted = temperature ?? binding?.temperature ?? null;
    const heat = wanted === null || wanted === '' ? NaN : Number(wanted);
    const overridePayload = Number.isFinite(heat) ? { temperature: heat } : {};
    const turns = Array.isArray(messages) && messages.length
        ? messages.map(item => ({ role: item.role === 'assistant' ? 'assistant' : 'user', content: String(item.content ?? '') }))
        : [{ role: 'user', content: user }];
    if (profileId) {
        let service = context?.ConnectionManagerRequestService ?? null;
        if (!service && loadService) service = await loadService();
        ready();
        if (service?.sendRequest) {
            try {
                const raw = await service.sendRequest(profileId, [{ role: 'system', content: system }, ...turns], maxTokens,
                    { signal, extractData: true, includePreset: true, presetName: binding?.presetName || undefined, validateStoryRoute: ready }, overridePayload);
                return replyText(raw);
            } catch (error) {
                if (signal?.aborted) throw error;
                const message = String(error?.message ?? error);
                if (/^Profile not found/iu.test(message)) throw new Error(`The connection profile saved for the ${role} role is gone. Pick another in Meownuscript settings.`);
                throw error;
            }
        }
        throw new Error('Enable Connection Manager or choose another connection for this role.');
    }
    if (binding?.presetName) throw new Error('Choose a saved connection for this preset.');
    ready();
    if (typeof context?.generateRaw !== 'function') throw new Error('No connection is ready for this request.');
    const prompt = turns.length === 1 ? turns[0].content : turns.map(item => `${item.role === 'assistant' ? '[Reply]' : '[Message]'}\n${item.content}`).join('\n\n');
    return replyText(await context.generateRaw({ systemPrompt: system, prompt, responseLength: maxTokens, signal, preserveReasoningBudget: true, temperature: Number.isFinite(heat) ? heat : null }));
}

/** Writes the badge counts to `chat_metadata.story_mode.counts`. True when they changed. */
export function syncCountsToMetadata(metadata, counts) {
    if (!metadata || typeof metadata !== 'object') return false;
    const next = { openContradictions: Math.trunc(counts?.openContradictions) || 0, pendingSuggestions: Math.trunc(counts?.pendingSuggestions) || 0 };
    // Missing counts read as none, so opening a chat the Librarian never checked writes nothing.
    const previous = metadata.story_mode?.counts ?? { openContradictions: 0, pendingSuggestions: 0 };
    if (previous.openContradictions === next.openContradictions && previous.pendingSuggestions === next.pendingSuggestions) return false;
    const story = metadata.story_mode && typeof metadata.story_mode === 'object' ? metadata.story_mode : (metadata.story_mode = {});
    story.counts = { ...previous, ...next };
    return true;
}

/**
 * Applies a world-info suggestion to its book: the entry it updates, or a new entry. The
 * entry must still hold the content the suggestion was based on, and the save is
 * revision-guarded.
 */
export async function applyLoreSuggestion(suggestion, { worldInfo, book = '', lore = [], guard = () => {} } = {}) {
    const { loadWorldInfo, saveWorldInfo, createWorldInfoEntry } = worldInfo;
    guard();
    const match = matchLoreEntry(suggestion, lore);
    if (match?.[CAST_MARK]) throw new Error(`${suggestion.name} is in the Cast. Open them there and add this yourself.`);
    if (suggestion.uid != null || suggestion.previousContent != null) {
        if (!match || !suggestion.world || match.world !== suggestion.world || String(match.uid) !== String(suggestion.uid)
            || suggestion.previousContent !== String(match.content ?? '')) {
            throw new Error('That entry changed after the Librarian read it. Run the check again.');
        }
    } else if (match) {
        throw new Error('A matching entry appeared. Run the check again.');
    }
    const target = String(match?.world || book || '').trim();
    if (!target) throw new Error('Choose a lorebook for this chat in the Codex first.');
    const data = await loadWorldInfo(target);
    guard();
    if (!data?.entries) throw new Error('The lorebook did not open.');
    let entry = match ? data.entries[match.uid] : null;
    if (match && (!entry || String(entry.content ?? '') !== suggestion.previousContent || !matchLoreEntry(suggestion, [entry]))) {
        throw new Error('That entry changed after the Librarian read it. Run the check again.');
    }
    if (!entry) {
        entry = createWorldInfoEntry(target, data);
        if (!entry) throw new Error('The entry could not be added.');
        Object.assign(entry, { comment: suggestion.name, keysecondary: [], constant: false, disable: false });
    }
    entry.key = keywordList([...(Array.isArray(entry.key) ? entry.key : []), ...suggestion.keywords]);
    entry.content = suggestion.content;
    if (await saveWorldInfo(target, data, true) === null) throw new Error('The book revision changed. Reload the Codex and try again.');
    return { world: target, uid: entry.uid };
}

// ---------------------------------------------------------------- the panel

function el(doc, tag, className = '', text = '', attrs = {}) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    for (const [name, value] of Object.entries(attrs)) {
        if (value === false || value === null || value === undefined) continue;
        node.setAttribute(name, value === true ? '' : String(value));
    }
    return node;
}

function actionButton(doc, label, className, onClick, attrs = {}) {
    const node = el(doc, 'button', `menu_button sbstory-librarian-button ${className}`.trim(), label, { type: 'button', ...attrs });
    if (onClick) node.addEventListener('click', onClick);
    return node;
}

function timeLabel(at) {
    try {
        return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
        return '';
    }
}

function passageLabel(mesId) {
    return mesId === null || mesId === undefined ? 'Passage' : `Passage #${mesId}`;
}

/**
 * The Librarian controller. Hooks (all optional):
 * - `getContext()`, `document`, `fetch`, `getRequestHeaders()`, `getStateIdentity()`
 * - `getSettings()`, `updateSettings(patch)` for `librarianAutoRun` / `librarianAutoApplyLore` (both default off)
 * - `requireConnection(role, { ask })` rejects when the writer has not agreed to the connection
 * - `getRoleBinding(role)`, `getRoleTemperature(role)`, `loadConnectionService()`
 * - `isBusy()`, `getPassages()`, `getLoreEntries()`, `getMemoryText()`, `getSummariesBefore(mesId)`, `getTargetBook()`
 * - `loadWorldInfo()` (resolves to `{ loadWorldInfo, saveWorldInfo, createWorldInfoEntry }`), `saveToMewmory(record)`
 * - `onFixPassage(mesId, suggestedFix)`, `onJumpToPassage(mesId)`, `renderMemory(container)`, `getChapterSummaries()`
 * - `onCountsChanged(counts)`, `onLoreChanged()`, `toast(kind, text)`
 */
export function createLibrarian(deps = {}) {
    const self = {
        state: emptyLibrarianState(),
        tab: 'continuity',
        busy: false,
        error: '',
        notice: '',
        loadedFor: '',
        container: null,
        controller: null,
        localSettings: { librarianAutoRun: false, librarianAutoApplyLore: false },
    };
    const doc = () => deps.document ?? globalThis.document;
    const context = () => {
        try {
            return deps.getContext?.() ?? globalThis.SillyTavern?.getContext?.() ?? null;
        } catch {
            return null;
        }
    };
    const settings = () => ({ ...self.localSettings, ...(deps.getSettings?.() ?? {}) });
    function setSetting(name, value) {
        self.localSettings[name] = value === true;
        deps.updateSettings?.({ [name]: value === true });
    }
    async function headers() {
        if (deps.getRequestHeaders) return deps.getRequestHeaders();
        const ctx = context();
        if (typeof ctx?.getRequestHeaders === 'function') return ctx.getRequestHeaders();
        return { 'Content-Type': 'application/json' };
    }
    const isActive = () => deps.isStoryActive?.() !== false;
    const store = createScopedSlice('librarian', { getContext: context, getHeaders: headers, fetchImpl: deps.fetch, isActive });
    let record = null;
    let loading = null;
    const writable = () => store.valid(record) && record.revision && !record.blocked;
    function toast(kind, text) {
        if (deps.toast) return deps.toast(kind, text);
        globalThis.toastr?.[kind]?.(text);
    }

    function publishCounts() {
        const counts = librarianCounts(self.state);
        const ctx = context();
        if (syncCountsToMetadata(ctx?.chatMetadata, counts)) ctx?.saveMetadataDebounced?.();
        deps.onCountsChanged?.(counts);
        return counts;
    }

    async function persist(own = record) {
        try {
            await store.write(own, self.state);
            if (store.valid(own)) publishCounts();
            return true;
        } catch (error) {
            if (store.valid(own)) {
                self.error = `The Librarian could not save. Copy your changes before refreshing. ${error.message}`;
                render();
            }
            return false;
        }
    }

    function reset() {
        stopCheck();
        self.busy = false;
        self.state = emptyLibrarianState();
        self.error = '';
        self.notice = '';
        store.reset();
        record = null;
        loading = null;
    }

    function load({ force = false } = {}) {
        if (force || !store.valid(record)) reset();
        if (!isActive() || loading) return loading;
        const own = record = store.slot();
        own.source.signal.addEventListener('abort', () => { if (record === own) reset(); }, { once: true });
        loading = (async () => {
            try {
                const stored = await store.read(own);
                if (!store.valid(own)) return;
                self.state = normaliseLibrarianState(stored);
                publishCounts();
            } catch (error) {
                if (!store.valid(own)) return;
                own.blocked = true;
                self.error = `The Librarian could not load. ${error.message}`;
            }
            render();
            return self.state;
        })();
        return loading;
    }

    function readPassages() {
        if (deps.getPassages) return deps.getPassages();
        const chat = context()?.chat;
        return (Array.isArray(chat) ? chat : []).map((message, mesId) => ({ mesId, text: message && !message.is_system ? String(message.mes ?? '') : '' }));
    }

    async function check({ signal, all = false, background = false } = {}) {
        if (!isActive()) return null;
        const pending = load();
        const slot = record;
        await pending;
        if (self.busy || !store.valid(slot) || !slot.revision || slot.blocked) return null;
        const isBusy = deps.isBusy ?? null;
        if (!hostIsIdle({ doc: doc(), isBusy })) {
            self.notice = 'The Librarian waits until the reply finishes.';
            render();
            return null;
        }
        const started = Date.now();
        const own = new AbortController();
        if (signal?.aborted) return null;
        signal?.addEventListener?.('abort', () => own.abort(), { once: true });
        self.controller = own;
        self.busy = true;
        self.error = '';
        self.notice = '';
        render();
        const valid = () => store.valid(slot) && self.controller === own && !own.signal.aborted && !slot.blocked;
        const guard = () => { if (!valid()) throw new Error('The story changed. Run the check again.'); };
        const revisionsOf = rows => Object.fromEntries(rows.filter(row => row.text?.trim()).map(row => [row.mesId, textRevision(row.text)]));
        let passages = [];
        let last = null;
        try {
            await deps.requireConnection?.(ROLE_LIBRARIAN, { ask: !background });
            guard();
            const rows = await readPassages();
            guard();
            const revisions = revisionsOf(rows);
            const previous = self.state.passageRevisions ?? {};
            const changed = new Set(Object.keys(previous).filter(key => previous[key] !== revisions[key]).map(Number));
            const remainingRevisions = { ...previous };
            for (const id of changed) delete remainingRevisions[id];
            function keepCurrent(items) {
                return items.filter(item => {
                    const dependencies = item.sourceMesIds ?? [item.mesId];
                    if (!dependencies.some(id => changed.has(id))) return true;
                    // Unnumbered findings and older batches can depend on several passages.
                    // Every surviving dependency remains due until a bounded check has read it.
                    for (const id of dependencies) delete remainingRevisions[id];
                    return false;
                });
            }
            const invalidated = {
                ...self.state, contradictions: keepCurrent(self.state.contradictions), suggestions: keepCurrent(self.state.suggestions),
                timelineEvents: keepCurrent(self.state.timelineEvents), passageRevisions: remainingRevisions,
            };
            passages = passagesToAnalyse(rows, { revisions: remainingRevisions, all });
            if (!passages.length) {
                if (changed.size) { self.state = invalidated; await persist(slot); }
                if (valid()) self.notice = 'No new passages to check.';
                return null;
            }
            last = passages.at(-1).mesId;
            const lore = (await deps.getLoreEntries?.()) ?? [];
            guard();
            const memory = (await deps.getMemoryText?.()) ?? '';
            guard();
            const summaries = (await deps.getSummariesBefore?.(passages[0].mesId)) ?? '';
            guard();
            const prompt = buildLibrarianPrompt({ passages, lore, memory, summaries: Array.isArray(summaries) ? summaries.map((item) => item?.text ?? item).join('\n') : summaries, state: invalidated });
            const reply = await sendRoleRequest({
                context: context(),
                getContext: context,
                role: ROLE_LIBRARIAN,
                guard: valid,
                system: deps.buildRoleSystem?.(ROLE_LIBRARIAN, prompt.system) ?? prompt.system,
                user: prompt.user,
                signal: own.signal,
                binding: deps.getRoleBinding?.(ROLE_LIBRARIAN) ?? null,
                temperature: deps.getRoleTemperature?.(ROLE_LIBRARIAN) ?? null,
                loadService: deps.loadConnectionService ?? (async () => (await import('../../../shared.js')).ConnectionManagerRequestService),
            });
            guard();
            const latest = revisionsOf(await readPassages());
            guard();
            if (Object.keys(latest).length !== Object.keys(revisions).length || Object.keys(latest).some(id => revisions[id] !== latest[id])) {
                throw new Error('The passages changed while the Librarian was reading. Run the check again.');
            }
            const analysis = parseLibrarianReply(reply);
            const sourceMesIds = passages.map(item => item.mesId);
            for (const items of Object.values(analysis)) {
                for (const item of items) item.sourceMesIds = sourceMesIds.includes(item.mesId) ? [item.mesId] : sourceMesIds;
            }
            self.state = mergeAnalysis(invalidated, analysis, { lore, mesId: last, passages: passages.length, durationMs: Date.now() - started });
            for (const id of sourceMesIds) self.state.passageRevisions[id] = revisions[id];
            if (settings().librarianAutoApplyLore) {
                for (const item of self.state.suggestions.filter((entry) => entry.status === 'pending' && entry.target === 'world-info' && entry.createdAt >= started)) {
                    // The person's own page decides what a model hears about them, so this one waits for the writer.
                    if (matchLoreEntry(item, lore)?.[CAST_MARK]) continue;
                    guard();
                    await applySuggestion(item.id, { quiet: true, guard });
                    guard();
                }
            }
            const counts = librarianCounts(self.state);
            self.notice = `Checked ${passages.length === 1 ? '1 passage' : `${passages.length} passages`}: ${counts.openContradictions} open, ${counts.pendingSuggestions} to review.`;
            return await persist(slot) && valid() ? analysis : null;
        } catch (error) {
            if (!valid()) return null;
            self.error = String(error?.message ?? error);
            self.state = normaliseLibrarianState({ ...self.state, activity: [...self.state.activity, { at: Date.now(), mesId: last, passages: passages.length, durationMs: Date.now() - started, error: self.error }] });
            return null;
        } finally {
            if (store.valid(slot) && self.controller === own) {
                self.busy = false;
                self.controller = null;
                render();
            }
        }
    }

    function stopCheck() {
        self.busy = false;
        self.controller?.abort();
        self.controller = null;
    }

    async function setStatus(kind, id, status) {
        if (!writable() || self.busy) return;
        self.state = setItemStatus(self.state, kind, id, status);
        render();
        await persist();
    }

    async function loadWorldInfo() {
        if (deps.loadWorldInfo) return deps.loadWorldInfo();
        return import('../../../../world-info.js');
    }

    async function applySuggestion(id, { quiet = false, guard: ownerGuard } = {}) {
        if (!writable() || self.busy && !quiet) return false;
        const slot = record;
        const item = self.state.suggestions.find((entry) => entry.id === id);
        if (!item || item.status !== 'pending') return false;
        const guard = () => {
            ownerGuard?.();
            if (!store.valid(slot) || slot.blocked || !self.state.suggestions.includes(item)) throw new Error('The story changed. Run the check again.');
        };
        try {
            if (item.sourceMesIds?.length) {
                const current = new Map((await readPassages()).map(row => [row.mesId, textRevision(row.text)]));
                guard();
                if (item.sourceMesIds.some(id => self.state.passageRevisions[id] !== current.get(id))) throw new Error('The passage changed. Run the check again.');
            }
            if (item.target === 'mewmory') {
                const record = mewmoryRecordFromSuggestion(item);
                if (deps.saveToMewmory) await deps.saveToMewmory(record);
                else {
                    const { changeMewmory } = await import('../../../../mewmory/index.js');
                    guard();
                    await changeMewmory('record/save', { record });
                }
                guard();
                if (!quiet) toast('success', `"${item.name}" saved to Mewmory.`);
            } else {
                const lore = await deps.getLoreEntries?.({ fresh: true }) ?? [];
                guard();
                const worldInfo = await loadWorldInfo();
                guard();
                const book = (await deps.getTargetBook?.()) ?? String(context()?.chatMetadata?.world_info ?? '');
                guard();
                await applyLoreSuggestion(item, { worldInfo, book, lore, guard });
                guard();
                deps.onLoreChanged?.();
                if (!quiet) toast('success', `"${item.name}" saved to World Info.`);
            }
            self.state = setItemStatus(self.state, 'suggestion', id, 'applied');
            render();
            return quiet || await persist(slot);
        } catch (error) {
            if (store.valid(slot)) {
                self.error = String(error?.message ?? error);
                render();
            }
            return false;
        }
    }

    function fixPassage(item) {
        if (typeof deps.onFixPassage !== 'function') {
            self.error = 'Passage refine is not set up here.';
            render();
            return;
        }
        deps.onFixPassage(item.mesId, item.suggestedFix);
    }

    function jump(mesId) {
        if (deps.onJumpToPassage) return deps.onJumpToPassage(mesId);
        doc()?.querySelector?.(`#chat .mes[mesid="${mesId}"]`)?.scrollIntoView?.({ block: 'center' });
    }

    // ---- painting

    function contradictionCard(d, item) {
        const card = el(d, 'article', `sbstory-librarian-card sbstory-librarian-contradiction is-${item.status}`, '', { 'data-id': item.id });
        const head = el(d, 'header', 'sbstory-librarian-card-head');
        head.append(el(d, 'span', 'sbstory-librarian-passage', passageLabel(item.mesId)), el(d, 'span', `sbstory-librarian-status is-${item.status}`, item.status === 'open' ? 'Open' : item.status === 'fixed' ? 'Fixed' : 'Dismissed'));
        card.append(head);
        if (item.excerpt) card.append(el(d, 'blockquote', 'sbstory-librarian-excerpt', item.excerpt));
        card.append(el(d, 'p', 'sbstory-librarian-description', item.description));
        if (item.suggestedFix) card.append(el(d, 'p', 'sbstory-librarian-fix', `Suggested fix: ${item.suggestedFix}`));
        const actions = el(d, 'div', 'sbstory-librarian-actions');
        if (item.status === 'open') {
            actions.append(
                actionButton(d, 'Fix in Passage', 'sbstory-librarian-fix-passage is-accent', () => fixPassage(item), { disabled: item.mesId === null }),
                actionButton(d, 'Mark fixed', 'sbstory-librarian-mark-fixed', () => void setStatus('contradiction', item.id, 'fixed')),
                actionButton(d, 'Dismiss', 'sbstory-librarian-dismiss', () => void setStatus('contradiction', item.id, 'dismissed')),
            );
        } else {
            actions.append(actionButton(d, 'Reopen', 'sbstory-librarian-reopen', () => void setStatus('contradiction', item.id, 'open')));
        }
        card.append(actions);
        return card;
    }

    function diffView(d, item) {
        const { segments, isNew } = suggestionDiff(item);
        const box = el(d, 'div', 'sbstory-librarian-diff', '', { 'aria-label': isNew ? 'New entry' : 'Changes to the entry' });
        if (isNew) {
            box.append(el(d, 'ins', 'sbstory-librarian-diff-ins', item.content));
            return box;
        }
        for (const segment of segments) {
            const tag = segment.type === 'ins' ? 'ins' : segment.type === 'del' ? 'del' : 'span';
            box.append(el(d, tag, `sbstory-librarian-diff-${segment.type}`, segment.text));
        }
        return box;
    }

    function suggestionCard(d, item) {
        const card = el(d, 'article', `sbstory-librarian-card sbstory-librarian-suggestion is-${item.status}`, '', { 'data-id': item.id });
        const head = el(d, 'header', 'sbstory-librarian-card-head');
        head.append(el(d, 'strong', 'sbstory-librarian-name', item.name), el(d, 'span', 'sbstory-librarian-target', item.target === 'mewmory' ? 'Mewmory' : item.previousContent == null ? 'New World Info entry' : 'World Info update'));
        card.append(head);
        if (item.keywords.length) card.append(el(d, 'p', 'sbstory-librarian-keywords', `Keywords: ${item.keywords.join(', ')}`));
        if (item.reason) card.append(el(d, 'p', 'sbstory-librarian-reason', item.reason));
        card.append(diffView(d, item));
        const actions = el(d, 'div', 'sbstory-librarian-actions');
        if (item.status === 'pending') {
            actions.append(
                item.target === 'mewmory'
                    ? actionButton(d, 'Save to Mewmory', 'sbstory-librarian-apply is-accent', () => void applySuggestion(item.id))
                    : actionButton(d, 'Apply to World Info', 'sbstory-librarian-apply is-accent', () => void applySuggestion(item.id)),
                actionButton(d, 'Dismiss', 'sbstory-librarian-dismiss', () => void setStatus('suggestion', item.id, 'dismissed')),
            );
        } else {
            card.append(el(d, 'p', 'sbstory-librarian-done', item.status === 'applied' ? 'Applied.' : 'Dismissed.'));
        }
        card.append(actions);
        return card;
    }

    function toggle(d, label, name, className) {
        const wrap = el(d, 'label', `sbstory-librarian-toggle ${className}`);
        const input = el(d, 'input', '', '', { type: 'checkbox' });
        input.checked = settings()[name] === true;
        input.addEventListener('change', () => {
            setSetting(name, input.checked);
            if (name === 'librarianAutoRun' && !input.checked) deps.onAutoRunOff?.();
        });
        wrap.append(input, el(d, 'span', '', label));
        return wrap;
    }

    function activityLog(d) {
        const section = el(d, 'section', 'sbstory-librarian-activity');
        section.append(el(d, 'h4', '', 'Activity'));
        const rows = [...self.state.activity].reverse();
        if (!rows.length) {
            section.append(el(d, 'p', 'sbstory-librarian-empty', 'No checks yet.'));
            return section;
        }
        const list = el(d, 'ol', 'sbstory-librarian-activity-list');
        for (const row of rows) {
            const text = row.error
                ? `${timeLabel(row.at)} · ${passageLabel(row.mesId)} · ${row.error}`
                : `${timeLabel(row.at)} · ${passageLabel(row.mesId)} · ${row.contradictions} contradictions, ${row.suggestions} suggestions, ${row.events} events · ${(row.durationMs / 1000).toFixed(1)} s`;
            list.append(el(d, 'li', row.error ? 'is-error' : '', text));
        }
        section.append(list);
        return section;
    }

    function continuityTab(d) {
        const wrap = el(d, 'div', 'sbstory-librarian-continuity');
        const open = self.state.contradictions.filter((item) => item.status === 'open');
        const closed = self.state.contradictions.filter((item) => item.status !== 'open').slice(-6).reverse();
        wrap.append(el(d, 'h4', '', 'Contradictions'));
        if (!open.length && !closed.length) wrap.append(el(d, 'p', 'sbstory-librarian-empty', 'No contradictions found.'));
        for (const item of [...open].reverse()) wrap.append(contradictionCard(d, item));
        for (const item of closed) wrap.append(contradictionCard(d, item));
        wrap.append(el(d, 'h4', '', 'Character and lore suggestions'));
        const pending = self.state.suggestions.filter((item) => item.status === 'pending');
        if (!pending.length) wrap.append(el(d, 'p', 'sbstory-librarian-empty', 'Nothing to review.'));
        for (const item of [...pending].reverse()) wrap.append(suggestionCard(d, item));
        wrap.append(activityLog(d));
        return wrap;
    }

    function memoryTab(d) {
        const wrap = el(d, 'div', 'sbstory-librarian-memory');
        const host = el(d, 'div', 'sbstory-librarian-memory-host');
        wrap.append(host);
        if (deps.renderMemory) {
            try {
                deps.renderMemory(host);
            } catch (error) {
                host.append(el(d, 'p', 'sbstory-librarian-empty', `Mewmory did not open. ${error?.message ?? ''}`.trim()));
            }
        } else {
            host.append(el(d, 'p', 'sbstory-librarian-empty', 'Mewmory controls open from the Memory tab.'));
        }
        const summaries = deps.getChapterSummaries?.() ?? [];
        wrap.append(el(d, 'h4', '', 'Chapter and era summaries'));
        if (!Array.isArray(summaries) || !summaries.length) wrap.append(el(d, 'p', 'sbstory-librarian-empty', 'No chapter summaries yet.'));
        else {
            const list = el(d, 'ol', 'sbstory-librarian-summaries');
            for (const item of summaries) {
                const row = el(d, 'li', 'sbstory-librarian-summary');
                row.append(el(d, 'strong', '', clean(item?.title, 120) || passageLabel(item?.mesId)), el(d, 'p', '', clean(item?.text ?? item, 1200)));
                list.append(row);
            }
            wrap.append(list);
        }
        return wrap;
    }

    function timelineTab(d) {
        const wrap = el(d, 'div', 'sbstory-librarian-timeline');
        if (!self.state.timelineEvents.length) {
            wrap.append(el(d, 'p', 'sbstory-librarian-empty', 'Run a check to build the timeline.'));
            return wrap;
        }
        const list = el(d, 'ol', 'sbstory-librarian-events');
        for (const item of self.state.timelineEvents) {
            const row = el(d, 'li', 'sbstory-librarian-event', '', { 'data-id': item.id });
            if (item.when) row.append(el(d, 'span', 'sbstory-librarian-when', item.when));
            row.append(el(d, 'span', 'sbstory-librarian-event-text', item.event));
            if (item.mesId !== null) row.append(actionButton(d, passageLabel(item.mesId), 'sbstory-librarian-jump', () => jump(item.mesId), { 'aria-label': `Go to ${passageLabel(item.mesId)}` }));
            list.append(row);
        }
        wrap.append(list);
        return wrap;
    }

    function render(container = self.container) {
        if (!container) return;
        self.container = container;
        const d = doc();
        if (!d) return;
        const root = el(d, 'div', 'sbstory-librarian');
        const bar = el(d, 'div', 'sbstory-librarian-bar');
        const run = actionButton(d, self.busy ? 'Checking' : 'Check now', 'sbstory-librarian-run is-accent', () => void check({ all: false }), { disabled: self.busy });
        bar.append(run);
        if (record?.blocked) bar.append(actionButton(d, 'Refresh saved notes', 'sbstory-librarian-refresh', () => void load({ force: true })));
        if (self.busy) bar.append(actionButton(d, 'Stop', 'sbstory-librarian-stop', stopCheck));
        bar.append(
            toggle(d, 'Check after each reply', 'librarianAutoRun', 'sbstory-librarian-autorun'),
            toggle(d, 'Apply lore suggestions automatically', 'librarianAutoApplyLore', 'sbstory-librarian-autoapply'),
        );
        const tabs = el(d, 'div', 'sbstory-librarian-tabs', '', { role: 'tablist', 'aria-label': 'Librarian views' });
        for (const tab of LIBRARIAN_TABS) {
            const counts = librarianCounts(self.state);
            const badge = tab.id === 'continuity' ? counts.openContradictions + counts.pendingSuggestions : 0;
            const node = actionButton(d, badge ? `${tab.label} ${badge}` : tab.label, `sbstory-librarian-tab${self.tab === tab.id ? ' is-active' : ''}`, () => {
                self.tab = tab.id;
                render();
            }, { role: 'tab', 'aria-selected': self.tab === tab.id ? 'true' : 'false', 'data-tab': tab.id });
            tabs.append(node);
        }
        const status = el(d, 'p', `sbstory-librarian-status-line${self.error ? ' is-error' : ''}`, self.error || self.notice, { role: 'status' });
        const body = self.tab === 'memory' ? memoryTab(d) : self.tab === 'timeline' ? timelineTab(d) : continuityTab(d);
        body.setAttribute('role', 'tabpanel');
        root.append(bar, tabs, status, body);
        container.replaceChildren(root);
    }

    return {
        get state() {
            return self.state;
        },
        get tab() {
            return self.tab;
        },
        get busy() {
            return self.busy;
        },
        get error() {
            return self.error;
        },
        settings,
        load,
        check,
        stopCheck,
        reset,
        render,
        setTab(tab) {
            if (LIBRARIAN_TABS.some((item) => item.id === tab)) self.tab = tab;
            render();
        },
        setStatus,
        applySuggestion,
        counts: () => librarianCounts(self.state),
        setState(value) {
            self.state = normaliseLibrarianState(value);
            render();
        },
    };
}

const PANEL_STYLE_ID = 'sbstory-workshop-style';

/** The Librarian shares the on-demand Workshop sheet; it loads once, whichever panel asks first. */
function injectPanelStyle(doc) {
    if (!doc?.createElement || typeof doc.getElementById !== 'function' || doc.getElementById(PANEL_STYLE_ID)) return;
    const link = doc.createElement('link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('id', PANEL_STYLE_ID);
    link.href = styleUrl('workshop.css');
    (doc.head ?? doc.documentElement)?.append(link);
}

/**
 * Mounts the Librarian: registers its Inspector panel, loads the chat's state, and wires the
 * optional auto check. Returns `{ librarian, stop, refresh }`.
 */
export function installLibrarian(deps = {}) {
    injectPanelStyle(deps.document ?? globalThis.document);
    let scheduler = null;
    const librarian = createLibrarian({ ...deps, onAutoRunOff: () => scheduler?.abort() });
    const ctx = () => deps.getContext?.() ?? globalThis.SillyTavern?.getContext?.() ?? null;
    let scheduled = null;
    const isActive = () => deps.isStoryActive?.() !== false;
    scheduler = createLibrarianScheduler({
        run: ({ signal }) => isActive() && sourceIsCurrent(scheduled, ctx()) && librarian.settings().librarianAutoRun && librarian.check({ signal, background: true }),
        isIdle: () => hostIsIdle({ doc: deps.document ?? globalThis.document, isBusy: deps.isBusy ?? null }),
        delayMs: deps.delayMs ?? DEFAULT_DELAY_MS,
        setTimer: deps.setTimer,
        clearTimer: deps.clearTimer,
    });
    const unregister = deps.registerInspectorPanel?.(LIBRARIAN_PANEL, { render: (container) => librarian.render(container) }) ?? null;
    const context = ctx();
    const events = context?.eventSource;
    const types = context?.eventTypes ?? {};
    const listeners = [];
    const on = (type, fn) => {
        if (!type || typeof events?.on !== 'function') return;
        events.on(type, fn);
        listeners.push([type, fn]);
    };
    on(types.GENERATION_STARTED, () => {
        scheduler.abort();
        librarian.stopCheck();
    });
    // Returns at once: the check is scheduled, never awaited here, so the Send lock is free.
    on(types.GENERATION_ENDED, () => {
        if (isActive() && librarian.settings().librarianAutoRun === true) {
            scheduled = captureSource(ctx());
            scheduler.schedule();
        }
    });
    on(types.CHAT_CHANGED, () => {
        scheduler.abort();
        librarian.reset();
        if (isActive()) void librarian.load();
    });
    if (isActive()) void librarian.load();
    return {
        librarian,
        scheduler,
        refresh: () => { scheduler.abort(); return librarian.load(); },
        stop() {
            scheduler.abort();
            librarian.reset();
            for (const [type, fn] of listeners) events?.removeListener?.(type, fn) ?? events?.off?.(type, fn);
            listeners.length = 0;
            if (typeof unregister === 'function') unregister();
        },
    };
}
