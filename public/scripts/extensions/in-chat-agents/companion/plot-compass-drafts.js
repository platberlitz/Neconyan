import { getPlotCompassScopeKey } from './companion-shared.js';
import { getPlotCompassControlScopeKey, getPlotCompassStamp, resolvePlotCompassStamp } from './plot-compass-stamp.js';

// A chat reload, an automatic chat name or a new reply rebuilds the panel and the note cards from scratch.
// Unsaved objective text is kept here so it comes back for the same card, group or chat, and no other.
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

/** Put unsaved text back into newly drawn controls, unless the saved value has changed since. */
export function restorePlotCompassDrafts(nodes) {
    if (!drafts.length) return;
    for (const control of nodes.flatMap(node => [...(node.matches(DRAFT_SELECTOR) ? [node] : []), ...node.querySelectorAll(DRAFT_SELECTOR)])) {
        const target = describeDraft(control);
        const draft = target && drafts.find(item => matches(item, target));
        if (draft?.saved !== control.dataset.plotSavedValue) continue;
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
