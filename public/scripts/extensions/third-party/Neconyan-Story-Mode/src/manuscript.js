/**
 * The manuscript layer: chapter headings, scene breaks and scene beats drawn
 * inside the manuscript, the Outline & Binder lists, and the beat draft card.
 *
 * Every structural node lives inside the passage (`.mes`) it is anchored to, so
 * `#chat` keeps holding only messages. Rendering is idempotent: a node is only
 * rebuilt when its signature changes, so repeated stamps leave the page alone.
 *
 * Structure is stored as small metadata records in chat_metadata.story_mode
 * (`outline` and `beats`); no prose is ever copied there.
 */
import * as api from './api.js';
import { isHomeVisible } from './dom.js';
import { BODY_CLASS, countWords } from './core.js';
import { getCurrentLocale, translate } from '../../../../i18n.js';
import { formatLocalizedCount } from '../../../../localization-format.js';
import {
    BINDER_MOUNTS, addEntry, applyBinderView, buildOutlineTree, ensureBinderViews, newEntryId, normalizeBinderView,
    removeEntry, renameEntry, syncOutline,
} from './binder.js';
import {
    BEAT_LENGTHS, DEFAULT_BEAT_LENGTH, acceptBeat, addBeat, beatDirection, beatPosition, beatSummary, dismissBeat,
    getBeat, mergeBeatText, moveBeat, pendingBeatAt, reopenBeat, setBeatStatus, updateBeat,
} from './beats.js';
import { captureSource, sourceIsCurrent } from './state-contract.js';
import { archivePassage, cachedArchive, loadArchive, renderArchive, resetArchiveCache } from './archive.js';
import { createTimelineBranch, renderTimelines } from './timelines.js';
import { setPassageActions } from './variations.js';
import { closePanes, isDesktopLayout, refreshStudio } from './studio.js';

export const MANUSCRIPT_MOUNTS = Object.freeze({
    draft: 'sbstory-beat-draft',
    outline: 'sbstory-outline',
    beatsList: 'sbstory-beats-list',
});

const HEADING_CLASS = { chapter: 'sbstory-chapter', scene: 'sbstory-scene' };
const HEADING_LABEL = { chapter: 'Chapter', scene: 'Scene' };

let draft = null;
let renaming = null;
let controller = null;
let saves = Promise.resolve();
let binderView = 'outline';
let archiveLoading = null;
const expandedBeats = new Set();

function h(tag, className = '', text = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        node.setAttribute(key, value === true ? '' : String(value));
    }
    return node;
}

function label(text, key) {
    return translate(text, `scoped.story_mode.${key}`);
}

function wordsLabel(words) {
    return formatLocalizedCount(words, getCurrentLocale(), {
        one: () => translate('${0} word', 'scoped.story_mode.word_count_one'),
        many: () => translate('${0} words', 'scoped.story_mode.word_count_many'),
        other: () => translate('Word count: ${0}', 'scoped.story_mode.word_count_other'),
    });
}

function toolButton(text, icon, attrs) {
    const node = h('button', 'menu_button sbstory-mini', '', { type: 'button', 'aria-label': text, title: text, ...attrs });
    node.append(h('i', `fa-solid ${icon}`, '', { 'aria-hidden': 'true' }));
    node.addEventListener('mousedown', (event) => event.preventDefault());
    return node;
}

/** Serialises metadata saves so two quick actions cannot overwrite each other. */
function saveMeta(patch) {
    saves = saves.then(() => api.updateStoryMeta(patch)).catch((error) => {
        console.error('[Story Mode] story structure was not saved', error);
        api.toast('error', 'The story structure could not be saved. Try again.');
        return false;
    });
    return saves;
}

function storyMeta() {
    return typeof api.getStoryMeta === 'function' ? api.getStoryMeta() : { outline: [], beats: [], paper: null };
}

// One repair save per outline state: a save that keeps failing is not tried
// again, and does not toast again, until the outline or the chat has changed.
const repair = { signature: null, length: 0, failed: false };

function persistRepair(outline, signature, length) {
    if (repair.signature === signature && (!repair.failed || repair.length === length)) return;
    Object.assign(repair, { signature, length, failed: false });
    void saveMeta({ outline }).then((saved) => {
        if (repair.signature === signature) repair.failed = saved === false;
    });
}

function lastIndex() {
    const chat = api.ctx()?.chat;
    return Array.isArray(chat) && chat.length ? chat.length - 1 : -1;
}

function messageEl(index) {
    return document.querySelector(`#chat .mes[mesid="${index}"]`);
}

function busy() {
    return typeof api.isBusy === 'function' && api.isBusy();
}

