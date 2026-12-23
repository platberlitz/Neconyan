/**
 * The Codex and Memory inspector panels, and the name highlights in the manuscript.
 *
 * Highlights are separate spans drawn around text that is already on screen. The
 * stored message (`chat[i].mes`) is never touched, so a highlight is removed by
 * unwrapping its span and nothing else changes.
 */
import { captureSource, assertCurrentSource, sourceIsCurrent } from './state-contract.js';
import * as api from './api.js';
import { openInspectorTab, registerInspectorPanel } from './studio.js';
import { MARK_CLASS, activationView, applyMarks, bookRows, buildOptimizePrompt, cleanOptimizedContent, entriesInBook, entryTitle, entityModel, forcedActivation, manuscriptTail, newEntryDraft, planMarks, splitKeyList, traceContext, unifiedSearch } from './codex-model.js';
import { castForModel, describePerson, entryOwner, isOffName, normaliseCast, OFF_SWITCHES, personFromEntry, PRESENCE_ALWAYS, PRESENCE_MENTIONED, PRESENCE_OFF, sameName } from './cast-model.js';
import { entitySignature, lorebookEntities, mergeEntities, mewmoryEntities } from './entities.js';
import { button, floatRoot, h, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat, unwrap } from './dom.js';
import { diffWords } from './diff.js';
import { provideWorkshopHost } from './workshop-host.js';
import { sendRoleRequest } from './librarian.js';
import { createWorldInfoEntry, getSortedEntries, loadWorldInfo, saveWorldInfo, selected_world_info, world_info } from '../../../../world-info.js';
import { listLorebookLinks } from '../../../../lorebook-links.js';
import { translate } from '../../../../i18n.js';
import { getAuthorsNoteDepth, getAuthorsNoteInterval, metadata_keys as NOTE_KEYS, setFloatingPrompt } from '../../../../authors-note.js';
import { resolveActiveAuthorsNote } from '../../../../authors-note-profiles.js';
import { changeMewmory, getMewmoryLocator, mewmory, refreshMewmory, requestMewmory } from '../../../../mewmory/index.js';

const HIGHLIGHT_SETTING = 'entityHighlight';
const MAX_LISTED_ENTRIES = 200;

const NOTE_SAVE_DELAY = 600;

export * from './codex-model.js';

// ---------------------------------------------------------------- module state

const renderers = {};
let stopCodex = null;
let listeners = null;
let card = null;
let cardAbort = null;
let cardTimer = 0;
let cardSticky = false;
let cardAnchor = null;
let entities = [];
let entries = [];
let entriesRequest = null;
let memoryView = null;
let memoryRequest = null;
let filter = '';
let bookFilter = '';
let editing = null;
/** The open edit form, and the 'Add an entry' form. Both outlive a redraw, so half-typed text does too. */
let editor = null;
let createForm = null;
let noteTimer = 0;
let cardNoteTimer = 0;
let codexNodes = null;
/** The story whose cast was checked against its lorebook. The panel may be drawn before or after that. */
let castChecked = null;
let memoryNodes = null;
let hooks = {};
let optimizing = null;
/** Which half of the Codex is on screen: 'cast' or 'lore'. Empty until this story's panel is first drawn. */
let shownPart = '';
let castPanel = null;

/**
 * Optional hooks from the rest of Story Studio:
 * - `getLastActivatedLore()`: the entries the last World Info scan really activated
 * - `requestOptimize({ system, user, signal })`: the model call behind Codex Optimize
 */
export function configureCodex(options = {}) {
    hooks = { ...hooks, ...(options && typeof options === 'object' ? options : {}) };
    return hooks;
}

function sameEntry(entry, world, uid) {
    return String(entry?.world ?? '') === String(world ?? '') && String(entry?.uid) === String(uid);
}

let memoryHost = null;

function mountOf(name) {
    if (name === 'memory') return memoryHost?.isConnected ? memoryHost : null;
    return document.getElementById(`sbstory-inspector-${name}`);
}

/** The Author's Note and Mewmory controls, drawn inside the Librarian's Memory tab. */
export function renderMemoryPanel(container) {
    if (!container) return;
    memoryHost = container;
    renderMemory(container);
}

function openMemory() {
    if (typeof hooks.openMemory === 'function') hooks.openMemory();
    else openInspectorTab('librarian');
}

function rerender(name) {
    const mount = mountOf(name);
    if (mount && !mount.hidden) renderers[name]?.(mount);
}

function toastError(error) {
    api.toast('error', /changed|revision|conflict/iu.test(String(error?.message ?? ''))
        ? 'The book changed somewhere else. Nothing was saved. Reopen the Codex and try again.'
        : 'That was not saved. Check the connection and try again.');
}

async function run(label, work, status) {
    if (status) status.textContent = `${label}...`;
    try {
        await work();
        if (status) status.textContent = '';
        return true;
    } catch (error) {
        console.warn(`[Story Mode] ${label} failed`, error);
        if (status) status.textContent = '';
        toastError(error);
        return false;
    }
}

function highlightOn() {
    return document.body.classList.contains('sbstory') && api.getSettings()?.[HIGHLIGHT_SETTING] === true;
}

// ---------------------------------------------------------------- data

let owner = null;
let entriesLoaded = false;
let memoryLoaded = false;
let initialMemoryView = null;
let removeLoreListeners = null;

function resetData() {
    owner = null;
    entries = [];
    entriesLoaded = false;
    entriesRequest = null;
    entities = [];
    memoryLoaded = false;
    memoryView = null;
    memoryRequest = null;
    bookFilter = '';
    filter = '';
    closeEditor();
    createForm = null;
    shownPart = '';
    optimizing?.controller.abort();
    optimizing = null;
    clearTimeout(noteTimer);
    clearTimeout(cardNoteTimer);
    clearTimeout(refreshTimer);
    refreshTimer = 0;
    lastRefresh = 0;
}

function source() {
    if (!sourceIsCurrent(owner, api.ctx())) {
        resetData();
        owner = captureSource(api.ctx());
        initialMemoryView = mewmory.view;
        owner.signal.addEventListener('abort', resetData, { once: true });
    }
    return owner;
}

async function loadEntries({ fresh = false } = {}) {
    const who = source();
    if (!fresh && entriesLoaded) return;
    if (!fresh && entriesRequest) return entriesRequest;
    entriesLoaded = false;
    const pending = Promise.resolve().then(() => {
        assertCurrentSource(who, api.ctx());
        return getSortedEntries();
    }).then(list => {
        assertCurrentSource(who, api.ctx());
        if (entriesRequest !== pending) return entriesRequest;
        entries = Array.isArray(list) ? list : [];
        entriesLoaded = true;
    }).finally(() => {
        if (entriesRequest === pending) entriesRequest = null;
    });
    entriesRequest = pending;
    return pending;
}

async function loadMemory({ fresh = false } = {}) {
    const who = source();
    if (!fresh && memoryLoaded) return;
    if (memoryRequest) return memoryRequest;
    if (!getMewmoryLocator()) {
        memoryView = null;
        memoryLoaded = true;
        return;
    }
    const pending = requestMewmory('inspect', {}).then(view => {
        assertCurrentSource(who, api.ctx());
        memoryView = view && typeof view === 'object' ? view : null;
        memoryLoaded = true;
    }).finally(() => {
        if (memoryRequest === pending) memoryRequest = null;
    });
    memoryRequest = pending;
    return pending;
}

function reusableMemoryView(view, initial, locator, filters) {
    if (!view || view === initial || !locator || Object.keys(filters ?? {}).length) return false;
    const saved = view.locator;
    return saved?.chat === locator.chat && saved.avatar === locator.avatar && saved.group === locator.group;
}

/** Mewmory announces each refresh it makes, so reuse its unfiltered result rather than asking the server again. */
function onMewmoryUpdated() {
    if (!document.body.classList.contains('sbstory') || mewmory.loading) return;
    source();
    if (reusableMemoryView(mewmory.view, initialMemoryView, getMewmoryLocator(), mewmory.filters)) {
        memoryView = mewmory.view;
        memoryLoaded = true;
        syncEntities();
    } else if (!mewmory.error) {
        void loadMemory({ fresh: true }).then(syncEntities).catch(() => {});
    }
}

