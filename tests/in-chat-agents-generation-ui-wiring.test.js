import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'index.js'), 'utf8');
const publicIndexSource = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
const companionUiSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'companion', 'companion-ui.js'), 'utf8');
const agentRunnerSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'agent-runner.js'), 'utf8');
const extensionStyleSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'style.css'), 'utf8');
const editorTemplateSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'editor.html'), 'utf8');
const settingsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'settings.html'), 'utf8');
const coreScriptSource = readFileSync(path.join(repoRoot, 'public', 'script.js'), 'utf8');

function getFunctionSource(name) {
    const marker = `function ${name}(`;
    const start = indexSource.indexOf(marker);

    expect(start).toBeGreaterThanOrEqual(0);

    const bodyStart = indexSource.indexOf(') {', start) + 2;
    let depth = 0;

    for (let index = bodyStart; index < indexSource.length; index++) {
        const char = indexSource[index];
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth--;
            if (depth === 0) {
                return indexSource.slice(start, index + 1);
            }
        }
    }

    throw new Error(`Unable to find function source for ${name}`);
}

describe('in-chat agents generation UI wiring', () => {
    test('keeps the send controls usable while agents run', () => {
        const updateSource = getFunctionSource('updateAgentGenerationSendControls');

        expect(indexSource).toContain('activateSendButtons');
        expect(updateSource).toContain('if (!generationStarting && !is_send_press && !is_group_generating)');
        expect(updateSource).toContain('activateSendButtons();');
        // Agent passes must not hide Send: the owner wants to keep chatting while they finish.
        expect(indexSource).not.toContain('deactivateSendButtons');
    });

    test('a starting reply never restores Send, so it cannot end itself and drop its injections', () => {
        const runtime = vm.createContext({
            is_send_press: false,
            is_group_generating: false,
            activations: 0,
            ensureComposerCancelButton: () => {},
            isAgentGenerationActive: () => false,
            document: { getElementById: () => null },
            HTMLElement: class {},
        });
        runtime.activateSendButtons = () => { runtime.activations++; };
        vm.runInContext(getFunctionSource('updateAgentGenerationSendControls'), runtime);

        runtime.updateAgentGenerationSendControls(false, { generationStarting: true });
        expect(runtime.activations).toBe(0);
        runtime.updateAgentGenerationSendControls(false);
        expect(runtime.activations).toBe(1);
    });

    test('a server reply running Companions shows the Agents stop and routes it to the reply cancel', () => {
        class FakeElement {
            hidden = false;
            listeners = {};
            addEventListener(type, listener) { this.listeners[type] = listener; }
            setAttribute() {}
        }
        const elements = {};
        const rightForm = Object.assign(new FakeElement(), { prepend(button) { elements[button.id] = button; } });
        const runtime = vm.createContext({
            is_send_press: true,
            is_group_generating: false,
            agentActive: false,
            agentCancels: 0,
            backgroundReplyStop: null,
            HTMLElement: FakeElement,
            document: {
                getElementById: id => id === 'rightSendForm' ? rightForm : elements[id] ?? null,
                createElement: () => new FakeElement(),
            },
            t: strings => strings.join(''),
            activateSendButtons: () => {},
            refreshGenerationUi: () => {},
        });
        runtime.isAgentGenerationActive = () => runtime.agentActive;
        runtime.cancelAgentGeneration = () => { runtime.agentCancels++; };
        vm.runInContext(`${getFunctionSource('ensureComposerCancelButton')}\n${getFunctionSource('updateAgentGenerationSendControls')}`, runtime);

        runtime.updateAgentGenerationSendControls(false);
        const button = elements['ica--cancel-agents'];
        expect(button.hidden).toBe(true);

        let replyCancels = 0;
        runtime.backgroundReplyStop = () => { replyCancels++; };
        runtime.updateAgentGenerationSendControls(false);
        expect(button.hidden).toBe(false);
        button.listeners.click();
        expect(replyCancels).toBe(1);
        expect(runtime.agentCancels).toBe(0);

        runtime.agentActive = true;
        button.listeners.click();
        expect(runtime.agentCancels).toBe(1);
        expect(replyCancels).toBe(1);

        expect(indexSource).toContain('document.addEventListener(\'neconyan:roleplay-job-controls\'');
        expect(coreScriptSource).toContain('new CustomEvent(\'neconyan:roleplay-job-controls\'');
    });

    test('subscribes agent state changes and routes send-bar stop clicks to agent cancel', () => {
        expect(indexSource).toContain('onAgentGenerationStateChanged(refreshGenerationUi);');
        expect(indexSource).toContain('$(document).on(\'click\', \'#mes_stop\'');
        expect(indexSource).toContain('cancelAgentGeneration();');
    });

    test('refreshes generation UI from core events without forwarding payloads', () => {
        expect(indexSource).toContain('event_types.GENERATION_STARTED');
        expect(indexSource).toContain('event_types.GENERATION_ENDED');
        expect(indexSource).toContain('event_types.GENERATION_STOPPED');
        expect(indexSource).toContain('eventSource.on(eventName, () => refreshGenerationUi());');
        expect(indexSource).not.toContain('eventSource.on(eventName, refreshGenerationUi);');
        expect(indexSource).toContain('refreshGenerationUi(isAgentGenerationActive(), { generationStarting: true });');
    });

    test('wires companion message cards and actions into chat rendering', () => {
        expect(publicIndexSource).toContain('mes_run_companions');
        expect(companionUiSource).toContain('renderCompanionResultsForMessage');
        expect(companionUiSource).toContain('ica--companion-ledger');
        expect(companionUiSource).toContain('data-action="regenerate"');
        expect(companionUiSource).toContain('updateCompanionResult(message, agentId');
        expect(extensionStyleSource).toContain('.ica--companion-card');
        expect(extensionStyleSource).toContain('.mes_run_companions--running');
    });

    test('shows Rerun agents for assistant messages when an after-reply prompt agent is runnable', () => {
        const hasRunnable = getFunctionSource('hasRunnableRerunAgents');
        expect(hasRunnable).toContain('agent.postProcess?.promptTransformEnabled');
        expect(hasRunnable).toContain('(agent.phase === \'post\' || agent.phase === \'both\')');

        const update = getFunctionSource('updateRerunAgentsButtonVisibility');
        expect(update).toContain('document.querySelectorAll(\'.mes_rerun_agents\')');
        expect(update).toContain('if (button.style.display !== display) button.style.display = display;');
        expect(update).not.toContain('.toggle(');
        expect(publicIndexSource).toContain('class="mes_button mes_rerun_agents');
        expect(publicIndexSource).toContain('data-i18n="[title]Rerun agents"');
        expect(settingsSource).toContain('automatic after-reply agents and the Rerun agents button');
    });

    test('queues a message rerun as one manual batch and clears its busy state', () => {
        const run = getFunctionSource('runRerunAgentsFromButton');
        expect(run).toContain('rerunPostGenerationAgentsOnMessage(messageIndex, { cancelRevision })');
        expect(run).toContain('rerunAgentsRunning.has(runKey)');
        expect(run).toContain('addClass(\'mes_rerun_agents--running\')');
        expect(run).toContain('refreshGenerationUi();');
        expect(indexSource).toContain('$(document).on(\'click\', \'.mes_rerun_agents\'');
        expect(extensionStyleSource).toContain('.mes_rerun_agents--running');
        expect(indexSource).toContain('event_types.MORE_MESSAGES_LOADED');
    });

    test('wires companion AI Maker in the editor', () => {
        expect(editorTemplateSource).toContain('ica--editor-companion-maker');
        expect(editorTemplateSource).toContain('AI Maker');
        expect(indexSource).toContain('generateCompanionKitWithAI');
        expect(indexSource).toContain('Applied generated companion. Review and save when ready.');
    });

    test('passes custom tracker regeneration instructions into the LLM prompt', () => {
        const source = getFunctionSource('generateTrackerKitWithAI');

        expect(source).toContain('extraInstructions = \'\'');
        expect(source).toContain('Extra custom instructions for this generation:');
        expect(source).toContain('extraInstructions || \'(none)\'');
    });

    test('wires custom tracker HTML preview and regeneration controls', () => {
        const previewSource = getFunctionSource('buildTrackerHtmlPreviewNode');
        const popupSource = getFunctionSource('buildTrackerPreviewPopupContent');

        expect(previewSource).toContain('applyRegexScriptList');
        expect(previewSource).toContain('AGENT_REGEX_PLACEMENT.AI_OUTPUT');
        expect(previewSource).toContain('ica--tracker-preview-frame');
        expect(popupSource).toContain('ica--tracker-builder-extra-instructions');
        expect(indexSource).toContain('text: \'Regenerate\'');
        expect(indexSource).toContain('trackerPreviewPopup.content.innerHTML');
        expect(extensionStyleSource).toContain('.ica--tracker-preview-frame');
    });

    test('keeps companion settings labels clear and aligned', () => {
        expect(editorTemplateSource).toContain('ica--companion-core-grid');
        expect(extensionStyleSource).toContain('.ica--companion-core-grid');
        expect(extensionStyleSource).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));');
        expect(editorTemplateSource).toContain('Share one request with linked companions');
        expect(editorTemplateSource).toContain('Shares one request with');
        expect(editorTemplateSource).toContain('Turn it on to list your enabled companions');
        expect(editorTemplateSource).toContain('ica--editor-companion-sendContextToCompanions');
        expect(editorTemplateSource).toContain('Send latest notes to other companions');
        expect(editorTemplateSource).toContain('Sends notes to');
        expect(editorTemplateSource).toContain('ica--editor-companion-contextRecipientAgentIds');
        expect(editorTemplateSource).toContain('ica--editor-companion-waitForDependencies');
        expect(editorTemplateSource).toContain('Wait for linked companions');
        expect(editorTemplateSource).toContain('Include note history in the prompt');
        expect(editorTemplateSource).toContain('History count');
        expect(editorTemplateSource).toContain('Choose all completed notes or set how many recent notes to include.');
        expect(editorTemplateSource).toContain('<span>Include all completed notes</span>');
        expect(editorTemplateSource).toContain('<span>Keep notes when the reply is hidden</span>');
        // The depth input disables itself when "keep all" is on, so no prose warning is needed.
        expect(editorTemplateSource).not.toContain('Cannot be turned on with');
        expect(editorTemplateSource).not.toContain('Batch with compatible companions');
    });

    test('persists companion context-send and dependency delay toggles', () => {
        const readSource = getFunctionSource('readCompanionConfigFromEditor');
        const writeSource = getFunctionSource('writeCompanionConfigToEditor');

        expect(indexSource).toContain('#ica--editor-companion-sendContextToCompanions');
        expect(indexSource).toContain('#ica--editor-companion-contextRecipientAgentIds');
        expect(readSource).toContain('sendContextToCompanions: root.find(\'#ica--editor-companion-sendContextToCompanions\').prop(\'checked\')');
        expect(readSource).toContain('contextRecipientAgentIds: normalizeStringIdList(root.find(\'#ica--editor-companion-contextRecipientAgentIds\').val())');
        expect(writeSource).toContain('editorEl.find(\'#ica--editor-companion-sendContextToCompanions\').prop(\'checked\', nextCompanion.sendContextToCompanions);');
        expect(writeSource).toContain('updateCompanionContextRecipientOptions(nextCompanion.contextRecipientAgentIds);');
        expect(indexSource).toContain('#ica--editor-companion-waitForDependencies');
        expect(readSource).toContain('waitForDependencies: root.find(\'#ica--editor-companion-waitForDependencies\').prop(\'checked\')');
        expect(writeSource).toContain('editorEl.find(\'#ica--editor-companion-waitForDependencies\').prop(\'checked\', nextCompanion.waitForDependencies);');
    });

    test('persists companion chat history and projects it into prompt-only messages', () => {
        const readSource = getFunctionSource('readCompanionConfigFromEditor');
        const writeSource = getFunctionSource('writeCompanionConfigToEditor');

        expect(indexSource).toContain('editorEl.find(\'#ica--editor-companion-includeInChatHistory\').prop(\'checked\', companion.includeInChatHistory);');
        expect(readSource).toContain('includeInChatHistory: root.find(\'#ica--editor-companion-includeInChatHistory\').prop(\'checked\')');
        expect(readSource).toContain('chatHistoryDepth: Number(historyCount.read())');
        expect(readSource).toContain('includeAllChatHistory: root.find(\'#ica--editor-companion-includeAllChatHistory\').prop(\'checked\')');
        expect(readSource).toContain('keepInChatHistoryWhenHostHidden: root.find(\'#ica--editor-companion-keepInChatHistoryWhenHostHidden\').prop(\'checked\')');
        expect(writeSource).toContain('editorEl.find(\'#ica--editor-companion-includeInChatHistory\').prop(\'checked\', nextCompanion.includeInChatHistory);');
        expect(writeSource).toContain('historyCount.write(nextCompanion.chatHistoryDepth);');
        expect(indexSource).toContain('const allHistoryInput = editorEl.find(\'#ica--editor-companion-includeAllChatHistory\').prop(\'checked\', companion.includeAllChatHistory);');
        expect(writeSource).toContain('allHistoryInput.prop(\'checked\', nextCompanion.includeAllChatHistory);');
        expect(writeSource).toContain('editorEl.find(\'#ica--editor-companion-keepInChatHistoryWhenHostHidden\').prop(\'checked\', nextCompanion.keepInChatHistoryWhenHostHidden);');
        expect(indexSource).toContain('historyDepthInput.prop(\'disabled\', excluded || allHistoryInput.prop(\'checked\'));');
        expect(getFunctionSource('saveEditorChanges')).toContain('syncCompanionChatHistoryConfig(draft) > 0');
        expect(coreScriptSource).toContain('const companionRewriteTarget = companionHistoryTarget');
        expect(coreScriptSource).toContain('const companionFeedbackTarget = companionHistoryTarget');
        expect(coreScriptSource).toContain('companionHistoryTarget: companionFeedbackTarget');
        expect(agentRunnerSource).toContain('companionRuntime?.stripAuxiliaryTrackerEchoes?.(message.mes, undefined, activeAgents)');
        expect(agentRunnerSource).toContain('recordAppliedTransformation(message, historyBaselineText, promptRuns)');
        expect(coreScriptSource).toContain('isContinue || type === \'swipe\' || type === \'regenerate\' ? lastMessage : null');
        expect(coreScriptSource).toContain('message !== companionRewriteTarget');
        expect(coreScriptSource).toContain('!message.extra?.[IGNORE_SYMBOL]');
        expect(coreScriptSource).toContain(').filter(message => !message.extra?.[IGNORE_SYMBOL]);');
        expect(coreScriptSource).toContain('consolidateCompanionChatHistory(companionCandidateMessages, companionChatHistory');
        expect(coreScriptSource).toContain('const promptChat = storyRetryPrefix ? [...chat.slice(0, -1), structuredClone(storyRetryPrefix)] : chat;');
        expect(coreScriptSource).toContain('const lastMessage = promptChat[promptChat.length - 1];');
        expect(coreScriptSource).toMatch(/companionRewriteTarget && !promptChat\.includes\(companionRewriteTarget\)\s*\? \[\.\.\.promptChat, companionRewriteTarget\]\s*: promptChat/);
        expect(coreScriptSource).toContain('visibleCompanionPolicyMessages = filterGroupPromptMessages(companionPolicyMessages)');
        expect(coreScriptSource).toContain('policyMessages: visibleCompanionPolicyMessages');
        expect(coreScriptSource.match(/companionHistoryTarget: companionRewriteTarget/g)).toHaveLength(2);
        expect(coreScriptSource).toContain('hasCompanionChatHistoryForHiddenHost(x, excludedCompanionPromptIds)');
        expect(coreScriptSource).toContain('consolidateCompanionChatHistory(companionCandidateMessages, companionChatHistory');
        expect(coreScriptSource).toContain('chatItem === consolidatedCompanionHistoryHost');
        expect(coreScriptSource).toContain('original: sourceMessage.is_system ? \'\' : sourceMessage.mes');
        expect(coreScriptSource).toContain('const contextSourceMessage = hiddenCompanionHistory ? \'\' : promptMediaText({ ...promptRecord, mes: originalMessage }, 0, mediaProjection)');
        expect(coreScriptSource).toContain('const worldInfoContextSourceMessage = hiddenCompanionHistory ? \'\' : promptMediaText({ ...promptRecord, mes: worldInfoSourceMessage }, 0, mediaProjection)');
        expect(coreScriptSource).toContain('const consolidatedContextMessage = [contextMessage, ...retainedContributions.map(contribution => contribution.content)]');
        expect(coreScriptSource).toContain('const fileContent = hiddenCompanionHistory ? \'\' : await appendFileContent(chatItem, \'\');');
        expect(coreScriptSource).toContain('extra: hiddenCompanionHistory ? {} : promptRecord.extra');
        expect(coreScriptSource).toContain('is_system: hiddenCompanionHistory ? false : chatItem.is_system');
        expect(coreScriptSource).toContain('getRegexedString(worldInfoContextSourceMessage, regexType, options)');
        expect(indexSource).toContain('includeInChatHistory: currentCompanion.includeInChatHistory');
        expect(indexSource).toContain('chatHistoryDepth: currentCompanion.chatHistoryDepth');
        expect(indexSource).toContain('includeAllChatHistory: currentCompanion.includeAllChatHistory');
        expect(indexSource).toContain('keepInChatHistoryWhenHostHidden: currentCompanion.keepInChatHistoryWhenHostHidden');
        expect(extensionStyleSource).toContain('dialog.popup.wide_dialogue_popup:has(#ica--editor) {');
        expect(extensionStyleSource).toContain('width: 100dvw;');
    });

    test('keeps the quick-chip target action touch-sized on coarse pointers', () => {
        const coarsePointerStart = extensionStyleSource.indexOf('@media (pointer: coarse), (any-pointer: coarse)');
        const coarsePointerEnd = extensionStyleSource.indexOf('.mes_fix_trackers--running', coarsePointerStart);
        const coarsePointerStyles = extensionStyleSource.slice(coarsePointerStart, coarsePointerEnd);

        expect(coarsePointerStart).toBeGreaterThanOrEqual(0);
        expect(coarsePointerStyles).toContain(`.ica--quick-chip-apply-target {
        width: 44px;
        min-width: 44px;
    }`);
        expect(coarsePointerStyles).toContain(`.ica--quick-chip-apply,
    .ica--quick-chip-apply-target,
    .ica--quick-chip-pin {
        height: 44px;
        min-height: 44px;
    }`);
        expect(coarsePointerStyles).toContain(`.ica--quick-chip-actions {
        align-items: center;
    }`);
    });

    test('lists all enabled side companions in batch selector regardless of compatibility', () => {
        const source = getFunctionSource('getCompanionBatchOptionsForAgent');
        expect(source).not.toContain('getCompanionBatchCompatibilityKey');
        expect(source).toContain('isAgentEnabledForCurrentScope(candidate)');
        expect(source).toContain('isCompanionAgent(candidate)');
        expect(source).toContain('referenceIds: getCompanionReferenceIds(candidate)');
    });

    test('selects companion links by saved id or source template id', () => {
        const batchSource = getFunctionSource('updateCompanionBatchAgentOptions');
        const contextRecipientSource = getFunctionSource('updateCompanionContextRecipientOptions');
        const dependencySource = getFunctionSource('updateCompanionDependencyOptions');

        for (const source of [batchSource, contextRecipientSource, dependencySource]) {
            expect(source).toContain('refreshAgentReferenceOptions(');
        }
        const shared = getFunctionSource('refreshAgentReferenceOptions');
        expect(shared).toContain('options.flatMap(option => option.referenceIds)');
        expect(shared).toContain('option.referenceIds.some(id => selected.has(id))');
        expect(shared).not.toContain('toLowerCase');
    });

    test('migrates Level Up and User-based Stats context links once', () => {
        const migrationSource = getFunctionSource('migrateLevelUpStatsContextLinks');
        const defaultSource = getFunctionSource('applyLevelUpStatsContextLinkDefault');

        expect(indexSource).toContain('LEVEL_UP_STATS_CONTEXT_LINKS_VERSION');
        expect(indexSource).toContain('LEVEL_UP_COMPANION_TEMPLATE_ID');
        expect(indexSource).toContain('USER_BASED_STATS_TEMPLATE_ID');
        expect(defaultSource).toContain('sendContextToCompanions: true');
        expect(defaultSource).toContain('contextRecipientAgentIds: recipientIds');
        expect(defaultSource).toContain('dependencies: dependencyIds');
        expect(defaultSource).toContain('waitForDependencies');
        expect(indexSource).toContain('const LEVEL_UP_STATS_CONTEXT_LINKS_VERSION = 2;');
        expect(migrationSource).toContain('levelUpStatsContextLinksVersion');
        expect(indexSource).toContain('await migrateLevelUpStatsContextLinks();');
    });

    test('gives installed bundled companions their kept-note placement once without touching other agents', async () => {
        const settings = {};
        const saved = [];
        const templates = new Map([
            ['tpl-keeper', { companion: { chatHistoryPlacement: 'block' } }],
            ['tpl-chat', { companion: { chatHistoryPlacement: 'source' } }],
            ['tpl-tracker', { companion: { includeSystemPrompt: false } }],
        ]);
        const agents = [
            { id: 'keeper', sourceTemplateId: 'tpl-keeper', companion: { chatHistoryPlacement: 'latest' } },
            { id: 'chat', sourceTemplateId: 'tpl-chat', companion: { chatHistoryPlacement: 'latest' } },
            { id: 'chosen', sourceTemplateId: 'tpl-chat', companion: { chatHistoryPlacement: 'block' } },
            { id: 'tracker', sourceTemplateId: 'tpl-tracker', companion: { chatHistoryPlacement: 'latest' } },
            { id: 'custom', sourceTemplateId: '', companion: { chatHistoryPlacement: 'latest' } },
        ];
        const runtime = vm.createContext({
            structuredClone,
            KEPT_NOTES_PLACEMENT_DEFAULTS_VERSION: 1,
            getGlobalSettings: () => settings,
            setGlobalSettings: update => Object.assign(settings, update),
            persistExtensionState: () => {},
            getAgents: () => agents,
            findSourceTemplateForAgent: agent => templates.get(agent.sourceTemplateId) ?? null,
            saveAgent: async agent => saved.push(agent),
        });
        vm.runInContext(`async ${getFunctionSource('migrateKeptNotesPlacementDefaults')}`, runtime);

        await expect(runtime.migrateKeptNotesPlacementDefaults()).resolves.toBe(2);
        expect(saved.map(agent => [agent.id, agent.companion.chatHistoryPlacement])).toEqual([['keeper', 'block'], ['chat', 'source']]);
        expect(settings.keptNotesPlacementDefaultsVersion).toBe(1);
        await expect(runtime.migrateKeptNotesPlacementDefaults()).resolves.toBe(0);
        expect(indexSource).toContain('await migrateKeptNotesPlacementDefaults();');
    });

    test('lets the editor choose where kept notes go and shows placement fields for a labelled block', () => {
        expect(editorTemplateSource).toContain('id="ica--editor-companion-chatHistoryPlacement"');
        for (const value of ['latest', 'source', 'block']) expect(editorTemplateSource).toContain(`<option value="${value}">`);
        expect(getFunctionSource('readCompanionConfigFromEditor')).toContain('chatHistoryPlacement: root.find(\'#ica--editor-companion-chatHistoryPlacement\')');
        expect(getFunctionSource('writeCompanionConfigToEditor')).toContain('find(\'#ica--editor-companion-chatHistoryPlacement\').val(');
        expect(editorTemplateSource).toContain('id="ica--editor-companion-chatHistoryInsertDepth"');
        expect(getFunctionSource('readCompanionConfigFromEditor')).toContain('chatHistoryInsertDepth: parseCompanionChatHistoryInsertDepth(root.find(\'#ica--editor-companion-chatHistoryInsertDepth\')');
        expect(getFunctionSource('writeCompanionConfigToEditor')).toContain('find(\'#ica--editor-companion-chatHistoryInsertDepth\').val(');
        expect(indexSource).toContain('chatHistoryInsertDepth: currentCompanion.chatHistoryInsertDepth');
        expect(getFunctionSource('updatePhaseVisibility')).toContain('isEditorKeptNotesBlock()');
        expect(getFunctionSource('isEditorKeptNotesBlock')).toContain('=== \'block\'');
    });

    test('bundled templates agree on where each companion keeps its notes', () => {
        const templateDir = path.join(repoRoot, 'public', 'scripts', 'extensions', 'in-chat-agents', 'templates');
        const indexed = JSON.parse(readFileSync(path.join(templateDir, 'index.json'), 'utf8'));
        const placements = new Map(indexed.filter(template => template.companion?.chatHistoryPlacement)
            .map(template => [template.id, template.companion.chatHistoryPlacement]));
        for (const file of readdirSync(templateDir).filter(name => name.endsWith('.json') && name !== 'index.json')) {
            const parsed = JSON.parse(readFileSync(path.join(templateDir, file), 'utf8'));
            for (const template of Array.isArray(parsed) ? parsed : [parsed]) {
                if (!template?.id || !placements.has(template.id)) continue;
                expect([template.id, template.companion?.chatHistoryPlacement]).toEqual([template.id, placements.get(template.id)]);
            }
        }
        expect(placements.get('tpl-memory-shard-companion')).toBe('block');
        expect(placements.get('tpl-continuity-companion')).toBe('block');
        expect(placements.get('tpl-chatroom-companion')).toBe('source');
        expect(placements.get('tpl-dialogue-humaniser')).toBe('source');
        expect([...placements.values()].every(value => ['source', 'block'].includes(value))).toBe(true);
    });

    test('targets inline and companion tracker fixes independently', () => {
        const visibilitySource = getFunctionSource('updateFixTrackersButtonVisibility');
        const runSource = getFunctionSource('runTrackerFixFromButton');
        const globalButtonStart = indexSource.indexOf('$(\'#ica--fixTrackers\').on(\'click\'');
        const globalButtonEnd = indexSource.indexOf('$(\'#ica--templatesCallout\')', globalButtonStart);
        const globalButtonSource = indexSource.slice(globalButtonStart, globalButtonEnd);

        expect(visibilitySource).toContain('hasInlineCandidates');
        expect(visibilitySource).toContain('hasCompanionCandidates');
        expect(visibilitySource).toContain('const isAssistantMessage = isNonSystemMessage');
        expect(visibilitySource).toContain('(hasInlineCandidates && isAssistantMessage)');
        expect(visibilitySource).toContain('(hasCompanionCandidates && isNonSystemMessage)');
        expect(runSource).toContain('hasRunnableInlineTrackerAgents()');
        expect(runSource).toContain('hasRunnableCompanionTrackerAgents()');
        expect(runSource).toContain('const cancelRevision = getAgentGenerationCancelRevision();');
        expect(runSource).toContain('const fixChatId = getCurrentChatId();');
        expect(runSource).toContain('isFixContextCurrent()');
        expect(runSource).toContain('runTrackerFixOnMessage(inlineMessageIndex, { cancelRevision })');
        expect(runSource).toContain('runTrackerCompanionsOnMessage(companionMessageIndex, {\n                cancelRevision,');
        expect(runSource).toContain('No assistant reply selected to fix trackers on.');
        expect(globalButtonSource).toContain('const inlineMessageIndex = getLastAssistantMessageIndex();');
        expect(globalButtonSource).toContain('const companionMessageIndex = getLatestValidCompanionMessageIndex();');
        expect(globalButtonSource).toContain('{ inlineMessageIndex, companionMessageIndex }');
    });

    test('populates companion dependency selector during editor setup', () => {
        const source = getFunctionSource('openEditor');
        const setupStart = source.indexOf('updateTrackerBuilderVisibility();');
        const setupEnd = source.indexOf('// Show/hide sections based on phase');
        const setupSource = source.slice(setupStart, setupEnd);

        expect(editorTemplateSource).toContain('ica--editor-companion-dependencies');
        expect(setupSource).toContain('updateCompanionBatchAgentOptions();');
        expect(setupSource).toContain('updateCompanionContextRecipientOptions();');
        expect(setupSource).toContain('updateCompanionDependencyOptions();');
        expect(setupSource.indexOf('updateCompanionContextRecipientOptions();')).toBeGreaterThan(setupSource.indexOf('updateCompanionBatchAgentOptions();'));
        expect(setupSource.indexOf('updateCompanionDependencyOptions();')).toBeGreaterThan(setupSource.indexOf('updateCompanionContextRecipientOptions();'));
        expect(setupSource.indexOf('updateCompanionDependencyOptions();')).toBeGreaterThan(setupSource.indexOf('updateCompanionBatchAgentOptions();'));
    });

    test('labels companion agent cards by automatic or manual timing', () => {
        const labelSource = getFunctionSource('getAgentCardPhaseLabel');

        expect(labelSource).toContain('isCompanionAgent(agent)');
        expect(labelSource).toContain('getCompanionConfig(agent).trigger === \'manual\' ? \'Manual only\' : \'Automatic after reply\'');
        expect(indexSource).toContain('getAgentCardPhaseLabel(agent)');
    });

    test('enables selected post-generation agents on companion outputs', () => {
        const handlerStart = indexSource.indexOf('$(\'#ica--bulkEnableOnCompanions\').on(\'click\'');
        const handlerEnd = indexSource.indexOf('$(\'#ica--bulkDisable\').on(\'click\'', handlerStart);
        const handlerSource = indexSource.slice(handlerStart, handlerEnd);

        expect(settingsSource).toContain('ica--bulkEnableOnCompanions');
        expect(settingsSource).toContain('On Companions');
        expect(handlerSource).toContain('await openQuickSettings([...selectedAgentIds], \'companion-outputs\')');
        expect(handlerSource).toContain('updateBulkBar();');
        expect(handlerSource).not.toContain('exitSelectMode();');
    });

    test('promotes bulk Enable and Disable out of More changes and keeps Select mode active', () => {
        const bulkBar = settingsSource.slice(
            settingsSource.indexOf('<div class="ica--bulk-bar-actions">'),
            settingsSource.indexOf('<details>', settingsSource.indexOf('<div class="ica--bulk-bar-actions">')),
        );
        expect(bulkBar).toContain('id="ica--bulkEnable"');
        expect(bulkBar).toContain('id="ica--bulkDisable"');
        expect(bulkBar).toContain('id="ica--bulkHistory"');
        expect(bulkBar).toContain('<span>Include note history</span>');

        const enableStart = indexSource.indexOf('$(\'#ica--bulkEnable\').on(\'click\'');
        const enableEnd = indexSource.indexOf('$(\'#ica--bulkEnableOnCompanions\').on(\'click\'', enableStart);
        const enableHandler = indexSource.slice(enableStart, enableEnd);
        expect(enableHandler).not.toContain('exitSelectMode()');
        expect(enableHandler).toContain('updateBulkBar()');
        expect(enableHandler).toContain('toastr.success(');

        const disableStart = indexSource.indexOf('$(\'#ica--bulkDisable\').on(\'click\'');
        const disableEnd = indexSource.indexOf('$(\'#ica--bulkDelete\').on(\'click\'', disableStart);
        const disableHandler = indexSource.slice(disableStart, disableEnd);
        expect(disableHandler).not.toContain('exitSelectMode()');
        expect(disableHandler).toContain('updateBulkBar()');
        expect(disableHandler).toContain('toastr.success(');
    });

    test('allows manual agent application to multiple selected targets', () => {
        const pickerSource = getFunctionSource('pickManualAgentRunTargets');
        const handlerStart = indexSource.indexOf('card.find(\'.ica--btn-run-target\').on(\'click\'');
        const handlerEnd = indexSource.indexOf('card.find(\'.ica--btn-preview-prompt\').on(\'click\'', handlerStart);
        const handlerSource = indexSource.slice(handlerStart, handlerEnd);

        expect(pickerSource).toContain('type="checkbox" name="ica--run-target"');
        expect(pickerSource).not.toContain('type="radio" name="ica--run-target"');
        expect(pickerSource).toContain('picker.find(\'input[name="ica--run-target"]:checked\').map((_, input) => String(input.value)).get()');
        expect(pickerSource).toContain('const targets = selected.flatMap(value => {');
        expect(pickerSource).toContain('targets.some(target => !target.isCurrent())');
        expect(handlerSource).toContain('const targets = await pickManualAgentRunTargets(agent);');
        expect(handlerSource).toContain('Promise.all(targets.map(target => runAgentOnTarget(agent.id, target)))');
    });

    test('offers chosen-target application from Quick Toggles', () => {
        const quickStart = indexSource.indexOf('quickItem.find(\'.ica--quick-chip-apply-target\').on(\'click\'');
        const quickEnd = indexSource.indexOf('quickItem.find(\'.ica--quick-chip-pin\').on(\'click\'', quickStart);
        const quickHandlerSource = indexSource.slice(quickStart, quickEnd);

        expect(indexSource).toContain('const canApplyToChosenTarget = !isPathfinderAgent(agent) && !companionExecution;');
        expect(indexSource).toContain('ica--quick-chip-apply-target');
        expect(quickHandlerSource).toContain('const targets = await pickManualAgentRunTargets(agent);');
        expect(quickHandlerSource).toContain('Promise.all(targets.map(target => runAgentOnTarget(agent.id, target)))');
    });

    // Inline cards deliberately have no editor hook: opening agent settings from a chat message
    // would be a Layer 1 config entry point and a nested modal chain.
    test('does not wire inline Companion cards to the shared editor', () => {
        expect(indexSource).toContain('import { initCompanionCardUi, refreshCompanionCards, sanitizeCompanionHtml, updateCompanionButtonVisibility } from \'./companion/companion-ui.js\';');
        expect(indexSource).not.toContain('configureCompanionCardUi');
    });

    test('allows the manual reply target to expand to an assistant message range', () => {
        const parserSource = getFunctionSource('getManualAgentRunMessageIndices');
        const pickerSource = getFunctionSource('pickManualAgentRunTargets');

        expect(parserSource).toContain('range.split(\',\')');
        expect(parserSource).toContain('!message.is_user && !message.is_system');
        expect(parserSource).toContain('return [...indexes].sort((a, b) => a - b);');
        expect(pickerSource).toContain('ica--run-target-message-range');
        expect(pickerSource).toContain('Last assistant reply #${lastAssistantIndex}');
        expect(pickerSource).toContain('getManualAgentRunMessageIndices(');
        expect(pickerSource).toContain('const targets = selected.flatMap(value => {');
        expect(extensionStyleSource).toContain('.ica--run-target-range');
    });

    test('keeps the toolbar buttons disabled until their handlers are attached', () => {
        const mounted = indexSource.indexOf('$(container).append(settingsHtml);');
        const held = indexSource.indexOf('#ica--settings .ica--toolbar-actions > button:not(:disabled)', mounted);
        const firstWait = indexSource.indexOf('await decorateAgentControls(document.getElementById(\'ica--settings\'));', mounted);
        const released = indexSource.indexOf('for (const button of startingToolbarButtons) {\n        button.disabled = false;', mounted);
        const wired = ['addAgent', 'askTaro', 'selectMode'].map(id => indexSource.indexOf(`$('#ica--${id}').on('click'`, mounted));

        expect(mounted).toBeGreaterThanOrEqual(0);
        expect(held).toBeGreaterThan(mounted);
        expect(held).toBeLessThan(firstWait);
        expect(wired.every(position => position > held && position < released)).toBe(true);
        for (const id of ['addAgent', 'selectMode']) {
            expect(settingsSource).toMatch(new RegExp(`<div class="ica--toolbar-actions">[\\s\\S]*?id="ica--${id}"`));
        }
    });
});
