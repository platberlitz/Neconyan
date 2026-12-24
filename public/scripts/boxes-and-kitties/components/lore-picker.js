import { h } from '../ui.js';
import { filterAndRankLorebooks } from '../../util/lorebook-fuzzy-search.js';

export function createLorebookPicker({ books = [], max, idPrefix, selected = [], title, footer, dataset, onChange }) {
    const chosen = new Set(selected), p = 'bk-cast-picker-', label = 'Search lorebooks';
    const status = h('p', { class: 'bk-quiet bk-lore-status' });
    const match = h('span', { class: `${p}match`, role: 'status', 'aria-live': 'polite', hidden: true });
    const empty = h('p', { class: `${p}empty`, text: 'No lorebooks match that search.', hidden: true });
    const list = h('div', { class: 'bk-lore-list', role: 'group', 'aria-label': 'Attach lorebooks' });

    const qVal = () => String(search.value || '').trim();
    const clear = () => { search.value = ''; render(); search.focus(); };
    const search = h('input', {
        type: 'text', role: 'searchbox', id: `${idPrefix}-search`, class: `${p}search`,
        placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: false,
        dataset: { bkLoreSearch: 'true' }, oninput: render,
        onkeydown: e => { if (e.key === 'Escape' && qVal()) { e.preventDefault(); e.stopPropagation(); clear(); } },
    });
    const clearBtn = h('button', {
        type: 'button', class: `${p}tool`, text: 'Clear', 'aria-label': 'Clear search',
        hidden: true, dataset: { bkLoreSearchClear: 'true' }, onclick: clear,
    });

    const entries = books.map((book, i) => {
        const id = `${idPrefix}-${i}`;
        const box = h('input', {
            type: 'checkbox', id, class: 'bk-accept-box', checked: chosen.has(book.name), dataset: { bkLoreBook: book.name },
            onchange: () => {
                if (box.checked && chosen.size >= max) { box.checked = false; return; }
                chosen[box.checked ? 'add' : 'delete'](book.name);
                refresh();
                onChange?.(books.map(b => b.name).filter(n => chosen.has(n)));
            },
        });
        return {
            book, box,
            row: h('label', { class: 'bk-accept bk-lore-item', for: id }, [
                box,
                h('span', { class: 'bk-lore-name', text: book.name, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-quiet bk-lore-count', text: book.entryCount === 1 ? '1 entry' : `${book.entryCount} entries` }),
            ]),
        };
    });

    function refresh() {
        const n = chosen.size;
        entries.forEach(({ book, box }) => { box.checked = chosen.has(book.name); box.disabled = !box.checked && n >= max; });
        status.textContent = n
            ? `${n} of ${max} lorebooks attached. Read-only: Roleplay World Info stays untouched.`
            : 'Read-only attachment. Never changes your Roleplay World Info settings.';
    }

    function render() {
        const q = qVal();
        const shown = q ? filterAndRankLorebooks(entries, q, { getPrimary: e => e.book.name, getSecondary: e => e.book.folder || '' }) : entries;
        list.replaceChildren(...shown.map(e => e.row));
        list.hidden = !shown.length;
        empty.hidden = !q || shown.length > 0;
        clearBtn.hidden = match.hidden = !q;
        match.textContent = q ? (shown.length ? `${shown.length} of ${books.length}` : 'No matches') : '';
    }

    refresh(); render();
    return {
        element: h('div', { class: 'bk-field bk-lore-picker', dataset }, [
            title, status, h('div', { class: `${p}search-row` }, [search, clearBtn, match]), list, empty, footer,
        ]),
        syncSelection(next = []) { chosen.clear(); next.forEach(n => chosen.add(n)); refresh(); },
    };
}
