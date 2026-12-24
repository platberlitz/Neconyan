import { canDeleteBook, canReadBook, canWriteBook, getSettings, getTree, getAllEntryUids } from './tree-store.js';
import { getActivePathfinderCardScope, getPathfinderTreeView } from './runtime-scope.js';
import { ALL_TOOL_NAMES, getActiveTunnelVisionBooks, getContextualLorebooks } from './pathfinder-tool-bridge.js';
import { getFeedItems } from './activity-feed.js';
import { getEnabledToolAgents } from '../agent-store.js';
import { getPathfinderRuntimeAgent, getToolRecursionState, isPathfinderToolEnabledForAgent, syncToolAgentRegistrations } from '../agent-runner.js';
import { formatLocalizedCount, formatLocaleSlots } from '../../../localization-format.js';

function translate(text, key = null) {
    const fn = (globalThis.SillyTavern ?? globalThis.window?.SillyTavern)?.getContext?.()?.translate;
    return typeof fn === 'function' ? fn(text, key) : text;
}

function formatZeroSelectionSummary(pipelineId, candidateCount, stageSummary) {
    if (!stageSummary) {
        if (candidateCount <= 0) {
            return `Enabled (${pipelineId} pipeline). Last run returned 0 entries.`;
        }
        return candidateCount === 1
            ? `Enabled (${pipelineId} pipeline). Last run returned 0 entries from ${candidateCount} candidate.`
            : `Enabled (${pipelineId} pipeline). Last run returned 0 entries from ${candidateCount} candidates.`;
    }
    if (candidateCount <= 0) {
        return `Enabled (${pipelineId} pipeline). Last run returned 0 entries. Stages: ${stageSummary}.`;
    }
    return candidateCount === 1
        ? `Enabled (${pipelineId} pipeline). Last run returned 0 entries from ${candidateCount} candidate. Stages: ${stageSummary}.`
        : `Enabled (${pipelineId} pipeline). Last run returned 0 entries from ${candidateCount} candidates. Stages: ${stageSummary}.`;
}

function formatInjectedSummary(pipelineId, selectedCount, candidateCount) {
    if (candidateCount <= 0) {
        return selectedCount === 1
            ? `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entry.`
            : `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entries.`;
    }
    if (candidateCount === 1) {
        return selectedCount === 1
            ? `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entry from ${candidateCount} candidate.`
            : `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entries from ${candidateCount} candidate.`;
    }
    return selectedCount === 1
        ? `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entry from ${candidateCount} candidates.`
        : `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entries from ${candidateCount} candidates.`;
}

function getRegisteredPathfinderTools(ToolManager) {
    const tools = ToolManager?.tools instanceof Map
        ? [...ToolManager.tools.values()]
        : Array.isArray(ToolManager?.tools)
            ? ToolManager.tools
            : [];

    return ALL_TOOL_NAMES.filter(name =>
        tools.some(tool => tool?.toFunctionOpenAI?.()?.function?.name === name),
    );
}

function formatNameList(names, fallback = 'none') {
    return names.length > 0 ? names.join(', ') : fallback;
}

function getEnabledPathfinderTools(pathfinderAgent, settings = getSettings()) {
    if (!pathfinderAgent) {
        return [];
    }

    // Runtime toolStates are re-synced from the agent right before this runs;
    // when configured they are canonical.
    const toolStates = settings?.toolStates;
    if (toolStates && typeof toolStates === 'object') {
        const configuredNames = ALL_TOOL_NAMES.filter(name => Object.prototype.hasOwnProperty.call(toolStates, name));
        if (configuredNames.length > 0) {
            return configuredNames.filter(name => toolStates[name] !== false);
        }
    }

    // Fall back to the same reader the runner uses for registration decisions
    return ALL_TOOL_NAMES.filter(name => isPathfinderToolEnabledForAgent(pathfinderAgent, name));
}

