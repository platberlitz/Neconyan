import { loreEntryCaption, rendered, translate } from './captions.js';
import { element, button, textField } from './fields.js';
import { renderCreatorLoreTools } from './lore-tools.js';
import { renderLoreWriter } from './lore-writer.js';
import { foldSearchText } from '../util/fuzzy-search.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

export function nextEntryId(entries) {
    let id = 0;
    while (Object.hasOwn(entries, id)) id++;
    return id;
}

/** Reconcile only Creator-managed links, retaining unrelated imported extension keys. */
export function linkCreatorBook(draft, book, { primary = !draft.card.data.extensions?.world || draft.card.data.extensions.world === book.name } = {}) {
    draft.card.data.extensions ??= {};
    if (!primary) {
        draft.additionalBooks ??= [];
        if (!draft.additionalBooks.includes(book.name)) draft.additionalBooks.push(book.name);
        return;
    }
    const previous = draft.card.data.extensions.world;
    if (previous && previous !== book.name && draft.books.some(item => item.name === previous && !item.detached && item.mode !== 'embedded')) throw new Error(uiText('Detach the current primary book before replacing its link.'));
    draft.card.data.extensions.world = book.name;
}

export async function renderLore(workspace, main) {
    const draft = workspace.session.draft;
    const { actionFeedback } = await import('./fields.js');
    const { createSelectPicker } = await import('../select-picker.js');
    const { listCreatorLibraryBooks, renderCreatorReferenceLore } = await import('./reference-lore.js');
    main.append(element('h3', '', 'A world of their own'), element('p', 'creator-muted', 'Edit isolated draft copies here. Shared lorebooks affect every character that uses them when you save.'));
    for (const missing of draft.missingBooks ?? []) main.append(rendered(element('p', 'creator-muted', formatLocaleSlots(translate('Linked book unavailable: ${0}. Its existing link is retained until you replace it.'), missing))));
    // Read-only library lorebooks the AI consults for context, separate from the card's own books below.
    renderCreatorReferenceLore(workspace, main);
    let name = '';
    const attachRow = element('div', 'creator-inline-bar');
    attachRow.append(textField('Lorebook name', name, value => { name = value; }, { rows: 1, placeholder: 'Enter lorebook name...' }));
    const actions = element('div', 'creator-actions creator-lore-attach-actions');
    const { box: feedback } = actionFeedback();
    const attach = bookName => workspace.run(async () => {
        const source = await workspace.session.request('book', { name: bookName });
        if (workspace.session.draft.id !== draft.id) throw new Error(uiText('The draft changed. Attach the book again.'));
        workspace.edit(next => {
            if (next.books.some(book => book.name === source.name && !book.detached)) throw new Error(uiText('This lorebook is already attached.'));
            const book = { id: crypto.randomUUID(), ...source, original: structuredClone(source.data), mode: 'linked' };
            next.books.push(book); linkCreatorBook(next, book);
        }, true);
    }, { near: feedback });
    // The library list is searched in a picker rather than typed from memory; ticking a row attaches that book.
    const select = document.createElement('select');
    select.multiple = true;
    select.id = 'creator-attach-picker';
    select.dataset.i18nIgnore = '';
    select.setAttribute('aria-label', 'Attach existing lorebook');
    const attachedNames = () => new Set(workspace.session.draft.books.filter(book => !book.detached).map(book => book.name.toLocaleLowerCase()));
    let libraryLoaded = false;
    let libraryRequest = 0;
    const listLibrary = async () => {
        const requestId = ++libraryRequest;
        let names;
        try {
            ({ names } = await listCreatorLibraryBooks());
        } catch {
            return;
        }
        if (requestId !== libraryRequest || !picker.button.isConnected) return;
        const attached = attachedNames();
        libraryLoaded = true;
        select.replaceChildren(...names.filter(item => !attached.has(item.toLocaleLowerCase())).map(item => new Option(item, item)));
        picker.sync();
    };
    const picker = createSelectPicker(select, {
        labels: () => ({
            title: translate('Attach existing'),
            subtitle: libraryLoaded ? formatInterfaceCount('catelier_library_books', select.options.length, globalThis.SillyTavern?.getContext?.()) : '',
            search: translate('Search lorebooks…'),
            placeholder: translate('Attach existing'),
        }),
        buttonId: 'creator-attach-picker-button',
        panelId: 'creator-attach-picker-panel',
        sortByLabel: true,
        fuzzy: true,
        onOpen: () => { listLibrary(); },
        onToggle: option => {
            option.selected = false;
            picker.close({ restoreFocus: true });
            attach(option.value);
        },
    });
    picker.button.classList.add('creator-chip-btn');
    actions.append(picker.button, button('New lorebook', () => workspace.edit(next => {
        if (!name.trim()) throw new Error(uiText('Give the lorebook a name.'));
        const book = { id: crypto.randomUUID(), name: name.trim(), data: { entries: {} }, original: null, revision: null, mode: 'copy' };
        next.books.push(book); linkCreatorBook(next, book);
    }, true), true));
    attachRow.append(actions, feedback);
    main.append(attachRow);
    for (const book of draft.books.filter(item => !item.detached)) {
        const panel = element('section', 'creator-book');
        const bookHeader = element('div', 'creator-section-header');
        bookHeader.append(
            rendered(element('h3', '', book.name)),
            element('span', 'creator-badge', book.mode === 'linked' ? 'Shared library book' : book.mode === 'embedded' ? 'Portable inside card' : 'Independent copy'),
        );
        panel.append(bookHeader, element('p', 'creator-muted', book.mode === 'linked' ? 'Shared book: saving updates this book for all its users.' : book.mode === 'embedded' ? 'Portable: saved inside this card.' : 'Independent book: a new file is created on save.'));
        renderCreatorLoreTools(workspace, panel, book);
        renderLoreWriter(workspace, panel, book);
        let copyName = `${book.name} copy`;
        const ownershipRow = element('div', 'creator-inline-bar');
        ownershipRow.append(textField('Independent copy name', copyName, value => { copyName = value; }, { rows: 1 }));
        const ownershipActions = element('div', 'creator-actions creator-actions--equal-wide');
        ownershipActions.append(button('Make independent', () => workspace.edit(next => {
            if (!copyName.trim() || copyName === book.name) throw new Error(uiText('Give the independent copy a different name.'));
            const current = next.books.find(item => item.id === book.id);
            next.additionalBooks = (next.additionalBooks ?? []).filter(name => name !== current.name);
            if (next.card.data.extensions?.world === current.name) delete next.card.data.extensions.world;
            if (current.mode === 'embedded') delete next.card.data.character_book;
            current.mode = 'copy'; current.name = copyName.trim(); current.revision = null;
            linkCreatorBook(next, current);
        }, true), false, 'creator-chip-btn'));
        if (book.mode !== 'embedded') ownershipActions.append(button('Store inside this card', () => workspace.edit(next => {
            if (next.books.some(item => item.mode === 'embedded' && !item.detached)) throw new Error(uiText('This card already has a portable book. Detach it first.'));
            const current = next.books.find(item => item.id === book.id);
            current.mode = 'embedded';
            next.additionalBooks = (next.additionalBooks ?? []).filter(name => name !== current.name);
            if (next.card.data.extensions?.world === current.name) delete next.card.data.extensions.world;
        }, true), false, 'creator-chip-btn'));
        ownershipActions.append(button('Detach', () => workspace.edit(next => {
            next.books.find(item => item.id === book.id).detached = true;
            next.additionalBooks = (next.additionalBooks ?? []).filter(name => name !== book.name);
            if (next.card.data.extensions?.world === book.name) delete next.card.data.extensions.world;
        }, true), false, 'creator-chip-btn creator-danger-outline'));
        ownershipRow.append(ownershipActions);
        panel.append(ownershipRow);
        const list = element('div', 'creator-entry-list');
        const filterHeader = element('div', 'creator-inline-bar');
        filterHeader.append(
            textField('Filter entries', '', value => {
                for (const item of list.children) item.hidden = !item.dataset.search.includes(foldSearchText(value));
            }, { rows: 1, placeholder: 'Filter by title, key or content...' }),
            button('Add entry', () => workspace.edit(next => {
                const entries = next.books.find(item => item.id === book.id).data.entries;
                const uid = nextEntryId(entries);
                entries[uid] = { uid, key: [], keysecondary: [], comment: '', content: next.writing?.loreBrackets === false ? '' : '[\n\n]', constant: false, selective: true, order: 100, position: 0, disable: false };
            }, true), true),
        );
        panel.append(filterHeader);
        for (const [uid, entry] of Object.entries(book.data.entries)) {
            const row = element('details', 'creator-review-item creator-lore-entry');
            row.dataset.search = foldSearchText(`${entry.comment} ${(entry.key ?? []).join(' ')} ${entry.content}`);
            row.append(rendered(element('summary', '', loreEntryCaption(entry, uid))));
            const update = change => workspace.edit(next => change(next.books.find(item => item.id === book.id).data.entries[uid]));
            const entryGrid = element('div', 'creator-form-grid');
            entryGrid.append(
                textField('Entry title', entry.comment, value => update(item => { item.comment = value; }), { rows: 1 }),
                textField('Keys, one per line', (entry.key ?? []).join('\n'), value => update(item => { item.key = value.split('\n').map(key => key.trim()).filter(Boolean); }), { rows: 2 }),
            );
            row.append(entryGrid);
            row.append(textField('Content', entry.content, value => update(item => { item.content = value; }), { rows: 4, macros: true }));
            const entryActions = element('div', 'creator-actions creator-actions--grid');
            entryActions.append(
                button(entry.disable ? 'Enable' : 'Disable', () => { update(item => { item.disable = !item.disable; }); workspace.render(); }, false, 'creator-chip-btn'),
                button(entry.constant ? 'Use matching keys' : 'Always include', () => { update(item => { item.constant = !item.constant; }); workspace.render(); }, false, 'creator-chip-btn'),
                button('Duplicate', () => workspace.edit(next => {
                    const entries = next.books.find(item => item.id === book.id).data.entries;
                    const id = nextEntryId(entries);
                    entries[id] = { ...structuredClone(entries[uid]), uid: id, comment: `${entry.comment || 'Entry'} copy` };
                }, true), false, 'creator-chip-btn'),
                button('Delete entry', () => workspace.edit(next => { delete next.books.find(item => item.id === book.id).data.entries[uid]; }, true), false, 'creator-chip-btn creator-danger-outline'),
            );
            row.append(entryActions);
            const advanced = element('details', 'creator-subdetails');
            advanced.append(element('summary', '', 'All entry settings'));
            let advancedBefore;
            let advancedText;
            const editor = element('div', 'creator-subdetails-body');
            advanced.append(editor);
            advanced.addEventListener('toggle', () => {
                if (!advanced.open) return;
                advancedBefore = structuredClone(workspace.session.draft.books.find(item => item.id === book.id).data.entries[uid]);
                advancedText = JSON.stringify(advancedBefore, null, 2);
                editor.replaceChildren(textField(uiText('Native entry settings'), advancedText, value => { advancedText = value; }, { rows: 6, className: 'creator-mono-field' }));
                editor.append(button(uiText('Apply entry settings'), () => workspace.run(async () => {
                    const { mergeCreatorEntrySettings } = await import('./lore-entry.js');
                    const edited = JSON.parse(advancedText);
                    workspace.edit(next => {
                        const entries = next.books.find(item => item.id === book.id).data.entries;
                        entries[uid] = mergeCreatorEntrySettings(advancedBefore, entries[uid], edited);
                    }, true);
                }), true, 'creator-chip-btn'));
            });
            row.append(advanced);
            list.append(row);
        }
        panel.append(list);
        main.append(panel);
    }
}
