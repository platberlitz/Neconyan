/**
 * The Cast inside the Codex: the list with its one-line maker, a person's page, and the two ways to
 * start from something that exists (a character card, or three suggestions from a model). A person's
 * page sits in the Inspector on a wide screen and in a full-height sheet on a phone.
 */
import * as api from './api.js';
import { confirmPopup } from './archive.js';
import { deletePerson, findPerson, onCastChange, readCast, savePerson, setPresence } from './cast.js';
import {
    CAST_FIELDS, castShare, clipBytes, fieldLimit, FILL_FIELDS, limitInput, parseQuickLine, PRESENCE_ALWAYS, PRESENCE_LABELS,
    PRESENCE_MENTIONED, PRESENCE_OFF, sameName, splitAliases,
} from './cast-model.js';
import { button, h } from './dom.js';
import { draftStore } from './drafts.js';
import { captureSource, sourceIsCurrent } from './state-contract.js';
import { media } from './studio.js';
import { scopeOf } from './unsaved.js';
import { t } from '../../../../i18n.js';

const DRAFT = 'cast';
const DRAFT_DELAY_MS = 300;
const CARDS_SHOWN = 30;
const NOTES = Object.freeze({
    aliases: 'Other names, with commas between them. When mentioned listens for these too.',
    secret: 'The model knows this. Your reader doesn\'t yet.',
    privateNotes: 'Never sent to a model. Saved on your server, kept out of shared files unless you tick the box.',
    presence: 'Always sends this person with every passage. When mentioned sends them only when their name comes up. Off keeps them from every model - though a name you write in the story still goes with the story.',
});
const NAME = Object.freeze({ id: 'name', label: 'Name' });
const ALIASES = Object.freeze({ id: 'aliases', label: 'Also called' });

let view = null;
let editor = null;
let listening = false;

const isPhone = () => window.matchMedia(media.phone).matches;
const failure = (error) => (error instanceof Error && error.message ? error.message : 'That didn\'t work. Try again.');
/** The model helpers bring the prompt templates with them, so they load when the Cast is first drawn. */
let help = null;
const loadHelp = () => import('./cast-help.js').then((module) => {
    help = module;
    refreshHelp();
}).catch((error) => console.warn('[Story Mode] Help with the cast did not load', error));

/* The list */

/** Draws the Cast into `host`, or brings it up to date without touching what is being typed. */
export function renderCast(host, actions) {
    if (!listening) {
        listening = true;
        const { eventSource, eventTypes } = api.ctx();
        if (eventTypes?.ONLINE_STATUS_CHANGED) eventSource?.on(eventTypes.ONLINE_STATUS_CHANGED, refreshHelp);
        onCastChange(() => refreshRows());
    }
    if (view?.host === host) {
        refreshRows();
        refreshHelp();
        return;
    }
    view?.request?.abort();
    view = { host, actions, source: captureSource(api.ctx()), nodes: null, request: null, candidates: null, picking: false, copying: false, draft: null };
    drawView();
    if (!help) void loadHelp();
    void offerDraft(view);
}

function drawView() {
    if (editor && !editor.popup && sourceIsCurrent(editor.source, api.ctx())) {
        view.host.replaceChildren(editor.node);
        return;
    }
    drawList();
}

function say(text) {
    if (view?.nodes) view.nodes.status.textContent = text;
}

