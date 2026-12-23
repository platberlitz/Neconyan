/**
 * The Story Mode side of the Workshop: what the Workshop reads from the open
 * story and how its beats and revisions reach the manuscript. Every host
 * module comes in through `host`, so the wiring can be checked without a page.
 */
import { ROLE_WORKSHOP, resolveWorkshopRoute, normalizeWorkshopAssistantProfiles, assertRoleRoute } from './routing.js';

const AUTHORS_NOTE_PROMPT = '2_floating_prompt';
const ASSISTANT_IDS = Object.freeze(['miso', 'taro', 'nori']);

/**
 * Hooks other Story Mode modules lend the Workshop (Codex and Mewmory context,
 * the Save to Codex and Author's Note handoffs). Codex fills them in when it
 * mounts, so the Workshop never imports the Codex module itself.
 */
const provided = {};

/** Registers Workshop hooks from another module. Returns a function that removes them again. */
export function provideWorkshopHost(partial) {
    const added = Object.entries(partial ?? {}).filter(([, value]) => typeof value === 'function');
    for (const [name, value] of added) provided[name] = value;
    return () => {
        for (const [name, value] of added) {
            if (provided[name] === value) delete provided[name];
        }
    };
}

/** The hooks registered so far, for tests and for the Workshop dependencies below. */
export function workshopHostHooks() {
    return { ...provided };
}

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

async function providedText(name) {
    const hook = provided[name];
    if (typeof hook !== 'function') return '';
    try {
        return text(await hook());
    } catch {
        return '';
    }
}

/** Story passages Character Chat can be locked to: every visible message with text, by its chat index. */
export function storyPassages(chat) {
    return (Array.isArray(chat) ? chat : [])
        .map((message, mesId) => ({ mesId, name: message?.name ?? '', text: message && !message.is_system ? String(message.mes ?? '') : '' }))
        .filter(item => item.text.trim());
}

/** The Author's Note as the next reply receives it, character and persona notes included. */
export function composedAuthorsNote(context) {
    return text(context?.extensionPrompts?.[AUTHORS_NOTE_PROMPT]?.value) || text(context?.chatMetadata?.note_prompt);
}

/** A saved per-assistant profile id, or '' when the assistant follows the Workshop route. */
export function assistantProfileFrom(settings, assistantId) {
    return normalizeWorkshopAssistantProfiles(settings?.workshopAssistantProfiles)[assistantId]?.connectionProfileId ?? '';
}

/** The settings patch that assigns (or clears, with '') one assistant's profile. */
export function assistantProfilesPatch(settings, assistantId, profileId) {
    const id = String(assistantId || '').toLowerCase();
    const current = settings?.workshopAssistantProfiles;
    const next = { ...(current && typeof current === 'object' ? current : {}) };
    const value = text(profileId);
    if (!ASSISTANT_IDS.includes(id)) return { workshopAssistantProfiles: next };
    const binding = { ...normalizeWorkshopAssistantProfiles(current)[id] };
    if (binding.connectionProfileId !== value) delete binding.presetName;
    if (value) binding.connectionProfileId = value;
    else delete binding.connectionProfileId;
    if (Object.keys(binding).length) next[id] = binding;
    else delete next[id];
    return { workshopAssistantProfiles: next };
}

/**
 * Builds the `installWorkshop` dependencies from the Story Mode modules:
 * `{ api, ui, selection, manuscript, studio }`.
 */