function syncEntities() {
    const next = mergeEntities(lorebookEntities(entries), mewmoryEntities(memoryView?.entities));
    const changed = entitySignature(next) !== entitySignature(entities);
    entities = next;
    if (changed) renderEntityMarks();
}

/** Loads lorebook entries and Mewmory names, then redraws highlights and the open panel. */
export async function refreshCodexData({ fresh = false } = {}) {
    const who = source();
    try {
        await Promise.all([loadEntries({ fresh }), loadMemory({ fresh })]);
    } catch (error) {
        if (sourceIsCurrent(who, api.ctx())) console.warn('[Story Mode] Codex refresh failed', error);
        return;
    }
    if (!sourceIsCurrent(who, api.ctx())) return;
    syncEntities();
    rerender('codex');
}

const REFRESH_INTERVAL = 4000;
let lastRefresh = 0;
let refreshTimer = 0;

/** Reloads the names at most every few seconds, with one trailing load when messages keep changing. */
function scheduleDataRefresh() {
    const wait = REFRESH_INTERVAL - (Date.now() - lastRefresh);
    if (wait <= 0) {
        window.clearTimeout(refreshTimer);
        lastRefresh = Date.now();
        void refreshCodexData();
        return;
    }
    if (refreshTimer) return;
    refreshTimer = window.setTimeout(() => {
        refreshTimer = 0;
        scheduleDataRefresh();
    }, wait);
}

// ---------------------------------------------------------------- highlights

function forEachBlock(action) {
    for (const mes of document.querySelectorAll('#chat .mes[mesid]')) {
        const text = mes.querySelector('.mes_text');
        if (!text || text.querySelector('#curEditTextarea')) continue;
        action(text);
    }
}

function clearMarks(root) {
    for (const span of root.querySelectorAll(`.${MARK_CLASS}`)) unwrap(span);
    root.normalize();
    delete root.dataset.sbstoryEntityStamp;
}

/**
 * Idempotent: a block whose text and names are unchanged since its last pass is
 * left alone. The stamp records how many marks were drawn, so a block the host
 * redrew in place (same element, same text, marks gone) is marked again.
 */
export function renderEntityMarks() {
    if (!highlightOn()) {
        if (document.querySelector(`#chat .${MARK_CLASS}`)) forEachBlock(clearMarks);
        hideCard();
        return;
    }
    const signature = entitySignature(entities);
    forEachBlock((text) => {
        const marks = text.querySelectorAll(`.${MARK_CLASS}`).length;
        let plan = planMarks(text, entities, { signature, isCurrent: (key) => text.dataset.sbstoryEntityStamp === `${key}:${marks}` });
        if (plan.current) return;
        if (marks) {
            // Unwrapping merges text nodes, so the plan is made again on the clean block.
            clearMarks(text);
            plan = planMarks(text, entities, { signature });
        }
        const spans = plan.plan.length ? applyMarks(plan, (tag) => document.createElement(tag), (value) => document.createTextNode(value)) : [];
        text.dataset.sbstoryEntityStamp = `${plan.key}:${spans.length}`;
    });
    if (cardAnchor && !cardAnchor.isConnected) hideCard();
}

function findEntity(id) {
    return entities.find((entity) => entity.id === id) ?? null;
}

function hideCard() {
    window.clearTimeout(cardTimer);
    cardSticky = false;
    cardAnchor = null;
    if (card && isFloatOpen(card)) hideFloat(card);
    cardAbort?.();
    cardAbort = null;
}

function scheduleHide() {
    window.clearTimeout(cardTimer);
    if (cardSticky) return;
    cardTimer = window.setTimeout(hideCard, 220);
}

function showCard(span) {
    const entity = findEntity(span.dataset.sbstoryEntity);
    if (!entity) return;
    if (!card) {
        card = floatRoot('sbstory-entity-card');
        card.addEventListener('pointerenter', () => window.clearTimeout(cardTimer));
        card.addEventListener('pointerleave', (event) => {
            if (event.pointerType === 'mouse') scheduleHide();
        });
    }
    card.replaceChildren();
    const model = entityModel(entity);
    const head = h('div', 'sbstory-entity-head', '', {});
    const actions = h('div', 'sbstory-entity-actions');
    card.append(head, h('p', 'sbstory-entity-summary', model.summary || 'No notes yet.'));
    if (model.memorySummary) card.append(h('p', 'sbstory-entity-memory', `Mewmory: ${model.memorySummary}`));
    card.append(actions);
    head.append(h('strong', 'sbstory-entity-name', model.name), h('span', 'sbstory-entity-source', model.sourceLabel));
    if (model.aliases?.length) head.append(h('span', 'sbstory-entity-aliases', `Also: ${model.aliases.slice(0, 4).join(', ')}`));
    if (model.hasLore) {
        actions.append(button(model.constant ? 'Unpin from scene' : 'Pin to scene', {
            title: model.constant ? 'Stop sending this entry with every reply.' : 'Send this entry with every reply until you unpin it.',
            className: 'sbstory-entity-scene',
            pressed: model.constant,
            onClick: () => pinToScene(model),
        }));
        if (!model.constant) {
            actions.append(button('Next reply', {
                title: 'Send this entry with the next reply, once.',
                className: 'sbstory-entity-activate',
                onClick: () => forceActivate(model),
            }));
        }
    }
    if (model.hasMemory && model.recordId) {
        actions.append(button(model.pinned ? 'Unpin memory' : 'Pin memory', {
            title: model.pinned ? 'Stop keeping this memory in every reply.' : 'Keep this memory in every reply.',
            className: 'sbstory-entity-pin',
            onClick: () => pinMemory(model),
        }));
    }
    actions.append(button('Edit', {
        title: model.hasLore ? 'Edit this entry in the Codex.' : 'Find this memory in the Codex.',
        className: 'sbstory-entity-edit',
        onClick: () => {
            hideCard();
            if (model.hasLore) openCodexEditor(model.world, model.uid, model.name);
            else openCodexFor(model.name);
        },
    }));
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `${model.name}: quick facts`);
    cardAbort?.();
    cardAbort = onDismiss(card, hideCard, { anchors: [span] });
    cardAnchor = span;
    // The card is measured for placement, so it is shown first.
    showFloat(card);
    placeFixed(card, span.getBoundingClientRect(), { prefer: 'below', align: 'center' });
}

/** Sends one lorebook entry with the next reply only, through the host's one-shot activation. */
async function activateOnce(world, uid, name) {
    if (!entries.some((entry) => String(entry.world ?? '') === String(world ?? '') && String(entry.uid) === String(uid))) await loadEntries();
    const entry = forcedActivation(entries, world, uid);
    if (!entry) {
        api.toast('error', 'That entry is no longer in the book. Reopen the Codex and try again.');
        return;
    }
    const context = api.ctx();
    await context.eventSource.emit(context.eventTypes.WORLDINFO_FORCE_ACTIVATE, [entry]);
    api.toast('info', `"${name}" joins the next reply.`);
}

async function forceActivate(model) {
    hideCard();
    await activateOnce(model.world, model.uid, model.name);
}

async function pinMemory(model) {
    if (!model.recordId) return;
    await refreshMewmory().catch(() => {});
    await run('Pinning the memory', async () => {
        await changeMewmory('record/action', { id: model.recordId, action: model.pinned ? 'pin_off' : 'pin_on' });
        await loadMemory();
        syncEntities();
    });
    hideCard();
}

/** Opens the Codex tab with the search set to a name. */
export function openCodexFor(name) {
    source();
    shownPart = 'lore';
    filter = String(name ?? '');
    openInspectorTab('codex');
    rerender('codex');
}

/** Opens the Codex tab with one entry's editor already open. */
export function openCodexEditor(world, uid, name = '') {
    source();
    const person = entryOwner(openCast(), entries.find((entry) => sameEntry(entry, world, uid)));
    if (person) {
        void openPerson(person.id);
        return;
    }
    shownPart = 'lore';
    filter = String(name ?? '');
    editing = { world, uid };
    openInspectorTab('codex');
    rerender('codex');
}