function drawList() {
    const line = h('input', 'text_pole sbstory-cast-line', '', { type: 'text', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'Miruku - runs the ferry', 'aria-describedby': 'sbstory-cast-line-full' });
    const lineFull = h('p', 'sbstory-codex-note sbstory-cast-full', '', { id: 'sbstory-cast-line-full', role: 'status' });
    const label = h('label', 'sbstory-codex-field sbstory-cast-quick-field');
    label.append(h('span', 'sbstory-codex-field-label', 'A name, a dash and one line'), line);
    const add = button('Add', { variant: 'primary', className: 'sbstory-cast-add', title: 'Add to the cast', attrs: { type: 'submit' } });
    const quick = h('form', 'sbstory-cast-quick', '', { onsubmit: (event) => { event.preventDefault(); void addQuick(); } });
    quick.append(label, add);
    limitTyping(line, () => (parseQuickLine(line.value).role ? 'role' : 'name'), lineFull);

    const detail = button('New person', { className: 'sbstory-cast-new', title: 'New person with every detail', onClick: () => void openNewPerson() });
    const card = button('Add from a character card', { className: 'sbstory-cast-from-card', pressed: view.picking, onClick: () => togglePicker() });
    const story = button('Copy from another story', { className: 'sbstory-cast-from-story', pressed: view.copying, onClick: () => toggleCopying() });
    const suggest = button('Suggest someone new', { className: 'sbstory-cast-suggest', attrs: { 'aria-describedby': 'sbstory-cast-suggest-note' }, onClick: () => void runSuggest() });
    const tools = h('div', 'sbstory-cast-tools');
    tools.append(detail, card, story, suggest);

    const status = h('p', 'sbstory-codex-note sbstory-cast-status', '', { role: 'status' });
    const suggestNote = h('p', 'sbstory-codex-note sbstory-cast-suggest-note', '', { id: 'sbstory-cast-suggest-note' });
    const extra = h('div', 'sbstory-cast-extra');
    const rows = h('div', 'sbstory-cast-list');
    const space = h('p', 'sbstory-codex-note sbstory-cast-space');
    view.nodes = { line, lineFull, add, card, story, suggest, suggestNote, extra, rows, space, status };
    view.host.replaceChildren(h('h4', 'sbstory-codex-heading', 'People in this story'), quick, lineFull, status, rows, space, h('h4', 'sbstory-codex-heading', 'More ways to add someone'), tools, suggestNote, extra);
    drawExtra();
    refreshRows();
    refreshHelp();
}

function cardRow(character) {
    const row = h('div', 'sbstory-cast-row sbstory-cast-card-row');
    const words = h('div', 'sbstory-codex-row-text');
    words.append(h('strong', 'sbstory-codex-row-title', character.name, { 'data-i18n-ignore': '' }), h('span', 'sbstory-cast-label', 'From the card'));
    const actions = h('div', 'sbstory-codex-row-actions');
    actions.append(button('Character notes', { className: 'sbstory-cast-notes', onClick: () => view.actions.openNotes() }));
    row.append(words, actions);
    return row;
}

function personRow(person) {
    const off = person.presence === PRESENCE_OFF;
    const row = h('div', `sbstory-cast-row${off ? ' sbstory-cast-row-off' : ''}`, '', { dataset: { sbstoryPerson: person.id } });
    const words = h('div', 'sbstory-codex-row-text');
    words.append(h('strong', 'sbstory-codex-row-title', person.name, { 'data-i18n-ignore': '' }));
    if (person.role) words.append(h('span', 'sbstory-cast-role', person.role, { 'data-i18n-ignore': '' }));
    words.append(h('span', 'sbstory-cast-label', PRESENCE_LABELS[person.presence]));
    const actions = h('div', 'sbstory-codex-row-actions');
    actions.append(
        button('Edit', { className: 'sbstory-cast-edit', title: t`Edit ${person.name}`, onClick: () => void openPerson(person.id) }),
        button(off ? 'Turn on' : 'Turn off', {
            className: 'sbstory-cast-switch',
            title: off ? t`Turn ${person.name} on: sent when mentioned` : t`Turn ${person.name} off: no model hears about them`,
            onClick: () => void switchPerson(person, off ? PRESENCE_MENTIONED : PRESENCE_OFF),
        }),
    );
    row.append(words, actions);
    return row;
}

function draftRow(draft) {
    const row = h('div', 'sbstory-cast-row sbstory-cast-draft-row');
    const words = h('div', 'sbstory-codex-row-text');
    words.append(h('strong', 'sbstory-codex-row-title', draft.values.name || 'Someone new'), h('span', 'sbstory-cast-role', 'You left before saving. What you typed is still here.'));
    const actions = h('div', 'sbstory-codex-row-actions');
    actions.append(
        button('Keep editing', { className: 'sbstory-cast-resume', onClick: () => { view.draft = null; openEditor({ ...draft, restored: true }); } }),
        button('Throw away', { className: 'sbstory-cast-discard', onClick: () => { view.draft = null; void dropDraft(scopeOf(api.ctx())); refreshRows(); view.nodes.line.focus(); } }),
    );
    row.append(words, actions);
    return row;
}

