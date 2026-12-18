import { companionNoteReaches, getActiveCompanionResults, getPlotCompassChoiceDirective, getPlotCompassContentWithChoice, getPlotCompassOpeningNote, getTropeGuardBanPrompt, isDiceRollerAgent, isEmptyOutputSentinel, isPlotCompassAgent, isTropeGuardAgent, normalizeCompanionMacroSyntax, selectCompanionChatHistory } from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { buildDiceDirective, findDiceRollsForGeneration } from '../../public/scripts/extensions/in-chat-agents/companion/dice.js';
import { buildTrackerEchoGuard, getActiveCompanionTrackerLineKeys, getActiveInlineTrackerLineKeys, getActiveInlineTrackerTags, getOwnedCompanionTrackerLineKeys, getOwnedCompanionTrackerShape, getVisibleCompanionTrackerLineKeys } from '../../public/scripts/extensions/in-chat-agents/companion/companion-tracker-context.js';
import { isNativeCompanion } from './agent-definition.js';
import { speakerMacroNames } from '../macros/speaker-names.js';

const OUTPUT_LINE_KEY_SCAN_DEPTH = 12;

export function resolveSavedCompanionText(content, host, snapshot, environment) {
    const names = environment.names;
    environment.names = speakerMacroNames(names, (!host.is_user && String(host.name ?? '').trim()) || names.char, snapshot.groupMembers);
    try {
        return String(environment.evaluate(normalizeCompanionMacroSyntax(content), {
            legacy: !snapshot.experimentalMacroEngine, strictCapabilities: true, original: host.is_system ? '' : host.mes,
        }) ?? '').trim();
    } finally { environment.names = names; }
}

/** Line formats an active companion has written lately, so custom formats its prompt only implies are still owned. */
function collectRecentCompanionOutputLineKeys(active, messages) {
    const companions = new Map(active.filter(isNativeCompanion).map(agent => [agent.id, agent])), keys = new Set();
    for (let index = messages.length - 1, seen = 0; index >= 0 && seen < OUTPUT_LINE_KEY_SCAN_DEPTH; index--, seen++) {
        for (const [id, result] of Object.entries(getActiveCompanionResults(messages[index]))) {
            const agent = companions.get(id);
            if (!agent || result?.status !== 'done' || !result.content?.trim()) continue;
            for (const key of getOwnedCompanionTrackerLineKeys(agent, result.content)) keys.add(key);
        }
    }
    return keys;
}