/** Pins a lorebook entry to the scene by turning its Always switch on or off. */
async function pinToScene(model) {
    hideCard();
    if (!entries.some((entry) => sameEntry(entry, model.world, model.uid))) await loadEntries();
    const entry = entries.find((item) => sameEntry(item, model.world, model.uid));
    if (!entry) {
        api.toast('error', 'That entry is no longer in the book. Reopen the Codex and try again.');
        return;
    }
    const pinned = entry.constant !== true;
    const person = entryOwner(openCast(), entry);
    await run('Pinning the entry', async () => {
        if (person) await (await import('./cast.js')).setPresence(person.id, pinned ? PRESENCE_ALWAYS : PRESENCE_MENTIONED);
        else await patchEntry(entry, { constant: pinned });
        api.toast('info', pinned ? `"${model.name}" joins every reply until you unpin it.` : `"${model.name}" joins only when a key matches.`);
    });
}

function onMarkEvent(event) {
    const span = event.target.closest?.(`.${MARK_CLASS}`);
    if (!span || !highlightOn()) return;
    if (event.type === 'mouseover') {
        if (event.relatedTarget && span.contains(event.relatedTarget)) return;
        window.clearTimeout(cardTimer);
        cardTimer = window.setTimeout(() => showCard(span), 120);
    } else if (event.type === 'mouseout') {
        const next = event.relatedTarget;
        if ((next && span.contains(next)) || (card && next && card.contains(next))) return;
        scheduleHide();
    } else {
        event.preventDefault();
        event.stopPropagation();
        cardSticky = true;
        showCard(span);
    }
}

// ---------------------------------------------------------------- Codex panel

function field(labelText, className, value, multiline = false) {
    const label = h('label', 'sbstory-codex-field');
    const control = h(multiline ? 'textarea' : 'input', className);
    if (!multiline) control.type = 'text';
    control.value = String(value ?? '');
    label.append(h('span', 'sbstory-codex-field-label', labelText), control);
    return label;
}

function noteText() {
    return String(api.ctx()?.chatMetadata?.[NOTE_KEYS.prompt] ?? '');
}

function characterInstruction() {
    try {
        return String(api.getCardConfig()?.instruction ?? '');
    } catch {
        return '';
    }
}

function memoryRecords() {
    return Array.isArray(memoryView?.entities) ? memoryView.entities : [];
}

/** One search across World Info entries, the Author's Note, the character instruction and Mewmory. */
function visibleEntries() {
    const scoped = entriesInBook(entries, bookFilter);
    const result = unifiedSearch({ entries: scoped, note: noteText(), characterNote: characterInstruction(), records: memoryRecords() }, filter);
    return { ...result, found: result.entries, total: scoped.length };
}

function excerptOf(text, query, size = 160) {
    const value = String(text ?? '').replace(/\s+/gu, ' ').trim();
    if (!value) return '';
    const at = query ? value.toLowerCase().indexOf(query) : -1;
    const start = Math.max(0, at - Math.floor(size / 3));
    const slice = value.slice(start, start + size);
    return `${start > 0 ? '...' : ''}${slice}${start + size < value.length ? '...' : ''}`;
}

function otherMatchRow(kind, title, text, actions) {
    const row = h('div', `sbstory-codex-row sbstory-codex-match sbstory-codex-match-${kind}`);
    const body = h('div', 'sbstory-codex-row-text');
    body.append(h('strong', 'sbstory-codex-row-title', title), h('span', 'sbstory-codex-row-keys', text));
    const tools = h('div', 'sbstory-codex-row-actions');
    tools.append(...actions);
    row.append(body, tools);
    return row;
}

function otherMatches(result) {
    if (!result.query) return [];
    const rows = [];
    const note = noteText();
    if (result.note && note.trim()) {
        rows.push(otherMatchRow('note', 'Author\'s Note', excerptOf(note, result.query), [
            button('Open', { className: 'sbstory-codex-open-note', onClick: openMemory }),
        ]));
    }
    const instruction = characterInstruction();
    if (result.characterNote && instruction.trim()) {
        rows.push(otherMatchRow('character', 'Character instruction', excerptOf(instruction, result.query), [
            button('Open', {
                className: 'sbstory-codex-open-instruction',
                onClick: () => {
                    const target = document.querySelector('#sbstory-inspector-codex .sbstory-codex-card-instruction');
                    target?.scrollIntoView?.({ block: 'center' });
                    target?.focus?.();
                },
            }),
        ]));
    }
    for (const record of result.records.slice(0, MAX_LISTED_ENTRIES)) {
        rows.push(otherMatchRow('memory', `${record.name || 'Memory'} (Mewmory)`, excerptOf(record.text ?? record.summary, result.query), [
            button(record.pinned === true ? 'Unpin' : 'Pin', { className: 'sbstory-entity-pin', onClick: () => void memoryAction(record.id, record.pinned === true ? 'pin_off' : 'pin_on') }),
        ]));
    }
    return rows;
}

function listCodexRows() {
    if (codexNodes?.list) keepFocus(() => drawCodexRows(codexNodes));
}

function drawCodexRows(nodes) {
    const result = visibleEntries();
    const { found, total } = result;
    const others = otherMatches(result);
    nodes.count.textContent = others.length
        ? `${found.length} of ${total} entries, ${others.length} more ${others.length === 1 ? 'match' : 'matches'}`
        : `${found.length} of ${total} entries`;
    nodes.list.replaceChildren();
    if (!entries.length && !others.length) {
        nodes.list.append(h('p', 'sbstory-codex-note', 'No lorebook entries are active for this chat. Attach a book in World Info, or create one below.'));
        return;
    }
    if (!found.length && !others.length) {
        nodes.list.append(h('p', 'sbstory-codex-note', 'Nothing matches this search.'));
        return;
    }
    for (const entry of found.slice(0, MAX_LISTED_ENTRIES)) {
        nodes.list.append(entryRow(entry));
    }
    if (others.length) {
        nodes.list.append(h('span', 'sbstory-codex-field-label sbstory-codex-also', 'Also found'), ...others);
    }
}

function optimizeMarkup(segments) {
    const box = h('div', 'sbstory-codex-diff');
    for (const segment of segments) {
        const tag = segment.type === 'ins' || segment.type === 'del' ? segment.type : 'span';
        box.append(h(tag, `sbstory-codex-diff-${segment.type}`, segment.text));
    }
    return box;
}

function optimizePanel(entry) {
    const panel = h('div', 'sbstory-codex-optimize');
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', `Optimize ${entryTitle(entry)}`);
    if (optimizing.busy) {
        panel.append(h('p', 'sbstory-codex-note', 'Rewriting the entry...'), button('Stop', { className: 'sbstory-codex-optimize-stop', onClick: () => discardOptimize() }));
        return panel;
    }
    if (optimizing.error) {
        panel.append(h('p', 'sbstory-codex-status sbstory-codex-optimize-error', optimizing.error), button('Close', { className: 'sbstory-codex-optimize-discard', onClick: () => discardOptimize() }));
        return panel;
    }
    const segments = diffWords(optimizing.before, optimizing.after);
    const actions = h('div', 'sbstory-codex-form-actions');
    actions.append(
        button('Accept', { className: 'sbstory-codex-optimize-accept', onClick: () => void acceptOptimize(entry, panel) }),
        button('Discard', { className: 'sbstory-codex-optimize-discard', onClick: () => discardOptimize() }),
    );
    panel.append(h('span', 'sbstory-codex-field-label', 'Suggested rewrite'), optimizeMarkup(segments), actions, h('p', 'sbstory-codex-status'));
    return panel;
}

async function requestOptimize(prompt, signal) {
    if (typeof hooks.requestOptimize === 'function') return hooks.requestOptimize({ ...prompt, signal });
    await api.requireConnection?.('workshop');
    signal?.throwIfAborted();
    const context = api.ctx();
    return sendRoleRequest({
        context,
        getContext: api.ctx,
        role: 'Codex',
        system: prompt.system,
        user: prompt.user,
        maxTokens: 1200,
        signal,
        binding: api.getRoleBinding?.('workshop') ?? null,
    });
}