function refreshRows() {
    const nodes = view?.nodes;
    if (!nodes || !sourceIsCurrent(view.source, api.ctx())) return;
    const cast = readCast();
    const character = api.isBlankStory() ? null : api.currentCharacter();
    nodes.space.hidden = !cast.people.length;
    nodes.space.textContent = cast.people.length ? t`Cast space: ${castShare(cast)}% used` : '';
    // Lorebook events arrive in bursts. Swapping unchanged rows would take a button away mid-press.
    const shown = JSON.stringify([view.draft, character?.name, cast.people.map(({ id, name, role, presence }) => [id, name, role, presence])]);
    if (nodes.shown === shown) return;
    nodes.shown = shown;
    const focused = nodes.rows.contains(document.activeElement) ? document.activeElement : null;
    const person = focused?.closest('[data-sbstory-person]')?.dataset.sbstoryPerson;
    const control = focused && [...focused.classList].find((name) => name.startsWith('sbstory-cast-'));
    nodes.rows.replaceChildren(...[
        view.draft && draftRow(view.draft),
        character && cardRow(character),
        ...cast.people.map(personRow),
        !cast.people.length && h('p', 'sbstory-codex-note sbstory-cast-empty', 'Nobody here yet. A name and one line is enough to start.'),
    ].filter(Boolean));
    if (person) focusRow(person, control);
}

function focusRow(id, control = 'sbstory-cast-edit') {
    const row = view?.nodes?.rows.querySelector(`[data-sbstory-person="${CSS.escape(id)}"]`);
    (row?.querySelector(`.${control}`) ?? view?.nodes?.line)?.focus();
}

async function addQuick() {
    const mine = view;
    const { line, add } = mine.nodes;
    const values = parseQuickLine(line.value);
    if (!values.name) {
        say('Start with a name.');
        line.focus();
        return;
    }
    if (readCast().people.some((person) => sameName(person, values.name))) {
        say(t`${values.name} is already in the cast.`);
        line.focus();
        return;
    }
    add.disabled = true;
    try {
        await savePerson(values);
        line.value = '';
        mine.nodes.lineFull.textContent = '';
        if (view === mine) say(t`${values.name} is in the cast.`);
    } catch (error) {
        if (view === mine) say(failure(error));
    } finally {
        add.disabled = false;
    }
    if (view === mine && line.isConnected) line.focus();
}

async function switchPerson(person, presence) {
    const mine = view;
    try {
        await setPresence(person.id, presence);
        if (view === mine) say(presence === PRESENCE_OFF ? t`${person.name} is Off. No model hears about them.` : t`${person.name} is back: sent when mentioned.`);
    } catch (error) {
        if (view === mine) say(failure(error));
    }
}

/* Suggestions and character cards */

function refreshHelp() {
    const ready = Boolean(help?.helpReady());
    const nodes = view?.nodes;
    if (nodes) {
        const running = Boolean(view.request);
        nodes.suggest.disabled = !ready && !running;
        nodes.suggest.querySelector('span').textContent = running ? 'Stop' : 'Suggest someone new';
        nodes.suggest.title = nodes.suggest.ariaLabel = running ? 'Stop the suggestions' : 'Suggest someone new';
        nodes.suggestNote.textContent = running ? 'Looking for people this story could use...' : view.suggestNote || (help && !ready ? help.NEEDS_MODEL : '');
    }
    refreshFill();
}

async function runSuggest() {
    const mine = view;
    if (mine.request) {
        mine.request.abort();
        return;
    }
    const request = mine.request = new AbortController();
    mine.suggestNote = '';
    mine.picking = false;
    mine.copying = false;
    mine.candidates = null;
    drawExtra();
    refreshHelp();
    try {
        mine.candidates = await help.suggestPeople({ signal: request.signal });
    } catch (error) {
        mine.suggestNote = request.signal.aborted ? 'Stopped.' : failure(error);
    }
    mine.request = null;
    if (view !== mine) return;
    drawExtra();
    refreshHelp();
}

function togglePicker() {
    view.picking = !view.picking;
    view.copying = false;
    view.candidates = null;
    drawExtra();
    if (view.picking) view.nodes.extra.querySelector('input')?.focus();
}

function toggleCopying() {
    view.copying = !view.copying;
    view.picking = false;
    view.candidates = null;
    drawExtra();
}