// ---------------------------------------------------------------- the pass

/**
 * One idempotent pass over the manuscript and the binder. Runs after every
 * stamp: it repairs heading anchors, places or updates the inline nodes and
 * redraws the Outline & Binder lists when their content changed.
 */
export function renderAll() {
    if (!document.body.classList.contains(BODY_CLASS) || typeof api.getStoryMeta !== 'function') {
        return;
    }
    const context = api.ctx();
    const chat = context?.chat;
    if (!Array.isArray(chat)) {
        return;
    }
    bindManuscript();
    const meta = storyMeta();
    const outline = syncOutline(meta.outline, chat);
    const repaired = JSON.stringify(outline);
    if (repaired !== JSON.stringify(meta.outline)) {
        persistRepair(outline, repaired, chat.length);
    }
    const tree = buildOutlineTree(outline, chat, { locale: getCurrentLocale(), countWords });
    renderHeadings(outline, tree);
    renderBeats(meta.beats);
    renderAddBeat(meta.beats);
    renderBinder(outline, tree, meta.beats);
    refreshStudio(context);
}

// ---------------------------------------------------------------- headings

function headingNode(entry, words) {
    const node = h(entry.kind === 'chapter' ? 'header' : 'div', HEADING_CLASS[entry.kind], '', { 'data-sbstory-entry': entry.id });
    node.append(h('span', 'sbstory-heading-kind', label(HEADING_LABEL[entry.kind], `heading_${entry.kind}`)));
    node.append(h(entry.kind === 'chapter' ? 'h2' : 'span', 'sbstory-heading-title', entry.title));
    if (entry.kind === 'chapter' && words !== null) {
        node.append(h('span', 'sbstory-heading-count', wordsLabel(words)));
    }
    return node;
}

function headingWords(tree) {
    const words = new Map();
    for (const chapter of tree.chapters) {
        words.set(chapter.entry.id, chapter.words);
        for (const scene of chapter.scenes) words.set(scene.entry.id, scene.words);
    }
    for (const scene of tree.loose) words.set(scene.entry.id, scene.words);
    return words;
}

/**
 * Places each heading above the passage it is anchored to, in outline order:
 * the chapter, then its scenes. A node changes only when its entry or count
 * changed, and nothing moves while the headings are already in order.
 */
function renderHeadings(outline, tree) {
    const words = headingWords(tree);
    const anchored = new Map();
    for (const entry of outline) {
        const group = anchored.get(entry.anchor);
        if (group) group.push(entry);
        else anchored.set(entry.anchor, [entry]);
    }
    const present = new Set();
    for (const [anchor, entries] of anchored) {
        const mes = messageEl(anchor);
        if (!mes) continue;
        for (const entry of entries) present.add(entry.id);
        const current = mes.querySelectorAll(':scope > [data-sbstory-entry]');
        const ordered = entries.every((entry, index) => current[index]?.dataset.sbstoryEntry === entry.id);
        // Out of order: every heading goes back above the passage, in outline order.
        const top = ordered ? null : ([...mes.children].find((child) => !child.hasAttribute('data-sbstory-entry')) ?? null);
        entries.forEach((entry, index) => {
            const count = words.get(entry.id) ?? null;
            const signature = `${entry.kind}|${entry.title}|${count ?? ''}`;
            let node = ordered ? current[index] : mes.querySelector(`:scope > [data-sbstory-entry="${entry.id}"]`);
            if (!node || node.dataset.sbstoryKey !== signature) {
                const fresh = headingNode(entry, count);
                fresh.dataset.sbstoryKey = signature;
                node?.replaceWith(fresh);
                node = fresh;
            }
            if (!ordered) mes.insertBefore(node, top);
        });
    }
    for (const node of document.querySelectorAll('#chat .mes > [data-sbstory-entry]')) {
        if (!present.has(node.dataset.sbstoryEntry)) node.remove();
    }
}

// ---------------------------------------------------------------- beats

