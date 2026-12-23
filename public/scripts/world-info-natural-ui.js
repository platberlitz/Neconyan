// Neconyan: the natural activation settings and the per-card excluded entries picker.
// Loaded with import() the first time either is opened, never at startup.

import { characters, getRequestHeaders } from '../script.js';
import { getContext } from './extensions.js';
import { t, translate } from './i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { getCharaFilename } from './utils.js';
import { getCharacterCast, getCastMemberLookupNames, suggestCastFromName } from './character-cast.js';
import {
    getCardEntryExclusionStore,
    getWorldInfoNaturalSettings,
    loadWorldInfo,
    updateCardEntryExclusions,
    updateWorldInfoNaturalSettings,
    world_info,
    world_names,
} from './world-info.js';
import { collectCardSuggestionNames, getCardEntryExclusions, setCardEntryExclusions } from './world-info-card-exclusions.js';
import {
    EXCLUSION_PICKER_PAGE_SIZE,
    LINKED_BOOKS_FILTER,
    buildExclusionPickerRows,
    buildExclusionSelection,
    buildPickerSuggestions,
    decisionPresetNeedsKey,
    describeNaturalModel,
    filterExclusionPickerRows,
    getNaturalControlVisibility,
    getNaturalFormValues,
    orderPickerBooks,
    readNaturalFormField,
    sortExclusionPickerRows,
} from './world-info-natural-ui-core.js';
import { listConnectionProfiles, populateConnectionProfileSelect } from './extensions/in-chat-agents/profile-utils.js';
import { JEV_DECISION_PRESETS } from './mewmory/jev-presets.js';

export const NATURAL_SETTINGS_LOADED_EVENT = 'neconyan:world-info-natural-loaded';

// --- Natural activation settings -------------------------------------------------------------

/** @type {WeakSet<HTMLElement>} */
const mountedNaturalRoots = new WeakSet();

function getMainModelName() {
    try {
        const context = getContext();
        const model = context.mainApi === 'openai' && typeof context.getChatCompletionModel === 'function'
            ? context.getChatCompletionModel()
            : '';
        if (model) return String(model);
        const status = String(context.onlineStatus ?? '');
        return status && status !== 'no_connection' ? status : '';
    } catch {
        return '';
    }
}

function describeModelText(settings) {
    const profiles = listConnectionProfiles();
    const result = describeNaturalModel(settings, { profiles, presets: JEV_DECISION_PRESETS, mainModel: getMainModelName() });
    if (result.state === 'missing') {
        return result.source === 'profile'
            ? t`That saved profile no longer exists. Choose another.`
            : t`That decision preset no longer exists. Choose another.`;
    }
    if (result.state === 'choose') {
        if (result.source === 'profile') return t`Choose a saved connection profile.`;
        if (result.source === 'decision') return t`Choose a decision preset.`;
        return t`Connect a model to use the main model.`;
    }
    if (result.source === 'profile') {
        return result.model ? t`${result.model} through '${result.name}'` : t`The model saved in '${result.name}'`;
    }
    if (result.source === 'decision') {
        return result.model ? `${result.name} (${result.model})` : result.name;
    }
    return result.model;
}

function fillDecisionPresets(select, selectedValue) {
    if (!(select instanceof HTMLSelectElement)) return;
    select.replaceChildren(new Option(t`Choose a decision preset`, ''));
    for (const family of new Set(JEV_DECISION_PRESETS.map(preset => preset.family))) {
        const group = document.createElement('optgroup');
        group.label = family;
        group.setAttribute('data-i18n-ignore', '');
        for (const preset of JEV_DECISION_PRESETS.filter(item => item.family === family)) {
            const option = new Option(preset.label, preset.id);
            option.setAttribute('data-i18n-ignore', '');
            group.append(option);
        }
        select.append(group);
    }
    if (selectedValue && !JEV_DECISION_PRESETS.some(preset => preset.id === selectedValue)) {
        const missing = new Option(t`Missing preset (${selectedValue})`, selectedValue);
        missing.setAttribute('data-i18n-ignore', '');
        select.append(missing);
    }
    select.value = selectedValue;
}

