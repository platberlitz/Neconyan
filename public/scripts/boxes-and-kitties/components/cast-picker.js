/**
 * Unlimited character library picker for Boxes & Kitties setup.
 * Mirrors the Chatroom Extra Character Reactions & Meower invite picker
 * interaction model (hidden backing <select multiple>, 150ms debounced
 * search, tappable tag filters, selected-only view, Add all / Clear / Undo,
 * 44px phone rows, round 2rem avatars, ginger selection edge) without
 * mutating the RP character library.
 */

import { clear, h } from '../ui.js';

function el(tag, { className, attrs, ...rest } = {}, children = []) {
    const props = { ...rest };
    if (className) props.class = className;
    if (attrs && typeof attrs === 'object') Object.assign(props, attrs);
    return h(tag, props, children);
}

const PAGE_LIMIT = 48;
const SEARCH_DEBOUNCE_MS = 150;
const MAX_STARTERS = 2;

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
    actionsRow.append(selectedOnlyBtn, addAllBtn, clearBtn, undoBtn);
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
        text: 'Invite as many library characters as you like. Up to 2 can start beside you; everyone else enters as a rotating guest, and you can prioritise one at a time.',
    });
    const feedback = el('p', {
        className: 'bk-cast-picker-feedback',
        attrs: { role: 'status', 'aria-live': 'polite', hidden: 'hidden' },
    });
    const list = el('div', { className: 'bk-cast-picker-list' });
    const moreWrap = el('div', { className: 'bk-cast-picker-more-wrap', attrs: { hidden: 'hidden' } });
    const moreBtn = el('button', {
        className: 'bk-cast-picker-more',
        text: 'Load more characters',
        attrs: { type: 'button' },
    });
    moreWrap.append(moreBtn);

    root.append(backingSelect, header, searchRow, tagRail, roleHint, feedback, list, moreWrap);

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

    function starterLimit() {
        return Math.max(0, MAX_STARTERS - (authoredCompanion ? 1 : 0));
    }

    function starterCount() {
        let count = 0;
        for (const entry of selectedMap.values()) {
            if (entry.role === 'starter') count += 1;
        }
        return count;
    }

    function setFeedback(text = '') {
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
        statusPill.textContent = count === 0
            ? 'None selected'
            : starters > 0
                ? `${count} selected (${starters} starter${starters === 1 ? '' : 's'})`
                : `${count} selected`;
        clearBtn.disabled = busy || count === 0;
        addAllBtn.disabled = busy || matched === 0;
        selectedOnlyBtn.setAttribute('aria-pressed', selectedOnly ? 'true' : 'false');
        undoBtn.hidden = !canUndo;
        undoBtn.disabled = busy || !canUndo;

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
        if (!selectedOnly) return items;
        const known = new Map(items.map(item => [item.key, item]));
        const out = [];
        for (const [key, entry] of selectedMap.entries()) {
            const match = known.get(key);
            if (match) {
                out.push(match);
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
        return out;
    }

    function syncBackingSelect(rows) {
        clear(backingSelect);
        for (const item of rows) {
            const opt = el('option', {
                text: `${item.name} (${item.avatar})`,
                attrs: { value: item.key },
            });
            opt.selected = selectedMap.has(item.key);
            backingSelect.append(opt);
        }
    }

    function renderRows() {
        renderHeader();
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

        const cap = starterLimit();
        const currentStarters = starterCount();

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
                text: `${item.name} (${item.avatar})`,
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

            if (isSelected) {
                const canPromote = role === 'starter' || currentStarters < cap;
                const roleBtn = el('button', {
                    className: `bk-cast-role-toggle${role === 'starter' ? ' is-starter' : ''}`,
                    text: role === 'starter' ? 'Starter' : 'Guest',
                    attrs: {
                        type: 'button',
                        'aria-pressed': role === 'starter' ? 'true' : 'false',
                        title: role === 'starter'
                            ? 'Starts beside you (tap to switch to rotating guest)'
                            : canPromote
                                ? 'Rotating guest (tap to start beside you)'
                                : `Starter limit reached (${MAX_STARTERS} max including story companion)`,
                    },
                });
                roleBtn.disabled = busy || (!canPromote && role !== 'starter');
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

    async function mutate(body) {
        if (busy) return;
        busy = true;
        setFeedback('');
        renderHeader();
        try {
            const id = await ensureSelection();
            const updated = await api.updateCastSelection(id, body);
            applyServerSelection(updated);
        } catch (error) {
            setFeedback(error?.message || 'Could not update your character selection.');
        } finally {
            busy = false;
            renderRows();
        }
    }

    async function toggleItem(item, checked) {
        await mutate({
            op: checked ? 'add' : 'remove',
            items: [{ key: item.key, role: 'guest' }],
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
        mutate({ op: 'all', q: query, tag: activeTag });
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

    loadLibrary({ append: false });

    return {
        el: root,
        element: root,
        setAuthoredCompanion(present) {
            authoredCompanion = Boolean(present);
            renderRows();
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
