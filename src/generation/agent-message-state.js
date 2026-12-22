import { buildRegexScriptRefsForAgent, getRegexScriptRevision } from '../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js';
import { getTrackerMetadataKey, inspectTrackerState, writeTrackerMetadataValue } from '../../public/scripts/extensions/in-chat-agents/tracker-state.js';
import { formerTrackerKey } from '../../public/scripts/extensions/in-chat-agents/template-renames.js';
import { isNativeCompanion } from './agent-definition.js';
import { roleplayError } from '../roleplay-store.js';

const text = value => typeof value === 'string' ? value : '';
const chainText = value => text(value)
    .replace(/<\/?font\b[^>]*>/gi, '')
    .replace(/\s*\[COLORS?:[^\]\n]*\]/gi, '')
    .replace(/&(?:quot|#34|#x22);/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, '\'')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .trim();

export function agentMessageExtra(message, key) {
    const selected = message?.swipe_info?.[message.swipe_id ?? 0]?.extra;
    return selected && Object.hasOwn(selected, key) ? selected[key] : message?.extra?.[key];
}

/** Follow the edit chain that actually produced this selected text, including an undone chain. */
export function agentTransformHistory(history, currentText, { linkContinuation = false } = {}) {
    const entries = Array.isArray(history) ? history.filter(entry => entry && typeof entry === 'object') : [];
    const result = [];
    let expected = chainText(currentText);
    for (const entry of [...entries].reverse()) {
        if (chainText(entry.afterText) !== expected) continue;
        result.unshift(entry);
        expected = chainText(entry.beforeText);
    }
    if (!result.length && linkContinuation && entries.length) {
        const last = entries.at(-1);
        const lastAfter = text(last.afterText);
        const current = text(currentText);
        if (lastAfter && current !== lastAfter && !entries.some(entry => chainText(entry.beforeText) === expected)) {
            const prior = agentTransformHistory(entries, lastAfter);
            if (prior.length) {
                return [...prior, {
                    agentName: 'Continued',
                    mode: 'continue',
                    beforeText: lastAfter,
                    afterText: current,
                    timestamp: Date.now(),
                }].slice(-10);
            }
        }
    }
    return result.slice(-10);
}

export function reconcileAgentTrackerMetadata(agents, records) {
    const changes = {}, saved = records[0]?.chat_metadata;
    for (const agent of agents) {
        if (isNativeCompanion(agent) || !agent.postProcess.enabled || agent.postProcess.type !== 'extract') continue;
        const key = getTrackerMetadataKey(agent);
        if (!key) continue;
        const candidate = [...records.slice(1)].reverse().filter(record => !record.is_user && !record.is_system)
            .map(record => inspectTrackerState(agent, text(record.mes))).find(state => state.status === 'valid');
        writeTrackerMetadataValue(changes, key, candidate?.value || '', saved);
        if (candidate) continue;
        const former = formerTrackerKey(key);
        const names = former && (Object.hasOwn(saved ?? {}, former) || Object.hasOwn(saved?.variables ?? {}, former)) ? [key, former] : [key];
        changes.variables ??= {};
        for (const name of names) changes[name] = changes.variables[name] = null;
    }
    return changes;
}

/** Refresh only explicitly selected Agents; other native rendering snapshots remain frozen. */
export function mergeAgentRegexSnapshot(message, selected, historyAgents, generationType) {
    const previous = agentMessageExtra(message, 'inChatAgents') ?? {};
    const selectedIds = new Set(selected.map(agent => agent.id));
    const scripts = new Map();
    for (const reference of previous.regexScriptRefs ?? []) {
        if (selectedIds.has(reference.agentId)) continue;
        let script;
        if (Object.hasOwn(previous, 'nativeRegexScripts')) {
            script = previous.nativeRegexScripts?.find(item => item.agentId === reference.agentId && item.script?.id === reference.scriptId)?.script;
            if (!script || getRegexScriptRevision(script) !== reference.revision) throw roleplayError('ROLEPLAY_AGENT_RECOVERY', 'The selected message has an unreadable frozen Agent script.');
        } else script = historyAgents.find(agent => agent.id === reference.agentId)?.regexScripts.find(item => item.id === reference.scriptId);
        if (!script) continue;
        const list = scripts.get(reference.agentId) ?? [];
        list.push(structuredClone(script));
        scripts.set(reference.agentId, list);
    }
    for (const agent of selected) scripts.set(agent.id, structuredClone(agent.regexScripts));
    return { activeAgentIds: [...new Set([...(previous.activeAgentIds ?? []), ...selectedIds])], generationType, edited: true,
        regexScriptRefs: [...scripts].flatMap(([id, list]) => buildRegexScriptRefsForAgent(id, list)),
        nativeRegexScripts: [...scripts].flatMap(([id, list]) => list.map(script => ({ agentId: id, script }))) };
}
