import { prepareRegexDisplayProofs } from '../third-party/Neconyan-Regex-Agent-Themes/src/display-projection.js';

function* savedDisplayScripts(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    if (Object.hasOwn(snapshot, 'nativeRegexScripts')) {
        if (!Array.isArray(snapshot.nativeRegexScripts) || !Array.isArray(snapshot.regexScriptRefs)) return;
        const refs = new Set(snapshot.regexScriptRefs.map(ref => JSON.stringify([ref?.agentId, ref?.scriptId])));
        for (const item of snapshot.nativeRegexScripts) {
            if (refs.has(JSON.stringify([item?.agentId, item?.script?.id]))) yield item.script;
        }
    } else if (!Array.isArray(snapshot.regexScriptRefs) && Array.isArray(snapshot.regexScripts)) {
        yield* snapshot.regexScripts;
    }
}

function* roleplayDisplayScripts(records) {
    for (const message of records ?? []) {
        if (message?.is_user || message?.is_system) continue;
        yield* savedDisplayScripts(message?.extra?.inChatAgents);
        if (!Array.isArray(message?.swipe_info)) continue;
        for (const swipe of message.swipe_info) yield* savedDisplayScripts(swipe?.extra?.inChatAgents);
    }
}

export function prepareSavedRoleplayRegexDisplay(records) {
    return Array.isArray(records) ? prepareRegexDisplayProofs(roleplayDisplayScripts(records)) : null;
}

function* agentDisplayScripts(records) {
    for (const agent of records) if (Array.isArray(agent?.regexScripts)) yield* agent.regexScripts;
}

export function prepareSavedAgentRegexDisplay(records) {
    return prepareRegexDisplayProofs(agentDisplayScripts(records));
}