function drawExtra() {
    const { extra, card, story } = view.nodes;
    card.setAttribute('aria-pressed', String(view.picking));
    story.setAttribute('aria-pressed', String(view.copying));
    extra.replaceChildren();
    if (view.picking) {
        drawPicker(extra);
    } else if (view.copying) {
        void drawCopying(extra);
    } else if (view.candidates) {
        extra.append(h('p', 'sbstory-codex-note', 'Open one to see their page. Nobody is saved until you press Save.'));
        for (const person of view.candidates) {
            const row = h('div', 'sbstory-cast-row sbstory-cast-candidate');
            const words = h('div', 'sbstory-codex-row-text');
            words.append(h('strong', 'sbstory-codex-row-title', person.name, { 'data-i18n-ignore': '' }), h('span', 'sbstory-cast-role', person.role, { 'data-i18n-ignore': '' }));
            row.append(words, button('Open', { className: 'sbstory-cast-open-candidate', title: t`Open ${person.name}`, onClick: () => void openNewPerson({ ...person, source: 'suggested' }) }));
            extra.append(row);
        }
    }
}

async function drawCopying(extra) {
    const mine = view;
    // A box of its own, so a list that arrives late can't land in whatever was opened since.
    const host = h('div', 'sbstory-cast-copy');
    extra.append(host);
    const isCurrent = () => view === mine && mine.copying && host.isConnected && sourceIsCurrent(mine.source, api.ctx());
    try {
        const { drawCastCopy } = await import('./cast-copy.js');
        if (!isCurrent()) return;
        await drawCastCopy(host, {
            isCurrent,
            say,
            failure,
            onCopied: (text) => {
                mine.copying = false;
                drawExtra();
                say(text);
                mine.nodes.story.focus();
            },
        });
    } catch (error) {
        console.warn('[Story Mode] The other stories could not be listed', error);
        if (isCurrent()) host.replaceChildren(h('p', 'sbstory-codex-note', 'Your other stories didn\'t load. Try again.', { role: 'status' }));
    }
}

function drawPicker(extra) {
    const search = h('input', 'text_pole sbstory-cast-card-search', '', { type: 'search', autocomplete: 'off', placeholder: 'Search your characters' });
    const label = h('label', 'sbstory-codex-field');
    label.append(h('span', 'sbstory-codex-field-label', 'Pick a character card'), search);
    const list = h('div', 'sbstory-cast-cards');
    const draw = () => {
        const wanted = search.value.trim().toLocaleLowerCase();
        const all = (api.ctx().characters ?? []).map((character, index) => ({ character, index }))
            .filter(({ character }) => character?.name && character.name.toLocaleLowerCase().includes(wanted))
            .sort((a, b) => a.character.name.localeCompare(b.character.name));
        list.replaceChildren(...all.slice(0, CARDS_SHOWN).map(({ character, index }) => {
            const pick = button(character.name, { className: 'sbstory-cast-card', title: t`Copy ${character.name} into the cast`, attrs: { 'data-i18n-ignore': '' }, onClick: () => void copyCard(index, character.avatar) });
            const picture = api.ctx().getThumbnailUrl?.('avatar', character.avatar);
            if (picture && character.avatar !== 'none') pick.prepend(h('img', 'sbstory-cast-card-picture', '', { src: picture, alt: '', loading: 'lazy' }));
            return pick;
        }));
        if (!all.length) list.append(h('p', 'sbstory-codex-note', wanted ? 'No card has that name.' : 'You have no character cards yet.'));
        if (all.length > CARDS_SHOWN) list.append(h('p', 'sbstory-codex-note', 'Type a name to see more.'));
    };
    search.addEventListener('input', draw);
    draw();
    extra.append(label, h('p', 'sbstory-codex-note', 'This makes a copy for this story. The card isn\'t changed.'), list);
}

async function copyCard(index, avatar) {
    const mine = view;
    try {
        await api.ctx().unshallowCharacter?.(index);
        const card = api.ctx().characters?.find((character) => character?.avatar === avatar);
        if (view !== mine || !card) return;
        // The copy stands on its own, so the card's own placeholder becomes its name.
        const copy = (value) => String(value ?? '').replace(/\{\{char\}\}|<BOT>/giu, () => card.name).trim();
        const whole = { looks: copy(card.data?.description ?? card.description), personality: copy(card.data?.personality ?? card.personality) };
        const values = { name: clipBytes(card.name, fieldLimit('name')), source: 'card' };
        for (const [id, text] of Object.entries(whole)) values[id] = clipBytes(text, fieldLimit(id));
        const cut = Object.keys(whole).some((id) => values[id] !== whole[id]);
        await openNewPerson(values, { note: cut ? 'This card says more than a field holds, so only the start was copied. The card isn\'t changed.' : '' });
    } catch (error) {
        console.warn('[Story Mode] The card could not be copied', error);
        if (view === mine) say('That card didn\'t open. Try again.');
    }
}

