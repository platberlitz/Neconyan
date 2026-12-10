import { createSelectPicker } from '../select-picker.js';
import { translate } from './captions.js';
import { button, element } from './fields.js';
import { creatorReferenceNames } from './lore-context.js';
import { CREATOR_WEB_HELP, renderCreatorWeb } from './web-search.js';
import { formatLocaleSlots } from '../localization-format.js';

/*
 * Read-only reference lorebooks for Catelier.
 *
 * `model.js` must stay importable under Node, so the browser side of lorebooks lives here: the library list and
 * the book loader come from world-info.js, imported lazily. Every loaded book is a deep copy used for prompts
 * only. Reference books are never attached to the draft, edited, saved or published with the character card.
 */

export const REFERENCE_LORE_HELP = 'Reference lorebooks are read-only setting context. AI requests in Catelier read their entries alongside the card\'s own lorebooks, so replies stay true to your world. They are never copied into the card, changed or published with it.';
export const GLOBAL_LORE_HELP = 'Also read the lorebooks switched on globally for this account (the active list in World Info). Switching one on or off there changes what later requests read.';

const own = (draft, key) => Array.isArray(draft?.[key]) ? draft[key] : [];

/** Library lorebook names and the account's active global books, as the browser holds them. */
export async function listCreatorLibraryBooks({ refresh = false } = {}) {
    const wi = await import('../world-info.js');
    if (refresh || !Array.isArray(wi.world_names)) {
        try {
            await wi.updateWorldInfoList();
        } catch {
            // The list stays as last loaded; the picker still shows the chosen names.
        }
    }
    return { names: [...(wi.world_names ?? [])], globals: [...(wi.selected_world_info ?? [])] };
}

/**
 * Deep copies of the reference books a request may read, plus the names that are no longer in the library.
 * Missing books are reported, never thrown: a request goes ahead with what is available.
 */
export async function loadCreatorReferenceBooks(draft, { globals = null } = {}) {
    const wi = await import('../world-info.js');
    const names = creatorReferenceNames(draft, globals ?? (Array.isArray(wi.selected_world_info) ? wi.selected_world_info : []));
    const books = [];
    const missing = [];
    for (const name of names) {
        let data = null;
        try {
            data = await wi.loadWorldInfo(name);
        } catch {
            data = null;
        }
        const entries = data && typeof data === 'object' && data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) ? data.entries : null;
        if (!entries) {
            missing.push(name);
            continue;
        }
        books.push({ name, data: { entries: structuredClone(entries) }, owned: 'reference' });
    }
    return { books, missing };
}

/** One plain line for the status when a reference book has gone. */
export function creatorMissingReferenceNotice(missing) {
    const names = Array.isArray(missing) ? missing : [];
    if (!names.length) return '';
    return names.length === 1
        ? formatLocaleSlots(translate('The reference lorebook \'${0}\' is no longer in the library, so this request went ahead without it.'), names[0])
        : formatLocaleSlots(translate('The reference lorebooks ${0} are no longer in the library, so this request went ahead without them.'), names.map(name => `'${name}'`).join(', '));
}

/** Loads the reference books for a request and mentions, calmly, any that have gone. */
export async function prepareCreatorReferenceLore(workspace, draft) {
    const { books, missing } = await loadCreatorReferenceBooks(draft);
    const notice = creatorMissingReferenceNotice(missing);
    if (notice) workspace.status(notice, false, true);
    return books;
}

function helpButton({ label, text, id, content = [], inline = true, className = '' }) {
    // The inline variant keeps the circle in the flow, so it can sit after a plain label instead of inside a pill.
    // With `content` (a pill), the circle sits in the strip the pill keeps free, as the format picker does.
    const wrap = element('span', ['creator-format-info', inline ? 'creator-help-inline' : '', className].filter(Boolean).join(' '));
    const toggle = element('button', 'creator-info-btn', '?');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-controls', id);
    toggle.setAttribute('aria-expanded', 'false');
    const tip = element('span', 'creator-info-tip');
    tip.id = id;
    tip.setAttribute('role', 'tooltip');
    tip.hidden = true;
    tip.append(element('span', '', text));
    const close = () => {
        tip.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', outside, true);
    };
    const outside = event => { if (!wrap.contains(event.target) || !wrap.isConnected) close(); };
    toggle.addEventListener('click', event => {
        event.stopPropagation();
        if (!tip.hidden) return close();
        tip.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        const bounds = (wrap.closest('fieldset') ?? wrap.parentElement ?? wrap).getBoundingClientRect();
        const anchor = wrap.getBoundingClientRect();
        const center = toggle.getBoundingClientRect().left + toggle.offsetWidth / 2;
        const width = tip.offsetWidth;
        const left = Math.max(bounds.left + 8, Math.min(center - 24, bounds.right - 8 - width));
        tip.style.insetInlineStart = `${Math.round(left - anchor.left)}px`;
        tip.style.setProperty('--creator-tip-arrow', `${Math.round(center - left)}px`);
        document.addEventListener('pointerdown', outside, true);
    });
    wrap.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !tip.hidden) {
            close();
            toggle.focus();
            event.stopPropagation();
        }
    });
    wrap.addEventListener('focusout', event => {
        if (!tip.hidden && event.relatedTarget instanceof Node && !wrap.contains(event.relatedTarget)) close();
    });
    wrap.append(...content, toggle, tip);
    return wrap;
}