function beatNode(beat, position = { index: 0, count: 1 }) {
    const node = h('div', `sbstory-beat sbstory-beat-${beat.status}${beat.accepted ? ' sbstory-beat-accepted' : ''}`, '', { 'data-sbstory-beat': beat.id });
    const pending = beat.status === 'pending';
    if (!pending) {
        const pill = h('button', 'menu_button sbstory-beat-pill', '', {
            type: 'button', 'aria-expanded': 'false', 'data-sbstory-beat-do': 'expand', 'data-i18n-ignore': '',
            title: label('Show beat', 'beat_show'),
        });
        pill.append(
            h('i', 'fa-solid fa-flag', '', { 'aria-hidden': 'true' }),
            h('span', 'sbstory-beat-label', label('Beat', 'beat')),
            h('span', 'sbstory-beat-summary', beatSummary(beat.text)),
        );
        node.append(pill);
    }
    const body = h('div', 'sbstory-beat-body', '', { hidden: !pending });
    body.append(h('span', 'sbstory-beat-text', beat.text));
    const length = BEAT_LENGTHS[beat.length];
    if (pending && length?.words) {
        body.append(h('span', 'sbstory-beat-length', `~${length.words}w`));
    }
    const actions = h('span', 'sbstory-beat-actions');
    if (pending) {
        const write = toolButton(label('Generate Beat', 'generate_beat'), 'fa-feather-pointed', { 'data-sbstory-beat-do': 'run' });
        write.append(h('span', 'sbstory-btn-label', label('Write', 'beat_write')));
        write.classList.add('menu_button_primary', 'sbstory-beat-write');
        actions.append(write);
    } else if (!beat.accepted) {
        actions.append(toolButton(label('Re-run beat', 'beat_rerun'), 'fa-rotate-left', { 'data-sbstory-beat-do': 'rerun' }));
    }
    if (pending || (beat.status === 'written' && !beat.accepted)) {
        actions.append(toolButton(label('Accept beat', 'beat_accept'), 'fa-check', { 'data-sbstory-beat-do': 'accept' }));
    }
    if (pending) {
        actions.append(toolButton(label('Dismiss beat', 'beat_dismiss'), 'fa-xmark', { 'data-sbstory-beat-do': 'dismiss' }));
    }
    if (position.count > 1) {
        actions.append(
            toolButton(label('Move beat up', 'beat_up'), 'fa-arrow-up', { 'data-sbstory-beat-do': 'up', disabled: position.index === 0 }),
            toolButton(label('Move beat down', 'beat_down'), 'fa-arrow-down', { 'data-sbstory-beat-do': 'down', disabled: position.index >= position.count - 1 }),
        );
    }
    actions.append(
        toolButton(label('Edit beat', 'beat_edit'), 'fa-pen', { 'data-sbstory-beat-do': 'edit' }),
        toolButton(
            label(pending || beat.status === 'written' ? 'Archive beat' : 'Restore beat', pending || beat.status === 'written' ? 'beat_archive' : 'beat_restore'),
            pending || beat.status === 'written' ? 'fa-box-archive' : 'fa-box-open',
            { 'data-sbstory-beat-do': 'archive' },
        ),
    );
    body.append(actions);
    node.append(body);
    if (!pending) {
        setBeatOpen(node, expandedBeats.has(beat.id));
    }
    return node;
}

function setBeatOpen(node, open) {
    const pill = node.querySelector('[data-sbstory-beat-do="expand"]');
    const body = node.querySelector('.sbstory-beat-body');
    if (!pill || !body) return;
    pill.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    node.classList.toggle('sbstory-beat-collapsed', !open);
}

function renderBeats(beats) {
    const present = new Set();
    for (const beat of beats) {
        const mes = messageEl(beat.anchor);
        if (!mes) continue;
        present.add(beat.id);
        const position = beatPosition(beats, beat.id);
        const signature = `${beat.status}|${beat.accepted === true}|${beat.text}|${beat.length}|${expandedBeats.has(beat.id)}|${draft?.id === beat.id}|${position.index}/${position.count}`;
        const node = mes.querySelector(`:scope > [data-sbstory-beat="${beat.id}"]`);
        if (!node) {
            const fresh = beatNode(beat, position);
            fresh.dataset.sbstoryKey = signature;
            mes.append(fresh);
        } else if (node.dataset.sbstoryKey !== signature) {
            const fresh = beatNode(beat, position);
            fresh.dataset.sbstoryKey = signature;
            node.replaceWith(fresh);
        }
    }
    // Keep sibling beats in their planned order inside the passage.
    const anchors = new Set(beats.map((beat) => beat.anchor));
    for (const anchor of anchors) {
        const mes = messageEl(anchor);
        if (!mes) continue;
        const wanted = beats.filter((beat) => beat.anchor === anchor).map((beat) => beat.id);
        const nodes = [...mes.querySelectorAll(':scope > [data-sbstory-beat]')];
        const order = nodes.map((node) => node.dataset.sbstoryBeat).filter((id) => wanted.includes(id));
        if (order.join('\n') === wanted.filter((id) => order.includes(id)).join('\n')) continue;
        for (const id of wanted) {
            const node = nodes.find((item) => item.dataset.sbstoryBeat === id);
            if (node) mes.append(node);
        }
    }
    for (const node of document.querySelectorAll('#chat .mes > [data-sbstory-beat]')) {
        if (!present.has(node.dataset.sbstoryBeat)) node.remove();
    }
}

