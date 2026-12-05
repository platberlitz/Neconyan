/**
 * The Codex and Memory inspector panels, and the name highlights in the manuscript.
 *
 * Highlights are separate spans drawn around text that is already on screen. The
 * stored message (`chat[i].mes`) is never touched, so a highlight is removed by
 * unwrapping its span and nothing else changes.
 */
import * as api from './api.js';
import { openInspectorTab, registerInspectorPanel } from './studio.js';
import { MARK_CLASS, applyMarks, bookRows, entriesInBook, entryTitle, entityModel, forcedActivation, manuscriptTail, newEntryDraft, planMarks, splitKeyList, traceContext } from './codex-model.js';
import { entitySignature, lorebookEntities, mewmoryEntities, searchEntries } from './entities.js';
import { button, floatRoot, h, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat, unwrap } from './dom.js';
import { createWorldInfoEntry, getSortedEntries, loadWorldInfo, saveWorldInfo, selected_world_info, world_info } from '../../../../world-info.js';
import { listLorebookLinks } from '../../../../lorebook-links.js';
import { metadata_keys as NOTE_KEYS, setFloatingPrompt } from '../../../../authors-note.js';
import { resolveActiveAuthorsNote } from '../../../../authors-note-profiles.js';
import { changeMewmory, getMewmoryLocator, mewmory, refreshMewmory, requestMewmory } from '../../../../mewmory/index.js';

const HIGHLIGHT_SETTING = 'entityHighlight';
const MAX_LISTED_ENTRIES = 200;

const NOTE_SAVE_DELAY = 600;

export * from './codex-model.js';

// ---------------------------------------------------------------- module state

const renderers = {};
let stopCodex = null;
let stopMemory = null;
let listeners = null;
let card = null;
let cardAbort = null;
let cardTimer = 0;
let cardSticky = false;
let entities = [];
let entries = [];
let entriesRequest = null;
let memoryView = null;
let memoryRequest = null;
let filter = '';
let bookFilter = '';
let editing = null;
let noteTimer = 0;
let cardNoteTimer = 0;
let codexNodes = null;
let memoryNodes = null;

