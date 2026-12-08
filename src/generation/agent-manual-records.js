import { readArtifact } from '../jobs/artifacts.js';
import { roleplayError, roleplayHash } from '../roleplay-store.js';
import { applyAutomaticCompanionNoteCleanup } from './companion-note-cleanup.js';
import { ROLEPLAY_TROPE_GUARD_KEY, roleplayTropeGuardIdentity, withoutTropeGuardRewriteMarkers } from './trope-guard-proof.js';

const fail = () => roleplayError('ROLEPLAY_AGENT_RECOVERY', 'The saved manual Agent result no longer matches its accepted message.');
const EXTRA_KEYS = new Set(['inChatAgents', 'inChatAgentPromptRuns', 'inChatAgentTransformHistory', 'inChatAgentTransformRedo', 'inChatAgentCompanionResults', 'inChatAgentThinkingRecovery', 'token_count']);

/** The typed manual effect changes one selected message and its explicitly derived tracker state. */
export function applyManualAgentRecords(directories, job, records, output) {
    const { source, request } = job.intent;
    const stored = readArtifact(directories, job.id, 'agent-manual-output');
    const { hash, ...data } = stored ?? {};
    const index = source.message?.index;
    if (!request?.agent || !Number.isSafeInteger(index) || index < 0 || !records[index + 1]
        || hash !== output?.agentOutput || hash !== roleplayHash(data) || data.identity !== roleplayHash(job.intent)
        || data.recordsHash !== roleplayHash(records) || typeof data.text !== 'string' || Buffer.byteLength(data.text) > 256 * 1024
        || !data.extra || typeof data.extra !== 'object' || Array.isArray(data.extra)) throw fail();
    let completedCompanions = {}, recovered = false;
    const proofs = {};
    for (const [name, expected] of Object.entries(data.proofs ?? {})) {
        if (!name.startsWith('roleplay-agent-post:manual') && name !== 'roleplay-companions' && name !== 'roleplay-thinking-recovery' && name !== ROLEPLAY_TROPE_GUARD_KEY) throw fail();
        const value = readArtifact(directories, job.id, name);
        const { hash: proofHash, ...proof } = value ?? {};
        if (proofHash !== expected || proofHash !== roleplayHash(proof)) throw fail();
        proofs[name] = proof;
        if (name === 'roleplay-thinking-recovery') {
            if (proof.intentHash !== roleplayHash(job.intent) || !request.agent.ids.includes(proof.agentId)) throw fail();
            recovered = Boolean(proof.text);
        }
    }
    const companions = proofs['roleplay-companions'];
    let companionResults = companions?.results;
    // A Trope Guard rewrite after Thinking Reply Recovery replaces the recovered text once and marks only its own note.
    const guard = proofs[ROLEPLAY_TROPE_GUARD_KEY];
    if (guard) {
        const post = proofs['roleplay-agent-post:manual'];
        if (request.agent.mode !== 'run' || !recovered || !post || !companions
            || guard.identity !== roleplayTropeGuardIdentity(job.intent, data.proofs['roleplay-agent-post:manual'], data.proofs['roleplay-companions'])
            || guard.baseline !== post.text || typeof guard.text !== 'string' || data.text !== guard.text
            || !guard.results || typeof guard.results !== 'object' || Array.isArray(guard.results)
            || roleplayHash(withoutTropeGuardRewriteMarkers(guard.results)) !== roleplayHash(withoutTropeGuardRewriteMarkers(companions.results))
            || roleplayHash(data.extra.inChatAgentCompanionResults ?? null) !== roleplayHash(guard.results)
            || !guard.extra || typeof guard.extra !== 'object' || Array.isArray(guard.extra)
            || Object.entries(guard.extra).some(([key, value]) => !['inChatAgentTransformHistory', 'inChatAgentTransformRedo'].includes(key)
                || roleplayHash(data.extra[key] ?? null) !== roleplayHash(value))) throw fail();
        companionResults = guard.results;
    }
    if (companions) completedCompanions = Object.fromEntries((companions.completed ?? []).map(id => [id, companionResults?.[id]]));
    if (Object.keys(data.extra).some(key => !EXTRA_KEYS.has(key))) throw fail();
    const next = structuredClone(records);
    const message = next[index + 1];
    if (['companions', 'repair-companions', 'companion-output'].includes(request.agent.mode) && data.text !== message.mes) throw fail();
    const changed = message.mes !== data.text;
    message.mes = data.text;
    message.extra = { ...message.extra, ...structuredClone(data.extra) };
    const clearRecoveredOutcome = extra => {
        if (!recovered) return;
        if (extra.generation_outcome?.reason === 'reasoning_only') delete extra.generation_outcome;
        delete extra.reasoning_continuation_empty;
    };
    clearRecoveredOutcome(message.extra);
    if (changed) { delete message.extra.display_text; delete message.extra.server_narration; }
    if (!message.is_user) {
        const selected = message.swipe_id ?? 0;
        if (Array.isArray(message.swipes) && message.swipes.length) {
            if (!Number.isInteger(selected) || selected < 0 || selected >= message.swipes.length) throw fail();
            message.swipes[selected] = message.mes;
        }
        if (Array.isArray(message.swipe_info) && message.swipe_info[selected]) {
            message.swipe_info[selected].extra = { ...message.swipe_info[selected].extra, ...structuredClone(data.extra) };
            clearRecoveredOutcome(message.swipe_info[selected].extra);
            if (changed) { delete message.swipe_info[selected].extra.display_text; delete message.swipe_info[selected].extra.server_narration; }
        }
    }
    const metadata = next[0].chat_metadata ??= {}, changes = data.metadata ?? {}, variables = changes.variables ?? {};
    for (const [key, value] of Object.entries(changes)) {
        if (key === 'variables') continue;
        if (!/^agent_[A-Za-z0-9_.-]+$/.test(key) || (value !== null && typeof value !== 'string') || variables[key] !== value) throw fail();
        if (value === null) delete metadata[key]; else metadata[key] = value;
    }
    for (const [key, value] of Object.entries(variables)) {
        if (!Object.hasOwn(changes, key) || changes[key] !== value) throw fail();
        metadata.variables ??= {};
        if (value === null) delete metadata.variables[key]; else metadata.variables[key] = value;
    }
    applyAutomaticCompanionNoteCleanup(next.slice(1), request.worldInfo?.agents?.companionAutoCleanup, completedCompanions, index);
    return next;
}
