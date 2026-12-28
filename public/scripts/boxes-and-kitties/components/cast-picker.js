/** Library cast picker for setup; never changes the Roleplay character library. */

import { clear, h } from '../ui.js';

function el(tag, { className, attrs, ...rest } = {}, children = []) {
    const props = { ...rest };
    if (className) props.class = className;
    if (attrs && typeof attrs === 'object') Object.assign(props, attrs);
    return h(tag, props, children);
}

const PAGE_LIMIT = 48;
const SEARCH_DEBOUNCE_MS = 150;
const RECOMMENDED_STARTERS = 3;

function initialsFor(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
}

export function tagLabel(entry) {
    if (typeof entry === 'string') return entry.trim();
    if (entry && typeof entry === 'object' && typeof entry.tag === 'string') return entry.tag.trim();
    return '';
}

export function normaliseTagList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of list) {
        const label = tagLabel(entry);
        if (!label) continue;
        const folded = label.toLowerCase();
        if (seen.has(folded)) continue;
        seen.add(folded);
        out.push(label);
    }
    return out;
}

export function createCastPicker({
    api,
    signal = null,
    hasAuthoredCompanion = false,
    onChange = null,
    initialSelection = null,
    hint = '',
    // A kamige has little room, and everybody invited stays on its list, card or no card.
    kamige = false,
    // Is it a kamige written ahead? An invited guest would be in no scene of it.
    written = () => false,
}) {
    const root = el('div', { className: 'bk-cast-picker', attrs: { 'data-bk-cast-picker': 'true' } });
    const backingSelect = el('select', {
        className: 'bk-cast-picker-backing',
        attrs: {
            multiple: 'multiple',
            'aria-hidden': 'true',
            tabindex: '-1',
        },
    });

    const header = el('div', { className: 'bk-cast-picker-header' });
    const statusPill = el('span', {
        className: 'bk-cast-picker-count',
        text: 'None selected',
        attrs: { role: 'status', 'aria-live': 'polite' },
    });
    const actionsRow = el('div', { className: 'bk-cast-picker-actions' });
    const selectedOnlyBtn = el('button', {
        className: 'bk-cast-picker-tool',
        text: 'Selected only',
        attrs: { type: 'button', 'aria-pressed': 'false' },
    });
    const addAllBtn = el('button', {
        className: 'bk-cast-picker-tool',
        text: 'Add all',
        attrs: { type: 'button' },
    });
    const clearBtn = el('button', {
        className: 'bk-cast-picker-tool',
        text: 'Clear',
        attrs: { type: 'button' },
    });
    const undoBtn = el('button', {
        className: 'bk-cast-picker-tool',
        text: 'Undo',
        attrs: { type: 'button', hidden: 'hidden' },
    });
    // With a hint of its own the list is a plain pick: no roles, no 'Add all'.
    actionsRow.append(...[selectedOnlyBtn, hint ? null : addAllBtn, clearBtn, undoBtn].filter(Boolean));
    header.append(statusPill, actionsRow);

    const searchRow = el('div', { className: 'bk-cast-picker-search-row' });
    const searchInput = el('input', {
        className: 'bk-cast-picker-search',
        attrs: {
            type: 'search',
            placeholder: 'Search characters or tags',
            'aria-label': 'Search characters or tags',
            autocomplete: 'off',
            spellcheck: 'false',
        },
    });
    const matchCount = el('span', {
        className: 'bk-cast-picker-match',
        text: '',
        attrs: { 'aria-live': 'polite' },
    });
    searchRow.append(searchInput, matchCount);

    const tagRail = el('div', { className: 'bk-cast-picker-tags', attrs: { hidden: 'hidden' } });
    const roleHint = el('p', {
        className: 'bk-cast-picker-hint',
    });
    const largeWarn = el('p', {
        className: 'bk-cast-large-warn',
        attrs: { role: 'status', 'aria-live': 'polite', hidden: 'hidden' },
    });
    const feedback = el('p', {
        className: 'bk-cast-picker-feedback',
        attrs: { role: 'status', 'aria-live': 'polite', hidden: 'hidden' },
    });
    const retrySave = el('button', {
        className: 'bk-cast-picker-tool', text: 'Retry', attrs: { type: 'button', hidden: 'hidden' },
    });
    const list = el('div', { className: 'bk-cast-picker-list' });
    const moreWrap = el('div', { className: 'bk-cast-picker-more-wrap', attrs: { hidden: 'hidden' } });
    const moreBtn = el('button', {
        className: 'bk-cast-picker-more',
        text: 'Load more characters',
        attrs: { type: 'button' },
    });
    moreWrap.append(moreBtn);

    root.append(backingSelect, header, searchRow, tagRail, roleHint, largeWarn, feedback, retrySave, list, moreWrap);

    let selectionId = null;
    let selectionRevision = 0;
    let manifestHash = null;
    let canUndo = false;
    let selectedMap = new Map();
    let authoredCompanion = Boolean(hasAuthoredCompanion);

    let query = '';
    let activeTag = '';
    let selectedOnly = false;
    let items = [];
    let allTags = [];
    let total = 0;
    let matched = 0;
    let nextCursor = null;
    let loading = false;
    let busy = false;
    let searchTimer = null;
    let requestToken = 0;

    function totalMainCount() {
        return starterCount() + (authoredCompanion ? 1 : 0);
    }

    function starterCount() {
        let count = 0;
        for (const entry of selectedMap.values()) {
            if (entry.role === 'starter') count += 1;
        }
        return count;
    }

    let failedSave;
    function setFeedback(text = '') {
        text = failedSave?.error.message || text;
        feedback.textContent = text;
        feedback.hidden = !text;
    }

    function emitChange() {
        if (typeof onChange !== 'function') return;
        const count = selectedMap.size;
        onChange({
            count,
            starters: starterCount(),
            guests: count - starterCount(),
            id: count > 0 && selectionId ? selectionId : null,
            revision: selectionRevision,
            manifestHash,
            selection: count > 0 && selectionId
                ? { id: selectionId, revision: selectionRevision, manifestHash }
                : null,
        });
    }

    function applyServerSelection(doc) {
        if (!doc) return;
        selectionId = doc.id || selectionId;
        selectionRevision = Number.isInteger(doc.revision) ? doc.revision : selectionRevision;
        manifestHash = doc.manifestHash || manifestHash;
        canUndo = Boolean(doc.canUndo);
        selectedMap = new Map();
        for (const entry of Array.isArray(doc.items) ? doc.items : []) {
            if (entry?.key) selectedMap.set(entry.key, entry);
        }
        emitChange();
    }

    async function ensureSelection() {
        if (selectionId) return selectionId;
        const created = await api.createCastSelection({});
        applyServerSelection(created);
        return selectionId;
    }

    function renderHeader() {
        const count = selectedMap.size;
        const starters = starterCount();
        const mains = totalMainCount();
        statusPill.textContent = count === 0
            ? 'None selected'
            : starters > 0
                ? `${count} selected (${starters} main)`
                : `${count} selected`;
        const overRecommended = mains > RECOMMENDED_STARTERS;
        largeWarn.hidden = !overRecommended;
        largeWarn.textContent = overRecommended
            ? `Large main cast (${mains} main characters): best with a state-of-the-art model and significantly raises prompt token cost. Three fight in battle while the rest travel at camp (swappable at act breaks).`
            : '';
        clearBtn.disabled = busy || count === 0;
        addAllBtn.disabled = busy || matched === 0;
        selectedOnlyBtn.setAttribute('aria-pressed', selectedOnly ? 'true' : 'false');
        undoBtn.hidden = !canUndo;
        undoBtn.disabled = busy || !canUndo;
        retrySave.hidden = !failedSave;
        retrySave.disabled = busy;

        if (total > 0) {
            matchCount.textContent = selectedOnly
                ? `${count} of ${total}`
                : `${matched} of ${total}`;
        } else {
            matchCount.textContent = '';
        }
    }

    function renderTags() {
        clear(tagRail);
        const visibleTags = normaliseTagList(allTags);
        if (!visibleTags.length) {
            tagRail.hidden = true;
            return;
        }
        tagRail.hidden = false;
        const activeLower = String(activeTag || '').toLowerCase();
        const allChip = el('button', {
            className: `bk-cast-tag-chip${activeTag ? '' : ' is-active'}`,
            text: 'All tags',
            attrs: { type: 'button', 'aria-pressed': activeTag ? 'false' : 'true' },
        });
        allChip.addEventListener('click', () => {
            if (!activeTag) return;
            activeTag = '';
            loadLibrary({ append: false });
        });
        tagRail.append(allChip);
        for (const tag of visibleTags.slice(0, 18)) {
            const pressed = activeLower === tag.toLowerCase();
            const chip = el('button', {
                className: `bk-cast-tag-chip${pressed ? ' is-active' : ''}`,
                text: tag,
                attrs: {
                    type: 'button',
                    'aria-pressed': pressed ? 'true' : 'false',
                    'data-i18n-ignore': 'true',
                },
            });
            chip.addEventListener('click', () => {
                activeTag = pressed ? '' : tag;
                loadLibrary({ append: false });
            });
            tagRail.append(chip);
        }
    }

    function visibleRows() {
        if (!selectedOnly && (!kamige || query || activeTag)) return items;
        const known = new Map(items.map(item => [item.key, item]));
        const out = [];
        for (const [key, entry] of selectedMap.entries()) {
            const match = known.get(key);
            if (match) {
                if (selectedOnly) out.push(match);
            } else {
                out.push({
                    key,
                    avatar: entry.avatar || key,
                    name: entry.name || key,
                    tags: [],
                    available: true,
                });
            }
        }
        return selectedOnly ? out : out.concat(items);
    }

    function syncBackingSelect(rows) {
        clear(backingSelect);
        for (const item of rows) {
            const opt = el('option', {
                text: item.name,
                attrs: { value: item.key },
            });
            opt.selected = selectedMap.has(item.key);
            backingSelect.append(opt);
        }
    }

    function renderRows() {
        renderHeader();
        roleHint.textContent = hint || (kamige && 'A kamige has room for two invited characters, or one when your Game Master is somebody to bond with.') || (written()
            ? 'Main characters come along from turn 1 and can be talked to. They have no scenes of their own here, and you cannot bond with them. Guests only turn up if the Game Master mentions them.'
            : 'Invite as many library characters as you like. Any number of main characters can travel in the story from turn 1; in battle, 3 fight alongside you while the rest wait at camp (swappable at act breaks).');
        const rows = visibleRows();
        syncBackingSelect(rows);
        clear(list);

        if (loading && rows.length === 0) {
            list.append(el('p', { className: 'bk-cast-picker-empty', text: 'Loading characters...' }));
            moreWrap.hidden = true;
            return;
        }
        if (rows.length === 0) {
            list.append(el('p', {
                className: 'bk-cast-picker-empty',
                text: selectedOnly
                    ? 'No characters selected yet.'
                    : (query || activeTag)
                        ? 'No characters match your filter.'
                        : 'No character cards found in your library.',
            }));
            moreWrap.hidden = true;
            return;
        }

        for (const item of rows) {
            const chosen = selectedMap.get(item.key) || null;
            const isSelected = Boolean(chosen);
            const role = chosen?.role === 'starter' ? 'starter' : 'guest';

            const row = el('div', {
                className: `bk-cast-picker-row${isSelected ? ' is-selected' : ''}`,
                attrs: { 'data-cast-key': item.key },
            });

            const label = el('label', { className: 'bk-cast-picker-option' });
            const checkbox = el('input', {
                className: 'bk-cast-picker-check',
                attrs: { type: 'checkbox' },
            });
            checkbox.checked = isSelected;
            checkbox.disabled = busy;
            checkbox.addEventListener('change', () => {
                toggleItem(item, checkbox.checked);
            });

            const avatarWrap = el('span', { className: 'bk-cast-picker-avatar-wrap', attrs: { 'aria-hidden': 'true' } });
            const fallback = el('span', {
                className: 'bk-cast-picker-avatar-fallback',
                text: initialsFor(item.name),
            });
            const img = el('img', {
                className: 'bk-cast-picker-avatar',
                attrs: {
                    src: api.avatarThumbnailUrl(item.avatar),
                    alt: '',
                    loading: 'lazy',
                    decoding: 'async',
                },
            });
            img.addEventListener('error', () => {
                img.hidden = true;
                fallback.classList.add('is-shown');
            });
            avatarWrap.append(img, fallback);

            const copy = el('span', { className: 'bk-cast-picker-copy' });
            copy.append(el('span', {
                className: 'bk-cast-picker-name',
                text: item.name,
                attrs: { 'data-i18n-ignore': 'true' },
            }));
            const rowTags = normaliseTagList(item.tags);
            if (rowTags.length > 0) {
                const tagsLine = el('span', { className: 'bk-cast-picker-row-tags' });
                for (const tag of rowTags.slice(0, 3)) {
                    tagsLine.append(el('span', {
                        className: 'bk-cast-picker-row-tag',
                        text: tag,
                        attrs: { 'data-i18n-ignore': 'true' },
                    }));
                }
                copy.append(tagsLine);
            }

            label.append(checkbox, avatarWrap, copy);
            row.append(label);

            if (isSelected && !hint) {
                const roleBtn = el('button', {
                    className: `bk-cast-role-toggle${role === 'starter' ? ' is-starter' : ''}`,
                    text: role === 'starter' ? 'Main character' : 'Guest',
                    attrs: {
                        type: 'button',
                        'aria-pressed': role === 'starter' ? 'true' : 'false',
                        title: role === 'starter'
                            ? 'In your story party from turn 1 (tap to make a guest)'
                            : written() ? 'Tap to make a main character' : 'Rotating guest (tap to make a main character)',
                    },
                });
                roleBtn.disabled = busy;
                roleBtn.addEventListener('click', () => {
                    const nextRole = role === 'starter' ? 'guest' : 'starter';
                    updateRole(item.key, nextRole);
                });
                row.append(roleBtn);
            }

            list.append(row);
        }

        moreWrap.hidden = selectedOnly || !nextCursor;
        moreBtn.disabled = loading || busy;
    }

    let mutationTail = Promise.resolve();
    let pendingMutations = 0;

    function mutate(body) {
        pendingMutations += 1;
        busy = true;
        setFeedback('');
        list.querySelectorAll('input, button').forEach(control => { control.disabled = true; });
        renderHeader();
        const run = async () => {
            try {
                if (failedSave && failedSave.body !== body) return;
                const id = await ensureSelection();
                const updated = await api.updateCastSelection(id, body);
                failedSave = null;
                setFeedback('');
                applyServerSelection(updated);
            } catch (error) {
                if (error?.code === 'unknown_cast_selection') selectionId = null;
                failedSave = { body, error: new Error(error?.message || 'Could not update your character selection.') };
                setFeedback();
            } finally {
                pendingMutations = Math.max(0, pendingMutations - 1);
                busy = pendingMutations > 0;
                if (!busy) renderRows();
                else renderHeader();
            }
        };
        mutationTail = mutationTail.then(run, run);
        return mutationTail;
    }
    retrySave.addEventListener('click', () => { if (failedSave) void mutate(failedSave.body); });

    const newRole = () => written() ? 'starter' : 'guest';

    async function toggleItem(item, checked) {
        await mutate({
            op: checked ? 'add' : 'remove',
            items: [{ key: item.key, role: newRole() }],
        });
    }

    async function updateRole(key, role) {
        await mutate({
            op: 'roles',
            items: [{ key, role }],
        });
    }

    async function loadLibrary({ append = false } = {}) {
        const token = ++requestToken;
        loading = true;
        setFeedback('');
        if (!append) renderRows();
        try {
            const page = await api.castLibrary({
                q: query,
                tag: activeTag,
                cursor: append ? (nextCursor || '') : '',
                limit: PAGE_LIMIT,
            });
            if (token !== requestToken || signal?.aborted) return;
            items = append ? items.concat(page.items || []) : (page.items || []);
            total = Number(page.total || 0);
            matched = Number(page.matched || 0);
            nextCursor = page.next || null;
            if (!append && Array.isArray(page.allTags)) {
                allTags = normaliseTagList(page.allTags);
                renderTags();
            }
        } catch (error) {
            if (token !== requestToken) return;
            setFeedback(error?.message || 'Could not load your character library.');
        } finally {
            if (token === requestToken) {
                loading = false;
                renderRows();
            }
        }
    }

    searchInput.addEventListener('input', () => {
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            query = searchInput.value.trim();
            loadLibrary({ append: false });
        }, SEARCH_DEBOUNCE_MS);
    });

    selectedOnlyBtn.addEventListener('click', () => {
        selectedOnly = !selectedOnly;
        renderRows();
    });

    addAllBtn.addEventListener('click', () => {
        mutate({ op: 'all', role: newRole(), q: query, tag: activeTag });
    });

    clearBtn.addEventListener('click', () => {
        mutate({ op: 'clear' });
    });

    undoBtn.addEventListener('click', () => {
        mutate({ op: 'undo' });
    });

    moreBtn.addEventListener('click', () => {
        if (!nextCursor || loading) return;
        loadLibrary({ append: true });
    });

    if (signal) {
        signal.addEventListener('abort', () => {
            if (searchTimer) clearTimeout(searchTimer);
        }, { once: true });
    }

    const load = id => api.castSelection(id).then(doc => {
        if (doc?.id === selectionId && doc.revision < selectionRevision) return;
        applyServerSelection(doc);
        renderHeader();
        renderRows();
    });

    // A campaign build reopens with the selection it saved.
    if (initialSelection) {
        load(initialSelection).catch(error => {
            if (kamige) setFeedback(error?.message || 'Could not load your character library.');
        });
    }
    loadLibrary({ append: false });

    return {
        el: root,
        element: root,
        setAuthoredCompanion(present) {
            authoredCompanion = Boolean(present);
            renderRows();
        },
        /** The account may have put a name or role right while saving: the list shows it as it is now. */
        follow(ref) {
            if (ref?.id === selectionId && ref.revision > selectionRevision) load(ref.id).catch(() => {});
        },
        async saved() {
            await mutationTail;
            if (failedSave) {
                root.closest('details')?.setAttribute('open', '');
                throw failedSave.error;
            }
        },
        getSelection() {
            if (!selectionId || selectedMap.size === 0) return null;
            return {
                id: selectionId,
                revision: selectionRevision,
                manifestHash,
            };
        },
    };
}