function mountOf(name) {
    return document.getElementById(`sbstory-inspector-${name}`);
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

/** With `fresh`, a load already running (started before a save) is followed by a new one. */
function loadEntries({ fresh = false } = {}) {
    if (entriesRequest && fresh) return entriesRequest.then(() => loadEntries());
    if (!entriesRequest) {
        entriesRequest = getSortedEntries()
            .then((list) => {
                entries = Array.isArray(list) ? list : [];
            })
            .catch((error) => {
                console.warn('[Story Mode] The lorebook entries did not load', error);
                entries = [];
            })
            .finally(() => {
                entriesRequest = null;
            });
    }
    return entriesRequest;
}

function loadMemory() {
    if (!getMewmoryLocator()) {
        memoryView = null;
        return Promise.resolve();
    }
    if (!memoryRequest) {
        memoryRequest = requestMewmory('inspect', {})
            .then((view) => {
                memoryView = view && typeof view === 'object' ? view : null;
            })
            .catch(() => {
                memoryView = null;
            })
            .finally(() => {
                memoryRequest = null;
            });
    }
    return memoryRequest;
}

/** Mewmory announces each refresh it makes, so reuse its unfiltered result rather than asking the server again. */
function onMewmoryUpdated() {
    if (!document.body.classList.contains('sbstory') || mewmory.loading) return;
    if (mewmory.view && Object.keys(mewmory.filters || {}).length === 0) {
        memoryView = mewmory.view;
        syncEntities();
        return;
    }
    if (mewmory.error) return;
    void loadMemory().then(syncEntities);
}

function syncEntities() {
    const next = [...lorebookEntities(entries), ...mewmoryEntities(memoryView?.entities)];
    const changed = entitySignature(next) !== entitySignature(entities);
    entities = next;
    if (changed) renderEntityMarks();
}

/** Loads lorebook entries and Mewmory names, then redraws highlights and the open panel. */
export async function refreshCodexData() {
    await Promise.all([loadEntries(), loadMemory()]);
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
}

function findEntity(id) {
    return entities.find((entity) => entity.id === id) ?? null;
}

function hideCard() {
    window.clearTimeout(cardTimer);
    cardSticky = false;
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
    card.append(
        h('div', 'sbstory-entity-head', '', {}),
        h('p', 'sbstory-entity-summary', model.summary || 'No notes yet.'),
        h('div', 'sbstory-entity-actions'),
    );
    const head = card.firstElementChild;
    head.append(h('strong', 'sbstory-entity-name', model.name), h('span', 'sbstory-entity-source', model.sourceLabel));
    const actions = card.lastElementChild;
    if (model.source === 'lorebook') {
        actions.append(button(model.constant ? 'Always on' : 'Force next reply', {
            title: 'Send this entry with the next reply, once.',
            className: 'sbstory-entity-activate',
            disabled: model.constant,
            onClick: () => forceActivate(model),
        }));
    } else {
        actions.append(button(model.pinned ? 'Unpin' : 'Pin', {
            title: model.pinned ? 'Stop keeping this memory in every reply.' : 'Keep this memory in every reply.',
            className: 'sbstory-entity-pin',
            onClick: () => pinMemory(model),
        }));
    }
    actions.append(button('Open in Codex', {
        className: 'sbstory-entity-open',
        onClick: () => {
            hideCard();
            openCodexFor(model.name);
        },
    }));
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `${model.name}: quick facts`);
    cardAbort?.();
    cardAbort = onDismiss(card, hideCard, { anchors: [span] });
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
    filter = String(name ?? '');
    openInspectorTab('codex');
    rerender('codex');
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

function visibleEntries() {
    const scoped = entriesInBook(entries, bookFilter);
    const found = searchEntries(scoped, filter);
    return { found, total: scoped.length };
}

function listCodexRows() {
    const nodes = codexNodes;
    if (!nodes) return;
    const { found, total } = visibleEntries();
    nodes.count.textContent = `${found.length} of ${total} entries`;
    nodes.list.replaceChildren();
    if (!entries.length) {
        nodes.list.append(h('p', 'sbstory-codex-note', 'No lorebook entries are active for this chat. Attach a book in World Info, or create one below.'));
        return;
    }
    if (!found.length) {
        nodes.list.append(h('p', 'sbstory-codex-note', 'Nothing matches this search.'));
        return;
    }
    for (const entry of found.slice(0, MAX_LISTED_ENTRIES)) {
        nodes.list.append(entryRow(entry));
    }
}

function entryRow(entry) {
    const row = h('div', 'sbstory-codex-row');
    row.dataset.sbstoryUid = String(entry.uid);
    row.dataset.sbstoryWorld = String(entry.world ?? '');
    if (editing && editing.world === entry.world && editing.uid === entry.uid) {
        row.classList.add('sbstory-codex-row-editing');
        row.append(editForm(entry));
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
    );
    if (entry.disable === true) row.classList.add('sbstory-codex-row-disabled');
    return row;
}

function editForm(entry) {
    const form = h('form', 'sbstory-codex-form');
    const keys = field('Keys (comma separated)', 'sbstory-codex-keys', (entry.key ?? []).join(', '));
    const secondary = field('Secondary keys', 'sbstory-codex-secondary', (entry.keysecondary ?? []).join(', '));
    const title = field('Title', 'sbstory-codex-title', entry.displayName || entry.comment || '');
    const content = field('Content', 'sbstory-codex-content', entry.content ?? '', true);
    const save = button('Save', { className: 'sbstory-codex-save' });
    save.type = 'submit';
    const cancel = button('Cancel', { className: 'sbstory-codex-cancel', onClick: () => { editing = null; listCodexRows(); } });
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
    if (close) editing = null;
    await loadEntries({ fresh: true });
    syncEntities();
    listCodexRows();
}

function updateTrace() {
    const nodes = codexNodes;
    if (!nodes) return;
    const rows = traceContext(entriesInBook(entries, bookFilter), manuscriptTail(api.ctx()?.chat));
    nodes.trace.replaceChildren();
    if (!rows.length) {
        nodes.trace.append(h('p', 'sbstory-codex-note', 'No entries to check. Add a book or an entry first.'));
        return;
    }
    for (const row of rows.filter((item) => item.active).slice(0, 12)) {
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

function targetBook() {
    return bookFilter || String(api.ctx()?.chatMetadata?.world_info ?? '').trim();
}

async function addEntry(keys, content) {
    const keyList = splitKeyList(keys.querySelector('input').value);
    const text = content.querySelector('textarea').value;
    if (!keyList.length || !text.trim()) throw new Error('Give the entry at least one key and some content.');
    const context = api.ctx();
    let book = targetBook();
    if (!book) {
        await context.executeSlashCommandsWithOptions('/getchatbook');
        book = String(context.chatMetadata?.world_info ?? '').trim();
        if (!book) throw new Error('The chat book was not created.');
    }
    const data = await loadWorldInfo(book);
    if (!data) throw new Error('The book did not open.');
    const entry = createWorldInfoEntry(book, data);
    if (!entry) throw new Error('The entry could not be added.');
    Object.assign(entry, newEntryDraft({ keys: keyList.join(', '), content: text }));
    if (await saveWorldInfo(book, data, true) === null) throw new Error('The book revision changed.');
    keys.querySelector('input').value = '';
    content.querySelector('textarea').value = '';
    await loadEntries({ fresh: true });
    syncEntities();
    listCodexRows();
    updateTrace();
}

function renderCodex(container) {
    const context = api.ctx();
    container.replaceChildren();
    const books = bookRows(
        listLorebookLinks({ cards: context.characterId != null ? [context.characters?.[context.characterId]].filter(Boolean) : [], charLore: world_info.charLore ?? [], chatLorebook: context.chatMetadata?.world_info ?? '' }),
        selected_world_info,
    );
    const search = h('input', 'sbstory-codex-search');
    search.type = 'search';
    search.placeholder = 'Search entries';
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
    cardInstruction.placeholder = 'Notes about how this character plays in Story Mode. They join every reply.';
    cardInstruction.addEventListener('input', () => {
        window.clearTimeout(cardNoteTimer);
        cardNoteTimer = window.setTimeout(() => void run('Saving the character notes', () => api.setCardConfig({ instruction: cardInstruction.value })), NOTE_SAVE_DELAY);
    });

    container.append(
        h('div', 'sbstory-codex-toolbar', '', {}),
        h('h4', 'sbstory-codex-heading', 'Active on next send'),
        h('p', 'sbstory-codex-note', 'Estimated from the end of the manuscript. The full World Info scan runs when you send.'),
        trace,
        h('h4', 'sbstory-codex-heading', 'Entries'),
        h('div', 'sbstory-codex-list-head', '', {}),
        bookList,
        list,
        h('h4', 'sbstory-codex-heading', 'Add an entry'),
        createControls(),
        character ? h('h4', 'sbstory-codex-heading', 'Character notes') : h('p', 'sbstory-codex-note', 'Open a character to edit its Story Mode notes.'),
        character ? cardInstruction : h('span', '', ''),
    );
    container.firstElementChild.append(search, highlightLabel);
    container.querySelector('.sbstory-codex-list-head').append(count);
    codexNodes = { list, trace, count };
    if (character) cardInstruction.addEventListener('blur', () => { window.clearTimeout(cardNoteTimer); void api.setCardConfig({ instruction: cardInstruction.value }).catch(toastError); });
    listCodexRows();
    updateTrace();
    if (!entries.length && !entriesRequest) void loadEntries().then(() => { syncEntities(); listCodexRows(); updateTrace(); });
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
        h('span', 'sbstory-codex-field-label', 'What joins the reply'),
        preview,
        status,
        h('h4', 'sbstory-codex-heading', 'Mewmory'),
        memory,
    );
    memoryNodes = { memory, status };
    drawMemory(memory);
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

export function mount() {
    if (!stopCodex) {
        renderers.codex = renderCodex;
        stopCodex = registerInspectorPanel('codex', { render: renderCodex });
    }
    if (!stopMemory) {
        renderers.memory = renderMemory;
        stopMemory = registerInspectorPanel('memory', { render: renderMemory });
    }
    if (!listeners) {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        document.addEventListener('mouseover', onMarkEvent, { ...options, capture: true });
        document.addEventListener('mouseout', onMarkEvent, { ...options, capture: true });
        document.addEventListener('click', onMarkEvent, { ...options, capture: true });
        document.getElementById('sbstory-tab-codex')?.addEventListener('click', () => void refreshCodexData(), options);
        document.getElementById('sbstory-tab-memory')?.addEventListener('click', () => { if (memoryNodes) void drawMemory(memoryNodes.memory); }, options);
        window.addEventListener('mewmory:updated', onMewmoryUpdated, options);
        document.addEventListener('scroll', () => { if (card && isFloatOpen(card)) hideCard(); }, { ...options, capture: true, passive: true });
        listeners = controller;
    }
}

/** Called when the chat or its messages change: redraws highlights with the names already loaded. */
export function onChatChanged() {
    hideCard();
    if (highlightOn()) scheduleDataRefresh();
    else renderEntityMarks();
}

export function unmount() {
    hideCard();
    stopCodex?.();
    stopMemory?.();
    stopCodex = null;
    stopMemory = null;
    listeners?.abort();
    listeners = null;
    window.clearTimeout(refreshTimer);
    refreshTimer = 0;
    lastRefresh = 0;
    entities = [];
    entries = [];
    memoryView = null;
    codexNodes = null;
    memoryNodes = null;
    delete renderers.codex;
    delete renderers.memory;
}

export function getEntities() {
    return entities;
}
