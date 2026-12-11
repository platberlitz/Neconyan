import { translate, rendered } from './captions.js';
import { formatLocaleSlots } from '../localization-format.js';
import { notesRequest } from '../notebooks/api.js';
import { element, button, textField } from './fields.js';
import { appendCreatorNote } from './notebook-source.js';
import { uiText } from '../ui-text.js';

export async function renderCreatorNotebooks(workspace, main) {
    const draftId = workspace.session.draft.id;
    const current = () => {
        workspace.session.assertOwner();
        if (workspace.session.draft.id !== draftId || !main.isConnected) throw new Error(uiText('Return to this draft before importing notes.'));
    };
    const request = async (route, body) => {
        current();
        const result = await notesRequest(route, body);
        current();
        if (result.status !== 'success') throw new Error(result.message || uiText('Notebooks could not be loaded.'));
        return result;
    };
    main.append(element('h3', '', 'Notebook sources'), element('p', 'creator-muted', 'Choose saved notes to copy into the Dossier. You can edit the copied text before conversion. Only the notes you import are included; future notebook edits do not change this draft.'));
    const libraries = element('div', 'creator-actions');
    const results = element('div', 'creator-stack');
    const preview = element('div', 'creator-stack');
    main.append(libraries, results, preview);
    const showNote = async (notebookId, noteId) => {
        const result = await request('/notes/read', { notebookId, noteId });
        preview.replaceChildren(rendered(element('h4', '', result.note.title)));
        const field = textField('Note preview', result.note.text, () => {}, { rows: 10 });
        field.querySelector('textarea').readOnly = true;
        preview.append(field, button('Copy note into Dossier', () => workspace.run(async () => {
            current();
            if (!workspace.edit(next => appendCreatorNote(next, { notebookId, note: result.note }))) return;
            await workspace.session.save();
            workspace.status('Note copied into the Dossier. The notebook is unchanged.');
        }), true));
    };
    const showNotes = async (notebookId, offset = 0) => {
        const result = await request('/notes/list', { notebookId, folder: null, offset, limit: 50 });
        results.replaceChildren(); preview.replaceChildren();
        for (const note of result.notes ?? []) {
            const name = note.title || note.path;
            const open = button(name || 'Untitled note', () => workspace.run(() => showNote(notebookId, note.id)));
            results.append(name ? rendered(open) : open);
        }
        if (!result.notes?.length) results.append(element('p', 'creator-muted', 'No saved notes in this notebook.'));
        if (offset || offset + 50 < result.total) {
            const pager = element('div', 'creator-actions creator-actions--pair');
            if (offset) pager.append(button('Previous notes', () => workspace.run(() => showNotes(notebookId, Math.max(0, offset - 50)))));
            if (offset + 50 < result.total) pager.append(button('Next notes', () => workspace.run(() => showNotes(notebookId, offset + 50))));
            results.append(pager);
        }
    };
    const { notebooks = [] } = await request('/list');
    for (const notebook of notebooks) {
        const name = notebook.name || notebook.title;
        const open = button(name || 'Notebook', () => workspace.run(() => showNotes(notebook.id)));
        libraries.append(name ? rendered(open) : open);
    }
    if (!notebooks.length) libraries.append(element('p', 'creator-muted', 'Create a notebook in Notebooks, then return here to import its notes.'));
    for (const source of workspace.session.draft.notebookSources ?? []) main.append(rendered(element('p', 'creator-muted', formatLocaleSlots(translate('Imported: ${0}', 'scoped.creator.imported_notebook', { fallbackKey: 'Imported: ${0}' }), source.title))));
}
