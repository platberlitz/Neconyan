/**
 * Touch-friendly checkbox/chip picker backed by a hidden <select multiple>.
 * Keeps the backing <select> as the single source of truth for values and change events.
 */

function unwrapSelect(selectElement) {
    if (!selectElement) return null;
    if (typeof selectElement === 'object' && 'jquery' in selectElement) {
        return selectElement[0] ?? null;
    }
    return selectElement;
}

function normaliseSearch(text) {
    return String(text ?? '').trim().toLowerCase();
}

function findPickerContainer(select) {
    if (!select?.id) return null;
    const scope = select.closest?.('.ica--editor, .ica--editor-row, form') || select.ownerDocument;
    return scope?.querySelector?.(`.ica--multi-picker[data-ica-picker-for="${select.id}"]`) ?? null;
}

function updatePickerStatus(container, select) {
    const selectedCount = Array.from(select.options).filter(option => !option.disabled && option.selected).length;
    const status = container.querySelector('.ica--multi-picker-count');
    if (status) {
        status.textContent = selectedCount === 1 ? '1 selected' : `${selectedCount} selected`;
    }
    const clearButton = container.querySelector('.ica--multi-picker-clear');
    if (clearButton) {
        clearButton.hidden = selectedCount === 0;
    }
}

/**
 * Builds the small round picture for an `<option data-ica-option-avatar-src="...">`,
 * or returns null when the option has no picture.
 * @param {Document} doc Document that owns the picker
 * @param {HTMLOptionElement} option Backing select option
 * @returns {HTMLImageElement | null}
 */
function createPickerAvatar(doc, option) {
    const src = String(option.dataset?.icaOptionAvatarSrc ?? '').trim();
    if (!src) return null;

    const avatar = doc.createElement('img');
    avatar.className = 'ica--multi-picker-option-avatar';
    avatar.alt = '';
    avatar.decoding = 'async';
    avatar.loading = 'lazy';
    avatar.addEventListener('error', () => {
        avatar.classList.add('is-broken');
        const row = avatar.parentNode;
        row?.classList?.remove('has-avatar');
    });
    avatar.src = src;
    return avatar;
}

export function syncEditorMultiPicker(selectElement) {
    const select = unwrapSelect(selectElement);
    if (!select) return null;
    const container = findPickerContainer(select);
    if (!container) return null;

    const doc = container.ownerDocument || document;
    const previousQuery = container.querySelector('.ica--multi-picker-search')?.value || '';
    const allOptions = Array.from(select.options || []);
    const activeOptions = allOptions.filter(option => !option.disabled);
    const emptyOption = allOptions.find(option => option.disabled);

    container.textContent = '';

    if (!activeOptions.length) {
        const empty = doc.createElement('div');
        empty.className = 'ica--multi-picker-empty';
        empty.textContent = emptyOption?.textContent?.trim() || 'No options available';
        container.appendChild(empty);
        return container;
    }

    const header = doc.createElement('div');
    header.className = 'ica--multi-picker-header';

    const count = doc.createElement('span');
    count.className = 'ica--multi-picker-count';
    count.setAttribute('role', 'status');
    header.appendChild(count);

    const clearButton = doc.createElement('button');
    clearButton.type = 'button';
    clearButton.className = 'menu_button ica--multi-picker-clear';
    clearButton.textContent = 'Clear';
    clearButton.addEventListener('click', () => {
        let changed = false;
        for (const option of activeOptions) {
            if (option.selected) {
                option.selected = false;
                changed = true;
            }
        }
        container.querySelectorAll('.ica--multi-picker-option').forEach(label => {
            label.classList.remove('is-selected');
            const input = label.querySelector('input[type="checkbox"]');
            if (input) input.checked = false;
        });
        updatePickerStatus(container, select);
        if (changed) {
            select.dispatchEvent(new Event('change', { bubbles: true }));
            select.dispatchEvent(new CustomEvent('ica:picker-change', { bubbles: true }));
        }
    });
    header.appendChild(clearButton);
    container.appendChild(header);

    let searchInput = null;
    if (activeOptions.length > 5) {
        searchInput = doc.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'text_pole ica--multi-picker-search';
        searchInput.placeholder = 'Filter list...';
        searchInput.setAttribute('aria-label', 'Filter options');
        searchInput.value = previousQuery;
        container.appendChild(searchInput);
    }

    const list = doc.createElement('div');
    list.className = 'ica--multi-picker-list';

    const rows = [];
    for (const option of activeOptions) {
        const label = doc.createElement('label');
        label.className = 'checkbox_label ica--multi-picker-option';
        if (option.selected) label.classList.add('is-selected');

        const checkbox = doc.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = option.value;
        checkbox.checked = Boolean(option.selected);

        const text = doc.createElement('span');
        text.className = 'ica--multi-picker-option-label';
        text.textContent = option.textContent ?? option.value;
        if (option.hasAttribute?.('data-i18n-ignore')) {
            text.setAttribute('data-i18n-ignore', '');
        }

        // An option that names a picture (a character's avatar) shows it between the
        // checkbox and the label. A picture that fails to load leaves a plain row.
        const avatar = createPickerAvatar(doc, option);
        if (avatar) label.classList.add('has-avatar');

        checkbox.addEventListener('change', () => {
            option.selected = checkbox.checked;
            label.classList.toggle('is-selected', checkbox.checked);
            updatePickerStatus(container, select);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            select.dispatchEvent(new CustomEvent('ica:picker-change', { bubbles: true }));
        });

        label.appendChild(checkbox);
        if (avatar) label.appendChild(avatar);
        label.appendChild(text);
        list.appendChild(label);
        rows.push({ label, text: normaliseSearch(option.textContent) });
    }

    if (searchInput) {
        const applyFilter = () => {
            const query = normaliseSearch(searchInput.value);
            for (const row of rows) {
                row.label.classList.toggle('displayNone', Boolean(query) && !row.text.includes(query));
            }
        };
        searchInput.addEventListener('input', applyFilter);
        if (previousQuery) applyFilter();
    }

    container.appendChild(list);
    updatePickerStatus(container, select);
    return container;
}