/** The `+ Beat` button sits at the very end of the manuscript, on every screen size. */
function renderAddBeat(beats) {
    const last = lastIndex();
    const mes = last >= 0 ? messageEl(last) : null;
    const wanted = mes && !draft && !busy() ? `${last}` : null;
    let node = document.querySelector('#chat .mes > .sbstory-beat-add');
    if (wanted === null) {
        node?.remove();
        return;
    }
    if (!node || node.parentElement !== mes) {
        node?.remove();
        node = h('button', 'menu_button sbstory-beat-add', '', {
            type: 'button', 'data-sbstory-beat-do': 'add', 'data-i18n-ignore': '',
            title: label('Describe what happens next', 'beat_add_title'), 'aria-haspopup': 'dialog',
        });
        node.append(h('span', 'sbstory-btn-label', label('+ Beat', 'beat_add')));
        mes.append(node);
    }
    // A beat planned after the button existed lands below it; the button returns to the end.
    if (mes.lastElementChild !== node) mes.append(node);
    if (node.dataset.sbstoryKey !== wanted) node.dataset.sbstoryKey = wanted;
}

// ---------------------------------------------------------------- binder lists

function setBlock(node, signature, build) {
    if (node.dataset.sbstoryKey === signature) {
        return;
    }
    node.replaceChildren(...build());
    node.dataset.sbstoryKey = signature;
}

function entryRow(node) {
    const { entry, words, compacted } = node;
    const row = h('div', `sbstory-entry sbstory-entry-${entry.kind}${compacted ? ' sbstory-entry-compacted' : ''}`, '', { 'data-sbstory-entry-row': entry.id, 'data-sbstory-anchor': entry.anchor });
    if (renaming === entry.id) {
        const input = h('input', 'text_pole sbstory-entry-rename', '', {
            value: entry.title, maxlength: '120', 'aria-label': label(`${HEADING_LABEL[entry.kind]} title`, `heading_title_${entry.kind}`), 'data-sbstory-rename': entry.id,
        });
        row.append(input);
        return row;
    }
    const jump = h('button', 'menu_button sbstory-entry-jump', '', {
        type: 'button', 'data-sbstory-do': 'jump', 'data-sbstory-index': entry.anchor, 'data-i18n-ignore': '',
        title: label('Go to this passage', 'jump'),
    });
    jump.append(
        h('span', 'sbstory-entry-kind', label(HEADING_LABEL[entry.kind], `heading_${entry.kind}`)),
        h('span', 'sbstory-entry-title', entry.title),
        h('span', 'sbstory-entry-count', wordsLabel(words)),
    );
    if (compacted) {
        jump.append(h('span', 'sbstory-entry-badge', label('Compacted', 'compacted'), { title: label('Hidden from the model but still part of the manuscript', 'compacted_title') }));
    }
    const tools = h('span', 'sbstory-entry-tools');
    tools.append(
        toolButton(label('Rename', 'rename'), 'fa-pen', { 'data-sbstory-do': 'rename', 'data-sbstory-entry-id': entry.id }),
        toolButton(label('Remove', 'remove'), 'fa-xmark', { 'data-sbstory-do': 'remove', 'data-sbstory-entry-id': entry.id }),
    );
    row.append(jump, tools);
    return row;
}

/** Outline | Timelines | Archive (N): one view of the binder at a time. */
function renderBinderViews() {
    const binder = document.getElementById('sbstory-binder');
    if (!binder) return;
    const panels = ensureBinderViews(binder);
    const source = captureSource(api.ctx());
    if (source.locator.chatId && archiveLoading !== source.key) {
        archiveLoading = source.key;
        void loadArchive({ source }).then(() => {
            if (sourceIsCurrent(source, api.ctx()) && document.body.classList.contains(BODY_CLASS)) {
                applyBinderView(binder, binderView, { archived: cachedArchive().length });
            }
        }).catch(() => { /* Opening the Archive panel retries and displays the failure. */ });
    }
    const archived = cachedArchive().length;
    applyBinderView(binder, binderView, { archived });
    if (binderView === 'timelines') {
        void renderTimelines(panels.timelines);
    } else if (binderView === 'archive') {
        void renderArchive(panels.archive, { onChange: renderAll });
    }
}

