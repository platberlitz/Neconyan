/**
 * Story Studio wiring: connects the Studio's features to each other and to the shell.
 * Binder footer (context budget), the Inspector's Librarian and Prompts & Debug tabs,
 * the pre-write tray above the Story bar, header actions (Story Wizard, Export,
 * Prompt Blocks) and the cross-feature callbacks (Send to Workshop, Fix passage,
 * Read Aloud, Illustrate passage, Character Chat cutoff).
 */
import * as api from './api.js';
import * as ui from './ui.js';
import * as studio from './studio.js';
import * as codex from './codex.js';
import * as selection from './selection.js';
import * as compaction from './compaction.js';
import * as debug from './debug.js';
import * as promptBlocks from './prompt-blocks.js';
import { BINDER_MOUNTS } from './binder.js';
import { renderDirectionsTray } from './directions.js';
import { renderPrewriterPanel } from './prewriter.js';
import { installLibrarian } from './librarian.js';
import { openCharacterChatAtCutoff } from './character-chat.js';
import { openPassageRefine, registerPassageCallbacks } from './variations.js';
import { provideWorkshopHost, workshopHostHooks } from './workshop-host.js';

export const PREWRITE_SECTIONS = Object.freeze([
    { id: 'plan', label: 'Clarify & Brief', icon: 'fa-clipboard-list', title: 'Answer a few questions and build a Brief before the next passage' },
    { id: 'directions', label: 'Directions', icon: 'fa-signs-post', title: 'Suggestion Cards and Guided Mode' },
]);

const state = {
    installed: false,
    stops: [],
    librarian: null,
    promptsCleanup: null,
    budgetHost: null,
    budgetCleanup: null,
    tray: null,
    trayParts: null,
    trayCleanups: [],
    traySection: null,
    media: null,
    wizard: null,
    mediaLoading: null,
    refreshIdeas: null,
    getWorkshop: () => null,
};

function toast(kind, message) {
    api.toast(kind, message);
}

// ---------------------------------------------------------------- story data for other features

/** Outline chapters with the last passage each one covers, as Character Chat lists them. */
export function chapterCutoffs(outline, chatLength) {
    const list = compaction.chapters(outline);
    return list.map((chapter, index) => {
        const next = list[index + 1];
        const end = (next ? next.anchor : chatLength) - 1;
        return { title: String(chapter.title ?? '').trim(), startMesId: chapter.anchor, endMesId: end };
    }).filter(chapter => Number.isInteger(chapter.endMesId) && chapter.endMesId >= chapter.startMesId);
}

/** Active chapter summaries that end before `mesId`, in the shape Character Chat and the Librarian read. */
export function summariesForCutoff(mesId, options = {}) {
    return compaction.summariesBefore(Number.isInteger(mesId) ? mesId : null, options)
        .map(summary => ({ title: summary.title ?? '', text: summary.text ?? '', endMesId: summary.toAnchor }));
}

function chatLength() {
    const chat = api.ctx()?.chat;
    return Array.isArray(chat) ? chat.length : 0;
}

function storyChapters() {
    return chapterCutoffs(api.getStoryMeta()?.outline ?? [], chatLength());
}

// ---------------------------------------------------------------- callbacks

/** Opens the Workshop with the selected passage text loaded. */
export async function sendSelectionToWorkshop(payload) {
    const text = String(payload?.text ?? '').trim();
    if (!text) {
        toast('warning', 'Select some story text first.');
        return false;
    }
    studio.openInspectorTab('workshop');
    const workshop = await state.getWorkshop();
    if (typeof workshop?.sendSelection !== 'function') {
        toast('warning', 'The Workshop is still loading. Try again in a moment.');
        return false;
    }
    return workshop.sendSelection({ text, mesId: payload?.mesId ?? null });
}

/** Opens the Workshop with an idea quoted in its message box. Nothing is sent. */
export async function sendIdeaToWorkshop(text) {
    const workshop = await state.getWorkshop();
    if (typeof workshop?.sendIdea !== 'function') throw new Error('The Workshop is still loading. Try again in a moment.');
    studio.openInspectorTab('workshop');
    if (!workshop.sendIdea({ text })) throw new Error('The Workshop is busy. Try again when it has finished.');
}