function fillProfiles(select, selectedValue) {
    if (!(select instanceof HTMLSelectElement)) return;
    populateConnectionProfileSelect(select, { emptyLabel: t`Choose a saved profile`, selectedValue });
}

/** @type {WeakMap<HTMLElement, { preset: string, request: number, busy: boolean }>} */
const naturalKeyStates = new WeakMap();

function describeKeyStatus({ host, source }) {
    if (source === 'own') return t`API key saved for ${host}.`;
    if (source === 'account') return t`Using your saved ${host} key from Connections. Save a key here to use a different one.`;
    return t`No API key saved for ${host}. Paste one here to use this preset.`;
}

/**
 * Reports, saves or clears the key for the chosen decision preset. The server never sends a key back.
 * @param {HTMLElement} panel
 * @param {string} [key] A key to save or '' to clear; leave out to only read the state.
 */
async function syncNaturalKey(panel, key) {
    const state = naturalKeyStates.get(panel);
    const request = ++state.request;
    const input = panel.querySelector('input');
    const status = panel.querySelector('[data-natural-key-status]');
    const clear = panel.querySelector('[data-natural-key-clear]');
    const changing = key !== undefined;
    state.busy = changing;
    try {
        const response = await fetch('/api/worldinfo/natural-key', { method: 'POST', headers: getRequestHeaders(),
            body: JSON.stringify({ preset: state.preset, ...(changing ? { key } : {}) }) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json();
        if (state.request !== request) return;
        if (changing) input.value = '';
        clear.hidden = result.source !== 'own';
        status.textContent = describeKeyStatus(result);
    } catch (error) {
        console.warn('[WI] Natural activation API key request failed', error);
        if (state.request === request) {
            status.textContent = changing ? t`Could not save the API key change. Try again.` : t`Could not check for a saved API key.`;
        }
    } finally {
        if (state.request === request) state.busy = false;
    }
}

/** Shows the key field for presets that call an online service, and re-reads its state when the preset changes. */
function renderNaturalKey(root, preset, refresh = false) {
    const panel = root.querySelector('[data-natural-key]');
    if (!(panel instanceof HTMLElement)) return;
    panel.hidden = !preset || !decisionPresetNeedsKey(preset);
    const id = panel.hidden ? '' : preset.id;
    const state = naturalKeyStates.get(panel) ?? { preset: '', request: 0, busy: false };
    naturalKeyStates.set(panel, state);
    if (state.preset === id && (!refresh || !id || state.busy)) return;
    if (state.preset !== id) {
        state.preset = id;
        state.request++;
        state.busy = false;
        panel.querySelector('input').value = '';
        panel.querySelector('[data-natural-key-status]').textContent = '';
        panel.querySelector('[data-natural-key-clear]').hidden = true;
    }
    if (id) void syncNaturalKey(panel);
}

function mountNaturalKey(root) {
    const panel = root.querySelector('[data-natural-key]');
    if (!(panel instanceof HTMLElement)) return;
    const input = panel.querySelector('input');
    const change = key => {
        if (!naturalKeyStates.get(panel)?.busy) void syncNaturalKey(panel, key);
    };
    const save = () => {
        const key = input.value.trim();
        if (key) change(key);
        else input.focus();
    };
    panel.querySelector('[data-natural-key-save]').addEventListener('click', save);
    panel.querySelector('[data-natural-key-clear]').addEventListener('click', () => change(''));
    input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        save();
    });
}

/**
 * Shows the stored natural activation settings in the form and hides controls that do not apply.
 * @param {HTMLElement} root
 * @param {object} [settings]
 * @param {{ refreshKey?: boolean }} [options] Whether to ask the server again if a key is saved.
 */