function setBinderView(view) {
    binderView = normalizeBinderView(view);
    if (binderView === 'timelines') {
        const panel = document.getElementById(BINDER_MOUNTS.timelines);
        if (panel) delete panel.dataset.sbstoryKey;
    }
    renderAll();
}

function renderBinder(outline, tree, beats) {
    renderBinderViews();
    const list = document.getElementById(MANUSCRIPT_MOUNTS.outline);
    if (list) {
        const headings = [...tree.chapters, ...tree.chapters.flatMap(chapter => chapter.scenes), ...tree.loose];
        const signature = JSON.stringify([outline, renaming, headings.map(item => [item.words, item.compacted]), api.ctx().getCurrentLocale?.()]);
        setBlock(list, signature, () => {
            const rows = [];
            for (const chapter of tree.chapters) {
                rows.push(entryRow(chapter));
                for (const scene of chapter.scenes) {
                    const wrapped = entryRow(scene);
                    wrapped.classList.add('sbstory-entry-nested');
                    rows.push(wrapped);
                }
            }
            for (const scene of tree.loose) {
                const wrapped = entryRow(scene);
                wrapped.classList.add('sbstory-entry-nested');
                rows.push(wrapped);
            }
            if (!rows.length) {
                rows.push(h('p', 'sbstory-empty', label('No chapters yet. Add a chapter or scene to start the outline.', 'outline_empty')));
            }
            return rows;
        });
        queueMicrotask(() => focusRename(list));
    }
    const beatList = document.getElementById(MANUSCRIPT_MOUNTS.beatsList);
    if (beatList) {
        setBlock(beatList, JSON.stringify(beats.filter(beat => beat.status !== 'archived')), () => {
            const rows = [];
            for (const beat of beats) {
                if (beat.status === 'archived') continue;
                const row = h('button', `menu_button sbstory-beat-row sbstory-beat-row-${beat.status}`, '', {
                    type: 'button', 'data-sbstory-do': 'jump', 'data-sbstory-index': beat.anchor, 'data-i18n-ignore': '',
                    title: label('Go to this beat', 'jump'),
                });
                row.append(h('i', `fa-solid ${beat.status === 'pending' ? 'fa-flag' : 'fa-check'}`, '', { 'aria-hidden': 'true' }), h('span', 'sbstory-beat-summary', beatSummary(beat.text, 80)));
                rows.push(row);
            }
            if (!rows.length) {
                rows.push(h('p', 'sbstory-empty', label('No scene beats yet. Press + Beat at the end of the manuscript.', 'beats_empty')));
            }
            return rows;
        });
    }
}

function focusRename(list) {
    const input = list.querySelector('[data-sbstory-rename]');
    if (input && document.activeElement !== input) {
        input.focus();
        input.select();
    }
}

/** Scrolls the manuscript to a passage and closes the slide-over panes on smaller screens. */
export function jumpToAnchor(index) {
    const mes = messageEl(index);
    if (!mes) {
        api.toast('info', 'That passage is not on screen. Scroll to it first.');
        return false;
    }
    mes.scrollIntoView({ block: 'start', behavior: 'instant' });
    if (!isDesktopLayout()) closePanes();
    for (const row of document.querySelectorAll('#sbstory-binder [data-sbstory-entry-row]')) {
        const here = row.dataset.sbstoryAnchor === String(index);
        if (here) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
    }
    return true;
}

// ---------------------------------------------------------------- actions

function addHeading(kind) {
    if (busy()) return;
    const anchor = lastIndex();
    if (anchor < 0) {
        api.toast('info', 'Write a passage first, then add headings above it.');
        return;
    }
    const meta = storyMeta();
    const parent = kind === 'scene'
        ? [...meta.outline].reverse().find((entry) => entry.kind === 'chapter' && entry.anchor <= anchor)?.id ?? null
        : null;
    const count = meta.outline.filter((entry) => entry.kind === kind).length + 1;
    const id = newEntryId(kind);
    const outline = addEntry(meta.outline, { id, kind, title: `${HEADING_LABEL[kind]} ${count}`, anchor, parent });
    renaming = id;
    void saveMeta({ outline }).then(renderAll);
}

function commitRename(input, cancel) {
    const id = input?.dataset.sbstoryRename;
    if (input) delete input.dataset.sbstoryRename;
    renaming = null;
    if (!id) return;
    if (!cancel) {
        const title = input.value.trim();
        const outline = title ? renameEntry(storyMeta().outline, id, title) : removeEntry(storyMeta().outline, id);
        void saveMeta({ outline }).then(renderAll);
    }
    renderAll();
}

