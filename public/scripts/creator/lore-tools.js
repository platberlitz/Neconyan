import { element, button, textField } from './fields.js';
import { editCreatorDraft } from './model.js';
import { loreEntryCaption, rendered, translate } from './captions.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

/** Deliberately advisory; this does not emulate timed effects, recursion or vector retrieval. */
export function inspectCreatorKeys(book, text) {
    return Object.values(book.data.entries).map(entry => {
        const keys = (entry.key ?? []).filter(key => typeof key === 'string' && !key.startsWith('/'));
        const haystack = entry.caseSensitive ? text : text.toLowerCase();
        const matched = keys.filter(key => key && haystack.includes(entry.caseSensitive ? key : key.toLowerCase()));
        return { uid: entry.uid, title: loreEntryCaption({ comment: entry.comment }, entry.uid), matched,
            reason: entry.disable ? translate('Disabled') : entry.constant ? translate('Always included before other runtime rules') : matched.length ? translate('Text contains a primary key') : translate('No literal primary key found') };
    });
}

export function acceptCreatorBulkLore(draft, proposal) {
    if (draft.id !== proposal.draftId) throw new Error(uiText('This review belongs to another draft.'));
    const book = draft.books.find(item => item.id === proposal.bookId && !item.detached);
    if (!book || JSON.stringify(book.data) !== proposal.before) throw new Error(uiText('This book changed. Preview the operation again.'));
    return editCreatorDraft(draft, next => {
        const entries = next.books.find(item => item.id === book.id).data.entries;
        for (const change of proposal.changes) {
            if (!Object.hasOwn(entries, change.uid) || !['content', 'disable'].includes(change.field)) throw new Error(uiText('Invalid reviewed entry change.'));
            entries[change.uid][change.field] = change.after;
        }
    });
}

export function renderCreatorLoreTools(workspace, panel, book) {
    const tools = element('details', 'creator-review-item creator-subdetails');
    tools.append(element('summary', '', 'Check keys and bulk edit'));
    let sample = '', pattern = '', replacement = '';
    tools.append(textField('Sample conversation for key check', sample, value => { sample = value; }, { rows: 2 }));
    const results = element('div');
    tools.append(button('Check literal keys', () => {
        const current = workspace.session.draft.books.find(item => item.id === book.id);
        results.replaceChildren(element('p', 'creator-muted', 'Advisory substring check only. Word boundaries, secondary keys, regular-expression keys, budgets, recursion, probability, vectors and timed effects are not simulated.'));
        for (const row of inspectCreatorKeys(current, sample)) results.append(rendered(element('p', '', `${row.title}: ${row.reason}${row.matched.length ? ` (${row.matched.join(', ')})` : ''}`)));
    }, false, 'creator-chip-btn'), results);
    tools.append(element('h4', '', 'Bulk changes'));
    const selected = new Set();
    const choiceGrid = element('div', 'creator-choice-grid creator-choice-grid--fields');
    for (const [uid, entry] of Object.entries(book.data.entries)) {
        const label = element('label', 'creator-choice-pill');
        const check = element('input'); check.type = 'checkbox';
        check.addEventListener('change', () => check.checked ? selected.add(uid) : selected.delete(uid));
        label.append(check, rendered(element('span', '', loreEntryCaption({ comment: entry.comment }, uid)))); choiceGrid.append(label);
    }
    tools.append(choiceGrid);
    const bulkFields = element('div', 'creator-form-grid');
    bulkFields.append(textField('Find regular expression', pattern, value => { pattern = value; }, { rows: 2 }), textField('Replacement text', replacement, value => { replacement = value; }, { rows: 2 }));
    tools.append(bulkFields);
    const review = element('div');
    const preview = kind => workspace.run(async () => {
        if (!selected.size) throw new Error(uiText('Choose the entries to change.'));
        if (selected.size > 100) throw new Error(uiText('Review up to 100 entries at a time.'));
        const draft = structuredClone(workspace.session.draft);
        const current = draft.books.find(item => item.id === book.id && !item.detached);
        if (!current) throw new Error(uiText('The book was detached.'));
        const changes = [];
        const capturedPattern = pattern, capturedReplacement = replacement;
        for (const uid of selected) {
            const entry = current.data.entries[uid];
            if (!entry) throw new Error(uiText('The entry list changed. Reopen the bulk editor.'));
            if (kind === 'replace') {
                const { previewCreatorRegex } = await import('./regex.js');
                const result = await previewCreatorRegex(capturedPattern, capturedReplacement, entry.content || '');
                if (result.output !== entry.content) changes.push({ uid, field: 'content', before: entry.content, after: result.output });
            } else changes.push({ uid, field: 'disable', before: entry.disable, after: kind === 'disable' });
        }
        const proposal = { draftId: draft.id, bookId: book.id, before: JSON.stringify(current.data), changes };
        review.replaceChildren(element('h4', '', formatInterfaceCount('catelier_entry_changes', changes.length, globalThis.SillyTavern?.getContext?.())));
        for (const change of changes) review.append(element('pre', '', formatLocaleSlots(translate('Entry ${0}\nBefore: ${1}\nAfter: ${2}'), change.uid, change.before ?? '', change.after)));
        if (changes.length) review.append(button('Apply reviewed changes to draft', () => {
            workspace.change(value => acceptCreatorBulkLore(value, proposal), true);
        }, true));
    });
    const bulkActions = element('div', 'creator-actions creator-actions--equal-wide');
    bulkActions.append(button('Preview replacement', () => preview('replace'), false, 'creator-chip-btn'), button('Preview enable', () => preview('enable'), false, 'creator-chip-btn'), button('Preview disable', () => preview('disable'), false, 'creator-chip-btn'));
    tools.append(bulkActions, review);
    panel.append(tools);
}