export function createWorkshopDeps(host) {
    const { api, ui, selection, manuscript, studio } = host;
    const settings = () => {
        try {
            return api.getSettings() ?? {};
        } catch {
            return {};
        }
    };
    return {
        getContext: () => api.ctx(),
        isStoryActive: () => api.isEnabled?.() !== false,
        isBlankStory: () => api.isBlankStory?.() === true,
        buildRoleSystem: host.buildRoleSystem ?? api.buildRoleSystem,
        async getSpeakerRoute(assistant) {
            const all = settings();
            const shared = api.getRoleBinding(ROLE_WORKSHOP);
            const route = resolveWorkshopRoute({ ...all, roleBindings: { ...all.roleBindings, [ROLE_WORKSHOP]: shared } }, assistant);
            await api.requireConnection?.(ROLE_WORKSHOP, { route });
            return api.effectiveRoute?.(ROLE_WORKSHOP, route) ?? route;
        },
        validateSpeakerRoute(route) { assertRoleRoute(api.ctx(), route); },
        registerInspectorPanel: (name, panel) => studio.registerInspectorPanel(name, panel),
        getMountPoint: name => studio.getMountPoint(name),
        async getManuscriptContext() {
            const meta = api.getStoryMeta() ?? {};
            const context = {
                prose: api.manuscript().text,
                outline: meta.outline,
                beats: (meta.beats ?? []).filter(beat => beat?.status === 'pending'),
                rules: [text(api.getCardConfig()?.instruction) || text(settings().rules), text(api.getStoryRules?.())].filter(Boolean).join('\n\n'),
                direction: ui.getDirectionText(),
                authorsNote: composedAuthorsNote(api.ctx()),
            };
            const [codex, memory] = await Promise.all([providedText('getCodexContext'), providedText('getMemoryContext')]);
            if (codex) context.codex = codex;
            if (memory) context.memory = memory;
            return context;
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
        async undoManuscriptRevision() {
            if (api.isBusy()) throw new Error('Wait for the story to finish writing, then undo.');
            if (typeof api.undoSelectionEdit !== 'function') throw new Error('Undo is not set up here.');
            const reverted = await api.undoSelectionEdit();
            if (!reverted) throw new Error('There is nothing left to undo.');
            return reverted;
        },
        getWorkshopConnection: () => api.getRoleBinding(ROLE_WORKSHOP)?.connectionProfileId || null,
        getAssistantProfile: assistantId => assistantProfileFrom(settings(), assistantId) || null,
        setAssistantProfile(assistantId, profileId) {
            if (typeof api.updateSettings !== 'function') return false;
            api.updateSettings(assistantProfilesPatch(settings(), assistantId, profileId));
            return true;
        },
        listConnectionProfiles() {
            const profiles = api.ctx()?.extensionSettings?.connectionManager?.profiles;
            return (Array.isArray(profiles) ? profiles : [])
                .filter(profile => profile && typeof profile.id === 'string')
                .map(profile => ({ id: profile.id, name: String(profile.name || profile.id).trim() || profile.id }))
                .sort((a, b) => a.name.localeCompare(b.name));
        },
        saveToCodex(idea) {
            if (!provided.saveToCodex) return Promise.reject(new Error('Open the Codex once, then try again.'));
            return provided.saveToCodex(idea);
        },
        sendToAuthorsNote(note, options) {
            if (!provided.sendToAuthorsNote) return Promise.reject(new Error('Open the Codex once, then try again.'));
            return provided.sendToAuthorsNote(note, options);
        },
        getAuthorsNote: () => text(api.ctx()?.chatMetadata?.note_prompt),
        getStoryCharacters: () => (provided.getStoryCharacters ? provided.getStoryCharacters() : []),
        checkPerson: person => (provided.checkPerson ? provided.checkPerson(person) : person),
        getStoryPassages: () => (provided.getStoryPassages ? provided.getStoryPassages() : storyPassages(api.ctx()?.chat)),
        getChapters: () => (provided.getChapters ? provided.getChapters() : []),
        getSummariesBefore: mesId => (provided.getSummariesBefore ? provided.getSummariesBefore(mesId) : []),
        getRoleBinding: role => api.getRoleBinding(role),
        requireConnection: (role, options) => api.requireConnection(role, options),
        getRoleTemperature: role => (typeof api.getRoleTemperature === 'function' ? api.getRoleTemperature(role) : null),
        isBusy: () => api.isBusy(),
        openWorkshopTab: () => (typeof studio.openInspectorTab === 'function' ? studio.openInspectorTab('workshop') : undefined),
    };
}
