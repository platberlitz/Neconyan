/**
 * The Story Mode side of the Workshop: what the Workshop reads from the open
 * story and how its beats and revisions reach the manuscript. Every host
 * module comes in through `host`, so the wiring can be checked without a page.
 */
import { ROLE_WORKSHOP } from './routing.js';

const AUTHORS_NOTE_PROMPT = '2_floating_prompt';

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/** The Author's Note as the next reply receives it, character and persona notes included. */
export function composedAuthorsNote(context) {
    return text(context?.extensionPrompts?.[AUTHORS_NOTE_PROMPT]?.value) || text(context?.chatMetadata?.note_prompt);
}

/**
 * Builds the `installWorkshop` dependencies from the Story Mode modules:
 * `{ api, ui, selection, manuscript, studio }`.
 */
export function createWorkshopDeps(host) {
    const { api, ui, selection, manuscript, studio } = host;
    return {
        registerInspectorPanel: (name, panel) => studio.registerInspectorPanel(name, panel),
        getMountPoint: name => studio.getMountPoint(name),
        getManuscriptContext() {
            const meta = api.getStoryMeta() ?? {};
            const settings = api.getSettings() ?? {};
            return {
                prose: api.manuscript().text,
                outline: meta.outline,
                beats: (meta.beats ?? []).filter(beat => beat?.status === 'pending'),
                rules: text(api.getCardConfig()?.instruction) || text(settings.rules),
                direction: ui.getDirectionText(),
                authorsNote: composedAuthorsNote(api.ctx()),
            };
        },
        // Pressing a Workshop control clears the page selection, so the last one read still counts.
        getSelectedText: () => selection.getActiveSelection()?.text || selection.getLastSelection()?.text || '',
        insertIntoBeat: beat => manuscript.insertIntoBeat(beat),
        async applyManuscriptRevision({ revisions }) {
            if (api.isBusy()) throw new Error('Wait for the story to finish writing, then apply the changes.');
            const outcome = await api.applyManuscriptRevisions(revisions);
            if (outcome === false) return false;
            if (!outcome?.applied) throw new Error('The manuscript changed since the preview. Open the preview again.');
            return outcome;
        },
        getWorkshopConnection: () => api.getRoleBinding(ROLE_WORKSHOP)?.connectionProfileId || null,
    };
}