export function renderNaturalActivationControls(root, settings = getWorldInfoNaturalSettings(), { refreshKey = false } = {}) {
    if (!(root instanceof HTMLElement)) return;
    const values = getNaturalFormValues(settings);
    const visibility = getNaturalControlVisibility(settings);
    fillProfiles(root.querySelector('[data-natural-field="profileId"]'), String(values.profileId));
    fillDecisionPresets(root.querySelector('[data-natural-field="decisionPreset"]'), String(values.decisionPreset));
    for (const control of root.querySelectorAll('[data-natural-field]')) {
        const field = control.getAttribute('data-natural-field');
        const value = values[field];
        if (control instanceof HTMLInputElement && control.type === 'radio') {
            control.checked = control.value === value;
        } else if (control instanceof HTMLInputElement && control.type === 'checkbox') {
            control.checked = value === true;
        } else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
            if (field !== 'profileId' && field !== 'decisionPreset') control.value = String(value);
            if (control.id) {
                root.querySelectorAll(`.neo-range-input[data-for="${control.id}"]`).forEach(counter => {
                    if (counter instanceof HTMLInputElement) counter.value = String(value);
                });
            }
        }
    }
    for (const group of root.querySelectorAll('[data-natural-show]')) {
        const keys = String(group.getAttribute('data-natural-show') ?? '').split(/\s+/).filter(Boolean);
        group.toggleAttribute('hidden', !keys.some(key => visibility[key]));
    }
    renderNaturalKey(root, visibility.decision ? JEV_DECISION_PRESETS.find(preset => preset.id === values.decisionPreset) : null, refreshKey);
    root.dataset.naturalMode = String(values.mode);
    const model = root.querySelector('[data-natural-model]');
    if (model instanceof HTMLElement) {
        model.textContent = visibility.ai ? describeModelText(settings) : '';
    }
}

/**
 * Binds the natural activation form once. Every change is saved through updateWorldInfoNaturalSettings.
 * @param {HTMLElement|null} root
 */
export function mountNaturalActivationControls(root) {
    if (!(root instanceof HTMLElement)) return;
    if (mountedNaturalRoots.has(root)) {
        renderNaturalActivationControls(root);
        return;
    }
    mountedNaturalRoots.add(root);
    const apply = (control, value) => {
        const patch = readNaturalFormField(control.getAttribute('data-natural-field'), value);
        if (!patch) {
            renderNaturalActivationControls(root);
            return;
        }
        renderNaturalActivationControls(root, updateWorldInfoNaturalSettings(patch));
    };
    root.addEventListener('change', event => {
        const control = event.target;
        if (!(control instanceof HTMLElement) || !control.hasAttribute('data-natural-field')) return;
        if (control instanceof HTMLInputElement && control.type === 'checkbox') {
            apply(control, control.checked);
        } else if (control instanceof HTMLInputElement && control.type === 'radio') {
            if (control.checked) apply(control, control.value);
        } else if (control instanceof HTMLSelectElement) {
            apply(control, control.value);
        }
    });
    // Sliders save as they move; their number boxes reach them through the shared neo-range handlers.
    $(root).on('input', 'input[type="range"][data-natural-field]', function () {
        apply(this, this.value);
    });
    mountNaturalKey(root);
    root.addEventListener('inline-drawer-toggle', () => renderNaturalActivationControls(root, undefined, { refreshKey: true }));
    globalThis.addEventListener?.(NATURAL_SETTINGS_LOADED_EVENT, () => renderNaturalActivationControls(root));
    renderNaturalActivationControls(root);
    // The form ships inert, so nothing can be chosen before it is wired and its choices saved.
    root.querySelector('.wi-natural')?.removeAttribute('inert');
    root.closest('#wiNaturalActivation')?.setAttribute('data-natural-ready', 'true');
}

// --- Excluded entries picker -----------------------------------------------------------------

function getCharacter(chid) {
    const index = Number(chid);
    return Number.isInteger(index) && index >= 0 ? characters[index] ?? null : null;
}