/* A person's page */

function formValues(values = {}) {
    const form = { name: String(values.name ?? ''), aliases: Array.isArray(values.aliases) ? values.aliases.join(', ') : String(values.aliases ?? '') };
    for (const { id } of CAST_FIELDS) form[id] = String(values[id] ?? '');
    form.presence = Object.hasOwn(PRESENCE_LABELS, values.presence) ? values.presence : PRESENCE_MENTIONED;
    return form;
}

const isDirty = (page) => JSON.stringify(page.values) !== JSON.stringify(page.base);

export async function openPerson(id) {
    if (editor?.id === id) {
        editor.heading.focus();
        return;
    }
    const person = findPerson(id);
    if (!person) {
        say('That person is no longer in the cast.');
        return;
    }
    if (await leaveEditor()) openEditor({ id, values: person, base: person, source: person.source });
}

/** A new person's page, with `values` already filled in. Nothing is saved until Save. */
export async function openNewPerson(values = {}, { adoptUid = null, note = '' } = {}) {
    if (await leaveEditor()) openEditor({ values, adoptUid, note, source: values.source });
}

/** Text fields that stop taking input at their limit. `which` names the field, since a quick line changes. */
function limitTyping(control, which, full, onInput) {
    const check = (event) => {
        if (event?.isComposing) return;
        const kept = limitInput(which(), control.value, control.selectionStart ?? control.value.length);
        if (kept.value !== control.value) {
            control.value = kept.value;
            control.setSelectionRange(kept.caret, kept.caret);
        }
        full.textContent = kept.full ? 'This field is full.' : '';
        onInput?.();
    };
    control.addEventListener('input', check);
    control.addEventListener('compositionend', check);
}

function textField(page, { id, label }, single = false) {
    const inputId = `sbstory-cast-field-${id}`;
    const note = NOTES[id] ? h('p', 'sbstory-codex-note', NOTES[id], { id: `${inputId}-note` }) : null;
    const full = h('p', 'sbstory-codex-note sbstory-cast-full', '', { id: `${inputId}-full`, role: 'status' });
    const control = h(single ? 'input' : 'textarea', `text_pole sbstory-cast-input sbstory-cast-${id}`, '', {
        id: inputId, autocomplete: 'off', ...(single ? { type: 'text' } : { rows: '2' }), 'aria-describedby': [note?.id, full.id].filter(Boolean).join(' '),
    });
    control.value = page.values[id];
    limitTyping(control, () => id, full, () => {
        page.values[id] = control.value;
        changed(page, id);
    });
    page.controls[id] = control;
    const field = h('div', 'sbstory-codex-field sbstory-cast-field');
    field.append(h('label', 'sbstory-codex-field-label', label, { for: inputId }), control, ...(note ? [note] : []), full);
    return field;
}

function presenceField(page) {
    const field = h('fieldset', 'sbstory-cast-presence', '', { 'aria-describedby': 'sbstory-cast-presence-note' });
    field.append(h('legend', 'sbstory-codex-field-label', 'In the story'));
    const options = h('div', 'sbstory-cast-presence-options');
    for (const value of [PRESENCE_MENTIONED, PRESENCE_ALWAYS, PRESENCE_OFF]) {
        const radio = h('input', 'sbstory-cast-presence-radio', '', { type: 'radio', name: 'sbstory-cast-presence', value });
        radio.checked = page.values.presence === value;
        radio.addEventListener('change', () => {
            page.values.presence = value;
            changed(page);
        });
        const option = h('label', 'sbstory-cast-presence-option');
        option.append(radio, h('span', '', PRESENCE_LABELS[value]));
        options.append(option);
    }
    field.append(options, h('p', 'sbstory-codex-note', NOTES.presence, { id: 'sbstory-cast-presence-note' }));
    return field;
}