function getLastPipelineRunMessage(settings) {
    if (!settings.pipelineEnabled) {
        return 'Disabled - entries won\'t be auto-injected';
    }

    const pipelineId = settings.pipelineId || 'default';
    const lastRun = getFeedItems().find(item => item?.type === 'pathfinder_retrieval_detail' && item.mode === 'pipeline');
    if (!lastRun) {
        return `Enabled (${pipelineId} pipeline). No run recorded this session yet - send a message to trigger retrieval.`;
    }

    const metadata = lastRun.metadata || {};
    if (metadata.serverJobId && !metadata.serverRetrievalCompleted) {
        return `Enabled (${pipelineId} pipeline). Server run: ${metadata.serverState}. ${metadata.error || metadata.reason || ''}`;
    }
    const selectedCount = Number(metadata.selectedEntryCount ?? lastRun.selectedEntries?.length ?? 0) || 0;
    const candidateCount = Number(metadata.candidateCount ?? 0) || 0;
    const stageFailure = (lastRun.stageResults || []).find(stage => stage && stage.success === false);
    if (stageFailure) {
        return `Enabled (${pipelineId} pipeline). Last run failed at ${stageFailure.promptId || formatLocaleSlots(translate('stage ${0}', 'scoped.pathfinder.stage_label'), Number(stageFailure.stageIndex ?? 0) + 1)}: ${stageFailure.error || 'unknown error'}.`;
    }

    if (metadata.reason === 'no-readable-lorebooks') {
        return `Enabled (${pipelineId} pipeline). Last run found no readable lorebooks with built trees.`;
    }

    if (metadata.reason === 'no-chat-messages') {
        return `Enabled (${pipelineId} pipeline). Last run skipped because there were no chat messages yet.`;
    }

    if (metadata.timedOut) {
        return `Enabled (${pipelineId} pipeline). Last run timed out after ${metadata.timeoutSeconds || '?'}s before entries could be injected.`;
    }

    if (metadata.error) {
        return `Enabled (${pipelineId} pipeline). Last run failed: ${metadata.error}.`;
    }

    if (metadata.budgetSkippedEntries?.length) {
        return `Enabled (${pipelineId} pipeline). Last run injected ${selectedCount} entries and skipped ${metadata.budgetSkippedEntries.length} to keep within ${metadata.textBudget} tokens of retrieval space.`;
    }

    if (selectedCount === 0) {
        return formatZeroSelectionSummary(pipelineId, candidateCount, getPipelineStageSummary(lastRun.stageResults));
    }

    return formatInjectedSummary(pipelineId, selectedCount, candidateCount);
}

function getToolRegistrationDetail(enabledTools, registeredTools) {
    const missingTools = enabledTools.filter(name => !registeredTools.includes(name));
    const recursion = getToolRecursionState();
    const recursionLimit = Number(recursion?.limit ?? 0) || 0;
    const recursionText = recursionLimit > 0 ? ` Recursion: ${recursion.depth}/${recursionLimit}.` : '';

    return {
        missingTools,
        recursionText,
        registeredText: `Registered: ${formatNameList(registeredTools)}. Enabled: ${formatNameList(enabledTools)}.`,
    };
}

function getPipelineStageSummary(stageResults = []) {
    const locale = globalThis.document?.documentElement?.lang || 'en';
    return stageResults
        .filter(stage => stage && Number.isFinite(Number(stage.entriesFound)))
        .map(stage => {
            const count = Number(stage.entriesFound);
            const stageNum = Number(stage.stageIndex ?? 0) + 1;
            const label = stage.promptId || formatLocaleSlots(translate('stage ${0}', 'scoped.pathfinder.stage_label'), stageNum);
            const countText = formatLocalizedCount(count, locale, {
                one: () => translate('${0} entry', 'scoped.pathfinder.stage_entry_one'),
                many: () => translate('${0} entries', 'scoped.pathfinder.stage_entry_many'),
                oneCategory: locale === 'is-is',
            });
            return `${label}: ${countText}`;
        })
        .join('; ');
}

