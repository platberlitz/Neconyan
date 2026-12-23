import { getPlotCompassScopeKey } from './companion-shared.js';
import { getPlotCompassControlScopeKey, getPlotCompassStamp, resolvePlotCompassStamp } from './plot-compass-stamp.js';

// Opening another chat, a chat reload, a rename or a new reply rebuilds the panel and the note cards from scratch.
// Unsaved edits are kept here until the page closes, and only come back for the card, group or chat they were typed for.
const TEXT_ROLES = ['plot-compass-objective', 'plot-compass-goal', 'trope-guard-tropes'];
const CHECK_ROLES = ['plot-compass-enabled', 'trope-guard-enabled', 'trope-guard-auto-rewrite'];
const DRAFT_SELECTOR = [...TEXT_ROLES, ...CHECK_ROLES].map(role => `[data-role="${role}"]`).join(', ');
let drafts = [];
let installedRoot = null;

function describeDraft(control) {
    const surface = ['ica--tpanel-plot-objective', 'ica--companion-plot-objective']
        .find(name => control?.closest?.('.ica--plot-objective-composer')?.classList.contains(name));
    const agentId = control?.closest?.('[data-agent-id]')?.dataset.agentId;
    const { role, plotScope: scope = '', plotGoal: goal = '' } = control?.dataset ?? {};
    if (!surface || !agentId || control.disabled || ![...TEXT_ROLES, ...CHECK_ROLES].includes(role)) return null;
    const scopeKey = getPlotCompassControlScopeKey(control);
    if (scope && !scopeKey) return null;
    return { surface, agentId, role, goal, scope, scopeKey };
}

function matches(draft, target) {
    return ['surface', 'agentId', 'role', 'goal', 'scope'].every(field => draft[field] === target[field])
        && (!draft.scope || getPlotCompassScopeKey(draft.scope, resolvePlotCompassStamp(draft.stamp) ?? {}) === target.scopeKey);
}

export function rememberPlotCompassDraft(control) {
    const target = describeDraft(control);
    if (!target) return;
    drafts = drafts.filter(draft => !matches(draft, target));
    const value = CHECK_ROLES.includes(target.role) ? control.checked : control.value;
    const saved = control.dataset.plotSavedValue;
    if (String(value) !== saved) drafts.push({ ...target, stamp: getPlotCompassStamp(control), value, saved });
}

/**
 * A deleted chat or card takes its unsaved text with it, so a new one with the same name starts empty.
 * Group chat names are unique across groups, so a null groupId covers whichever group owned the chat.
 */
export function dropPlotCompassDrafts({ groupId = '', avatar = '', chatId = '' }) {
    drafts = drafts.filter(draft => {
        const owner = resolvePlotCompassStamp(draft.stamp);
        const covered = draft.scope === 'chat' || (!chatId && draft.scope === 'character');
        if (!covered || !owner) return true;
        const sameOwner = groupId === null ? Boolean(owner.groupId) : owner.groupId === String(groupId) && owner.avatar === String(avatar);
        return !sameOwner || (chatId && owner.chatId !== String(chatId));
    });
}

export function hasPlotCompassDrafts() {
    return drafts.length > 0;
}

/** Put unsaved text back into newly drawn controls, unless the saved value has changed since. */
export function restorePlotCompassDrafts(nodes) {
    if (!drafts.length) return;
    for (const control of nodes.flatMap(node => [...(node.matches(DRAFT_SELECTOR) ? [node] : []), ...node.querySelectorAll(DRAFT_SELECTOR)])) {
        const target = describeDraft(control);
        // The newest wins: text can be typed under a new chat name before its rename is recorded.
        const draft = target && drafts.filter(item => item.saved === control.dataset.plotSavedValue && matches(item, target)).pop();
        if (!draft) continue;
        control[CHECK_ROLES.includes(target.role) ? 'checked' : 'value'] = draft.value;
    }
}

export function forgetPlotCompassDrafts(controls) {
    for (const control of Array.from(controls ?? [])) {
        const { role, plotScope: scope = '', plotGoal: goal = '' } = control?.dataset ?? {};
        const agentId = control?.closest?.('[data-agent-id]')?.dataset.agentId;
        const scopeKey = getPlotCompassControlScopeKey(control);
        drafts = drafts.filter(draft => draft.agentId !== agentId || !matches(draft, { surface: draft.surface, agentId, role, goal, scope, scopeKey }));
    }
}

export function installPlotCompassDrafts(root = globalThis.document) {
    if (root === installedRoot || !root?.addEventListener) return;
    installedRoot = root;
    for (const type of ['input', 'change']) root.addEventListener(type, event => rememberPlotCompassDraft(event.target));
}