/**
 * The lorebooks linked to a card: its main book, then its additional books.
 * @param {number|string} chid
 * @returns {string[]}
 */
export function getCardLinkedBooks(chid) {
    const character = getCharacter(chid);
    if (!character) return [];
    const fileName = getCharaFilename(Number(chid));
    const extras = world_info?.charLore?.find(item => item?.name === fileName)?.extraBooks;
    return [character.data?.extensions?.world, ...(Array.isArray(extras) ? extras : [])]
        .filter(name => typeof name === 'string' && name);
}

function getSuggestionNames(character) {
    const displayName = String(character?.data?.name || character?.name || '');
    return collectCardSuggestionNames({
        displayName,
        castGroups: getCharacterCast(character).map(member => getCastMemberLookupNames(member)),
        splitNames: suggestCastFromName(displayName),
    });
}

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

/** Text a person wrote (titles, book names, content) is shown as written. */
function userText(tag, className, text) {
    const node = element(tag, className, text);
    node.setAttribute('data-i18n-ignore', '');
    node.setAttribute('translate', 'no');
    return node;
}

function statusNote(row) {
    if (row.status === 'changed') {
        return t`This entry was '${row.storedTitle}' when you chose it. Check it is still the one this card covers.`;
    }
    if (row.status === 'missing') {
        return t`This entry no longer exists. Untick it to forget it.`;
    }
    return '';
}

function buildRow(row, selected, { suggestion = null } = {}) {
    const label = element('label', 'nn-card-exclusion-row');
    label.dataset.key = row.key;
    if (row.status !== 'ok') label.dataset.status = row.status;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selected.has(row.key);
    box.dataset.key = row.key;
    const text = element('span', 'nn-card-exclusion-text');
    const head = element('span', 'nn-card-exclusion-head');
    head.append(userText('span', 'nn-card-exclusion-title', row.title || t`Untitled entry`));
    if (row.status === 'changed') head.append(element('span', 'nn-card-exclusion-flag', t`Changed`));
    if (row.status === 'missing') head.append(element('span', 'nn-card-exclusion-flag', translate('Missing', 'scoped.natural.entry_missing')));
    text.append(head, userText('span', 'nn-card-exclusion-book', row.book));
    if (suggestion?.name) {
        const why = suggestion.reason === 'title' ? t`Same name as ${suggestion.name}` : t`Keywords name ${suggestion.name}`;
        text.append(element('span', 'nn-card-exclusion-reason', why));
    }
    if (row.preview) text.append(userText('span', 'nn-card-exclusion-preview', row.preview));
    const note = statusNote(row);
    if (note) text.append(element('span', 'nn-card-exclusion-note', note));
    label.append(box, text);
    return label;
}

async function loadBookEntries(name, cache) {
    if (cache.has(name)) return cache.get(name);
    const promise = (async () => {
        if (!world_names?.includes(name)) return null;
        try {
            const data = await loadWorldInfo(name);
            return data && typeof data.entries === 'object' ? { name, entries: data.entries } : null;
        } catch (error) {
            console.warn('[WI] Could not load a lorebook for the excluded entries picker', name, error);
            return null;
        }
    })();
    cache.set(name, promise);
    return promise;
}

/**
 * Opens the excluded entries picker for a card and saves the choices to the account.
 * @param {{ chid: number|string }} options
 * @returns {Promise<boolean>} Whether new choices were saved
 */