/** Errata Codex Optimize: asks the model for a tighter entry and shows it as a word diff. */
async function optimizeEntry(entry) {
    if (entryOwner(openCast(), entry)) return;
    optimizing?.controller?.abort();
    const controller = new AbortController();
    optimizing = { world: entry.world, uid: entry.uid, before: String(entry.content ?? ''), after: '', busy: true, error: '', controller };
    listCodexRows();
    try {
        const prompt = buildOptimizePrompt(entry, { excerpt: manuscriptTail(api.ctx()?.chat) });
        const reply = await requestOptimize(prompt, controller.signal);
        if (optimizing?.controller !== controller) return;
        const after = cleanOptimizedContent(reply);
        if (!after) throw new Error('The rewrite came back empty. Try again.');
        optimizing = { ...optimizing, after, busy: false };
        if (after === optimizing.before) optimizing.error = 'The entry already reads well. Nothing to change.';
    } catch (error) {
        if (optimizing?.controller !== controller) return;
        optimizing = { ...optimizing, busy: false, error: controller.signal.aborted ? 'Stopped.' : (error?.message || 'The rewrite did not finish. Try again.') };
    }
    listCodexRows();
}

async function acceptOptimize(entry, panel) {
    const draft = optimizing;
    if (!draft || draft.busy || !sameEntry(entry, draft.world, draft.uid)) return;
    const status = panel.querySelector('.sbstory-codex-status');
    await run('Saving the rewrite', async () => {
        const book = String(entry.world ?? '');
        const data = await loadWorldInfo(book);
        const current = data?.entries?.[entry.uid];
        if (!current) throw new Error('That entry is no longer in the book.');
        if (String(current.content ?? '') !== draft.before) throw new Error('The entry changed after the rewrite started. Nothing was saved.');
        optimizing = null;
        await patchEntry(entry, { content: draft.after });
    }, status);
}

function discardOptimize() {
    optimizing?.controller?.abort();
    optimizing = null;
    listCodexRows();
}

function entryRow(entry) {
    const row = h('div', 'sbstory-codex-row');
    row.dataset.sbstoryUid = String(entry.uid);
    row.dataset.sbstoryWorld = String(entry.world ?? '');
    const person = entryOwner(openCast(), entry);
    if (person) {
        const label = h('div', 'sbstory-codex-row-text');
        const actions = h('div', 'sbstory-codex-row-actions');
        label.append(
            h('strong', 'sbstory-codex-row-title', person.name),
            h('span', 'sbstory-cast-label sbstory-codex-cast-label', translate('Cast', 'scoped.cast.title')),
        );
        actions.append(button('Open in Cast', { className: 'sbstory-codex-open-cast', title: `Open ${person.name} in the Cast`, onClick: () => void openPerson(person.id) }));
        row.append(label, actions);
        if (entry.disable === true) row.classList.add('sbstory-codex-row-disabled');
        return row;
    }
    if (editing && sameEntry(entry, editing.world, editing.uid)) {
        row.classList.add('sbstory-codex-row-editing');
        row.append(openEditor(entry));
        return row;
    }
    const keys = (Array.isArray(entry.key) ? entry.key : []).join(', ');
    row.append(
        h('div', 'sbstory-codex-row-text', '', {}),
        h('div', 'sbstory-codex-row-actions'),
    );
    row.firstElementChild.append(
        h('strong', 'sbstory-codex-row-title', entryTitle(entry)),
        h('span', 'sbstory-codex-row-keys', keys),
    );
    const actions = row.lastElementChild;
    actions.append(
        button('Always', {
            className: 'sbstory-codex-constant',
            pressed: entry.constant === true,
            title: entry.constant === true ? 'Joins every reply. Press to send it only when a key matches.' : 'Joins only when a key matches. Press to send it with every reply.',
            onClick: () => void run('Updating the entry', () => patchEntry(entry, { constant: entry.constant !== true })),
        }),
        button(entry.disable === true ? 'Off' : 'On', {
            className: 'sbstory-codex-enabled',
            pressed: entry.disable !== true,
            title: 'Turn the entry on or off.',
            onClick: () => void run('Updating the entry', () => patchEntry(entry, { disable: entry.disable !== true })),
        }),
        button('Next reply', {
            className: 'sbstory-codex-force',
            disabled: entry.constant === true || entry.disable === true,
            title: 'Send this entry with the next reply, once.',
            onClick: () => void activateOnce(entry.world, entry.uid, entryTitle(entry)),
        }),
        button('Edit', {
            className: 'sbstory-codex-edit',
            onClick: () => {
                editing = { world: entry.world, uid: entry.uid };
                listCodexRows();
            },
        }),
        button('Optimize', {
            className: 'sbstory-codex-optimize-button',
            disabled: Boolean(optimizing?.busy),
            title: 'Ask the AI to tighten, clarify and enrich this entry. You see the changes before anything is saved.',
            onClick: () => void optimizeEntry(entry),
        }),
    );
    if (entry.world === String(api.ctx()?.chatMetadata?.world_info ?? '')) {
        actions.append(button('Move to cast', {
            className: 'sbstory-codex-to-cast',
            title: 'Make this a person in the Cast. You see the details before anything is saved.',
            onClick: () => moveToCast(entry),
        }));
    }
    if (entry.disable === true) row.classList.add('sbstory-codex-row-disabled');
    if (optimizing && sameEntry(entry, optimizing.world, optimizing.uid)) row.append(optimizePanel(entry));
    return row;
}

function closeEditor() {
    editing = null;
    editor = null;
}

/** A form someone has typed in is kept. An untouched one is drawn again, so it shows what the book holds now. */
function openEditor(entry) {
    if (!editor?.typed || !sameEntry(entry, editor.world, editor.uid)) {
        const form = editForm(entry);
        const opened = { world: entry.world, uid: entry.uid, form, typed: false };
        form.addEventListener('input', () => { opened.typed = true; });
        editor = opened;
    }
    return editor.form;
}

/** Puts focus back when a redraw lifted the control being typed in out of the page and set it down again. */
function keepFocus(draw) {
    const control = document.activeElement;
    const { selectionStart, selectionEnd } = control ?? {};
    draw();
    if (!control?.isConnected || document.activeElement === control) return;
    control.focus({ preventScroll: true });
    if (Number.isInteger(selectionStart)) control.setSelectionRange(selectionStart, selectionEnd);
}

function editForm(entry) {
    const form = h('form', 'sbstory-codex-form');
    const keys = field('Keys (comma separated)', 'sbstory-codex-keys', (entry.key ?? []).join(', '));
    const secondary = field('Secondary keys', 'sbstory-codex-secondary', (entry.keysecondary ?? []).join(', '));
    const title = field('Title', 'sbstory-codex-title', entry.displayName || entry.comment || '');
    const content = field('Content', 'sbstory-codex-content', entry.content ?? '', true);
    const save = button('Save', { className: 'sbstory-codex-save' });
    save.type = 'submit';
    const cancel = button('Cancel', { className: 'sbstory-codex-cancel', onClick: () => { closeEditor(); listCodexRows(); } });
    const actions = h('div', 'sbstory-codex-form-actions');
    actions.append(save, cancel);
    form.append(title, keys, secondary, content, actions, h('p', 'sbstory-codex-status'));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const patch = {
            key: splitKeyList(keys.querySelector('input').value),
            keysecondary: splitKeyList(secondary.querySelector('input').value),
            comment: title.querySelector('input').value.trim(),
            content: content.querySelector('textarea').value,
        };
        // The form stays open with the typed text until the save succeeds.
        void run('Saving the entry', () => patchEntry(entry, patch, { close: true }), form.querySelector('.sbstory-codex-status'));
    });
    return form;
}

async function patchEntry(entry, patch, { close = false } = {}) {
    const book = String(entry.world ?? '');
    const data = await loadWorldInfo(book);
    if (!data?.entries?.[entry.uid]) throw new Error('That entry is no longer in the book.');
    data.entries[entry.uid] = { ...data.entries[entry.uid], ...patch };
    if (await saveWorldInfo(book, data, true) === null) throw new Error('The book revision changed.');
    if (close) closeEditor();
    await loadEntries({ fresh: true });
    syncEntities();
    listCodexRows();
}