/** Opens the draft card: for a new beat under the last passage, or to edit an existing one. */
export function openBeatDraft(beatId = null) {
    if (busy()) return;
    const beat = beatId ? getBeat(storyMeta().beats, beatId) : null;
    if (beatId && !beat) return;
    const anchor = beat?.anchor ?? lastIndex();
    if (anchor < 0) {
        api.toast('info', 'Write a passage first, then plan the next one with a beat.');
        return;
    }
    const card = ensureDraftCard();
    if (!card) return;
    draft = { id: beat?.id ?? null, anchor, length: beat?.length ?? DEFAULT_BEAT_LENGTH };
    const input = document.getElementById('sbstory-beat-text');
    input.value = beat?.text ?? '';
    syncDraft();
    card.hidden = false;
    renderAddBeat(storyMeta().beats);
    renderBeats(storyMeta().beats);
    input.focus();
}

/**
 * Adds text (from the Workshop) to the Scene Beat draft on its own line, opening a new
 * draft under the last passage when none is open. Throws when no draft can be opened.
 */
export function insertIntoBeat(text) {
    const addition = String(text ?? '').trim();
    if (!addition) return false;
    if (busy()) throw new Error('Wait for the story to finish writing, then try again.');
    const card = document.getElementById(MANUSCRIPT_MOUNTS.draft);
    if (!draft || !card || card.hidden) openBeatDraft();
    const input = document.getElementById('sbstory-beat-text');
    if (!draft || !input) throw new Error('The Scene Beat draft is not open.');
    input.value = mergeBeatText(input.value, addition);
    syncDraft();
    if (!isDesktopLayout()) closePanes();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
}

export function closeDraft() {
    draft = null;
    const card = document.getElementById(MANUSCRIPT_MOUNTS.draft);
    if (card) card.hidden = true;
    renderAddBeat(storyMeta().beats);
    renderBeats(storyMeta().beats);
}

function ensureDraftCard() {
    let card = document.getElementById(MANUSCRIPT_MOUNTS.draft);
    if (card) return card;
    const holder = document.getElementById('form_sheld');
    const form = document.getElementById('send_form');
    if (!holder || !form) return null;
    card = h('section', 'sbstory-draft', '', { id: MANUSCRIPT_MOUNTS.draft, role: 'dialog', 'aria-label': label('Scene beat', 'beat'), 'data-i18n-ignore': '' });
    const head = h('div', 'sbstory-draft-head');
    head.append(h('strong', '', label('Scene beat', 'beat')));
    const close = toolButton(label('Close', 'close'), 'fa-xmark', { 'data-sbstory-draft-do': 'cancel' });
    head.append(close);
    const input = h('textarea', 'text_pole sbstory-draft-text', '', {
        id: 'sbstory-beat-text', rows: '3', placeholder: label('Describe what happens next', 'beat_placeholder'),
    });
    input.addEventListener('input', syncDraft);
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void generateBeat();
        }
    });
    const lengths = h('div', 'sbstory-draft-lengths', '', { role: 'group', 'aria-label': label('Target length', 'beat_length') });
    for (const length of Object.values(BEAT_LENGTHS)) {
        lengths.append(h('button', 'menu_button sbstory-chip', '', {
            type: 'button', 'data-sbstory-length': length.id, 'aria-pressed': 'false', 'data-i18n-ignore': '',
            title: length.words ? `~${length.words}w` : label('Use the length set in Story Mode settings', 'beat_length_preset'),
        }));
    }
    const actions = h('div', 'sbstory-draft-actions');
    const queue = h('button', 'menu_button sbstory-draft-queue', '', { type: 'button', 'data-sbstory-draft-do': 'queue' });
    const generate = h('button', 'menu_button menu_button_primary sbstory-draft-generate', '', { type: 'button', 'data-sbstory-draft-do': 'generate' });
    actions.append(queue, generate);
    card.append(head, input, lengths, actions);
    form.parentElement.insertBefore(card, form);
    return card;
}

function syncDraft() {
    if (!draft) return;
    const card = document.getElementById(MANUSCRIPT_MOUNTS.draft);
    if (!card) return;
    for (const chip of card.querySelectorAll('[data-sbstory-length]')) {
        const name = chip.querySelector('.sbstory-chip-label');
        const length = BEAT_LENGTHS[chip.dataset.sbstoryLength];
        const text = length.words ? `~${length.words}w` : label('Preset', 'beat_length_preset');
        if (name) name.textContent = text; else chip.textContent = text;
        chip.setAttribute('aria-pressed', String(chip.dataset.sbstoryLength === draft.length));
    }
    const editing = draft.id !== null;
    card.querySelector('.sbstory-draft-queue').textContent = editing ? label('Save beat', 'beat_save') : label('Add to plan', 'beat_queue');
    card.querySelector('.sbstory-draft-generate').textContent = label('Generate Beat', 'generate_beat');
}