function buildEditor(page) {
    const node = h('form', 'sbstory-cast-page', '', { onsubmit: (event) => { event.preventDefault(); void save(page); } });
    page.heading = h('h4', 'sbstory-cast-title', page.id ? page.base.name : 'New person', { id: 'sbstory-cast-title', tabindex: '-1', ...(page.id ? { 'data-i18n-ignore': '' } : {}) });
    const back = button('Back', { icon: 'fa-arrow-left', className: 'sbstory-cast-back', title: 'Back to the cast', onClick: () => void leaveEditor().then((left) => { if (left) focusAfter(page); }) });
    const top = h('div', 'sbstory-cast-page-top');
    top.append(back, page.heading);
    page.note = h('p', 'sbstory-codex-note sbstory-cast-page-note', page.noteText, { role: 'status' });

    page.fill = button('Fill in for me', { className: 'sbstory-cast-fill', attrs: { 'aria-describedby': 'sbstory-cast-fill-note' }, onClick: () => void runFill(page) });
    page.fillNote = h('p', 'sbstory-codex-note', '', { id: 'sbstory-cast-fill-note', role: 'status' });
    page.fillDrafts = h('div', 'sbstory-cast-drafts');
    const helper = h('div', 'sbstory-cast-fill-area');
    helper.append(page.fill, page.fillNote, page.fillDrafts);

    const fields = h('div', 'sbstory-cast-fields');
    fields.append(textField(page, NAME, true), textField(page, ALIASES, true));
    for (const field of CAST_FIELDS) {
        fields.append(textField(page, field));
        if (field.id === 'role') fields.append(helper);
    }
    fields.append(presenceField(page));

    page.save = button('Save', { variant: 'primary', className: 'sbstory-cast-save', attrs: { type: 'submit' } });
    const actions = h('div', 'sbstory-codex-form-actions sbstory-cast-page-actions');
    if (page.id) actions.append(button('Delete', { className: 'sbstory-cast-delete', title: t`Delete ${page.base.name}`, onClick: () => void remove(page) }));
    actions.append(page.save);
    page.status = h('p', 'sbstory-codex-note sbstory-cast-page-status', '', { role: 'status' });
    node.append(top, page.note, fields);
    if (page.id) {
        page.card = button('Save as a character card', { className: 'sbstory-cast-save-card', onClick: () => void saveCard(page) });
        const more = h('div', 'sbstory-cast-tools');
        more.append(page.card);
        node.append(more);
    }
    node.append(page.status, actions);
    return node;
}

function openEditor({ id = '', values = {}, base = {}, adoptUid = null, note = '', restored = false, source = 'me' }) {
    const context = api.ctx();
    const known = id && findPerson(id) ? id : '';
    const page = {
        id: known, adoptUid, origin: source || 'me', values: formValues(values), base: formValues(known ? base : {}), controls: {}, drafts: null, request: null, timer: 0,
        source: captureSource(context), scope: scopeOf(context), popup: null, noteText: restored ? 'You left before saving. What you typed is back.' : note, stop: new AbortController(),
    };
    editor = page;
    page.node = buildEditor(page);
    const closing = { signal: page.stop.signal };
    window.addEventListener('pagehide', () => { if (isDirty(page) && page.scope) draftStore().putNow(page.scope, DRAFT, draftOf(page)); }, closing);
    page.source.signal?.addEventListener('abort', () => {
        if (editor !== page) return;
        if (isDirty(page)) keepDraft(page);
        closeEditor(page);
    }, closing);
    if (isPhone() && typeof context.Popup === 'function') openSheet(page, context);
    else {
        view.nodes = null;
        view.host.replaceChildren(page.node);
        view.host.scrollIntoView?.({ block: 'start' });
    }
    if (isDirty(page)) keepSoon(page);
    refreshHelp();
    (page.values.name ? page.heading : page.controls.name).focus();
}

function openSheet(page, context) {
    const popup = new context.Popup(page.node, context.POPUP_TYPE.DISPLAY, '', {
        leftAlign: true,
        animation: 'fast',
        onClosing: async () => {
            if (editor !== page) return true;
            if (!await mayLeave(page)) return false;
            finish(page);
            return true;
        },
    });
    page.popup = popup;
    popup.dlg.id = 'sbstory-cast-dialog';
    popup.dlg.setAttribute('aria-labelledby', 'sbstory-cast-title');
    if (popup.closeButton) popup.closeButton.style.display = 'none';
    void popup.show().then(() => focusAfter(page));
}