function updateTrace() {
    const nodes = codexNodes;
    if (!nodes?.list) return;
    const rows = traceContext(entriesInBook(entries, bookFilter), manuscriptTail(api.ctx()?.chat));
    let activated = null;
    try {
        activated = typeof hooks.getLastActivatedLore === 'function' ? hooks.getLastActivatedLore() : null;
    } catch {
        activated = null;
    }
    const view = activationView(activated, rows);
    nodes.trace.replaceChildren();
    nodes.trace.dataset.sbstoryTraceMode = view.mode;
    if (nodes.traceHeading) nodes.traceHeading.textContent = view.label;
    if (nodes.traceNote) nodes.traceNote.textContent = view.at ? `${view.note} Sent ${new Date(view.at).toLocaleTimeString()}.` : view.note;
    if (view.mode === 'activated') {
        for (const row of view.rows.slice(0, 24)) {
            nodes.trace.append(h('div', `sbstory-codex-trace-row sbstory-codex-trace-${row.state}`, '', { dataset: { title: row.reason } }));
            nodes.trace.lastElementChild.append(
                h('span', 'sbstory-codex-trace-title', row.title),
                h('span', 'sbstory-codex-trace-state', row.state === 'always' ? 'always' : 'activated'),
            );
        }
        if (rows.length) {
            const estimated = view.rows.length ? null : h('p', 'sbstory-codex-note', `${rows.filter((item) => item.active).length} estimated for the next send.`);
            if (estimated) nodes.trace.append(estimated);
        }
        return;
    }
    if (!rows.length) {
        nodes.trace.append(h('p', 'sbstory-codex-note', 'No entries to check. Add a book or an entry first.'));
        return;
    }
    for (const row of view.rows.slice(0, 12)) {
        nodes.trace.append(h('div', `sbstory-codex-trace-row sbstory-codex-trace-${row.state}`, '', {
            dataset: { title: row.reason },
        }));
        nodes.trace.lastElementChild.append(
            h('span', 'sbstory-codex-trace-title', row.title),
            h('span', 'sbstory-codex-trace-state', row.state === 'always' ? 'always' : row.state === 'chance' ? `chance ${Math.round(row.probability ?? 0)}%` : row.keys[0] ? `key: ${row.keys[0]}` : 'key'),
        );
    }
    const resting = rows.filter((item) => !item.active).length;
    if (resting) nodes.trace.append(h('p', 'sbstory-codex-note', `${resting} more wait for a key.`));
}

function createControls() {
    const wrap = h('div', 'sbstory-codex-create');
    const keys = field('Keys', 'sbstory-codex-new-keys', '');
    const content = field('Content', 'sbstory-codex-new-content', '', true);
    const add = button('Add entry', { className: 'sbstory-codex-add', onClick: () => void run('Adding the entry', () => addEntry(keys, content), wrap.querySelector('.sbstory-codex-status')) });
    const status = h('p', 'sbstory-codex-status');
    wrap.append(keys, content, h('div', 'sbstory-codex-create-actions', '', {}), status);
    wrap.querySelector('.sbstory-codex-create-actions').append(add);
    return wrap;
}

export function targetBook() {
    source();
    return bookFilter || String(api.ctx()?.chatMetadata?.world_info ?? '').trim();
}

async function addEntry(keys, content) {
    const keyList = splitKeyList(keys.querySelector('input').value);
    const text = content.querySelector('textarea').value;
    if (!keyList.length || !text.trim()) throw new Error('Give the entry at least one key and some content.');
    await createEntry({ keys: keyList, content: text });
    keys.querySelector('input').value = '';
    content.querySelector('textarea').value = '';
    listCodexRows();
    updateTrace();
}

/** Adds one entry to the chat's book (made on demand), revision guarded. */
async function createEntry({ keys, content, comment = '' }, who = source()) {
    const context = api.ctx();
    assertCurrentSource(who, context);
    let book = targetBook();
    if (!book) {
        await context.executeSlashCommandsWithOptions('/getchatbook');
        assertCurrentSource(who, api.ctx());
        book = String(context.chatMetadata?.world_info ?? '').trim();
        if (!book) throw new Error('The chat book was not created.');
    }
    const data = await loadWorldInfo(book);
    assertCurrentSource(who, api.ctx());
    if (!data) throw new Error('The book did not open.');
    const entry = createWorldInfoEntry(book, data);
    if (!entry) throw new Error('The entry could not be added.');
    Object.assign(entry, newEntryDraft({ keys: keys.join(', '), content, comment }));
    if (await saveWorldInfo(book, data, true) === null) throw new Error('The book revision changed.');
    assertCurrentSource(who, api.ctx());
    await loadEntries({ fresh: true });
    assertCurrentSource(who, api.ctx());
    syncEntities();
    return { world: book, uid: entry.uid };
}

// ---------------------------------------------------------------- Workshop handoffs

const CODEX_CONTEXT_BYTES = 24 * 1024;
const MEMORY_CONTEXT_BYTES = 16 * 1024;
const CONTEXT_ENTRY_CHARS = 1200;

function boundedLines(lines, maxBytes) {
    const encoder = new TextEncoder();
    const out = [];
    let used = 0;
    for (const line of lines) {
        const size = encoder.encode(line).length + 2;
        if (used + size > maxBytes) break;
        out.push(line);
        used += size;
    }
    return out.join('\n\n');
}

/** Entries likely to be in play: always-on, matched by the manuscript tail or activated last send. */
async function codexContext() {
    const who = source();
    await loadEntries();
    assertCurrentSource(who, api.ctx());
    const rows = traceContext(entries, manuscriptTail(api.ctx()?.chat));
    let activated = null;
    try {
        activated = typeof hooks.getLastActivatedLore === 'function' ? hooks.getLastActivatedLore() : null;
    } catch {
        activated = null;
    }
    const live = activationView(activated, []).rows;
    const wanted = rows.filter((row) => row.active).map((row) => row.entry);
    for (const row of live) {
        const entry = entries.find((item) => sameEntry(item, row.world, row.uid));
        if (entry && !wanted.includes(entry)) wanted.unshift(entry);
    }
    const lines = wanted
        .filter((entry) => entry && entry.disable !== true && String(entry.content ?? '').trim())
        .map((entry) => {
            const keys = Array.isArray(entry.key) && entry.key.length ? ` (${entry.key.slice(0, 6).join(', ')})` : '';
            return `${entryTitle(entry)}${keys}: ${String(entry.content).trim().slice(0, CONTEXT_ENTRY_CHARS)}`;
        });
    return boundedLines(lines, CODEX_CONTEXT_BYTES);
}

async function memoryContext() {
    const who = source();
    await loadMemory();
    assertCurrentSource(who, api.ctx());
    const records = memoryRecords().filter((record) => record && record.excluded !== true && String(record.text ?? record.summary ?? '').trim());
    records.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
    const lines = records.map((record) => `${record.name || 'Memory'}${record.pinned === true ? ' (pinned)' : ''}: ${String(record.text ?? record.summary).trim().slice(0, CONTEXT_ENTRY_CHARS)}`);
    return boundedLines(lines, MEMORY_CONTEXT_BYTES);
}

/** Workshop `Save to Codex`: a new entry prefilled from an idea, opened in the Codex editor. */
async function saveIdeaToCodex({ title = '', content = '', keys = [] } = {}) {
    const text = String(content ?? '').trim();
    if (!text) throw new Error('There is nothing to save.');
    const name = String(title ?? '').trim().slice(0, 80) || text.split(/\s+/u).slice(0, 4).join(' ');
    const keyList = (Array.isArray(keys) ? keys : splitKeyList(String(keys ?? ''))).filter(Boolean);
    const who = source();
    const created = await createEntry({ keys: keyList.length ? keyList : [name], content: text, comment: name }, who);
    assertCurrentSource(who, api.ctx());
    openCodexEditor(created.world, created.uid, name);
    return created;
}

/** Workshop `Send to Author's Note`: appends to or replaces the chat's note. */
async function sendIdeaToAuthorsNote(text, { mode = 'append' } = {}) {
    const who = source();
    const context = api.ctx();
    if (!context.chatMetadata) throw new Error('Open a chat to keep a note.');
    const value = String(text ?? '').trim();
    if (!value) throw new Error('There is nothing to send.');
    const current = String(context.chatMetadata[NOTE_KEYS.prompt] ?? '');
    const next = mode === 'replace' || !current.trim() ? value : `${current.replace(/\s+$/u, '')}\n\n${value}`;
    context.chatMetadata[NOTE_KEYS.prompt] = next;
    await context.saveMetadata();
    assertCurrentSource(who, api.ctx());
    setFloatingPrompt();
    const host = document.getElementById('extension_floating_prompt');
    if (host) host.value = next;
    rerender('memory');
    return next;
}