/** Saved feedback and retained notes have separate ownership and must never be injected twice. */
export function prepareCompanionFeedback(active, historyAgents, records, snapshot, environment, policies, generationType, excludedPromptIds = new Set(snapshot.agents.excludedCompanionPromptIds)) {
    const hidden = new Set(snapshot.agents.hiddenIds ?? []);
    // In a group a note only reaches the speaker when they heard everything it read.
    const viewers = snapshot.groupMembers ? [snapshot.avatar] : null;
    const messages = records.slice(1).filter(message => !(generationType === 'continue' && message === records.at(-1)));
    const owners = new Map([...historyAgents, ...active].map(agent => [agent.id, agent]));
    const inlineTags = getActiveInlineTrackerTags(active), shapes = new Map(), feedback = [];
    const inlineLineKeys = getActiveInlineTrackerLineKeys(active), lineKeys = new Set();
    const cleanupTags = new Set(), cleanupLineKeys = new Set();
    const rememberShape = (agent, body, excluded) => {
        const shape = agent && getOwnedCompanionTrackerShape(agent, body);
        const ownsTag = shape && !inlineTags.has(shape.tag);
        if (ownsTag) {
            cleanupTags.add(shape.tag);
            if (!excluded) shapes.set(shape.tag, shape.shape);
        }
        const visible = agent ? getVisibleCompanionTrackerLineKeys(agent, body, inlineLineKeys) : new Set();
        for (const key of visible) {
            cleanupLineKeys.add(key);
            if (!excluded) lineKeys.add(key);
        }
        return ownsTag || visible.size > 0;
    };
    const diceExtensions = [];
    for (const agent of active.filter(isDiceRollerAgent)) {
        if (hidden.has(agent.id) || excludedPromptIds.has(agent.id)) continue;
        const roll = findDiceRollsForGeneration(records.slice(1), generationType);
        if (!roll.rolls.length) continue;
        const prompt = String(environment.evaluate(normalizeCompanionMacroSyntax(agent.prompt), {
            legacy: !snapshot.experimentalMacroEngine,
            strictCapabilities: true,
            original: roll.message?.is_system ? '' : String(roll.message?.mes ?? ''),
        }) ?? '').trim();
        const content = buildDiceDirective(roll.rolls, environment.names?.user, prompt);
        if (!content) continue;
        diceExtensions.push({ key: `inchat_agent_companion_${agent.id}`, content,
            position: agent.injection.position, depth: agent.injection.depth, role: ['system', 'user', 'assistant'][agent.injection.role], scan: agent.injection.scan });
    }
    for (const agent of active) {
        if (!isNativeCompanion(agent) || hidden.has(agent.id)) continue;
        const plotCompass = isPlotCompassAgent(agent), tropeGuard = isTropeGuardAgent(agent), enabled = agent.companion.feedback.enabled;
        // Plot Compass and Trope Guard steer every reply, so their latest note and lists bypass the feedback toggle.
        const priority = plotCompass || tropeGuard;
        if (!enabled && !priority) continue;
        const opening = priority && getPlotCompassOpeningNote(records[0]?.chat_metadata, agent.id);
        let latest = null;
        if (priority) {
            for (let index = messages.length - 1; index >= 0; index--) {
                const host = messages[index], result = getActiveCompanionResults(host)[agent.id];
                if (result?.status !== 'done' || !result.content?.trim() || isEmptyOutputSentinel(result.content) || !companionNoteReaches(result, viewers)) continue;
                latest = { host, result };
                break;
            }
            if (!latest && opening && !isEmptyOutputSentinel(opening.content)) latest = { host: null, result: opening };
        }
        const selected = [];
        for (let index = messages.length - 1; enabled && index >= 0 && selected.length < agent.companion.feedback.depth; index--) {
            const host = messages[index], result = getActiveCompanionResults(host)[agent.id];
            if ((host.is_user && !priority) || result?.status !== 'done' || (result.includeInChatHistory === true && !host.is_user) || !result.content?.trim() || isEmptyOutputSentinel(result.content) || !companionNoteReaches(result, viewers)) continue;
            selected.unshift({ host, result });
        }
        if (enabled && opening && selected.length < agent.companion.feedback.depth && !isEmptyOutputSentinel(opening.content)) {
            selected.unshift({ host: null, result: opening });
        }
        const excluded = excludedPromptIds.has(agent.id);
        const parts = selected.map(({ host, result }) => {
            if (excluded) return result.content;
            const current = plotCompass && host === latest?.host && result === latest?.result;
            const content = plotCompass ? getPlotCompassContentWithChoice(result, { instruction: current, historical: !current }) : result.content;
            return resolveSavedCompanionText(content, host ?? { is_system: true }, snapshot, environment);
        });
        if (!excluded && latest && !selected.some(({ host, result }) => host === latest.host && result === latest.result)) {
            if (plotCompass) {
                const directive = getPlotCompassChoiceDirective(latest.result);
                if (directive) parts.push(resolveSavedCompanionText(directive, latest.host ?? { is_system: true }, snapshot, environment));
            } else {
                parts.push(resolveSavedCompanionText(latest.result.content, latest.host ?? { is_system: true }, snapshot, environment));
            }
        }
        if (!excluded && tropeGuard) {
            const source = snapshot.source, identity = { avatar: source?.locator?.avatar, groupId: source?.groupId, chatId: source?.locator?.chat };
            const host = messages.at(-1) ?? { is_system: true };
            parts.unshift(getTropeGuardBanPrompt(agent.settings, identity, value => resolveSavedCompanionText(value, host, snapshot, environment)));
        }
        const body = parts.filter(Boolean).join('\n\n');
        if (body) {
            const ownsFormat = rememberShape(agent, body, excluded);
            if (!excluded) feedback.push({ agent, body, guarded: ownsFormat });
        }
    }
    // Retention is selected independently for each ID. Keep the existing selection for output
    // cleanup and only resolve text and collect model-facing formats from included owners.
    const retained = selectCompanionChatHistory(messages, { policies, viewers });
    for (const [host, ids] of retained) {
        const results = getActiveCompanionResults(host);
        for (const id of ids) {
            const excluded = excludedPromptIds.has(id), content = results[id].content;
            rememberShape(owners.get(id), excluded ? content : resolveSavedCompanionText(content, host, snapshot, environment), excluded);
        }
    }
    const guarded = shapes.size > 0 || lineKeys.size > 0;
    let guardIncluded = false;
    const extensions = [...diceExtensions, ...feedback.map(({ agent, body, guarded: owns }) => {
        const guard = owns && !guardIncluded ? buildTrackerEchoGuard(shapes, lineKeys) + '\n\n' : '';
        guardIncluded ||= owns;
        return { key: `inchat_agent_companion_${agent.id}`, content: `[${agent.name || 'Companion'} - auxiliary notes]\n${guard}${body}`,
            position: agent.injection.position, depth: agent.injection.depth, role: ['system', 'user', 'assistant'][agent.injection.role], scan: agent.injection.scan };
    })];
    if (guarded && !guardIncluded) extensions.push({ key: 'inchat_agent_companion_tracker_echo_guard', content: buildTrackerEchoGuard(shapes, lineKeys), position: 1, depth: 0, role: 'system', scan: false });
    const trackerLineKeys = getActiveCompanionTrackerLineKeys(active, [...cleanupLineKeys, ...collectRecentCompanionOutputLineKeys(active, messages)]);
    return { extensions, trackerTags: [...cleanupTags], trackerLineKeys: [...trackerLineKeys] };
}