function focusAfter(page) {
    if (!editor) focusRow(page.savedId || page.id || '-');
}

async function mayLeave(page) {
    if (!isDirty(page)) return true;
    return Boolean(await confirmPopup(page.values.name.trim() ? t`Leave ${page.values.name.trim()} without saving? What you typed here is thrown away.` : 'Leave without saving? What you typed here is thrown away.'));
}

/** Lets go of a page: its request, its timers and its local copy. */
function finish(page) {
    page.request?.abort();
    clearTimeout(page.timer);
    page.stop.abort();
    if (editor === page) editor = null;
    void dropDraft(page.scope);
}

async function leaveEditor() {
    const page = editor;
    if (!page) return true;
    if (!await mayLeave(page)) return false;
    finish(page);
    closeEditor(page);
    return true;
}

function closeEditor(page) {
    page.request?.abort();
    page.stop.abort();
    if (editor === page) editor = null;
    if (page.popup) void page.popup.completeCancelled();
    else if (view?.host.contains(page.node)) drawList();
}

function changed(page, id = '') {
    if (id && page.drafts?.[id]) {
        const tick = page.fillDrafts.querySelector(`[data-sbstory-draft="${id}"] input`);
        if (tick) tick.checked = !page.values[id].trim();
    }
    page.status.textContent = '';
    refreshFill();
    keepSoon(page);
}

async function save(page) {
    if (page.saving) return;
    if (!page.values.name.trim()) {
        page.status.textContent = 'Give this person a name first.';
        page.controls.name.focus();
        return;
    }
    page.saving = true;
    page.save.disabled = true;
    try {
        const person = await savePerson({ ...page.values, aliases: splitAliases(page.values.aliases), source: page.origin }, { id: page.id, adoptUid: page.adoptUid });
        page.savedId = person.id;
        finish(page);
        closeEditor(page);
        say(t`${person.name} is saved.`);
        if (!page.popup) focusAfter(page);
        if (view) view.candidates = view.candidates?.filter((item) => !sameName(person, item.name)) ?? null;
        if (view?.nodes) drawExtra();
    } catch (error) {
        page.status.textContent = failure(error);
        page.save.disabled = false;
    } finally {
        page.saving = false;
    }
}

async function remove(page) {
    const name = page.base.name;
    if (page.saving || !await confirmPopup(t`Delete ${name}? Their Codex entry goes too, and it can't be undone.`)) return;
    page.saving = true;
    try {
        await deletePerson(page.id);
        finish(page);
        closeEditor(page);
        say(t`${name} is gone from the cast.`);
        if (!page.popup) focusAfter(page);
    } catch (error) {
        page.status.textContent = failure(error);
    } finally {
        page.saving = false;
    }
}

async function saveCard(page) {
    if (page.saving) return;
    const person = findPerson(page.id);
    if (!person || isDirty(page)) {
        page.status.textContent = 'Save your changes first. The card is made from what is saved.';
        return;
    }
    const tell = (text) => {
        if (editor === page) page.status.textContent = text;
        else if (text) say(text);
    };
    page.saving = true;
    try {
        const { saveAsCard } = await import('./cast-card.js');
        tell(await saveAsCard(person, { onStart: () => tell('Saving the card...') }));
    } catch (error) {
        console.error('[Story Mode] Saving as a card did not start', error);
        tell('The card was not made. Try again.');
    } finally {
        page.saving = false;
    }
}

/* Fill in for me */

function refreshFill() {
    const page = editor;
    if (!page?.fill) return;
    const running = Boolean(page.request);
    let reason = '';
    if (page.values.presence === PRESENCE_OFF) reason = help?.NEEDS_PRESENCE ?? 'Turn this person on to get help with them.';
    else if (help && !help.helpReady()) reason = help.NEEDS_MODEL;
    else if (!page.values.name.trim()) reason = 'Add a name to get help with the rest.';
    else if (FILL_FIELDS.every((id) => page.values[id].trim())) reason = 'Every field has something in it.';
    page.fill.disabled = !running && (!help || Boolean(reason));
    page.fill.querySelector('span').textContent = running ? 'Stop' : 'Fill in for me';
    page.fill.title = page.fill.ariaLabel = running ? 'Stop filling in' : 'Fill in for me';
    page.fillNote.textContent = running ? 'Drafting the empty fields...' : reason || page.fillMessage || '';
    // A person switched Off gets no help, and that includes a request still on its way.
    if (page.values.presence === PRESENCE_OFF) page.request?.abort();
}