/** Story characters for Character Chat: lorebook and Mewmory names, merged. */
async function storyCharacters() {
    const who = source();
    await loadEntries();
    assertCurrentSource(who, api.ctx());
    await loadMemory();
    assertCurrentSource(who, api.ctx());
    const merged = mergeEntities(lorebookEntities(entries), mewmoryEntities(memoryView?.entities));
    const cast = openCast();
    const seen = new Set();
    const out = [];
    for (const entity of merged) {
        const name = String(entity.name ?? '').trim();
        const key = name.toLowerCase();
        if (!name || seen.has(key)) continue;
        if (entity.source === 'mewmory' && entity.isCharacter === false) continue;
        if (isOffName(cast, name)) continue;
        seen.add(key);
        out.push({ name, traits: String(entity.summary ?? '').slice(0, 2000), source: entity.source === 'mewmory' ? 'mewmory' : 'codex' });
    }
    return out.slice(0, 200);
}

/** A person in Character Chat as they are now, or null while they are Off. A card's own character is never held back. */
export function currentPerson(person) {
    if (!person?.name || person.source === 'card') return person ?? null;
    const cast = openCast();
    if (isOffName(cast, person.name)) return null;
    if (person.source === 'custom' || person.mode === 'custom') return person;
    const now = castForModel(cast).find((item) => sameName(item, person.name));
    return now ? { name: person.name, traits: describePerson(now).slice(0, 2000) } : person;
}

// ---------------------------------------------------------------- Cast

function openCast() {
    return normaliseCast(api.getStudioMeta('cast'));
}

/** Keeps the people and their entries in step. Not awaited by lorebook listeners: a cast save waits for those. */
function followCast() {
    if (!openCast().people.length) return;
    void import('./cast.js').then((cast) => cast.reconcileCast()).catch((error) => console.warn('[Story Mode] The cast could not be checked', error));
}

/** A copied story gets its own lorebook before anything is written from it. */
async function settleCast() {
    if (!openCast().people.length) return;
    try {
        await (await import('./cast.js')).reconcileCast();
    } catch (error) {
        console.warn('[Story Mode] The cast could not be checked before writing', error);
    }
}

/** The last guard: whatever a book says, someone switched Off is not sent. The lists hold cached entries, so a copy is changed. */
function holdBackOffPeople(lists) {
    const cast = openCast();
    if (!cast.people.some((person) => person.presence === PRESENCE_OFF)) return;
    for (const list of Object.values(lists ?? {})) {
        if (!Array.isArray(list)) continue;
        list.forEach((entry, index) => {
            if (entry?.disable !== true && entryOwner(cast, entry)?.presence === PRESENCE_OFF) list[index] = { ...entry, ...OFF_SWITCHES };
        });
    }
}

function showPart(part, focusOn = '') {
    source();
    shownPart = part;
    openInspectorTab('codex');
    rerender('codex');
    if (focusOn) mountOf('codex')?.querySelector(focusOn)?.focus();
}

async function castPage(open) {
    const who = source();
    showPart('cast');
    try {
        castPanel ??= await import('./cast-panel.js');
        if (sourceIsCurrent(who, api.ctx())) await open(castPanel);
    } catch (error) {
        console.warn('[Story Mode] The Cast did not open', error);
        api.toast('error', 'The Cast didn\'t open. Reload the page and try again.');
    }
}

function openPerson(id) {
    return castPage((panel) => panel.openPerson(id));
}

/** Opens a new person's page with some of it filled in. Nothing is saved until Save. */
export function addToCast(values, options = {}) {
    return castPage((panel) => panel.openNewPerson(values, options));
}

function moveToCast(entry) {
    const values = personFromEntry(entry);
    if (!values) {
        api.toast('warning', 'This entry is too long for one person. Shorten it first.');
        return;
    }
    void addToCast(values, { adoptUid: entry.uid });
}

function partSwitch(part) {
    const group = h('div', 'sbstory-codex-parts', '', { role: 'group', 'aria-label': 'Show in the Codex' });
    for (const [id, label, title] of [['cast', translate('Cast', 'scoped.cast.title'), 'The people in this story'], ['lore', 'Lore', 'Lorebook entries and what the next reply may use']]) {
        group.append(button(label, { className: `sbstory-codex-part sbstory-codex-part-${id}`, pressed: part === id, title: `${label}: ${title}`, onClick: () => { if (shownPart !== id) showPart(id, `.sbstory-codex-part-${id}`); } }));
    }
    return group;
}

const castActions = {
    openNotes: () => showPart('lore', '.sbstory-codex-card-instruction'),
};

function renderCast(container, who) {
    const host = h('div', 'sbstory-cast');
    container.replaceChildren(partSwitch('cast'), host);
    codexNodes = { source: who, cast: host };
    if (castPanel) {
        castPanel.renderCast(host, castActions);
        return;
    }
    host.append(h('p', 'sbstory-codex-note', 'Opening the Cast...'));
    void import('./cast-panel.js').then((panel) => {
        castPanel = panel;
        if (codexNodes?.cast === host && sourceIsCurrent(who, api.ctx())) panel.renderCast(host, castActions);
    }).catch((error) => {
        console.warn('[Story Mode] The Cast did not open', error);
        host.replaceChildren(h('p', 'sbstory-codex-note', 'The Cast didn\'t open. Reload the page and try again.'));
    });
}

/** The inspector stays mounted even when another tab is selected or Story Mode is off. */
export function syncCodexPanel() {
    const container = mountOf('codex');
    if (!sourceIsCurrent(castChecked, api.ctx())) {
        castChecked = source();
        followCast();
    }
    if (container && !sourceIsCurrent(codexNodes?.source, api.ctx())) renderCodex(container);
}

function renderCodex(container) {
    keepFocus(() => drawCodex(container));
}

