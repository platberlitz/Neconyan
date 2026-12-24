import { translate } from '../../../i18n.js';
import { escapeHtml } from '../../../utils.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import { getPlotCompassGoals, getPlotCompassObjective, getPlotCompassScopeKey, isPlotCompassObjectiveEnabled, PLOT_COMPASS_GOALS, PLOT_COMPASS_OBJECTIVE_MAX_CHARS, PLOT_COMPASS_SCOPES } from './companion-shared.js';
import { forgetPlotCompassDrafts, installPlotCompassDrafts } from './plot-compass-drafts.js';
import { isPlotCompassControlEdited, stampPlotCompassIdentity } from './plot-compass-stamp.js';

/** Every Plot Compass field that Enter saves and that locks while a save runs. */
export const PLOT_COMPASS_TEXT_SELECTOR = '[data-role="plot-compass-objective"], [data-role="plot-compass-goal"]';
export const PLOT_COMPASS_FIELD_SELECTOR = '[data-role="plot-compass-objective"]:not(:disabled), [data-role="plot-compass-goal"]:not(:disabled), [data-role="plot-compass-enabled"]:not(:disabled)';

/** Whether a level's extra objectives are unfolded outlives a redraw, keyed by agent and level. */
const openGoals = new Map();
let installedRoot = null;

function installPlotCompassControls(root = globalThis.document) {
    if (root === installedRoot || !root?.addEventListener) return;
    installedRoot = root;
    root.addEventListener('toggle', event => {
        const details = event.target;
        if (details?.dataset?.role === 'plot-compass-goals' && details.isConnected) openGoals.set(details.dataset.plotGoalsKey, details.open);
    }, true);
}

function buildGoals(agent, scope, identity, { available, editor, levelLabel }) {
    const goals = getPlotCompassGoals(agent.settings, identity, scope);
    const filled = PLOT_COMPASS_GOALS.filter(goal => goals[goal]).length;
    const fields = {
        character: [translate('Character objectives'), translate('What do the characters want?')],
        shortTerm: [translate('Short-term objectives'), translate('What should happen in the next few scenes?')],
        longTerm: [translate('Long-term objectives'), translate('Where is the story heading over time?')],
    };
    const key = `${agent.id ?? ''}:${scope}`;
    const open = !editor && openGoals.get(key) === true;
    return `<details class="ica--plot-goals ica--trope-quick" data-role="plot-compass-goals" data-plot-scope="${scope}"${editor ? '' : ` data-plot-goals-key="${escapeHtml(key)}"`}${open ? ' open' : ''}>
            <summary class="ica--trope-quick-toggle"><span class="ica--trope-quick-label"><span>${escapeHtml(translate('More objectives'))}</span> ${filled ? `<span class="ica--plot-goals-count" data-i18n-ignore>${filled}/${PLOT_COMPASS_GOALS.length}</span>` : `<span class="ica--plot-goals-hint">${escapeHtml(translate('Optional'))}</span>`}</span><i class="fa-solid fa-chevron-down ica--trope-quick-chevron" aria-hidden="true"></i></summary>
            <div class="ica--trope-quick-body">${PLOT_COMPASS_GOALS.map(goal => {
        const [label, placeholder] = fields[goal];
        const value = escapeHtml(goals[goal]);
        return `
                <label class="ica--plot-goal"><span>${escapeHtml(label)}</span>
                    <textarea class="text_pole textarea_compact" rows="1" data-role="plot-compass-goal" data-plot-scope="${scope}" data-plot-goal="${goal}" data-plot-available="${available}" data-plot-saved-value="${value}" maxlength="${PLOT_COMPASS_OBJECTIVE_MAX_CHARS}" data-i18n-ignore placeholder="${escapeHtml(available ? placeholder : translate('Open a chat to set this objective'))}" aria-label="${escapeHtml(`${label}: ${levelLabel}`)}"${available ? '' : ' disabled'}>${value}</textarea>
                </label>`;
    }).join('')}
            </div>
        </details>`;
}