export async function runDiagnostics() {
    const results = {};

    try {
        syncToolAgentRegistrations();
    } catch (error) {
        console.warn('[Pawthfinder] Diagnostics could not refresh tool registrations before checks.', error);
    }
    const s = getSettings();

    // Check enabled lorebooks
    const manualBooks = (s.enabledLorebooks || []);
    const contextualBooks = s.includeContextualLorebooks === false ? [] : getContextualLorebooks();
    const books = getActiveTunnelVisionBooks();
    results['Lorebooks'] = {
        ok: books.length > 0,
        message: books.length > 0
            ? formatLocaleSlots(translate('${0} lorebook(s) available: ${1}. Manual: ${2}; contextual: ${3}.'), books.length, books.join(', '), manualBooks.length, contextualBooks.length)
            : 'No lorebooks selected or attached - select one above or attach chat/character/persona lore.',
    };

    // Check pipeline mode
    results['Pipeline Mode'] = {
        ok: true,
        message: getLastPipelineRunMessage(s),
    };

    // Check sidecar/tool mode
    results['Tool Mode'] = {
        ok: true,
        message: s.sidecarEnabled
            ? 'Enabled - AI can use Pawthfinder tools'
            : 'Disabled - AI cannot call Pawthfinder tools',
    };

    // Check trees built
    const activeBooks = getActiveTunnelVisionBooks();
    const scope = getActivePathfinderCardScope();
    let treesBuilt = 0;
    let totalEntries = 0;

    for (const bookName of activeBooks) {
        const tree = getTree(bookName);
        if (tree) {
            treesBuilt++;
            // Count what Pawthfinder can see for the current card, not hidden entries.
            totalEntries += getAllEntryUids(getPathfinderTreeView(bookName, scope, tree)).length;
        }
    }

    results['Waypoint Trees'] = {
        ok: treesBuilt === activeBooks.length || activeBooks.length === 0,
        message: activeBooks.length === 0
            ? 'No lorebooks enabled'
            : treesBuilt === activeBooks.length
                ? formatLocaleSlots(translate('${0} tree(s) built with ${1} total entries'), treesBuilt, totalEntries)
                : formatLocaleSlots(translate('${0}/${1} browser trees built. Server retrieval builds its own trees automatically.'), treesBuilt, activeBooks.length),
    };

    // Check tool registration
    const ToolManager = window?.SillyTavern?.getContext?.()?.ToolManager;
    const isToolCallingSupported = ToolManager?.isToolCallingSupported?.() ?? false;

    if (s.sidecarEnabled) {
        const enabledAgents = getEnabledToolAgents();
        const pathfinderAgent = getPathfinderRuntimeAgent(enabledAgents);
        const registeredTools = getRegisteredPathfinderTools(ToolManager);
        const enabledPathfinderToolNames = getEnabledPathfinderTools(pathfinderAgent, s);
        const registrationDetail = getToolRegistrationDetail(enabledPathfinderToolNames, registeredTools);

        if (enabledPathfinderToolNames.length > 0 && enabledPathfinderToolNames.every(name => registeredTools.includes(name))) {
            if (isToolCallingSupported) {
                results['Tool Registration'] = {
                    ok: true,
                    message: `All ${enabledPathfinderToolNames.length} enabled Pawthfinder tool(s) registered and active. ${registrationDetail.registeredText}${registrationDetail.recursionText}`,
                };
            } else {
                results['Tool Registration'] = {
                    ok: false,
                    message: formatLocaleSlots(translate('${0} Pawthfinder tool(s) registered, but tool calling is not supported for the current API/settings. ${1} Enable "Function Calling" in OpenAI settings and ensure the current model supports tools.'), registeredTools.length, registrationDetail.registeredText),
                };
            }
        } else if (!pathfinderAgent) {
            results['Tool Registration'] = {
                ok: false,
                message: 'Tool mode is enabled, but the Pawthfinder tool agent is not active right now. Enable Pawthfinder as a tool agent, then reopen settings or reload agents.',
            };
        } else if (enabledPathfinderToolNames.length === 0) {
            console.debug('[Pawthfinder] Diagnostics found no enabled Pawthfinder tools.', {
                agentTools: pathfinderAgent?.tools ?? [],
                registeredTools,
                sidecarEnabled: s.sidecarEnabled,
            });
            results['Tool Registration'] = {
                ok: false,
                message: 'Tool mode is enabled, but every Pawthfinder tool toggle is off. Re-enable at least one Pawthfinder tool in Tool Settings.',
            };
        } else if (registeredTools.length === 0) {
            results['Tool Registration'] = {
                ok: false,
                message: isToolCallingSupported
                    ? 'Tools are configured but not registered with ToolManager. Try reloading the extension or switching API sources.'
                    : 'Tool calling is not supported for the current API/settings. Enable "Function Calling" in OpenAI settings and ensure the current model supports tools.',
            };
        } else {
            results['Tool Registration'] = {
                ok: false,
                message: `Partial: ${registeredTools.length}/${enabledPathfinderToolNames.length} enabled Pawthfinder tools registered. Missing: ${formatNameList(registrationDetail.missingTools)}. ${registrationDetail.registeredText}${registrationDetail.recursionText}`,
            };
        }
    } else {
        results['Tool Registration'] = {
            ok: true,
            message: 'Tool mode disabled - skipped. Tool agents are not required unless you want Pawthfinder tools.',
        };
    }

    // Check tool calling support
    if (s.sidecarEnabled && ToolManager) {
        results['Tool Calling'] = {
            ok: isToolCallingSupported,
            message: isToolCallingSupported
                ? 'Tool calling is supported for the current API/settings'
                : 'Tool calling is NOT supported. Enable "Function Calling" in OpenAI settings and ensure the current model supports tools.',
        };
    }

    const readableBooks = activeBooks.filter(book => canReadBook(book, s));
    const writableBooks = activeBooks.filter(book => canWriteBook(book, s));
    const deletableBooks = activeBooks.filter(book => canDeleteBook(book, s));
    results['Tool Permissions'] = {
        ok: activeBooks.length === 0 || readableBooks.length > 0,
        message: activeBooks.length === 0
            ? 'No active lorebooks, permissions will apply after selecting a book.'
            : `Read: ${formatNameList(readableBooks)}. Write: ${formatNameList(writableBooks)}. Delete: ${formatNameList(deletableBooks)}.`,
    };

    results['Lorebook Auto-Sync'] = {
        ok: true,
        message: s.autoSyncLorebooksOnChatChange === false
            ? `Disabled. Contextual lorebooks detected: ${formatNameList(contextualBooks)}.`
            : `Enabled. Pawthfinder will reset selected lorebooks to current chat context (${formatNameList(contextualBooks)}).`,
    };

    const lastPipelineDetail = getFeedItems().find(item => item?.type === 'pathfinder_retrieval_detail' && item.mode === 'pipeline');
    const skippedNaturalCount = Number(lastPipelineDetail?.metadata?.skippedNaturalActivationCount ?? 0) || 0;
    results['World Info Dedupe'] = {
        ok: true,
        message: s.dedupeNaturalActivation === false
            ? 'Disabled. Pawthfinder may inject entries that World Info also activates naturally.'
            : (skippedNaturalCount === 1
                ? `Enabled. Last pipeline skipped ${skippedNaturalCount} naturally activated entry.`
                : `Enabled. Last pipeline skipped ${skippedNaturalCount} naturally activated entries.`),
    };

    results['World Info Keywords'] = {
        ok: true,
        message: s.suppressKeywordActivation === true
            ? `Off for Pawthfinder's readable books (${formatNameList(readableBooks)}). Constant and sticky entries still activate, and keywords return if a retrieval fails.`
            : 'On. World Info keyword activation runs normally.',
    };

    // Check connection profile
    results['Connection Profile'] = {
        ok: true,
        message: s.modelConnection === 'manual' ? `Manual retrieval model: ${s.modelOverride || translate('not set', 'scoped.pathfinder.model_not_set')}` : s.connectionProfile
            ? `Using profile: ${s.connectionProfile}`
            : 'Using main model',
    };

    results['Decision Model'] = {
        ok: s.modelConnection !== 'manual' || Boolean(s.modelEndpoint && s.modelOverride),
        message: `Protocol: ${!s.decisionMode || s.decisionMode === 'auto' ? translate('auto', 'scoped.pathfinder.protocol_auto') : s.decisionMode}. Threshold: ${s.decisionThreshold ?? translate('model default', 'scoped.pathfinder.threshold_default')}. Decision scores appear in the retrieval log.`,
    };

    return results;
}