function drawCodex(container) {
    const who = source();
    const context = api.ctx();
    shownPart ||= openCast().people.length || api.isBlankStory() ? 'cast' : 'lore';
    if (shownPart === 'cast') {
        // Someone may be typing in a person's page, so an open Cast is brought up to date in place.
        if (codexNodes?.source === who && codexNodes.cast?.isConnected) castPanel?.renderCast(codexNodes.cast, castActions);
        else renderCast(container, who);
        return;
    }
    const toolbar = h('div', 'sbstory-codex-toolbar');
    // The form for a new entry never leaves the page here: everything around it is drawn again.
    createForm ??= createControls();
    if (createForm.parentElement !== container) container.replaceChildren(createForm);
    for (const node of [...container.childNodes]) {
        if (node !== createForm) node.remove();
    }
    const books = bookRows(
        listLorebookLinks({ cards: context.characterId != null ? [context.characters?.[context.characterId]].filter(Boolean) : [], charLore: world_info.charLore ?? [], chatLorebook: context.chatMetadata?.world_info ?? '' }),
        selected_world_info,
    );
    const search = h('input', 'sbstory-codex-search');
    search.type = 'search';
    search.placeholder = 'Search the Codex';
    search.setAttribute('aria-label', 'Search World Info, the Author\'s Note, the character instruction and Mewmory');
    search.value = filter;
    search.addEventListener('input', () => { filter = search.value; listCodexRows(); updateTrace(); });

    const highlightLabel = h('label', 'sbstory-codex-highlight');
    const highlight = h('input');
    highlight.type = 'checkbox';
    highlight.checked = api.getSettings()?.[HIGHLIGHT_SETTING] === true;
    highlight.addEventListener('change', () => void setHighlight(highlight.checked));
    highlightLabel.append(highlight, h('span', '', 'Highlight names'));

    const trace = h('div', 'sbstory-codex-trace');
    const count = h('span', 'sbstory-codex-count');
    const list = h('div', 'sbstory-codex-list');
    const bookList = h('div', 'sbstory-codex-books');
    if (books.length > 1) {
        bookList.append(button('All books', { className: 'sbstory-codex-book', pressed: !bookFilter, onClick: () => { bookFilter = ''; renderCodex(container); } }));
        for (const book of books) {
            bookList.append(button(book.name, {
                className: 'sbstory-codex-book',
                pressed: bookFilter === book.name,
                title: book.kind === 'chat' ? 'This chat\'s book' : book.kind === 'global' ? 'Global book, on for this chat' : 'Attached to the character',
                onClick: () => { bookFilter = book.name; renderCodex(container); },
            }));
        }
    }
    const character = context.characterId != null ? context.characters?.[context.characterId] : null;
    const cardInstruction = h('textarea', 'sbstory-codex-card-instruction');
    cardInstruction.value = api.getCardConfig()?.instruction ?? '';
    cardInstruction.placeholder = 'Notes about how this character plays in Meownuscript. They join every reply.';
    function saveCardInstruction() {
        // Auto-naming can change the chat ID in place. These notes belong to the card.
        const current = captureSource(api.ctx());
        const avatar = who.locator.characterAvatar;
        if (who.signal.aborted || current.handle !== who.handle || !avatar || current.locator.characterAvatar !== avatar) return;
        const target = api.currentCharacter();
        if (target?.avatar !== avatar) return;
        window.clearTimeout(cardNoteTimer);
        void run('Saving the character notes', () => api.setCardConfig({ instruction: cardInstruction.value }, target));
    }
    cardInstruction.addEventListener('input', () => {
        window.clearTimeout(cardNoteTimer);
        cardNoteTimer = window.setTimeout(saveCardInstruction, NOTE_SAVE_DELAY);
    });
    cardInstruction.addEventListener('blur', saveCardInstruction);

    const traceHeading = h('h4', 'sbstory-codex-heading sbstory-codex-trace-heading', 'Estimated next send');
    const traceNote = h('p', 'sbstory-codex-note sbstory-codex-trace-note', 'Estimated from the end of the manuscript. The full World Info scan runs when you send.');
    createForm.before(
        partSwitch('lore'),
        toolbar,
        traceHeading,
        traceNote,
        trace,
        h('h4', 'sbstory-codex-heading', 'Entries'),
        h('div', 'sbstory-codex-list-head', '', {}),
        bookList,
        list,
        h('h4', 'sbstory-codex-heading', 'Add an entry'),
    );
    createForm.after(
        character ? h('h4', 'sbstory-codex-heading', 'Character notes') : h('p', 'sbstory-codex-note', api.isBlankStory()
            ? 'This story has no character, so there are no character notes.'
            : 'Open a character to edit its Meownuscript notes.'),
        character ? cardInstruction : h('span', '', ''),
    );
    toolbar.append(search, highlightLabel);
    container.querySelector('.sbstory-codex-list-head').append(count);
    const nodes = { source: who, list, trace, count, traceHeading, traceNote };
    codexNodes = nodes;
    listCodexRows();
    updateTrace();
    if (!entriesLoaded) {
        void loadEntries().then(() => {
            if (codexNodes !== nodes || !sourceIsCurrent(who, api.ctx())) return;
            syncEntities();
            listCodexRows();
            updateTrace();
        }).catch(() => {});
    }
}

async function setHighlight(value) {
    await api.updateSettings({ [HIGHLIGHT_SETTING]: Boolean(value) });
    renderEntityMarks();
    rerender('codex');
}

// ---------------------------------------------------------------- Memory panel

function renderMemory(container) {
    container.replaceChildren();
    const context = api.ctx();
    const noteText = h('textarea', 'sbstory-note-text');
    const preview = h('div', 'sbstory-note-preview');
    const status = h('p', 'sbstory-codex-status');
    const note = String(context.chatMetadata?.[NOTE_KEYS.prompt] ?? '');
    noteText.value = note;
    noteText.placeholder = 'Write a note that joins every reply, such as the pace or facts to keep in play.';
    const drawPreview = () => {
        const composed = resolveActiveAuthorsNote({
            chatMetadata: { ...context.chatMetadata, [NOTE_KEYS.prompt]: noteText.value },
            noteSettings: context.extensionSettings?.note ?? {},
            characterAvatar: context.characters?.[context.characterId]?.avatar ?? '',
            personaAvatar: context.name1 ?? '',
        });
        preview.textContent = composed || 'Nothing joins the reply while the note is empty.';
        preview.classList.toggle('sbstory-note-preview-empty', !composed);
    };
    noteText.addEventListener('input', () => {
        drawPreview();
        window.clearTimeout(noteTimer);
        noteTimer = window.setTimeout(() => void saveNote(noteText.value, status), NOTE_SAVE_DELAY);
    });
    drawPreview();
    const memory = h('section', 'sbstory-memory');
    container.append(
        h('h4', 'sbstory-codex-heading', 'Author\'s Note'),
        noteText,
        noteTimingControls(status),
        h('span', 'sbstory-codex-field-label', 'What joins the reply'),
        preview,
        status,
        h('h4', 'sbstory-codex-heading', 'Mewmory'),
        memory,
    );
    memoryNodes = { memory, status };
    drawMemory(memory);
}

function readNoteNumber(read, fallback) {
    try {
        const value = Number(read());
        return Number.isFinite(value) ? value : fallback;
    } catch {
        return fallback;
    }
}

/** Inline Author's Note depth and interval, saved the same way the Author's Note panel saves them. */
function noteTimingControls(status) {
    const row = h('div', 'sbstory-note-timing');
    const make = (labelText, className, key, value, hostId, hint) => {
        const label = h('label', 'sbstory-codex-field sbstory-note-timing-field');
        const input = h('input', className);
        input.type = 'number';
        input.min = '0';
        input.step = '1';
        input.inputMode = 'numeric';
        input.value = String(value);
        input.title = hint;
        input.addEventListener('change', () => void saveNoteNumber(key, input, hostId, status));
        label.append(h('span', 'sbstory-codex-field-label', labelText), input);
        return label;
    };
    row.append(
        make('Depth', 'sbstory-note-depth', NOTE_KEYS.depth, readNoteNumber(getAuthorsNoteDepth, 4), 'extension_floating_depth', 'How many messages from the end the note sits.'),
        make('Every N replies', 'sbstory-note-interval', NOTE_KEYS.interval, readNoteNumber(getAuthorsNoteInterval, 1), 'extension_floating_interval', 'Insert the note every N replies. 0 turns it off.'),
    );
    return row;
}

async function saveNoteNumber(key, input, hostId, status) {
    const context = api.ctx();
    if (!context.chatMetadata) {
        if (status) status.textContent = 'Open a chat to keep a note.';
        return;
    }
    const value = Math.abs(Math.trunc(Number(input.value) || 0));
    input.value = String(value);
    const host = document.getElementById(hostId);
    if (host) {
        host.value = String(value);
        host.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
        context.chatMetadata[key] = value;
        await context.saveMetadata();
        setFloatingPrompt();
    }
    if (status) status.textContent = key === NOTE_KEYS.depth ? `Note depth set to ${value}.` : value ? `The note joins every ${value === 1 ? 'reply' : `${value} replies`}.` : 'The note is paused.';
}

/** Mewmory inspection and controls for another panel, such as the Librarian's Memory tab. */
export function renderMewmoryControls(container) {
    const section = h('section', 'sbstory-memory');
    container.replaceChildren(section);
    void drawMemory(section);
    return section;
}

/** Lorebook entries already loaded for the Codex, for other Story Studio tools. */
export async function getLoreEntries({ fresh = false } = {}) {
    const who = source();
    await loadEntries({ fresh });
    assertCurrentSource(who, api.ctx());
    return entries;
}

async function saveNote(value, status) {
    const context = api.ctx();
    if (!context.chatMetadata) {
        if (status) status.textContent = 'Open a chat to keep a note.';
        return;
    }
    context.chatMetadata[NOTE_KEYS.prompt] = value;
    await context.saveMetadata();
    setFloatingPrompt();
    if (status) status.textContent = value.trim() ? 'Note saved.' : 'Note cleared.';
}

