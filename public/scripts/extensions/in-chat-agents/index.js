import { buildTextDiffMarkup as buildPromptTransformDiffMarkup } from '../../text-diff.js';
import { extension_settings, renderExtensionTemplateAsync, getContext } from '../../extensions.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../popup.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { createAgentUiPreferences, readCollapsedAgentCategories } from './ui-preferences.js';
import { cancelDebounce, debounce, download, escapeHtml, escapeRegex, getSortableDelay, uuidv4 } from '../../utils.js';
import { foldSearchText } from '../../util/fuzzy-search.js';
import { debounce_timeout } from '../../constants.js';
import { getStringHash } from '../../macro-primitives.js';
import { getPlotCompassIdentity } from './companion/plot-compass-context.js';
import { applyPendingPlotCompassRenames, getPlotCompassStamp, keepPlotCompassControlsEdited, resolvePlotCompassStamp } from './companion/plot-compass-stamp.js';
import { settlePlotCompassScopes, trackPlotCompassScopes } from './companion/plot-compass-tracking.js';
import { setPlotCompassObjectives, setTropeGuardLists } from './companion/companion-shared.js';
import { buildTropeGuardControls, readTropeGuardControls } from './companion/trope-guard-controls.js';
import {
    CHATROOM_BUILTIN_STYLES,
    CHATROOM_CUSTOM_STYLE_VALUE,
    CHATROOM_CUSTOM_STYLES_MAX_ITEMS,
    getChatroomBuiltinStyle,
    getChatroomCustomStyleEntries,
    getChatroomCustomStylesSetting,
    getCustomizedChatroomSiteIds,
    getDefaultChatroomSitePrompt,
    getEffectiveChatroomSitePrompt,
    isChatroomSitePromptCustomized,
    normalizeChatroomCustomStyleItems,
    normalizeChatroomCustomStyleName,
    normalizeChatroomCustomStylePrompt,
    normalizeChatroomCustomStylesText,
    normalizeChatroomSitePromptText,
    normalizeChatroomSitePrompts,
    normalizeChatroomStyle,
    parseChatroomCustomStylesText,
    serializeChatroomCustomStylesText,
} from './companion/chatroom-styles.js';
import { buildPlotCompassControls, readPlotCompassControls } from './companion/plot-compass-controls.js';
import { planMissingPlotCompassScripts } from './companion/plot-compass-regex-migration.js';
import { composeCatalogueRevision, markAgentLibraryStartupSettled } from './library-startup.js';
import { prepareSavedAgentRegexDisplay } from './regex-display-ingress.js';
import { syncEditorMultiPicker } from './editor-multi-picker.js';
import { activateSendButtons, CLIENT_VERSION, chat, getChatGeneration, getCurrentChatId, getRequestHeaders, is_send_press, normalizeContentText, saveChatDebounced, saveSettings, saveSettingsDebounced, substituteParams, settingsReady } from '../../../script.js';
import { getCurrentUserHandle } from '../../user.js';
import { holdRepliesFor } from '../../startup-gate.js';
import { eventSource, event_types } from '../../events.js';
import { getCurrentLocale, localizeMessage, t, translate } from '../../i18n.js';
import { shownError } from '../../shown-error.js';
import { uiText } from '../../ui-text.js';
import { agentUpdateSuccessFallbackKey, formatInterfaceCount, formatLocaleNumber, formatLocaleSlots, formatLocalizedCount } from '../../localization-format.js';
import { is_group_generating } from '../../group-chats.js';
import { confirmDelete } from '../../litterbox-policy.js';
import {
    areAgentsGloballyEnabled,
    areAgentsLoaded,
    getAgentLibraryErrors,
    bindAgentStorageAccount,
    hasPendingAgentRecovery,
    persistAgentIdentityRepairs,
    getAgents,
    getEnabledAgents,
    getAgentById,
    getAgentRegexScripts,
    loadAgents,
    saveAgent,
    saveAgentBatch,
    saveAgentEnabledState,
    deleteAgentBatch,
    captureAgentSaveGuard,
    installAgentGroup,
    getUnresolvedAgentReferences,
    deleteAgent,
    createDefaultAgent,
    importAgents,
    exportAllAgents,
    exportAgent,
    AGENT_CATEGORIES,
    AGENT_SUBCATEGORIES,
    DEFAULT_AGENT_MAX_TOKENS,
    DEFAULT_LENGTH_TARGET,
    DEFAULT_TARGET_LANGUAGE,
    LENGTH_TRIMMER_TEMPLATE_ID,
    TRANSLATOR_TEMPLATE_ID,
    MAX_AGENT_MAX_TOKENS,
    normalizePromptTransformContextMessages,
    getGlobalSettings,
    getAgentSetupPresets,
    getAgentSetupPresetById,
    isAgentSetupCurrent,
    loadAgentSetupPresets,
    saveAgentSetupPreset,
    deleteAgentSetupPreset,
    applyAgentSetupPreset,
    initializeScopedAgentEnableState,
    isAgentEnabledForCurrentScope,
    LEGACY_AGENT_MAX_TOKENS,
    normalizeAgentCategory,
    getAgentChatScopeLabel,
    getActiveAgentChatScope,
    isAgentEnabledForScope,
    getPromptTransformMode,
    isTrackerFixAgent,
    isPathfinderSubmoduleEnabled,
    findTemplateForAgentSnapshot,
    getBundledAgentLatestTemplatePlan,
    buildLatestBundledAgentSnapshot,
    getRedundantBundledAgentDuplicateIds,
    reconcileScopedEnabledAgentIdsFromLegacyFlags,
    setGlobalSettings,
    setPathfinderSubmoduleEnabled,
    getGroups,
    getCustomGroups,
    getCompanionConfig,
    loadBuiltinGroups,
    loadCustomGroups,
    agentMatchesListTab,
    getAgentListKind,
    applyCompanionContextAccessDefaults,
    applyCompanionPanelDisplayDefault,
    applyTrackerCompanionAutoLoopDefaults,
    convertAgentExecution,
    isCompanionAgent,
    isCompanionPromptExcluded,
    setCompanionPromptExcluded,
    isToolAgent,
    saveGroup,
    deleteGroup,
    createDefaultGroup,
    reorderAgentsIntoOrderSlots,
    normalizeStringIdList,
    MAX_AGENT_FALLBACK_CONNECTIONS,
} from './agent-store.js';
import {
    cancelAgentGeneration,
    captureMessageTargetState,
    isMessageTargetCurrent,
    buildPromptDynamicMacros,
    deactivatePathfinderRuntime,
    initAgentRunner,
    isAgentGenerationActive,
    onAgentGenerationStateChanged,
    getPreGenerationInterceptHistoryForMessage,
    getAgentGenerationCancelRevision,
    getPathfinderRuntimeAgent,
    getPromptTransformHistoryForMessage,
    refreshRegexSnapshotsForAgent,
    requestPromptTransform,
    rerunPostGenerationAgentsOnMessage,
    runAgentOnMessage,
    runAgentOnTarget,
    runTrackerFixOnMessage,
    syncToolAgentRegistrations,
    undoPromptTransform,
    redoPromptTransform,
} from './agent-runner.js';
import {
    AGENT_REGEX_PLACEMENT,
    AGENT_REGEX_SUBSTITUTE,
    applyRegexScriptList,
    createDefaultRegexScript,
    normalizeRegexScript,
} from './regex-scripts.js';
import { inspectTrackerRepairState } from './tracker-state.js';
import { updateRetiredFindPatterns, updateRetiredReplacements } from './retired-regex-patterns.js';
import { isRetiredBundledPrompt } from './retired-prompts.js';
import { initPathfinder, teardownPathfinder } from './pathfinder-init.js';
import { openPathfinderSettings, closePathfinderSettings, canClosePathfinderSettings, cancelPathfinderSummary, isPathfinderAgent } from './pathfinder-settings-ui.js';
import { getPathfinderToolDefinitions } from './pathfinder/tool-definitions.js';
import { appendHelperPrefillMessages } from '../helper-prefill.js';
import {
    buildConnectionProfileNameMap,
    populateConnectionProfileSelect,
} from './profile-utils.js';
import { describeAgentRunModel } from './model-label.js';
import { DEFAULT_TRACKER_REPAIR_TIMEOUT_SECONDS, normalizeTrackerRepairTimeoutSeconds } from './tracker-repair-run.js';
import { captureCompanionResultTarget, collectRecentCompanionResults, getCompanionResults, initCompanionRunner, getLatestValidCompanionMessageIndex, runCompanionAgentOnMessage, runTrackerCompanionsOnMessage, syncCompanionChatHistoryConfig } from './companion/companion-runner.js';
import { getCompanionReferenceIds, isEmptyOutputSentinel, isPlotCompassAgent, isTropeGuardAgent, MEMORY_SHARD_TEMPLATE_ID } from './companion/companion-shared.js';
import { stripStateChangingMacros } from './companion/companion-macros.js';
import { withReadOnlyVariables } from '../../variable-read-only.js';
import { initCompanionCardUi, refreshCompanionCards, sanitizeCompanionHtml, updateCompanionButtonVisibility } from './companion/companion-ui.js';
import { configureCompanionDashboard, initCompanionWandMenuItem, openCompanionDashboard } from './companion/companion-dashboard.js';
import { configureCompanionPanel, getCompanionPanelLauncher, initCompanionPanel, refreshCompanionPanel, setCompanionPanelLauncher, updateCompanionPanelHandleVisibility } from './companion/companion-panel.js';
import { attachTextareaFullscreen } from './textarea-fullscreen.js';
import { openAgentQuickSettings } from './quick-settings.js';
import { bindCompanionQuickControls, buildCompanionQuickControlsHtml, getCompanionHistoryPromptLabel, prepareCompanionHistoryCount } from './companion/companion-quick-controls.js';
import { bindPromptHelp, getPromptHelpLabel, getPromptHelpText, labelPromptHelpButtons, setPromptHelpText } from './companion/prompt-help.js';
import { renderTemplateAsync } from '../../templates.js';
import { registerStartupTask } from '../../startup-readiness.js';
import { registerSettingsSetupTask } from '../../settings-setup.js';
import { TARO_GUIDE_MAX_NEW_PICKS, chooseInstalledCopy, copiesForTemplate, getTaroUndoBlockReason } from './agent-recommendations.js';
import { registerMacroFieldDialect } from '../../macro-field-warnings.js';
import { agentPromptMacroNames } from './agent-context-macros.js';
import { GROUP_CADENCE_REPLY, GROUP_CADENCE_TURN, normalizeGroupCadence, normalizeGroupMembersCondition, savedGroupCadenceSettings } from './group-agent-policy.js';

const MODULE_NAME = 'in-chat-agents';
registerMacroFieldDialect('agent', agentPromptMacroNames);
const renderAgentListDebounced = debounce(renderAgentList, debounce_timeout.short);
let agentListSearchRenderPending = false;

let collapsedCategories = new Set();
const AGENT_COLLAPSED_CATEGORIES_STORAGE_KEY = 'ica--collapsed-categories';
const agentUiPreferences = createAgentUiPreferences({ accountStorage, getAccount: getCurrentUserHandle });
let lastManualRunFeedback = null;
let templateBrowserSearchValue = '';
let templateBrowserSelectedCategory = '';
let templateBrowserOpening = false;
let templateLibraryRefresh = null;
const workspaceViewScroll = new Map(); // page scroll per workspace view, this session only
const AGENT_WORKSPACE_VIEWS = ['manage', 'library', 'connections'];
const AGENT_WORKSPACE_VIEW_STORAGE_KEY = 'ica--workspace-view';
const TARO_GUIDE_STORAGE_KEY = 'ica--taro-guide';
let taroGuide = null;
let taroGuideOpening = false;

function agentAction(action) {
    return async function (event) {
        const button = event?.currentTarget;
        if (button?.dataset?.icaBusy) return;
        const disabled = button?.disabled;
        if (button?.dataset) button.dataset.icaBusy = 'true';
        if (button && 'disabled' in button && event?.type !== 'keydown') button.disabled = true;
        try {
            return await action.call(this, event);
        } catch (error) {
            console.error('[InChatAgents] The action could not be completed.', error);
            toastr.error(escapeHtml(shownError(error)));
            renderAgentList();
        } finally {
            if (button?.dataset) delete button.dataset.icaBusy;
            if (button && 'disabled' in button) button.disabled = disabled;
        }
    };
}

/** Blank clears Depth Insertion; a whole number 0-99 sets it; anything else keeps the saved value. */
function parseCompanionChatHistoryInsertDepth(value, fallback) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const depth = Number(text);
    return Number.isInteger(depth) && depth >= 0 && depth <= 99 ? depth : fallback;
}

async function refreshSavedAgents(ids) {
    // The agent write is acknowledged already. Show it before saving note metadata.
    renderAgentList();
    for (const id of ids) {
        refreshRegexSnapshotsForAgent(id);
        await syncCompanionChatHistoryConfig(getAgentById(id));
    }
    syncToolAgentRegistrations();
    refreshCompanionPanel();
    refreshCompanionCards();
    updateCompanionButtonVisibility();
    updateRerunAgentsButtonVisibility();
    notifyTaroGuide();
}

function notifyTaroGuide() {
    if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
    document.dispatchEvent(new CustomEvent('neconyan:agents-changed'));
}

function getTaroGuideBlockedReason() {
    if (getAgentLibraryErrors().length) {
        return `Repair the incomplete agent library before switching agents on: ${getAgentLibraryErrors().map(item => item.file).join(', ')}.`;
    }
    if (hasPendingAgentRecovery()) return 'A setup load was interrupted. Finish recovery before switching agents on.';
    if (agentLibraryLoading || !agentLibraryReady) return 'Wait for the agent library and saved setups to finish loading.';
    if (!areAgentsLoaded()) return 'The agent library is not loaded. Retry loading it before switching agents on.';
    if (!templates.length && templateLoadError) return 'The bundled agent library could not be loaded, so Taro cannot recommend an agent yet. Try again.';
    if (!templates.length) return 'The bundled agent library is empty, so Taro has nothing to recommend. Reinstall or repair the extension.';
    return '';
}

function getTaroGuideTemplates() {
    return getVisibleTemplateBrowserTemplates();
}

function getTaroGuideInstalledAgents(template) {
    return copiesForTemplate(getVisibleInChatAgents(), template);
}

async function switchOnTaroRecommendations(templateIds, { scope = getActiveAgentChatScope(), workspaceIdentity = getAgentWorkspaceIdentity() } = {}) {
    const blocked = getTaroGuideBlockedReason();
    if (blocked) throw new Error(blocked);
    if (!isCurrentAgentWorkspace(workspaceIdentity)) throw new Error(uiText('The chat changed before Taro could switch anything on. Open the guide in this chat and try again.'));

    const ids = [...new Set((Array.isArray(templateIds) ? templateIds : [])
        .map(id => String(id ?? '').trim())
        .filter(Boolean))];
    if (!ids.length) return { ids: [], undo: null, createdCount: 0 };
    if (ids.length > TARO_GUIDE_MAX_NEW_PICKS) {
        throw new Error(formatLocaleSlots(uiText('Taro can switch on at most ${0} new agents at once.'), TARO_GUIDE_MAX_NEW_PICKS));
    }

    const availableTemplates = getTaroGuideTemplates();
    const agentsToEnable = [];
    const createdIds = [];
    for (const templateId of ids) {
        const template = availableTemplates.find(item => String(item?.id ?? '').trim() === templateId);
        if (!template) throw new Error(formatLocaleSlots(uiText('The bundled agent ${0} is not in the loaded library. Reload the page and try again.'), templateId));
        if (HIDDEN_TEMPLATE_BROWSER_IDS.has(templateId) || REMOVED_BUNDLED_TEMPLATE_IDS.has(templateId)) {
            throw new Error(formatLocaleSlots(uiText('The bundled agent ${0} is not available in this version.'), template.name));
        }

        let copies = getTaroGuideInstalledAgents(template);
        if (!copies.length) {
            const created = buildAgentFromTemplate(template);
            // The library guard keeps a successful server write from being dropped
            // from the local list when the chat changes mid-save.
            await saveAgent(created, {
                isCurrent: () => areAgentsLoaded() && !getAgentLibraryErrors().length && !hasPendingAgentRecovery(),
            });
            createdIds.push(created.id);
            if (!isCurrentAgentWorkspace(workspaceIdentity)) {
                renderAgentList();
                throw new Error(uiText('The chat changed while Taro was adding an agent. It is in the library, switched off. Run the guide again in this chat.'));
            }
            const savedCopy = getAgentById(created.id);
            if (!savedCopy) {
                renderAgentList();
                throw new Error(uiText('The agent was added to the library, but it could not be shown here. Reload the page before running the guide again.'));
            }
            copies = [savedCopy];
        }

        const chosen = chooseInstalledCopy(copies, agent => isAgentEnabledForScope(agent, scope));
        if (!chosen || isAgentEnabledForScope(chosen, scope)) continue;
        if (chosen?.id) agentsToEnable.push(chosen.id);
    }

    const uniqueIds = [...new Set(agentsToEnable)];
    if (!uniqueIds.length) return { ids: [], undo: null, createdCount: createdIds.length };
    if (!isCurrentAgentWorkspace(workspaceIdentity)) {
        renderAgentList();
        throw new Error(uiText('The chat changed before Taro could switch the agents on. Any agents it added stay in the library, switched off.'));
    }

    await saveAgentEnabledState(uniqueIds, true, scope);
    const undoGuard = captureAgentSaveGuard(uniqueIds);
    try {
        await refreshSavedAgents(uniqueIds);
    } catch (error) {
        console.error('[InChatAgents] Agents were switched on, but the list could not refresh.', error);
    }
    const undo = async () => {
        const blockedUndo = getTaroUndoBlockReason({
            workspaceCurrent: isCurrentAgentWorkspace(workspaceIdentity),
            scope: getActiveAgentChatScope(),
            expectedScope: scope,
            guardCurrent: undoGuard(),
        });
        if (blockedUndo) throw new Error(blockedUndo);
        await saveAgentEnabledState(uniqueIds, false, scope);
        try {
            await refreshSavedAgents(uniqueIds);
        } catch (error) {
            console.error('[InChatAgents] Agents were switched off, but the list could not refresh.', error);
        }
    };

    return { ids: uniqueIds, undo, createdCount: createdIds.length };
}

function applyTaroExecutionModes(mode) {
    const normalized = mode === 'single' || mode === 'sequential' ? mode : 'parallel';
    const current = getGlobalSettings();
    const previousModes = {
        appendAgentsExecutionMode: current.appendAgentsExecutionMode || 'parallel',
        companionExecutionMode: current.companionExecutionMode || 'parallel',
    };
    setGlobalSettings({
        appendAgentsExecutionMode: normalized,
        companionExecutionMode: normalized,
    });
    populateGlobalExecutionModeDropdown();
    persistExtensionState();
    return {
        previousModes,
        appliedMode: normalized,
        undo: async () => {
            setGlobalSettings({
                appendAgentsExecutionMode: previousModes.appendAgentsExecutionMode,
                companionExecutionMode: previousModes.companionExecutionMode,
            });
            populateGlobalExecutionModeDropdown();
            persistExtensionState();
        },
    };
}

async function openTaroGuide() {
    const settingsRoot = document.getElementById('ica--settings');
    const onLibraryView = settingsRoot?.dataset?.workspaceView === 'library';
    if (!onLibraryView) {
        setAgentWorkspaceView('library');
    }
    if (taroGuide?.isOpen) {
        if (!onLibraryView) return;
        if (taroGuide.isBusy) return;
        taroGuide.close();
        return;
    }
    if (taroGuideOpening) return;
    taroGuideOpening = true;
    try {
        if (!templates.length && !agentLibraryLoading) await loadTemplates();
        if (!templates.length && !agentLibraryLoading) {
            throw new Error(templateLoadError
                ? 'The bundled agent library could not be loaded, so Taro cannot recommend an agent yet. Try again.'
                : 'The bundled agent library is empty, so Taro has nothing to recommend. Reinstall or repair the extension.');
        }
        if (!taroGuide) {
            const root = document.getElementById('ica--taroGuide');
            if (!(root instanceof HTMLElement)) throw new Error('The guide section is missing from the Agents page.');
            const { createTaroGuide } = await import('./taro-guide.js');
            taroGuide = createTaroGuide({
                root,
                deps: {
                    getAgents: () => getVisibleInChatAgents(),
                    getTemplates: getTaroGuideTemplates,
                    isEnabled: agent => isAgentEnabledForCurrentScope(agent),
                    getScope: () => getActiveAgentChatScope(),
                    getScopeLabel: () => getAgentChatScopeLabel(),
                    isSeparateScopes: () => Boolean(getGlobalSettings().separateRecentChats),
                    isGloballyPaused: () => !areAgentsGloballyEnabled(),
                    getBlockedReason: getTaroGuideBlockedReason,
                    switchOn: switchOnTaroRecommendations,
                    isWorkspaceCurrent: isCurrentAgentWorkspace,
                    getWorkspaceIdentity: getAgentWorkspaceIdentity,
                    loadAnswers: () => accountStorage.getItem(TARO_GUIDE_STORAGE_KEY),
                    saveAnswers: value => accountStorage.setItem(TARO_GUIDE_STORAGE_KEY, JSON.stringify(value)),
                    getExecutionModes: () => ({
                        appendAgentsExecutionMode: getGlobalSettings().appendAgentsExecutionMode || 'parallel',
                        companionExecutionMode: getGlobalSettings().companionExecutionMode || 'parallel',
                    }),
                    setExecutionModes: applyTaroExecutionModes,
                    onApplied: notifyTaroGuide,
                },
            });
        }
        taroGuide.open();
    } catch (error) {
        console.error('[InChatAgents] Taro\'s guide could not be opened.', error);
        toastr.error(escapeHtml(error?.message ? shownError(error) : t`The guide could not be opened. Reload and try again.`));
    } finally {
        taroGuideOpening = false;
    }
}

async function editSelectedAgents(update, name) {
    const changes = [];
    for (const id of selectedAgentIds) {
        const current = getAgentById(id);
        if (!current) continue;
        const draft = structuredClone(current);
        if (update(draft) === false) continue;
        lockBundledAgentCustomization(draft);
        changes.push(draft);
    }
    await saveAgentBatch(changes, name);
    await refreshSavedAgents(changes.map(agent => agent.id));
    exitSelectMode();
    return changes.length;
}

function assertEditorRequest(options = {}) {
    if (options.signal?.aborted || (options.isCurrent && !options.isCurrent())
        || (Number.isInteger(options.cancelRevision) && options.cancelRevision !== getAgentGenerationCancelRevision())) {
        throw new DOMException('The editor changed or the request was stopped.', 'AbortError');
    }
}

function refreshAgentReferenceOptions(select, options, savedIds, selection) {
    const selectedIds = normalizeStringIdList(selection !== undefined ? selection
        : select.data('icaInitialised') ? select.val() : savedIds);
    select.data('icaInitialised', true);
    const selected = new Set(selectedIds);
    const available = new Set(options.flatMap(option => option.referenceIds));
    select.empty();
    for (const option of options) {
        // The label is an agent's name and its order, built with t; a bundled agent's name keeps translating.
        select.append($('<option>').val(option.id).text(option.label)
            .attr('data-i18n-ignore', option.chosenName ? '' : null)
            .prop('selected', option.referenceIds.some(id => selected.has(id))));
    }
    for (const id of selectedIds) {
        if (!available.has(id)) select.append($('<option>').val(id).text(`Unavailable: ${id}`).prop('selected', true));
    }
    if (!options.length && !selectedIds.length) {
        select.append($('<option>').val('').text('No companion agents available').prop('disabled', true));
    }
    if (typeof syncEditorMultiPicker === 'function') {
        syncEditorMultiPicker(select);
    }
}

async function decorateAgentControls(root) {
    if (!document.body?.classList?.contains('neconyan')) return;
    const { decorateNeconyanControls } = await import('../../neconyan-home.js');
    decorateNeconyanControls(root);
}

function setAgentWorkspaceView(view = 'manage', { focus = false } = {}) {
    const nextView = AGENT_WORKSPACE_VIEWS.includes(view) ? view : 'manage';
    const settingsRoot = document.getElementById('ica--settings');
    if (!(settingsRoot instanceof HTMLElement)) {
        return;
    }

    // Read the place being left before any panel changes, which would clamp it.
    const previousView = settingsRoot.dataset.workspaceView;
    const scroller = previousView !== nextView ? settingsRoot.closest('.sb-shell-panel-scroller') : null;
    if (scroller) workspaceViewScroll.set(previousView, scroller.scrollTop);

    settingsRoot.dataset.workspaceView = nextView;
    const workspaceSelect = settingsRoot.querySelector('#ica--workspaceSelect');
    if (workspaceSelect && 'value' in workspaceSelect) workspaceSelect.value = nextView;
    settingsRoot.querySelectorAll('[data-workspace-view]').forEach(tab => {
        const active = tab.dataset.workspaceView === nextView;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', String(active));
        tab.setAttribute('tabindex', active ? '0' : '-1');
    });
    settingsRoot.querySelectorAll('[data-ica-view]').forEach(panel => {
        panel.hidden = panel.dataset.icaView !== nextView;
    });
    const overviewBar = settingsRoot.querySelector('.ica--overview');
    if (overviewBar instanceof HTMLElement) {
        overviewBar.hidden = nextView !== 'manage';
    }

    if (nextView === 'library') {
        void renderTemplateLibraryPanel();
    }

    // Last, so the target panel is shown and the Library list is rebuilt; all of one task.
    if (scroller) scroller.scrollTop = workspaceViewScroll.get(nextView) ?? 0;

    try {
        agentUiPreferences.setItem(AGENT_WORKSPACE_VIEW_STORAGE_KEY, nextView);
    } catch {
        // Workspace view persistence is optional.
    }

    if (focus) {
        settingsRoot.querySelector(`[data-ica-view="${nextView}"] h3, [data-ica-view="${nextView}"] input, [data-ica-view="${nextView}"] select`)?.focus?.({ preventScroll: true });
    }
}

function setAgentSetupStatus(message = '', tone = '') {
    const status = document.getElementById('ica--setupStatus');
    if (!(status instanceof HTMLElement)) return;
    status.textContent = String(message);
    status.dataset.tone = tone;
}

function renderAgentSetupControls() {
    const select = document.getElementById('ica--setupSelect');
    if (!(select instanceof HTMLSelectElement)) return;

    const presets = getAgentSetupPresets();
    select.replaceChildren(new Option('Choose a setup', ''));
    for (const preset of presets.sort((left, right) => left.name.localeCompare(right.name))) {
        // A setup name is data (the app ships none); 'Choose a setup' above it stays unmarked.
        const option = new Option(preset.name, preset.id);
        option.setAttribute('data-i18n-ignore', '');
        select.appendChild(option);
    }
    select.value = presets.some(preset => preset.id === selectedAgentSetupId) ? selectedAgentSetupId : '';
    const ready = agentSetupListReady && agentLibraryReady;
    select.disabled = agentSetupOperationBusy || !ready;

    const hasSelection = Boolean(select.value);
    for (const id of ['ica--setupLoad', 'ica--setupDelete']) {
        const button = document.getElementById(id);
        if (button instanceof HTMLButtonElement) button.disabled = agentSetupOperationBusy || !ready || !hasSelection;
    }
    const saveButton = document.getElementById('ica--setupSave');
    if (saveButton instanceof HTMLButtonElement) saveButton.disabled = agentSetupOperationBusy || !ready;
    const retry = document.getElementById('ica--setupRefresh');
    if (retry instanceof HTMLButtonElement) {
        retry.hidden = ready || agentLibraryLoading;
        retry.disabled = agentSetupOperationBusy || agentLibraryLoading;
    }
}

function hasOpenAgentEditor() {
    return document.querySelector('#ica--editor') instanceof HTMLElement;
}

function agentSetupOperationAllowed() {
    if (agentSetupOperationBusy) return false;
    if (!agentLibraryReady || !agentSetupListReady) {
        setAgentSetupStatus('Wait for the agent library and saved setups to load, or retry loading them.', 'error');
        return false;
    }
    if (is_send_press || is_group_generating || isAgentGenerationActive()) {
        toastr.info('Finish the current agent or chat generation before changing setups.');
        return false;
    }
    if (hasOpenAgentEditor()) {
        toastr.info('Save or close the open agent editor before changing setups.');
        return false;
    }
    return true;
}

async function rememberAgentSetupSelection() {
    accountStorage.setItem('ica--selected-setup', selectedAgentSetupId);
    try {
        return await saveSettings(0, { returnResult: true }) === true;
    } catch {
        return false;
    }
}

function showAgentSetupMatch() {
    const preset = getAgentSetupPresetById(selectedAgentSetupId);
    if (!preset || applyingAgentSetup) return;
    const same = isAgentSetupCurrent(preset);
    setAgentSetupStatus(same ? `Current setup: ${preset.name}.` : `Current settings differ from ${preset.name}. Load it or save a new setup.`, same ? 'saved' : 'modified');
}

async function refreshAgentSetupList() {
    const handle = getCurrentUserHandle();
    try {
        await loadAgentSetupPresets({ canPersist: () => handle === getCurrentUserHandle() });
        if (!getAgentSetupPresetById(selectedAgentSetupId)) selectedAgentSetupId = '';
        agentSetupListReady = true;
        if (agentLibraryReady) {
            if (selectedAgentSetupId) showAgentSetupMatch(); else setAgentSetupStatus('');
        }
    } catch (error) {
        if (handle !== getCurrentUserHandle()) return;
        agentSetupListReady = false;
        setAgentSetupStatus(error.message ? shownError(error) : t`Saved setups could not be loaded. Try again.`, 'error');
    }
    renderAgentSetupControls();
}

async function fetchAgentLibrary() {
    const handle = getCurrentUserHandle();
    const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ sections: ['agents'] }) });
    if (!response.ok) throw new Error('The agent library could not be loaded. Try again.');
    const settings = await response.json();
    if (handle !== getCurrentUserHandle()) throw new Error(uiText('The active account changed.'));
    if (settings.inChatAgentAccount !== undefined && settings.inChatAgentAccount !== handle) throw new Error(uiText('The signed-in account changed. Reload the page before editing agents.'));
    if (!Array.isArray(settings.inChatAgents)) throw new Error(uiText('The server returned an invalid agent library.'));
    const displayProofs = prepareSavedAgentRegexDisplay(settings.inChatAgents);
    if (displayProofs) await displayProofs;
    if (handle !== getCurrentUserHandle()) throw new Error(uiText('The active account changed.'));
    loadAgents(settings.inChatAgents, { account: settings.inChatAgentAccount ?? handle,
        isCurrent: () => handle === getCurrentUserHandle(), errors: settings.inChatAgentLoadErrors ?? [] });
    if (getAgentLibraryErrors().length) throw new Error(formatLocaleSlots(uiText('Some agent files could not be read: ${0}. Repair them before running agents or saving a setup.'), getAgentLibraryErrors().map(item => item.file).join(', ')));
}

async function finishAgentLibraryInitialization() {
    if (getAgentLibraryErrors().length) throw new Error(uiText('Repair the incomplete agent library before running startup updates.'));
    if (hasPendingAgentRecovery()) {
        agentLibraryReady = true;
        throw new Error(uiText('A setup load was interrupted. Load a saved recovery setup or another complete setup before running agents.'));
    }
    await migrateStoredLegacyGroups();
    await persistAgentIdentityRepairs();
    await ensureDefaultBundledAgents();
    await seedMemoryShardForNewAccount();
    const startupCounts = new Map();
    const startupUpdates = [];
    const noteUpdate = (count, sense) => {
        if (count > 0) startupCounts.set(sense, (startupCounts.get(sense) || 0) + count);
    };
    const latestBundledAgentMigration = await refreshBundledAgentsFromLatestTemplates();
    noteUpdate(latestBundledAgentMigration.updatedCount, 'ica_updated_refreshed');
    noteUpdate(latestBundledAgentMigration.removedCount, 'ica_updated_duplicates');

    await migrateBundledRegexScriptsToSavedAgents();
    noteUpdate(await migratePlotCompassRegexScriptsToSavedAgents(), 'ica_updated_plot_compass');
    noteUpdate(await migrateCyoaChoiceRegexCleanupToSavedAgents(), 'ica_updated_cyoa');
    noteUpdate(await migrateRetiredRegexFindPatternsToSavedAgents(), 'ica_updated_regex_rules');
    noteUpdate(await migrateRetiredRegexReplacementsToSavedAgents(), 'ica_updated_narrow');
    noteUpdate(await migrateRetiredBundledPromptsToSavedAgents(), 'ica_updated_prompts');
    noteUpdate(await migrateBundledTemplateMetadataToSavedAgents(), 'ica_updated_credits');
    if (await migrateLegacyParallelTrackerPromptToSavedAgents() > 0) {
        startupUpdates.push(t`Parallel Off-Screen now asks for "Person: what they are doing" lines`);
    }
    noteUpdate(await migrateBundledTrackerPromptPassesToSavedAgents(), 'ica_updated_tracker_before');
    noteUpdate(await migrateBundledRegexPostDefaultsToSavedAgents(), 'ica_updated_regex_after');
    if (isPathfinderSubmoduleEnabled()) {
        noteUpdate(await migratePathfinderAgentToolsFromTemplate(), 'ica_updated_pawthfinder');
    }
    noteUpdate(await migrateBundledPromptTransformImpersonateToSavedAgents(), 'ica_updated_rewriting');
    noteUpdate(await migrateLegacyPromptTransformMaxTokens(), 'ica_updated_rewrite_limit');
    noteUpdate(await removeRedundantBundledAgentDuplicates(), 'ica_updated_duplicates');
    noteUpdate(await migrateTrackerCompanionsToAutoLoop(), 'ica_updated_tracker_companions');
    startupCounts.forEach((count, sense) => startupUpdates.push(formatInterfaceCount(sense, count, { translate, getCurrentLocale })));
    if (startupUpdates.length) {
        toastr.success(startupUpdates.map(item => escapeHtml(item)).join('<br>'), 'Agents updated', { escapeHtml: false });
    }

    await migrateLevelUpStatsContextLinks();
    await migrateKeptNotesPlacementDefaults();

    if (getGlobalSettings().separateRecentChats) {
        const initializedScopedAgentState = initializeScopedAgentEnableState();
        const reconciledScopedAgentState = reconcileScopedEnabledAgentIdsFromLegacyFlags();
        if (initializedScopedAgentState || reconciledScopedAgentState) {
            persistExtensionState();
        }
    }
    agentLibraryReady = true;
    void settlePlotCompassScopes();
}

async function retryAgentSetupLoading() {
    if (agentLibraryLoading || agentSetupOperationBusy) return;
    agentLibraryLoading = true;
    renderAgentSetupControls();
    const handle = getCurrentUserHandle();
    try {
        bindAgentStorageAccount(handle, () => handle === getCurrentUserHandle());
        const results = await Promise.allSettled([refreshAgentSetupList(), fetchAgentLibrary(), loadCustomGroupsFromServer()]);
        if (handle !== getCurrentUserHandle()) return;
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        await finishAgentLibraryInitialization();
        if (agentSetupListReady) {
            if (selectedAgentSetupId) showAgentSetupMatch(); else setAgentSetupStatus('');
        }
        syncToolAgentRegistrations();
        renderAgentList();
    } catch (error) {
        if (handle === getCurrentUserHandle()) setAgentSetupStatus(error.message ? shownError(error) : t`The agent library could not be loaded. Try again.`, 'error');
    } finally {
        agentLibraryLoading = false;
        renderAgentSetupControls();
        notifyTaroGuide();
    }
}

async function confirmAgentSetupChange(header, text, okButton, { localizedHeader = false } = {}) {
    const heading = localizedHeader ? `<span data-i18n-ignore>${escapeHtml(header)}</span>` : escapeHtml(header);
    const result = await Popup.show.confirm(heading, `<p>${escapeHtml(text)}</p>`, { okButton, cancelButton: 'Cancel' });
    return result === POPUP_RESULT.AFFIRMATIVE;
}

async function saveCurrentAgentSetup() {
    if (!agentSetupOperationAllowed()) return;
    const selected = getAgentSetupPresetById(selectedAgentSetupId);
    const name = (await Popup.show.input('Save setup',
        '<p>A saved setup remembers which agents are switched on and your connection choices, so you can switch back to it later.</p>',
        selected?.name || '', { okButton: 'Save', cancelButton: 'Cancel' }))?.trim();
    if (!name) return;
    const existing = getAgentSetupPresets().find(preset => preset.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing && existing.id !== selected?.id
        && !await confirmAgentSetupChange('Replace saved setup?', `A setup called “${existing.name}” already exists. Saving replaces it.`, 'Replace')) return;
    const handle = getCurrentUserHandle();
    const canPersist = () => handle === getCurrentUserHandle();
    agentSetupOperationBusy = true;
    renderAgentSetupControls();
    setAgentSetupStatus('Saving setup…');
    try {
        const saved = await saveAgentSetupPreset(name, { id: existing?.id, canPersist });
        if (!canPersist()) return;
        selectedAgentSetupId = saved.id;
        const remembered = await rememberAgentSetupSelection();
        if (!canPersist()) return;
        if (remembered) showAgentSetupMatch();
        else setAgentSetupStatus(`Saved ${saved.name}, but its selection could not be saved.`, 'warn');
    } catch (error) {
        if (!canPersist()) return;
        setAgentSetupStatus(error.message ? shownError(error) : t`Setup could not be saved.`, 'error');
        toastr.error(escapeHtml(error.message ? shownError(error) : t`Setup could not be saved.`));
    } finally {
        agentSetupOperationBusy = false;
        renderAgentSetupControls();
    }
}

async function loadSelectedAgentSetup() {
    if (!agentSetupOperationAllowed()) return;
    const preset = getAgentSetupPresetById(selectedAgentSetupId);
    if (!preset) return;
    const handle = getCurrentUserHandle();
    const generation = getChatGeneration();
    const canPersist = () => handle === getCurrentUserHandle();
    const isCurrent = () => canPersist() && generation === getChatGeneration()
        && !is_send_press && !is_group_generating && !isAgentGenerationActive();
    const controls = [...document.querySelectorAll('#ica--settings button, #ica--settings input, #ica--settings select, #ica--settings textarea')]
        .map(control => [control, control.disabled]);
    controls.forEach(([control]) => { control.disabled = true; });
    applyingAgentSetup = true;
    agentSetupOperationBusy = true;
    setAgentSetupStatus(`Loading ${preset.name}…`);
    try {
        const loaded = await applyAgentSetupPreset(preset, {
            canPersist, isCurrent,
            confirmExtras: async extras => !extras.length || confirmAgentSetupChange(`Load ${preset.name}?`,
                `These agents are not part of this setup and will be switched off: ${extras.map(agent => agent.name || agent.id).join(', ')}. They stay in your list.`, 'Load setup'),
        });
        if (!canPersist()) return;
        if (!loaded) { setAgentSetupStatus('Setup load cancelled.'); return; }
        const profiles = buildConnectionProfileNameMap();
        const references = [
            ...preset.agents.map(agent => agent.connectionProfile),
            preset.globalSettings.connectionProfile,
            preset.globalSettings.companionConnectionProfile,
            preset.globalSettings.trackerRepairConnectionProfile,
            ...[preset.globalSettings.connectionFallbacks, preset.globalSettings.companionConnectionFallbacks, preset.globalSettings.trackerRepairConnectionFallbacks].flatMap(list => Array.isArray(list) ? list : []),
        ];
        const missing = new Set(references.filter(id => id && !profiles.has(id)));
        selectedAgentSetupId = preset.id;
        const remembered = await rememberAgentSetupSelection();
        if (!canPersist()) return;
        setAgentSetupStatus(!remembered ? `Loaded ${preset.name}, but its selection could not be saved.`
            : missing.size ? `Loaded ${preset.name}. Connections that are not available here: ${missing.size}.` : `Loaded ${preset.name}.`, !remembered || missing.size ? 'warn' : 'saved');
    } catch (error) {
        if (!canPersist()) return;
        setAgentSetupStatus(error.message ? shownError(error) : t`Setup could not be loaded.`, 'error');
        toastr.error(escapeHtml(error.message ? shownError(error) : t`Setup could not be loaded.`));
    } finally {
        applyingAgentSetup = false;
        agentSetupOperationBusy = false;
        controls.forEach(([control, disabled]) => { if (control.isConnected) control.disabled = disabled; });
        if (canPersist()) syncToolAgentRegistrations();
        populateProfileDropdown();
        renderAgentList();
        renderAgentSetupControls();
    }
}

async function deleteSelectedAgentSetup() {
    if (!agentSetupOperationAllowed()) return;
    const preset = getAgentSetupPresetById(selectedAgentSetupId);
    if (!preset || !await confirmAgentSetupChange(
        formatLocaleSlots(translate('Delete ${0}?', 'scoped.ica.delete_setup', { fallbackKey: 'Delete ${0}?' }), preset.name),
        'This deletes the saved setup only. Your agents stay as they are.', 'Delete', { localizedHeader: true },
    )) return;
    const handle = getCurrentUserHandle();
    const canPersist = () => handle === getCurrentUserHandle();
    agentSetupOperationBusy = true;
    renderAgentSetupControls();
    try {
        await deleteAgentSetupPreset(preset.id, { canPersist });
        if (!canPersist()) return;
        selectedAgentSetupId = '';
        const remembered = await rememberAgentSetupSelection();
        if (!canPersist()) return;
        setAgentSetupStatus(remembered ? `Deleted ${preset.name}.` : `Deleted ${preset.name}, but its selection could not be cleared.`, remembered ? 'saved' : 'warn');
    } catch (error) {
        if (!canPersist()) return;
        setAgentSetupStatus(error?.message ? shownError(error) : t`Setup could not be deleted.`, 'error');
        toastr.error(escapeHtml(error?.message ? shownError(error) : t`Setup could not be deleted.`));
    } finally {
        agentSetupOperationBusy = false;
        renderAgentSetupControls();
    }
}

/** Built-in templates loaded from JSON files. */
let templates = [];
/**
 * Whether an agent still has the name of the bundled template it came from, which is the app's own caption, and not a name
 * a person chose. A chosen name is data: the run-time localiser must leave it as written.
 * @param {{name?: string, sourceTemplateId?: string}|null|undefined} agent
 * @returns {boolean}
 */
function isBundledAgentName(agent) {
    const sourceId = String(agent?.sourceTemplateId ?? '').trim();
    return Boolean(sourceId) && templates.some(template => template?.id === sourceId && template?.name === agent.name);
}

function isBundledAgentDescription(agent) {
    const sourceId = String(agent?.sourceTemplateId ?? '').trim();
    return Boolean(sourceId && agent?.description) && templates.some(template => template?.id === sourceId && template.description === agent.description);
}

const DEFAULT_COMPANION_NAME = 'Companion Agent';

function displayAgentName(agent) {
    if (agent.companionStarterName === true && agent.name === DEFAULT_COMPANION_NAME) {
        return translate('Companion Agent');
    }
    return isBundledAgentName(agent) ? translate(agent.name) : agent.name;
}
let templateLoadError = null;
let templateRegexBundles = {};
let templateLoad = null;

const BUNDLED_CATALOGUE_REVISION_KEY = 'ica--catalogue-revision';
let autoSeededTemplateIds = new Set();

// Light starter set seeded once for brand-new accounts, all switched off by default.
// Existing accounts keep their already-installed agents, except templates listed in
// EXISTING_ACCOUNT_AUTO_SEED_TEMPLATE_IDS; all bundled templates remain in the Library tab.
const DEFAULT_BUNDLED_TEMPLATE_IDS = new Set([
    'tpl-plot-compass-companion',
    'tpl-trope-guard-companion',
    'tpl-position-tracker-companion',
    'tpl-proofreader',
    'tpl-beat-planner',
    'tpl-scene-tracker',
    'tpl-status-tracker',
    'tpl-grounded-complication',
]);

// Starter templates seeded once for existing accounts too, so newly added
// default agents appear in My agents without needing a manual Library install.
// Tracked in autoSeededTemplateIds so deleting one keeps it deleted.
const EXISTING_ACCOUNT_AUTO_SEED_TEMPLATE_IDS = new Set([
    'tpl-trope-guard-companion',
]);

// Internal bundled templates stay available for migrations/settings even when
// their agent card is hidden from the In-Chat Agents management UI.
const INTERNAL_BUNDLED_TEMPLATE_IDS = new Set([
    'tpl-pathfinder',
]);

const HIDDEN_TEMPLATE_BROWSER_IDS = new Set([
    'tpl-pathfinder',
]);

/** Whether the agent list is in multi-select mode. */
let selectModeActive = false;
/** Set of agent IDs currently selected in select mode. */
const selectedAgentIds = new Set();
let suppressCardClickUntil = 0;
let fixTrackersRunning = false;
const rerunAgentsRunning = new Set();
let agentSetupOperationBusy = false;
let selectedAgentSetupId = '';
let agentSetupListReady = false;
let agentLibraryReady = false;
let agentLibraryLoading = true;
let applyingAgentSetup = false;

const REMOVED_BUNDLED_TEMPLATE_IDS = new Set([
    'tpl-anti-slop-regex',
    'tpl-director-core',
    'tpl-nsfw-mode',
    'tpl-prose-polisher',
    'tpl-grounded-prose-polisher',
    'tpl-npc-motivator',
    'tpl-unscheduled-phenomena',
]);

const REMOVED_BUNDLED_GROUP_IDS = new Set([
    'grp-pura-director',
]);

const CHATROOM_TEMPLATE_ID = 'tpl-chatroom-companion';
const MESSAGE_INBOX_TEMPLATE_ID = 'tpl-message-inbox-companion';
const POSITION_TRACKER_TEMPLATE_ID = 'tpl-position-tracker-companion';
const CLOTHING_TRACKER_TEMPLATE_ID = 'tpl-clothing-tracker-companion';
const VISUAL_MAP_TEMPLATE_ID = 'tpl-visual-map-companion';
const VITALS_TEMPLATE_ID = 'tpl-vitals-companion';
const DICE_ROLLER_TEMPLATE_ID = 'tpl-dice-roller-companion';
const DIRECTORS_COMMENTARY_TEMPLATE_ID = 'tpl-directors-commentary-companion';
const PLOT_COMPASS_TEMPLATE_ID = 'tpl-plot-compass-companion';
const TROPE_GUARD_TEMPLATE_ID = 'tpl-trope-guard-companion';
const LEVEL_UP_COMPANION_TEMPLATE_ID = 'tpl-level-up-companion';
const USER_BASED_STATS_TEMPLATE_ID = 'tpl-user-based-stats-generator';
const CHATROOM_EXTRA_CHARACTER_LIMIT = 12;
const CHATROOM_EXTRA_CHARACTER_AVATAR_MAX_CHARS = 256;
const DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE = 'custom';
const DIRECTOR_COMMENTARY_CUSTOM_VOICES_MAX_CHARS = 6000;
const DIRECTOR_COMMENTARY_CUSTOM_VOICE_NAME_MAX_CHARS = 80;
const DIRECTOR_COMMENTARY_CUSTOM_VOICE_PROMPT_MAX_CHARS = 2000;
const LEVEL_UP_STATS_CONTEXT_LINKS_VERSION = 2;
const DIRECTOR_COMMENTARY_VOICE_VALUES = Object.freeze([
    'active',
    'conspiratorial-absurdity',
    'bureaucratic-irony',
    'cosmic-playbook',
    'beige-undercurrents',
    'gossipy-voyeurism',
    'cruel-realism',
    'solemn-witness',
    'grand-satirical-stage',
    'randomised',
    DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE,
]);
const BUNDLED_REGEX_POST_DEFAULT_EXCLUDED_TEMPLATE_IDS = new Set([
    CHATROOM_TEMPLATE_ID,
    MESSAGE_INBOX_TEMPLATE_ID,
    MEMORY_SHARD_TEMPLATE_ID,
    POSITION_TRACKER_TEMPLATE_ID,
    CLOTHING_TRACKER_TEMPLATE_ID,
    VISUAL_MAP_TEMPLATE_ID,
    VITALS_TEMPLATE_ID,
    DICE_ROLLER_TEMPLATE_ID,
    PLOT_COMPASS_TEMPLATE_ID,
    TROPE_GUARD_TEMPLATE_ID,
]);
const BUNDLED_PROMPT_TRANSFORM_IMPERSONATE_TEMPLATE_IDS = new Set([
    'tpl-prose-polisher',
]);
const CYOA_CHOICES_TEMPLATE_ID = 'tpl-cyoa-choices';
const CYOA_CHOICES_EMPTY_ROW_CLEANUP_SCRIPT_ID = '9fa2958c-215f-4fef-9a3e-804c0846f4fb';

function normalizeChatroomExtraCharacterAvatars(value = []) {
    const rawValues = Array.isArray(value)
        ? value
        : String(value ?? '').split(/[\n,]/);
    const seenAvatars = new Set();
    const avatars = [];

    for (const rawValue of rawValues) {
        const avatar = String(rawValue ?? '').trim().slice(0, CHATROOM_EXTRA_CHARACTER_AVATAR_MAX_CHARS);
        const key = avatar.toLowerCase();
        if (!avatar || seenAvatars.has(key)) continue;

        seenAvatars.add(key);
        avatars.push(avatar);
        if (avatars.length >= CHATROOM_EXTRA_CHARACTER_LIMIT) break;
    }

    return avatars;
}

function getActiveChatroomCharacterAvatars(context = getContext()) {
    const activeAvatars = new Set();
    const characters = Array.isArray(context?.characters) ? context.characters : [];

    if (context?.groupId) {
        const activeGroup = Array.isArray(context?.groups)
            ? context.groups.find(group => String(group?.id ?? '') === String(context.groupId ?? ''))
            : null;
        const members = Array.isArray(activeGroup?.members) ? activeGroup.members : [];
        for (const avatar of members) {
            const value = String(avatar ?? '').trim();
            if (value) activeAvatars.add(value.toLowerCase());
        }
        return activeAvatars;
    }

    const characterIndex = Number(context?.characterId);
    if (Number.isInteger(characterIndex) && characters[characterIndex]?.avatar) {
        activeAvatars.add(String(characters[characterIndex].avatar).trim().toLowerCase());
    }

    return activeAvatars;
}

function getChatroomCharacterOptionLabel(character = {}, index = 0) {
    const name = String(character?.name || character?.data?.name || '').trim();
    const avatar = String(character?.avatar ?? '').trim();
    const fallbackName = avatar.replace(/\.[^.]+$/, '') || `Character ${index + 1}`;

    return name && avatar ? `${name} (${avatar})` : (name || fallbackName);
}

function getChatroomSelectableCharacters() {
    const context = getContext();
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const activeAvatars = getActiveChatroomCharacterAvatars(context);
    const seenAvatars = new Set();

    return characters
        .map((character, index) => {
            const avatar = String(character?.avatar ?? '').trim();
            const key = avatar.toLowerCase();
            if (!avatar || activeAvatars.has(key) || seenAvatars.has(key)) return null;

            seenAvatars.add(key);
            return {
                avatar,
                label: getChatroomCharacterOptionLabel(character, index),
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.label.localeCompare(b.label));
}

function getCompanionAgentOptionLabel(agent) {
    const name = String(agent?.name ?? '').trim() || agent?.id || 'Companion';
    return t`${name} (Order ${getAgentOrderValue(agent)})`;
}

function getCompanionBatchOptionsForAgent(agent) {
    if (!isCompanionAgent(agent)) return [];

    return getAgents()
        .filter(candidate => candidate.id !== agent.id)
        .filter(candidate => isCompanionAgent(candidate))
        .filter(candidate => isAgentEnabledForCurrentScope(candidate))
        .map(candidate => ({
            id: candidate.id,
            referenceIds: getCompanionReferenceIds(candidate),
            label: getCompanionAgentOptionLabel(candidate),
            chosenName: !isBundledAgentName(candidate),
        }))
        .sort((left, right) => left.label.localeCompare(right.label));
}

function getCompanionDependencyOptionsForAgent(agent) {
    if (!isCompanionAgent(agent)) return [];

    return getAgents()
        .filter(candidate => candidate.id !== agent.id)
        .filter(candidate => isCompanionAgent(candidate))
        .map(candidate => ({
            id: candidate.id,
            referenceIds: getCompanionReferenceIds(candidate),
            label: getCompanionAgentOptionLabel(candidate),
            chosenName: !isBundledAgentName(candidate),
        }))
        .sort((left, right) => left.label.localeCompare(right.label));
}

function getCompanionContextRecipientOptionsForAgent(agent) {
    return getCompanionDependencyOptionsForAgent(agent);
}

function getCompanionOutputTargetOptionsForAgent(agent) {
    return getAgents()
        .filter(candidate => candidate.id !== agent?.id)
        .filter(candidate => isCompanionAgent(candidate))
        .map(candidate => ({
            id: candidate.id,
            referenceIds: getCompanionReferenceIds(candidate),
            label: getCompanionAgentOptionLabel(candidate),
            chosenName: !isBundledAgentName(candidate),
        }))
        .sort((left, right) => left.label.localeCompare(right.label));
}

function normalizeDirectorCommentaryVoice(value = '') {
    const normalized = String(value ?? '').trim().toLowerCase();
    return DIRECTOR_COMMENTARY_VOICE_VALUES.includes(normalized) ? normalized : 'active';
}

function normalizeDirectorCustomVoices(value = '') {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICES_MAX_CHARS);
}

function normalizeDirectorCustomVoiceName(value = '') {
    return String(value ?? '').trim().slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICE_NAME_MAX_CHARS);
}

function parseDirectorCustomVoices(value = '') {
    const seenNames = new Set();
    return normalizeDirectorCustomVoices(value)
        .split('\n')
        .map(line => {
            const separatorIndex = line.indexOf(':');
            if (separatorIndex <= 0) return null;

            const name = normalizeDirectorCustomVoiceName(line.slice(0, separatorIndex));
            const prompt = line.slice(separatorIndex + 1).trim().slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICE_PROMPT_MAX_CHARS);
            const normalizedName = name.toLowerCase();

            if (!name || !prompt || seenNames.has(normalizedName)) return null;
            seenNames.add(normalizedName);
            return { name, prompt };
        })
        .filter(Boolean);
}

function getDirectorCustomVoicesSetting(settings = {}) {
    const customVoices = normalizeDirectorCustomVoices(settings?.directorCommentaryCustomVoices);
    if (customVoices) return customVoices;

    const legacyCustomVoice = String(settings?.directorCommentaryCustomVoice ?? '').trim();
    return legacyCustomVoice ? normalizeDirectorCustomVoices(`Custom: ${legacyCustomVoice}`) : '';
}

const REGEX_PLACEMENT_LABELS = {
    [AGENT_REGEX_PLACEMENT.AI_OUTPUT]: 'AI Output',
    [AGENT_REGEX_PLACEMENT.USER_INPUT]: 'User Input',
    [AGENT_REGEX_PLACEMENT.SLASH_COMMAND]: 'Slash Command',
    [AGENT_REGEX_PLACEMENT.WORLD_INFO]: 'World Info',
    [AGENT_REGEX_PLACEMENT.REASONING]: 'Reasoning',
};

const AGENT_PHASE_LABELS = {
    pre: 'Before reply',
    post: 'After reply',
    both: 'Before and after',
};
const DEFAULT_PRE_PROCESS = {
    mode: 'inject',
    interceptTiming: 'pre-generation',
    applyMode: 'replace',
    wrapPosition: 'after',
    wrapPrefix: '',
    wrapSuffix: '',
    patchStartTag: '<context_patch>',
    patchEndTag: '</context_patch>',
    maxTokens: DEFAULT_AGENT_MAX_TOKENS,
};

function getTemplateAssetUrl(filename) {
    return `/scripts/extensions/${MODULE_NAME}/templates/${filename}?v=${encodeURIComponent(CLIENT_VERSION || 'dev')}`;
}

/** Set only once every legacy kit was written to the server; until then the legacy copy is the sole source. */
let legacyGroupsRetired = false;

function persistExtensionState() {
    extension_settings.inChatAgents = {
        ...(extension_settings.inChatAgents ?? {}),
        globalSettings: structuredClone(getGlobalSettings()),
        autoSeededTemplateIds: [...autoSeededTemplateIds],
    };
    if (legacyGroupsRetired) {
        delete extension_settings.inChatAgents.groups;
    }
    saveSettingsDebounced();
}

function restoreAutoSeededTemplateIds(savedState) {
    const rawIds = Array.isArray(savedState?.autoSeededTemplateIds) ? savedState.autoSeededTemplateIds : [];
    const normalizedIds = rawIds.map(id => String(id ?? '').trim()).filter(Boolean);
    const retainedIds = normalizedIds.filter(id => !REMOVED_BUNDLED_TEMPLATE_IDS.has(id));
    autoSeededTemplateIds = new Set(retainedIds);
    return retainedIds.length !== normalizedIds.length;
}

function stopEvent(event) {
    event.preventDefault();
    event.stopPropagation();
}

function getLastAssistantMessageIndex() {
    return chat.findLastIndex(message => message && !message.is_user && !message.is_system);
}

function getManualAgentRunMessageIndices(rangeText, lastAssistantIndex) {
    const range = String(rangeText ?? '').trim();
    if (!range) {
        return lastAssistantIndex >= 0 ? [lastAssistantIndex] : [];
    }

    const indexes = new Set();
    for (const section of range.split(',')) {
        const match = section.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!match) {
            return null;
        }

        const start = Number(match[1]);
        const end = Number(match[2] ?? match[1]);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
            return null;
        }

        for (let index = Math.max(0, start); index <= Math.min(chat.length - 1, end); index++) {
            const message = chat[index];
            if (message && !message.is_user && !message.is_system) {
                indexes.add(index);
            }
        }
    }

    return [...indexes].sort((a, b) => a - b);
}

/**
 * Shows a picker for the manual "Apply to…" action listing what exists right now:
 * the last assistant reply, the composer text box, and the finished companion notes
 * on that reply. Returns runAgentOnTarget-compatible targets, or null on cancel.
 */
async function pickManualAgentRunTargets(agent) {
    const lastAssistantIndex = getLastAssistantMessageIndex();
    const composer = document.getElementById('send_textarea');
    const composerValue = composer?.value;
    const composerText = String(composerValue ?? '').trim();
    const scope = {};
    const scopeState = captureMessageTargetState(scope);
    const messageTargets = chat.map((message, index) => ({ message, state: captureMessageTargetState(message, index) }));
    const noteTargets = new Map();
    const options = [];

    if (lastAssistantIndex >= 0) {
        const replyName = String(chat[lastAssistantIndex]?.name ?? '').trim();
        options.push({
            value: 'message',
            label: replyName ? t`Last assistant reply #${lastAssistantIndex} (${replyName})` : t`Last assistant reply #${lastAssistantIndex}`,
        });

        for (const [companionAgentId, result] of Object.entries(getCompanionResults(chat[lastAssistantIndex]))) {
            if (result?.status !== 'done' || !String(result?.content ?? '').trim()) continue;
            noteTargets.set(companionAgentId, captureCompanionResultTarget(lastAssistantIndex, companionAgentId));

            const companionLabel = String(result?.agentName ?? '').trim()
                || getAgentById(companionAgentId)?.name
                || companionAgentId;
            options.push({
                value: `companion:${companionAgentId}`,
                label: `Companion note: ${companionLabel}`,
            });
        }
    }

    if (composerText) {
        options.push({ value: 'composer', label: 'Composer text box (current input)' });
    }

    if (options.length === 0) {
        toastr.warning('No targets yet: there is no assistant reply and the message box is empty.');
        return null;
    }

    const picker = $(`
        <div class="ica--run-target-picker">
            <h4>Apply "${escapeHtml(agent.name)}" to…</h4>
        </div>
    `);

    options.forEach((option, index) => {
        picker.append($(`
            <label class="checkbox_label">
                <input type="checkbox" name="ica--run-target" value="${escapeHtml(option.value)}" ${index === 0 ? 'checked' : ''} />
                <span>${escapeHtml(option.label)}</span>
            </label>
        `));
        if (option.value === 'message') {
            picker.append($(`
                <label class="ica--run-target-range">
                    <span>Messages</span>
                    <input type="text" id="ica--run-target-message-range" class="text_pole" placeholder="0-5, 8" inputmode="text" />
                </label>
            `));
        }
    });

    const popupResult = await new Popup(picker, POPUP_TYPE.CONFIRM, '', { okButton: 'Apply', cancelButton: 'Cancel' }).show();
    if (popupResult !== POPUP_RESULT.AFFIRMATIVE) {
        return null;
    }
    // The picker described a specific chat state; a chat switch or a new reply while it was
    // open would make the listed numbers point at different messages.
    if (!isMessageTargetCurrent(scope, scopeState)) {
        toastr.warning('The chat changed while the picker was open. Please choose the targets again.');
        return null;
    }

    const selected = picker.find('input[name="ica--run-target"]:checked').map((_, input) => String(input.value)).get();
    if (selected.length === 0) {
        toastr.warning('Select at least one target.');
        return null;
    }

    const messageIndices = selected.includes('message')
        ? getManualAgentRunMessageIndices(picker.find('#ica--run-target-message-range').val(), lastAssistantIndex)
        : [];
    if (messageIndices === null || (selected.includes('message') && messageIndices.length === 0)) {
        toastr.warning('Select at least one target.');
        return null;
    }

    const targets = selected.flatMap(value => {
        if (value === 'composer') {
            const target = { kind: 'composer', state: scopeState, composer, composerText: composerValue };
            target.isCurrent = () => isMessageTargetCurrent(scope, scopeState) && document.getElementById('send_textarea') === composer && composer?.value === target.composerText;
            target.acceptWrite = () => { target.composerText = composer.value; };
            return [target];
        }

        if (value.startsWith('companion:')) {
            const companionAgentId = value.slice('companion:'.length);
            return [{
                kind: 'companion',
                messageIndex: lastAssistantIndex,
                companionAgentId,
                ...messageTargets[lastAssistantIndex],
                isCurrent: () => noteTargets.get(companionAgentId)?.() ?? false,
                acceptWrite: () => noteTargets.set(companionAgentId, captureCompanionResultTarget(lastAssistantIndex, companionAgentId)),
            }];
        }

        if (value === 'message') {
            return messageIndices.map(messageIndex => {
                const captured = messageTargets[messageIndex];
                return { kind: 'message', messageIndex, ...captured,
                    isCurrent: () => Boolean(captured) && isMessageTargetCurrent(captured.message, captured.state, messageIndex) };
            });
        }

        return [];
    });
    if (targets.some(target => !target.isCurrent())) {
        toastr.warning('A selected message or note changed while the picker was open. Please choose the targets again.');
        return null;
    }
    const queueNotice = { shown: false };
    for (const target of targets) target.queueNotice = queueNotice;
    return targets;
}

function hasTrackerFixAgents() {
    return getAgents().some(isTrackerFixAgent);
}

function hasRunnableInlineTrackerAgents() {
    if (!areAgentsGloballyEnabled()) return false;
    return getEnabledAgents().some(agent => !isCompanionAgent(agent) && isTrackerFixAgent(agent));
}

function hasRunnableCompanionTrackerAgents() {
    if (!areAgentsGloballyEnabled()) return false;
    return getEnabledAgents().some(agent => isCompanionAgent(agent) && isTrackerFixAgent(agent));
}

function hasAnyFixableAgents() {
    return hasRunnableInlineTrackerAgents() || hasRunnableCompanionTrackerAgents();
}

function getFixTrackersUnavailableMessage() {
    if (!areAgentsGloballyEnabled()) {
        return 'In-Chat Agents are disabled.';
    }
    if (!hasTrackerFixAgents()) {
        return 'No tracker or connected companion agents are installed. Add one from the Library first.';
    }
    if (!hasAnyFixableAgents()) {
        const scope = getAgentChatScopeLabel() === 'Group chats' ? t`group chats` : t`individual chats`;
        return t`No tracker or connected companion agents are enabled for ${scope}.`;
    }
    return '';
}

function showFixTrackersUnavailableToast() {
    const message = getFixTrackersUnavailableMessage();
    if (!message) return false;

    if (!areAgentsGloballyEnabled()) {
        toastr.warning(message);
    } else {
        toastr.info(message);
    }

    return true;
}

function updateCancelGenerationButton() {
    $('#ica--cancelGeneration').toggle(isAgentGenerationActive());
}

// A server reply running its Companions shares this stop; the stop function comes from the page's job controls.
let backgroundReplyStop = null;

function ensureComposerCancelButton() {
    if (document.getElementById('ica--cancel-agents')) {
        return;
    }
    const rightForm = document.getElementById('rightSendForm');
    if (!(rightForm instanceof HTMLElement)) {
        return;
    }
    const button = document.createElement('button');
    button.id = 'ica--cancel-agents';
    button.type = 'button';
    button.className = 'menu_button menu_button_icon caution';
    button.title = 'Cancel running agents';
    button.setAttribute('aria-label', 'Cancel running agents');
    button.hidden = true;
    button.innerHTML = '<i class="fa-solid fa-circle-stop" aria-hidden="true"></i>';
    button.addEventListener('click', () => {
        if (isAgentGenerationActive()) {
            cancelAgentGeneration();
            refreshGenerationUi();
            return;
        }
        backgroundReplyStop?.();
    });
    rightForm.prepend(button);
}

function updateAgentGenerationSendControls(active = isAgentGenerationActive(), { generationStarting = false } = {}) {
    ensureComposerCancelButton();
    const cancelButton = document.getElementById('ica--cancel-agents');
    if (cancelButton instanceof HTMLElement) {
        cancelButton.hidden = !active && !backgroundReplyStop;
    }
    if (active) {
        // Agent passes run in the background: keep the composer usable so the next message can
        // be sent while they finish, with the dedicated cancel button one tap away.
        return;
    }

    // A starting reply (or the dry run measuring its prompt) can fire before is_send_press is set.
    // Restoring Send then hides Stop, which ends the reply early and drops its ephemeral injections.
    if (!generationStarting && !is_send_press && !is_group_generating) {
        activateSendButtons();
    }
}

function refreshGenerationUi(active = isAgentGenerationActive(), options = {}) {
    if (active) lastManualRunFeedback = null;
    updateCancelGenerationButton();
    updateAgentGenerationSendControls(active, options);
    updateAgentTokenCounter();
    updateAgentOverview();
}

function updateGlobalAgentToggle() {
    const enabled = getGlobalSettings().enabled !== false;
    const button = $('#ica--globalEnabled');
    button.toggleClass('active', enabled);
    button.attr('aria-pressed', String(enabled));
    button.attr('title', enabled
        ? t`Pause future runs. Use Stop agent to cancel an active run.`
        : t`Agents are disabled. Click to re-enable In-Chat Agents.`);
    button.find('span').text(enabled ? t`Agents On` : t`Agents Off`);
    updateAgentOverview();
}

function toggleGlobalAgents() {
    const enabled = getGlobalSettings().enabled === false;
    setGlobalSettings({ enabled });
    if (!enabled) cancelPathfinderSummary();
    persistExtensionState();
    updateGlobalAgentToggle();
    syncToolAgentRegistrations();
    updateFixTrackersButtonVisibility();
    updateRerunAgentsButtonVisibility();
    updateCompanionButtonVisibility();
    refreshCompanionPanel();
    refreshCompanionCards();
    if (enabled && !areAgentsGloballyEnabled()) {
        toastr.warning('Agents are switched on, but the saved setup or library needs recovery. Check Saved setups.');
    } else {
        toastr.info(enabled ? 'In-Chat Agents enabled.' : 'In-Chat Agents disabled.');
    }
    // Kept inline so the workspace test can run this function on its own.
    if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('neconyan:agents-changed'));
    }
}

function populateSeparateRecentChatsToggle() {
    $('#ica--separateRecentChats').prop('checked', Boolean(getGlobalSettings().separateRecentChats));
}

function sortAgentsByOrder(agentList = []) {
    return [...agentList].sort((a, b) => Number(a?.injection?.order ?? 0) - Number(b?.injection?.order ?? 0));
}

async function toggleAgentEnabled(agent) {
    const enabled = !isAgentEnabledForCurrentScope(getAgentById(agent.id));
    await saveAgentEnabledState([agent.id], enabled);
    if (isPathfinderAgent(agent) && !enabled) cancelPathfinderSummary();
    refreshRegexSnapshotsForAgent(agent.id);
    persistExtensionState();
    syncToolAgentRegistrations();
    renderAgentList();
    refreshCompanionPanel();
    refreshCompanionCards();
    updateCompanionButtonVisibility();
    notifyTaroGuide();
}

async function toggleAgentFavorite(agent) {
    await saveAgent(agent.id, { update: draft => draft ? { ...draft, favorite: !draft.favorite } : null });
    renderAgentList();
}

const TRACKER_COMPANION_AUTO_LOOP_VERSION = 4;

async function migrateTrackerCompanionsToAutoLoop() {
    const settings = getGlobalSettings();
    const appliedVersion = Number(settings.trackerCompanionAutoLoopVersion ?? (settings.trackerCompanionAutoLoopApplied ? 1 : 0)) || 0;
    if (appliedVersion >= TRACKER_COMPANION_AUTO_LOOP_VERSION) {
        return 0;
    }

    let migrated = 0;
    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const contextChanged = applyCompanionContextAccessDefaults(agent);
        const displayChanged = applyCompanionPanelDisplayDefault(agent);
        const loopChanged = applyTrackerCompanionAutoLoopDefaults(agent);
        if (contextChanged || displayChanged || loopChanged) {
            await saveAgent(agent);
            migrated++;
        }
    }

    setGlobalSettings({
        trackerCompanionAutoLoopApplied: true,
        trackerCompanionAutoLoopVersion: TRACKER_COMPANION_AUTO_LOOP_VERSION,
    });
    persistExtensionState();
    return migrated;
}

function getLevelUpStatsContextRecipientTemplateId(agent) {
    const templateId = String(agent?.sourceTemplateId || agent?.id || '').trim();
    if (templateId === LEVEL_UP_COMPANION_TEMPLATE_ID) {
        return USER_BASED_STATS_TEMPLATE_ID;
    }

    if (templateId === USER_BASED_STATS_TEMPLATE_ID) {
        return LEVEL_UP_COMPANION_TEMPLATE_ID;
    }

    return '';
}

function applyLevelUpStatsContextLinkDefault(agent) {
    const recipientTemplateId = getLevelUpStatsContextRecipientTemplateId(agent);
    if (!recipientTemplateId || !isCompanionAgent(agent)) {
        return false;
    }

    const companion = getCompanionConfig(agent);
    const recipientIds = normalizeStringIdList(companion.contextRecipientAgentIds);
    const dependencyIds = normalizeStringIdList(companion.dependencies);
    const templateId = String(agent?.sourceTemplateId || agent?.id || '').trim();
    const recipientKey = recipientTemplateId.toLowerCase();
    let changed = false;

    if (!recipientIds.some(id => id.toLowerCase() === recipientKey)) {
        recipientIds.push(recipientTemplateId);
        changed = true;
    }

    if (!companion.sendContextToCompanions) {
        companion.sendContextToCompanions = true;
        changed = true;
    }

    if (templateId === USER_BASED_STATS_TEMPLATE_ID) {
        const dependencyKey = LEVEL_UP_COMPANION_TEMPLATE_ID.toLowerCase();
        if (!dependencyIds.some(id => id.toLowerCase() === dependencyKey)) {
            dependencyIds.push(LEVEL_UP_COMPANION_TEMPLATE_ID);
            changed = true;
        }

        if (!companion.waitForDependencies) {
            companion.waitForDependencies = true;
            changed = true;
        }
    }

    if (!changed) {
        return false;
    }

    agent.companion = {
        ...(agent.companion || {}),
        ...companion,
        sendContextToCompanions: true,
        contextRecipientAgentIds: recipientIds,
        dependencies: dependencyIds,
        waitForDependencies: templateId === USER_BASED_STATS_TEMPLATE_ID ? true : companion.waitForDependencies,
    };
    return true;
}

async function migrateLevelUpStatsContextLinks() {
    const settings = getGlobalSettings();
    const appliedVersion = Number(settings.levelUpStatsContextLinksVersion ?? 0) || 0;
    if (appliedVersion >= LEVEL_UP_STATS_CONTEXT_LINKS_VERSION) {
        return 0;
    }

    let migrated = 0;
    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        if (!agent.phaseLocked && agent.companion?.sendContextToCompanions !== false && applyLevelUpStatsContextLinkDefault(agent)) {
            await saveAgent(agent);
            migrated++;
        }
    }

    setGlobalSettings({
        levelUpStatsContextLinksVersion: LEVEL_UP_STATS_CONTEXT_LINKS_VERSION,
    });
    persistExtensionState();
    return migrated;
}

const KEPT_NOTES_PLACEMENT_DEFAULTS_VERSION = 1;

/**
 * Gives installed bundled agents their template's 'Where history notes go' choice once.
 * The setting is new, so a bundled agent still on 'latest' has never had it chosen;
 * custom agents have no source template and keep 'latest', which matches the old behaviour.
 */
async function migrateKeptNotesPlacementDefaults() {
    const settings = getGlobalSettings();
    if ((Number(settings.keptNotesPlacementDefaultsVersion ?? 0) || 0) >= KEPT_NOTES_PLACEMENT_DEFAULTS_VERSION) {
        return 0;
    }

    let migrated = 0;
    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const placement = findSourceTemplateForAgent(agent)?.companion?.chatHistoryPlacement;
        if (!agent.companion || !placement || placement === 'latest' || agent.companion.chatHistoryPlacement !== 'latest') continue;
        agent.companion.chatHistoryPlacement = placement;
        await saveAgent(agent);
        migrated++;
    }

    setGlobalSettings({ keptNotesPlacementDefaultsVersion: KEPT_NOTES_PLACEMENT_DEFAULTS_VERSION });
    persistExtensionState();
    return migrated;
}

async function applyAgentExecutionConversion(agent, targetExecution) {
    const movesToCustom = targetExecution === 'inline' && agent.category === 'companion';
    const saved = await saveAgent(agent.id, { update: draft => {
        if (!draft || !convertAgentExecution(draft, targetExecution)) return null;
        lockBundledAgentCustomization(draft);
        return draft;
    } });
    if (!saved) return false;
    agent = saved;
    refreshRegexSnapshotsForAgent(agent.id);
    syncToolAgentRegistrations();
    renderAgentList();
    let message;
    if (targetExecution === 'companion') {
        message = getCompanionConfig(agent).displayMode === 'panel'
            ? t`"${agent.name}" converted to companion: its state now appears in the Companion panel.`
            : t`"${agent.name}" converted to companion: it now runs as a note card under assistant replies.`;
    } else {
        message = movesToCustom
            ? t`"${agent.name}" now runs inline again (moved to the Custom category).`
            : t`"${agent.name}" now runs inline again.`;
    }
    toastr.success(message);
    return true;
}

function findTemplateById(templateId) {
    return templates.find(template => template.id === templateId);
}

function findTemplateForAgent(agent) {
    return findTemplateForAgentSnapshot(agent, templates);
}

function findSourceTemplateForAgent(agent) {
    const sourceTemplateId = String(agent?.sourceTemplateId ?? '').trim();
    return sourceTemplateId ? findTemplateById(sourceTemplateId) : null;
}

function getAgentOrderValue(agent) {
    const order = Number(agent?.injection?.order ?? 0);
    return Number.isFinite(order) ? order : 0;
}

function getAgentVersionValue(agent) {
    const version = Number(agent?.version ?? 1);
    return Number.isFinite(version) ? version : 1;
}

function getTemplateVersionValue(template) {
    const version = Number(template?.version ?? 1);
    return Number.isFinite(version) ? version : 1;
}

function hasTemplateUpdate(agent) {
    const sourceTemplate = findSourceTemplateForAgent(agent);
    return Boolean(sourceTemplate && getTemplateVersionValue(sourceTemplate) > getAgentVersionValue(agent));
}

function getAgentsWithTemplateUpdates() {
    return getAgents().filter(hasTemplateUpdate);
}

function buildAgentVersionPill(agent) {
    const agentVersion = getAgentVersionValue(agent);

    if (hasTemplateUpdate(agent)) {
        const templateVersion = getTemplateVersionValue(findSourceTemplateForAgent(agent));
        const title = translate('A newer version of this agent is available. Click to update it.');
        const caption = formatLocaleSlots(translate('Update v${0} → v${1}', 'scoped.ica.version_update'), agentVersion, templateVersion);
        return `<button type="button" class="ica--card-pill ica--card-pill--version ica--card-pill--version-update" data-i18n-ignore title="${escapeHtml(title)}">${escapeHtml(caption)}</button>`;
    }

    return '';
}

function getBundledRegexScriptsForTemplate(templateId) {
    const bundledScripts = templateRegexBundles[String(templateId ?? '').trim()];
    return Array.isArray(bundledScripts)
        ? bundledScripts.map(script => normalizeRegexScript(script ?? {}))
        : [];
}

function shouldUseTrackerPromptPassDefaults(template) {
    return String(template?.category ?? '') === 'tracker';
}

function applyBundledTrackerPromptPass(template) {
    if (!shouldUseTrackerPromptPassDefaults(template)) {
        return template;
    }

    const postProcess = template?.postProcess && typeof template.postProcess === 'object'
        ? template.postProcess
        : {};

    return {
        ...template,
        phase: 'pre',
        postProcess: {
            ...postProcess,
            promptTransformEnabled: false,
            promptTransformShowNotifications: Object.hasOwn(postProcess, 'promptTransformShowNotifications')
                ? Boolean(postProcess.promptTransformShowNotifications)
                : true,
            promptTransformMode: 'append',
            promptTransformMaxTokens: Number.isFinite(Number(postProcess.promptTransformMaxTokens))
                ? Number(postProcess.promptTransformMaxTokens)
                : DEFAULT_AGENT_MAX_TOKENS,
        },
    };
}

function isBundledRegexPostDefaultTemplate(template, bundledScripts = null) {
    const templateId = String(template?.id ?? '').trim();
    if (!template
        || shouldUseTrackerPromptPassDefaults(template)
        || BUNDLED_REGEX_POST_DEFAULT_EXCLUDED_TEMPLATE_IDS.has(templateId)) {
        return false;
    }

    const resolvedScripts = Array.isArray(bundledScripts)
        ? bundledScripts
        : (Array.isArray(template?.regexScripts) ? template.regexScripts : getBundledRegexScriptsForTemplate(templateId));

    return Array.isArray(resolvedScripts) && resolvedScripts.length > 0;
}

function getBundledRegexPromptTransformMode(template) {
    return shouldUseTrackerPromptPassDefaults(template) ? 'append' : 'rewrite';
}

function applyBundledRegexPostDefaults(template, bundledScripts = null) {
    if (!isBundledRegexPostDefaultTemplate(template, bundledScripts)) {
        return template;
    }

    const postProcess = template?.postProcess && typeof template.postProcess === 'object'
        ? template.postProcess
        : {};
    const hasPrompt = Boolean(String(template?.prompt ?? '').trim());

    return {
        ...template,
        phase: 'post',
        postProcess: {
            ...postProcess,
            promptTransformEnabled: hasPrompt ? true : Boolean(postProcess.promptTransformEnabled),
            promptTransformShowNotifications: Object.hasOwn(postProcess, 'promptTransformShowNotifications')
                ? Boolean(postProcess.promptTransformShowNotifications)
                : true,
            promptTransformMode: hasPrompt
                ? getBundledRegexPromptTransformMode(template)
                : (postProcess.promptTransformMode === 'append' ? 'append' : 'rewrite'),
            promptTransformMaxTokens: Number.isFinite(Number(postProcess.promptTransformMaxTokens))
                ? Number(postProcess.promptTransformMaxTokens)
                : DEFAULT_AGENT_MAX_TOKENS,
        },
    };
}

function mergeTemplateDefaults(template) {
    const normalizedTemplate = {
        ...template,
        category: normalizeAgentCategory(template?.category, template?.id, template?.name),
    };
    const templateWithPromptPass = applyBundledTrackerPromptPass(normalizedTemplate);
    const bundledScripts = getBundledRegexScriptsForTemplate(templateWithPromptPass?.id);
    const templateWithRegexPostDefaults = applyBundledRegexPostDefaults(templateWithPromptPass, bundledScripts);
    if (bundledScripts.length === 0) {
        return {
            ...templateWithRegexPostDefaults,
            regexScripts: getAgentRegexScripts(templateWithRegexPostDefaults),
        };
    }

    return {
        ...templateWithRegexPostDefaults,
        regexScripts: bundledScripts,
    };
}

function getDefaultBundledTemplates() {
    return templates.filter(template => {
        const templateId = String(template?.id ?? '').trim();
        return DEFAULT_BUNDLED_TEMPLATE_IDS.has(templateId)
            || EXISTING_ACCOUNT_AUTO_SEED_TEMPLATE_IDS.has(templateId)
            || INTERNAL_BUNDLED_TEMPLATE_IDS.has(templateId);
    });
}

function getVisibleTemplateBrowserTemplates() {
    return templates.filter(template => !HIDDEN_TEMPLATE_BROWSER_IDS.has(String(template?.id ?? '').trim()));
}

function getVisibleInChatAgents(agentList = getAgents()) {
    return agentList.filter(agent => !isPathfinderAgent(agent));
}

function getTemplateRegexCount(template) {
    return Array.isArray(template?.regexScripts) ? template.regexScripts.length : 0;
}

function getTemplateBrowserCategoryOrder(templateList = templates) {
    // Neconyan: 'custom' stays in AGENT_CATEGORIES as a fallback for user/saved
    // agents even though no bundled templates ship in that category anymore.
    // Former custom-category templates (HTML Toggle, Friction Mode, NPC Profile
    // Cards, etc.) have been reclassified into content and tracker.
    return Object.keys(AGENT_CATEGORIES)
        .filter(category => templateList.some(template => template.category === category));
}

function getTemplateCategoryLabel(category) {
    return AGENT_CATEGORIES[category]?.label ?? AGENT_CATEGORIES.custom.label;
}

function getTemplateCategoryDescription(category) {
    return AGENT_CATEGORIES[category]?.description ?? '';
}

function getTemplateSubcategoryInfo(subcategory) {
    const normalizedSubcategory = String(subcategory ?? '').trim();
    return normalizedSubcategory ? AGENT_SUBCATEGORIES[normalizedSubcategory] ?? null : null;
}

function getTemplateSubcategoryLabel(template) {
    const subcategoryInfo = getTemplateSubcategoryInfo(template?.subcategory);
    return subcategoryInfo?.label ?? String(template?.subcategory ?? '').trim();
}

function getTemplateSubcategoriesForCategory(category) {
    return Object.entries(AGENT_SUBCATEGORIES)
        .filter(([, subcategory]) => subcategory.category === category);
}

function sortTemplatesByName(templateList = []) {
    return [...templateList].sort((a, b) => String(a?.name ?? '').localeCompare(String(b?.name ?? '')));
}

function getTemplateSearchHaystack(template) {
    const categoryLabel = getTemplateCategoryLabel(template?.category);
    const subcategoryLabel = getTemplateSubcategoryLabel(template);
    const tags = Array.isArray(template?.tags) ? template.tags.join(' ') : '';

    return foldSearchText([
        template?.name,
        template?.description,
        tags,
        template?.category,
        categoryLabel,
        subcategoryLabel,
    ].join(' '));
}

function filterTemplates(templateList = templates, { searchTerm = '', category = '' } = {}) {
    const normalizedSearchTerm = foldSearchText(searchTerm).trim();
    const normalizedCategory = String(category ?? '').trim();

    return templateList.filter(template => {
        if (normalizedCategory && template.category !== normalizedCategory) {
            return false;
        }

        if (!normalizedSearchTerm) {
            return true;
        }

        return getTemplateSearchHaystack(template).includes(normalizedSearchTerm);
    });
}

function describeRegexPlacements(regexScript) {
    return (regexScript.placement || [])
        .map(placement => REGEX_PLACEMENT_LABELS[placement]
            ? translate(REGEX_PLACEMENT_LABELS[placement])
            : formatLocaleSlots(translate('Placement ${0}', 'scoped.ica.regex_placement'), placement))
        .join(', ');
}

function describeRegexScript(regexScript) {
    const mode = regexScript.promptOnly
        ? translate('prompt', 'scoped.ica.regex_prompt')
        : (regexScript.markdownOnly ? translate('markdown', 'scoped.ica.regex_markdown') : translate('raw', 'scoped.ica.regex_raw'));
    const toggles = [
        mode,
        regexScript.runOnEdit ? translate('edit', 'scoped.ica.regex_edit') : null,
        regexScript.disabled ? translate('disabled', 'scoped.ica.regex_disabled') : null,
    ].filter(Boolean).join(' • ');
    const placements = describeRegexPlacements(regexScript) || translate('AI Output');
    return `${placements} • ${toggles}`;
}

function buildRegexTemplateLabel(regexCount) {
    if (regexCount <= 0) {
        return '';
    }

    return formatInterfaceCount('ica_regex', regexCount, { translate, getCurrentLocale });
}

function hasPromptTransform(agent) {
    return Boolean(
        agent?.postProcess?.promptTransformEnabled &&
        ['post', 'both'].includes(String(agent?.phase ?? '')) &&
        String(agent?.prompt ?? '').trim(),
    );
}

function getAgentPreProcess(agent) {
    return {
        ...DEFAULT_PRE_PROCESS,
        ...(agent?.preProcess ?? {}),
    };
}

function isPreGenerationInterceptAgent(agent) {
    return Boolean(
        ['pre', 'both'].includes(String(agent?.phase ?? '')) &&
        getAgentPreProcess(agent).mode === 'intercept',
    );
}

function isPostMainGenerationInterceptAgent(agent) {
    return Boolean(
        isPreGenerationInterceptAgent(agent) &&
        getAgentPreProcess(agent).interceptTiming === 'post-main-generation',
    );
}

function canPreviewPreGenerationPrompt(agent) {
    return Boolean(
        !isPathfinderAgent(agent) &&
        !isCompanionAgent(agent) &&
        ['pre', 'both'].includes(String(agent?.phase ?? '')) &&
        String(agent?.prompt ?? '').trim(),
    );
}

function getPromptTransformLabel(agent) {
    return getPromptTransformMode(agent) === 'append' ? t`adds to reply` : t`rewrites reply`;
}

function getCompanionDisplayLabel(companion) {
    if (companion.displayMode === 'panel') return 'Notes in Companion panel';
    return companion.displayMode === 'hidden' ? 'Notes hidden' : 'Notes under replies';
}

function buildCompanionCardPill(agent) {
    if (!isCompanionAgent(agent)) {
        return '';
    }

    const label = getCompanionDisplayLabel(getCompanionConfig(agent));
    return `<span class="ica--card-pill ica--card-pill--companion"><i class="fa-solid fa-user-astronaut fa-xs"></i> ${escapeHtml(label)}</span>`;
}

// Details that used to sit on the card as labels; Quick settings shows them in one line.
function buildAgentQuickSummary(agent) {
    const companionExecution = isCompanionAgent(agent);
    const parts = [
        translate(getAgentCardPhaseLabel(agent)),
        companionExecution ? translate('Companion note') : translate('Prompt or reply'),
        t`Order ${getAgentOrderValue(agent)}`,
    ];
    if (companionExecution && isCompanionPromptExcluded(agent.id)) parts.push(translate('Nothing is sent to the main chat model'));
    const injectsBeforeReply = agent.phase === 'pre' || agent.phase === 'both';
    if (!companionExecution && injectsBeforeReply && !isPreGenerationInterceptAgent(agent) && agent.injection.position === 1) {
        parts.push(t`depth ${agent.injection.depth}`);
    }
    const regexCount = getAgentRegexScripts(agent).length;
    if (regexCount > 0) parts.push(formatLocaleSlots(regexCount === 1
        ? translate('${0} regex rule', 'scoped.ica.regex_rule_one')
        : translate('${0} regex rules', 'scoped.ica.regex_rule_many'), regexCount));
    parts.push(formatLocaleSlots(translate('Version ${0}', 'scoped.ica.version', { fallbackKey: 'Version ${0}' }), getAgentVersionValue(agent)));
    return parts.join(' · ');
}

function getAgentCardPhaseLabel(agent) {
    if (isCompanionAgent(agent)) {
        return getCompanionConfig(agent).trigger === 'manual' ? 'Manual only' : 'Automatic after reply';
    }

    return AGENT_PHASE_LABELS[agent?.phase] || agent?.phase || '';
}

/** The clean-up field counts the newest note too, while the saved setting counts only the older ones. */
function getCleanupNotesToKeep() {
    return (getGlobalSettings().companionAutoCleanupOlderNotes ?? 3) + 1;
}

function buildCompanionFeedbackPreview(agent, excluded = isCompanionPromptExcluded(agent.id)) {
    if (excluded) return { hasNotes: false, text: translate('Nothing is sent to the main chat model') };
    const companion = getCompanionConfig(agent);
    if (!companion.feedback.enabled) {
        return {
            hasNotes: false,
            text: [
                translate('Send the newest notes is off for this companion.'),
                isPlotCompassAgent(agent) || isTropeGuardAgent(agent) ? translate('This companion sends its guidance even with this off.') : '',
            ].filter(Boolean).join(' '),
        };
    }

    const results = collectRecentCompanionResults(agent.id, {
        beforeMessageIndex: chat.length,
        depth: companion.feedback.depth,
        excludeChatHistory: true,
    });
    const body = results
        .map(result => `Message ${result.messageIndex}:\n${normalizeContentText(result.content)}`)
        .filter(Boolean)
        .join('\n\n');

    if (!body.trim()) {
        return { hasNotes: false, text: translate('There are no separate notes to send. Notes covered by note history are skipped here.') };
    }

    return { hasNotes: true, text: `[${agent.name || 'Companion'} - auxiliary notes]\n${body}` };
}

async function previewCompanionFeedbackPrompt(agent, excluded) {
    const { hasNotes, text } = buildCompanionFeedbackPreview(agent, excluded);
    const previewHtml = $(
        `<div class="ica--prompt-preview">
            ${hasNotes ? '<div class="ica--regex-note">These newest notes go to the main chat model with the next reply.</div>' : ''}
            <pre>${escapeHtml(text)}</pre>
        </div>`,
    );

    await new Popup(previewHtml, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
    }).show();
}

async function previewPreGenerationPrompt(agent, promptOverride = null) {
    const prompt = String(promptOverride ?? agent?.prompt ?? '');
    if (!prompt.trim()) {
        toastr.warning('Enter a prompt before previewing it.');
        return;
    }

    // Previewing must not write variables; only a real run may do that.
    const previewText = withReadOnlyVariables(() => substituteParams(stripStateChangingMacros(prompt), {
        dynamicMacros: buildPromptDynamicMacros('', null, agent, 'normal'),
    }));
    const previewNote = isPreGenerationInterceptAgent(agent)
        ? isPostMainGenerationInterceptAgent(agent)
            ? 'Preview shows the agent instruction after macro substitution. At runtime, after-reply intercept mode also receives the fresh assistant output and can rewrite it before it is shown or saved.'
            : 'Preview shows the agent instruction after macro substitution. At runtime, intercept mode also receives the assembled outgoing context and can rewrite it before the main model sees it.'
        : 'Preview uses the current chat context with no generated assistant message yet. Random macros are evaluated now and may differ when the agent runs.';
    const previewHtml = $(
        `<div class="ica--prompt-preview">
            <div class="ica--regex-note">${escapeHtml(previewNote)}</div>
            <pre>${escapeHtml(previewText || '(empty after macro substitution)')}</pre>
        </div>`,
    );

    await new Popup(previewHtml, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
    }).show();
}

function buildAgentFromTemplate(template) {
    const agent = {
        ...createDefaultAgent(),
        ...structuredClone(mergeTemplateDefaults(template)),
        id: uuidv4(),
        sourceTemplateId: template.id,
        enabled: false,
    };
    delete agent.subcategory;
    return agent;
}

function buildUpdatedAgentFromTemplate(agent, template) {
    return buildLatestBundledAgentSnapshot(agent, mergeTemplateDefaults(template));
}

function buildResetAgentFromTemplate(agent, template) {
    const resetSettings = structuredClone(agent.settings ?? {});
    if (String(template?.id ?? agent?.sourceTemplateId ?? '').trim() === CHATROOM_TEMPLATE_ID) {
        delete resetSettings.chatroomSitePrompts;
    }
    return {
        ...agent,
        ...buildAgentFromTemplate(template),
        id: agent.id,
        enabled: agent.enabled,
        favorite: agent.favorite,
        connectionProfile: agent.connectionProfile,
        modelOverride: agent.modelOverride,
        settings: resetSettings,
        phaseLocked: false,
    };
}

async function updateAgentFromSourceTemplate(agent) {
    const template = findSourceTemplateForAgent(agent);
    if (!template) {
        return;
    }

    const agentVersion = getAgentVersionValue(agent);
    const templateVersion = getTemplateVersionValue(template);
    const result = await new Popup(
        `Update "${escapeHtml(agent.name || template.name)}" from template v${escapeHtml(agentVersion)} to v${escapeHtml(templateVersion)}? Your companion settings, context choices, enabled state, pin, order and profile overrides will be kept.`,
        POPUP_TYPE.CONFIRM,
    ).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        return;
    }

    await saveAgent(agent.id, { update: current => current ? buildUpdatedAgentFromTemplate(current, template) : null });
    renderAgentList();
    notifyTaroGuide();
    toastr.success(`Updated "${template.name}" to v${templateVersion}.`);
}

async function updateAllAgentsFromSourceTemplates() {
    const outdatedAgents = getAgentsWithTemplateUpdates();
    if (outdatedAgents.length === 0) {
        toastr.info('Every bundled agent is already on its latest template.');
        return;
    }

    const names = outdatedAgents
        .map(agent => {
            const template = findSourceTemplateForAgent(agent);
            const editedNote = agent.phaseLocked ? ` <em class="ica--update-all-edited">${escapeHtml(translate('(edited by you)'))}</em>` : '';
            return `<li data-i18n-ignore>${escapeHtml(agent.name || template.name)}: v${escapeHtml(getAgentVersionValue(agent))} &rarr; v${escapeHtml(getTemplateVersionValue(template))}${editedNote}</li>`;
        })
        .join('');
    const editedCount = outdatedAgents.filter(agent => agent.phaseLocked).length;
    const editedWarning = editedCount > 0
        ? `<p class="ica--update-all-warning" data-i18n-ignore>${escapeHtml(editedCount === 1
            ? translate('One of these agents has your own edits. Updating replaces its prompt and settings with the new version.', 'scoped.ica.update_overwrite_one')
            : formatLocaleSlots(translate('${0} of these agents have your own edits. Updating replaces their prompt and settings with the new version.', 'scoped.ica.update_overwrite_many'), formatLocaleNumber(editedCount, getCurrentLocale())))}</p>`
        : '';
    const confirmation = formatInterfaceCount('ica_update_all_confirm', outdatedAgents.length, { translate, getCurrentLocale });
    const result = await new Popup(
        `<span data-i18n-ignore>${escapeHtml(confirmation)}</span>${editedWarning}<ul class="ica--update-all-list">${names}</ul>`,
        POPUP_TYPE.CONFIRM,
    ).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        return;
    }

    const changes = [];
    for (const oldAgent of outdatedAgents) {
        const agent = getAgentById(oldAgent.id);
        if (!agent) continue;
        const template = findSourceTemplateForAgent(agent);
        if (!template) {
            continue;
        }
        changes.push(buildUpdatedAgentFromTemplate(agent, template));
    }
    await saveAgentBatch(changes, 'Template updates');

    syncToolAgentRegistrations();
    renderAgentList();
    notifyTaroGuide();
    const locale = getCurrentLocale();
    const success = translate('Agents updated to their latest templates: ${0}.', 'scoped.ica.agents_updated', {
        fallbackKey: agentUpdateSuccessFallbackKey(changes.length, locale),
    });
    toastr.success(formatLocaleSlots(success, formatLocaleNumber(changes.length, locale)))?.find?.('.toast-message').attr('data-i18n-ignore', '');
}

const DISMISSED_AGENT_UPDATES_STORAGE_KEY = 'ica--dismissed-template-updates';

function getAgentUpdateNoticeKeys() {
    return getAgentsWithTemplateUpdates().map(agent => JSON.stringify([
        agent.id, agent.sourceTemplateId, getTemplateVersionValue(findSourceTemplateForAgent(agent)),
    ]));
}

function dismissAgentUpdates() {
    accountStorage.setItem(DISMISSED_AGENT_UPDATES_STORAGE_KEY, JSON.stringify(getAgentUpdateNoticeKeys()));
    updateUpdateAllButtonVisibility();
}

function updateUpdateAllButtonVisibility() {
    const updates = getAgentUpdateNoticeKeys();
    let dismissed = [];
    try {
        const saved = JSON.parse(accountStorage.getItem(DISMISSED_AGENT_UPDATES_STORAGE_KEY));
        if (Array.isArray(saved)) dismissed = saved;
    } catch { /* A damaged preference must not hide updates. */ }
    const outdatedCount = updates.length;
    const banner = $('#ica--updateBanner');
    banner.prop('hidden', !updates.some(key => !dismissed.includes(key)));
    banner.find('.ica--update-banner-title').attr('data-i18n-ignore', '').text(
        `${translate('Agent updates ready')} (${formatLocaleNumber(outdatedCount, getCurrentLocale())})`,
    );
    banner.find('.ica--update-banner-help').text(outdatedCount === 1
        ? 'A newer version of one of your built-in agents is available.'
        : 'Newer versions of your built-in agents are available.');
    $('#ica--updateAllAgents').text(translate('Update all')).attr({
        'data-i18n-ignore': '',
        title: formatInterfaceCount('ica_update_all_title', outdatedCount, { translate, getCurrentLocale }),
    });
}

const neconyanAgents = Object.assign(globalThis.NeconyanAgents || {}, {
    getEnabledAgents,
    openPathfinder: (...args) => openPathfinder(...args),
    mountPathfinderSettings: (...args) => mountPathfinderSettings(...args),
});
globalThis.NeconyanAgents = neconyanAgents;

// Set to 'on' only in the settings a new account starts with, so existing accounts keep their Agents as they are.
const MEMORY_SHARD_SEED_KEY = 'NeconyanMemoryShardSeed.v1';

function getMemoryShardAgent() {
    return getAgents().find(agent => agent?.sourceTemplateId === MEMORY_SHARD_TEMPLATE_ID) ?? null;
}

async function ensureMemoryShardAgent() {
    const existing = getMemoryShardAgent();
    if (existing) return existing;
    const template = findTemplateById(MEMORY_SHARD_TEMPLATE_ID);
    if (!template) return null;
    await saveAgent(buildAgentFromTemplate(template));
    return getMemoryShardAgent();
}

async function seedMemoryShardForNewAccount() {
    if (accountStorage.getItem(MEMORY_SHARD_SEED_KEY) !== 'on') return;
    try {
        const had = getMemoryShardAgent();
        const agent = await ensureMemoryShardAgent();
        if (!agent) return;
        if (!had) await saveAgentEnabledState([agent.id], true);
        accountStorage.setItem(MEMORY_SHARD_SEED_KEY, 'done');
    } catch (error) {
        console.warn('[InChatAgents] Memory Shard could not be switched on for this new account yet.', error);
    }
}

function getLatestMemoryShardSummary(agent) {
    for (let index = chat.length - 1; index >= 0; index--) {
        const result = getCompanionResults(chat[index])?.[agent.id];
        const content = String(result?.content ?? '').trim();
        if (result?.status === 'done' && content && !isEmptyOutputSentinel(content)) return { summary: content, messageIndex: index };
    }
    return { summary: '', messageIndex: -1 };
}

neconyanAgents.memoryShard = {
    getState() {
        const agent = getMemoryShardAgent();
        const enabled = Boolean(agent && isAgentEnabledForCurrentScope(agent));
        return {
            available: Boolean(agent || findTemplateById(MEMORY_SHARD_TEMPLATE_ID)),
            enabled,
            canSummarise: getLatestValidCompanionMessageIndex() >= 0,
            ...(agent ? getLatestMemoryShardSummary(agent) : { summary: '', messageIndex: -1 }),
        };
    },
    async setEnabled(enabled) {
        const agent = await ensureMemoryShardAgent();
        if (!agent) return false;
        await saveAgentEnabledState([agent.id], Boolean(enabled));
        persistExtensionState();
        renderAgentList();
        refreshCompanionPanel();
        refreshCompanionCards();
        updateCompanionButtonVisibility();
        notifyTaroGuide();
        return true;
    },
    async summariseNow() {
        const agent = await ensureMemoryShardAgent();
        const messageIndex = getLatestValidCompanionMessageIndex();
        if (!agent || messageIndex < 0) return null;
        return runCompanionAgentOnMessage(agent.id, messageIndex);
    },
};

function getComparableAgentSnapshot(agent) {
    const snapshot = structuredClone(agent || {});
    delete snapshot.id;
    delete snapshot.enabled;
    delete snapshot.favorite;
    return snapshot;
}

function stableAgentComparableValue(value) {
    if (Array.isArray(value)) {
        return value.map(stableAgentComparableValue);
    }

    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, entryValue]) => [key, stableAgentComparableValue(entryValue)]),
        );
    }

    return value;
}

function getComparableAgentKey(agent) {
    return JSON.stringify(stableAgentComparableValue(getComparableAgentSnapshot(agent)));
}

function hasIdenticalAgent(agent, existingAgents = getAgents()) {
    const candidateKey = getComparableAgentKey(agent);
    const candidateName = String(agent?.name ?? '').trim();

    return existingAgents.some(existingAgent =>
        String(existingAgent?.name ?? '').trim() === candidateName &&
        getComparableAgentKey(existingAgent) === candidateKey,
    );
}

async function confirmDuplicateAgentAddition(agent, existingAgents = getAgents()) {
    if (hasIdenticalAgent(agent, existingAgents)) {
        const result = await new Popup(
            'An identical agent is already active. Add anyway?',
            POPUP_TYPE.CONFIRM,
            'Duplicate agent',
            {
                okButton: 'Add Agent',
                cancelButton: 'Cancel',
            },
        ).show();

        return result === POPUP_RESULT.AFFIRMATIVE;
    }

    const sourceTemplateId = String(agent?.sourceTemplateId ?? '').trim();
    const hasSameTemplateAgent = sourceTemplateId && existingAgents.some(existingAgent =>
        String(existingAgent?.sourceTemplateId ?? '').trim() === sourceTemplateId,
    );
    if (!hasSameTemplateAgent) {
        return true;
    }

    const agentName = String(agent?.name ?? '').trim();
    const result = await new Popup(
        agentName
            ? `You already have a "${escapeHtml(agentName)}" agent installed. Add another copy?`
            : 'You already have an agent from this template. Add another copy?',
        POPUP_TYPE.CONFIRM,
        'Duplicate agent',
        {
            okButton: 'Add Another',
            cancelButton: 'Cancel',
        },
    ).show();

    return result === POPUP_RESULT.AFFIRMATIVE;
}

function shouldMigratePathfinderAgentTools(agent, template) {
    if (!template) {
        return false;
    }

    if (String(template?.id ?? '').trim() !== 'tpl-pathfinder') {
        return false;
    }

    const templateTools = Array.isArray(template?.tools) ? template.tools : [];
    const agentTools = Array.isArray(agent?.tools) ? agent.tools : [];
    const agentToolNames = new Set(agentTools.map(tool => tool?.name).filter(Boolean));
    const expectedToolNames = new Set([...templateTools, ...getPathfinderToolDefinitions()].map(tool => tool?.name).filter(Boolean));
    const toolStates = agent?.settings?.toolStates;
    const hasAllToolStates = toolStates && typeof toolStates === 'object' && [...expectedToolNames].every(name => Object.hasOwn(toolStates, name));

    return expectedToolNames.size > 0 && ([...expectedToolNames].some(name => !agentToolNames.has(name)) || !hasAllToolStates);
}

function getDefaultPathfinderTools(template) {
    const toolsByName = new Map();
    const templateTools = Array.isArray(template?.tools) ? template.tools : [];
    for (const tool of [...templateTools, ...getPathfinderToolDefinitions()]) {
        if (tool?.name && !toolsByName.has(tool.name)) {
            toolsByName.set(tool.name, tool);
        }
    }

    return [...toolsByName.values()];
}

async function migratePathfinderAgentToolsFromTemplate() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        if (shouldSkipBundledTemplateMigrations(agent)) continue;
        const template = findTemplateForAgent(agent);
        // The bundled agent shipped as Pawthfinder's former name; carry saved agents over.
        if (template?.id === 'tpl-pathfinder' && template.name && agent?.name !== template.name && (agent?.name === 'Pathfinder' || agent?.name === 'Pawthfinder')) {
            agent.name = template.name;
            await saveAgent(agent);
        }
        if (!shouldMigratePathfinderAgentTools(agent, template)) {
            continue;
        }

        addDefaultPathfinderTools(agent, template);
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

function addDefaultPathfinderTools(agent, template) {
    const existingTools = Array.isArray(agent.tools) ? agent.tools : [];
    const existingToolNames = new Set(existingTools.map(tool => tool?.name).filter(Boolean));
    const defaultTools = getDefaultPathfinderTools(template);
    const missingTools = defaultTools
        .filter(tool => tool?.name && !existingToolNames.has(tool.name))
        .map(tool => structuredClone(tool));
    const toolStates = { ...(agent.settings?.toolStates || {}) };
    for (const tool of [...existingTools, ...missingTools]) {
        if (!tool?.name || Object.hasOwn(toolStates, tool.name)) {
            continue;
        }
        toolStates[tool.name] = tool.enabled !== false;
    }

    agent.tools = [...existingTools, ...missingTools];
    agent.settings = {
        ...(agent.settings || {}),
        toolStates,
    };
    agent.sourceTemplateId = agent.sourceTemplateId || template.id;
    return agent;
}

function shouldSkipBundledTemplateMigrations(agent) {
    return Boolean(agent?.phaseLocked);
}

function lockBundledAgentCustomization(agent, template = null) {
    const linkedTemplate = template ?? findTemplateForAgent(agent);
    const templateId = String(linkedTemplate?.id ?? agent?.sourceTemplateId ?? '').trim();
    if (!templateId) {
        return false;
    }

    agent.sourceTemplateId = templateId;
    agent.phaseLocked = true;
    return true;
}

function shouldMigrateBundledRegex(agent) {
    if (!agent || shouldSkipBundledTemplateMigrations(agent) || getAgentRegexScripts(agent).length > 0) {
        return false;
    }

    const template = findTemplateForAgent(agent);
    return Boolean(template && getTemplateRegexCount(template) > 0);
}

async function migrateBundledRegexScriptsToSavedAgents() {
    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        if (!shouldMigrateBundledRegex(agent)) {
            continue;
        }

        const template = findTemplateForAgent(agent);
        if (!template) {
            continue;
        }

        agent.regexScripts = structuredClone(template.regexScripts);
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        await saveAgent(agent);
    }
}

async function migratePlotCompassRegexScriptsToSavedAgents() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        const missing = planMissingPlotCompassScripts(agent, template);
        if (missing.length === 0) {
            continue;
        }

        agent.regexScripts = [...getAgentRegexScripts(agent), ...missing];
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

function hasCyoaChoiceEmptyRowCleanup(agent) {
    return getAgentRegexScripts(agent).some(script =>
        script.id === CYOA_CHOICES_EMPTY_ROW_CLEANUP_SCRIPT_ID
        || String(script.scriptName ?? '').trim().toLowerCase() === 'remove empty choice rows',
    );
}

function shouldMigrateCyoaChoiceRegexCleanup(agent, template) {
    if (!template || shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    if (String(template?.id ?? '').trim() !== CYOA_CHOICES_TEMPLATE_ID) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    return !hasCyoaChoiceEmptyRowCleanup(agent);
}

async function migrateCyoaChoiceRegexCleanupToSavedAgents() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        if (!shouldMigrateCyoaChoiceRegexCleanup(agent, template)) {
            continue;
        }

        agent.regexScripts = structuredClone(template.regexScripts);
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateBundledTemplateMetadataToSavedAgents() {
    const changes = [];

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        if (shouldSkipBundledTemplateMigrations(agent)) {
            continue;
        }

        const template = findTemplateForAgent(agent);
        if (!template) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template);
        const desiredAuthor = typeof desiredTemplate.author === 'string' ? desiredTemplate.author : '';
        const currentAuthor = typeof agent.author === 'string' ? agent.author : '';

        if (currentAuthor === desiredAuthor) {
            continue;
        }

        agent.author = desiredAuthor;
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        changes.push(agent);
    }

    // One write for the whole library instead of one per agent.
    await saveAgentBatch(changes, 'Bundled agent credits');
    return changes.length;
}

// Fingerprint of the stock Parallel Off-Screen prompt before it required "- Person: what they are doing" bullets.
const LEGACY_PARALLEL_TRACKER_PROMPT = Object.freeze({ templateId: 'tpl-parallel-tracker', hash: 7446099834460269, length: 1336 });

/**
 * Untouched copies of the old stock Parallel prompt take the new wording. Customised
 * prompts never match the fingerprint, so this runs even for locked bundled agents.
 */
async function migrateLegacyParallelTrackerPromptToSavedAgents() {
    const changes = [];

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const prompt = String(agent?.prompt ?? '');
        if (prompt.length !== LEGACY_PARALLEL_TRACKER_PROMPT.length || getStringHash(prompt) !== LEGACY_PARALLEL_TRACKER_PROMPT.hash) {
            continue;
        }

        const template = findTemplateForAgent(agent);
        if (template?.id !== LEGACY_PARALLEL_TRACKER_PROMPT.templateId || !template.prompt || template.prompt === prompt) {
            continue;
        }

        agent.prompt = template.prompt;
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        changes.push(agent);
    }

    await saveAgentBatch(changes, 'Parallel tracker prompt');
    return changes.length;
}

/**
 * Unedited copies of a replaced bundled find pattern take the current one. An edited
 * pattern never matches a retired one exactly, so this runs even for locked agents.
 */
async function migrateRetiredRegexFindPatternsToSavedAgents() {
    const bundledScripts = Object.values(templateRegexBundles).flat();
    const findBundledScript = scriptId => bundledScripts.find(script => script?.id === scriptId);
    const changes = [];

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const regexScripts = updateRetiredFindPatterns(agent.regexScripts, findBundledScript);
        if (!regexScripts) {
            continue;
        }

        agent.regexScripts = regexScripts;
        changes.push(agent);
    }

    await saveAgentBatch(changes, 'Retired regex patterns');
    return changes.length;
}

/**
 * Unedited copies of a rewritten bundled replacement take the current markup. A restyled
 * replacement never matches a retired fingerprint, so this runs even for locked agents.
 */
async function migrateRetiredRegexReplacementsToSavedAgents() {
    const bundledScripts = Object.values(templateRegexBundles).flat();
    const findBundledScript = scriptId => bundledScripts.find(script => script?.id === scriptId);
    const changes = [];

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const regexScripts = updateRetiredReplacements(agent.regexScripts, findBundledScript);
        if (!regexScripts) {
            continue;
        }

        agent.regexScripts = regexScripts;
        changes.push(agent);
    }

    await saveAgentBatch(changes, 'Retired regex replacements');
    return changes.length;
}

/**
 * Unedited copies of a rewritten bundled prompt take the current wording. An edited prompt
 * never matches a retired fingerprint, so this runs even for locked agents.
 */
async function migrateRetiredBundledPromptsToSavedAgents() {
    const changes = [];

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        if (!template?.prompt || template.prompt === agent.prompt || !isRetiredBundledPrompt(template.id, agent.prompt)) {
            continue;
        }

        agent.prompt = template.prompt;
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        changes.push(agent);
    }

    await saveAgentBatch(changes, 'Retired bundled prompts');
    return changes.length;
}

function shouldMigrateBundledTrackerPromptPass(agent, template) {
    if (!template || !shouldUseTrackerPromptPassDefaults(template)) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    const mergedDefaults = mergeTemplateDefaults(template);
    const desiredPhase = mergedDefaults.phase ?? 'pre';
    const desiredRole = mergedDefaults.injection?.role ?? 1;
    const desiredPromptTransformEnabled = Boolean(mergedDefaults.postProcess?.promptTransformEnabled);
    const desiredPromptTransformMode = mergedDefaults.postProcess?.promptTransformMode === 'append' ? 'append' : 'rewrite';
    return String(agent?.phase ?? '') !== desiredPhase
        || Number(agent?.injection?.role ?? 0) !== desiredRole
        || Boolean(agent?.postProcess?.promptTransformEnabled) !== desiredPromptTransformEnabled
        || (agent?.postProcess?.promptTransformMode ?? 'rewrite') !== desiredPromptTransformMode;
}

async function migrateBundledTrackerPromptPassesToSavedAgents() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        if (!shouldMigrateBundledTrackerPromptPass(agent, template)) {
            continue;
        }

        const mergedTemplate = mergeTemplateDefaults(template);
        agent.phase = String(mergedTemplate.phase ?? 'pre');
        agent.injection.role = Number(mergedTemplate.injection?.role ?? 1);
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;
        agent.postProcess.promptTransformEnabled = Boolean(mergedTemplate.postProcess?.promptTransformEnabled);
        agent.postProcess.promptTransformShowNotifications = Object.hasOwn(mergedTemplate.postProcess ?? {}, 'promptTransformShowNotifications')
            ? Boolean(mergedTemplate.postProcess?.promptTransformShowNotifications)
            : true;
        agent.postProcess.promptTransformMode = mergedTemplate.postProcess?.promptTransformMode === 'append' ? 'append' : 'rewrite';
        agent.postProcess.promptTransformMaxTokens = Number(mergedTemplate.postProcess?.promptTransformMaxTokens) || DEFAULT_AGENT_MAX_TOKENS;
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

function shouldMigrateBundledRegexPostDefaults(agent, template) {
    if (!template) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    const desiredTemplate = mergeTemplateDefaults(template);
    if (!isBundledRegexPostDefaultTemplate(desiredTemplate, desiredTemplate.regexScripts)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    if (String(agent?.phase ?? '') !== String(desiredTemplate?.phase ?? 'post')) {
        return true;
    }

    if (!desiredTemplate?.postProcess?.promptTransformEnabled) {
        return false;
    }

    if (!agent?.postProcess?.promptTransformEnabled) {
        return true;
    }

    return getPromptTransformMode(agent) !== getPromptTransformMode(desiredTemplate);
}

function shouldMigrateBundledPromptTransformImpersonate(agent, template) {
    if (!template) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    const templateId = String(template?.id ?? '').trim();
    if (!BUNDLED_PROMPT_TRANSFORM_IMPERSONATE_TEMPLATE_IDS.has(templateId)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    const desiredTemplate = mergeTemplateDefaults(template);
    const desiredRunOnImpersonate = Boolean(desiredTemplate?.conditions?.runOnImpersonate);
    return Boolean(agent?.conditions?.runOnImpersonate) !== desiredRunOnImpersonate;
}

async function migrateBundledPromptTransformImpersonateToSavedAgents() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        if (!shouldMigrateBundledPromptTransformImpersonate(agent, template)) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template);
        agent.conditions.runOnImpersonate = Boolean(desiredTemplate?.conditions?.runOnImpersonate);
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateBundledRegexPostDefaultsToSavedAgents() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        const template = findTemplateForAgent(agent);
        if (!shouldMigrateBundledRegexPostDefaults(agent, template)) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template);
        agent.phase = String(desiredTemplate.phase ?? 'post');
        agent.sourceTemplateId = agent.sourceTemplateId || template.id;

        if (desiredTemplate?.postProcess?.promptTransformEnabled) {
            agent.postProcess.promptTransformEnabled = true;
            agent.postProcess.promptTransformShowNotifications = Object.hasOwn(desiredTemplate.postProcess ?? {}, 'promptTransformShowNotifications')
                ? Boolean(desiredTemplate.postProcess.promptTransformShowNotifications)
                : true;
            agent.postProcess.promptTransformMode = getPromptTransformMode(desiredTemplate);
            agent.postProcess.promptTransformMaxTokens = Number(desiredTemplate.postProcess?.promptTransformMaxTokens) || DEFAULT_AGENT_MAX_TOKENS;
        }

        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateLegacyPromptTransformMaxTokens() {
    let migratedCount = 0;

    for (const agent of getAgents().map(agent => structuredClone(agent))) {
        if (shouldSkipBundledTemplateMigrations(agent)) {
            continue;
        }

        const currentValue = Number(agent?.postProcess?.promptTransformMaxTokens);
        if (currentValue !== LEGACY_AGENT_MAX_TOKENS) {
            continue;
        }

        agent.postProcess.promptTransformMaxTokens = DEFAULT_AGENT_MAX_TOKENS;
        await saveAgent(agent);
        migratedCount++;
    }

    return migratedCount;
}

async function removeRedundantBundledAgentDuplicates() {
    const redundantIds = getRedundantBundledAgentDuplicateIds(getAgents(), templates);

    for (const agentId of redundantIds) {
        await deleteAgent(agentId);
    }

    if (redundantIds.length > 0) {
        refreshCompanionPanel();
    }

    return redundantIds.length;
}

async function refreshBundledAgentsFromLatestTemplates() {
    const { updates, redundantIds } = getBundledAgentLatestTemplatePlan(getAgents(), templates);

    for (const agentId of redundantIds) {
        await deleteAgent(agentId);
    }

    for (const update of updates) {
        await saveAgent(update.agent);
    }

    if (updates.length > 0 || redundantIds.length > 0) {
        refreshCompanionPanel();
    }

    return {
        updatedCount: updates.length,
        removedCount: redundantIds.length,
    };
}

async function loadCustomGroupsFromServer() {
    const handle = getCurrentUserHandle();
    const response = await fetch('/api/in-chat-agents/groups/list', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ withDiagnostics: true }),
    });

    if (!response.ok) {
        throw new Error('Failed to load custom groups');
    }

    const groups = await response.json();
    if (handle !== getCurrentUserHandle() || (response.headers?.get?.('X-Neconyan-Account') && response.headers.get('X-Neconyan-Account') !== handle)) throw new Error(uiText('The active account changed.'));
    loadCustomGroups(groups);
    // Agents can open on the Library, which is then drawn before the user's own kits are here.
    redrawTemplateLibrary();
}

async function ensureDefaultBundledAgents() {
    let touchedSeedState = false;
    const isFreshProfile = autoSeededTemplateIds.size === 0;

    for (const template of getDefaultBundledTemplates()) {
        const templateId = String(template?.id ?? '').trim();
        if (!templateId) {
            continue;
        }

        const isInternal = INTERNAL_BUNDLED_TEMPLATE_IDS.has(templateId);
        const shouldSeedOnce = isFreshProfile || EXISTING_ACCOUNT_AUTO_SEED_TEMPLATE_IDS.has(templateId);
        const shouldEnsureTemplate = isInternal || (shouldSeedOnce && !autoSeededTemplateIds.has(templateId));
        if (shouldEnsureTemplate) {
            const seededAgent = buildAgentFromTemplate(template);
            // A new account gets Pawthfinder's tools straight away, rather than an 'Agents updated' notice.
            if (templateId === 'tpl-pathfinder') addDefaultPathfinderTools(seededAgent, template);
            if (!hasMatchingAgentSnapshot(seededAgent)) {
                await saveAgent(seededAgent);
            }
        }

        if ((isInternal || shouldSeedOnce) && !autoSeededTemplateIds.has(templateId)) {
            autoSeededTemplateIds.add(templateId);
            touchedSeedState = true;
        }
    }

    if (touchedSeedState) {
        persistExtensionState();
    }
}

async function migrateLegacyGroups(legacyGroups = []) {
    if (!Array.isArray(legacyGroups) || legacyGroups.length === 0) {
        return 0;
    }

    const existingCustomGroupIds = new Set(getCustomGroups().map(group => group.id));
    let migratedCount = 0;

    for (const group of legacyGroups) {
        if (!group || typeof group !== 'object') {
            throw new Error(uiText('A legacy kit is invalid. Its original data was kept.'));
        }

        const groupId = String(group.id ?? '').trim();
        if (!groupId) throw new Error(uiText('A legacy kit has no saved identity. Its original data was kept.'));
        if (groupId && existingCustomGroupIds.has(groupId)) {
            continue;
        }

        await saveGroup({
            ...structuredClone(group),
            builtin: false,
        });
        if (groupId) {
            existingCustomGroupIds.add(groupId);
        }
        migratedCount++;
    }

    return migratedCount;
}

async function migrateStoredLegacyGroups() {
    const saved = extension_settings.inChatAgents;
    if (legacyGroupsRetired || !saved || !Object.hasOwn(saved, 'groups')) return;
    if (!Array.isArray(saved.groups)) throw new Error(uiText('The legacy kit collection is invalid. Its original data was kept.'));
    // This runs only after the complete kit list loaded, including on a Retry.
    await migrateLegacyGroups(saved.groups);
    legacyGroupsRetired = true;
    persistExtensionState();
}

function hasMatchingAgentSnapshot(snapshot, existingAgents = getAgents()) {
    const snapshotTemplateId = String(snapshot?.sourceTemplateId ?? '').trim();
    const snapshotName = String(snapshot?.name ?? '').trim().toLowerCase();
    const snapshotPrompt = String(snapshot?.prompt ?? '').trim();

    return existingAgents.some(agent => {
        const existingTemplateId = String(agent?.sourceTemplateId ?? '').trim();
        const existingName = String(agent?.name ?? '').trim().toLowerCase();
        const existingPrompt = String(agent?.prompt ?? '').trim();

        if (snapshotTemplateId && existingTemplateId === snapshotTemplateId) {
            return true;
        }

        if (snapshotTemplateId && snapshotName && existingName === snapshotName) {
            return true;
        }

        if (!snapshotName || existingName !== snapshotName) {
            return false;
        }

        if (snapshotPrompt) {
            return existingPrompt === snapshotPrompt;
        }

        return true;
    });
}

// ===================== Panel Rendering =====================

async function reorderAgentsInGroup(orderedIds) {
    const normalizedOrderedIds = Array.from(new Set(
        orderedIds
            .map(id => String(id ?? '').trim())
            .filter(Boolean),
    ));

    const firstAgent = normalizedOrderedIds.length > 0 ? getAgentById(normalizedOrderedIds[0]) : null;
    if (!firstAgent) {
        renderAgentList();
        return;
    }

    const targetCategory = String(firstAgent.category ?? '').trim();
    const categoryIds = getAgents()
        .sort((a, b) => Number(a?.injection?.order ?? 0) - Number(b?.injection?.order ?? 0))
        .filter(agent => String(agent?.category ?? '').trim() === targetCategory)
        .map(agent => agent.id);

    // Filtered-out category members are not draggable; they keep their relative order below the visible set.
    const visibleIdSet = new Set(normalizedOrderedIds);
    const reorderedCategoryIds = [
        ...normalizedOrderedIds.filter(id => categoryIds.includes(id)),
        ...categoryIds.filter(id => !visibleIdSet.has(id)),
    ];

    await reorderAgentsIntoOrderSlots(reorderedCategoryIds);
    renderAgentList();
    refreshCompanionPanel();
}

function isTouchSortableDevice() {
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches
        || window.matchMedia?.('(any-pointer: coarse)').matches;
    return Boolean(coarsePointer);
}

function setupCategorySortable(itemsEl) {
    const items = $(itemsEl);
    if (!items.length || typeof items.sortable !== 'function') {
        return;
    }

    if (items.sortable('instance') !== undefined) {
        items.sortable('destroy');
    }

    const touchSortable = isTouchSortableDevice();

    items.sortable({
        items: '.ica--agent-card',
        handle: touchSortable ? '.ica--card-drag-handle' : null,
        delay: touchSortable ? 1500 : getSortableDelay(),
        distance: touchSortable ? 16 : 8,
        tolerance: 'pointer',
        cancel: '.ica--card-actions, .ica--card-actions *, .ica--companion-quick, .ica--companion-quick *, .ica--card-toggle, .ica--card-select, .ica--card-favorite',
        placeholder: 'ica--agent-card-placeholder',
        forcePlaceholderSize: true,
        start: function (_event, ui) {
            suppressCardClickUntil = Date.now() + 750;
            ui.placeholder.height(ui.item.outerHeight());
        },
        stop: agentAction(async function () {
            suppressCardClickUntil = Date.now() + 750;
            const orderedIds = items.children('.ica--agent-card').map((_, el) => el.dataset.agentId).get();
            await reorderAgentsInGroup(orderedIds);
        }),
    });
}

function updateBulkBar() {
    const count = selectedAgentIds.size;
    const companions = [...selectedAgentIds].map(getAgentById).filter(agent => agent && isCompanionAgent(agent)).length;
    $('#ica--bulkCount').text(`${count} selected`);
    $('#ica--bulkBar button').not('#ica--bulkSelectAll, #ica--bulkClear, #ica--bulkCancel').prop('disabled', count === 0);
    $('#ica--bulkConnect').prop('disabled', companions < 2);
    $('#ica--bulkHistory, #ica--bulkHistoryOff, #ica--bulkHistoryDepth').prop('disabled', companions === 0);
    $('#ica--bulkBar').toggle(selectModeActive);
    $('#ica--selectMode').toggleClass('is-active', selectModeActive);
}

async function openQuickSettings(ids, view = 'settings') {
    const single = ids.length === 1 ? getAgentById(ids[0]) : null;
    const saved = await openAgentQuickSettings(ids, {
        view,
        lockAgent: lockBundledAgentCustomization,
        onSaved: refreshSavedAgents,
        summary: single ? buildAgentQuickSummary(single) : '',
        onOpenEditor: single ? id => openEditor(id) : null,
    });
    updateBulkBar();
    return saved;
}

async function setAgentsChatHistory(ids, enabled, depth = null) {
    const changes = ids.map(getAgentById).filter(agent => agent && isCompanionAgent(agent)).map(agent => {
        const draft = structuredClone(agent);
        draft.companion = { ...getCompanionConfig(draft), includeInChatHistory: enabled };
        if (enabled && depth === 'all') draft.companion.includeAllChatHistory = true;
        if (enabled && Number.isInteger(depth)) Object.assign(draft.companion, { includeAllChatHistory: false, chatHistoryDepth: depth });
        lockBundledAgentCustomization(draft);
        return draft;
    });
    await saveAgentBatch(changes, 'Chat history');
    await refreshSavedAgents(changes.map(agent => agent.id));
}

async function saveCompanionAgentDrafts(drafts, name) {
    const changes = drafts.filter(agent => agent && isCompanionAgent(agent));
    if (!changes.length) return;
    changes.forEach(draft => lockBundledAgentCustomization(draft));
    await saveAgentBatch(changes, name);
    await refreshSavedAgents(changes.map(agent => agent.id));
}

async function reorderCompanionAgents(orderedIds) {
    await reorderAgentsIntoOrderSlots(orderedIds);
    renderAgentList();
    refreshCompanionPanel();
}

function exitSelectMode() {
    selectModeActive = false;
    selectedAgentIds.clear();
    updateBulkBar();
    renderAgentList();
}

async function openBulkEditPopup() {
    const template = document.getElementById('ica--bulkEditPopup');
    if (!template?.content || !selectedAgentIds.size) return;
    const ids = [...selectedAgentIds];
    const isCurrent = captureAgentSaveGuard(ids);
    const content = $(template.content.firstElementChild.cloneNode(true));
    let saving = false;
    await new Popup(content, POPUP_TYPE.TEXT, '', {
        okButton: 'Apply changes', cancelButton: 'Cancel', allowVerticalScrolling: true,
        onOpen: popup => {
            popup.dlg.setAttribute('aria-label', 'Edit selected agents');
            for (const button of [popup.okButton, popup.cancelButton]) {
                button.setAttribute('role', 'button');
                button.tabIndex = 0;
            }
            content.find('select').first().trigger('focus');
        },
        onClosing: async popup => {
            if (saving) return false;
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const controls = content.find('input, select, button').toArray();
            const disabled = controls.map(control => control.disabled);
            saving = true;
            controls.forEach(control => { control.disabled = true; });
            try {
                if (!isCurrent()) throw new Error(uiText('The selected agents changed. Cancel and reopen bulk editing.'));
                return await applyBulkEdit(content, ids);
            } catch (error) {
                content.find('[data-ica-bulk-error]').text(shownError(error)).prop('hidden', false);
                return false;
            } finally {
                saving = false;
                controls.forEach((control, index) => { control.disabled = disabled[index]; });
            }
        },
    }).show();
}

function getScrollContainer(element) {
    let current = element instanceof HTMLElement ? element : null;

    while (current) {
        const style = window.getComputedStyle(current);
        const overflowY = style.overflowY;
        const isScrollable = ['auto', 'scroll', 'overlay'].includes(overflowY)
            && current.scrollHeight > current.clientHeight;
        if (isScrollable) {
            return current;
        }

        current = current.parentElement;
    }

    return document.scrollingElement instanceof HTMLElement
        ? document.scrollingElement
        : document.documentElement;
}

function captureAgentListScrollState(agentListElement) {
    const scrollContainer = getScrollContainer(agentListElement);
    if (!(scrollContainer instanceof HTMLElement)) {
        return null;
    }

    return {
        container: scrollContainer,
        scrollTop: scrollContainer.scrollTop,
        scrollLeft: scrollContainer.scrollLeft,
    };
}

function restoreAgentListScrollState(scrollState) {
    if (!(scrollState?.container instanceof HTMLElement)) {
        return;
    }

    requestAnimationFrame(() => {
        scrollState.container.scrollTop = Math.min(
            scrollState.scrollTop,
            Math.max(0, scrollState.container.scrollHeight - scrollState.container.clientHeight),
        );
        scrollState.container.scrollLeft = scrollState.scrollLeft;
    });
}

async function applyBulkEdit(root, ids) {
    const role = root.find('#ica--bulkEdit-role').val();
    const phase = root.find('#ica--bulkEdit-phase').val();
    const promptMode = root.find('#ica--bulkEdit-promptMode').val();
    const promptEnabled = root.find('#ica--bulkEdit-promptEnabled').val();
    const ppEnabled = root.find('#ica--bulkEdit-ppEnabled').val();
    const scan = root.find('#ica--bulkEdit-scan').val();

    if (!role && !phase && !promptMode && !promptEnabled && !ppEnabled && !scan) {
        toastr.info('No properties selected to change.');
        return false;
    }

    const changes = [];
    for (const id of ids) {
        const current = getAgentById(id);
        if (!current) continue;
        const agent = structuredClone(current);
        let dirty = false;

        if (role !== '') {
            const r = Number(role);
            if (agent.injection.role !== r) {
                agent.injection.role = r;
                dirty = true;
            }
        }
        if (phase !== '') {
            if (agent.phase !== phase) {
                agent.phase = phase;
                dirty = true;
            }
        }
        if (promptMode !== '') {
            agent.postProcess = agent.postProcess || {};
            if (agent.postProcess.promptTransformMode !== promptMode) {
                agent.postProcess.promptTransformMode = promptMode;
                dirty = true;
            }
        }
        if (promptEnabled !== '') {
            agent.postProcess = agent.postProcess || {};
            const val = promptEnabled === 'true';
            if (Boolean(agent.postProcess.promptTransformEnabled) !== val) {
                agent.postProcess.promptTransformEnabled = val;
                dirty = true;
            }
        }
        if (ppEnabled !== '') {
            agent.postProcess = agent.postProcess || {};
            const val = ppEnabled === 'true';
            if (Boolean(agent.postProcess.enabled) !== val) {
                agent.postProcess.enabled = val;
                dirty = true;
            }
        }
        if (scan !== '') {
            const val = scan === 'true';
            if (Boolean(agent.injection.scan) !== val) {
                agent.injection.scan = val;
                dirty = true;
            }
        }

        if (dirty) {
            lockBundledAgentCustomization(agent);
            changes.push(agent);
        }
    }

    await saveAgentBatch(changes, 'Bulk properties');
    await refreshSavedAgents(changes.map(agent => agent.id));
    if (changes.length > 0) {
        toastr.success(`Updated ${changes.length} agent(s).`);
    } else {
        toastr.info('No agents needed updating.');
    }
    exitSelectMode();
    return true;
}

function hasBrokenTrackersInCurrentChat() {
    if (!areAgentsGloballyEnabled()) return false;
    const inlineMessageIndex = getLastAssistantMessageIndex();
    if (inlineMessageIndex < 0) return false;
    const messageText = normalizeContentText(chat[inlineMessageIndex]?.mes);
    const enabledTrackers = getEnabledAgents().filter(agent => !isCompanionAgent(agent) && isTrackerFixAgent(agent));
    if (enabledTrackers.length === 0) return false;
    return enabledTrackers.some(agent => {
        const scripts = getAgentRegexScripts(agent);
        const inspection = inspectTrackerRepairState(agent, messageText, { scripts });
        return inspection.status === 'malformed'
            || inspection.status === 'invalid-pattern'
            || inspection.status === 'unrenderable';
    });
}

function updateFixTrackersButtonVisibility() {
    const hasInlineCandidates = getAgents().some(agent => !isCompanionAgent(agent) && isTrackerFixAgent(agent));
    const hasCompanionCandidates = getAgents().some(agent => isCompanionAgent(agent) && isTrackerFixAgent(agent));
    const hasInstalledFixables = hasInlineCandidates || hasCompanionCandidates;
    const shouldShowMessageButtons = areAgentsGloballyEnabled() && hasInstalledFixables;
    // Plain display writes, and only on change: jQuery's toggle reads each
    // button's computed style first, which recalculates styles once per message.
    for (const button of document.querySelectorAll('.mes_fix_trackers')) {
        const message = button.closest('.mes');
        const isNonSystemMessage = message?.getAttribute('is_system') !== 'true';
        const isAssistantMessage = isNonSystemMessage && message?.getAttribute('is_user') !== 'true';
        const display = shouldShowMessageButtons && (
            (hasInlineCandidates && isAssistantMessage) ||
            (hasCompanionCandidates && isNonSystemMessage)
        ) ? '' : 'none';
        if (button.style.display !== display) button.style.display = display;
    }

    const $agentsButton = $('#ica--fixTrackers');
    const agentsButton = $agentsButton[0];
    if (agentsButton instanceof HTMLElement) {
        const surfaceInOverview = fixTrackersRunning || hasBrokenTrackersInCurrentChat();
        const overviewActions = document.querySelector('#ica--settings .ica--overview-actions');
        const moreToolsMenu = document.querySelector('#ica--moreTools .ica--more-tools-menu');
        if (surfaceInOverview && overviewActions instanceof HTMLElement) {
            if (agentsButton.parentElement !== overviewActions) {
                const cancelBtn = document.getElementById('ica--cancelGeneration');
                overviewActions.insertBefore(agentsButton, cancelBtn?.parentElement === overviewActions ? cancelBtn : null);
            }
        } else if (moreToolsMenu instanceof HTMLElement && agentsButton.parentElement !== moreToolsMenu) {
            const convertBtn = document.getElementById('ica--convertAllTrackers');
            moreToolsMenu.insertBefore(agentsButton, convertBtn?.parentElement === moreToolsMenu ? convertBtn : null);
        }
    }
    const canRun = hasAnyFixableAgents();
    const unavailableMessage = getFixTrackersUnavailableMessage();
    // Not .show(): it reads the computed style to check, and nothing but this inline style hides the button.
    if ($agentsButton[0]?.style.display === 'none') $agentsButton[0].style.display = '';
    $agentsButton.prop('disabled', fixTrackersRunning);
    $agentsButton.attr('aria-disabled', String(!canRun || fixTrackersRunning));
    $agentsButton.attr('title', unavailableMessage ? localizeMessage(unavailableMessage) : t`Re-run enabled tracker and connected companion agents on the last message`);
}

async function runTrackerFixFromButton(messageIndex, button, { inlineMessageIndex = messageIndex, companionMessageIndex = messageIndex } = {}) {
    if (fixTrackersRunning) return;
    fixTrackersRunning = true;
    const $button = $(button);
    $button.prop('disabled', true).addClass('mes_fix_trackers--running');
    updateFixTrackersButtonVisibility();
    try {
        const cancelRevision = getAgentGenerationCancelRevision();
        const hasInlineTrackers = hasRunnableInlineTrackerAgents();
        const hasCompanionTrackers = hasRunnableCompanionTrackerAgents();
        if (!hasInlineTrackers && !hasCompanionTrackers) {
            toastr.info('No enabled tracker or connected companion agents found.');
            return;
        }

        const inlineMessage = chat[inlineMessageIndex];
        const companionMessage = chat[companionMessageIndex];
        const fixChatId = getCurrentChatId();
        // A fix finished on the server reloads the saved messages as new objects.
        const isSameMessage = (index, message) => chat[index] === message
            || (Boolean(message) && chat[index]?.send_date === message.send_date && chat[index]?.is_user === message.is_user);
        const isFixContextCurrent = () => getCurrentChatId() === fixChatId
            && isSameMessage(inlineMessageIndex, inlineMessage)
            && isSameMessage(companionMessageIndex, companionMessage);
        const canRunInlineTrackers = inlineMessage && !inlineMessage.is_user && !inlineMessage.is_system;
        const canRunCompanionTrackers = companionMessage && !companionMessage.is_system;

        if (hasInlineTrackers && canRunInlineTrackers) {
            await runTrackerFixOnMessage(inlineMessageIndex, { cancelRevision });
        } else if (hasInlineTrackers) {
            toastr.warning('No assistant reply selected to fix trackers on.');
        }
        if (hasCompanionTrackers && canRunCompanionTrackers && isFixContextCurrent()) {
            await runTrackerCompanionsOnMessage(companionMessageIndex, {
                cancelRevision,
                onProgress: ({ done, total }) => setFixTrackersProgressLabel(total > 1 ? `Fixing ${Math.min(done + 1, total)} of ${total}` : ''),
            });
        } else if (hasCompanionTrackers && isFixContextCurrent()) {
            toastr.warning('No message selected to run connected companions on.');
        }
    } finally {
        fixTrackersRunning = false;
        setFixTrackersProgressLabel('');
        $button.prop('disabled', false).removeClass('mes_fix_trackers--running');
        updateFixTrackersButtonVisibility();
        // The repair's last request may finish without another state change reaching the composer, so re-read it here.
        refreshGenerationUi();
    }
}

function setFixTrackersProgressLabel(text) {
    const label = document.querySelector('#ica--fixTrackers > span');
    if (label) label.textContent = text || 'Fix trackers';
}

function hasRunnableRerunAgents() {
    return areAgentsGloballyEnabled() && getEnabledAgents().some(agent =>
        !isCompanionAgent(agent) &&
        (agent.phase === 'post' || agent.phase === 'both') &&
        agent.postProcess?.promptTransformEnabled &&
        String(agent.prompt ?? '').trim(),
    );
}

function updateRerunAgentsButtonVisibility() {
    const shouldShow = hasRunnableRerunAgents();
    // Plain display writes, and only on change: toggle reads the computed
    // style of every button first and slows down opening a long chat.
    for (const button of document.querySelectorAll('.mes_rerun_agents')) {
        const message = button.closest('.mes');
        const isAssistantMessage = message?.getAttribute('is_system') !== 'true' && message?.getAttribute('is_user') !== 'true';
        const display = shouldShow && isAssistantMessage ? '' : 'none';
        if (button.style.display !== display) button.style.display = display;
    }
}

async function runRerunAgentsFromButton(messageIndex, button) {
    const runKey = String(messageIndex);
    if (rerunAgentsRunning.has(runKey)) return;

    if (!hasRunnableRerunAgents()) {
        toastr.info('No enabled after-reply prompt agents found.');
        updateRerunAgentsButtonVisibility();
        return;
    }

    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        toastr.warning('No assistant reply selected to rerun agents on.');
        return;
    }

    rerunAgentsRunning.add(runKey);
    const $button = $(button);
    $button.prop('disabled', true).addClass('mes_rerun_agents--running');
    try {
        const cancelRevision = getAgentGenerationCancelRevision();
        await rerunPostGenerationAgentsOnMessage(messageIndex, { cancelRevision });
    } finally {
        rerunAgentsRunning.delete(runKey);
        $button.prop('disabled', false).removeClass('mes_rerun_agents--running');
        updateRerunAgentsButtonVisibility();
        refreshGenerationUi();
    }
}

const AGENT_LIST_TAB_STORAGE_KEY = 'ica--agent-list-tab';
const AGENT_LIST_VIEW_TABS = ['all', 'on', 'quick'];
const AGENT_LIST_TABS = [...AGENT_LIST_VIEW_TABS, ...Object.keys(AGENT_CATEGORIES)];

function getActiveAgentListTab(allAgents = null) {
    try {
        const stored = agentUiPreferences.getItem(AGENT_LIST_TAB_STORAGE_KEY);
        if (AGENT_LIST_TABS.includes(stored)) {
            return stored;
        }
    } catch {
        // Fall through to default tab selection.
    }

    const candidates = Array.isArray(allAgents) ? allAgents : getVisibleInChatAgents();
    return candidates.some(agent => isAgentEnabledForCurrentScope(agent)) ? 'on' : 'all';
}

/**
 * Timing is a secondary filter beside the type tabs. Companions always run after
 * the reply, so they count as after-reply agents here.
 */
function agentMatchesTimingFilter(agent, timing) {
    if (timing === 'pre') return agentMatchesListTab(agent, 'pre');
    if (timing === 'post') return isCompanionAgent(agent) || agentMatchesListTab(agent, 'post');
    return true;
}

function agentMatchesAgentListView(agent, tab) {
    if (tab === 'quick') return Boolean(agent.favorite);
    if (tab === 'on') return isAgentEnabledForCurrentScope(agent);
    return agentMatchesListTab(agent, tab);
}

function buildAgentListTabMarkup(tab, icon, label, count) {
    return `<button type="button" class="ica--agent-tab" data-tab="${escapeHtml(tab)}" role="tab" aria-selected="false" tabindex="-1"><i class="fa-solid ${escapeHtml(icon)} fa-fw" aria-hidden="true"></i><span class="ica--agent-tab-label">${escapeHtml(label)}</span><span class="ica--agent-tab-count">${count}</span></button>`;
}

/**
 * Builds the type tabs (Trackers, Writing, Companions...) for the kinds the user
 * actually has, and refreshes the counts on every tab.
 */
function syncAgentListKindTabs(agents, activeTab) {
    const strip = document.getElementById('ica--agentTabs');
    const kindCounts = new Map();
    for (const agent of agents) {
        const kind = getAgentListKind(agent);
        kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
    }
    const kinds = Object.keys(AGENT_CATEGORIES).filter(kind => kindCounts.has(kind) || kind === activeTab);
    const viewCounts = {
        all: agents.length,
        on: agents.filter(agent => isAgentEnabledForCurrentScope(agent)).length,
        quick: agents.filter(agent => agent.favorite).length,
    };

    if (strip instanceof HTMLElement) {
        for (const tab of AGENT_LIST_VIEW_TABS) {
            const count = strip.querySelector(`.ica--agent-tab[data-tab="${tab}"] .ica--agent-tab-count`);
            if (count) count.textContent = String(viewCounts[tab]);
        }
        const signature = kinds.map(kind => `${kind}:${kindCounts.get(kind) ?? 0}`).join('|');
        if (strip.dataset.kindSignature !== signature) {
            strip.dataset.kindSignature = signature;
            strip.querySelectorAll('.ica--agent-tab-kinds').forEach(element => element.remove());
            if (kinds.length > 0) {
                const markup = kinds.map(kind => {
                    const info = AGENT_CATEGORIES[kind];
                    return buildAgentListTabMarkup(kind, info.icon, info.label, kindCounts.get(kind) ?? 0);
                }).join('');
                const types = translate('Types', 'scoped.ica.agent_types', { fallbackKey: 'Types' });
                strip.insertAdjacentHTML('beforeend', `<div class="ica--agent-tab-kinds" role="presentation"><span class="ica--agent-tab-heading" aria-hidden="true" data-i18n-ignore>${escapeHtml(types)}</span>${markup}</div>`);
            }
        }
    }
}

function setActiveAgentListTab(tab) {
    try {
        agentUiPreferences.setItem(AGENT_LIST_TAB_STORAGE_KEY, tab);
    } catch {
        // Persistence failure does not prevent changing tabs for this session.
    }
}

function syncAgentTabStrip(activeTab) {
    $('#ica--agentTabs .ica--agent-tab').each(function () {
        const isActive = $(this).attr('data-tab') === activeTab;
        $(this).toggleClass('is-active', isActive);
        $(this).attr('aria-selected', String(isActive));
        $(this).attr('tabindex', isActive ? '0' : '-1');
    });
}

/**
 * Re-renders the agent list panel.
 */
function getInChatAgentTokenUsage() {
    let tokenCount = 0;
    try {
        tokenCount = Number(getContext()?.promptManager?.getInChatAgentTokenUsage?.() ?? 0);
    } catch {
        tokenCount = 0;
    }

    return Number.isFinite(tokenCount) ? tokenCount : 0;
}

function updateAgentTokenCounter() {
    const tokenCounter = document.getElementById('ica--agent-token-counter');
    const tokenValue = document.getElementById('ica--total-tokens-val');
    if (!(tokenCounter instanceof HTMLElement) || !(tokenValue instanceof HTMLElement)) {
        return;
    }

    const tokenCount = getInChatAgentTokenUsage();
    const text = String(tokenCount);
    if (tokenValue.textContent !== text) tokenValue.textContent = text;
    tokenCounter.classList.toggle('is-empty', tokenCount <= 0);
}

function getAgentWorkspaceIdentity() {
    const context = getContext();
    const avatar = context.characters?.[context.characterId]?.avatar ?? context.characterId ?? null;
    return {
        key: JSON.stringify([context.groupId ?? null, avatar, getCurrentChatId()]),
        anchor: chat[0] ?? context.chatMetadata,
    };
}

function isCurrentAgentWorkspace(identity) {
    const current = getAgentWorkspaceIdentity();
    return identity?.key === current.key && identity?.anchor === current.anchor;
}

async function runAgentWithFeedback(agent, operation) {
    const identity = getAgentWorkspaceIdentity();
    const cancelRevision = getAgentGenerationCancelRevision();
    lastManualRunFeedback = null;
    let result;
    let text;
    try {
        result = await operation();
        const targets = (Array.isArray(result) ? result.flat() : [result]).filter(Boolean);
        const results = targets.flatMap(item => [item, ...(item.promptRuns || [])]);
        const failed = results.find(item => ['error', 'failed', 'empty-response'].includes(item.status));
        const cancelled = getAgentGenerationCancelRevision() !== cancelRevision || results.some(item => item.status === 'cancelled' || item.status === 'aborted');
        const skipped = results.some(item => String(item.status).startsWith('skipped'));
        text = cancelled ? `Stopped: ${agent.name}.`
            : failed ? `Failed: ${agent.name}. ${localizeMessage(failed.error || 'Check the connection and try again.').slice(0, 200)}`
                : skipped ? `Skipped: ${agent.name}. Check its prompt and target.`
                    : results.length ? `Finished: ${agent.name}.` : `No result returned: ${agent.name}.`;
    } catch (error) {
        text = error?.name === 'AbortError' ? `Stopped: ${agent.name}.`
            : `Failed: ${agent.name}. ${shownError(error).slice(0, 200)}`;
    }
    if (isCurrentAgentWorkspace(identity)) lastManualRunFeedback = { identity, text };
    updateAgentOverview();
    return result;
}

function updateAgentOverview(agentList = getVisibleInChatAgents()) {
    const agents = Array.isArray(agentList) ? agentList : [];
    const enabledCount = agents.filter(agent => isAgentEnabledForCurrentScope(agent)).length;
    const companionCount = agents.filter(agent => isCompanionAgent(agent)).length;
    updatePathfinderStatusLine();
    const values = [
        ['#ica--agent-count', agents.length],
        ['#ica--enabled-count', enabledCount],
        ['#ica--companion-count', companionCount],
    ];

    const active = isAgentGenerationActive();
    const enabled = areAgentsGloballyEnabled();
    const blocked = !enabled && getGlobalSettings().enabled !== false;
    const feedback = lastManualRunFeedback && isCurrentAgentWorkspace(lastManualRunFeedback.identity) ? lastManualRunFeedback : null;
    const loading = agentLibraryLoading && !agentLibraryReady;
    const status = active
        ? (enabled ? 'Running an agent…' : 'Running; future runs paused')
        : loading ? 'Loading your agents...'
            : feedback ? feedback.text : blocked ? 'Agent setup or library needs recovery' : !enabled ? 'Agents paused'
                : enabledCount ? 'Ready for the next reply' : 'No automatic agents enabled';
    const scope = getGlobalSettings().separateRecentChats
        ? (getAgentChatScopeLabel() === 'Group chats' ? t`group chats` : t`individual chats`)
        : t`all chats`;
    const hasReply = getLastAssistantMessageIndex() >= 0;
    const scopeSummary = t`Agent switches apply to ${scope}.`;
    const scopeDescription = hasReply ? scopeSummary : `${scopeSummary} ${t`Open a chat to run an agent on its latest reply.`}`;
    values.push(['#ica--run-status', status], ['#ica--scope-description', scopeDescription]);
    for (const [selector, value] of values) {
        const element = document.querySelector(selector);
        if (element && element.textContent !== String(value)) element.textContent = String(value);
    }
    for (const button of document.querySelectorAll('#ica--agentList .ica--btn-run, #ica--agentList .ica--btn-run-target')) {
        button.dataset.runTitle ||= button.title;
        const reason = blocked ? 'Resolve the saved setup or library recovery before running this action.' : !enabled ? 'Enable Agents to run this action.'
            : !hasReply && button.classList.contains('ica--btn-run') ? 'Open a chat with an assistant reply first.' : '';
        const disabled = Boolean(reason);
        if (button.disabled !== disabled) button.disabled = disabled;
        const title = reason || button.dataset.runTitle;
        if (button.title !== title) button.title = title;
    }
}

function getFilteredAgentList(allAgents = sortAgentsByOrder(getVisibleInChatAgents())) {
    const activeTab = getActiveAgentListTab(allAgents);
    const searchTerm = foldSearchText($('#ica--search').val() || '');
    const timingFilter = ($('#ica--timingFilter').val() || '').toString();
    let agents = [...allAgents];
    if (searchTerm) {
        agents = agents.filter(a =>
            foldSearchText(a.name).includes(searchTerm) ||
            foldSearchText(a.description).includes(searchTerm) ||
            a.tags.some(t => foldSearchText(t).includes(searchTerm)),
        );
    }
    if (timingFilter) agents = agents.filter(agent => agentMatchesTimingFilter(agent, timingFilter));
    if (activeTab !== 'all') agents = agents.filter(agent => agentMatchesAgentListView(agent, activeTab));
    return agents;
}

function syncAgentSelection() {
    for (const card of document.querySelectorAll('#ica--agentList .ica--agent-card')) {
        const selected = selectedAgentIds.has(card.dataset.agentId);
        card.classList.toggle('ica--selected', selected);
        const checkbox = card.querySelector('.ica--card-select');
        if (checkbox) checkbox.checked = selected;
    }
    updateBulkBar();
}

// Search redraws wait 200 ms. Bulk selection reads the live filter, so a pending redraw
// must render first; otherwise it selects rows the user cannot see and then replaces them.
function flushPendingAgentListSearchRender() {
    if (agentListSearchRenderPending) renderAgentList();
}

const GROUP_CADENCE_CHOICES = Object.freeze([
    { value: GROUP_CADENCE_TURN, label: 'Once per turn', hint: 'Waits for the last speaker, then runs one time. Also once when Let them talk ends.' },
    { value: GROUP_CADENCE_REPLY, label: 'Every reply', hint: 'Runs after each member reply.' },
]);

function syncGroupCadenceControl(control) {
    const cadence = normalizeGroupCadence(getGlobalSettings().companionGroupCadence);
    for (const button of control.querySelectorAll('.ica--group-cadence-option')) {
        button.setAttribute('aria-pressed', String(button.dataset.cadence === cadence));
    }
    const hint = control.querySelector('.ica--group-cadence-hint');
    if (hint) hint.textContent = translate(GROUP_CADENCE_CHOICES.find(choice => choice.value === cadence)?.hint ?? '');
}

/** The group chat cadence for Companions, shown at the top of the Companions list while a group chat is open. */
function buildGroupCadenceControl() {
    if (!getContext()?.groupId) return null;
    const control = $(`
        <div class="ica--group-cadence" role="group" aria-labelledby="ica--group-cadence-label">
            <span id="ica--group-cadence-label" class="ica--group-cadence-label">In group chats, run Companions</span>
            <div class="ica--group-cadence-options">
                ${GROUP_CADENCE_CHOICES.map(choice => `<button type="button" class="ica--group-cadence-option" data-cadence="${choice.value}" aria-pressed="false">${choice.label}</button>`).join('')}
            </div>
            <p class="ica--group-cadence-hint"></p>
        </div>
    `);
    syncGroupCadenceControl(control[0]);
    control.find('.ica--group-cadence-option').on('click', function () {
        setGlobalSettings({ companionGroupCadence: this.dataset.cadence });
        persistExtensionState();
        syncGroupCadenceControl(control[0]);
    });
    return control;
}

function getOpenGroupMembers() {
    const context = getContext();
    if (!context?.groupId) return [];
    const group = context.groups?.find(item => String(item.id) === String(context.groupId));
    return (group?.members ?? []).map(avatar => {
        const character = context.characters?.find(item => item.avatar === avatar);
        return character ? { avatar, name: String(character.name || avatar) } : null;
    }).filter(Boolean);
}

/**
 * The 'Run for' chips in the Agent editor, shown while a group chat is open.
 * Members of other groups saved in the rule are kept when this group's chips change.
 */
function setupRunForEditor(editorEl, savedCondition, avatarSrc) {
    const saved = normalizeGroupMembersCondition(savedCondition);
    const members = getOpenGroupMembers();
    const row = editorEl.find('#ica--editor-run-for-row');
    const chips = row.find('.ica--run-for-chips');
    const skipNarrator = row.find('#ica--editor-run-for-skipNarrator');
    const memberAvatars = new Set(members.map(member => member.avatar));
    const savedAvatars = saved?.avatars ?? [];
    const selected = new Set(saved?.mode === 'only'
        ? savedAvatars.filter(avatar => memberAvatars.has(avatar))
        : saved?.mode === 'except' ? members.map(member => member.avatar).filter(avatar => !savedAvatars.includes(avatar)) : []);
    let touched = false;
    row.toggle(members.length > 0);
    skipNarrator.prop('checked', Boolean(saved?.skipNarrator));
    const sync = () => {
        chips.find('.ica--run-for-chip').each(function () {
            const avatar = this.dataset.avatar;
            this.setAttribute('aria-pressed', String(avatar ? selected.has(avatar) : selected.size === 0));
        });
    };
    chips.empty().append(
        $('<button type="button" class="ica--run-for-chip">Everyone</button>'),
        ...members.map(member => {
            const chip = $('<button type="button" class="ica--run-for-chip" data-i18n-ignore></button>').attr('data-avatar', member.avatar);
            const src = avatarSrc(member.avatar);
            if (src) chip.append($('<img alt="" loading="lazy" decoding="async">').attr('src', src));
            return chip.append($('<span></span>').text(member.name));
        }),
    );
    chips.find('.ica--run-for-chip').on('click', function () {
        touched = true;
        const avatar = this.dataset.avatar;
        if (!avatar) selected.clear();
        else if (selected.has(avatar)) selected.delete(avatar);
        else selected.add(avatar);
        if (selected.size === memberAvatars.size) selected.clear();
        sync();
    });
    sync();
    return {
        read() {
            const skip = skipNarrator.prop('checked') === true;
            if (!touched || !members.length) return normalizeGroupMembersCondition(saved ? { ...saved, skipNarrator: skip } : { skipNarrator: skip });
            const elsewhere = saved?.mode === 'only' ? savedAvatars.filter(avatar => !memberAvatars.has(avatar)) : [];
            return normalizeGroupMembersCondition({ mode: selected.size ? 'only' : 'all', avatars: [...elsewhere, ...selected], skipNarrator: skip });
        },
    };
}

function renderAgentList() {
    cancelDebounce(renderAgentListDebounced);
    agentListSearchRenderPending = false;
    agentListRenderPending = false;
    updateUpdateAllButtonVisibility();
    if (!applyingAgentSetup && selectedAgentSetupId && ['saved', 'modified'].includes(document.getElementById('ica--setupStatus')?.dataset.tone)) showAgentSetupMatch();
    const container = $('#ica--agentList');
    // Record the filter this render used, so a pending 200 ms redraw is distinguishable
    // from the list already on screen (used by browser checks and support tooling).
    container.attr('data-rendered-search', String($('#ica--search').val() ?? ''));
    const scrollState = captureAgentListScrollState(container[0]);
    container.empty();
    updateCancelGenerationButton();
    updateAgentTokenCounter();
    const profileNames = buildConnectionProfileNameMap();
    const allAgents = sortAgentsByOrder(getVisibleInChatAgents());
    updateAgentOverview(allAgents);
    const activeTab = getActiveAgentListTab(allAgents);
    syncAgentListKindTabs(allAgents, activeTab);
    syncAgentTabStrip(activeTab);

    const searchTerm = foldSearchText($('#ica--search').val() || '');
    const timingFilter = ($('#ica--timingFilter').val() || '').toString();
    const agents = getFilteredAgentList(allAgents);
    for (const id of selectedAgentIds) if (!allAgents.some(agent => agent.id === id)) selectedAgentIds.delete(id);
    updateBulkBar();

    // Group by the same kinds the type tabs use, so a companion never hides under Trackers.
    const grouped = {};
    for (const cat of Object.keys(AGENT_CATEGORIES)) {
        const catAgents = agents.filter(agent => getAgentListKind(agent) === cat);
        if (catAgents.length > 0) {
            grouped[cat] = catAgents;
        }
    }

    if (Object.keys(grouped).length === 0) {
        const filtered = Boolean(searchTerm || timingFilter || activeTab !== 'all');
        const emptyState = $(`
            <div class="ica--empty-state" role="status">
                <img class="ica--empty-illustration" src="img/neconyan/${filtered ? 'curious-search' : 'cozy-library'}.webp" alt="" width="536" height="510" aria-hidden="true" loading="lazy" decoding="async">
                <h3>${allAgents.length === 0 ? 'No agents yet' : 'No agents match these filters'}</h3>
                <p>${allAgents.length === 0 ? 'Browse the library for a ready-made agent, or create your own.' : 'Clear the filters to see the rest of your agents.'}</p>
                <div class="ica--empty-actions">
                    ${filtered ? '<button type="button" class="menu_button ica--clear-agent-filters">Clear filters</button>' : ''}
                    ${allAgents.length === 0 ? '<button type="button" class="menu_button ica--empty-library">Browse library</button><button type="button" class="menu_button ica--empty-create">Create agent</button>' : ''}
                </div>
            </div>
        `);
        emptyState.find('.ica--clear-agent-filters').on('click', () => {
            $('#ica--search').val('');
            $('#ica--timingFilter').val('');
            setActiveAgentListTab('all');
            renderAgentList();
        });
        emptyState.find('.ica--empty-library').on('click', openTemplateBrowser);
        emptyState.find('.ica--empty-create').on('click', () => openEditor());
        container.append(emptyState);
        restoreAgentListScrollState(scrollState);
        updateFixTrackersButtonVisibility();
        updateRerunAgentsButtonVisibility();
        updateCompanionButtonVisibility();
        updateCompanionPanelHandleVisibility();
        return;
    }

    for (const [cat, catAgents] of Object.entries(grouped)) {
        const catInfo = AGENT_CATEGORIES[cat];
        const group = $('<div class="ica--category-group"></div>');

        const header = $(`
            <button type="button" class="ica--category-header${collapsedCategories.has(cat) ? ' collapsed' : ''}" aria-expanded="${!collapsedCategories.has(cat)}">
                <i class="fa-solid fa-chevron-down ica--chevron"></i>
                <i class="fa-solid ${catInfo.icon}"></i>
                <span class="ica--category-label">${escapeHtml(catInfo.label)}</span>
                <span class="ica--category-count">${catAgents.length}</span>
                <span class="ica--category-description">${escapeHtml(catInfo.description ?? '')}</span>
            </button>
        `);
        header.on('click', function () {
            $(this).toggleClass('collapsed');
            this.setAttribute('aria-expanded', String(!$(this).hasClass('collapsed')));
            if ($(this).hasClass('collapsed')) {
                collapsedCategories.add(cat);
            } else {
                collapsedCategories.delete(cat);
            }
            agentUiPreferences.setItem(AGENT_COLLAPSED_CATEGORIES_STORAGE_KEY, JSON.stringify([...collapsedCategories]));
        });
        group.append(header);

        const items = $('<div class="ica--category-items"></div>');
        if (cat === 'companion') items.append(buildGroupCadenceControl());

        for (const agent of catAgents) {
            const agentEnabled = isAgentEnabledForCurrentScope(agent);
            const enabledClass = agentEnabled ? 'is-enabled' : '';
            const toggleClass = agentEnabled ? 'is-on' : '';
            const desc = agent.description || agent.prompt.substring(0, 80).replace(/\n/g, ' ') + (agent.prompt.length > 80 ? '...' : '');
            const companionExecution = isCompanionAgent(agent);
            const canApplyToChosenTarget = !isPathfinderAgent(agent) && !companionExecution;
            const promptTransformEnabled = !companionExecution && hasPromptTransform(agent);
            const promptTransformLabel = getPromptTransformLabel(agent);
            const preInterceptEnabled = !companionExecution && isPreGenerationInterceptAgent(agent);
            const preInterceptLabel = isPostMainGenerationInterceptAgent(agent) ? translate('checks reply first') : translate('edits the request');
            const previewPromptButton = canPreviewPreGenerationPrompt(agent)
                ? `<button type="button" class="ica--card-btn ica--btn-preview-prompt" title="Preview this before-reply prompt after macro substitution" aria-label="${preInterceptEnabled ? 'Preview instruction' : 'Preview prompt'}"><i class="fa-solid fa-eye"></i><span>${preInterceptEnabled ? 'Preview instruction' : 'Preview prompt'}</span></button>`
                : '';
            const previewCompanionButton = companionExecution
                ? '<button type="button" class="ica--card-btn ica--btn-preview-companion-feedback" title="Preview newest notes" aria-label="Preview newest notes"><i class="fa-solid fa-eye"></i><span>Preview newest notes</span></button>'
                : '';
            const applyTitle = companionExecution ? 'Run this companion on the last assistant reply' : 'Manually apply this agent to the last assistant reply';
            const applyAria = companionExecution ? 'Run Companion on Last Reply' : 'Apply to Last Reply';
            const applyIcon = companionExecution ? 'fa-user-astronaut' : 'fa-robot';
            const applyLabel = companionExecution ? 'Run' : 'Apply to reply';
            const connectionProfileLabel = agent.connectionProfile
                ? profileNames.get(agent.connectionProfile) || `Missing profile (${agent.connectionProfile})`
                : '';
            const modelOverrideLabel = agent.modelOverride && agent.modelOverride.trim()
                ? agent.modelOverride.trim()
                : '';
            const convertExecutionButton = isPathfinderAgent(agent) || isToolAgent(agent)
                ? ''
                : (companionExecution
                    ? '<button type="button" class="ica--card-btn ica--btn-convert-execution" title="Make this a prompt or reply agent again (it works on the main reply instead of writing a separate note)" aria-label="Make prompt or reply agent"><i class="fa-solid fa-right-left"></i><span>To prompt or reply</span></button>'
                    : '<button type="button" class="ica--card-btn ica--btn-convert-execution" title="Make this a companion (it writes a separate note beside replies and never edits the reply)" aria-label="Make companion"><i class="fa-solid fa-user-astronaut"></i><span>To companion</span></button>');

            const versionBadgeHtml = hasTemplateUpdate(agent)
                ? ` <span class="ica--card-pill ica--card-pill--version">v${escapeHtml(getAgentVersionValue(agent))}</span>`
                : '';

            const card = $(`
                <div class="ica--agent-card ${enabledClass}${selectModeActive ? ' ica--selectable' : ''}${selectedAgentIds.has(agent.id) ? ' ica--selected' : ''}" data-agent-id="${escapeHtml(agent.id)}">
                    <div class="ica--card-header">
                        ${selectModeActive ? `<input type="checkbox" class="ica--card-select" title="Select agent" ${selectedAgentIds.has(agent.id) ? 'checked' : ''} />` : `<button type="button" class="ica--card-toggle ${toggleClass}" aria-pressed="${agentEnabled}" data-i18n-ignore aria-label="${escapeHtml(agentEnabled ? t`Disable ${agent.name}` : t`Enable ${agent.name}`)}" title="${escapeHtml(agentEnabled ? translate('Disable') : translate('Enable'))}"></button>`}
                        <div class="ica--card-identity">
                            <span class="ica--card-name" data-i18n-ignore>${escapeHtml(displayAgentName(agent))}${versionBadgeHtml}</span>
                            <span class="ica--card-mobile-phase" data-i18n-ignore>${escapeHtml([translate(getAgentCardPhaseLabel(agent)), companionExecution ? translate('Companion') : ''].filter(Boolean).join(' · '))}</span>
                            <span class="ica--card-desc" data-i18n-ignore>${escapeHtml(isBundledAgentDescription(agent) ? translate(desc) : desc)}</span>
                        </div>
                        <div class="ica--card-header-actions">
                            <span class="ica--card-phase">${escapeHtml(getAgentCardPhaseLabel(agent))}</span>
                            <button type="button" class="ica--card-favorite ica--quick-chip-pin ${agent.favorite ? 'is-active' : ''}" title="${agent.favorite ? 'Remove from Pinned' : 'Add to Pinned'}" aria-label="${agent.favorite ? 'Remove from Pinned' : 'Add to Pinned'}">
                                <i class="fa-solid fa-star"></i>
                            </button>
                            <button type="button" class="ica--card-drag-handle" title="Drag to reorder (arrow keys nudge)" aria-label="Reorder agent">
                                <i class="fa-solid fa-grip-vertical"></i>
                            </button>
                        </div>
                    </div>
                    <div class="ica--card-meta">
                        ${agent.conditions.triggerProbability < 100 ? `<span class="ica--card-pill"><i class="fa-solid fa-dice fa-xs"></i> ${agent.conditions.triggerProbability}%</span>` : ''}
                        ${buildCompanionCardPill(agent)}
                        ${preInterceptEnabled ? `<span class="ica--card-pill"><i class="fa-solid fa-shuffle fa-xs"></i> ${escapeHtml(preInterceptLabel)}</span>` : ''}
                        ${promptTransformEnabled ? `<span class="ica--card-pill"><i class="fa-solid fa-robot fa-xs"></i> ${escapeHtml(promptTransformLabel)}</span>` : ''}
                        ${connectionProfileLabel ? `<span class="ica--card-pill"><i class="fa-solid fa-plug fa-xs"></i> ${escapeHtml(connectionProfileLabel)}</span>` : ''}
                        ${modelOverrideLabel ? `<span class="ica--card-pill"><i class="fa-solid fa-microchip fa-xs"></i> ${escapeHtml(modelOverrideLabel)}</span>` : ''}
                        ${buildAgentVersionPill(agent)}
                    </div>
                    ${companionExecution ? buildCompanionQuickControlsHtml(agent, { enabled: agentEnabled, displayAgentName }) : ''}
                    <div class="ica--card-actions">
                        <div class="ica--card-primary-actions">
                            ${isPathfinderAgent(agent) ? '' : `<button type="button" class="ica--card-btn ica--btn-run ica--quick-chip-apply" title="${escapeHtml(applyTitle)}" aria-label="${escapeHtml(applyAria)}"><i class="fa-solid ${applyIcon}"></i><span>${applyLabel}</span></button>`}
                            <div class="ica--card-settings-actions">
                                <button type="button" class="ica--card-btn ica--btn-settings" title="Change the most common settings without opening the editor"><i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Quick settings</span></button>
                                <button type="button" class="ica--card-btn ica--btn-edit" data-i18n-ignore title="${escapeHtml(translate('Open the editor with every setting for this agent'))}" aria-label="${escapeHtml(t`Edit ${agent.name}`)}"><i class="fa-solid fa-pen-to-square" aria-hidden="true"></i><span>${escapeHtml(translate('Edit'))}</span></button>
                            </div>
                        </div>
                        <details class="ica--card-secondary">
                            <summary class="ica--card-more"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i><span>More actions</span></summary>
                            <div class="ica--card-secondary-actions">
                                ${previewCompanionButton}
                                ${previewPromptButton}
                                ${canApplyToChosenTarget ? '<button type="button" class="ica--card-btn ica--btn-run-target ica--quick-chip-apply-target" title="Apply this agent to a chosen target: the last reply, the composer text, or a companion note" aria-label="Apply to target"><i class="fa-solid fa-crosshairs"></i><span>Apply to target</span></button>' : ''}
                                ${convertExecutionButton}
                                ${isPathfinderAgent(agent) ? '' : '<button type="button" class="ica--card-btn ica--btn-export" title="Export agent" aria-label="Export agent"><i class="fa-solid fa-download"></i><span>Export</span></button>'}
                                <button type="button" class="ica--card-btn ica--btn-delete caution" title="Delete agent" aria-label="Delete agent"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                            </div>
                        </details>
                    </div>
                </div>
            `);

            card.find('.ica--card-secondary').on('click', event => event.stopPropagation());

            card.on('click', event => {
                if (Date.now() < suppressCardClickUntil || $(event.target).closest('.ica--companion-quick').length) {
                    return;
                }

                if (selectModeActive) {
                    if (selectedAgentIds.has(agent.id)) {
                        selectedAgentIds.delete(agent.id);
                    } else {
                        selectedAgentIds.add(agent.id);
                    }
                    syncAgentSelection();
                }
            });

            card.find('.ica--card-select').on('click', event => event.stopPropagation()).on('change', function (event) {
                event.stopPropagation();
                if ($(this).prop('checked')) {
                    selectedAgentIds.add(agent.id);
                } else {
                    selectedAgentIds.delete(agent.id);
                }
                syncAgentSelection();
            });

            card.find('.ica--card-drag-handle').on('click', stopEvent);

            card.find('.ica--card-drag-handle').on('keydown', agentAction(async event => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
                    return;
                }

                stopEvent(event);
                const cardEl = card[0];
                const sibling = event.key === 'ArrowUp' ? cardEl.previousElementSibling : cardEl.nextElementSibling;
                if (!sibling?.classList?.contains('ica--agent-card')) {
                    return;
                }

                if (event.key === 'ArrowUp') {
                    sibling.before(cardEl);
                } else {
                    sibling.after(cardEl);
                }

                const orderedIds = items.children('.ica--agent-card').map((_, el) => el.dataset.agentId).get();
                await reorderAgentsInGroup(orderedIds);
                // reorderAgentsInGroup re-renders the list; put focus back so nudges can be chained.
                $('#ica--agentList .ica--agent-card')
                    .filter((_, el) => el.dataset.agentId === agent.id)
                    .find('.ica--card-drag-handle')
                    .trigger('focus');
            }));

            // Prevent touch-punch (jQuery UI mouse widget polyfill) from
            // capturing touchstart on these buttons. Inside a .sortable()
            // container, touch-punch's _touchStart consults _mouseCapture
            // which only checks `handle` (not `cancel`), so it swallows
            // the touchstart and may never synthesize a click on mobile.
            // Stopping propagation on touch events keeps them local.
            const touchPassthrough = function (event) { event.stopPropagation(); };
            card.find('.ica--card-toggle').on('touchstart touchend', touchPassthrough);
            card.find('.ica--card-favorite').on('touchstart touchend', touchPassthrough);
            card.find('.ica--card-actions, .ica--card-select, .ica--companion-quick').on('touchstart touchend', touchPassthrough);
            const quickItem = card;

            card.find('.ica--card-toggle').on('click', agentAction(async function (event) {
                stopEvent(event);
                await toggleAgentEnabled(agent);
            }));

            quickItem.find('.ica--quick-chip-pin').on('click', agentAction(async function (event) {
                stopEvent(event);
                await toggleAgentFavorite(agent);
            }));

            card.find('.ica--card-pill--version-update').on('click', agentAction(async event => {
                stopEvent(event);
                await updateAgentFromSourceTemplate(agent);
            }));

            card.find('.ica--btn-edit').on('click', agentAction(async event => {
                stopEvent(event);
                await openEditor(agent.id);
            }));

            card.find('.ica--btn-settings').on('click', agentAction(async event => {
                stopEvent(event);
                card.find('.ica--card-secondary').prop('open', false);
                await openQuickSettings([agent.id]);
                const renderedCard = $('#ica--agentList .ica--agent-card').filter((_, el) => el.dataset.agentId === agent.id);
                renderedCard.find('.ica--btn-settings').prop('disabled', false);
                renderedCard.find('.ica--btn-settings').trigger('focus');
            }));

            card.find('.ica--btn-convert-execution').on('click', agentAction(async event => {
                stopEvent(event);
                await applyAgentExecutionConversion(agent, isCompanionAgent(agent) ? 'inline' : 'companion');
            }));

            quickItem.find('.ica--quick-chip-apply').on('click', agentAction(async event => {
                stopEvent(event);
                const lastCharMessageIndex = getLastAssistantMessageIndex();
                if (lastCharMessageIndex < 0) {
                    toastr.warning('No assistant reply yet to manually apply this agent to.');
                    return;
                }
                await runAgentWithFeedback(agent, () => runAgentOnMessage(agent.id, lastCharMessageIndex));
            }));

            quickItem.find('.ica--quick-chip-apply-target').on('click', agentAction(async event => {
                stopEvent(event);
                if (event.icaTargetHandled) {
                    return;
                }
                event.icaTargetHandled = true;
                const targets = await pickManualAgentRunTargets(agent);
                if (!targets) {
                    return;
                }
                await runAgentWithFeedback(agent, () => Promise.all(targets.map(target => runAgentOnTarget(agent.id, target))));
            }));

            card.find('.ica--btn-run-target').on('click', agentAction(async event => {
                if (event.icaTargetHandled) {
                    return;
                }
                event.icaTargetHandled = true;
                stopEvent(event);
                const targets = await pickManualAgentRunTargets(agent);
                if (!targets) {
                    return;
                }
                await runAgentWithFeedback(agent, () => Promise.all(targets.map(target => runAgentOnTarget(agent.id, target))));
            }));

            card.find('.ica--btn-preview-prompt').on('click', agentAction(async event => {
                stopEvent(event);
                await previewPreGenerationPrompt(agent);
            }));

            card.find('.ica--btn-preview-companion-feedback').on('click', agentAction(async event => {
                stopEvent(event);
                await previewCompanionFeedbackPrompt(agent);
            }));

            card.find('.ica--btn-export').on('click', event => {
                stopEvent(event);
                const data = exportAgent(agent.id);
                if (data) download(JSON.stringify(data, null, 2), `${agent.name}.json`, 'application/json');
            });

            card.find('.ica--btn-delete').on('click', agentAction(async event => {
                stopEvent(event);
                const isCurrent = captureAgentSaveGuard([agent.id]);
                const move = await confirmDelete({
                    today: () => new Popup(`<span data-i18n-ignore>${escapeHtml(formatLocaleSlots(translate('Delete agent "${0}"?', 'scoped.ica.delete_agent'), agent.name))}</span>`, POPUP_TYPE.CONFIRM).show(),
                    ask: { title: t`Move ${agent.name} to the Litterbox?`, lines: [t`Results it already wrote in your chats stay.`], gone: { kind: 'agent', label: agent.name } },
                });
                if (move) {
                    if (!isCurrent()) throw new Error(uiText('The agent changed. Reopen its deletion confirmation.'));
                    if (!await deleteAgentBatch([agent.id], { move })) return;
                    await refreshSavedAgents([agent.id]);
                    await move.offerUndo();
                }
            }));

            items.append(card);
        }

        setupCategorySortable(items[0]);
        group.append(items);
        container.append(group);
    }

    if (activeTab === 'on' && !searchTerm && !timingFilter && allAgents.length > agents.length) {
        const jumpStrip = $(`
            <div class="ica--switched-on-jump">
                <span>Only switched-on agents are shown here.</span>
                <button type="button" class="menu_button ica--show-all-agents">See all agents</button>
            </div>
        `);
        jumpStrip.find('.ica--show-all-agents').on('click', () => {
            setActiveAgentListTab('all');
            renderAgentList();
        });
        container.append(jumpStrip);
    }

    updateAgentOverview(allAgents);
    restoreAgentListScrollState(scrollState);
    updateFixTrackersButtonVisibility();
    updateRerunAgentsButtonVisibility();
    updateCompanionButtonVisibility();
    updateCompanionPanelHandleVisibility();
    templateLibraryRefresh?.();
}

// ===================== Editor Modal =====================

async function openRegexScriptEditor(existingScript = null) {
    const regexScript = existingScript
        ? normalizeRegexScript(structuredClone(existingScript))
        : createDefaultRegexScript();

    const placementOptions = [
        AGENT_REGEX_PLACEMENT.AI_OUTPUT,
        AGENT_REGEX_PLACEMENT.USER_INPUT,
        AGENT_REGEX_PLACEMENT.SLASH_COMMAND,
        AGENT_REGEX_PLACEMENT.WORLD_INFO,
        AGENT_REGEX_PLACEMENT.REASONING,
    ].map(placement => `
        <label class="checkbox_label">
            <input type="checkbox" name="ica--regex-placement" value="${placement}" ${regexScript.placement.includes(placement) ? 'checked' : ''} />
            <span>${REGEX_PLACEMENT_LABELS[placement]}</span>
        </label>
    `).join('');

    const html = $(`
        <div class="ica--regex-editor">
            <label class="ica--editor-row">Script Name
                <input type="text" id="ica--regex-name" class="text_pole" placeholder="Regex script name" value="${escapeHtml(regexScript.scriptName)}" />
            </label>
            <label class="ica--editor-row">Find Regex
                <textarea id="ica--regex-find" class="text_pole textarea_compact" rows="4" placeholder="/pattern/g or plain regex">${escapeHtml(regexScript.findRegex)}</textarea>
            </label>
            <label class="ica--editor-row">Replace String
                <textarea id="ica--regex-replace" class="text_pole textarea_compact" rows="4" placeholder="Replacement text">${escapeHtml(regexScript.replaceString)}</textarea>
            </label>
            <label class="ica--editor-row">Trim Strings <small>(one per line)</small>
                <textarea id="ica--regex-trim" class="text_pole textarea_compact" rows="3" placeholder="Text removed from capture groups before substitution">${escapeHtml((regexScript.trimStrings || []).join('\n'))}</textarea>
            </label>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Placement</strong>
                <div class="ica--regex-placement-grid">${placementOptions}</div>
                <div class="ica--regex-note">Bundled in-chat agent regex currently executes on output formatting. Other placements are preserved for compatibility.</div>
            </div>
            <div class="ica--editor-row flex-container flexGap5">
                <label class="flex1">Substitute Find Regex
                    <select id="ica--regex-substitute" class="text_pole">
                        <option value="${AGENT_REGEX_SUBSTITUTE.NONE}">None</option>
                        <option value="${AGENT_REGEX_SUBSTITUTE.RAW}">Raw macros</option>
                        <option value="${AGENT_REGEX_SUBSTITUTE.ESCAPED}">Escaped macros</option>
                    </select>
                </label>
                <label class="flex1">Min Depth
                    <input type="number" id="ica--regex-minDepth" class="text_pole" placeholder="blank" value="${regexScript.minDepth ?? ''}" />
                </label>
                <label class="flex1">Max Depth
                    <input type="number" id="ica--regex-maxDepth" class="text_pole" placeholder="blank" value="${regexScript.maxDepth ?? ''}" />
                </label>
            </div>
            <div class="ica--regex-toggles">
                <label class="checkbox_label"><input type="checkbox" id="ica--regex-markdownOnly" ${regexScript.markdownOnly ? 'checked' : ''} /><span>Markdown only</span></label>
                <label class="checkbox_label"><input type="checkbox" id="ica--regex-promptOnly" ${regexScript.promptOnly ? 'checked' : ''} /><span>Prompt only</span></label>
                <label class="checkbox_label"><input type="checkbox" id="ica--regex-runOnEdit" ${regexScript.runOnEdit ? 'checked' : ''} /><span>Run on edit</span></label>
                <label class="checkbox_label"><input type="checkbox" id="ica--regex-disabled" ${regexScript.disabled ? 'checked' : ''} /><span>Disabled</span></label>
            </div>
        </div>
    `);

    html.find('#ica--regex-substitute').val(String(regexScript.substituteRegex ?? AGENT_REGEX_SUBSTITUTE.NONE));
    attachTextareaFullscreen(html);

    const result = await new Popup(html, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save Regex',
        cancelButton: 'Cancel',
        wide: true,
        large: true,
    }).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        return null;
    }

    const placement = [];
    html.find('input[name="ica--regex-placement"]:checked').each(function () {
        placement.push(Number($(this).val()));
    });

    const findRegex = html.find('#ica--regex-find').val()?.toString() ?? '';
    if (!findRegex.trim()) {
        toastr.warning('Regex scripts need a find pattern.');
        return null;
    }

    return normalizeRegexScript({
        ...regexScript,
        scriptName: html.find('#ica--regex-name').val()?.toString().trim() || 'Regex Script',
        findRegex,
        replaceString: html.find('#ica--regex-replace').val()?.toString() ?? '',
        trimStrings: html.find('#ica--regex-trim').val()?.toString()
            .split('\n')
            .map(value => value.trim())
            .filter(Boolean),
        placement,
        substituteRegex: Number(html.find('#ica--regex-substitute').val()),
        markdownOnly: html.find('#ica--regex-markdownOnly').prop('checked'),
        promptOnly: html.find('#ica--regex-promptOnly').prop('checked'),
        runOnEdit: html.find('#ica--regex-runOnEdit').prop('checked'),
        disabled: html.find('#ica--regex-disabled').prop('checked'),
        minDepth: html.find('#ica--regex-minDepth').val()?.toString() ?? '',
        maxDepth: html.find('#ica--regex-maxDepth').val()?.toString() ?? '',
    });
}

function buildCompanionDraftAgent() {
    const draft = createDefaultAgent();
    draft.category = 'companion';
    draft.execution = 'companion';
    draft.phase = 'post';
    draft.companion = getCompanionConfig(draft);
    return draft;
}

/**
 * Opens the agent editor for the given agent ID (or creates a new one).
 * @param {string|null} agentId
 * @param {object} [options]
 * @param {object|null} [options.draft] Prefilled agent to edit instead of a blank default (new agents only).
 * @param {boolean} [options.autoOpenCompanionMaker] Open the companion AI maker once the editor is up.
 */
function getEditorSectionAvailability({ companion, phase, category, feedback }) {
    const before = !companion && (phase === 'pre' || phase === 'both');
    return {
        companion,
        before,
        reply: !companion && (phase === 'post' || phase === 'both'),
        placement: before || (companion && feedback),
        tracker: category === 'tracker',
    };
}

async function openEditor(agentId = null, { draft = null, autoOpenCompanionMaker = false } = {}) {
    let savedAgentIsCurrent = captureAgentSaveGuard(agentId ? [agentId] : []);
    const accountIsCurrent = captureAgentSaveGuard();
    const existingAgent = agentId ? getAgentById(agentId) : null;
    if (agentId && !existingAgent) return;
    const agent = existingAgent ? structuredClone(existingAgent) : (draft ?? createDefaultAgent());
    let savedExclusion = isCompanionPromptExcluded(agent.id);
    if (!agent) return;

    // Check if this is a Pawthfinder agent - open special settings panel
    if (isPathfinderAgent(agent)) {
        await openPathfinderEditor(agent);
        return;
    }

    // Reference labels and suggested regex scripts need the bundled catalogue.
    const [html] = await Promise.all([renderExtensionTemplateAsync(MODULE_NAME, 'editor'), loadTemplates()]);
    if (!savedAgentIsCurrent()) throw new Error(uiText('The agent or account changed. Open the editor again.'));
    let regexScripts = getAgentRegexScripts(agent).map(script => structuredClone(script));
    const template = findTemplateForAgent(agent);
    const bundledRegexScripts = Array.isArray(template?.regexScripts)
        ? template.regexScripts.map(script => structuredClone(script))
        : [];

    if (!html) {
        toastr.error('Could not load the agent editor. Please refresh the page and try again.');
        return;
    }

    const editorEl = $(html);
    const exclusionInput = editorEl.find('#ica--editor-companion-excludePrompt').prop('checked', savedExclusion);
    let editorClosed = false;
    let editorRevision = 0;
    let editorRequest = null;
    editorEl.on('input change', 'input, select, textarea', () => {
        editorRevision++;
        editorRequest?.abort();
    });
    function editorAiAction(action) {
        return agentAction(async () => {
            if (editorRequest || editorClosed) return;
            const controller = new AbortController();
            editorRequest = controller;
            const revision = editorRevision;
            const buttons = editorEl.find('#ica--tracker-builder-generate, #ica--editor-companion-maker, #ica--editor-refine');
            buttons.prop('disabled', true);
            const options = {
                signal: controller.signal,
                cancelRevision: getAgentGenerationCancelRevision(),
                isCurrent: () => !editorClosed && editorRevision === revision && savedAgentIsCurrent(),
                modelOverride: String(editorEl.find('#ica--editor-modelOverride').val() || '').trim(),
                execution: isEditorCompanionExecution() ? 'companion' : 'inline',
            };
            try {
                assertEditorRequest(options);
                await action(options);
            } finally {
                controller.abort();
                if (editorRequest === controller) editorRequest = null;
                if (!editorClosed) buttons.prop('disabled', false);
            }
        });
    }
    // Both captions are built with t, so the title can be left alone by the localiser when it holds a name a person chose.
    editorEl.find('#ica--editor-title').text(existingAgent ? t`Edit ${agent.name}` : t`New agent`)
        .attr('data-i18n-ignore', existingAgent && !isBundledAgentName(agent) ? '' : null);
    editorEl.find('#ica--editor-summary').text(existingAgent ? buildAgentQuickSummary(agent) : '').attr('data-i18n-ignore', '').prop('hidden', !existingAgent);

    // Populate fields
    const nameInput = editorEl.find('#ica--editor-name').val(agent.name);
    let companionStarterName = agent.companionStarterName === true;
    nameInput.on('input', () => { companionStarterName = false; });
    editorEl.find('#ica--editor-category').val(agent.category);
    editorEl.find('#ica--editor-category option[value="randomizer"]')
        .text(translate('Randomiser', 'scoped.ica.randomiser', { fallbackKey: 'Randomiser' }))
        .attr('data-i18n-ignore', '');
    editorEl.find('#ica--editor-phase').val(agent.phase);
    editorEl.find('#ica--editor-execution').val(isCompanionAgent(agent) ? 'companion' : 'inline');
    editorEl.find('#ica--editor-description').val(agent.description);
    editorEl.find('#ica--editor-favorite').prop('checked', Boolean(agent.favorite));
    editorEl.find('#ica--editor-prompt').val(agent.prompt);
    populateConnectionProfileSelect(editorEl.find('#ica--editor-connectionProfile')[0], {
        emptyLabel: 'Use default connection',
        selectedValue: agent.connectionProfile || '',
    });
    editorEl.find('#ica--editor-modelOverride').val(agent.modelOverride || '');

    const companion = getCompanionConfig(agent);
    editorEl.find('#ica--editor-companion-trigger').val(companion.trigger);
    editorEl.find('#ica--editor-companion-displayMode').val(companion.displayMode);
    editorEl.find('#ica--editor-companion-format').val(companion.format);
    editorEl.find('#ica--editor-companion-contextMessages').val(companion.contextMessages);
    editorEl.find('#ica--editor-companion-skipUserMessages').prop('checked', Boolean(companion.skipUserMessages));
    editorEl.find('#ica--editor-companion-minContextTokens').val(companion.minContextTokens);
    editorEl.find('#ica--editor-companion-historyDepth').val(companion.historyDepth);
    editorEl.find('#ica--editor-companion-maxTokens').val(companion.maxTokens);
    editorEl.find('#ica--editor-companion-includeCharacterCard').prop('checked', companion.includeCharacterCard);
    editorEl.find('#ica--editor-companion-includePersona').prop('checked', companion.includePersona);
    editorEl.find('#ica--editor-companion-includeWorldInfo').prop('checked', companion.includeWorldInfo);
    editorEl.find('#ica--editor-companion-includeAuthorsNote').prop('checked', companion.includeAuthorsNote);
    editorEl.find('#ica--editor-companion-includeSystemPrompt').prop('checked', companion.includeSystemPrompt);
    editorEl.find('#ica--editor-companion-includeHistory').prop('checked', companion.includeHistory);
    editorEl.find('#ica--editor-companion-includeInChatHistory').prop('checked', companion.includeInChatHistory);
    const historyDepthInput = editorEl.find('#ica--editor-companion-chatHistoryDepth').val(companion.chatHistoryDepth);
    const allHistoryInput = editorEl.find('#ica--editor-companion-includeAllChatHistory').prop('checked', companion.includeAllChatHistory);
    const historyCount = prepareCompanionHistoryCount(historyDepthInput[0], allHistoryInput[0], editorEl.find('#ica--companion-history-latest')[0]);
    for (const tip of editorEl.find('#ica--companion-prompt-controls [data-prompt-help-key]')) {
        setPromptHelpText(tip, getPromptHelpText(tip.dataset.promptHelpKey, agent, { draft: true }));
    }
    labelPromptHelpButtons(editorEl.find('#ica--companion-prompt-controls')[0]);
    bindPromptHelp(editorEl[0]);
    editorEl.find('#ica--editor-companion-chatHistoryPlacement').val(companion.chatHistoryPlacement ?? 'latest');
    editorEl.find('#ica--editor-companion-chatHistoryInsertDepth').val(companion.chatHistoryInsertDepth ?? '');
    editorEl.find('#ica--editor-companion-keepInChatHistoryWhenHostHidden').prop('checked', companion.keepInChatHistoryWhenHostHidden);
    editorEl.find('#ica--editor-companion-feedbackEnabled').prop('checked', companion.feedback.enabled);
    editorEl.find('#ica--editor-companion-feedbackDepth').val(companion.feedback.depth);
    editorEl.find('#ica--editor-companion-batch').prop('checked', companion.batch);
    const savedCompanionBatchAgentIds = normalizeStringIdList(companion.batchAgentIds);
    const savedCompanionContextRecipientAgentIds = normalizeStringIdList(companion.contextRecipientAgentIds);
    const savedCompanionOutputTargetAgentIds = normalizeStringIdList(agent.conditions.companionOutputTargetAgentIds);
    const savedCompanionDependencies = normalizeStringIdList(companion.dependencies);
    editorEl.find('#ica--editor-companion-sendContextToCompanions').prop('checked', companion.sendContextToCompanions);
    editorEl.find('#ica--editor-companion-waitForDependencies').prop('checked', companion.waitForDependencies);
    editorEl.find('#ica--editor-companion-rawPrompt').prop('checked', companion.rawPrompt);
    const initialChatroomStyle = normalizeChatroomStyle(agent.settings?.chatroomStyle);
    editorEl.find('#ica--editor-chatroom-style').val(initialChatroomStyle);
    let editorChatroomSitePrompts = normalizeChatroomSitePrompts(agent.settings?.chatroomSitePrompts);
    let activeInspectedSiteId = initialChatroomStyle === CHATROOM_CUSTOM_STYLE_VALUE ? 'mixed' : initialChatroomStyle;
    const savedChatroomCustomStyleName = normalizeChatroomCustomStyleName(agent.settings?.chatroomCustomStyleName);
    let editorChatroomCustomItems = getChatroomCustomStyleEntries(agent.settings).map(item => ({ ...item }));
    let selectedCustomStyleIndex = editorChatroomCustomItems.findIndex(
        item => item.name.toLowerCase() === savedChatroomCustomStyleName.toLowerCase(),
    );
    if (selectedCustomStyleIndex < 0 && editorChatroomCustomItems.length > 0) {
        selectedCustomStyleIndex = 0;
    }
    editorEl.find('#ica--editor-chatroom-custom-styles').val(getChatroomCustomStylesSetting(agent.settings));
    const savedChatroomExtraCharacterAvatars = normalizeChatroomExtraCharacterAvatars(agent.settings?.chatroomExtraCharacterAvatars);
    editorEl.find('#ica--editor-director-voice').val(normalizeDirectorCommentaryVoice(agent.settings?.directorCommentaryVoice));
    const savedDirectorCustomVoiceName = normalizeDirectorCustomVoiceName(agent.settings?.directorCommentaryCustomVoiceName);
    editorEl.find('#ica--editor-director-custom-voices').val(getDirectorCustomVoicesSetting(agent.settings));
    const plotCompassIdentity = getPlotCompassIdentity();
    editorEl.find('#ica--plot-compass-objective-row').html(buildPlotCompassControls(agent, { editor: true, identity: plotCompassIdentity }));
    editorEl.find('#ica--trope-guard-row').html(String(agent.sourceTemplateId ?? '').trim() === TROPE_GUARD_TEMPLATE_ID
        ? buildTropeGuardControls(agent, { editor: true, identity: plotCompassIdentity })
        : '');
    editorEl.find('#ica--editor-length-target').val(typeof agent.settings?.lengthTarget === 'string'
        ? agent.settings.lengthTarget
        : DEFAULT_LENGTH_TARGET);
    editorEl.find('#ica--length-target-row').toggle(String(agent.sourceTemplateId ?? '').trim() === LENGTH_TRIMMER_TEMPLATE_ID);
    editorEl.find('#ica--editor-target-language').val(typeof agent.settings?.targetLanguage === 'string'
        ? agent.settings.targetLanguage
        : DEFAULT_TARGET_LANGUAGE);
    editorEl.find('#ica--target-language-row').toggle(String(agent.sourceTemplateId ?? '').trim() === TRANSLATOR_TEMPLATE_ID);

    let editorDirty = false;
    const markEditorDirty = () => {
        editorDirty = true;
    };
    editorEl.on('ica:picker-change', markEditorDirty);
    let editorFullscreen = false;
    const fullscreenButton = editorEl.find('#ica--editor-fullscreen');
    const updateEditorFullscreenState = (nextEnabled) => {
        editorFullscreen = Boolean(nextEnabled);
        editorEl.toggleClass('ica--editor-fullscreen', editorFullscreen);
        document.body.classList.toggle('ica--editor-fullscreen-active', editorFullscreen);
        fullscreenButton.attr('aria-pressed', String(editorFullscreen));
        fullscreenButton.attr('title', editorFullscreen ? t`Exit fullscreen editor` : t`Toggle fullscreen editor`);
        fullscreenButton.find('i').attr('class', `fa-solid ${editorFullscreen ? 'fa-compress' : 'fa-maximize'}`);
        fullscreenButton.find('span').text(editorFullscreen ? t`Exit fullscreen` : t`Fullscreen`);
    };
    fullscreenButton.on('click', () => updateEditorFullscreenState(!editorFullscreen));
    attachTextareaFullscreen(editorEl);
    const editorOrderInput = editorEl.find('#ica--editor-order');
    const companionOrderInput = editorEl.find('#ica--editor-companion-order');

    // Injection
    editorEl.find('#ica--editor-position').val(agent.injection.position);
    editorEl.find('#ica--editor-depth').val(agent.injection.depth);
    editorEl.find('#ica--editor-role').val(agent.injection.role);
    editorOrderInput.val(agent.injection.order);
    editorEl.find('#ica--editor-scan').prop('checked', agent.injection.scan);
    const preProcess = getAgentPreProcess(agent);
    editorEl.find('#ica--editor-pre-mode').val(preProcess.mode);
    editorEl.find('#ica--editor-pre-interceptTiming').val(preProcess.interceptTiming);
    editorEl.find('#ica--editor-pre-applyMode').val(preProcess.applyMode);
    editorEl.find('#ica--editor-pre-wrapPosition').val(preProcess.wrapPosition);
    editorEl.find('#ica--editor-pre-wrapPrefix').val(preProcess.wrapPrefix);
    editorEl.find('#ica--editor-pre-wrapSuffix').val(preProcess.wrapSuffix);
    editorEl.find('#ica--editor-pre-patchStartTag').val(preProcess.patchStartTag);
    editorEl.find('#ica--editor-pre-patchEndTag').val(preProcess.patchEndTag);
    editorEl.find('#ica--editor-pre-maxTokens').val(preProcess.maxTokens ?? DEFAULT_AGENT_MAX_TOKENS);

    // Post-process
    const postProcessType = agent.postProcess.type === 'append' ? 'append' : 'extract';
    editorEl.find('#ica--editor-pp-promptEnabled').prop('checked', Boolean(agent.postProcess.promptTransformEnabled));
    editorEl.find('#ica--editor-pp-promptMode').val(getPromptTransformMode(agent));
    editorEl.find('#ica--editor-pp-promptMaxTokens').val(agent.postProcess.promptTransformMaxTokens ?? DEFAULT_AGENT_MAX_TOKENS);
    editorEl.find('#ica--editor-pp-promptContextMessages').val(normalizePromptTransformContextMessages(agent.postProcess.promptTransformContextMessages));
    editorEl.find('#ica--editor-pp-promptSkipUserMessages').prop('checked', Boolean(agent.postProcess.promptTransformSkipUserMessages));
    editorEl.find('#ica--editor-pp-promptShowNotifications').prop('checked', Boolean(agent.postProcess.promptTransformShowNotifications));
    editorEl.find('#ica--editor-pp-runOnImpersonate').prop('checked', Boolean(agent.conditions.runOnImpersonate));
    editorEl.find('#ica--editor-pp-runOnCompanionOutputs').prop('checked', Boolean(agent.conditions.runOnCompanionOutputs));
    editorEl.find('#ica--editor-pp-enabled').prop('checked', agent.postProcess.enabled && agent.postProcess.type !== 'regex');
    editorEl.find('#ica--editor-pp-type').val(postProcessType);
    editorEl.find('#ica--editor-pp-extractPattern').val(agent.postProcess.extractPattern);
    editorEl.find('#ica--editor-pp-extractVariable').val(agent.postProcess.extractVariable);
    editorEl.find('#ica--editor-pp-appendText').val(agent.postProcess.appendText);

    // Conditions
    editorEl.find('#ica--editor-probability').val(agent.conditions.triggerProbability);
    editorEl.find('#ica--editor-keywords').val((agent.conditions.triggerKeywords || []).join(', '));
    editorEl.find('#ica--editor-type-normal').prop('checked', agent.conditions.generationTypes.includes('normal'));
    editorEl.find('#ica--editor-type-continue').prop('checked', agent.conditions.generationTypes.includes('continue'));
    editorEl.find('#ica--editor-type-impersonate').prop('checked', agent.conditions.generationTypes.includes('impersonate'));
    editorEl.find('#ica--editor-type-quiet').prop('checked', agent.conditions.generationTypes.includes('quiet'));
    const runForEditor = setupRunForEditor(editorEl, agent.conditions.groupMembers, avatar => getChatroomOptionAvatarSrc(avatar));
    const groupChatOpen = Boolean(getContext()?.groupId);
    editorEl.find('#ica--editor-companion-groupCadence-row').toggle(groupChatOpen);
    editorEl.find('#ica--editor-companion-groupCadence').val(getCompanionConfig(agent).groupCadence ?? '');

    function updateTrackerBuilderVisibility() {
        const category = editorEl.find('#ica--editor-category').val()?.toString() || '';
        editorEl.find('#ica--tracker-builder-section').toggle(category === 'tracker');
        editorEl.find('#ica--tracker-builder-view').prop('hidden', category !== 'tracker');
    }

    function updateEditorChoiceHelp(companionExecution) {
        const phase = editorEl.find('#ica--editor-phase').val()?.toString() || 'pre';
        const phaseHelp = {
            pre: t`Runs before the reply is written, so it can add to or change the request.`,
            post: t`Runs after the reply arrives, so it can check, rewrite or add to it.`,
            both: t`Runs before the reply and again after it.`,
        };
        editorEl.find('#ica--editor-execution-help').text(companionExecution
            ? t`It writes its own note beside the reply instead of changing it. Its settings are in the Companion notes tab.`
            : t`Its result goes into the request before the reply, or changes the reply after it.`);
        editorEl.find('#ica--editor-phase-help')
            .text(phaseHelp[phase] || phaseHelp.pre)
            .prop('hidden', companionExecution);
    }

    function isEditorCompanionExecution() {
        const category = editorEl.find('#ica--editor-category').val()?.toString() || '';
        const execution = editorEl.find('#ica--editor-execution').val()?.toString() || 'inline';
        return category === 'companion' || execution === 'companion';
    }

    function isEditorKeptNotesBlock() {
        return isEditorCompanionExecution()
            && Boolean(editorEl.find('#ica--editor-companion-includeInChatHistory').prop('checked'))
            && editorEl.find('#ica--editor-companion-chatHistoryPlacement').val() === 'block';
    }

    let activeEditorView = 'basics';

    function syncEditorViewSections() {
        const availability = updatePhaseVisibility();
        const companionExecution = availability.companion;
        const changesAvailable = availability.reply || availability.placement;
        editorEl.find('#ica--editor-phase').closest('label').prop('hidden', companionExecution);
        updateEditorChoiceHelp(companionExecution);
        if (!changesAvailable && activeEditorView === 'reply') {
            activeEditorView = companionExecution ? 'companion' : 'when';
        } else if (!companionExecution && activeEditorView === 'companion') {
            activeEditorView = 'basics';
        }

        // These wrappers own the editor's information architecture. The original
        // sections retain their inline display rules for field-level conditionals.
        editorEl.find('[data-editor-tab]').each(function () {
            const active = this.dataset.editorTab === activeEditorView;
            this.classList.toggle('is-active', active);
            this.setAttribute('aria-selected', String(active));
            this.setAttribute('tabindex', active ? '0' : '-1');
        });
        editorEl.find('#ica--editor-tab-companion').prop('hidden', !companionExecution);
        editorEl.find('#ica--editor-tab-reply').prop('hidden', !changesAvailable);
        editorEl.find('#ica--companion-model-options').prop('hidden', !companionExecution);
        const sectionSelect = editorEl.find('#ica--editor-section-select');
        sectionSelect.val(activeEditorView);
        sectionSelect.find('option').each(function () {
            const tab = editorEl.find('[data-editor-tab]').filter((_, element) => element.dataset.editorTab === this.value)[0];
            this.hidden = Boolean(tab?.hidden);
            this.disabled = Boolean(tab?.hidden);
        });
        editorEl.find('[data-editor-view]').each(function () {
            const view = this.dataset.editorView;
            let visible = view === activeEditorView;
            if (this.id === 'ica--companion-view') {
                visible = activeEditorView === 'companion' && companionExecution;
            } else if (this.id === 'ica--tracker-builder-view') {
                visible = activeEditorView === 'basics' && availability.tracker;
            } else if (this.id === 'ica--when-view') {
                visible = activeEditorView === 'reply' && availability.placement;
            } else if (view === 'reply') {
                visible = activeEditorView === 'reply' && availability.reply;
            }
            this.hidden = !visible;
        });
    }

    editorEl.find('#ica--editor-tabs').on('click', '[data-editor-tab]', function () {
        if ($(this).prop('hidden')) {
            return;
        }
        activeEditorView = this.dataset.editorTab || 'basics';
        syncEditorViewSections();
    });
    editorEl.find('#ica--editor-section-select').on('change', function () {
        const tab = editorEl.find('[data-editor-tab]').filter((_, element) => element.dataset.editorTab === this.value)[0];
        if (!(tab instanceof HTMLElement) || tab.hidden) return;
        activeEditorView = this.value || 'basics';
        syncEditorViewSections();
    });
    editorEl.find('#ica--editor-tabs').on('keydown', '[data-editor-tab]', function (event) {
        const tabs = editorEl.find('#ica--editor-tabs [data-editor-tab]:not([hidden])').toArray();
        const currentIndex = tabs.indexOf(this);
        let nextIndex = currentIndex;
        if (event.key === 'ArrowDown') {
            nextIndex = (currentIndex + 1) % tabs.length;
        } else if (event.key === 'ArrowUp') {
            nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = tabs.length - 1;
        } else {
            return;
        }

        stopEvent(event);
        const nextTab = tabs[nextIndex];
        activeEditorView = nextTab.dataset.editorTab || 'basics';
        syncEditorViewSections();
        nextTab.focus();
    });

    function renderChatroomSiteStudio({ syncTextarea = true } = {}) {
        const activeStyle = normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val());
        if (!getChatroomBuiltinStyle(activeInspectedSiteId)) {
            activeInspectedSiteId = 'mixed';
        }

        const draftSettings = { chatroomSitePrompts: editorChatroomSitePrompts };
        const customizedIds = getCustomizedChatroomSiteIds(draftSettings);
        const summaryEl = editorEl.find('#ica--chatroom-site-overrides-summary');
        const summaryText = customizedIds.length === 0
            ? 'All default'
            : formatInterfaceCount('ica_customised', customizedIds.length, { translate, getCurrentLocale });
        if (summaryEl.text() !== summaryText) {
            summaryEl.text(summaryText);
        }
        summaryEl.toggleClass('is-customized', customizedIds.length > 0);
        editorEl.find('#ica--chatroom-site-reset-all').prop('disabled', customizedIds.length === 0);

        const pillsEl = editorEl.find('#ica--chatroom-site-pills');
        pillsEl.empty();
        for (const site of CHATROOM_BUILTIN_STYLES) {
            const selected = site.id === activeInspectedSiteId;
            const active = site.id === activeStyle;
            const customized = isChatroomSitePromptCustomized(draftSettings, site.id);
            const pill = $('<button>')
                .attr('type', 'button')
                .attr('role', 'tab')
                .attr('aria-selected', String(selected))
                .attr('tabindex', selected ? '0' : '-1')
                .attr('data-site-id', site.id)
                .addClass('ica--chatroom-site-pill')
                .toggleClass('is-selected', selected)
                .toggleClass('is-active-style', active)
                .toggleClass('is-customized', customized);

            pill.append($('<span>').addClass('ica--chatroom-pill-label').text(site.label));
            if (active) {
                pill.append($('<span>').addClass('ica--chatroom-pill-tag').text('Active'));
            }
            if (customized) {
                pill.append($('<span>').addClass('ica--chatroom-pill-dot').attr('title', t`Customised`).attr('aria-hidden', 'true'));
            }
            pillsEl.append(pill);
        }

        const inspectedSite = getChatroomBuiltinStyle(activeInspectedSiteId) || CHATROOM_BUILTIN_STYLES[0];
        const inspectedCustomized = isChatroomSitePromptCustomized(draftSettings, inspectedSite.id);
        const inspectedIsActive = activeStyle === inspectedSite.id;
        editorEl.find('#ica--chatroom-site-editor-title').text(inspectedSite.label);
        editorEl.find('#ica--chatroom-site-editor-status')
            .text(inspectedCustomized ? 'Customised' : 'Default')
            .toggleClass('is-customized', inspectedCustomized);
        editorEl.find('#ica--chatroom-site-editor-active-badge').prop('hidden', !inspectedIsActive);
        editorEl.find('#ica--chatroom-site-set-active').prop('hidden', inspectedIsActive);
        editorEl.find('#ica--chatroom-site-reset-one').prop('hidden', !inspectedCustomized);

        if (syncTextarea) {
            const effectivePrompt = getEffectiveChatroomSitePrompt(draftSettings, inspectedSite.id);
            editorEl.find('#ica--editor-chatroom-site-prompt').val(effectivePrompt);
        }
    }

    function updateChatroomCustomStyleOptions(preferredNameOverride = '') {
        const select = editorEl.find('#ica--editor-chatroom-custom-style-name');
        const currentName = normalizeChatroomCustomStyleName(preferredNameOverride || select.val());
        const customStyles = normalizeChatroomCustomStyleItems(editorChatroomCustomItems);

        select.empty();
        if (!customStyles.length) {
            select.append($('<option>').val('').text('Add styles below'));
            return;
        }

        const findStyleName = name => {
            const normalizedName = normalizeChatroomCustomStyleName(name).toLowerCase();
            return customStyles.find(style => style.name.toLowerCase() === normalizedName)?.name || '';
        };
        const preferredName = findStyleName(currentName) || findStyleName(savedChatroomCustomStyleName) || customStyles[0].name;

        for (const style of customStyles) {
            // A style name is data; 'Add styles below' above it stays a caption.
            select.append($('<option>').val(style.name).text(style.name).attr('data-i18n-ignore', ''));
        }
        select.val(preferredName);
    }

    function getChatroomCustomStyleIssues(items) {
        const issues = [];
        const seenNames = new Set();
        items.forEach((item, index) => {
            const trimmedName = normalizeChatroomCustomStyleName(item?.name);
            const trimmedPrompt = normalizeChatroomCustomStylePrompt(item?.prompt);
            if (!trimmedName) {
                issues.push({ index, kind: 'missing-name' });
                return;
            }
            const nameKey = trimmedName.toLowerCase();
            if (seenNames.has(nameKey)) {
                issues.push({ index, kind: 'duplicate-name' });
                return;
            }
            seenNames.add(nameKey);
            if (!trimmedPrompt) {
                issues.push({ index, kind: 'missing-prompt' });
            }
        });
        return issues;
    }

    function renderChatroomCustomStyleStudio({ syncInputs = true, skipBackingWrite = false, preferredActiveName = '' } = {}) {
        if (selectedCustomStyleIndex >= editorChatroomCustomItems.length) {
            selectedCustomStyleIndex = editorChatroomCustomItems.length - 1;
        }
        if (selectedCustomStyleIndex < 0 && editorChatroomCustomItems.length > 0) {
            selectedCustomStyleIndex = 0;
        }

        if (!skipBackingWrite) {
            editorEl.find('#ica--editor-chatroom-custom-styles').val(serializeChatroomCustomStylesText(editorChatroomCustomItems));
        }

        updateChatroomCustomStyleOptions(preferredActiveName);

        const activeCustomName = normalizeChatroomCustomStyleName(editorEl.find('#ica--editor-chatroom-custom-style-name').val()).toLowerCase();
        const count = editorChatroomCustomItems.length;
        const atLimit = count >= CHATROOM_CUSTOM_STYLES_MAX_ITEMS;
        editorEl.find('#ica--chatroom-custom-count').text(formatInterfaceCount('ica_styles', count, { translate, getCurrentLocale }));
        editorEl.find('#ica--chatroom-custom-add')
            .prop('disabled', atLimit)
            .attr('title', atLimit ? t`Maximum of 30 custom styles reached.` : '');

        const issues = getChatroomCustomStyleIssues(editorChatroomCustomItems);
        const issueByIndex = new Map(issues.map(issue => [issue.index, issue.kind]));

        const listEl = editorEl.find('#ica--chatroom-custom-list');
        const emptyEl = editorEl.find('#ica--chatroom-custom-empty');
        const fieldsEl = editorEl.find('#ica--chatroom-custom-fields');

        listEl.empty().prop('hidden', count === 0);
        emptyEl.prop('hidden', count > 0);
        fieldsEl.prop('hidden', count === 0 || selectedCustomStyleIndex < 0);

        editorChatroomCustomItems.forEach((item, index) => {
            const selected = index === selectedCustomStyleIndex;
            const trimmedName = normalizeChatroomCustomStyleName(item.name);
            const active = Boolean(trimmedName && trimmedName.toLowerCase() === activeCustomName);
            const incomplete = issueByIndex.has(index);
            const pill = $('<button>')
                .attr('type', 'button')
                .attr('role', 'tab')
                .attr('aria-selected', String(selected))
                .attr('data-custom-index', String(index))
                .addClass('ica--chatroom-site-pill ica--chatroom-custom-pill')
                .toggleClass('is-selected', selected)
                .toggleClass('is-active-style', active)
                .toggleClass('is-incomplete', incomplete);

            const labelEl = $('<span>').addClass('ica--chatroom-pill-label').text(trimmedName || 'Untitled style');
            if (trimmedName) {
                labelEl.attr('data-i18n-ignore', '');
            }
            pill.append(labelEl);
            if (active) {
                pill.append($('<span>').addClass('ica--chatroom-pill-tag').text('Active'));
            }
            listEl.append(pill);
        });

        const selectedIssue = issueByIndex.get(selectedCustomStyleIndex) || '';
        let validationText = '';
        if (selectedIssue === 'missing-name') {
            validationText = 'Give this style a name so it is saved.';
        } else if (selectedIssue === 'duplicate-name') {
            validationText = 'Another custom style already uses this name. Rename it so both are saved.';
        } else if (selectedIssue === 'missing-prompt') {
            validationText = 'Add a prompt so this style is saved.';
        } else if (issues.length > 0) {
            validationText = 'Another custom style needs a unique name and prompt before it can be saved.';
        } else if (atLimit) {
            validationText = 'Maximum of 30 custom styles reached.';
        }

        const validationEl = editorEl.find('#ica--chatroom-custom-validation');
        if (validationEl.text() !== validationText) {
            validationEl.text(validationText);
        }
        validationEl.prop('hidden', !validationText);

        if (syncInputs && selectedCustomStyleIndex >= 0 && editorChatroomCustomItems[selectedCustomStyleIndex]) {
            const activeItem = editorChatroomCustomItems[selectedCustomStyleIndex];
            editorEl.find('#ica--editor-chatroom-custom-name').val(activeItem.name);
            editorEl.find('#ica--editor-chatroom-custom-prompt').val(activeItem.prompt);
        }
    }

    // Thumbnail address for a Chatroom picker row, or an empty string when the
    // running context cannot build one. Read through getContext() so the picker
    // never needs a direct import from script.js.
    function getChatroomOptionAvatarSrc(avatar) {
        if (!avatar) return '';
        const context = getContext();
        const buildUrl = typeof context?.getThumbnailUrlForViewport === 'function'
            ? context.getThumbnailUrlForViewport
            : context?.getThumbnailUrl;
        if (typeof buildUrl !== 'function') return '';
        try {
            const url = buildUrl.call(context, 'avatar', avatar);
            return url ? String(url) : '';
        } catch {
            return '';
        }
    }

    function updateChatroomExtraCharacterOptions() {
        const select = editorEl.find('#ica--editor-chatroom-extra-character-avatars');
        const currentAvatars = normalizeChatroomExtraCharacterAvatars(select.val());
        const selectedAvatars = select.data('icaInitialised') ? currentAvatars : savedChatroomExtraCharacterAvatars;
        select.data('icaInitialised', true);
        const selectedKeys = new Set(selectedAvatars.map(avatar => avatar.toLowerCase()));
        const selectableCharacters = getChatroomSelectableCharacters();
        const availableKeys = new Set(selectableCharacters.map(character => character.avatar.toLowerCase()));

        select.empty();
        if (!selectableCharacters.length && !selectedAvatars.length) {
            select.append($('<option>').val('').text('No other character cards available').prop('disabled', true));
            syncEditorMultiPicker(select);
            return;
        }

        for (const character of selectableCharacters) {
            select.append(
                $('<option>')
                    .val(character.avatar)
                    .text(character.label)
                    // The label is a character's name and file name, with no caption in it.
                    .attr('data-i18n-ignore', '')
                    .attr('data-ica-option-avatar-src', getChatroomOptionAvatarSrc(character.avatar))
                    .prop('selected', selectedKeys.has(character.avatar.toLowerCase())),
            );
        }

        for (const avatar of selectedAvatars) {
            if (availableKeys.has(avatar.toLowerCase())) continue;

            select.append(
                $('<option>')
                    .val(avatar)
                    .text(`Missing or active: ${avatar}`)
                    .prop('selected', true),
            );
        }
        syncEditorMultiPicker(select);
    }

    function updateDirectorCustomVoiceOptions() {
        const select = editorEl.find('#ica--editor-director-custom-voice-name');
        const currentName = normalizeDirectorCustomVoiceName(select.val());
        const customVoices = parseDirectorCustomVoices(editorEl.find('#ica--editor-director-custom-voices').val());

        select.empty();
        if (!customVoices.length) {
            select.append($('<option>').val('').text('Add voices below'));
            return;
        }

        const findVoiceName = name => {
            const normalizedName = normalizeDirectorCustomVoiceName(name).toLowerCase();
            return customVoices.find(voice => voice.name.toLowerCase() === normalizedName)?.name || '';
        };
        const preferredName = findVoiceName(currentName) || findVoiceName(savedDirectorCustomVoiceName) || customVoices[0].name;

        for (const voice of customVoices) {
            select.append($('<option>').val(voice.name).text(voice.name));
        }
        select.val(preferredName);
    }

    function updateCompanionBatchAgentOptions(selection) {
        refreshAgentReferenceOptions(editorEl.find('#ica--editor-companion-batchAgentIds'), getCompanionBatchOptionsForAgent(agent), savedCompanionBatchAgentIds, selection);
    }

    function updateCompanionContextRecipientOptions(selection) {
        refreshAgentReferenceOptions(editorEl.find('#ica--editor-companion-contextRecipientAgentIds'), getCompanionContextRecipientOptionsForAgent(agent), savedCompanionContextRecipientAgentIds, selection);
    }

    function updateCompanionOutputTargetOptions(selection) {
        refreshAgentReferenceOptions(editorEl.find('#ica--editor-pp-companionTargets'), getCompanionOutputTargetOptionsForAgent(agent), savedCompanionOutputTargetAgentIds, selection);
    }

    function updateCompanionDependencyOptions(selection) {
        refreshAgentReferenceOptions(editorEl.find('#ica--editor-companion-dependencies'), getCompanionDependencyOptionsForAgent(agent), savedCompanionDependencies, selection);
    }

    function updateCompanionEditorVisibility() {
        const category = editorEl.find('#ica--editor-category').val()?.toString() || '';
        const companionExecution = isEditorCompanionExecution();
        const executionSelect = editorEl.find('#ica--editor-execution');
        const sourceTemplateId = String(agent.sourceTemplateId ?? '').trim();
        const showChatroomSettings = companionExecution && sourceTemplateId === CHATROOM_TEMPLATE_ID;
        const showCustomChatroomStyle = showChatroomSettings
            && normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val()) === CHATROOM_CUSTOM_STYLE_VALUE;
        const showDirectorSettings = companionExecution && sourceTemplateId === DIRECTORS_COMMENTARY_TEMPLATE_ID;
        const showCustomDirectorVoice = showDirectorSettings
            && normalizeDirectorCommentaryVoice(editorEl.find('#ica--editor-director-voice').val()) === DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE;

        if (category === 'companion') {
            executionSelect.val('companion');
        }

        executionSelect.prop('disabled', category === 'companion');
        editorEl.find('#ica--companion-section').toggle(companionExecution);
        const excluded = exclusionInput.prop('checked');
        const history = editorEl.find('#ica--editor-companion-includeInChatHistory').prop('checked');
        const showChatHistoryOptions = companionExecution && (history || excluded);
        const blockPlacement = editorEl.find('#ica--editor-companion-chatHistoryPlacement').val() === 'block';
        // The lines under 'Sent to the main chat model' explain themselves on their help button.
        setPromptHelpText(editorEl.find('#ica--companion-exclude-help')[0], getPromptHelpText('exclude', agent));
        editorEl.find('#ica--companion-prompt-paused').prop('hidden', !excluded);
        const historyLabel = getCompanionHistoryPromptLabel(category);
        editorEl.find('#ica--companion-history-label').text(historyLabel).attr('data-i18n-ignore', '');
        // The help button beside that line is named after the line, as it is on the companion card.
        editorEl.find('#ica--companion-prompt-controls .ica--prompt-help-btn[aria-describedby="ica--companion-history-help"]')
            .attr('data-prompt-help-label', historyLabel)
            .attr('aria-label', getPromptHelpLabel(historyLabel));
        setPromptHelpText(editorEl.find('#ica--companion-feedback-help')[0], getPromptHelpText('feedback', { ...agent, category }));
        editorEl.find('[data-companion-prompt-setting]').prop('disabled', excluded);
        editorEl.find('#ica--companion-chat-history-row').toggle(showChatHistoryOptions);
        historyDepthInput.prop('disabled', excluded || allHistoryInput.prop('checked'));
        historyCount.sync();
        setPromptHelpText(editorEl.find('#ica--companion-placement-help')[0], getPromptHelpText('placement', agent, { block: isEditorKeptNotesBlock() }));
        editorEl.find('#ica--companion-chat-history-insert-depth').toggle(blockPlacement || excluded);
        editorEl.find('#ica--companion-batch-row').toggle(companionExecution);
        editorEl.find('#ica--companion-batch-select-row').toggle(companionExecution && editorEl.find('#ica--editor-companion-batch').prop('checked'));
        editorEl.find('#ica--companion-context-recipient-row').toggle(companionExecution);
        editorEl.find('#ica--companion-context-recipient-select-row').toggle(companionExecution && editorEl.find('#ica--editor-companion-sendContextToCompanions').prop('checked'));
        editorEl.find('#ica--companion-dependency-row').toggle(companionExecution);
        editorEl.find('#ica--chatroom-base-prompt-note').toggle(showChatroomSettings);
        editorEl.find('#ica--chatroom-style-row').toggle(showChatroomSettings);
        editorEl.find('#ica--chatroom-site-prompts-row').toggle(showChatroomSettings && !showCustomChatroomStyle);
        editorEl.find('#ica--chatroom-custom-style-row').toggle(showCustomChatroomStyle);
        editorEl.find('#ica--chatroom-extra-characters-row').toggle(showChatroomSettings);
        editorEl.find('#ica--director-voice-row').toggle(showDirectorSettings);
        editorEl.find('#ica--director-custom-voice-row').toggle(showCustomDirectorVoice);
        editorEl.find('#ica--plot-compass-objective-row').toggle(companionExecution && sourceTemplateId === PLOT_COMPASS_TEMPLATE_ID);
        editorEl.find('#ica--trope-guard-row').toggle(companionExecution && sourceTemplateId === TROPE_GUARD_TEMPLATE_ID);
    }

    function syncCompanionOrderInput() {
        companionOrderInput.val(editorOrderInput.val());
    }

    function syncPrimaryOrderInputFromCompanion() {
        editorOrderInput.val(companionOrderInput.val());
    }

    function readCompanionConfigFromEditor(root, baseAgent = agent) {
        const current = getCompanionConfig(baseAgent);
        return {
            ...current,
            trigger: root.find('#ica--editor-companion-trigger').val()?.toString() === 'manual' ? 'manual' : 'auto',
            displayMode: ['card', 'panel', 'hidden'].includes(root.find('#ica--editor-companion-displayMode').val()?.toString())
                ? root.find('#ica--editor-companion-displayMode').val().toString()
                : 'card',
            format: ['markdown', 'html', 'text'].includes(root.find('#ica--editor-companion-format').val()?.toString())
                ? root.find('#ica--editor-companion-format').val().toString()
                : 'markdown',
            rawPrompt: root.find('#ica--editor-companion-rawPrompt').prop('checked'),
            contextMessages: Number(root.find('#ica--editor-companion-contextMessages').val()) || current.contextMessages,
            skipUserMessages: root.find('#ica--editor-companion-skipUserMessages').prop('checked'),
            minContextTokens: Number.isFinite(Number(root.find('#ica--editor-companion-minContextTokens').val()))
                ? Number(root.find('#ica--editor-companion-minContextTokens').val())
                : current.minContextTokens,
            includeCharacterCard: root.find('#ica--editor-companion-includeCharacterCard').prop('checked'),
            includePersona: root.find('#ica--editor-companion-includePersona').prop('checked'),
            includeWorldInfo: root.find('#ica--editor-companion-includeWorldInfo').prop('checked'),
            includeAuthorsNote: root.find('#ica--editor-companion-includeAuthorsNote').prop('checked'),
            includeSystemPrompt: root.find('#ica--editor-companion-includeSystemPrompt').prop('checked'),
            includeHistory: root.find('#ica--editor-companion-includeHistory').prop('checked'),
            includeInChatHistory: root.find('#ica--editor-companion-includeInChatHistory').prop('checked'),
            chatHistoryDepth: Number(historyCount.read()) || current.chatHistoryDepth,
            includeAllChatHistory: root.find('#ica--editor-companion-includeAllChatHistory').prop('checked'),
            chatHistoryPlacement: root.find('#ica--editor-companion-chatHistoryPlacement').val()?.toString() || current.chatHistoryPlacement,
            chatHistoryInsertDepth: parseCompanionChatHistoryInsertDepth(root.find('#ica--editor-companion-chatHistoryInsertDepth').val(), current.chatHistoryInsertDepth),
            keepInChatHistoryWhenHostHidden: root.find('#ica--editor-companion-keepInChatHistoryWhenHostHidden').prop('checked'),
            historyDepth: Number(root.find('#ica--editor-companion-historyDepth').val()) || current.historyDepth,
            feedback: {
                ...current.feedback,
                enabled: root.find('#ica--editor-companion-feedbackEnabled').prop('checked'),
                depth: Number(root.find('#ica--editor-companion-feedbackDepth').val()) || current.feedback.depth,
            },
            batch: root.find('#ica--editor-companion-batch').prop('checked'),
            batchAgentIds: normalizeStringIdList(root.find('#ica--editor-companion-batchAgentIds').val()),
            sendContextToCompanions: root.find('#ica--editor-companion-sendContextToCompanions').prop('checked'),
            contextRecipientAgentIds: normalizeStringIdList(root.find('#ica--editor-companion-contextRecipientAgentIds').val()),
            dependencies: normalizeStringIdList(root.find('#ica--editor-companion-dependencies').val()),
            waitForDependencies: root.find('#ica--editor-companion-waitForDependencies').prop('checked'),
            maxTokens: Number(root.find('#ica--editor-companion-maxTokens').val()) || current.maxTokens,
            groupCadence: root.find('#ica--editor-companion-groupCadence').val()?.toString() || undefined,
        };
    }

    function writeCompanionConfigToEditor(companionConfig) {
        const nextCompanion = getCompanionConfig({ companion: companionConfig });
        editorEl.find('#ica--editor-companion-trigger').val(nextCompanion.trigger);
        editorEl.find('#ica--editor-companion-displayMode').val(nextCompanion.displayMode);
        editorEl.find('#ica--editor-companion-format').val(nextCompanion.format);
        editorEl.find('#ica--editor-companion-contextMessages').val(nextCompanion.contextMessages);
        editorEl.find('#ica--editor-companion-skipUserMessages').prop('checked', Boolean(nextCompanion.skipUserMessages));
        editorEl.find('#ica--editor-companion-minContextTokens').val(nextCompanion.minContextTokens);
        editorEl.find('#ica--editor-companion-historyDepth').val(nextCompanion.historyDepth);
        editorEl.find('#ica--editor-companion-maxTokens').val(nextCompanion.maxTokens);
        editorEl.find('#ica--editor-companion-includeCharacterCard').prop('checked', nextCompanion.includeCharacterCard);
        editorEl.find('#ica--editor-companion-includePersona').prop('checked', nextCompanion.includePersona);
        editorEl.find('#ica--editor-companion-includeWorldInfo').prop('checked', nextCompanion.includeWorldInfo);
        editorEl.find('#ica--editor-companion-includeAuthorsNote').prop('checked', nextCompanion.includeAuthorsNote);
        editorEl.find('#ica--editor-companion-includeSystemPrompt').prop('checked', nextCompanion.includeSystemPrompt);
        editorEl.find('#ica--editor-companion-includeHistory').prop('checked', nextCompanion.includeHistory);
        editorEl.find('#ica--editor-companion-includeInChatHistory').prop('checked', nextCompanion.includeInChatHistory);
        allHistoryInput.prop('checked', nextCompanion.includeAllChatHistory);
        historyCount.write(nextCompanion.chatHistoryDepth);
        editorEl.find('#ica--editor-companion-chatHistoryPlacement').val(nextCompanion.chatHistoryPlacement ?? 'latest');
        editorEl.find('#ica--editor-companion-chatHistoryInsertDepth').val(nextCompanion.chatHistoryInsertDepth ?? '');
        editorEl.find('#ica--editor-companion-keepInChatHistoryWhenHostHidden').prop('checked', nextCompanion.keepInChatHistoryWhenHostHidden);
        editorEl.find('#ica--editor-companion-feedbackEnabled').prop('checked', nextCompanion.feedback.enabled);
        editorEl.find('#ica--editor-companion-feedbackDepth').val(nextCompanion.feedback.depth);
        editorEl.find('#ica--editor-companion-batch').prop('checked', nextCompanion.batch);
        editorEl.find('#ica--editor-companion-sendContextToCompanions').prop('checked', nextCompanion.sendContextToCompanions);
        editorEl.find('#ica--editor-companion-waitForDependencies').prop('checked', nextCompanion.waitForDependencies);
        editorEl.find('#ica--editor-companion-groupCadence').val(nextCompanion.groupCadence ?? '');
        updateCompanionBatchAgentOptions(nextCompanion.batchAgentIds);
        updateCompanionContextRecipientOptions(nextCompanion.contextRecipientAgentIds);
        updateCompanionDependencyOptions(nextCompanion.dependencies);
        editorEl.find('#ica--editor-companion-rawPrompt').prop('checked', nextCompanion.rawPrompt);
        updateCompanionEditorVisibility();
    }

    editorEl.find('#ica--editor-category').on('change', () => {
        updateTrackerBuilderVisibility();
        updateCompanionEditorVisibility();
        syncEditorViewSections();
    });
    editorEl.find('#ica--editor-execution, #ica--editor-companion-excludePrompt, #ica--editor-companion-feedbackEnabled, #ica--editor-companion-includeInChatHistory, #ica--editor-companion-includeAllChatHistory, #ica--editor-companion-chatHistoryPlacement, #ica--editor-chatroom-style, #ica--editor-director-voice').on('change', () => {
        updateCompanionEditorVisibility();
        syncEditorViewSections();
    });
    editorEl.find('#ica--editor-companion-batch').on('change', () => {
        updateCompanionBatchAgentOptions();
        updateCompanionEditorVisibility();
    });
    editorEl.find('#ica--editor-companion-sendContextToCompanions').on('change', () => {
        updateCompanionContextRecipientOptions();
        updateCompanionEditorVisibility();
    });
    editorEl.find('#ica--editor-chatroom-style').on('change', () => {
        const nextStyle = normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val());
        if (nextStyle !== CHATROOM_CUSTOM_STYLE_VALUE) {
            activeInspectedSiteId = nextStyle;
            renderChatroomSiteStudio({ syncTextarea: true });
        } else {
            renderChatroomCustomStyleStudio({ syncInputs: true });
        }
    });
    editorEl.find('#ica--chatroom-jump-to-sites').on('click', () => {
        activeEditorView = 'companion';
        syncEditorViewSections();
        const isCustom = normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val()) === CHATROOM_CUSTOM_STYLE_VALUE;
        const targetSelector = isCustom
            ? (editorChatroomCustomItems.length > 0 ? '#ica--editor-chatroom-custom-name' : '#ica--chatroom-custom-add')
            : '#ica--editor-chatroom-site-prompt';
        const target = editorEl.find(targetSelector)[0];
        if (target instanceof HTMLElement) {
            target.scrollIntoView?.({ block: 'nearest' });
            target.focus();
        }
    });
    editorEl.find('#ica--chatroom-site-pills').on('click', '.ica--chatroom-site-pill', function () {
        const siteId = String(this.dataset.siteId ?? '').trim();
        if (!siteId || !getChatroomBuiltinStyle(siteId)) return;
        activeInspectedSiteId = siteId;
        renderChatroomSiteStudio({ syncTextarea: true });
    });
    editorEl.find('#ica--chatroom-site-pills').on('keydown', '.ica--chatroom-site-pill', function (event) {
        const pills = editorEl.find('#ica--chatroom-site-pills .ica--chatroom-site-pill').toArray();
        const index = pills.indexOf(this);
        if (index < 0) return;
        let nextIndex = index;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % pills.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + pills.length) % pills.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = pills.length - 1;
        else return;

        stopEvent(event);
        const nextPill = pills[nextIndex];
        const nextSiteId = String(nextPill?.dataset?.siteId ?? '').trim();
        if (!nextSiteId) return;
        activeInspectedSiteId = nextSiteId;
        renderChatroomSiteStudio({ syncTextarea: true });
        editorEl.find(`#ica--chatroom-site-pills .ica--chatroom-site-pill[data-site-id="${nextSiteId}"]`).trigger('focus');
    });
    editorEl.find('#ica--editor-chatroom-site-prompt').on('input', function () {
        const siteId = activeInspectedSiteId;
        if (!getChatroomBuiltinStyle(siteId)) return;
        const normalizedValue = normalizeChatroomSitePromptText(this.value);
        const defaultValue = normalizeChatroomSitePromptText(getDefaultChatroomSitePrompt(siteId));
        if (!normalizedValue || normalizedValue === defaultValue) {
            delete editorChatroomSitePrompts[siteId];
        } else {
            editorChatroomSitePrompts[siteId] = normalizedValue;
        }
        markEditorDirty();
        renderChatroomSiteStudio({ syncTextarea: false });
    });
    editorEl.find('#ica--chatroom-site-set-active').on('click', () => {
        if (!getChatroomBuiltinStyle(activeInspectedSiteId)) return;
        editorEl.find('#ica--editor-chatroom-style').val(activeInspectedSiteId).trigger('change');
        markEditorDirty();
    });
    editorEl.find('#ica--chatroom-site-reset-one').on('click', () => {
        if (!isChatroomSitePromptCustomized({ chatroomSitePrompts: editorChatroomSitePrompts }, activeInspectedSiteId)) return;
        delete editorChatroomSitePrompts[activeInspectedSiteId];
        markEditorDirty();
        renderChatroomSiteStudio({ syncTextarea: true });
    });
    editorEl.find('#ica--chatroom-site-reset-all').on('click', () => {
        if (getCustomizedChatroomSiteIds({ chatroomSitePrompts: editorChatroomSitePrompts }).length === 0) return;
        editorChatroomSitePrompts = {};
        markEditorDirty();
        renderChatroomSiteStudio({ syncTextarea: true });
    });
    editorEl.find('#ica--chatroom-custom-add').on('click', () => {
        if (editorChatroomCustomItems.length >= CHATROOM_CUSTOM_STYLES_MAX_ITEMS) return;
        const existingNames = new Set(editorChatroomCustomItems.map(item => normalizeChatroomCustomStyleName(item.name).toLowerCase()));
        let baseName = 'New Style';
        let suffix = 2;
        while (existingNames.has(baseName.toLowerCase())) {
            baseName = `New Style ${suffix}`;
            suffix += 1;
        }
        editorChatroomCustomItems.push({ name: baseName, prompt: '' });
        selectedCustomStyleIndex = editorChatroomCustomItems.length - 1;
        markEditorDirty();
        renderChatroomCustomStyleStudio({ syncInputs: true });
        const nameInput = editorEl.find('#ica--editor-chatroom-custom-name')[0];
        if (nameInput instanceof HTMLInputElement) {
            nameInput.focus();
            nameInput.select();
        }
    });
    editorEl.find('#ica--chatroom-custom-list').on('click', '.ica--chatroom-custom-pill', function () {
        const index = Number(this.dataset.customIndex);
        if (!Number.isInteger(index) || index < 0 || index >= editorChatroomCustomItems.length) return;
        selectedCustomStyleIndex = index;
        const chosenName = normalizeChatroomCustomStyleName(editorChatroomCustomItems[index]?.name);
        renderChatroomCustomStyleStudio({ syncInputs: true, preferredActiveName: chosenName });
    });
    editorEl.find('#ica--editor-chatroom-custom-style-name').on('change', function () {
        const chosenName = normalizeChatroomCustomStyleName(this.value).toLowerCase();
        const foundIndex = editorChatroomCustomItems.findIndex(item => normalizeChatroomCustomStyleName(item.name).toLowerCase() === chosenName);
        if (foundIndex >= 0) {
            selectedCustomStyleIndex = foundIndex;
            renderChatroomCustomStyleStudio({ syncInputs: true, preferredActiveName: this.value });
        }
    });
    editorEl.find('#ica--editor-chatroom-custom-name').on('input', function () {
        const item = editorChatroomCustomItems[selectedCustomStyleIndex];
        if (!item) return;
        const previousActive = normalizeChatroomCustomStyleName(editorEl.find('#ica--editor-chatroom-custom-style-name').val()).toLowerCase();
        const wasActive = Boolean(item.name && item.name.trim().toLowerCase() === previousActive);
        item.name = normalizeChatroomCustomStyleName(this.value);
        markEditorDirty();
        renderChatroomCustomStyleStudio({
            syncInputs: false,
            preferredActiveName: wasActive || !previousActive ? item.name : '',
        });
    });
    editorEl.find('#ica--editor-chatroom-custom-name').on('blur', function () {
        const item = editorChatroomCustomItems[selectedCustomStyleIndex];
        if (!item) return;
        if (this.value !== item.name) {
            this.value = item.name;
        }
    });
    editorEl.find('#ica--editor-chatroom-custom-prompt').on('input', function () {
        const item = editorChatroomCustomItems[selectedCustomStyleIndex];
        if (!item) return;
        item.prompt = normalizeChatroomCustomStylePrompt(this.value);
        const previousActive = normalizeChatroomCustomStyleName(editorEl.find('#ica--editor-chatroom-custom-style-name').val());
        markEditorDirty();
        renderChatroomCustomStyleStudio({
            syncInputs: false,
            preferredActiveName: previousActive || item.name,
        });
    });
    editorEl.find('#ica--chatroom-custom-delete').on('click', () => {
        if (selectedCustomStyleIndex < 0 || selectedCustomStyleIndex >= editorChatroomCustomItems.length) return;
        editorChatroomCustomItems.splice(selectedCustomStyleIndex, 1);
        if (selectedCustomStyleIndex >= editorChatroomCustomItems.length) {
            selectedCustomStyleIndex = editorChatroomCustomItems.length - 1;
        }
        markEditorDirty();
        renderChatroomCustomStyleStudio({ syncInputs: true });
    });
    editorEl.find('#ica--editor-chatroom-custom-styles').on('input', function () {
        editorChatroomCustomItems = parseChatroomCustomStylesText(this.value).map(item => ({ ...item }));
        selectedCustomStyleIndex = editorChatroomCustomItems.length > 0 ? 0 : -1;
        renderChatroomCustomStyleStudio({ syncInputs: true, skipBackingWrite: true });
    });
    editorEl.find('#ica--editor-director-custom-voices').on('input', updateDirectorCustomVoiceOptions);
    editorOrderInput.on('input change', syncCompanionOrderInput);
    companionOrderInput.on('input change', syncPrimaryOrderInputFromCompanion);
    updateTrackerBuilderVisibility();
    renderChatroomSiteStudio({ syncTextarea: true });
    renderChatroomCustomStyleStudio({ syncInputs: true });
    updateChatroomExtraCharacterOptions();
    updateDirectorCustomVoiceOptions();
    updateCompanionBatchAgentOptions();
    updateCompanionContextRecipientOptions();
    updateCompanionDependencyOptions();
    updateCompanionOutputTargetOptions();
    updateCompanionEditorVisibility();
    syncEditorViewSections();
    syncCompanionOrderInput();

    // Show/hide sections based on phase
    function updatePhaseVisibility() {
        const availability = getEditorSectionAvailability({
            companion: isEditorCompanionExecution(),
            phase: editorEl.find('#ica--editor-phase').val(),
            category: editorEl.find('#ica--editor-category').val(),
            feedback: Boolean(editorEl.find('#ica--editor-companion-feedbackEnabled').prop('checked')) || isEditorKeptNotesBlock(),
        });
        editorEl.find('#ica--injection-section').toggle(availability.placement);
        editorEl.find('#ica--before-mode-controls').prop('hidden', !availability.before);
        editorEl.find('#ica--postprocess-section').toggle(availability.reply);
        updatePreProcessVisibility();
        return availability;
    }
    editorEl.find('#ica--editor-phase').on('change', () => {
        updatePhaseVisibility();
        syncEditorViewSections();
    });

    function updatePreProcessVisibility() {
        const phase = editorEl.find('#ica--editor-phase').val();
        const preGenerationVisible = !isEditorCompanionExecution() && (phase === 'pre' || phase === 'both');
        const preMode = editorEl.find('#ica--editor-pre-mode').val()?.toString() || 'inject';
        const applyMode = editorEl.find('#ica--editor-pre-applyMode').val()?.toString() || 'replace';
        const interceptVisible = preGenerationVisible && preMode === 'intercept';

        editorEl.find('#ica--pre-intercept-options').toggle(interceptVisible);
        editorEl.find('#ica--pre-injection-note').toggle(preGenerationVisible && preMode !== 'intercept');
        editorEl.find('#ica--pre-wrap-position-row').toggle(interceptVisible && (applyMode === 'wrap' || applyMode === 'patch'));
        editorEl.find('#ica--pre-wrap-options').toggle(interceptVisible && applyMode === 'wrap');
        editorEl.find('#ica--pre-patch-options').toggle(interceptVisible && applyMode === 'patch');
    }
    editorEl.find('#ica--editor-pre-mode, #ica--editor-pre-applyMode').on('change', updatePreProcessVisibility);
    updatePhaseVisibility();

    // Show/hide post-process options
    function updatePPVisibility() {
        const promptEnabled = editorEl.find('#ica--editor-pp-promptEnabled').prop('checked');
        editorEl.find('#ica--pp-prompt-options').toggle(promptEnabled);

        const runOnCompanionOutputs = editorEl.find('#ica--editor-pp-runOnCompanionOutputs').prop('checked');
        editorEl.find('#ica--pp-companion-target-options').toggle(runOnCompanionOutputs);

        const enabled = editorEl.find('#ica--editor-pp-enabled').prop('checked');
        editorEl.find('#ica--pp-options').toggle(enabled);

        const type = editorEl.find('#ica--editor-pp-type').val();
        editorEl.find('#ica--pp-extract').toggle(type === 'extract');
        editorEl.find('#ica--pp-append').toggle(type === 'append');
    }
    editorEl.find('#ica--editor-pp-promptEnabled, #ica--editor-pp-runOnCompanionOutputs, #ica--editor-pp-enabled, #ica--editor-pp-type').on('change', updatePPVisibility);
    updatePPVisibility();

    editorEl.find('#ica--tracker-builder-generate').on('click', editorAiAction(async requestOptions => {
        const formatText = editorEl.find('#ica--tracker-builder-format').val()?.toString() ?? '';
        if (!parseTrackerFormat(formatText)) {
            toastr.warning('Paste a tracker example with at least one opening tag like [TRACKER|Field].');
            return;
        }

        const currentPrompt = editorEl.find('#ica--editor-prompt').val()?.toString() ?? '';
        const agentName = editorEl.find('#ica--editor-name').val()?.toString().trim() ?? '';
        const description = editorEl.find('#ica--editor-description').val()?.toString().trim() ?? '';
        const rulesText = editorEl.find('#ica--tracker-builder-rules').val()?.toString() ?? '';
        const styleNotes = editorEl.find('#ica--tracker-builder-style').val()?.toString() ?? '';
        const connectionProfile = editorEl.find('#ica--editor-connectionProfile').val()?.toString() || '';

        const generationToast = toastr.info('Generating tracker kit...', '', { timeOut: 0, extendedTimeOut: 0 });

        let generatedKit;
        try {
            generatedKit = await generateTrackerKitWithAI({
                agentName,
                description,
                currentPrompt,
                formatText,
                rulesText,
                styleNotes,
                connectionProfile,
                requestOptions,
            });
        } finally {
            toastr.clear(generationToast);
        }
        assertEditorRequest(requestOptions);

        let latestGeneratedKit = generatedKit;
        let previewOpen = true;
        const trackerPreviewPopup = new Popup(buildTrackerPreviewPopupContent(latestGeneratedKit, formatText), POPUP_TYPE.CONFIRM, '', {
            okButton: 'Apply',
            cancelButton: 'Discard',
            customButtons: [
                {
                    text: 'Regenerate',
                    icon: 'fa-rotate',
                    tooltip: 'Regenerate the tracker kit using the extra instructions in this preview.',
                    action: async (event) => {
                        const button = event.currentTarget;
                        if (!(button instanceof HTMLElement) || button.getAttribute('aria-disabled') === 'true') {
                            return;
                        }

                        const extraInstructions = $(trackerPreviewPopup.content).find('#ica--tracker-builder-extra-instructions').val()?.toString().trim() ?? '';
                        button.setAttribute('aria-disabled', 'true');
                        button.classList.add('disabled');
                        const regenerationToast = toastr.info('Regenerating tracker kit...', '', { timeOut: 0, extendedTimeOut: 0 });

                        try {
                            assertEditorRequest(requestOptions);
                            const regeneratedKit = await generateTrackerKitWithAI({
                                agentName,
                                description,
                                currentPrompt: latestGeneratedKit.prompt || currentPrompt,
                                formatText,
                                rulesText,
                                styleNotes,
                                connectionProfile,
                                extraInstructions,
                                requestOptions,
                            });
                            assertEditorRequest(requestOptions);
                            if (!previewOpen) return;
                            latestGeneratedKit = regeneratedKit;
                            trackerPreviewPopup.content.innerHTML = '';
                            $(trackerPreviewPopup.content).append(buildTrackerPreviewPopupContent(latestGeneratedKit, formatText, extraInstructions));
                            toastr.success('Regenerated tracker preview.');
                        } catch (error) {
                            if (previewOpen) toastr.error(escapeHtml(shownError(error)));
                        } finally {
                            toastr.clear(regenerationToast);
                            button.removeAttribute('aria-disabled');
                            button.classList.remove('disabled');
                        }
                    },
                },
            ],
            wide: true,
            large: true,
            onClose: () => { previewOpen = false; },
        });
        const previewResult = await trackerPreviewPopup.show();

        if (previewResult !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }
        assertEditorRequest(requestOptions);

        if (!agentName && latestGeneratedKit.name) {
            editorEl.find('#ica--editor-name').val(latestGeneratedKit.name);
        }

        if (!description && latestGeneratedKit.description) {
            editorEl.find('#ica--editor-description').val(latestGeneratedKit.description);
        }

        editorEl.find('#ica--editor-category').val('tracker').trigger('change');
        editorEl.find('#ica--editor-phase').val(latestGeneratedKit.phase).trigger('change');
        editorEl.find('#ica--editor-prompt').val(latestGeneratedKit.prompt);
        editorEl.find('#ica--editor-pp-promptEnabled').prop('checked', false);
        editorEl.find('#ica--editor-pp-enabled').prop('checked', true);
        editorEl.find('#ica--editor-pp-type').val('extract');
        editorEl.find('#ica--editor-pp-extractPattern').val(latestGeneratedKit.postProcess.extractPattern);
        editorEl.find('#ica--editor-pp-extractVariable').val(latestGeneratedKit.postProcess.extractVariable);
        editorEl.find('#ica--editor-pp-appendText').val('');
        regexScripts = latestGeneratedKit.regexScripts.map(script => normalizeRegexScript(structuredClone(script)));
        updatePPVisibility();
        renderRegexList();
        markEditorDirty();

        toastr.success(
            latestGeneratedKit.usedFallback
                ? 'Built a starter tracker kit. Review and tweak it before saving.'
                : 'Applied generated tracker kit. Review and save when ready.',
        );
    }));

    editorEl.find('#ica--editor-companion-maker').on('click', editorAiAction(async requestOptions => {
        const currentPrompt = editorEl.find('#ica--editor-prompt').val()?.toString() || '';
        const agentName = editorEl.find('#ica--editor-name').val()?.toString().trim() || '';
        const description = editorEl.find('#ica--editor-description').val()?.toString().trim() || '';
        const connectionProfile = editorEl.find('#ica--editor-connectionProfile').val()?.toString() || '';
        const makerForm = $(`
            <div class="ica--companion-edit-popup">
                <div class="ica--regex-note">Describe the side note this companion should produce. Existing name, description, and prompt text will be used as extra context.</div>
                <textarea id="ica--companion-maker-goal" class="text_pole textarea_compact" rows="8" placeholder="Example: Watch for continuity issues, unresolved promises, location changes, and character state shifts."></textarea>
            </div>
        `);
        attachTextareaFullscreen(makerForm);
        const makerResult = await new Popup(makerForm, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Generate Companion',
            cancelButton: 'Cancel',
            wide: true,
        }).show();

        if (makerResult !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }
        assertEditorRequest(requestOptions);

        const goalText = makerForm.find('#ica--companion-maker-goal').val()?.toString().trim() || '';
        if (!goalText && !currentPrompt.trim() && !description) {
            toastr.warning('Describe what this companion should watch for.');
            return;
        }

        const generationToast = toastr.info('Generating companion...', '', { timeOut: 0, extendedTimeOut: 0 });

        let generatedKit;
        try {
            generatedKit = await generateCompanionKitWithAI({
                agentName,
                description,
                currentPrompt,
                goalText,
                connectionProfile,
                requestOptions,
            });
        } finally {
            toastr.clear(generationToast);
        }
        assertEditorRequest(requestOptions);

        const generatedCompanion = getCompanionConfig({ companion: generatedKit.companion });
        const previewHtml = $(`
            <div class="ica--regex-editor">
                ${generatedKit.usedFallback ? '<div class="ica--regex-note"><strong>Starter companion used.</strong> The response had an invalid format. Review this local starter before applying it.</div>' : ''}
                <div class="ica--editor-section ica--regex-subsection">
                    <strong data-i18n-ignore>${escapeHtml(displayAgentName(generatedKit))}</strong>
                    <div class="ica--regex-note" data-i18n-ignore>${escapeHtml(generatedKit.description)}</div>
                </div>
                <div class="ica--editor-section ica--regex-subsection">
                    <strong>Prompt</strong>
                    <pre style="white-space:pre-wrap;max-height:260px;overflow-y:auto;padding:10px;border:1px solid var(--SmartThemeBorderColor);border-radius:8px;" data-i18n-ignore>${escapeHtml(generatedKit.prompt)}</pre>
                </div>
                <div class="ica--editor-section ica--regex-subsection">
                    <strong>Settings</strong>
                    <div class="ica--regex-note" data-i18n-ignore>${escapeHtml(describeGeneratedCompanionSettings(generatedCompanion))}</div>
                </div>
            </div>
        `);
        const previewResult = await new Popup(previewHtml, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Apply',
            cancelButton: 'Discard',
            wide: true,
            large: true,
        }).show();

        if (previewResult !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }
        assertEditorRequest(requestOptions);

        if (!agentName && !nameInput.val()?.toString().trim() && generatedKit.name) {
            nameInput.val(generatedKit.name);
            companionStarterName = generatedKit.companionStarterName === true;
        }
        if (!description && generatedKit.description) {
            editorEl.find('#ica--editor-description').val(generatedKit.description);
        }
        if (editorEl.find('#ica--editor-category').val()?.toString() === 'custom') {
            editorEl.find('#ica--editor-category').val('companion').trigger('change');
        }
        editorEl.find('#ica--editor-execution').val('companion').trigger('change');
        editorEl.find('#ica--editor-phase').val('post').trigger('change');
        editorEl.find('#ica--editor-prompt').val(generatedKit.prompt);
        const currentCompanion = readCompanionConfigFromEditor(editorEl);
        writeCompanionConfigToEditor({
            ...generatedKit.companion,
            includeInChatHistory: currentCompanion.includeInChatHistory,
            chatHistoryDepth: currentCompanion.chatHistoryDepth,
            includeAllChatHistory: currentCompanion.includeAllChatHistory,
            chatHistoryPlacement: currentCompanion.chatHistoryPlacement,
            chatHistoryInsertDepth: currentCompanion.chatHistoryInsertDepth,
            keepInChatHistoryWhenHostHidden: currentCompanion.keepInChatHistoryWhenHostHidden,
        });
        markEditorDirty();
        toastr.success('Applied generated companion. Review and save when ready.');
    }));

    function renderRegexList() {
        editorRevision++;
        editorRequest?.abort();
        const list = editorEl.find('#ica--regex-list');
        list.empty();

        if (regexScripts.length === 0) {
            list.append('<div class="ica--regex-empty">No regex scripts yet. Add one or load bundled template regex.</div>');
            return;
        }

        for (const [index, script] of regexScripts.entries()) {
            const item = $(`
                <div class="ica--regex-item">
                    <div class="ica--regex-item-main">
                        <div class="ica--regex-item-title">${escapeHtml(script.scriptName || 'Regex Script')}</div>
                        <div class="ica--regex-item-meta">${escapeHtml(describeRegexScript(script))}</div>
                        <div class="ica--regex-item-pattern">${escapeHtml(script.findRegex)}</div>
                    </div>
                    <div class="ica--regex-item-actions">
                        <button type="button" class="ica--card-btn ica--regex-up" title="Move up"><i class="fa-solid fa-arrow-up"></i></button>
                        <button type="button" class="ica--card-btn ica--regex-down" title="Move down"><i class="fa-solid fa-arrow-down"></i></button>
                        <button type="button" class="ica--card-btn ica--regex-edit" title="Edit regex" aria-label="Edit regex"><i class="fa-solid fa-pen-to-square"></i></button>
                        <button type="button" class="ica--card-btn caution ica--regex-delete" title="Delete regex" aria-label="Delete regex"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
            `);

            item.find('.ica--regex-edit').on('click', async () => {
                const updatedScript = await openRegexScriptEditor(script);
                if (updatedScript) {
                    regexScripts[index] = updatedScript;
                    editorDirty = true;
                    renderRegexList();
                }
            });

            item.find('.ica--regex-up').on('click', () => {
                if (index === 0) return;
                [regexScripts[index - 1], regexScripts[index]] = [regexScripts[index], regexScripts[index - 1]];
                renderRegexList();
            });

            item.find('.ica--regex-down').on('click', () => {
                if (index >= regexScripts.length - 1) return;
                [regexScripts[index + 1], regexScripts[index]] = [regexScripts[index], regexScripts[index + 1]];
                renderRegexList();
            });

            item.find('.ica--regex-delete').on('click', () => {
                regexScripts.splice(index, 1);
                renderRegexList();
            });

            list.append(item);
        }
    }

    editorEl.find('#ica--regex-note').text(
        bundledRegexScripts.length > 0
            ? formatInterfaceCount('ica_ships_regex', bundledRegexScripts.length, { translate, getCurrentLocale })
            : 'Attach ST-style regex scripts that run when this agent activates.',
    );

    if (bundledRegexScripts.length > 0) {
        editorEl.find('#ica--regex-resetTemplate').show();
        editorEl.find('#ica--regex-resetTemplate').on('click', () => {
            regexScripts = bundledRegexScripts.map(script => structuredClone(script));
            renderRegexList();
            toastr.success('Loaded bundled template regex.');
        });
    }

    editorEl.find('#ica--regex-add').on('click', async () => {
        const newScript = await openRegexScriptEditor();
        if (newScript) {
            regexScripts.push(newScript);
            renderRegexList();
        }
    });
    renderRegexList();

    // Refine with AI button
    editorEl.find('#ica--editor-refine').on('click', editorAiAction(async requestOptions => {
        const currentPrompt = editorEl.find('#ica--editor-prompt').val()?.toString() || '';
        const category = editorEl.find('#ica--editor-category').val()?.toString() || 'custom';
        const phase = editorEl.find('#ica--editor-phase').val()?.toString() || 'pre';
        const connectionProfile = editorEl.find('#ica--editor-connectionProfile').val()?.toString() || '';
        const refined = await refinePromptWithAI(currentPrompt, category, phase, connectionProfile, requestOptions);
        assertEditorRequest(requestOptions);
        if (refined) {
            editorEl.find('#ica--editor-prompt').val(refined).trigger('input');
            markEditorDirty();
        }
    }));

    editorEl.find('#ica--editor-preview-prompt').on('click', async () => {
        const previewAgent = {
            ...agent,
            name: editorEl.find('#ica--editor-name').val()?.toString().trim() || agent.name,
            category: editorEl.find('#ica--editor-category').val()?.toString() || agent.category,
            execution: isEditorCompanionExecution() ? 'companion' : 'inline',
            phase: editorEl.find('#ica--editor-phase').val()?.toString() || agent.phase,
            preProcess: {
                ...getAgentPreProcess(agent),
                mode: editorEl.find('#ica--editor-pre-mode').val()?.toString() || 'inject',
                interceptTiming: editorEl.find('#ica--editor-pre-interceptTiming').val()?.toString() === 'post-main-generation'
                    ? 'post-main-generation'
                    : 'pre-generation',
            },
        };
        await previewPreGenerationPrompt(previewAgent, editorEl.find('#ica--editor-prompt').val()?.toString() || '');
    });

    editorEl.find('#ica--editor-companion-preview-feedback').on('click', async () => {
        const previewAgent = {
            ...agent,
            name: editorEl.find('#ica--editor-name').val()?.toString().trim() || agent.name,
            category: editorEl.find('#ica--editor-category').val()?.toString() || agent.category,
            execution: 'companion',
            companion: readCompanionConfigFromEditor(editorEl, agent),
        };
        await previewCompanionFeedbackPrompt(previewAgent, exclusionInput.prop('checked'));
    });

    if (autoOpenCompanionMaker) {
        setTimeout(() => editorEl.find('#ica--editor-companion-maker').trigger('click'), 50);
    }

    function applyEditorObjectives(settings, sourceTemplateId) {
        const identity = resolvePlotCompassStamp(getPlotCompassStamp(editorEl[0])) ?? plotCompassIdentity;
        if (sourceTemplateId === PLOT_COMPASS_TEMPLATE_ID) {
            return setPlotCompassObjectives(applyPendingPlotCompassRenames(settings), identity,
                readPlotCompassControls(editorEl.find('#ica--plot-compass-objective-row')[0]));
        }
        if (sourceTemplateId === TROPE_GUARD_TEMPLATE_ID) {
            const { lists, autoRewrite } = readTropeGuardControls(editorEl.find('#ica--trope-guard-row')[0]);
            return setTropeGuardLists(applyPendingPlotCompassRenames(settings), identity, lists, { autoRewrite });
        }
        return settings;
    }

    function readAgentEditorDraft(baseAgent) {
        const agent = structuredClone(baseAgent);
        agent.name = nameInput.val().toString().trim() || 'Untitled Agent';
        if (companionStarterName && agent.name === DEFAULT_COMPANION_NAME) agent.companionStarterName = true;
        else delete agent.companionStarterName;
        agent.category = editorEl.find('#ica--editor-category').val().toString();
        agent.execution = agent.category === 'companion' || editorEl.find('#ica--editor-execution').val()?.toString() === 'companion'
            ? 'companion'
            : 'inline';
        agent.phase = editorEl.find('#ica--editor-phase').val().toString();
        agent.description = editorEl.find('#ica--editor-description').val().toString().trim();
        agent.favorite = editorEl.find('#ica--editor-favorite').prop('checked');
        agent.connectionProfile = editorEl.find('#ica--editor-connectionProfile').val()?.toString() || '';
        agent.modelOverride = editorEl.find('#ica--editor-modelOverride').val()?.toString().trim() || '';
        agent.prompt = editorEl.find('#ica--editor-prompt').val().toString();
        agent.companion = readCompanionConfigFromEditor(editorEl, agent);
        agent.settings = agent.settings && typeof agent.settings === 'object' && !Array.isArray(agent.settings)
            ? { ...agent.settings }
            : {};
        const sourceTemplateId = String(agent.sourceTemplateId ?? '').trim();
        if (sourceTemplateId === CHATROOM_TEMPLATE_ID) {
            agent.settings.chatroomStyle = normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val());
            const normalizedSitePrompts = normalizeChatroomSitePrompts(editorChatroomSitePrompts);
            if (Object.keys(normalizedSitePrompts).length > 0) {
                agent.settings.chatroomSitePrompts = normalizedSitePrompts;
            } else {
                delete agent.settings.chatroomSitePrompts;
            }
            const normalizedCustomItems = normalizeChatroomCustomStyleItems(editorChatroomCustomItems);
            if (normalizedCustomItems.length > 0) {
                agent.settings.chatroomCustomStyleItems = normalizedCustomItems;
            } else {
                delete agent.settings.chatroomCustomStyleItems;
            }
            agent.settings.chatroomCustomStyles = serializeChatroomCustomStylesText(normalizedCustomItems)
                || normalizeChatroomCustomStylesText(editorEl.find('#ica--editor-chatroom-custom-styles').val());
            agent.settings.chatroomCustomStyleName = normalizeChatroomCustomStyleName(editorEl.find('#ica--editor-chatroom-custom-style-name').val());
            agent.settings.chatroomExtraCharacterAvatars = normalizeChatroomExtraCharacterAvatars(editorEl.find('#ica--editor-chatroom-extra-character-avatars').val());
            delete agent.settings.chatroomCustomStyle;
        }
        if (sourceTemplateId === DIRECTORS_COMMENTARY_TEMPLATE_ID) {
            agent.settings.directorCommentaryVoice = normalizeDirectorCommentaryVoice(editorEl.find('#ica--editor-director-voice').val());
            agent.settings.directorCommentaryCustomVoices = normalizeDirectorCustomVoices(editorEl.find('#ica--editor-director-custom-voices').val());
            agent.settings.directorCommentaryCustomVoiceName = normalizeDirectorCustomVoiceName(editorEl.find('#ica--editor-director-custom-voice-name').val());
            delete agent.settings.directorCommentaryCustomVoice;
        }
        agent.settings = applyEditorObjectives(agent.settings, sourceTemplateId);
        if (sourceTemplateId === LENGTH_TRIMMER_TEMPLATE_ID) {
            agent.settings.lengthTarget = editorEl.find('#ica--editor-length-target').val()?.toString().trim() || DEFAULT_LENGTH_TARGET;
        }
        if (sourceTemplateId === TRANSLATOR_TEMPLATE_ID) {
            agent.settings.targetLanguage = editorEl.find('#ica--editor-target-language').val()?.toString().trim() || DEFAULT_TARGET_LANGUAGE;
        }

        agent.injection.position = Number(editorEl.find('#ica--editor-position').val());
        agent.injection.depth = Number(editorEl.find('#ica--editor-depth').val());
        agent.injection.role = Number(editorEl.find('#ica--editor-role').val());
        agent.injection.order = Number(editorEl.find('#ica--editor-order').val());
        agent.injection.scan = editorEl.find('#ica--editor-scan').prop('checked');
        agent.preProcess = {
            ...getAgentPreProcess(agent),
            mode: editorEl.find('#ica--editor-pre-mode').val()?.toString() === 'intercept' ? 'intercept' : 'inject',
            interceptTiming: editorEl.find('#ica--editor-pre-interceptTiming').val()?.toString() === 'post-main-generation'
                ? 'post-main-generation'
                : 'pre-generation',
            applyMode: ['replace', 'wrap', 'patch'].includes(editorEl.find('#ica--editor-pre-applyMode').val()?.toString())
                ? editorEl.find('#ica--editor-pre-applyMode').val().toString()
                : 'replace',
            wrapPosition: editorEl.find('#ica--editor-pre-wrapPosition').val()?.toString() === 'before' ? 'before' : 'after',
            wrapPrefix: editorEl.find('#ica--editor-pre-wrapPrefix').val()?.toString() ?? '',
            wrapSuffix: editorEl.find('#ica--editor-pre-wrapSuffix').val()?.toString() ?? '',
            patchStartTag: editorEl.find('#ica--editor-pre-patchStartTag').val()?.toString() || DEFAULT_PRE_PROCESS.patchStartTag,
            patchEndTag: editorEl.find('#ica--editor-pre-patchEndTag').val()?.toString() || DEFAULT_PRE_PROCESS.patchEndTag,
            maxTokens: Number(editorEl.find('#ica--editor-pre-maxTokens').val()) || DEFAULT_AGENT_MAX_TOKENS,
        };

        agent.postProcess.enabled = editorEl.find('#ica--editor-pp-enabled').prop('checked');
        agent.postProcess.type = editorEl.find('#ica--editor-pp-type').val().toString();
        agent.postProcess.extractPattern = editorEl.find('#ica--editor-pp-extractPattern').val().toString();
        agent.postProcess.extractVariable = editorEl.find('#ica--editor-pp-extractVariable').val().toString();
        agent.postProcess.appendText = editorEl.find('#ica--editor-pp-appendText').val().toString();
        agent.postProcess.promptTransformEnabled = editorEl.find('#ica--editor-pp-promptEnabled').prop('checked');
        agent.postProcess.promptTransformShowNotifications = editorEl.find('#ica--editor-pp-promptShowNotifications').prop('checked');
        agent.postProcess.promptTransformMode = editorEl.find('#ica--editor-pp-promptMode').val()?.toString() === 'append' ? 'append' : 'rewrite';
        agent.postProcess.promptTransformMaxTokens = Number(editorEl.find('#ica--editor-pp-promptMaxTokens').val()) || DEFAULT_AGENT_MAX_TOKENS;
        agent.postProcess.promptTransformContextMessages = normalizePromptTransformContextMessages(editorEl.find('#ica--editor-pp-promptContextMessages').val());
        agent.postProcess.promptTransformSkipUserMessages = editorEl.find('#ica--editor-pp-promptSkipUserMessages').prop('checked');
        agent.regexScripts = regexScripts.map(script => normalizeRegexScript(script));
        agent.conditions.runOnImpersonate = editorEl.find('#ica--editor-pp-runOnImpersonate').prop('checked');
        agent.conditions.runOnCompanionOutputs = editorEl.find('#ica--editor-pp-runOnCompanionOutputs').prop('checked');
        agent.conditions.companionOutputTargetAgentIds = normalizeStringIdList(editorEl.find('#ica--editor-pp-companionTargets').val());

        agent.conditions.triggerProbability = Number(editorEl.find('#ica--editor-probability').val());
        const kwText = editorEl.find('#ica--editor-keywords').val().toString();
        agent.conditions.triggerKeywords = kwText ? kwText.split(',').map(s => s.trim()).filter(Boolean) : [];

        const genTypes = [];
        if (editorEl.find('#ica--editor-type-normal').prop('checked')) genTypes.push('normal');
        if (editorEl.find('#ica--editor-type-continue').prop('checked')) genTypes.push('continue');
        if (editorEl.find('#ica--editor-type-impersonate').prop('checked')) genTypes.push('impersonate');
        if (editorEl.find('#ica--editor-type-quiet').prop('checked')) genTypes.push('quiet');
        agent.conditions.generationTypes = genTypes;
        const groupMembers = runForEditor.read();
        if (groupMembers) agent.conditions.groupMembers = groupMembers;
        else delete agent.conditions.groupMembers;

        return agent;
    }

    // Compare the form with its own initial values, including defaults supplied
    // by controls. A preference edit alone must not normalise the saved Agent.
    let savedDraft = null;
    let savedAgentEdits = false;
    async function saveEditorChanges(draft, draftState, excluded) {
        if (!savedAgentIsCurrent()) throw new Error(uiText('The agent or account changed. Reopen the editor before saving.'));
        if (draftState !== savedDraft) {
            lockBundledAgentCustomization(draft, template);
            await saveAgent(draft, {
                isCurrent: () => !editorClosed && accountIsCurrent(),
                updateSettings: settings => applyEditorObjectives(applyPendingPlotCompassRenames(settings), String(draft.sourceTemplateId ?? '').trim()),
            });
            keepPlotCompassControlsEdited(editorEl[0]);
            savedDraft = draftState;
            savedAgentEdits = true;
            savedAgentIsCurrent = captureAgentSaveGuard([draft.id]);
            if (isCompanionAgent(draft) && await syncCompanionChatHistoryConfig(draft) > 0) {
                saveChatDebounced({ deferBackup: false });
            }
            refreshRegexSnapshotsForAgent(draft.id);
            renderAgentList();
            refreshCompanionPanel();
            refreshCompanionCards();
            updateCompanionButtonVisibility();
            notifyTaroGuide();
        }
        if (isCompanionAgent(draft) && excluded !== savedExclusion) {
            const changed = await setCompanionPromptExcluded(draft.id, excluded, { isCurrent: () => !editorClosed && accountIsCurrent() });
            savedExclusion = excluded;
            if (changed) await refreshSavedAgents([]);
        }
    }

    editorEl.on('input', '#ica--editor-prompt', function () {
        const error = editorEl.find('#ica--editor-save-error');
        if (this.value.trim() && error.attr('data-error-kind') === 'validation') error.prop('hidden', true).text('');
    });
    let saving = false;
    editorEl.on('input change', 'input, select, textarea', event => {
        if (event.originalEvent?.isTrusted) markEditorDirty();
    });
    editorEl[0].addEventListener('click', event => {
        if (event.isTrusted && event.target.closest?.('.ica--regex-up, .ica--regex-down, .ica--regex-delete, #ica--regex-add, #ica--regex-resetTemplate')) markEditorDirty();
    }, true);
    const popup = new Popup(editorEl, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save',
        cancelButton: 'Cancel',
        allowVerticalScrolling: true,
        wide: true,
        // Phones get a full-screen editor from style.css; the large preset would cap it at 90% with !important.
        large: !window.matchMedia?.('(max-width: 768px)').matches,
        onClosing: async instance => {
            if (saving) return false;
            if (instance.result !== POPUP_RESULT.AFFIRMATIVE) {
                if (!editorDirty) return true;
                const discard = await Popup.show.confirm('Discard changes?', '<p>Your changes to this agent have not been saved.</p>',
                    { okButton: 'Discard', cancelButton: 'Keep editing' });
                return discard === POPUP_RESULT.AFFIRMATIVE;
            }
            const errorElement = editorEl.find('#ica--editor-save-error');
            errorElement.prop('hidden', true).text('').removeAttr('data-error-kind');
            const draft = readAgentEditorDraft(agent);
            const draftState = JSON.stringify(draft);
            const companion = isEditorCompanionExecution();
            const phase = editorEl.find('#ica--editor-phase').val();
            const needsPrompt = companion
                || (['pre', 'both'].includes(phase) && editorEl.find('#ica--editor-pre-mode').val() === 'intercept')
                || (!companion && editorEl.find('#ica--editor-pp-promptEnabled').prop('checked'));
            if (draftState !== savedDraft && needsPrompt && !draft.prompt.trim()) {
                errorElement.text('Add instructions before saving this agent.').attr('data-error-kind', 'validation').prop('hidden', false);
                activeEditorView = 'basics';
                syncEditorViewSections();
                editorEl.find('#ica--editor-prompt').trigger('focus');
                return false;
            }
            if (companion && String(agent.sourceTemplateId ?? '').trim() === CHATROOM_TEMPLATE_ID) {
                const customIssues = getChatroomCustomStyleIssues(editorChatroomCustomItems);
                if (customIssues.length > 0) {
                    const editingCustomStyle = normalizeChatroomStyle(editorEl.find('#ica--editor-chatroom-style').val()) === CHATROOM_CUSTOM_STYLE_VALUE;
                    if (editingCustomStyle) {
                        const firstIssue = customIssues[0];
                        selectedCustomStyleIndex = firstIssue.index;
                        renderChatroomCustomStyleStudio({ syncInputs: true });
                        errorElement.text('Finish or delete incomplete custom styles before saving.').attr('data-error-kind', 'validation').prop('hidden', false);
                        activeEditorView = 'companion';
                        syncEditorViewSections();
                        const focusSelector = firstIssue.kind === 'missing-prompt'
                            ? '#ica--editor-chatroom-custom-prompt'
                            : '#ica--editor-chatroom-custom-name';
                        editorEl.find(focusSelector).trigger('focus');
                        return false;
                    }
                    toastr.warning('Incomplete or duplicate custom styles were skipped while saving.');
                }
            }

            saving = true;
            editorRequest?.abort();
            const editableControls = editorEl.find('input:enabled, select:enabled, textarea:enabled, button:enabled');
            editableControls.prop('disabled', true);
            instance.dlg.setAttribute('aria-busy', 'true');
            const controls = [instance.okButton, instance.cancelButton, instance.closeButton].filter(Boolean);
            controls.forEach(control => {
                control.classList.add('disabled');
                control.setAttribute('aria-disabled', 'true');
            });
            instance.okButton.textContent = 'Saving';
            try {
                await saveEditorChanges(draft, draftState, exclusionInput.prop('checked'));
                return true;
            } catch (error) {
                console.error('Could not save agent:', error);
                const message = error.message ? shownError(error) : t`Try again.`;
                errorElement.text(savedAgentEdits ? t`Agent changes were saved. ${message}` : t`Your changes are still here. ${message}`).attr('data-error-kind', 'save').prop('hidden', false);
                errorElement[0]?.scrollIntoView({ block: 'nearest' });
                return false;
            } finally {
                saving = false;
                editableControls.prop('disabled', false);
                instance.dlg.removeAttribute('aria-busy');
                controls.forEach(control => {
                    control.classList.remove('disabled');
                    control.removeAttribute('aria-disabled');
                });
                instance.okButton.textContent = 'Save';
            }
        },
        onClose: () => {
            editorClosed = true;
            editorRequest?.abort();
            document.body.classList.remove('ica--editor-fullscreen-active');
        },
    });
    await decorateAgentControls(editorEl[0]);
    if (existingAgent) savedDraft = JSON.stringify(readAgentEditorDraft(agent));
    await popup.show();
}

// ===================== Template Browser =====================

/** Reads the small revision file so an unchanged bundled library can be skipped. */
async function readBundledCatalogueRevision() {
    try {
        const response = await fetch(getTemplateAssetUrl('revision.json'));
        if (!response.ok) return '';
        const data = await response.json();
        return typeof data?.revision === 'string' ? data.revision.trim() : '';
    } catch {
        return '';
    }
}

/**
 * Loads built-in template agents from the templates directory.
 */
async function loadTemplates() {
    if (templates.length > 0) return;
    templateLoad ??= fetchTemplates().finally(() => { templateLoad = null; });
    await templateLoad;
}

function loadDisplayNames() {
    return templates.length ? null : loadTemplates().then(() => templates.length > 0);
}

async function fetchTemplates() {
    templateLoadError = null;
    try {
        const [templateResponse, regexBundleResponse, groupResponse] = await Promise.all([
            fetch(getTemplateAssetUrl('index.json')),
            fetch(getTemplateAssetUrl('regex-bundles.json')),
            fetch(getTemplateAssetUrl('groups.json')),
        ]);

        if (!templateResponse.ok || !regexBundleResponse.ok || !groupResponse.ok) throw new Error('The complete template library is unavailable');
        const [rawTemplates, regexBundles, rawGroups] = await Promise.all([templateResponse.json(), regexBundleResponse.json(), groupResponse.json()]);
        if (!Array.isArray(rawTemplates) || !Array.isArray(rawGroups) || !regexBundles || typeof regexBundles !== 'object' || Array.isArray(regexBundles)) throw new Error('Invalid template library data');
        templateRegexBundles = regexBundles;
        const nextTemplates = rawTemplates
            .filter(template => !REMOVED_BUNDLED_TEMPLATE_IDS.has(String(template?.id ?? '').trim()))
            .map(template => mergeTemplateDefaults(template));

        const builtinGroups = rawGroups
            .filter(group => !REMOVED_BUNDLED_GROUP_IDS.has(String(group?.id ?? '').trim()))
            .map(group => ({
                ...group,
                agentTemplateIds: Array.isArray(group?.agentTemplateIds)
                    ? group.agentTemplateIds.filter(id => !REMOVED_BUNDLED_TEMPLATE_IDS.has(String(id ?? '').trim()))
                    : [],
            }));
        loadBuiltinGroups(builtinGroups);
        templates = nextTemplates;
    } catch (e) {
        templates = [];
        templateRegexBundles = {};
        templateLoadError = e;
        console.warn('[InChatAgents] Failed to load templates:', e);
    }
}

/** Draws the library again when it is already on the page. One still being drawn reads the kits last, so it needs nothing. */
function redrawTemplateLibrary() {
    if (document.querySelector('#ica--libraryMount .ica--template-browser')) void renderTemplateLibraryPanel({ force: true });
}

/**
 * Renders the template library inline inside the Library workspace tab.
 */
async function renderTemplateLibraryPanel({ force = false } = {}) {
    const mount = document.getElementById('ica--libraryMount');
    if (!(mount instanceof HTMLElement)) return;
    if (!force && mount.querySelector('.ica--template-browser')) {
        templateLibraryRefresh?.();
        return;
    }
    if (templateBrowserOpening) return;
    templateBrowserOpening = true;
    mount.setAttribute('aria-busy', 'true');
    if (!mount.querySelector('.ica--template-browser')) {
        mount.innerHTML = '<div class="ica--empty-state ica--library-loading" role="status"><p>Loading library...</p></div>';
    }
    try {
        await loadTemplates();
    } finally {
        templateBrowserOpening = false;
        mount.removeAttribute('aria-busy');
    }

    const visibleTemplates = getVisibleTemplateBrowserTemplates();
    if (visibleTemplates.length === 0) {
        const message = templateLoadError ? 'Could not load the library. Try again.' : 'No templates available.';
        if (templateLoadError) {
            toastr.error(message);
        }
        const empty = $(`<div class="ica--template-empty" role="status"><p>${escapeHtml(message)}</p>${templateLoadError ? '<button type="button" class="menu_button ica--library-retry">Retry</button>' : ''}</div>`);
        empty.find('.ica--library-retry').on('click', () => {
            void renderTemplateLibraryPanel({ force: true });
        });
        $(mount).empty().append(empty);
        templateLibraryRefresh = null;
        return;
    }

    const wrapper = $('<div class="ica--template-browser"></div>');

    // Groups section
    const allGroups = getGroups();
    if (allGroups.length > 0) {
        const groupSection = $('<details class="ica--template-section ica--library-kits"></details>');
        groupSection.append('<summary>Starter kits</summary>');
        groupSection.append('<p class="ica--template-section-desc">Install a complete set of agents at once. Existing agents are kept.</p>');

        const groupGrid = $('<div class="ica--group-grid"></div>');
        for (const group of allGroups) {
            const count = group.agentTemplateIds.length + (group.customAgents?.length ?? 0);
            const countLabel = formatLocalizedCount(count, getCurrentLocale(), {
                one: () => translate('${0} agent', 'scoped.ica.kit_agent_one'),
                many: () => translate('${0} agents', 'scoped.ica.kit_agent_many'),
            });
            const card = $(`
                <div class="ica--group-card">
                    <div class="ica--group-card-header">
                        <strong${group.builtin ? '' : ' data-i18n-ignore'}>${escapeHtml(group.name)}</strong>
                        <span class="ica--card-pill" data-i18n-ignore>${escapeHtml(countLabel)}</span>
                    </div>
                    <div class="ica--group-card-desc"${group.builtin ? '' : ' data-i18n-ignore'}>${escapeHtml(group.description)}</div>
                    <div class="ica--group-card-actions">
                        <button type="button" class="ica--card-btn ica--grp-apply"><i class="fa-solid fa-download"></i> Install kit</button>
                        ${!group.builtin ? '<button type="button" class="ica--card-btn ica--grp-delete caution"><i class="fa-solid fa-trash"></i></button>' : ''}
                    </div>
                </div>
            `);

            card.find('.ica--grp-apply').on('click', async event => {
                stopEvent(event);
                await applyGroup(group);
                renderTemplateResults();
            });

            card.find('.ica--grp-delete').on('click', agentAction(async event => {
                stopEvent(event);
                const move = await confirmDelete({
                    today: () => new Popup(`Delete starter kit "${escapeHtml(group.name)}"? Agents you already installed from it stay.`, POPUP_TYPE.CONFIRM).show(),
                    ask: { title: t`Move the starter kit ${group.name} to the Litterbox?`, lines: [t`Agents you already installed from it stay.`], gone: { kind: 'agent-group', label: group.name } },
                });
                if (!move || !await deleteGroup(group.id, { move })) return;
                card.remove();
                if (!await move.offerUndo()) toastr.success(`Deleted starter kit "${group.name}".`);
            }));

            groupGrid.append(card);
        }

        // "Create Group" card
        const createCard = $(`
            <button type="button" class="ica--group-card ica--group-card-create">
                <strong><i class="fa-solid fa-plus"></i> Create custom kit</strong>
                <span class="ica--group-card-desc">Save your current agents as a reusable kit.</span>
            </button>
        `);
        createCard.on('click', async () => {
            await createCustomGroup();
            void renderTemplateLibraryPanel({ force: true });
        });
        groupGrid.append(createCard);

        groupSection.append(groupGrid);
        wrapper.append(groupSection);
    }

    // Individual templates section
    const tplSection = $('<div class="ica--template-section"></div>');

    const categoryOrder = getTemplateBrowserCategoryOrder(visibleTemplates);
    let selectedCategory = categoryOrder.includes(templateBrowserSelectedCategory) ? templateBrowserSelectedCategory : '';
    const filterBar = $(`
        <aside class="ica--template-filter-bar ica--manage-nav" aria-label="Template filters">
            <input type="text" class="text_pole ica--template-search" aria-label="Search templates" placeholder="Search templates…" value="${escapeHtml(templateBrowserSearchValue)}" />
            <div class="ica--template-pill-row ica--agent-tabs" aria-label="Template categories"></div>
        </aside>
    `);
    const pillRow = filterBar.find('.ica--template-pill-row');
    const templateResults = $('<div class="ica--template-results"></div>');
    const allPill = $(`
        <button type="button" class="ica--template-pill ica--agent-tab is-active" data-category="">
            <i class="fa-solid fa-layer-group fa-fw" aria-hidden="true"></i>
            <span>All</span>
            <span class="ica--agent-tab-count">0</span>
        </button>
    `);
    pillRow.append(allPill);

    for (const category of categoryOrder) {
        const catInfo = AGENT_CATEGORIES[category] || AGENT_CATEGORIES.custom;
        pillRow.append(`
            <button type="button" class="ica--template-pill ica--agent-tab" data-category="${escapeHtml(category)}">
                <i class="fa-solid ${catInfo.icon} fa-fw" aria-hidden="true"></i>
                <span>${escapeHtml(getTemplateCategoryLabel(category))}</span>
                <span class="ica--agent-tab-count">0</span>
            </button>
        `);
    }

    function buildTemplateCard(tpl) {
        const regexCount = getTemplateRegexCount(tpl);
        const alreadyAdded = hasMatchingAgentSnapshot(buildAgentFromTemplate(tpl), getAgents());
        const addedBadge = alreadyAdded
            ? '<span class="ica--card-pill"><i class="fa-solid fa-check fa-xs"></i> Added</span>'
            : '';
        const card = $(`
            <div class="ica--template-card${alreadyAdded ? ' ica--template-card--added' : ''}" data-id="${escapeHtml(tpl.id)}">
                <div class="ica--template-card-header">
                    <span class="ica--template-card-name">${escapeHtml(tpl.name)} <span class="ica--card-pill ica--card-pill--version">v${escapeHtml(getTemplateVersionValue(tpl))}</span></span>
                </div>
                <div class="ica--template-card-description">${escapeHtml(tpl.description)}</div>
                <div class="ica--template-card-badges">
                    ${addedBadge}
                    ${regexCount > 0 ? `<span class="ica--card-pill"><i class="fa-solid fa-wand-magic-sparkles fa-xs"></i> ${buildRegexTemplateLabel(regexCount)}</span>` : ''}
                </div>
                <button type="button" class="menu_button ica--template-add">${alreadyAdded ? 'Add another' : 'Add agent'}</button>
            </div>
        `);

        const addButton = card.find('.ica--template-add');
        addButton.on('click', async event => {
            stopEvent(event);
            const label = addButton.text();
            addButton.prop('disabled', true).attr('aria-busy', 'true').text('Adding');
            try {
                const newAgent = buildAgentFromTemplate(tpl);
                if (!await confirmDuplicateAgentAddition(newAgent, getAgents())) return;
                await saveAgent(newAgent);
                renderAgentList();
                renderTemplateResults();
                notifyTaroGuide();
                toastr.success(`Added "${tpl.name}" to your agents.`);
            } catch (error) {
                console.error('Failed to add agent template:', error);
                toastr.error('Could not add this agent. Please try again.');
            } finally {
                addButton.prop('disabled', false).removeAttr('aria-busy').text(label);
            }
        });

        return card;
    }

    function appendTemplateGrid(parent, templateList) {
        const grid = $('<div class="ica--template-grid"></div>');
        for (const tpl of templateList) {
            grid.append(buildTemplateCard(tpl));
        }
        parent.append(grid);
    }

    function updateTemplatePills(searchTerm) {
        const searchedTemplates = filterTemplates(visibleTemplates, { searchTerm });
        const countsByCategory = new Map();
        for (const template of searchedTemplates) {
            countsByCategory.set(template.category, (countsByCategory.get(template.category) ?? 0) + 1);
        }

        pillRow.find('.ica--template-pill').each(function () {
            const category = $(this).attr('data-category') || '';
            const count = category ? countsByCategory.get(category) ?? 0 : searchedTemplates.length;
            $(this).toggleClass('is-active', category === selectedCategory);
            $(this).attr('aria-pressed', String(category === selectedCategory));
            $(this).find('.ica--agent-tab-count').text(count);
        });
    }

    function renderTemplateCategorySection(category, categoryTemplates, searchActive) {
        const catInfo = AGENT_CATEGORIES[category] || AGENT_CATEGORIES.custom;
        const categorySection = $(`
            <div class="ica--template-category-section">
                <div class="ica--template-category-title">
                    <i class="fa-solid ${catInfo.icon}"></i>
                    <span>${escapeHtml(getTemplateCategoryLabel(category))}</span>
                    <span class="ica--template-category-count">${categoryTemplates.length}</span>
                </div>
            </div>
        `);
        const categoryDescription = getTemplateCategoryDescription(category);
        if (categoryDescription) {
            categorySection.append($('<p class="ica--template-category-description"></p>').text(categoryDescription));
        }

        const subcategories = getTemplateSubcategoriesForCategory(category);
        if (searchActive || subcategories.length === 0) {
            appendTemplateGrid(categorySection, searchActive ? sortTemplatesByName(categoryTemplates) : categoryTemplates);
            return categorySection;
        }

        const knownSubcategoryIds = new Set(subcategories.map(([subcategoryId]) => subcategoryId));
        const directTemplates = categoryTemplates.filter(template => !knownSubcategoryIds.has(String(template.subcategory ?? '').trim()));
        if (directTemplates.length > 0) {
            appendTemplateGrid(categorySection, directTemplates);
        }

        for (const [subcategoryId, subcategory] of subcategories) {
            const subgroupTemplates = categoryTemplates.filter(template => String(template.subcategory ?? '').trim() === subcategoryId);
            if (subgroupTemplates.length === 0) {
                continue;
            }

            const subgroupLabel = subcategoryId === 'prose-quality'
                ? translate('Prose', 'scoped.ica.library_prose', { fallbackKey: 'Prose' })
                : translate(subcategory.label);
            categorySection.append(`
                <div class="ica--template-subgroup-title">
                    <i class="fa-solid ${subcategory.icon}"></i>
                    <span data-i18n-ignore>${escapeHtml(subgroupLabel)}</span>
                    <span>${subgroupTemplates.length}</span>
                </div>
            `);
            appendTemplateGrid(categorySection, subgroupTemplates);
        }

        return categorySection;
    }

    function renderTemplateResults() {
        cancelDebounce(renderTemplateResultsDebounced);
        // Same marker as the agent list: a rendered filter, not a pending debounce.
        wrapper.attr('data-rendered-search', String(filterBar.find('.ica--template-search').val() ?? ''));
        const searchTerm = filterBar.find('.ica--template-search').val()?.toString() ?? '';
        templateBrowserSearchValue = searchTerm;
        templateBrowserSelectedCategory = selectedCategory;
        const filteredTemplates = filterTemplates(visibleTemplates, {
            searchTerm,
            category: selectedCategory,
        });
        const searchActive = Boolean(searchTerm.trim());
        wrapper.find('.ica--library-kits').prop('hidden', searchActive || Boolean(selectedCategory));

        updateTemplatePills(searchTerm);
        templateResults.empty();

        if (filteredTemplates.length === 0) {
            const empty = $('<div class="ica--template-empty" role="status"><p>No templates match these filters.</p><button type="button" class="menu_button">Clear filters</button></div>');
            empty.find('button').on('click', () => {
                selectedCategory = '';
                filterBar.find('.ica--template-search').val('');
                showFilteredTemplates();
            });
            templateResults.append(empty);
            return;
        }

        for (const category of categoryOrder) {
            const categoryTemplates = filteredTemplates.filter(template => template.category === category);
            if (categoryTemplates.length === 0) {
                continue;
            }

            templateResults.append(renderTemplateCategorySection(category, categoryTemplates, searchActive));
        }
    }

    // The page is the only scroller, so a shorter list can leave the reader far below its first card.
    function showFilteredTemplates() {
        renderTemplateResults();
        const results = templateResults[0];
        // A search can still be pending when the user leaves the Library; leave the other tab alone.
        if (!results.getClientRects().length) return;
        const scroller = results.closest('.sb-shell-panel-scroller');
        const nav = scroller?.querySelector('.ica--workspace-nav');
        if (!nav) return;
        const hidden = results.getBoundingClientRect().top - nav.getBoundingClientRect().bottom - 8; // the filter column's gap
        if (hidden < 0) scroller.scrollTop += hidden;
    }

    const renderTemplateResultsDebounced = debounce(showFilteredTemplates, debounce_timeout.short);
    filterBar.find('.ica--template-search').on('input', renderTemplateResultsDebounced);
    pillRow.on('click', '.ica--template-pill', function () {
        selectedCategory = $(this).attr('data-category') || '';
        showFilteredTemplates();
    });

    const layout = $('<div class="ica--library-layout"></div>');
    const content = $('<div class="ica--library-content"></div>');
    content.append(wrapper.find('.ica--library-kits'));
    tplSection.append(templateResults);
    content.append(tplSection);
    layout.append(filterBar, content);
    wrapper.append(layout);
    $(mount).empty().append(wrapper);
    templateLibraryRefresh = () => {
        if (wrapper[0]?.isConnected) {
            renderTemplateResults();
        }
    };
    renderTemplateResults();
}

/**
 * Switches to the Library workspace tab and ensures its templates are loaded.
 */
async function openTemplateBrowser() {
    setAgentWorkspaceView('library');
    await renderTemplateLibraryPanel();
}

/**
 * Applies a group -- adds all its template agents that aren't already present.
 * @param {import('./agent-store.js').AgentGroup} group
 */
async function applyGroup(group) {
    const snapshots = group.agentTemplateIds.map(id => {
        const template = findTemplateById(id);
        const source = template ? { ...buildAgentFromTemplate(template), id } : getAgentById(id);
        if (!source) throw new Error(formatLocaleSlots(uiText('Kit agent ${0} is unavailable. Reload the library before trying again.'), id));
        return source;
    }).concat(group.customAgents ?? []);
    const added = await installAgentGroup(group, snapshots);
    renderAgentList();
    const unresolved = getUnresolvedAgentReferences(added);
    if (unresolved.length) toastr.warning(`Some links refer to agents outside this kit: ${unresolved.join(', ')}`);
    if (added.length > 0) {
        toastr.success(`Installed "${group.name}" with ${added.length} new agent(s).`);
    } else {
        toastr.info(t`"${group.name}" is already applied.`);
    }
}

/**
 * Creates a custom group from the user's current agents.
 */
async function createCustomGroup() {
    const currentAgents = getVisibleInChatAgents();
    if (currentAgents.length === 0) {
        toastr.info('No agents to put in a kit. Add some agents first.');
        return;
    }

    const html = $(`
        <div style="display:flex;flex-direction:column;gap:12px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
                <strong>Kit name</strong>
                <input type="text" id="ica--grp-name" class="text_pole" placeholder="My starter kit" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
                <strong>Description</strong>
                <input type="text" id="ica--grp-desc" class="text_pole" placeholder="What this kit is for" />
            </label>
            <div>
                <strong>Select agents to include:</strong>
                <div id="ica--grp-agents" style="max-height:300px;overflow-y:auto;margin-top:6px;display:flex;flex-direction:column;gap:2px;"></div>
            </div>
        </div>
    `);

    const agentList = html.find('#ica--grp-agents');
    for (const agent of currentAgents) {
        agentList.append(`
            <label class="checkbox_label">
                <input type="checkbox" value="${escapeHtml(agent.id)}" checked />
                <span>${escapeHtml(agent.name)}</span>
            </label>
        `);
    }

    const result = await new Popup(html, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Create kit',
        cancelButton: 'Cancel',
        wide: true,
    }).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE) return;

    const name = html.find('#ica--grp-name').val()?.toString().trim();
    if (!name) {
        toastr.warning('Please enter a kit name.');
        return;
    }

    const selectedIds = [];
    html.find('#ica--grp-agents input:checked').each(function () {
        selectedIds.push($(this).val());
    });

    if (selectedIds.length === 0) {
        toastr.warning('Select at least one agent.');
        return;
    }

    const selectedAgents = selectedIds
        .map(id => getAgentById(String(id)))
        .filter(Boolean);

    const group = createDefaultGroup();
    group.name = name;
    group.description = html.find('#ica--grp-desc').val()?.toString().trim() || '';
    group.agentTemplateIds = [];
    group.customAgents = selectedAgents.map(agent => {
        const snapshot = structuredClone(agent);
        snapshot.enabled = false;
        return snapshot;
    });
    group.builtin = false;

    if (group.agentTemplateIds.length === 0 && group.customAgents.length === 0) {
        toastr.warning('Could not make a starter kit from the selected agents.');
        return;
    }

    await saveGroup(group);

    toastr.success(`Created starter kit "${name}" with ${selectedIds.length} agent(s).`);
}

// ===================== Import / Export =====================

/**
 * Handles file import.
 * @param {Event} event
 */
async function handleImport(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
        const text = await file.text();
        const data = JSON.parse(text);
        const imported = await importAgents(data);
        renderAgentList();
        notifyTaroGuide();
        toastr.success(`Imported ${imported.length} agent(s).`);
        const unresolved = getUnresolvedAgentReferences(imported);
        if (unresolved.length) toastr.warning(`Some imported links refer to unavailable agents: ${unresolved.join(', ')}`);
    } catch (e) {
        toastr.error(t`Could not import the kit: ${shownError(e)}`);
    }

    // Reset file input so the same file can be imported again
    event.target.value = '';
}

/**
 * Exports all agents to a JSON file.
 */
function handleExportAll() {
    const agents = getVisibleInChatAgents();
    if (agents.length === 0) {
        toastr.info('No agents to export.');
        return;
    }
    const data = {
        ...exportAllAgents(),
        agents,
    };
    download(JSON.stringify(data, null, 2), 'in-chat-agents.json', 'application/json');
}

// ===================== Utilities =====================

function normalizeMultilineInput(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}

function toTitleCase(value) {
    return String(value ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, char => char.toUpperCase());
}

function slugifyIdentifier(value, fallback = 'tracker_data') {
    const slug = String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/^agent_/i, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

    return slug || fallback;
}

function escapeRegexPattern(value) {
    return escapeRegex(String(value ?? ''));
}

function parseTrackerFormat(formatText) {
    const normalized = normalizeMultilineInput(formatText);
    if (!normalized) {
        return null;
    }

    const lines = normalized
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

    const openLine = lines.find(line => /^\[[^\]]+\]$/.test(line) && !/^\[\/[^\]]+\]$/.test(line));
    if (!openLine) {
        return null;
    }

    const closeLine = [...lines].reverse().find(line => /^\[\/[^\]]+\]$/.test(line)) ?? '';
    const openInner = openLine.slice(1, -1).trim();
    const openParts = openInner.split('|').map(part => part.trim());
    const tagToken = openParts[0] ?? '';
    const closeTag = closeLine
        ? closeLine.slice(2, -1).trim()
        : (tagToken.includes(':') ? tagToken.split(':')[0].trim() : tagToken);
    const baseTag = (closeTag || tagToken.split(':')[0] || tagToken || 'TRACKER').trim();

    return {
        normalized,
        lines,
        openLine,
        closeLine,
        tagToken,
        closeTag,
        baseTag,
        headerFields: openParts.slice(1).filter(Boolean),
        bodyLines: lines.filter(line => line !== openLine && (!closeLine || line !== closeLine)),
    };
}

function buildTrackerPromptScaffold(agentName, description, definition, rulesText) {
    const title = agentName?.trim() || `${toTitleCase(definition.baseTag)} Tracker`;
    const descriptionText = description?.trim()
        || `Track ${toTitleCase(definition.baseTag).toLowerCase()} changes when they become relevant.`;
    const customRules = normalizeMultilineInput(rulesText)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => line.startsWith('-') ? line : `- ${line}`);

    const ruleLines = [
        '- Keep the opening and closing tags exactly as shown.',
        definition.headerFields.length > 0
            ? `- Keep the pipe-separated field order exactly as shown: ${definition.headerFields.join(' | ')}.`
            : '',
        definition.bodyLines.length > 0
            ? '- Preserve any extra body lines or labels exactly as shown, and do not leave required lines empty.'
            : '',
        '- Only emit this tracker when it becomes relevant or meaningfully changes.',
        ...customRules,
    ].filter(Boolean);

    return [
        `### ${title}`,
        descriptionText,
        'Use this EXACT format:',
        definition.normalized,
        'Rules:',
        ...ruleLines,
    ].join('\n');
}

function buildGenericTrackerRegexScript(definition, trackerTitle) {
    const openToken = escapeRegexPattern(definition.tagToken);
    const closeToken = escapeRegexPattern(definition.closeTag || definition.baseTag);
    const headerCaptures = definition.headerFields.map(() => '([^|\\]]+)').join('\\|');
    const openPattern = definition.headerFields.length > 0
        ? `\\[${openToken}\\|${headerCaptures}\\]`
        : `\\[${openToken}\\]`;
    const bodyPattern = definition.closeLine
        ? `\\n*([\\s\\S]*?)(?:\\n*\\[\\/${closeToken}\\])(?=\\n|$)`
        : '(?:\\n*([\\s\\S]*?))?(?=\\n|$)';
    const bodyGroupIndex = definition.headerFields.length + 1;
    const bodyLabel = definition.bodyLines.find(line => line.includes(':'))?.split(':')[0]?.trim() || 'Details';
    const summaryValue = definition.headerFields.length > 0
        ? '<span style="opacity:0.82">·</span> <span style="color:#f8f8f2">$1</span>'
        : '';
    const fieldGrid = definition.headerFields.length > 0
        ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:8px;margin-bottom:${definition.bodyLines.length > 0 ? '10px' : '0'}">${definition.headerFields.map((field, index) => `
                <div style="padding:8px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(159,195,239,0.18);border-radius:8px">
                    <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#9fc3ef;margin-bottom:4px">${escapeHtml(field)}</div>
                    <div style="color:#f8f8f2;font-size:11px">$${index + 1}</div>
                </div>
            `).join('')}</div>`
        : '';
    const bodyBlock = `
        <div style="padding:9px 11px;background:rgba(255,255,255,0.04);border-left:3px solid #7ba3d4;border-radius:8px;white-space:pre-line">
            <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#9fc3ef;margin-bottom:4px">${escapeHtml(bodyLabel)}</div>
            <div style="color:#f8f8f2">$${bodyGroupIndex}</div>
        </div>
    `;

    return normalizeRegexScript({
        scriptName: `Render ${trackerTitle}`,
        findRegex: `/${openPattern}${bodyPattern}/g`,
        replaceString: `<details style="margin:10px 0"><summary style="padding:10px 13px;background:linear-gradient(135deg,rgba(21,26,34,0.97),rgba(43,78,126,0.68));border-radius:12px;border:1px solid rgba(123,163,212,0.5);box-shadow:0 10px 24px rgba(0,0,0,0.28);color:#9fc3ef;font-family:monospace;font-size:11px;cursor:pointer">${escapeHtml(trackerTitle)} ${summaryValue}</summary><div style="padding:13px;background:linear-gradient(180deg,rgba(20,22,28,0.97),rgba(34,37,46,0.96));border-radius:0 0 12px 12px;border:1px solid rgba(123,163,212,0.32);border-top:none;font-size:11px;line-height:1.68;color:#f8f8f2">${fieldGrid}${bodyBlock}</div></details>`,
        placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        substituteRegex: AGENT_REGEX_SUBSTITUTE.NONE,
        minDepth: null,
        maxDepth: null,
    });
}

function buildTrackerFallbackKit({ agentName, description, formatText, rulesText }) {
    const definition = parseTrackerFormat(formatText);
    if (!definition) {
        return null;
    }

    const trackerTitle = agentName?.trim() || `${toTitleCase(definition.baseTag)} Tracker`;
    const extractPattern = definition.closeLine
        ? `\\[${escapeRegexPattern(definition.tagToken)}(?:\\|[^\\]]*)?\\][\\s\\S]*?\\[\\/${escapeRegexPattern(definition.closeTag || definition.baseTag)}\\]`
        : `\\[${escapeRegexPattern(definition.tagToken)}(?:\\|[^\\]]*)?\\]`;

    return {
        name: trackerTitle,
        description: description?.trim() || `Custom ${toTitleCase(definition.baseTag).toLowerCase()} tracker`,
        phase: 'pre',
        prompt: buildTrackerPromptScaffold(agentName, description, definition, rulesText),
        postProcess: {
            enabled: true,
            type: 'extract',
            extractPattern,
            extractVariable: slugifyIdentifier(`${definition.baseTag}_data`),
        },
        regexScripts: [buildGenericTrackerRegexScript(definition, trackerTitle)],
        usedFallback: true,
    };
}

function extractJsonObject(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) {
        return '';
    }

    const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedMatch?.[1]) {
        return fencedMatch[1].trim();
    }

    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
        return trimmed.slice(start, end + 1).trim();
    }

    return trimmed;
}

function normalizeTrackerKitResponse(rawResult, fallbackKit) {
    const rawPostProcess = rawResult?.postProcess && typeof rawResult.postProcess === 'object'
        ? rawResult.postProcess
        : {};
    const normalizedScripts = Array.isArray(rawResult?.regexScripts)
        ? rawResult.regexScripts
            .map(script => normalizeRegexScript({
                ...script,
                placement: Array.isArray(script?.placement) && script.placement.length > 0
                    ? script.placement
                    : [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
                markdownOnly: script?.markdownOnly === undefined ? true : Boolean(script.markdownOnly),
                promptOnly: Boolean(script?.promptOnly),
                runOnEdit: script?.runOnEdit === undefined ? true : Boolean(script.runOnEdit),
            }))
            .filter(script => script.findRegex?.trim())
        : [];

    return {
        ...fallbackKit,
        name: typeof rawResult?.name === 'string' && rawResult.name.trim() ? rawResult.name.trim() : fallbackKit.name,
        description: typeof rawResult?.description === 'string' && rawResult.description.trim() ? rawResult.description.trim() : fallbackKit.description,
        phase: ['pre', 'post', 'both'].includes(String(rawResult?.phase)) ? String(rawResult.phase) : fallbackKit.phase,
        prompt: typeof rawResult?.prompt === 'string' && rawResult.prompt.trim() ? rawResult.prompt.trim() : fallbackKit.prompt,
        postProcess: {
            ...fallbackKit.postProcess,
            enabled: true,
            type: 'extract',
            extractPattern: typeof rawPostProcess.extractPattern === 'string' && rawPostProcess.extractPattern.trim()
                ? rawPostProcess.extractPattern.trim()
                : fallbackKit.postProcess.extractPattern,
            extractVariable: slugifyIdentifier(
                typeof rawPostProcess.extractVariable === 'string' && rawPostProcess.extractVariable.trim()
                    ? rawPostProcess.extractVariable.trim()
                    : fallbackKit.postProcess.extractVariable,
                fallbackKit.postProcess.extractVariable,
            ),
        },
        regexScripts: normalizedScripts.length > 0 ? normalizedScripts : fallbackKit.regexScripts,
        usedFallback: false,
    };
}

function buildTrackerHtmlPreviewNode(generatedKit, sampleText) {
    const sampleOutput = normalizeMultilineInput(sampleText);
    let renderedOutput = sampleOutput;
    let previewError = '';

    try {
        renderedOutput = withReadOnlyVariables(() => applyRegexScriptList(
            sampleOutput,
            generatedKit.regexScripts,
            AGENT_REGEX_PLACEMENT.AI_OUTPUT,
            {
                isMarkdown: true,
                substituteParamsFn: substituteParams,
            },
        ));
    } catch (error) {
        previewError = error instanceof Error ? error.message : String(error);
    }

    const hasRenderedPreview = Boolean(renderedOutput && renderedOutput !== sampleOutput && !previewError);
    const previewNode = $(`
        <div class="ica--editor-section ica--regex-subsection">
            <div class="ica--tracker-preview-heading">
                <strong>HTML Preview</strong>
                <span class="ica--tracker-preview-status">${hasRenderedPreview ? 'Rendered from sample' : 'No regex match'}</span>
            </div>
            <div class="ica--regex-note">Rendered from the pasted tracker format example, using the generated regex beautifier.</div>
            <div class="ica--tracker-preview-frame"></div>
            ${previewError ? `<div class="ica--regex-note">Preview failed: ${escapeHtml(previewError)}</div>` : ''}
            ${!hasRenderedPreview && !previewError ? '<div class="ica--regex-note">No generated regex matched the sample, so the raw tracker example is shown instead.</div>' : ''}
        </div>
    `);
    const previewFrame = previewNode.find('.ica--tracker-preview-frame').get(0);

    if (previewFrame) {
        // Model-generated regex output is untrusted: sanitise it the same way companion notes are.
        previewFrame.innerHTML = hasRenderedPreview
            ? sanitizeCompanionHtml(renderedOutput, { prefix: '.ica--tracker-preview-frame ' })
            : `<pre class="ica--tracker-preview-source">${escapeHtml(sampleOutput || '(empty tracker sample)')}</pre>`;
    }

    return previewNode;
}

function buildTrackerPreviewPopupContent(generatedKit, sampleText, extraInstructions = '') {
    const regexItems = generatedKit.regexScripts
        .map(script => `<li><strong>${escapeHtml(script.scriptName || 'Regex Script')}</strong><br><code>${escapeHtml(script.findRegex || '')}</code></li>`)
        .join('');
    const previewContent = $(`
        <div class="ica--regex-editor">
            ${generatedKit.usedFallback ? '<div class="ica--regex-note"><strong>Fallback scaffold used.</strong> The builder produced a safe starter kit locally because the AI response was unavailable or invalid. You can still apply and tweak it.</div>' : ''}
            <div class="ica--tracker-preview-slot"></div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Prompt</strong>
                <pre style="white-space:pre-wrap;max-height:220px;overflow-y:auto;padding:10px;border:1px solid var(--SmartThemeBorderColor);border-radius:8px;">${escapeHtml(generatedKit.prompt)}</pre>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Extraction</strong>
                <div class="ica--regex-note"><b>Variable:</b> <code>${escapeHtml(generatedKit.postProcess.extractVariable)}</code></div>
                <pre style="white-space:pre-wrap;max-height:120px;overflow-y:auto;padding:10px;border:1px solid var(--SmartThemeBorderColor);border-radius:8px;">${escapeHtml(generatedKit.postProcess.extractPattern)}</pre>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Regex Beautifiers</strong>
                <ul style="margin:0;padding-left:18px">${regexItems || '<li>No regex scripts generated.</li>'}</ul>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <label>Extra instructions for regeneration <small>(optional)</small>
                    <textarea id="ica--tracker-builder-extra-instructions" class="text_pole textarea_compact" rows="4" placeholder="Example: Make the card denser, use warmer colors, and put note text first."></textarea>
                </label>
                <div class="ica--regex-note">Use Regenerate to update the tracker kit and preview before applying it.</div>
            </div>
        </div>
    `);

    previewContent.find('.ica--tracker-preview-slot').replaceWith(buildTrackerHtmlPreviewNode(generatedKit, sampleText));
    previewContent.find('#ica--tracker-builder-extra-instructions').val(extraInstructions);
    attachTextareaFullscreen(previewContent);

    return previewContent;
}

function describeGeneratedCompanionSettings(companion) {
    const trigger = companion.trigger === 'manual' ? translate('Only when I run it') : translate('Automatically after replies');
    const display = companion.displayMode === 'panel' ? translate('Companion panel')
        : companion.displayMode === 'hidden' ? translate('Hidden') : translate('Under replies');
    const format = companion.format === 'html' ? translate('Safe HTML')
        : companion.format === 'text' ? translate('Plain text') : translate('Markdown');
    return formatLocaleSlots(translate('Trigger: ${0}. Display: ${1}. Format: ${2}. Context: ${3} messages. Max tokens: ${4}.', 'scoped.ica.generated_companion_settings'),
        trigger, display, format, companion.contextMessages, companion.maxTokens);
}

function buildCompanionFallbackKit({ agentName, description, currentPrompt, goalText }) {
    const chosenName = agentName?.trim();
    const goal = normalizeContentText(goalText || description || currentPrompt || 'watch for useful side notes').trim();
    const prompt = currentPrompt?.trim() || [
        'Read the latest assistant reply and recent context as a companion note taker.',
        `Goal: ${goal}`,
        'Write a concise side note for the user. Focus only on evidence present in the chat. Do not rewrite the assistant reply and do not invent new facts.',
        'Return markdown bullets. If there is nothing useful to add, write exactly: No companion note needed.',
    ].join('\n');

    return {
        name: chosenName || DEFAULT_COMPANION_NAME,
        companionStarterName: !chosenName,
        description: description?.trim() || 'Companion note saved under assistant replies',
        prompt,
        companion: getCompanionConfig({
            companion: {
                trigger: 'manual',
                displayMode: 'card',
                format: 'markdown',
                contextMessages: 10,
                includeHistory: true,
                historyDepth: 2,
                feedback: { enabled: false, depth: 1 },
                batch: false,
                maxTokens: MAX_AGENT_MAX_TOKENS,
            },
        }),
        usedFallback: true,
    };
}

function normalizeCompanionKitResponse(rawResult, fallbackKit) {
    const chosenName = typeof rawResult?.name === 'string' ? rawResult.name.trim() : '';
    return {
        ...fallbackKit,
        name: chosenName || fallbackKit.name,
        companionStarterName: !chosenName && fallbackKit.companionStarterName,
        description: typeof rawResult?.description === 'string' && rawResult.description.trim() ? rawResult.description.trim() : fallbackKit.description,
        prompt: typeof rawResult?.prompt === 'string' && rawResult.prompt.trim() ? rawResult.prompt.trim() : fallbackKit.prompt,
        companion: getCompanionConfig({ companion: rawResult?.companion ?? fallbackKit.companion }),
        usedFallback: false,
    };
}

async function generateCompanionKitWithAI({ agentName, description, currentPrompt, goalText, connectionProfile = '', requestOptions = {} }) {
    const fallbackKit = buildCompanionFallbackKit({ agentName, description, currentPrompt, goalText });
    const systemPrompt = `You build companion agents for Neconyan's in-chat agents extension. Return strict JSON only, with no markdown fences and no explanation.

The JSON shape must be:
{
  "name": "Companion name",
  "description": "Short description",
  "prompt": "Full companion prompt text",
  "companion": {
    "trigger": "auto",
    "displayMode": "card",
    "format": "markdown",
    "contextMessages": 10,
    "includeHistory": true,
    "historyDepth": 2,
    "feedback": { "enabled": false, "depth": 1 },
    "batch": false,
    "maxTokens": 64000
  }
}

Requirements:
- Companion agents run after the main assistant reply and save a separate note card.
- The prompt must never ask the model to rewrite or continue the assistant reply.
- Prefer concise markdown unless the user specifically needs HTML or plain text.
- Use trigger "manual" for occasional diagnostics and "auto" for notes that should run after most replies.
- Use displayMode "hidden" only when the note is mainly for feedback into future generations.
- Keep maxTokens between 512 and 64000. Use 64000 by default unless the user asks for a smaller, cheaper companion.`;

    const userPrompt = [
        `Agent name: ${agentName || '(blank)'}`,
        `Description: ${description || '(blank)'}`,
        '',
        'Companion goal:',
        goalText || '(none)',
        '',
        'Existing prompt text to preserve if useful:',
        currentPrompt || '(none)',
    ].join('\n');

    const rawResponse = await refineLLMCall(systemPrompt, userPrompt, connectionProfile, requestOptions);
    try {
        const parsedResponse = JSON.parse(extractJsonObject(rawResponse));
        return normalizeCompanionKitResponse(parsedResponse, fallbackKit);
    } catch (error) {
        console.warn('[InChatAgents] Custom companion generation fell back to local scaffold.', error);
        return fallbackKit;
    }
}

function getPreGenerationInterceptModeLabel(entry) {
    const mode = String(entry?.applyMode ?? 'replace');
    const afterReply = entry?.timing === 'post-main-generation';
    if (mode === 'wrap') {
        return afterReply ? translate('after reply wrap', 'scoped.ica.intercept_after_wrap') : translate('before reply wrap', 'scoped.ica.intercept_before_wrap');
    }
    if (mode === 'patch') {
        return afterReply ? translate('after reply patch', 'scoped.ica.intercept_after_patch') : translate('before reply patch', 'scoped.ica.intercept_before_patch');
    }
    return afterReply ? translate('after reply replace', 'scoped.ica.intercept_after_replace') : translate('before reply replace', 'scoped.ica.intercept_before_replace');
}

function parseChatInterceptSummaryMessages(value) {
    let parsed;
    try {
        parsed = JSON.parse(String(value ?? ''));
    } catch {
        return { ok: false, reason: 'parse-error' };
    }

    if (!Array.isArray(parsed)) {
        return { ok: false, reason: 'shape-error' };
    }

    const messages = [];
    for (const [index, message] of parsed.entries()) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            return { ok: false, reason: 'shape-error' };
        }

        if (typeof message.role !== 'string' || typeof message.content !== 'string'
            || Object.keys(message).some(key => key !== 'role' && key !== 'content')) {
            return { ok: false, reason: 'shape-error' };
        }

        messages.push({
            index,
            role: message.role,
            content: message.content,
        });
    }

    return { ok: true, messages };
}

export function summarizeChatInterceptChange(beforeText, afterText) {
    const beforeResult = parseChatInterceptSummaryMessages(beforeText);
    const afterResult = parseChatInterceptSummaryMessages(afterText);

    if (!beforeResult.ok) {
        return { ok: false, reason: beforeResult.reason };
    }

    if (!afterResult.ok) {
        return { ok: false, reason: afterResult.reason };
    }

    const beforeMessages = beforeResult.messages;
    const afterMessages = afterResult.messages;
    const matchedBefore = new Set();
    const matchedAfter = new Set();
    let previousMatch = -1;

    for (const beforeMessage of beforeMessages) {
        const afterMessage = afterMessages.find(candidate =>
            !matchedAfter.has(candidate.index) &&
            candidate.role === beforeMessage.role &&
            candidate.content === beforeMessage.content,
        );

        if (!afterMessage) {
            continue;
        }
        if (afterMessage.index < previousMatch) return { ok: false, reason: 'message-order' };
        previousMatch = afterMessage.index;

        matchedBefore.add(beforeMessage.index);
        matchedAfter.add(afterMessage.index);
    }

    const changes = [];
    for (const beforeMessage of beforeMessages) {
        if (matchedBefore.has(beforeMessage.index)) {
            continue;
        }

        const afterMessage = afterMessages[beforeMessage.index];
        if (!afterMessage || matchedAfter.has(afterMessage.index)) {
            continue;
        }

        matchedBefore.add(beforeMessage.index);
        matchedAfter.add(afterMessage.index);
        changes.push({
            changeKind: 'modified',
            role: afterMessage.role || beforeMessage.role,
            beforeIndex: beforeMessage.index,
            afterIndex: afterMessage.index,
            beforeContent: beforeMessage.content,
            afterContent: afterMessage.content,
        });
    }

    for (const beforeMessage of beforeMessages) {
        if (matchedBefore.has(beforeMessage.index)) {
            continue;
        }

        changes.push({
            changeKind: 'removed',
            role: beforeMessage.role,
            beforeIndex: beforeMessage.index,
            afterIndex: null,
            beforeContent: beforeMessage.content,
            afterContent: '',
        });
    }

    for (const afterMessage of afterMessages) {
        if (matchedAfter.has(afterMessage.index)) {
            continue;
        }

        changes.push({
            changeKind: 'added',
            role: afterMessage.role,
            beforeIndex: null,
            afterIndex: afterMessage.index,
            beforeContent: '',
            afterContent: afterMessage.content,
        });
    }

    const changeKindOrder = {
        removed: 0,
        modified: 1,
        added: 2,
    };
    changes.sort((left, right) => {
        const leftIndex = left.afterIndex ?? left.beforeIndex ?? 0;
        const rightIndex = right.afterIndex ?? right.beforeIndex ?? 0;
        if (leftIndex !== rightIndex) {
            return leftIndex - rightIndex;
        }

        return changeKindOrder[left.changeKind] - changeKindOrder[right.changeKind];
    });

    return { ok: true, changes };
}

function buildPreGenerationChatChangeMarkup(change) {
    let diffMarkup = '';
    if (change.changeKind === 'added') {
        diffMarkup = `<span class="ica-transform-diff-part--ins">${escapeHtml(change.afterContent)}</span>`;
    } else if (change.changeKind === 'removed') {
        diffMarkup = `<span class="ica-transform-diff-part--del">${escapeHtml(change.beforeContent)}</span>`;
    } else {
        diffMarkup = buildPromptTransformDiffMarkup(change.beforeContent, change.afterContent);
    }

    return `
        <div class="ica-preintercept-message-change">
            <div class="ica-preintercept-message-header">
                <span class="ica-preintercept-role">${escapeHtml(change.role || 'message')}</span>
                <span class="ica-preintercept-change-kind">${escapeHtml(change.changeKind)}</span>
            </div>
            <div class="ica-transform-diff">${diffMarkup}</div>
        </div>
    `;
}

function buildPreGenerationInterceptSummaryMarkup(entry) {
    const beforeText = entry.beforeText ?? '';
    const outputText = String(entry.outputText ?? '').trim();
    const afterText = entry.contextFormat === 'chat' && entry.status === 'error' && outputText
        ? outputText
        : entry.afterText ?? '';

    if (entry.contextFormat !== 'chat') {
        return `
            <div class="ica-transform-output-title">Prompt diff</div>
            <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
        `;
    }

    try {
        const summary = summarizeChatInterceptChange(beforeText, afterText);
        if (!summary.ok) {
            return `
                <div class="ica-preintercept-fallback-notice">Could not summarize chat messages; showing raw diff.</div>
                <div class="ica-transform-output-title">Context diff</div>
                <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
            `;
        }

        const changesMarkup = summary.changes.length > 0
            ? summary.changes.map(buildPreGenerationChatChangeMarkup).join('')
            : '<div class="ica-preintercept-empty">No effective change.</div>';

        return `
            <div class="ica-transform-output-title">Chat changes</div>
            ${changesMarkup}
        `;
    } catch (error) {
        console.warn('[InChatAgents] Failed to summarize pre-generation intercept history entry:', error);
        return `
            <div class="ica-preintercept-fallback-notice">Could not summarize chat messages; showing raw diff.</div>
            <div class="ica-transform-output-title">Context diff</div>
            <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
        `;
    }
}

function describePreGenerationInterceptStatus(entry) {
    if (String(entry.status ?? 'changed') === 'error') {
        return t`Error: ${localizeMessage(entry.error || 'unknown error')}`;
    }
    if (entry.contextFormat === 'chat') {
        return entry.changed ? t`Changed the chat message array` : t`No visible change to the chat message array`;
    }
    return entry.changed ? t`Changed the text prompt` : t`No visible change to the text prompt`;
}

function describeHistoryMode(mode) {
    switch (mode || 'replace') {
        case 'rewrite': return translate('rewrite', 'scoped.ica.mode_rewrite');
        case 'replace': return translate('replace', 'scoped.ica.mode_replace');
        case 'append': return translate('append', 'scoped.ica.mode_append');
        case 'continue': return translate('continue', 'scoped.ica.mode_continue');
        default: return String(mode);
    }
}

function buildPreGenerationInterceptEntryMarkup(entry, i) {
    const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
    const statusText = describePreGenerationInterceptStatus(entry);
    const modeLabel = getPreGenerationInterceptModeLabel(entry);
    const output = String(entry.outputText ?? '').trim();

    return `
        <div class="ica-transform-history-entry ica-preintercept-history-entry" data-index="${i}">
            <h5>${escapeHtml(entry.agentName || 'Agent')} <small>(${escapeHtml(modeLabel)})</small></h5>
            <small>${escapeHtml(timestamp)}${timestamp ? ' · ' : ''}${escapeHtml(statusText)}</small>
            ${buildPreGenerationInterceptSummaryMarkup(entry)}
            <details class="ica-preintercept-raw">
                <summary>Raw agent output</summary>
                <pre class="ica-transform-diff">${escapeHtml(output)}</pre>
            </details>
        </div>
    `;
}

async function openPromptTransformHistoryPopup(messageIndex) {
    if (!Number.isInteger(Number(messageIndex)) || !chat[messageIndex]) {
        return;
    }

    await showPromptTransformHistoryPopup(chat[Number(messageIndex)], Number(messageIndex));
}

/**
 * Shows a message's Agent document history. A live server draft is not in the
 * chat yet, so it opens read-only: Undo and Redo need the saved message.
 * @param {object} message Saved chat message or live draft
 * @param {number|null} messageIndex Chat index for Undo/Redo, or null for a draft
 * @param {{readOnly?: boolean}} [options]
 */
async function showPromptTransformHistoryPopup(message, messageIndex, { readOnly = false } = {}) {
    const preGenerationHistory = getPreGenerationInterceptHistoryForMessage(message);
    const history = getPromptTransformHistoryForMessage(message);
    if ((!Array.isArray(preGenerationHistory) || preGenerationHistory.length === 0) && (!Array.isArray(history) || history.length === 0)) {
        toastr.info('No agent document history available.');
        return;
    }

    const preGenerationEntries = preGenerationHistory.map(buildPreGenerationInterceptEntryMarkup).join('');
    const postGenerationEntries = history.map((entry, i) => {
        const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
        const name = !entry.agentId && entry.mode === 'continue' && entry.agentName === 'Continued'
            ? translate('Continued', 'scoped.ica.history_continued', { fallbackKey: 'Continued' }) : entry.agentName || translate('Agent');
        return `
            <div class="ica-transform-history-entry" data-index="${i}">
                <h5><span data-i18n-ignore>${escapeHtml(name)}</span> <small>(${escapeHtml(describeHistoryMode(entry.mode))})</small></h5>
                <small>${escapeHtml(`Order ${entry.order ?? 'n/a'} | Model: ${describeAgentRunModel(entry) || 'Current model'}`)}</small>
                <small>${timestamp}</small>
                <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(entry.beforeText ?? '', entry.afterText ?? '')}</div>
                ${readOnly ? '' : `<div class="ica-transform-actions">
                    <button class="ica-undo-btn menu_button" data-mesid="${messageIndex}">Undo</button>
                    <button class="ica-redo-btn menu_button" data-mesid="${messageIndex}">Redo</button>
                </div>`}
            </div>
        `;
    }).join('');

    const html = $(`<div class="ica-transform-history">
        ${preGenerationEntries ? `<section class="ica-transform-history-section"><h4>Generation Intercepts</h4>${preGenerationEntries}</section>` : ''}
        ${postGenerationEntries ? `<section class="ica-transform-history-section"><h4>Post-Generation Changes</h4>${postGenerationEntries}</section>` : ''}
    </div>`);

    // Undo/redo must act on the message this history was opened for, not whatever
    // occupies that index after a chat switch or deletion.
    const historyMessage = message;
    const isHistoryTargetCurrent = idx => chat[idx] === historyMessage;

    html.find('.ica-undo-btn').on('click', async function () {
        const idx = Number($(this).data('mesid'));
        if (!isHistoryTargetCurrent(idx)) {
            toastr.warning('The chat changed; reopen the history for this message.');
            return;
        }
        if (await undoPromptTransform(idx)) {
            toastr.success('Transform undone.');
        } else {
            toastr.warning('Could not undo the change.');
        }
    });

    html.find('.ica-redo-btn').on('click', async function () {
        const idx = Number($(this).data('mesid'));
        if (!isHistoryTargetCurrent(idx)) {
            toastr.warning('The chat changed; reopen the history for this message.');
            return;
        }
        if (await redoPromptTransform(idx)) {
            toastr.success('Transform redone.');
        } else {
            toastr.warning('Could not redo the change.');
        }
    });

    await new Popup(html, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
    }).show();
}

// ===================== Pawthfinder Editor =====================

function getPathfinderSettingsAgent() {
    return getPathfinderRuntimeAgent() ?? getAgents().find(isPathfinderAgent) ?? null;
}

let pathfinderMountToken = 0;

async function openPathfinder() {
    // Home takes taps before the saved agents have been read.
    if (!getPathfinderSettingsAgent()) await agentsFirstStart;
    const agent = getPathfinderSettingsAgent();
    if (!agent) {
        toastr.warning('Pawthfinder agent is not available.');
        return;
    }
    return openPathfinderEditor(agent).catch(error => {
        console.warn('[InChatAgents] Failed to open Pawthfinder settings:', error);
        toastr.error('Could not open Pawthfinder settings.');
    });
}

function mountPathfinderSettings(host) {
    if (!(host instanceof HTMLElement) || !isPathfinderSubmoduleEnabled()) {
        return null;
    }

    const agent = getPathfinderSettingsAgent();
    if (!agent) {
        return null;
    }

    const mountToken = ++pathfinderMountToken;
    const mount = document.createElement('div');
    mount.className = 'pf--inline-mount';
    host.append(mount);

    openPathfinderSettings(agent).then(settingsPanel => {
        if (!settingsPanel) return;
        if (mountToken !== pathfinderMountToken || !mount.isConnected) {
            closePathfinderSettings(settingsPanel);
            return;
        }
        settingsPanel.filter('#pf--settings').addClass('pf--settings-embedded');
        mount.append(...settingsPanel.toArray());
    }).catch(error => {
        console.warn('[InChatAgents] Failed to mount Pawthfinder settings:', error);
    });

    return mount;
}

/**
 * Opens the Pawthfinder-specific settings editor
 * @param {Object} agent - The Pawthfinder agent
 */
async function openPathfinderEditor(agent) {
    if (!isPathfinderSubmoduleEnabled()) {
        toastr.warning('Pawthfinder is disabled in In-Chat Agents settings.');
        return;
    }

    // Neconyan opens Pawthfinder as a full page beside the rail; the popup is for hosts without the shell.
    if (globalThis.NeconyanShell?.openIncludedTool?.('pathfinder')) {
        return;
    }

    const settingsPanel = await openPathfinderSettings(agent);

    if (!settingsPanel) return;

    try {
        await new Popup(settingsPanel, POPUP_TYPE.TEXT, '', {
            okButton: 'Close',
            wide: true,
            large: true,
            onClosing: () => canClosePathfinderSettings(settingsPanel),
        }).show();
    } finally {
        closePathfinderSettings(settingsPanel);
        renderAgentList();
    }
}

// ===================== Connection Profiles =====================

/**
 * Populates the connection profile dropdown from CMRS.
 */
function populateProfileDropdown() {
    const select = document.getElementById('ica--connectionProfile');
    if (select) {
        populateConnectionProfileSelect(select, {
            emptyLabel: 'Current connection',
            selectedValue: getGlobalSettings().connectionProfile || '',
        });
    }

    const companionSelect = document.getElementById('ica--companionConnectionProfile');
    if (companionSelect) {
        populateConnectionProfileSelect(companionSelect, {
            emptyLabel: 'Default connection',
            selectedValue: getGlobalSettings().companionConnectionProfile || '',
        });
    }

    const trackerRepairSelect = document.getElementById('ica--trackerRepairConnectionProfile');
    if (trackerRepairSelect) {
        populateConnectionProfileSelect(trackerRepairSelect, {
            emptyLabel: 'Each tracker\'s usual connection',
            selectedValue: getGlobalSettings().trackerRepairConnectionProfile || '',
        });
    }

    const trackerRepairTimeout = /** @type {HTMLInputElement|null} */ (document.getElementById('ica--trackerRepairTimeoutSeconds'));
    if (trackerRepairTimeout && document.activeElement !== trackerRepairTimeout) {
        trackerRepairTimeout.value = String(getGlobalSettings().trackerRepairTimeoutSeconds ?? DEFAULT_TRACKER_REPAIR_TIMEOUT_SECONDS);
    }

    document.querySelectorAll('#ica--settings .ica--fallback-list[data-ica-fallback-key]').forEach(renderConnectionFallbackList);
}

/**
 * Renders the ordered fallback connections for one Agent kind.
 * @param {HTMLElement} list
 */
function renderConnectionFallbackList(list) {
    const key = list.dataset.icaFallbackKey;
    if (key !== 'connectionFallbacks' && key !== 'companionConnectionFallbacks' && key !== 'trackerRepairConnectionFallbacks') return;
    const fallbackAddLabel = key === 'trackerRepairConnectionFallbacks' ? t`Add a Fix trackers fallback connection`
        : key === 'companionConnectionFallbacks' ? t`Add a companion fallback connection` : t`Add a reply fallback connection`;
    const fallbacks = getGlobalSettings()[key] || [];
    const profiles = buildConnectionProfileNameMap();
    const save = change => {
        const next = [...(getGlobalSettings()[key] || [])];
        change(next);
        setGlobalSettings({ [key]: next });
        persistExtensionState();
        renderConnectionFallbackList(list);
    };
    const move = (profileId, offset) => next => {
        const from = next.indexOf(profileId);
        const to = from + offset;
        if (from < 0 || to < 0 || to >= next.length) return;
        next.splice(to, 0, ...next.splice(from, 1));
    };

    const heading = document.createElement('div');
    heading.className = 'ica--fallback-heading';
    const title = document.createElement('span');
    title.textContent = 'Fallback connections';
    const count = document.createElement('small');
    count.className = 'ica--fallback-count';
    count.textContent = formatLocaleSlots(translate('${0} of ${1}', 'scoped.ica.fallbacks_used'), fallbacks.length, MAX_AGENT_FALLBACK_CONNECTIONS);
    heading.append(title, count);

    const rows = document.createElement('ol');
    rows.className = 'ica--fallback-rows';
    fallbacks.forEach((profileId, index) => {
        const row = document.createElement('li');
        row.className = 'ica--fallback-row';
        row.dataset.profileId = profileId;
        const name = document.createElement('span');
        name.className = 'ica--fallback-name';
        name.textContent = profiles.has(profileId) ? profiles.get(profileId) : t`Missing profile (${profileId})`;
        name.title = name.textContent;
        if (!profiles.has(profileId)) row.classList.add('is-missing');
        const actions = document.createElement('span');
        actions.className = 'ica--fallback-actions';
        const action = (icon, label, disabled, apply) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button menu_button_icon ica--fallback-action';
            // The label holds a profile name, so the localiser must not read it again; both texts are translated here.
            button.title = translate(label);
            button.dataset.fallbackAction = label;
            button.setAttribute('aria-label', formatLocaleSlots(translate('${0}: ${1}', 'scoped.ica.fallback_action'), translate(label), name.textContent));
            button.setAttribute('data-i18n-ignore', '');
            button.disabled = disabled;
            button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
            button.addEventListener('click', () => {
                save(apply);
                const sameRow = list.querySelector(`.ica--fallback-row[data-profile-id="${CSS.escape(profileId)}"]`);
                const remaining = list.querySelectorAll('.ica--fallback-row');
                const target = sameRow?.querySelector(`.ica--fallback-action[data-fallback-action="${label}"]:not(:disabled)`)
                    ?? sameRow?.querySelector('.ica--fallback-action:not(:disabled)')
                    ?? remaining[Math.min(index, remaining.length - 1)]?.querySelector('.ica--fallback-action[data-fallback-action="Remove"]')
                    ?? list.querySelector('.ica--fallback-add');
                target?.focus();
            });
            return button;
        };
        actions.append(
            action('fa-arrow-up', 'Try earlier', index === 0, move(profileId, -1)),
            action('fa-arrow-down', 'Try later', index === fallbacks.length - 1, move(profileId, 1)),
            action('fa-xmark', 'Remove', false, next => { const at = next.indexOf(profileId); if (at >= 0) next.splice(at, 1); }),
        );
        row.append(name, actions);
        rows.append(row);
    });

    const available = [...profiles].filter(([id]) => !fallbacks.includes(id));
    const add = document.createElement('select');
    add.className = 'text_pole ica--fallback-add';
    add.setAttribute('aria-label', fallbackAddLabel);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = fallbacks.length >= MAX_AGENT_FALLBACK_CONNECTIONS ? `All ${MAX_AGENT_FALLBACK_CONNECTIONS} fallbacks are in use`
        : !profiles.size ? 'Save a connection profile first'
            : !available.length ? 'Every saved connection is already listed'
                : 'Add a fallback connection…';
    add.append(placeholder);
    if (fallbacks.length < MAX_AGENT_FALLBACK_CONNECTIONS) {
        for (const [id, label] of available) {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = label;
            // A profile name is data; the placeholder above it stays unmarked.
            option.setAttribute('data-i18n-ignore', '');
            add.append(option);
        }
    }
    add.disabled = add.options.length < 2;
    add.addEventListener('change', () => {
        const profileId = add.value;
        if (!profileId) return;
        save(next => { if (!next.includes(profileId)) next.push(profileId); });
        list.querySelector('.ica--fallback-add')?.focus();
    });

    const help = document.createElement('small');
    help.className = 'ica--profile-help';
    help.textContent = key === 'trackerRepairConnectionFallbacks'
        ? 'Optional. If Fix trackers\' connection fails, replies with nothing or runs out of time, these are tried in order. Leave empty to use each tracker\'s usual fallbacks. Fallbacks use each connection\'s own model.'
        : key === 'companionConnectionFallbacks'
            ? t`Optional. If a companion agent's connection fails or replies with nothing, these are tried in order. Fallbacks use each connection's own model.`
            : t`Optional. If a reply agent's connection fails or replies with nothing, these are tried in order. Fallbacks use each connection's own model.`;

    list.replaceChildren(heading, ...(fallbacks.length ? [rows] : []), add, help);
}

function refreshConnectionProfileUi() {
    populateProfileDropdown();

    const editorSelect = document.getElementById('ica--editor-connectionProfile');
    if (editorSelect instanceof HTMLSelectElement) {
        const emptyLabel = editorSelect.options[0]?.textContent?.trim() || 'Default connection';
        const selectedValue = editorSelect.value || '';
        populateConnectionProfileSelect(editorSelect, {
            emptyLabel,
            selectedValue,
        });
    }

    renderAgentListWhenShown();
}

let agentListObserver = null;
let agentListObserved = null;
let agentListShown = false;
let agentListRenderPending = false;

// Rebuilding every agent card takes about 100 ms, and a chat or connection change asks for it
// even while the Agents page is closed. Off screen, only the controls beside the chat are
// refreshed and the list is rebuilt once it comes into view.
function watchAgentList() {
    const list = document.getElementById('ica--agentList');
    if (!(list instanceof HTMLElement) || typeof IntersectionObserver !== 'function') return null;
    if (agentListObserved !== list) {
        agentListObserver?.disconnect();
        agentListObserved = list;
        agentListShown = true;
        agentListObserver = new IntersectionObserver(entries => {
            agentListShown = entries.some(entry => entry.isIntersecting);
            if (agentListShown && agentListRenderPending) renderAgentList();
        }, { rootMargin: '200px' });
        agentListObserver.observe(list);
    }
    return list;
}

function renderAgentListWhenShown() {
    const list = watchAgentList();
    if (!list) {
        renderAgentList();
        return;
    }
    if (agentListShown || list.contains(document.activeElement)) {
        renderAgentList();
        return;
    }
    agentListRenderPending = true;
    // The workspace banner is above the list and is visible independently of it.
    updateUpdateAllButtonVisibility();
    updateCancelGenerationButton();
    updateFixTrackersButtonVisibility();
    updateRerunAgentsButtonVisibility();
    updateCompanionButtonVisibility();
    updateCompanionPanelHandleVisibility();
}

function populateGlobalNotificationToggle() {
    updateGlobalAgentToggle();
    populateSeparateRecentChatsToggle();
    populatePathfinderSubmoduleToggle();
    $('#ica--promptTransformShowNotifications').prop(
        'checked',
        Boolean(getGlobalSettings().promptTransformShowNotifications),
    );
    $('#ica--postMainInterceptShowMessageFirst').prop(
        'checked',
        getGlobalSettings().postMainInterceptShowMessageFirst !== false,
    );
    $('#ica--promptTransformRefusalGuard').prop(
        'checked',
        getGlobalSettings().promptTransformRefusalGuard !== false,
    );
}

function populatePathfinderSubmoduleToggle() {
    $('#ica--pathfinderSubmoduleEnabled').prop('checked', isPathfinderSubmoduleEnabled());
    updatePathfinderStatusLine();
}

function getPathfinderStatusText() {
    if (!isPathfinderSubmoduleEnabled()) return t`Off. Turn on Enable Pawthfinder to load its lorebook tools.`;
    const pathfinderAgent = getAgents().find(agent => isPathfinderAgent(agent));
    if (!pathfinderAgent) return t`Pawthfinder is missing its agent data. Turn Enable Pawthfinder off and back on to restore it.`;
    if (!areAgentsGloballyEnabled()) return t`Waiting. Agents are switched off at the top of the Agents page.`;
    if (!isAgentEnabledForCurrentScope(pathfinderAgent)) return t`Paused for this chat scope. Toggle Enable Pawthfinder or use Open Pawthfinder to turn it on here.`;
    return t`On. Open Pawthfinder to choose lorebooks and how it searches them.`;
}

function updatePathfinderStatusLine() {
    $('#ica--pathfinderStatus').text(getPathfinderStatusText());
}

function populateGlobalExecutionModeDropdown() {
    $('#ica--appendAgentsExecutionMode').val(getGlobalSettings().appendAgentsExecutionMode || 'parallel');
    $('#ica--companionExecutionMode').val(getGlobalSettings().companionExecutionMode || 'parallel');
    $('#ica--companionConcurrent').prop('checked', Boolean(getGlobalSettings().companionConcurrentWithPostGen));
    $('#ica--companionAutoCleanupEnabled').prop('checked', getGlobalSettings().companionAutoCleanupEnabled === true);
    $('#ica--companionAutoCleanupOlderNotes').val(getCleanupNotesToKeep())
        .prop('disabled', getGlobalSettings().companionAutoCleanupEnabled !== true);
    $('#ica--companionPanelLauncher').val(getCompanionPanelLauncher());
}

function populateGlobalHelperPrefillField() {
    $('#ica--helperPrefillMessages').val(getGlobalSettings().helperPrefillMessages || '');
    $('#ica--kimiPartialPrefill').val(getGlobalSettings().kimiPartialPrefill || '');
}

/**
 * Makes an isolated, cancellable request for an editor task.
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @returns {Promise<string>}
 */
async function refineLLMCall(systemPrompt, userPrompt, connectionProfile = '', options = {}) {
    assertEditorRequest(options);
    const messages = appendHelperPrefillMessages([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ], getGlobalSettings().helperPrefillMessages);

    const response = await requestPromptTransform({
        category: 'custom', connectionProfile,
        modelOverride: options.modelOverride || '', execution: options.execution || 'inline',
    }, messages, DEFAULT_AGENT_MAX_TOKENS, { ...options, editorOwned: true });
    assertEditorRequest(options);
    if (response.lengthLimited) throw new Error(uiText('The response reached its output limit. Try a shorter request.'));
    if (!response.output?.trim()) throw new Error(uiText('The model returned no output.'));
    return response.output;
}

async function generateTrackerKitWithAI({
    agentName,
    description,
    currentPrompt,
    formatText,
    rulesText,
    styleNotes,
    connectionProfile = '',
    extraInstructions = '',
    requestOptions = {},
}) {
    const fallbackKit = buildTrackerFallbackKit({ agentName, description, formatText, rulesText });
    if (!fallbackKit) {
        throw new Error(uiText('Tracker format example is missing a valid opening tag.'));
    }

    const systemPrompt = `You build custom tracker agent kits for Neconyan's in-chat agents extension. Return strict JSON only, with no markdown fences and no explanation.

The JSON shape must be:
{
  "name": "Tracker name",
  "description": "Short description",
  "phase": "pre",
  "prompt": "Full tracker prompt text",
  "postProcess": {
    "enabled": true,
    "type": "extract",
    "extractPattern": "regex string",
    "extractVariable": "snake_case_variable"
  },
  "regexScripts": [
    {
      "scriptName": "Human-readable name",
      "findRegex": "/pattern/g",
      "replaceString": "<details>...</details>",
      "placement": [2],
      "markdownOnly": true,
      "promptOnly": false,
      "runOnEdit": true,
      "disabled": false
    }
  ]
}

Requirements:
- This is a tracker, so phase should usually be "pre".
- The prompt must instruct the model to use the exact tracker format and obey the supplied rules.
- extractPattern must capture the full tracker block, including body lines and closing tags when present.
- extractVariable must be snake_case and must not include the "agent_" prefix.
- regexScripts must be valid ST-style regex scripts for AI output rendering.
- Use inline HTML/CSS only in replaceString. No script tags.
- Preserve the tracker's body text in the rendered output; do not drop note/detail lines.
- Keep the rendered output compact, readable, and visually consistent with Neconyan's existing tracker cards.
- Prefer one regex script unless multiple variants are genuinely needed.
- Escape backslashes correctly for JSON.`;

    const userPrompt = [
        `Agent name: ${agentName || '(blank)'}`,
        `Description: ${description || '(blank)'}`,
        '',
        'Tracker format example:',
        formatText,
        '',
        'Additional behavior rules:',
        rulesText || '(none)',
        '',
        'HTML/style notes:',
        styleNotes || '(none)',
        '',
        'Existing prompt text to preserve if useful:',
        currentPrompt || '(none)',
        '',
        'Extra custom instructions for this generation:',
        extraInstructions || '(none)',
    ].join('\n');

    const rawResponse = await refineLLMCall(systemPrompt, userPrompt, connectionProfile, requestOptions);
    try {
        const parsedResponse = JSON.parse(extractJsonObject(rawResponse));
        return normalizeTrackerKitResponse(parsedResponse, fallbackKit);
    } catch (error) {
        console.warn('[InChatAgents] Custom tracker generation fell back to local scaffold.', error);
        return fallbackKit;
    }
}

/**
 * Opens a refinement mode picker and calls the LLM to refine the given prompt.
 * @param {string} currentPrompt - The current agent prompt text
 * @param {string} category - Agent category
 * @param {string} phase - Agent phase
 * @returns {Promise<string|null>} - Refined prompt or null if cancelled
 */
async function refinePromptWithAI(currentPrompt, category, phase, connectionProfile = '', options = {}) {
    assertEditorRequest(options);
    if (!currentPrompt.trim()) {
        toastr.warning('Write a prompt first before refining.');
        return null;
    }

    const modes = [
        { label: 'Improve clarity', instruction: 'Make this prompt clearer and more effective for an LLM. Preserve the original intent.' },
        { label: 'Make concise', instruction: 'Shorten this prompt while preserving all meaning. Every token counts in context.' },
        { label: 'Add specificity', instruction: 'Add more detailed, specific instructions to make this prompt more effective.' },
        { label: 'Fix anti-slop', instruction: 'Add guards against common AI writing tics (purple prose, cliches, repetitive body language) while preserving the original prompt.' },
    ];

    const modeHtml = modes.map((m, i) =>
        `<label class="checkbox_label"><input type="radio" name="ica-refine-mode" value="${i}" ${i === 0 ? 'checked' : ''} /><span>${m.label}</span></label>`,
    ).join('');

    const html = $(`
        <div>
            <p>Choose how to refine this prompt:</p>
            ${modeHtml}
            <label class="checkbox_label"><input type="radio" name="ica-refine-mode" value="custom" /><span>Custom instruction:</span></label>
            <input type="text" id="ica--refine-custom" class="text_pole" placeholder="Your custom refinement instruction..." />
        </div>
    `);

    const result = await new Popup(html, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Refine',
        cancelButton: 'Cancel',
    }).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE) return null;
    assertEditorRequest(options);

    const selectedVal = html.find('input[name="ica-refine-mode"]:checked').val();
    let instruction;
    if (selectedVal === 'custom') {
        instruction = html.find('#ica--refine-custom').val()?.toString().trim();
        if (!instruction) {
            toastr.warning('Please enter a custom instruction.');
            return null;
        }
    } else {
        instruction = modes[Number(selectedVal)].instruction;
    }

    const systemPrompt = 'Improve the user\'s prompt instructions for a roleplay chat application. Preserve their intent and apply their requested change. Use {{char}} and {{user}} macros where appropriate. Write clear, direct instructions. Output ONLY the improved prompt text.';

    const userText = `Here is my current prompt:\n---\n${currentPrompt}\n---\nCategory: ${category}\nPhase: ${phase}\n\nRequest: ${instruction}`;

    const generationToast = toastr.info('Refining prompt...', '', { timeOut: 0, extendedTimeOut: 0 });

    try {
        const refined = await refineLLMCall(systemPrompt, userText, connectionProfile, options);
        toastr.clear(generationToast);

        if (!refined || !refined.trim()) {
            toastr.error('The AI sent back an empty reply. Try again.');
            return null;
        }

        // Show diff popup
        const diffHtml = $(`
            <div>
                <h4>Original</h4>
                <pre style="white-space:pre-wrap;max-height:200px;overflow-y:auto;padding:8px;border:1px solid var(--SmartThemeBorderColor);border-radius:4px;">${escapeHtml(currentPrompt)}</pre>
                <h4>Refined</h4>
                <pre style="white-space:pre-wrap;max-height:200px;overflow-y:auto;padding:8px;border:1px solid var(--SmartThemeBorderColor);border-radius:4px;">${escapeHtml(refined.trim())}</pre>
            </div>
        `);

        const acceptResult = await new Popup(diffHtml, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Accept',
            cancelButton: 'Discard',
            wide: true,
        }).show();
        assertEditorRequest(options);

        if (acceptResult === POPUP_RESULT.AFFIRMATIVE) {
            return refined.trim();
        }
        return null;
    } finally {
        toastr.clear(generationToast);
    }
}

// ===================== Initialization =====================

const AGENT_PANEL_MOUNT_WAIT_MS = 5000;
const AGENT_SETTINGS_TEMPLATE_URL = '/scripts/extensions/in-chat-agents/settings.html?v=20261117-startup-styles';

/**
 * Resolves with the shell's Agents box once it exists, or null after the wait.
 * @returns {Promise<HTMLElement|null>}
 */
function waitForAgentPanelContainer() {
    const find = () => document.getElementById('in_chat_agents_container');
    const existing = find();
    if (existing || !document.body) return Promise.resolve(existing);
    return new Promise(resolve => {
        const finish = () => {
            observer.disconnect();
            clearTimeout(timer);
            resolve(find());
        };
        const observer = new MutationObserver(() => {
            if (find()) finish();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        const timer = setTimeout(finish, AGENT_PANEL_MOUNT_WAIT_MS);
    });
}

/**
 * Resolves once this extension's stylesheet has loaded or failed, so the panel never shows unstyled.
 * @returns {Promise<void>}
 */
function waitForAgentStylesheet() {
    const link = document.getElementById('in-chat-agents-css');
    if (!(link instanceof HTMLLinkElement) || link.sheet || link.dataset.loaded === 'true') return Promise.resolve();
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            link.removeEventListener('load', finish);
            link.removeEventListener('error', finish);
            resolve();
        };
        link.addEventListener('load', finish);
        link.addEventListener('error', finish);
        const timer = setTimeout(finish, AGENT_PANEL_MOUNT_WAIT_MS);
        if (link.sheet) finish();
    });
}

async function renderAgentSettingsTemplate() {
    const html = await renderTemplateAsync(AGENT_SETTINGS_TEMPLATE_URL, {}, true, true, true);
    if (html) return html;
    // One retry, so a dropped request at startup does not leave the Agents page empty until a reload.
    await new Promise(resolve => setTimeout(resolve, 800));
    return await renderTemplateAsync(AGENT_SETTINGS_TEMPLATE_URL, {}, true, true, true);
}

let resolveAgentPanelMounted = () => {};
// The startup loader waits for this (capped), so the Agents page is styled and filled in on first open.
registerStartupTask('in-chat-agents panel', new Promise(resolve => { resolveAgentPanelMounted = resolve; }));
let resolveAgentsFirstStart = () => {};
let diceRollerStart = null;
// A new account's first start switches on Memory Shard and saves the Dice Roller's defaults.
const agentsFirstStart = new Promise(resolve => { resolveAgentsFirstStart = resolve; });
registerSettingsSetupTask('in-chat-agents first start', agentsFirstStart);
// Agents listen for replies only once their library has loaded.
holdRepliesFor(agentsFirstStart, 'Agents', '/extensions/in-chat-agents/');

/** Extensions start while the settings are still loading, and nothing can be saved until they are in. */
function waitForSettingsReady() {
    if (settingsReady) return Promise.resolve();
    return new Promise(resolve => eventSource.once(event_types.SETTINGS_LOADED, resolve));
}

(async function () {
    const settingsHtml = await renderAgentSettingsTemplate();
    if (!settingsHtml) {
        console.warn('[InChatAgents] Could not load the settings template.');
        markAgentLibraryStartupSettled();
        return;
    }
    // The stylesheet started downloading alongside this script, so this wait rarely adds time.
    const [container] = await Promise.all([waitForAgentPanelContainer(), waitForAgentStylesheet()]);
    if (!container) {
        console.warn('[InChatAgents] The Agents panel container never appeared.');
        markAgentLibraryStartupSettled();
        return;
    }

    $(container).append(settingsHtml);
    // The toolbar is visible before its buttons are wired, so keep them disabled until they respond.
    const startingToolbarButtons = [...document.querySelectorAll('#ica--settings .ica--toolbar-actions > button:not(:disabled)')];
    for (const button of startingToolbarButtons) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
    }
    attachTextareaFullscreen($('#ica--settings'));
    await decorateAgentControls(document.getElementById('ica--settings'));
    collapsedCategories = readCollapsedAgentCategories(agentUiPreferences, AGENT_COLLAPSED_CATEGORIES_STORAGE_KEY, AGENT_CATEGORIES);

    const settingsRoot = document.getElementById('ica--settings');
    if (settingsRoot) {
        let initialWorkspaceView = 'manage';
        try {
            const storedView = agentUiPreferences.getItem(AGENT_WORKSPACE_VIEW_STORAGE_KEY);
            if (AGENT_WORKSPACE_VIEWS.includes(storedView)) {
                initialWorkspaceView = storedView;
            }
        } catch {
            // Use the management view when account storage is unavailable.
        }

        // The Library filter column sticks below the sticky workspace tabs. Their height changes with Compact
        // Mode, wrapped labels and translations, so CSS reads it from a property kept in step here.
        const workspaceNav = settingsRoot.querySelector('.ica--workspace-nav');
        if (workspaceNav instanceof HTMLElement && typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(() => {
                // A hidden panel measures 0; keep the last real height for when it comes back.
                if (workspaceNav.offsetHeight > 0) settingsRoot.style.setProperty('--ica--workspace-nav-height', `${workspaceNav.offsetHeight}px`);
            }).observe(workspaceNav);
        }
        settingsRoot.querySelector('#ica--workspaceSelect')?.addEventListener('change', event => setAgentWorkspaceView(event.target.value));
        settingsRoot.querySelectorAll('[data-workspace-view]').forEach(tab => {
            tab.addEventListener('click', () => setAgentWorkspaceView(tab.dataset.workspaceView));
        });
        settingsRoot.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                const disclosure = event.target.closest?.('.ica--card-secondary[open], #ica--moreTools[open]');
                if (disclosure) {
                    event.preventDefault();
                    event.stopPropagation();
                    disclosure.open = false;
                    disclosure.querySelector('summary')?.focus();
                    return;
                }
            }
            const tab = event.target.closest?.('.ica--workspace-tab');
            if (!(tab instanceof HTMLElement)) {
                return;
            }

            const tabs = [...settingsRoot.querySelectorAll('.ica--workspace-tab')];
            const currentIndex = tabs.indexOf(tab);
            let nextIndex = currentIndex;
            if (event.key === 'ArrowRight') {
                nextIndex = (currentIndex + 1) % tabs.length;
            } else if (event.key === 'ArrowLeft') {
                nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
            } else if (event.key === 'Home') {
                nextIndex = 0;
            } else if (event.key === 'End') {
                nextIndex = tabs.length - 1;
            } else {
                return;
            }

            event.preventDefault();
            const nextTab = tabs[nextIndex];
            setAgentWorkspaceView(nextTab.dataset.workspaceView);
            nextTab.focus({ preventScroll: true });
        });
        settingsRoot.addEventListener('sb:reveal-search-target', event => {
            const target = event.detail?.target;
            if (!(target instanceof Element) || !settingsRoot.contains(target)) {
                return;
            }

            const viewPanel = target.closest('[data-ica-view]');
            if (viewPanel instanceof HTMLElement && AGENT_WORKSPACE_VIEWS.includes(viewPanel.dataset.icaView)) {
                setAgentWorkspaceView(viewPanel.dataset.icaView, { focus: false });
            }
        });
        selectedAgentSetupId = accountStorage.getItem('ica--selected-setup') || '';
        settingsRoot.querySelector('#ica--setupRefresh')?.addEventListener('click', () => void retryAgentSetupLoading());
        settingsRoot.querySelector('#ica--setupSelect')?.addEventListener('change', event => {
            selectedAgentSetupId = event.target.value;
            void rememberAgentSetupSelection();
            const preset = getAgentSetupPresetById(selectedAgentSetupId);
            if (preset) showAgentSetupMatch(); else setAgentSetupStatus('');
            renderAgentSetupControls();
        });
        settingsRoot.querySelector('#ica--setupSave')?.addEventListener('click', () => void saveCurrentAgentSetup());
        settingsRoot.querySelector('#ica--setupLoad')?.addEventListener('click', () => void loadSelectedAgentSetup());
        settingsRoot.querySelector('#ica--setupDelete')?.addEventListener('click', () => void deleteSelectedAgentSetup());
        setAgentWorkspaceView(initialWorkspaceView);
        renderAgentSetupControls();
    }
    resolveAgentPanelMounted();

    // An unchanged catalogue is skipped at startup, but Manage still needs it
    // to compare the installed versions and show available updates.
    document.addEventListener('sb:shell-tab-activated', async event => {
        if (event.detail?.tabId !== 'agents' || templates.length) return;
        await loadTemplates();
        if (templates.length) renderAgentListWhenShown();
    });

    const savedState = extension_settings.inChatAgents;
    let removedAutoSeededTemplateIds = false;
    let keptEveryReplyCadence = false;
    if (savedState && typeof savedState === 'object') {
        if (savedState.globalSettings && typeof savedState.globalSettings === 'object') {
            const loaded = savedGroupCadenceSettings(savedState.globalSettings);
            keptEveryReplyCadence = loaded.changed;
            setGlobalSettings(loaded.settings);
        }
        removedAutoSeededTemplateIds = restoreAutoSeededTemplateIds(savedState);
        if (savedState.dismissedTemplatesCallout === true) {
            $('.ica--templates-callout').hide();
        }
    }

    const storageAccount = getCurrentUserHandle();
    bindAgentStorageAccount(storageAccount, () => storageAccount === getCurrentUserHandle());
    const catalogueRevision = composeCatalogueRevision(await readBundledCatalogueRevision());
    const catalogueReady = Boolean(catalogueRevision)
        && accountStorage.getItem(BUNDLED_CATALOGUE_REVISION_KEY) === catalogueRevision;
    const initResults = await Promise.allSettled([
        catalogueReady ? Promise.resolve() : loadTemplates(),
        loadCustomGroupsFromServer(),
        refreshAgentSetupList(),
        fetchAgentLibrary(),
    ]);

    for (const result of initResults) {
        if (result.status === 'rejected') {
            console.warn('[InChatAgents] Failed during initialization:', result.reason);
        }
    }
    renderAgentSetupControls();

    if (removedAutoSeededTemplateIds || keptEveryReplyCadence) {
        persistExtensionState();
    }

    try {
        if (!areAgentsLoaded()) throw new Error('The agent library could not be loaded. Try again.');
        if (catalogueReady) {
            if (getAgentLibraryErrors().length || hasPendingAgentRecovery()) {
                throw new Error(uiText('The agent library needs repair before it can finish loading.'));
            }
            agentLibraryReady = true;
        } else {
            // Updating several agents at once saves the settings first.
            await waitForSettingsReady();
            await finishAgentLibraryInitialization();
            if (catalogueRevision) {
                accountStorage.setItem(BUNDLED_CATALOGUE_REVISION_KEY, catalogueRevision);
                saveSettingsDebounced();
            }
        }
    } catch (error) {
        setAgentSetupStatus(error.message ? shownError(error) : t`The agent library could not be prepared. Try again.`, 'error');
        console.warn('[InChatAgents] Agent library initialization failed:', error);
    } finally {
        agentLibraryLoading = false;
        renderAgentSetupControls();
        markAgentLibraryStartupSettled();
        notifyTaroGuide();
    }

    // Initialize the pipeline runner
    try {
        initCompanionRunner();
        initAgentRunner();
    } catch (err) {
        console.error('[InChatAgents] Agent runner initialization failed:', err);
    }

    if (isPathfinderSubmoduleEnabled()) {
        try {
            initPathfinder(getContext());
        } catch (err) {
            console.warn('[InChatAgents] Pawthfinder initialization failed:', err);
        }
    }

    // Sync any existing tool agents' tools with ToolManager
    try {
        syncToolAgentRegistrations();
    } catch (err) {
        console.warn('[InChatAgents] Tool agent sync failed:', err);
    }

    // Render the panel once it is on screen; a closed page keeps it pending.
    renderAgentListWhenShown();
    initCompanionCardUi();
    configureCompanionDashboard({
        displayAgentName,
        loadDisplayNames,
        openEditor: agentId => openEditor(agentId),
        openCompanionDraftEditor: ({ autoOpenCompanionMaker = false } = {}) => openEditor(null, { draft: buildCompanionDraftAgent(), autoOpenCompanionMaker }),
        toggleAgentEnabled,
        convertAgent: applyAgentExecutionConversion,
        refreshPromptControls: () => refreshSavedAgents([]),
        getVisibleAgents: getVisibleInChatAgents,
        getLastAssistantMessageIndex,
        saveCompanionAgents: saveCompanionAgentDrafts,
        openConnections: agentId => openQuickSettings([agentId], 'connections'),
        reorderCompanionAgents,
    });
    initCompanionWandMenuItem();
    configureCompanionPanel({
        displayAgentName,
        loadDisplayNames,
        openEditor: agentId => openEditor(agentId),
        refreshAgentList: () => renderAgentList(),
        refreshPromptControls: () => refreshSavedAgents([]),
        saveCompanionDraft: draft => saveCompanionAgentDrafts([draft], 'Companion settings'),
        openConnections: agentId => openQuickSettings([agentId], 'connections'),
        getVisibleAgents: getVisibleInChatAgents,
        toggleAgentEnabled,
    });
    initCompanionPanel();

    // The Dice Roller is a local companion: its widget rolls and decorates sent
    // messages without a model or a server job. Load it after the companion
    // surfaces exist so its first host lookup succeeds.
    diceRollerStart = import('./companion/dice-roller.js')
        .then(module => module.initDiceRollerCompanion())
        .catch(error => console.warn('[InChatAgents] Dice Roller companion failed to start:', error));

    // Wire up toolbar
    $('#ica--globalEnabled').on('click', toggleGlobalAgents);
    $('#ica--addAgent').on('click', agentAction(() => openEditor()));
    $('#ica--pathfinderSettings').on('click', () => {
        void openPathfinder();
    });
    $('#ica--updateAllAgents').on('click', agentAction(() => updateAllAgentsFromSourceTemplates()));
    $('#ica--dismissUpdates').on('click', dismissAgentUpdates);
    $('#ica--companionsDashboard').on('click', agentAction(() => openCompanionDashboard()));
    $('#ica--convertAllTrackers').on('click', agentAction(async () => {
        const inlineTrackers = getAgents().filter(agent => agent.category === 'tracker' && !isCompanionAgent(agent) && !isPathfinderAgent(agent)).map(agent => structuredClone(agent));
        if (inlineTrackers.length === 0) {
            toastr.info('Every tracker already runs as a companion.');
            return;
        }

        const isCurrent = captureAgentSaveGuard(inlineTrackers.map(agent => agent.id));
        const result = await new Popup(`Convert ${inlineTrackers.length} tracker agent(s) to companion execution? They will run automatically on their own model and show in the Companion panel.`, POPUP_TYPE.CONFIRM).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }

        if (!isCurrent()) throw new Error(uiText('The trackers changed. Reopen the conversion confirmation.'));
        const changes = [];
        for (const agent of inlineTrackers) {
            if (!convertAgentExecution(agent, 'companion')) {
                continue;
            }
            lockBundledAgentCustomization(agent);
            changes.push(agent);
        }

        await saveAgentBatch(changes, 'Convert trackers');
        await refreshSavedAgents(changes.map(agent => agent.id));
        toastr.success(`Converted ${changes.length} tracker(s) to companions. View their results in the Companion panel.`);
    }));
    $('#ica--importAgent').on('click', () => $('#ica--importFile').trigger('click'));
    $('#ica--importFile').on('change', agentAction(handleImport));
    $('#ica--exportAll').on('click', handleExportAll);
    $('#ica--askTaro').on('click', () => {
        void openTaroGuide();
    });
    $('#ica--fixTrackers').on('click', async function () {
        const moreTools = this.closest('#ica--moreTools');
        if (moreTools instanceof HTMLDetailsElement) {
            moreTools.open = false;
        }
        if (showFixTrackersUnavailableToast()) {
            updateFixTrackersButtonVisibility();
            return;
        }
        const inlineMessageIndex = getLastAssistantMessageIndex();
        const companionMessageIndex = getLatestValidCompanionMessageIndex();
        const messageIndex = Math.max(inlineMessageIndex, companionMessageIndex);
        if (messageIndex < 0) {
            toastr.warning('No assistant reply yet to fix trackers on.');
            return;
        }
        await runTrackerFixFromButton(messageIndex, this, { inlineMessageIndex, companionMessageIndex });
    });
    $('#ica--templatesCallout').on('click', agentAction(openTemplateBrowser));
    $('#ica--templatesCalloutDismiss').on('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        $('.ica--templates-callout').hide();
        extension_settings.inChatAgents = {
            ...(extension_settings.inChatAgents ?? {}),
            dismissedTemplatesCallout: true,
        };
        saveSettingsDebounced();
    });
    $('#ica--cancelGeneration').on('click', () => {
        cancelAgentGeneration();
        updateCancelGenerationButton();
    });
    $('#ica--selectMode').on('click', () => {
        selectModeActive = !selectModeActive;
        if (!selectModeActive) {
            selectedAgentIds.clear();
        }
        updateBulkBar();
        renderAgentList();
    });
    for (const button of startingToolbarButtons) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
    }
    $('#ica--bulkCancel').on('click', exitSelectMode);
    $('#ica--bulkSelectAll').on('click', () => {
        flushPendingAgentListSearchRender();
        for (const agent of getFilteredAgentList()) {
            selectedAgentIds.add(agent.id);
        }
        syncAgentSelection();
    });

    $('#ica--bulkClear').on('click', () => {
        selectedAgentIds.clear();
        syncAgentSelection();
    });
    for (const [selector, view] of [['#ica--bulkSettings', 'settings'], ['#ica--bulkConnect', 'connections']]) {
        $(selector).on('click', agentAction(async function () {
            await openQuickSettings([...selectedAgentIds], view);
            $(this).prop('disabled', false).trigger('focus');
        }));
    }
    $('#ica--bulkHistory').on('click', agentAction(async () => {
        const depthInput = document.getElementById('ica--bulkHistoryDepth');
        if (depthInput && !depthInput.checkValidity()) {
            depthInput.reportValidity();
            return;
        }
        const depth = depthInput?.value.trim() ? Number(depthInput.value) : 'all';
        await setAgentsChatHistory([...selectedAgentIds], true, depth);
        toastr.success(depth === 'all'
            ? 'Note history set to all completed notes for selected companions.'
            : depth === 1
                ? 'Note history set to the latest note for selected companions.'
                : formatLocaleSlots(translate('Note history set to the latest ${0} notes for selected companions.'), depth));
    }));
    $('#ica--bulkHistoryOff').on('click', agentAction(async () => {
        await setAgentsChatHistory([...selectedAgentIds], false);
        toastr.success('Note history turned off for selected companions.');
    }));
    bindCompanionQuickControls(document.getElementById('ica--agentList'), {
        scope: 'card',
        displayAgentName,
        save: (_, draft) => saveCompanionAgentDrafts([draft], 'Companion settings'),
        refreshPromptControls: () => refreshSavedAgents([]),
        openMore: id => openQuickSettings([id], 'connections'),
    });
    $('#ica--bulkEnable').on('click', agentAction(async () => {
        const ids = [...selectedAgentIds];
        if (!ids.length) return;
        await saveAgentEnabledState(ids, true);
        await refreshSavedAgents(ids);
        updateBulkBar();
        const frame = translate('Selected agents enabled: ${0}.', 'scoped.ica.selected_agents_enabled');
        toastr.success(formatLocaleSlots(frame, formatLocaleNumber(ids.length, getCurrentLocale())))?.find?.('.toast-message').attr('data-i18n-ignore', '');
    }));
    $('#ica--bulkEnableOnCompanions').on('click', agentAction(async () => {
        await openQuickSettings([...selectedAgentIds], 'companion-outputs');
        updateBulkBar();
    }));
    $('#ica--bulkDisable').on('click', agentAction(async () => {
        const ids = [...selectedAgentIds];
        if (!ids.length) return;
        await saveAgentEnabledState(ids, false);
        if (ids.some(id => isPathfinderAgent(getAgentById(id)))) cancelPathfinderSummary();
        await refreshSavedAgents(ids);
        updateBulkBar();
        const frame = translate('Selected agents disabled: ${0}.', 'scoped.ica.selected_agents_disabled');
        toastr.success(formatLocaleSlots(frame, formatLocaleNumber(ids.length, getCurrentLocale())))?.find?.('.toast-message').attr('data-i18n-ignore', '');
    }));
    $('#ica--bulkDelete').on('click', agentAction(async () => {
        const ids = [...selectedAgentIds];
        const count = ids.length;
        if (count === 0) return;
        const isCurrent = captureAgentSaveGuard(ids);
        const move = await confirmDelete({
            today: () => new Popup(
                count === 1 ? `Delete ${count} selected agent?` : `Delete ${count} selected agents?`,
                POPUP_TYPE.CONFIRM,
            ).show(),
            ask: {
                title: count === 1 ? t`Move this Agent to the Litterbox?` : formatInterfaceCount('litterbox_move_agents', count, { translate, getCurrentLocale }),
                lines: [t`Results they already wrote in your chats stay.`], count, gone: { kind: 'agent', count },
            },
        });
        if (move) {
            if (!isCurrent()) throw new Error(uiText('The selected agents changed. Reopen the deletion confirmation.'));
            if (!await deleteAgentBatch(ids, { move })) return;
            await refreshSavedAgents(ids);
            exitSelectMode();
            await move.offerUndo();
        }
    }));
    for (const [selector, role, label] of [['#ica--bulkRoleSystem', 0, 'System'], ['#ica--bulkRoleUser', 1, 'User']]) {
        $(selector).on('click', agentAction(async () => {
            const changed = await editSelectedAgents(agent => {
                if (agent.injection.role === role) return false;
                agent.injection.role = role;
            }, 'Change injection roles');
            toastr.success(`Set ${changed} agent(s) to ${label} role.`);
        }));
    }
    $('#ica--bulkConvertCompanion').on('click', agentAction(async () => {
        const converted = await editSelectedAgents(agent => !isPathfinderAgent(agent) && convertAgentExecution(agent, 'companion'), 'Convert companions');
        if (converted > 0) {
            toastr.success(`Converted ${converted} agent(s) to companion execution.`);
        } else {
            toastr.info('No selected agents could be converted to companions.');
        }
    }));
    $('#ica--bulkEditProps').on('click', agentAction(openBulkEditPopup));

    // Wire up filter
    $('#ica--agentTabs').on('click', '.ica--agent-tab', function () {
        setActiveAgentListTab($(this).attr('data-tab') || 'all');
        renderAgentList();
    });
    $('#ica--agentTabs').on('keydown', '.ica--agent-tab', function (event) {
        const tabs = $('#ica--agentTabs .ica--agent-tab').toArray();
        const currentIndex = tabs.indexOf(this);
        let nextIndex = currentIndex;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            nextIndex = (currentIndex + 1) % tabs.length;
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = tabs.length - 1;
        } else {
            return;
        }

        stopEvent(event);
        const nextTab = tabs[nextIndex];
        const nextTabId = nextTab.dataset.tab || 'all';
        setActiveAgentListTab(nextTabId);
        renderAgentList();
        document.querySelector(`#ica--agentTabs .ica--agent-tab[data-tab="${CSS.escape(nextTabId)}"]`)?.focus();
    });
    $('#ica--search').on('input', () => {
        agentListSearchRenderPending = true;
        renderAgentListDebounced();
    });
    $('#ica--timingFilter').on('change', renderAgentList);

    // Wire up connection profile dropdown
    populateProfileDropdown();
    populateGlobalNotificationToggle();
    populateGlobalExecutionModeDropdown();
    populateGlobalHelperPrefillField();
    $('#ica--connectionProfile').on('change', function () {
        setGlobalSettings({ connectionProfile: this.value });
        persistExtensionState();
        renderAgentList();
    });
    $('#ica--companionConnectionProfile').on('change', function () {
        setGlobalSettings({ companionConnectionProfile: this.value });
        persistExtensionState();
        renderAgentList();
    });
    $('#ica--trackerRepairConnectionProfile').on('change', function () {
        setGlobalSettings({ trackerRepairConnectionProfile: this.value });
        persistExtensionState();
    });
    $('#ica--trackerRepairTimeoutSeconds').on('change', function () {
        const seconds = normalizeTrackerRepairTimeoutSeconds(this.value);
        setGlobalSettings({ trackerRepairTimeoutSeconds: seconds });
        this.value = String(seconds);
        persistExtensionState();
    });
    $('#ica--separateRecentChats').on('change', function () {
        const separated = $(this).prop('checked');
        setGlobalSettings({ separateRecentChats: separated });
        if (separated) {
            initializeScopedAgentEnableState();
            reconcileScopedEnabledAgentIdsFromLegacyFlags();
        }
        persistExtensionState();
        renderAgentList();
        syncToolAgentRegistrations();
        const scope = getAgentChatScopeLabel() === 'Group chats' ? t`group chats` : t`individual chats`;
        toastr.info(separated
            ? t`Agent toggles are now scoped to ${scope}. Switch chat types to configure the other scope.`
            : t`Agent toggles are shared across Individual and Group chats again.`);
    });
    $('#ica--promptTransformShowNotifications').on('change', function () {
        setGlobalSettings({ promptTransformShowNotifications: $(this).prop('checked') });
        persistExtensionState();
    });
    $('#ica--postMainInterceptShowMessageFirst').on('change', function () {
        setGlobalSettings({ postMainInterceptShowMessageFirst: $(this).prop('checked') });
        persistExtensionState();
    });
    $('#ica--promptTransformRefusalGuard').on('change', function () {
        setGlobalSettings({ promptTransformRefusalGuard: $(this).prop('checked') });
        persistExtensionState();
    });
    $('#ica--pathfinderSubmoduleEnabled').on('change', async function () {
        const enabled = $(this).prop('checked');
        setPathfinderSubmoduleEnabled(enabled);
        persistExtensionState();

        const pathfinderAgent = getAgents().find(agent => isPathfinderAgent(agent));

        if (enabled) {
            try {
                if (pathfinderAgent && !isAgentEnabledForCurrentScope(pathfinderAgent)) {
                    await saveAgentEnabledState([pathfinderAgent.id], true);
                    await refreshSavedAgents([pathfinderAgent.id]);
                }
                const migratedPathfinderToolCount = await migratePathfinderAgentToolsFromTemplate();
                if (migratedPathfinderToolCount > 0) {
                    toastr.success(`Updated ${migratedPathfinderToolCount} Pawthfinder agent(s) with default tool toggles.`);
                }
                initPathfinder(getContext());
                syncToolAgentRegistrations();
                populatePathfinderSubmoduleToggle();
                toastr.info('Pawthfinder is enabled.');
            } catch (err) {
                console.warn('[InChatAgents] Failed to enable Pawthfinder submodule:', err);
                populatePathfinderSubmoduleToggle();
                toastr.error('Could not enable Pawthfinder.');
            }
            return;
        }

        if (pathfinderAgent && isAgentEnabledForCurrentScope(pathfinderAgent)) {
            await saveAgentEnabledState([pathfinderAgent.id], false);
            await refreshSavedAgents([pathfinderAgent.id]);
        }
        teardownPathfinder();
        deactivatePathfinderRuntime();
        closePathfinderSettings();
        populatePathfinderSubmoduleToggle();
        toastr.info('Pawthfinder is switched off. Your other agents keep working.');
    });
    $('#ica--appendAgentsExecutionMode').on('change', function () {
        setGlobalSettings({ appendAgentsExecutionMode: this.value });
        persistExtensionState();
    });
    $('#ica--companionExecutionMode').on('change', function () {
        setGlobalSettings({ companionExecutionMode: this.value });
        persistExtensionState();
    });
    $('#ica--companionConcurrent').on('change', function () {
        setGlobalSettings({ companionConcurrentWithPostGen: $(this).prop('checked') });
        persistExtensionState();
    });
    $('#ica--companionPanelLauncher').on('change', function () {
        $(this).val(setCompanionPanelLauncher(String($(this).val())));
    });
    $('#ica--companionAutoCleanupEnabled').on('change', function () {
        setGlobalSettings({ companionAutoCleanupEnabled: $(this).prop('checked') });
        populateGlobalExecutionModeDropdown();
        persistExtensionState();
    });
    $('#ica--companionAutoCleanupOlderNotes').on('change', function () {
        setGlobalSettings({ companionAutoCleanupOlderNotes: this.value === '' ? null : Number(this.value) - 1 });
        $(this).val(getCleanupNotesToKeep());
        persistExtensionState();
    });
    $('#ica--helperPrefillMessages').on('input', function () {
        setGlobalSettings({ helperPrefillMessages: this.value });
        persistExtensionState();
    });
    $('#ica--kimiPartialPrefill').on('input', function () {
        setGlobalSettings({ kimiPartialPrefill: this.value });
        persistExtensionState();
    });
    $('#ica--resetDefaults').on('click', agentAction(async () => {
        const agents = getVisibleInChatAgents().map(agent => structuredClone(agent));
        const isCurrent = captureAgentSaveGuard(agents.map(agent => agent.id));
        const visibleDefaultBundledTemplates = getDefaultBundledTemplates()
            .filter(template => !HIDDEN_TEMPLATE_BROWSER_IDS.has(String(template?.id ?? '').trim()));
        const missingDefaultBundledTemplates = visibleDefaultBundledTemplates
            .filter(template => !hasMatchingAgentSnapshot(buildAgentFromTemplate(template), agents));
        const bundledCount = agents.filter(a => findTemplateForAgent(a)).length + missingDefaultBundledTemplates.length;
        if (bundledCount === 0) {
            toastr.info('No bundled agents found to reset.');
            return;
        }
        const result = await new Popup(
            bundledCount === 1
                ? `Reset ${bundledCount} bundled agent to their original template defaults? Their connection profiles and agent-specific settings will be kept.`
                : `Reset ${bundledCount} bundled agents to their original template defaults? Their connection profiles and agent-specific settings will be kept.`,
            POPUP_TYPE.CONFIRM,
        ).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        if (!isCurrent()) throw new Error(uiText('The agents changed. Reopen the reset confirmation.'));
        const changes = [];
        for (const agent of agents) {
            const template = findTemplateForAgent(agent);
            if (!template) continue;
            changes.push(buildResetAgentFromTemplate(agent, template));
        }
        for (const template of missingDefaultBundledTemplates) {
            const freshAgent = buildAgentFromTemplate(template);
            changes.push(freshAgent);
        }
        await saveAgentBatch(changes, 'Reset template defaults');
        for (const template of missingDefaultBundledTemplates) autoSeededTemplateIds.add(String(template.id ?? '').trim());
        if (missingDefaultBundledTemplates.length > 0) {
            persistExtensionState();
        }
        await refreshSavedAgents(changes.map(agent => agent.id));
        toastr.success(changes.length === 1
            ? `Reset ${changes.length} bundled agent to defaults.`
            : `Reset ${changes.length} bundled agents to defaults.`);
    }));
    // Refresh profiles when chat changes (profiles may have been added/removed)
    const refreshProfileUi = () => {
        refreshConnectionProfileUi();
        populateGlobalNotificationToggle();
        populateGlobalExecutionModeDropdown();
    };

    watchAgentList();
    eventSource.on(event_types.CHAT_CHANGED, refreshProfileUi);
    trackPlotCompassScopes(() => {
        refreshCompanionPanel();
        refreshCompanionCards();
    });

    const connectionProfileEvents = [
        event_types.CONNECTION_PROFILE_LOADED,
        event_types.CONNECTION_PROFILE_CREATED,
        event_types.CONNECTION_PROFILE_UPDATED,
        event_types.CONNECTION_PROFILE_DELETED,
    ].filter(Boolean);

    for (const eventName of connectionProfileEvents) {
        eventSource.on(eventName, refreshProfileUi);
    }

    onAgentGenerationStateChanged(refreshGenerationUi);
    document.addEventListener('neconyan:roleplay-job-controls', event => {
        const stop = event.detail?.background ? event.detail.stop : null;
        backgroundReplyStop = typeof stop === 'function' ? stop : null;
        ensureComposerCancelButton();
        const cancelButton = document.getElementById('ica--cancel-agents');
        if (cancelButton instanceof HTMLElement) {
            cancelButton.hidden = !isAgentGenerationActive() && !backgroundReplyStop;
        }
    });
    $(document).on('click', '#mes_stop', () => {
        if (!isAgentGenerationActive()) {
            return;
        }

        cancelAgentGeneration();
        refreshGenerationUi();
    });
    eventSource.on(event_types.GENERATION_STARTED, () => {
        lastManualRunFeedback = null;
        refreshGenerationUi(isAgentGenerationActive(), { generationStarting: true });
    });
    for (const eventName of [
        event_types.GENERATION_ENDED,
        event_types.GENERATION_STOPPED,
    ]) {
        eventSource.on(eventName, () => refreshGenerationUi());
    }

    // Listen for Prompt Manager "Send to Agents" events
    window.addEventListener('PromptManagerSendToAgents', agentAction(async (event) => {
        const pm = event.detail.prompt;
        if (!pm) return;

        const agent = createDefaultAgent();
        agent.name = pm.name || 'Imported Prompt';
        agent.prompt = pm.content || '';
        agent.injection.role = pm.role === 'user' ? 1 : pm.role === 'assistant' ? 2 : 0;
        agent.injection.position = pm.injection_position === 1 ? 1 : 0;
        agent.injection.depth = pm.injection_depth || 0;
        agent.injection.order = pm.injection_order ?? 100;
        agent.enabled = false;
        agent.category = 'custom';

        // Map injection_trigger to generationTypes
        if (Array.isArray(pm.injection_trigger) && pm.injection_trigger.length > 0) {
            agent.conditions.generationTypes = pm.injection_trigger.filter(t =>
                ['normal', 'continue', 'impersonate', 'quiet'].includes(t),
            );
        }

        await saveAgent(agent);
        renderAgentList();
        toastr.success(`Created agent "${agent.name}" from prompt.`);
    }));
    // Sync tool agents when API settings change
    const apiSettingsEvents = [
        event_types.MAIN_API_CHANGED,
        event_types.CHATCOMPLETION_SOURCE_CHANGED,
        event_types.CHATCOMPLETION_MODEL_CHANGED,
        event_types.OAI_PRESET_CHANGED_AFTER,
        event_types.SETTINGS_UPDATED,
    ].filter(Boolean);

    for (const eventName of apiSettingsEvents) {
        eventSource.on(eventName, syncToolAgentRegistrations);
    }

    // Sync tool agents when the agents panel is opened
    document.addEventListener('sb:shell-tab-activated', (event) => {
        if (event.detail?.tabId === 'agents') {
            syncToolAgentRegistrations();
            updateAgentTokenCounter();
        }
    });

    window.addEventListener('neconyan:agent-restored', ({ detail }) => {
        void refreshSavedAgents([detail.id]).then(updateAgentTokenCounter).catch(error => console.error('[InChatAgents] A restored agent could not be shown', error));
    });

    window.addEventListener('neconyan:agent-kit-restored', () => {
        redrawTemplateLibrary();
    });

    window.addEventListener('neconyan:assistant-agent-updated', () => {
        renderAgentList();
        updateCompanionButtonVisibility();
        syncToolAgentRegistrations();
        updateAgentTokenCounter();
    });

    // The live server draft has no chat index; keep the message it last drew
    // so its Agent changes icon can open the history before the reply is saved.
    const draftMessages = new WeakMap();
    document.addEventListener('neconyan:roleplay-preview-rendered', ({ detail }) => {
        if (detail?.element) draftMessages.set(detail.element, detail.message);
    });

    $(document).on('click', '.agent-transform-badge, .mes_view_agent_changes', async function () {
        const row = this.closest('.mes');
        const draft = row?.matches('[data-roleplay-draft]') ? draftMessages.get(row) : null;
        if (draft) {
            await showPromptTransformHistoryPopup(draft, null, { readOnly: true });
            return;
        }
        const mesId = $(this).closest('.mes').attr('mesid');
        const messageIndex = Number(mesId);
        await openPromptTransformHistoryPopup(messageIndex);
    });

    $(document).on('click', '.mes_fix_trackers', async function () {
        if (showFixTrackersUnavailableToast()) {
            updateFixTrackersButtonVisibility();
            return;
        }
        const mesId = $(this).closest('.mes').attr('mesid');
        const messageIndex = Number(mesId);
        if (isNaN(messageIndex) || messageIndex < 0) {
            toastr.warning('Invalid message.');
            return;
        }
        await runTrackerFixFromButton(messageIndex, this);
    });

    $(document).on('click', '.mes_rerun_agents', async function () {
        const mesId = $(this).closest('.mes').attr('mesid');
        const messageIndex = Number(mesId);
        if (isNaN(messageIndex) || messageIndex < 0) {
            toastr.warning('Invalid message.');
            return;
        }
        await runRerunAgentsFromButton(messageIndex, this);
    });

    for (const eventName of [
        event_types.CHAT_CHANGED,
        event_types.MORE_MESSAGES_LOADED,
        event_types.USER_MESSAGE_RENDERED,
        event_types.CHARACTER_MESSAGE_RENDERED,
        event_types.CHAT_COMPLETION_PROMPT_READY,
    ].filter(Boolean)) {
        eventSource.on(eventName, () => {
            updateFixTrackersButtonVisibility();
            updateRerunAgentsButtonVisibility();
            updateCompanionButtonVisibility();
            updateAgentTokenCounter();
            if (eventName === event_types.CHAT_CHANGED) notifyTaroGuide();
        });
    }
    updateFixTrackersButtonVisibility();
    updateRerunAgentsButtonVisibility();
    updateCompanionButtonVisibility();
    updateAgentTokenCounter();
})().finally(() => {
    resolveAgentPanelMounted();
    resolveAgentsFirstStart(diceRollerStart);
});