async function runFill(page) {
    if (page.request) {
        page.request.abort();
        return;
    }
    const request = page.request = new AbortController();
    page.fillMessage = '';
    page.drafts = null;
    page.fillDrafts.replaceChildren();
    refreshFill();
    try {
        page.drafts = await help.draftFields({ ...page.values, aliases: splitAliases(page.values.aliases) }, { id: page.id, signal: request.signal });
    } catch (error) {
        page.fillMessage = request.signal.aborted ? 'Stopped.' : failure(error);
    }
    page.request = null;
    if (editor !== page) return;
    drawDrafts(page);
    refreshFill();
}

function drawDrafts(page) {
    page.fillDrafts.replaceChildren();
    if (!page.drafts) return;
    const list = h('div', 'sbstory-cast-draft-list', '', { role: 'group', 'aria-label': 'Drafts for the empty fields' });
    for (const { id, label } of CAST_FIELDS) {
        const text = page.drafts[id];
        if (!text) continue;
        const tick = h('input', 'sbstory-cast-draft-tick', '', { type: 'checkbox' });
        tick.checked = !page.values[id].trim();
        const words = h('span', 'sbstory-cast-draft-text');
        words.append(h('strong', '', label), h('span', '', text, { 'data-i18n-ignore': '' }));
        const row = h('label', 'sbstory-cast-draft', '', { dataset: { sbstoryDraft: id } });
        row.append(tick, words);
        list.append(row);
    }
    const actions = h('div', 'sbstory-codex-form-actions');
    const done = (message) => {
        page.drafts = null;
        page.fillMessage = message;
        page.fillDrafts.replaceChildren();
        refreshFill();
    };
    actions.append(
        button('Use what\'s ticked', { variant: 'primary', className: 'sbstory-cast-use-drafts', onClick: () => {
            const ticked = [...list.querySelectorAll('[data-sbstory-draft]')].filter((row) => row.querySelector('input').checked).map((row) => row.dataset.sbstoryDraft);
            for (const id of ticked) page.values[id] = page.controls[id].value = page.drafts[id];
            done(ticked.length ? 'Read them through, then save.' : '');
            keepSoon(page);
            (page.controls[ticked[0]] ?? page.fill).focus();
        } }),
        button('Throw away', { className: 'sbstory-cast-drop-drafts', onClick: () => { done(''); page.fill.focus(); } }),
    );
    page.fillDrafts.append(h('p', 'sbstory-codex-note', 'Untick what you don\'t want. A field you\'ve written in keeps your words unless you tick it.'), list, actions);
}

/* The local copy of a page that isn't saved yet */

const draftOf = (page) => ({ id: page.id, adoptUid: page.adoptUid, source: page.origin, values: page.values, base: page.base });

function keepSoon(page) {
    clearTimeout(page.timer);
    page.timer = setTimeout(() => {
        if (editor === page) keepDraft(page);
    }, DRAFT_DELAY_MS);
}

function keepDraft(page) {
    clearTimeout(page.timer);
    if (!page.scope) return;
    if (!isDirty(page)) {
        void dropDraft(page.scope);
        return;
    }
    draftStore().put(page.scope, DRAFT, draftOf(page)).catch(() => {
        if (editor === page) page.status.textContent = 'Couldn\'t keep a local copy. Save before you leave this page.';
    });
}

async function dropDraft(scope) {
    if (!scope) return;
    await draftStore().remove(scope, DRAFT).catch((error) => console.warn('[Story Mode] An old cast draft could not be removed', error));
}

/** Brings an unsaved page back after a reload. A phone offers it first, since a sheet would cover the story. */
async function offerDraft(mine) {
    const scope = scopeOf(api.ctx());
    if (!scope) return;
    const record = await draftStore().get(scope, DRAFT).catch(() => null);
    const draft = record?.value;
    if (!draft?.values || view !== mine || editor || !sourceIsCurrent(mine.source, api.ctx())) return;
    if (isPhone() || !mine.host.isConnected || !mine.host.getClientRects().length) {
        mine.draft = draft;
        refreshRows();
        return;
    }
    openEditor({ ...draft, restored: true });
}