/** A Librarian finding opens Whole-Passage Refine with the suggested fix as its instruction. */
export function fixPassage(mesId, suggestedFix) {
    const id = Number(mesId);
    if (!Number.isInteger(id)) return false;
    openPassageRefine(id, String(suggestedFix ?? '').trim());
    return true;
}

async function loadMedia() {
    if (state.media) return state.media;
    if (!state.mediaLoading) {
        state.mediaLoading = import('./media.js')
            .then((module) => {
                if (state.installed) {
                    state.media = module;
                    module.mountMedia();
                }
                return state.media;
            })
            .catch((error) => {
                console.error('[Story Mode] Read Aloud and Illustrate passage could not load', error);
                return null;
            })
            .finally(() => {
                state.mediaLoading = null;
            });
    }
    return state.mediaLoading;
}

async function withMedia(run, failure) {
    const media = await loadMedia();
    if (!media) {
        toast('error', failure);
        return;
    }
    try {
        await run(media);
    } catch (error) {
        console.error('[Story Mode] media action failed', error);
        toast('error', failure);
    }
}

/** `answers` fills the wizard's answer box field by field, for the writer to check and send. */
export async function openWizard({ answers = null } = {}) {
    state.wizard = await import('./wizard.js');
    await state.wizard.openStoryWizard({
        answers,
        onCommitted: () => {
            refreshStudioWiring();
            studio.refreshStudio(api.ctx());
        },
    });
}

async function openExport() {
    const { openExportDialog } = await import('./export.js');
    await openExportDialog();
}

function openPromptBlocks() {
    studio.openInspectorTab('prompts');
    if (state.promptsCleanup?.tab !== 'prompts') state.promptsCleanup?.show?.('prompts');
}

function openMemory() {
    studio.openInspectorTab('librarian');
    state.librarian?.librarian?.setTab?.('memory');
}

// ---------------------------------------------------------------- pre-write tray

function trayButton(section) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button sbstory-chip sbstory-prewrite-toggle';
    button.dataset.sbstoryPrewrite = section.id;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', `sbstory-prewrite-${section.id}`);
    button.title = section.title;
    const icon = document.createElement('i');
    icon.className = `fa-solid ${section.icon}`;
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'sbstory-chip-label';
    label.textContent = section.label;
    button.append(icon, label);
    button.addEventListener('click', () => setPrewriteSection(state.traySection === section.id ? null : section.id));
    return button;
}

/** Opens one tray section (or none). Sections stay closed by default so the composer keeps its room. */
export function setPrewriteSection(id) {
    const parts = state.trayParts;
    if (!parts) return;
    state.traySection = PREWRITE_SECTIONS.some(section => section.id === id) ? id : null;
    for (const section of PREWRITE_SECTIONS) {
        const open = state.traySection === section.id;
        parts.sections[section.id].hidden = !open;
        parts.toggles[section.id].setAttribute('aria-expanded', String(open));
    }
    state.tray?.toggleAttribute('data-sbstory-prewrite-open', Boolean(state.traySection));
}

function unmountTray() {
    for (const cleanup of state.trayCleanups.splice(0)) {
        try {
            cleanup();
        } catch {
            /* already gone */
        }
    }
    state.trayParts?.root.remove();
    state.trayParts = null;
    state.tray = null;
}

function mountTray() {
    const tray = ui.getPrewriteTray();
    if (!tray || (tray === state.tray && state.trayParts?.root.isConnected)) return;
    unmountTray();
    state.tray = tray;
    const root = document.createElement('div');
    root.className = 'sbstory-prewrite';
    const head = document.createElement('div');
    head.className = 'sbstory-prewrite-head';
    const toggles = {};
    const sections = {};
    for (const section of PREWRITE_SECTIONS) {
        toggles[section.id] = trayButton(section);
        head.append(toggles[section.id]);
        const body = document.createElement('div');
        body.className = `sbstory-prewrite-section sbstory-prewrite-${section.id}`;
        body.id = `sbstory-prewrite-${section.id}`;
        body.hidden = true;
        sections[section.id] = body;
    }
    root.append(head, sections.plan, sections.directions);
    tray.replaceChildren(root);
    state.trayParts = { root, toggles, sections };
    state.trayCleanups.push(renderPrewriterPanel(sections.plan, { toast, direction: () => ui.getDirectionText() }));
    state.trayCleanups.push(renderDirectionsTray(sections.directions, {
        toast,
        currentDirection: () => ui.getDirectionText(),
        onPick: (card) => {
            ui.setDirectionText(card?.instruction || card?.description || card?.title || '');
            setPrewriteSection(null);
        },
        onKeep: async (card) => {
            const { keepIdea } = await import('./ideas-use.js');
            await keepIdea({ title: card?.title, text: card?.instruction || card?.description });
        },
    }));
    setPrewriteSection(state.traySection);
}