/**
 * Saves the open draft as a pending beat and writes its passage through the
 * normal continuation (a one-passage direction, never a user bubble).
 */
export async function generateBeat(beatId = null) {
    if (busy()) return;
    let beats = storyMeta().beats;
    let beat = beatId ? getBeat(beats, beatId) : null;
    if (draft) {
        const text = document.getElementById('sbstory-beat-text')?.value.trim() ?? '';
        if (!text) {
            api.toast('info', 'Write what happens in this beat first.');
            return;
        }
        beats = draft.id === null
            ? addBeat(beats, { text, anchor: draft.anchor, length: draft.length })
            : updateBeat(beats, draft.id, { text, anchor: draft.anchor, length: draft.length });
        const saved = await saveMeta({ beats });
        if (saved === false) return;
        beat = draft.id === null ? pendingBeatAt(storyMeta().beats, draft.anchor) : getBeat(storyMeta().beats, draft.id);
        closeDraft();
    }
    if (!beat || beat.status === 'archived') return;
    const anchor = lastIndex();
    if (beat.anchor !== anchor) {
        beats = updateBeat(storyMeta().beats, beat.id, { anchor });
        const saved = await saveMeta({ beats });
        if (saved === false) return;
        beat = { ...beat, anchor };
    }
    renderAll();
    await api.continueStory({ hasText: false, direction: beatDirection(beat), beatId: beat.id });
}

/** After a passage is written, the beat that asked for it collapses into its pill. */
export function settleBeat(action) {
    if (!action?.success || !Number.isInteger(action.mesid) || action.mesid < 0 || typeof api.getStoryMeta !== 'function') return;
    const beats = storyMeta().beats;
    const index = action.mesid;
    const written = beats.filter((beat) => beat.status === 'pending' && (
        beat.id === action.beatId
        || (beat.anchor === index && beatDirection(beat) === action.direction)
    ));
    if (!written.length) return;
    const ids = new Set(written.map((beat) => beat.id));
    const next = beats.map((beat) => (ids.has(beat.id) ? { ...beat, status: 'written', written: index } : beat));
    void saveMeta({ beats: next }).then(renderAll);
}

function onBeatAction(button) {
    const node = button.closest('[data-sbstory-beat]');
    const id = node?.dataset.sbstoryBeat;
    const beats = storyMeta().beats;
    switch (button.dataset.sbstoryBeatDo) {
        case 'add':
            openBeatDraft();
            break;
        case 'run':
            void generateBeat(id);
            break;
        case 'expand': {
            const open = button.getAttribute('aria-expanded') !== 'true';
            if (id) {
                if (open) expandedBeats.add(id); else expandedBeats.delete(id);
            }
            setBeatOpen(node, open);
            break;
        }
        case 'edit':
            openBeatDraft(id);
            break;
        case 'rerun':
            if (id) void saveMeta({ beats: reopenBeat(beats, id) }).then(() => generateBeat(id));
            break;
        case 'archive':
            if (id) {
                const beat = getBeat(beats, id);
                void saveMeta({ beats: setBeatStatus(beats, id, beat?.status === 'archived' ? 'pending' : 'archived', { anchor: beat?.anchor }) }).then(renderAll);
            }
            break;
        case 'accept':
            if (id) void saveMeta({ beats: acceptBeat(beats, id) }).then(renderAll);
            break;
        case 'dismiss':
            if (id) {
                expandedBeats.delete(id);
                void saveMeta({ beats: dismissBeat(beats, id) }).then(renderAll);
            }
            break;
        case 'up':
        case 'down':
            if (id) void saveMeta({ beats: moveBeat(beats, id, button.dataset.sbstoryBeatDo === 'up' ? -1 : 1) }).then(renderAll);
            break;
        default:
            break;
    }
}

function onBinderAction(button) {
    switch (button.dataset.sbstoryDo) {
        case 'jump':
            jumpToAnchor(Number(button.dataset.sbstoryIndex));
            break;
        case 'rename':
            renaming = button.dataset.sbstoryEntryId;
            renderAll();
            break;
        case 'remove':
            if (busy()) break;
            void saveMeta({ outline: removeEntry(storyMeta().outline, button.dataset.sbstoryEntryId) }).then(renderAll);
            break;
        default:
            break;
    }
}