export function buildPlotCompassControls(agent, { panel = false, editor = false, identity = getPlotCompassIdentity() } = {}) {
    if (!editor) {
        installPlotCompassControls();
        installPlotCompassDrafts();
    }
    const settings = agent.settings ?? {};
    const labels = { global: translate('Global'), character: identity.groupId ? translate('This group') : translate('This character card'), chat: translate('This chat only') };
    const accessibleLabels = {
        global: [
            translate('Include Global objective', 'scoped.ica.plot_include_global'),
            translate('Global Plot Objective', 'scoped.ica.plot_edit_global'),
        ],
        character: identity.groupId ? [
            translate('Include This group objective', 'scoped.ica.plot_include_group'),
            translate('This group Plot Objective', 'scoped.ica.plot_edit_group'),
        ] : [
            translate('Include This character card objective', 'scoped.ica.plot_include_character'),
            translate('This character card Plot Objective', 'scoped.ica.plot_edit_character'),
        ],
        chat: [
            translate('Include This chat only objective', 'scoped.ica.plot_include_chat'),
            translate('This chat only Plot Objective', 'scoped.ica.plot_edit_chat'),
        ],
    };
    const layers = PLOT_COMPASS_SCOPES.map(scope => {
        const available = Boolean(getPlotCompassScopeKey(scope, identity));
        const objective = escapeHtml(getPlotCompassObjective(settings, identity, scope));
        const enabled = isPlotCompassObjectiveEnabled(settings, identity, scope);
        const [includeLabel, objectiveLabel] = accessibleLabels[scope];
        return `<div class="ica--plot-objective-layer">
            <label class="checkbox_label"><input type="checkbox" data-role="plot-compass-enabled" data-plot-scope="${scope}" data-plot-saved-value="${enabled}" data-i18n-ignore aria-label="${escapeHtml(includeLabel)}"${enabled ? ' checked' : ''}${available ? '' : ' disabled'}><span>${escapeHtml(labels[scope])}</span></label>
            <textarea class="text_pole textarea_compact" rows="1" data-role="plot-compass-objective" data-plot-scope="${scope}" data-plot-available="${available}" data-plot-saved-value="${objective}" maxlength="${PLOT_COMPASS_OBJECTIVE_MAX_CHARS}" data-i18n-ignore placeholder="${escapeHtml(available ? translate('Where should the story go?') : translate('Open a chat to set this objective'))}" aria-label="${escapeHtml(objectiveLabel)}"${available ? '' : ' disabled'}>${objective}</textarea>
            ${buildGoals(agent, scope, identity, { available, editor, levelLabel: labels[scope] })}
        </div>`;
    }).join('');
    return `
        <div class="ica--plot-objective-composer ${editor ? '' : panel ? 'ica--tpanel-plot-objective' : 'ica--companion-plot-objective'}" data-plot-identity="${escapeHtml(stampPlotCompassIdentity(identity))}">
            <div class="ica--regex-note">${escapeHtml(editor ? translate('Enabled objectives add together. Empty objectives do nothing. Save the agent to apply changes.') : translate('Enabled objectives add together. Empty objectives do nothing. Save and run to apply changes.'))}</div>
            <div class="ica--plot-objective-list">${layers}</div>
            ${editor ? '' : `<button type="button" class="menu_button menu_button_primary ica--plot-objective-save ${panel ? '' : 'ica--companion-control-action'}" data-action="${panel ? 'panel-plot-compass-save' : 'plot-compass-save'}" title="${escapeHtml(translate('Save objectives and run Plot Compass'))}"><i class="fa-solid fa-compass"></i><span>${escapeHtml(translate('Save and run'))}</span></button>`}
        </div>`;
}

/** Only what was edited: a level nobody touched may hold a newer value than these controls show. */
export function readPlotCompassControls(element) {
    const changes = new Map();
    for (const control of element.querySelectorAll('[data-role="plot-compass-objective"], [data-role="plot-compass-goal"], [data-role="plot-compass-enabled"]')) {
        const { role, plotScope: scope, plotGoal: goal } = control.dataset;
        const value = role === 'plot-compass-enabled' ? control.checked : control.value;
        if (control.dataset.plotAvailable === 'false' || !isPlotCompassControlEdited(control)) continue;
        const change = changes.get(scope) ?? { scope };
        if (role === 'plot-compass-enabled') change.enabled = value;
        else if (role === 'plot-compass-goal') change.goals = { ...change.goals, [goal]: value };
        else change.objective = value;
        changes.set(scope, change);
    }
    return [...changes.values()];
}

// The redraw after a save can wait while the reader scrolls. Until then the controls compare edits with
// the values before the save, so a toggle switched back in that wait would look untouched and be undone.
export function markPlotCompassControlsSaved(controls) {
    for (const control of Array.from(controls ?? [])) {
        const role = control?.dataset?.role;
        if (role === 'plot-compass-enabled') control.dataset.plotSavedValue = String(control.checked);
        if (role === 'plot-compass-objective' || role === 'plot-compass-goal') control.dataset.plotSavedValue = control.value;
    }
    forgetPlotCompassDrafts(controls);
}

export function submitPlotCompassOnEnter(event) {
    if (event.key !== 'Enter' || event.isComposing || event.originalEvent?.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.closest('.ica--plot-objective-composer')?.querySelector('[data-action]')?.click();
}