// ---------------------------------------------------------------- binder footer and inspector panels

function mountBudget() {
    const slot = document.getElementById(BINDER_MOUNTS.budgetSlot);
    if (!slot || (slot === state.budgetHost && slot.childElementCount)) return;
    state.budgetCleanup?.();
    state.budgetHost = slot;
    state.budgetCleanup = compaction.renderContextBudgetFooter(slot, { toast });
}

/** The words the next prompt would send, counted again. */
export function redrawBudget() {
    state.budgetCleanup?.();
    state.budgetCleanup = null;
    state.budgetHost = null;
    mountBudget();
}

function registerPromptsPanel() {
    return studio.registerInspectorPanel('prompts', {
        render(container) {
            state.promptsCleanup?.();
            state.promptsCleanup = debug.renderPromptsDebugTab(container, { tab: 'prompts', toast });
        },
    });
}

/** The Ideas tab and its store load the first time the tab is on show. */
function registerIdeasPanel() {
    let host = null;
    let panel = null;
    const show = async () => {
        if (!host || studio.currentTab() !== 'ideas' || !api.isEnabled() || !api.hasChat()) return;
        try {
            panel ??= await import('./ideas-panel.js');
            if (state.installed && host.isConnected) panel.renderIdeas(host, { openWizard, sendIdeaToWorkshop });
        } catch (error) {
            console.error('[Story Mode] Ideas could not load', error);
            host.textContent = 'Ideas didn\'t load. Reload the page to try again.';
        }
    };
    const stopTabs = studio.onInspectorTab(() => void show());
    const stopPanel = studio.registerInspectorPanel('ideas', {
        render(container) {
            host = document.createElement('div');
            host.className = 'sbstory-ideas';
            container.append(host);
            void show();
        },
    });
    state.refreshIdeas = () => void show();
    return () => {
        stopTabs();
        stopPanel();
        panel?.disposeIdeas();
        host = null;
        state.refreshIdeas = null;
    };
}

function startLibrarian() {
    const hooks = () => workshopHostHooks();
    return installLibrarian({
        registerInspectorPanel: (name, panel) => studio.registerInspectorPanel(name, panel),
        getSettings: () => api.getSettings(),
        updateSettings: patch => api.updateSettings(patch),
        getRoleBinding: role => api.getRoleBinding(role),
        requireConnection: (role, options) => api.requireConnection(role, options),
        isBusy: () => api.isBusy(),
        isStoryActive: () => document.body.classList.contains('sbstory'),
        buildRoleSystem: api.buildRoleSystem,
        getLoreEntries: options => codex.getLoreEntries(options),
        getTargetBook: () => codex.targetBook(),
        getMemoryText: async () => (typeof hooks().getMemoryContext === 'function' ? hooks().getMemoryContext() : ''),
        getSummariesBefore: mesId => summariesForCutoff(mesId),
        getChapterSummaries: () => compaction.getSummaries().map(summary => ({ title: summary.title, text: summary.text, mesId: summary.toAnchor })),
        onFixPassage: (mesId, suggestedFix) => fixPassage(mesId, suggestedFix),
        onJumpToPassage: (mesId) => document.querySelector(`#chat .mes[mesid="${Number(mesId)}"]`)?.scrollIntoView({ block: 'center' }),
        renderMemory: container => codex.renderMemoryPanel(container),
        onLoreChanged: () => codex.refreshCodexData({ fresh: true }),
        toast,
    });
}