function onDraftAction(button) {
    switch (button.dataset.sbstoryDraftDo) {
        case 'cancel':
            closeDraft();
            break;
        case 'queue':
            void queueDraft();
            break;
        case 'generate':
            void generateBeat();
            break;
        default:
            break;
    }
}

/** Saves the open draft as a pending beat to write later, and brings the new beat into view. */
async function queueDraft() {
    if (!draft) return;
    const text = document.getElementById('sbstory-beat-text')?.value.trim() ?? '';
    if (!text) {
        api.toast('info', 'Write what happens in this beat first.');
        return;
    }
    const beatId = draft.id;
    const anchor = draft.anchor;
    const beats = beatId === null
        ? addBeat(storyMeta().beats, { text, anchor, length: draft.length })
        : updateBeat(storyMeta().beats, beatId, { text, anchor, length: draft.length });
    const saved = await saveMeta({ beats });
    if (saved === false) return;
    const beat = beatId === null ? pendingBeatAt(storyMeta().beats, anchor) : getBeat(storyMeta().beats, beatId);
    closeDraft();
    // The beat sits at the end of its passage, often below the fold once the draft card closes.
    document.querySelector(`#chat .mes > [data-sbstory-beat="${beat?.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

/** One delegated listener set for the manuscript, the binder and the draft card. */
function bindManuscript() {
    if (controller) return;
    controller = new AbortController();
    const { signal } = controller;
    setPassageActions({
        onBranch: (mesId) => createTimelineBranch(mesId),
        onArchive: async (mesId) => {
            const entry = await archivePassage(mesId, '');
            if (entry) renderAll();
        },
    });
    const route = (event, selector, handler) => {
        const target = event.target instanceof Element ? event.target.closest(selector) : null;
        if (target) handler(target);
    };
    document.getElementById('chat')?.addEventListener('click', (event) => {
        route(event, '[data-sbstory-beat-do]', onBeatAction);
    }, { signal });
    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('#sbstory-binder')) {
            const view = target.closest('[data-sbstory-binder-view]');
            if (view) {
                setBinderView(view.dataset.sbstoryBinderView);
                return;
            }
            const add = target.closest('[data-sbstory-add]');
            if (add) {
                addHeading(add.dataset.sbstoryAdd);
                return;
            }
            route(event, '[data-sbstory-do]', onBinderAction);
        } else if (target.closest(`#${MANUSCRIPT_MOUNTS.draft}`)) {
            const length = target.closest('[data-sbstory-length]');
            if (length && draft) {
                draft.length = length.dataset.sbstoryLength;
                syncDraft();
                return;
            }
            route(event, '[data-sbstory-draft-do]', onDraftAction);
        }
    }, { signal });
    document.addEventListener('keydown', (event) => {
        if (isHomeVisible()) return;
        const input = event.target instanceof Element ? event.target.closest('[data-sbstory-rename]') : null;
        if (!input) {
            if (event.key === 'Escape' && draft) {
                event.preventDefault();
                closeDraft();
            }
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            commitRename(input, false);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            commitRename(input, true);
        }
    }, { signal });
    document.addEventListener('focusout', (event) => {
        const input = event.target instanceof Element ? event.target.closest('[data-sbstory-rename]') : null;
        if (input) commitRename(input, false);
    }, { signal });
}

/** Removes every inline node and listener; called when Story Mode goes off. */
export function cleanupManuscript() {
    controller?.abort();
    controller = null;
    setPassageActions({ onBranch: null, onArchive: null });
    binderView = 'outline';
    archiveLoading = null;
    resetArchiveCache();
    const binder = document.getElementById('sbstory-binder');
    if (binder?.querySelector(`#${BINDER_MOUNTS.switcher}`)) applyBinderView(binder, 'outline');
    for (const id of [BINDER_MOUNTS.timelines, BINDER_MOUNTS.archive]) {
        const node = document.getElementById(id);
        if (node) {
            node.replaceChildren();
            delete node.dataset.sbstoryKey;
        }
    }
    draft = null;
    renaming = null;
    expandedBeats.clear();
    Object.assign(repair, { signature: null, length: 0, failed: false });
    for (const node of document.querySelectorAll('#chat .mes > [data-sbstory-entry], #chat .mes > [data-sbstory-beat], #chat .mes > .sbstory-beat-add')) {
        node.remove();
    }
    document.getElementById(MANUSCRIPT_MOUNTS.draft)?.remove();
    for (const id of [MANUSCRIPT_MOUNTS.outline, MANUSCRIPT_MOUNTS.beatsList]) {
        const node = document.getElementById(id);
        if (node) {
            node.replaceChildren();
            delete node.dataset.sbstoryKey;
        }
    }
}