async function drawMemory(target) {
    target.replaceChildren();
    if (api.isBlankStory()) {
        target.append(h('p', 'sbstory-codex-note', 'Mewmory needs a story with a character, so it has nothing to attach to here.'));
        return;
    }
    if (mewmory.config?.enabled === false) {
        target.append(h('p', 'sbstory-codex-note', 'Mewmory is off. Turn it on in the Mewmory panel to collect names and facts from this chat.'));
        return;
    }
    if (!getMewmoryLocator()) {
        target.append(h('p', 'sbstory-codex-note', 'Open a chat to see its memories.'));
        return;
    }
    target.append(h('p', 'sbstory-codex-note', 'Loading memories...'));
    try {
        await refreshMewmory();
    } catch (error) {
        target.replaceChildren(h('p', 'sbstory-codex-note', 'Memories did not load. Check the connection and try again.'));
        return;
    }
    const view = mewmory.view;
    if (!view?.enabled) {
        target.replaceChildren(h('p', 'sbstory-codex-note', 'Memory is off for this chat. Turn it on in the Mewmory panel to collect names and facts.'));
        return;
    }
    memoryView = view;
    syncEntities();
    target.replaceChildren();
    const records = Array.isArray(view.entities) ? view.entities : [];
    const pinned = records.filter((record) => record.pinned === true).length;
    target.append(h('p', 'sbstory-codex-note', `${records.length} names and facts remembered, ${pinned} pinned.`));
    const list = h('div', 'sbstory-memory-list');
    for (const record of records.slice(0, MAX_LISTED_ENTRIES)) {
        const row = h('div', 'sbstory-memory-row');
        row.append(
            h('div', 'sbstory-memory-text'),
            h('div', 'sbstory-memory-actions'),
        );
        row.firstElementChild.append(h('strong', '', record.name || 'Memory'), h('span', '', String(record.text ?? '').slice(0, 200)));
        row.lastElementChild.append(
            button(record.pinned === true ? 'Unpin' : 'Pin', { className: 'sbstory-entity-pin', onClick: () => void memoryAction(record.id, record.pinned === true ? 'pin_off' : 'pin_on') }),
            button(record.excluded === true ? 'Use again' : 'Stop using', { className: 'sbstory-memory-exclude', onClick: () => void memoryAction(record.id, record.excluded === true ? 'exclude_off' : 'exclude_on') }),
        );
        list.append(row);
    }
    const story = h('div', 'sbstory-memory-story');
    const conflicts = h('div', 'sbstory-memory-conflicts');
    const check = button('Check now', { className: 'sbstory-memory-check', onClick: () => void drawConflicts(conflicts, check) });
    target.append(
        list,
        h('h4', 'sbstory-codex-heading', 'Story so far'),
        story,
        h('h4', 'sbstory-codex-heading', 'Contradictions'),
        h('p', 'sbstory-codex-note', 'Mewmory compares recent memories and lists pairs that cannot both be true. It uses one request to the Facts and events model and changes nothing.'),
        check,
        conflicts,
    );
    void drawStory(story);
}

function memoryLines(items, empty) {
    const list = h('ul', 'sbstory-memory-lines');
    for (const item of items.slice(0, MAX_LISTED_ENTRIES)) list.append(h('li', '', String(item?.text ?? '').slice(0, 240)));
    return items.length ? list : h('p', 'sbstory-codex-note', empty);
}

async function drawStory(target) {
    target.replaceChildren(h('p', 'sbstory-codex-note', 'Loading the story...'));
    try {
        const story = await requestMewmory('story', {});
        const events = Array.isArray(story?.recap?.events) ? story.recap.events : [];
        const promises = Array.isArray(story?.promises?.promises) ? story.promises.promises : [];
        target.replaceChildren(
            memoryLines(events, 'No events remembered yet.'),
            h('span', 'sbstory-codex-field-label', 'Open threads'),
            memoryLines(promises, 'No open threads.'),
        );
    } catch {
        target.replaceChildren(h('p', 'sbstory-codex-note', 'The story recap did not load.'));
    }
}

async function drawConflicts(target, trigger) {
    trigger.disabled = true;
    target.replaceChildren(h('p', 'sbstory-codex-note', 'Checking...'));
    try {
        const result = await requestMewmory('conflicts', {});
        const pairs = Array.isArray(result?.conflicts) ? result.conflicts : [];
        if (!pairs.length) {
            target.replaceChildren(h('p', 'sbstory-codex-note', 'No contradictions found.'));
            return;
        }
        const list = h('ul', 'sbstory-memory-lines');
        for (const pair of pairs) {
            const item = h('li', 'sbstory-memory-conflict');
            item.append(
                h('strong', '', String(pair?.explanation ?? 'These memories disagree.')),
                h('span', '', String(pair?.a?.text ?? '')),
                h('span', '', String(pair?.b?.text ?? '')),
            );
            list.append(item);
        }
        target.replaceChildren(list);
    } catch (error) {
        target.replaceChildren(h('p', 'sbstory-codex-note', error?.message || 'The check did not finish. Try again.'));
    } finally {
        trigger.disabled = false;
    }
}

async function memoryAction(id, action) {
    await run('Updating the memory', async () => {
        await changeMewmory('record/action', { id, action });
        await loadMemory();
        syncEntities();
        if (memoryNodes) drawMemory(memoryNodes.memory);
    });
}

// ---------------------------------------------------------------- lifecycle

export function mount(options = null) {
    if (options) configureCodex(options);
    provideWorkshopHost({
        getCodexContext: codexContext,
        getMemoryContext: memoryContext,
        saveToCodex: saveIdeaToCodex,
        sendToAuthorsNote: sendIdeaToAuthorsNote,
        getStoryCharacters: storyCharacters,
        checkPerson: currentPerson,
        getLoreEntries,
        renderMewmoryControls,
    });
    if (!stopCodex) {
        renderers.codex = renderCodex;
        stopCodex = registerInspectorPanel('codex', { render: renderCodex });
    }
    renderers.memory = renderMemory;
    if (!listeners) {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        document.addEventListener('mouseover', onMarkEvent, { ...options, capture: true });
        document.addEventListener('mouseout', onMarkEvent, { ...options, capture: true });
        document.addEventListener('click', onMarkEvent, { ...options, capture: true });
        document.getElementById('sbstory-tab-codex')?.addEventListener('click', () => void refreshCodexData(), options);
        document.getElementById('sbstory-tab-librarian')?.addEventListener('click', () => { if (memoryNodes && mountOf('memory')) void drawMemory(memoryNodes.memory); }, options);
        window.addEventListener('mewmory:updated', onMewmoryUpdated, options);
        document.addEventListener('scroll', () => { if (card && isFloatOpen(card)) hideCard(); }, { ...options, capture: true, passive: true });
        const { eventSource, eventTypes } = api.ctx() ?? {};
        const changes = ['WORLDINFO_UPDATED', 'WORLDINFO_DELETED', 'WORLDINFO_RENAMED', 'WORLDINFO_SETTINGS_UPDATED']
            .map(name => eventTypes?.[name]).filter(Boolean);
        const changed = () => {
            entriesLoaded = false;
            entriesRequest = null;
            if (!document.body.classList.contains('sbstory')) return;
            followCast();
            void refreshCodexData({ fresh: true });
        };
        for (const type of changes) eventSource?.on(type, changed);
        const loaded = eventTypes?.WORLDINFO_ENTRIES_LOADED;
        if (loaded) eventSource?.on(loaded, holdBackOffPeople);
        const stopPreparing = api.addRequestPreparer?.(settleCast);
        removeLoreListeners = () => {
            for (const type of changes) eventSource?.removeListener?.(type, changed);
            if (loaded) eventSource?.removeListener?.(loaded, holdBackOffPeople);
            stopPreparing?.();
        };
        listeners = controller;
    }
}

/** Called when the chat or its messages change: redraws highlights with the names already loaded. */
export function onChatChanged() {
    source();
    // Story tools such as the passage bar also change the chat; the card stays while its name is still on the page.
    if (!cardAnchor?.isConnected) hideCard();
    // A passage the host redrew (an edit closed, a swipe) lost its marks while the names stayed the same.
    renderEntityMarks();
    if (highlightOn()) scheduleDataRefresh();
}

export function unmount() {
    resetData();
    removeLoreListeners?.();
    removeLoreListeners = null;
    hideCard();
    stopCodex?.();
    stopCodex = null;
    memoryHost = null;
    listeners?.abort();
    listeners = null;
    window.clearTimeout(refreshTimer);
    refreshTimer = 0;
    lastRefresh = 0;
    entities = [];
    entries = [];
    memoryView = null;
    codexNodes = null;
    castChecked = null;
    memoryNodes = null;
    delete renderers.codex;
    delete renderers.memory;
}

export function getEntities() {
    return entities;
}