// ---------------------------------------------------------------- lifecycle

/**
 * Installs the wiring once. `getWorkshop()` returns (or resolves to) the installed Workshop.
 * Returns a stop function.
 */
export function installStudioWiring({ getWorkshop, showStories = null } = {}) {
    if (state.installed) return stopStudioWiring;
    state.installed = true;
    state.getWorkshop = typeof getWorkshop === 'function' ? getWorkshop : () => null;
    const stops = state.stops;
    const guard = (label, start) => {
        try {
            const stop = start();
            if (typeof stop === 'function') stops.push(stop);
        } catch (error) {
            console.error(`[Story Mode] ${label} could not start`, error);
        }
    };
    guard('Prompt Blocks', () => promptBlocks.install());
    guard('Context budget', () => compaction.install());
    guard('Debug Inspector', () => debug.install());
    guard('Story data', () => provideWorkshopHost({
        getChapters: storyChapters,
        getSummariesBefore: mesId => summariesForCutoff(mesId),
    }));
    guard('Codex hooks', () => {
        codex.configureCodex({ getLastActivatedLore: () => debug.lastActivation(), openMemory });
        return () => codex.configureCodex({ getLastActivatedLore: null, openMemory: null });
    });
    guard('Prompts & Debug', registerPromptsPanel);
    guard('Ideas', registerIdeasPanel);
    guard('Librarian', () => {
        state.librarian = startLibrarian();
        return () => {
            state.librarian?.stop();
            state.librarian = null;
        };
    });
    guard('Header actions', () => studio.configureStudio({
        onWizard: () => openWizard(),
        onExport: openExport,
        onPromptBlocks: openPromptBlocks,
        onPrewriteSection: (id) => setPrewriteSection(id),
        onStories: showStories,
    }));
    guard('Send to Workshop', () => {
        selection.registerSelectionCallbacks({ onSendToWorkshop: payload => void sendSelectionToWorkshop(payload), onAddToCast: codex.addToCast });
        return () => selection.registerSelectionCallbacks({});
    });
    guard('Passage actions', () => {
        registerPassageCallbacks({
            onReadAloud: mesId => void withMedia(media => media.readAloud(mesId), 'Read Aloud could not start. Try again.'),
            onIllustrate: mesId => void withMedia(media => media.openIllustrateSheet(mesId), 'Illustrate passage could not start. Try again.'),
            onSetCutoff: mesId => openCharacterChatAtCutoff(mesId),
        });
        return () => registerPassageCallbacks({ onReadAloud: null, onIllustrate: null, onSetCutoff: null });
    });
    void loadMedia();
    refreshStudioWiring();
    return stopStudioWiring;
}

/** Fills mount points that appeared since the last call (the bar, the tray, the binder footer). */
export function refreshStudioWiring() {
    if (!state.installed) return;
    try {
        if (api.isEnabled()) mountTray();
        mountBudget();
        state.media?.renderIllustrations?.();
    } catch (error) {
        console.error('[Story Mode] Story Studio refresh failed', error);
    }
}

export function disposeStoryTray() {
    state.traySection = null;
    unmountTray();
}

/** The open chat changed: per-chat panels draw again. */
export function studioChatChanged() {
    if (!state.installed) return;
    disposeStoryTray();
    if (api.isEnabled()) mountTray();
    void state.librarian?.refresh?.();
    state.refreshIdeas?.();
    redrawBudget();
    state.wizard?.closeStoryWizard?.();
}

export function stopStudioWiring() {
    if (!state.installed) return;
    state.installed = false;
    for (const stop of state.stops.splice(0).reverse()) {
        try {
            stop();
        } catch (error) {
            console.warn('[Story Mode] cleanup skipped a step', error);
        }
    }
    state.promptsCleanup?.();
    state.promptsCleanup = null;
    state.budgetCleanup?.();
    state.budgetCleanup = null;
    state.budgetHost = null;
    unmountTray();
    state.traySection = null;
    state.media?.unmountMedia?.();
    state.media = null;
    state.wizard?.closeStoryWizard?.();
    state.wizard = null;
    state.getWorkshop = () => null;
}