/**
 * The Reference context block shown where cards are written: a searchable library picker, a chip per chosen
 * book, the active-global toggle and a short help note. Each change is written straight to the draft.
 * `extras` may add further controls (such as the web search toggle) to the heading row.
 */
export function renderCreatorReferenceLore(workspace, main, { onChange = () => {} } = {}) {
    const draft = workspace.session.draft;
    const block = element('div', 'creator-reference-lore');
    block.dataset.creatorReferenceLore = '';
    const heading = element('div', 'creator-reference-heading');
    const title = element('span', 'creator-reference-title', 'Reference context');
    title.append(helpButton({ label: 'What is reference context?', text: REFERENCE_LORE_HELP, id: 'creator-reference-lore-help' }));
    heading.append(title);
    const web = renderCreatorWeb(workspace, { onChange });
    const webLabel = element('span', 'creator-reference-web');
    webLabel.append(web.toggle, helpButton({ label: 'What does web search do?', text: CREATOR_WEB_HELP, id: 'creator-web-help' }));
    heading.append(webLabel);
    block.append(heading);

    const chosen = own(draft, 'referenceBooks');
    const select = document.createElement('select');
    select.multiple = true;
    select.id = 'creator-reference-picker';
    select.setAttribute('data-i18n-ignore', '');
    select.setAttribute('aria-label', 'Reference lorebooks');
    const fill = (names, selected) => {
        select.replaceChildren();
        for (const name of [...new Set([...names, ...selected])]) select.append(new Option(name, name, false, selected.includes(name)));
    };
    fill(chosen, chosen);
    // The picker puts its button in front of the select, so the select is placed first.
    const pickerRow = element('div', 'creator-reference-picker-row');
    pickerRow.append(select);
    block.append(pickerRow);
    let library = null;
    const picker = createSelectPicker(select, {
        labels: () => ({ title: translate('Reference lorebooks'), search: translate('Search lorebooks…'), placeholder: translate('Add reference lorebooks…') }),
        buttonId: 'creator-reference-picker-button',
        panelId: 'creator-reference-picker-panel',
        sortByLabel: true,
        onOpen: async () => {
            if (library) return;
            library = await listCreatorLibraryBooks({ refresh: true }).catch(() => ({ names: [], globals: [] }));
            if (!select.isConnected) return;
            fill(library.names, own(workspace.session.draft, 'referenceBooks'));
            picker.sync();
        },
        onToggle: () => {
            // The draft changes without a redraw, so the list stays open while several books are ticked.
            const names = Array.from(select.selectedOptions).map(option => option.value).filter(Boolean);
            if (workspace.edit(next => { next.referenceBooks = names; }, false, { record: false })) renderChips();
        },
    });

    const chips = element('div', 'creator-actions creator-chip-strip creator-reference-chips');
    chips.dataset.creatorReferenceChips = '';
    const renderChips = () => {
        chips.replaceChildren();
        for (const name of own(workspace.session.draft, 'referenceBooks')) {
            const chip = button('', () => {
                if (!workspace.edit(next => { next.referenceBooks = own(next, 'referenceBooks').filter(item => item !== name); }, false, { record: false })) return;
                renderChips();
                const kept = new Set(own(workspace.session.draft, 'referenceBooks'));
                for (const option of select.options) option.selected = kept.has(option.value);
                picker.sync();
            }, false, 'creator-chip-btn creator-reference-chip');
            chip.dataset.i18nIgnore = '';
            chip.setAttribute('aria-label', formatLocaleSlots(translate('Remove reference lorebook ${0}'), name));
            chip.title = formatLocaleSlots(translate('Remove ${0}'), name);
            chip.append(element('span', '', name), element('i', 'fa-solid fa-xmark'));
            chips.append(chip);
        }
    };
    renderChips();
    block.append(chips);

    // The help circle sits beside the pill, not inside its label, so the checkbox keeps a plain name.
    const globalLabel = element('label', 'creator-choice-pill');
    const globalInput = document.createElement('input');
    globalInput.type = 'checkbox';
    globalInput.checked = draft.includeGlobalLorebooks === true;
    globalInput.addEventListener('change', () => workspace.edit(next => { next.includeGlobalLorebooks = globalInput.checked; }, false, { record: false }));
    globalLabel.append(globalInput, element('span', 'creator-choice-label', 'Include active global lorebooks'));
    block.append(helpButton({ label: 'What are active global lorebooks?', text: GLOBAL_LORE_HELP, id: 'creator-reference-global-help', inline: false, className: 'creator-reference-global', content: [globalLabel] }));
    block.append(web.panel);
    main.append(block);
    return { block, picker, web };
}