export async function openCardEntryExclusionPicker({ chid }) {
    const character = getCharacter(chid);
    const avatar = String(character?.avatar ?? '');
    if (!character || !avatar) {
        toastr.warning(t`Save this character first, then choose its excluded entries.`);
        return false;
    }
    const cardName = String(character.data?.name || character.name || '');
    const books = orderPickerBooks(world_names ?? [], getCardLinkedBooks(chid));
    const stored = getCardEntryExclusions(getCardEntryExclusionStore(), avatar);
    const selected = new Set();
    const cache = new Map();
    const storedBooks = [...new Set(stored.map(item => item.book))];
    const [linkedData, storedData] = await Promise.all([
        Promise.all(books.linked.map(name => loadBookEntries(name, cache))),
        Promise.all(storedBooks.map(name => loadBookEntries(name, cache))),
    ]);
    const loaded = new Map();
    for (const book of [...linkedData, ...storedData]) if (book) loaded.set(book.name, book);
    const bookOrder = [...books.linked, ...books.other];
    let rows = [];
    const rebuildRows = () => {
        rows = buildExclusionPickerRows({ books: bookOrder.map(name => loaded.get(name)).filter(Boolean), stored });
    };
    rebuildRows();
    const storedKeys = new Set(rows.filter(row => row.stored).map(row => row.key));
    for (const key of storedKeys) selected.add(key);
    const suggestions = buildPickerSuggestions({
        names: getSuggestionNames(character),
        books: books.linked.map(name => loaded.get(name)).filter(Boolean),
        excludedKeys: storedKeys,
    });

    const root = element('section', 'nn-card-exclusions');
    root.setAttribute('aria-labelledby', 'nn-card-exclusions-title');
    const heading = element('h3', 'nn-card-exclusions-title', t`Excluded entries`);
    heading.id = 'nn-card-exclusions-title';
    const cardLine = element('p', 'nn-card-exclusions-card');
    cardLine.append(cardName ? userText('span', '', cardName) : element('span', '', t`Nameless`));
    const note = element('p', 'nn-card-exclusions-note', t`These choices belong to this account and card. They don't change the shared lorebook.`);

    const tools = element('div', 'nn-card-exclusions-tools');
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole nn-card-exclusions-search';
    search.placeholder = t`Search entries`;
    search.setAttribute('aria-label', t`Search entries`);
    search.autocomplete = 'off';
    const bookSelect = document.createElement('select');
    bookSelect.className = 'text_pole nn-card-exclusions-book';
    bookSelect.setAttribute('aria-label', t`Lorebook`);
    if (books.linked.length) {
        const linkedGroup = document.createElement('optgroup');
        linkedGroup.label = t`Linked to this card`;
        linkedGroup.append(new Option(t`All linked lorebooks`, LINKED_BOOKS_FILTER));
        for (const name of books.linked) {
            const option = new Option(name, name);
            option.setAttribute('data-i18n-ignore', '');
            linkedGroup.append(option);
        }
        bookSelect.append(linkedGroup);
    }
    if (books.other.length) {
        const otherGroup = document.createElement('optgroup');
        otherGroup.label = books.linked.length ? t`Other lorebooks` : t`Lorebooks`;
        for (const name of books.other) {
            const option = new Option(name, name);
            option.setAttribute('data-i18n-ignore', '');
            otherGroup.append(option);
        }
        bookSelect.append(otherGroup);
    }
    bookSelect.value = books.linked.length ? LINKED_BOOKS_FILTER : (books.other[0] ?? '');
    bookSelect.disabled = !bookOrder.length;
    const onlyLabel = element('label', 'checkbox_label nn-card-exclusions-only');
    const onlyBox = document.createElement('input');
    onlyBox.type = 'checkbox';
    onlyLabel.append(onlyBox, element('span', '', t`Show excluded only`));
    tools.append(search, bookSelect, onlyLabel);

    const suggested = element('section', 'nn-card-exclusions-suggested');
    suggested.hidden = !suggestions.length;
    const suggestedList = element('div', 'nn-card-exclusions-list');
    suggested.append(
        element('h4', '', t`Suggested for this card`),
        element('p', 'nn-card-exclusions-hint', t`Tick the entries this card already covers.`),
        suggestedList,
    );

    const status = element('p', 'nn-card-exclusions-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const list = element('div', 'nn-card-exclusions-list nn-card-exclusions-entries');
    const empty = element('p', 'nn-card-exclusions-empty');
    const more = element('button', 'menu_button nn-card-exclusions-more', t`Show more`);
    more.type = 'button';
    root.append(heading, cardLine, note, tools, suggested, status, list, empty, more);

    let limit = EXCLUSION_PICKER_PAGE_SIZE;
    const rowByKey = () => new Map(rows.map(row => [row.key, row]));
    const syncBoxes = key => {
        for (const box of root.querySelectorAll('input[type="checkbox"][data-key]')) {
            if (box instanceof HTMLInputElement && box.dataset.key === key) box.checked = selected.has(key);
        }
    };
    const renderSuggestions = () => {
        const byKey = rowByKey();
        const fragment = document.createDocumentFragment();
        for (const suggestion of suggestions) {
            const row = byKey.get(suggestion.key);
            if (row) fragment.append(buildRow(row, selected, { suggestion }));
        }
        suggestedList.replaceChildren(fragment);
    };
    const activeBooks = () => {
        if (bookSelect.value === LINKED_BOOKS_FILTER) return books.linked;
        return bookSelect.value ? [bookSelect.value] : [];
    };
    const render = () => {
        const shown = sortExclusionPickerRows(filterExclusionPickerRows(rows, {
            query: search.value,
            books: activeBooks(),
            excludedOnly: onlyBox.checked,
            selected,
        }), { bookOrder });
        const fragment = document.createDocumentFragment();
        for (const row of shown.slice(0, limit)) fragment.append(buildRow(row, selected));
        list.replaceChildren(fragment);
        const left = shown.length - Math.min(limit, shown.length);
        more.hidden = left <= 0;
        more.textContent = t`Show more (${left})`;
        status.textContent = t`Excluded for this card: ${selected.size}`;
        empty.hidden = shown.length > 0;
        empty.textContent = !bookOrder.length ? t`There are no lorebooks yet.`
            : onlyBox.checked ? t`No excluded entries match.` : t`No entries match.`;
    };
    const refresh = () => {
        limit = EXCLUSION_PICKER_PAGE_SIZE;
        render();
    };
    let searchTimer = 0;
    search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = window.setTimeout(refresh, 120);
    });
    onlyBox.addEventListener('change', refresh);
    bookSelect.addEventListener('change', async () => {
        const missing = activeBooks().filter(name => !loaded.has(name));
        if (missing.length) {
            list.setAttribute('aria-busy', 'true');
            empty.hidden = false;
            empty.textContent = t`Loading entries...`;
            list.replaceChildren();
            const data = await Promise.all(missing.map(name => loadBookEntries(name, cache)));
            for (const book of data) if (book) loaded.set(book.name, book);
            rebuildRows();
            list.removeAttribute('aria-busy');
        }
        refresh();
    });
    more.addEventListener('click', () => {
        limit += EXCLUSION_PICKER_PAGE_SIZE;
        render();
    });
    root.addEventListener('change', event => {
        const box = event.target;
        if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox' || !box.dataset.key) return;
        if (box.checked) selected.add(box.dataset.key);
        else selected.delete(box.dataset.key);
        syncBoxes(box.dataset.key);
        status.textContent = t`Excluded for this card: ${selected.size}`;
    });

    renderSuggestions();
    render();

    let saved = false;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Save exclusions`,
        cancelButton: t`Cancel`,
        wide: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        onClosing: async () => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const entries = buildExclusionSelection(rows, selected);
            const buttons = popup.dlg?.querySelectorAll('.popup-controls .menu_button') ?? [];
            buttons.forEach(button => button.toggleAttribute('disabled', true));
            try {
                await updateCardEntryExclusions(store => setCardEntryExclusions(store, avatar, entries));
                saved = true;
                return true;
            } catch (error) {
                console.error('[WI] Could not save excluded entries', error);
                toastr.error(t`Excluded entries could not be saved. Try again.`);
                return false;
            } finally {
                buttons.forEach(button => button.toggleAttribute('disabled', false));
            }
        },
    });
    popup.dlg?.classList.add('nn-card-exclusions-dialog');
    await popup.show();
    return saved;
}
