import { translate } from '../../../i18n.js';
import { escapeHtml } from '../../../utils.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import { getPlotCompassObjective, getPlotCompassScopeKey, isPlotCompassObjectiveEnabled, PLOT_COMPASS_OBJECTIVE_MAX_CHARS, PLOT_COMPASS_SCOPES } from './companion-shared.js';

export function buildPlotCompassControls(agent, { panel = false, editor = false, identity = getPlotCompassIdentity() } = {}) {
    const settings = agent.settings ?? {};
    const labels = { global: 'Global', character: identity.groupId ? 'This group' : 'This character card', chat: 'This chat only' };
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
            <label class="checkbox_label"><input type="checkbox" data-role="plot-compass-enabled" data-plot-scope="${scope}" data-plot-saved-value="${enabled}" data-i18n-ignore aria-label="${escapeHtml(includeLabel)}"${enabled ? ' checked' : ''}${available ? '' : ' disabled'}><span>${labels[scope]}</span></label>
            <textarea class="text_pole textarea_compact" rows="1" data-role="plot-compass-objective" data-plot-scope="${scope}" data-plot-available="${available}" data-plot-saved-value="${objective}" maxlength="${PLOT_COMPASS_OBJECTIVE_MAX_CHARS}" data-i18n-ignore placeholder="${escapeHtml(available ? translate('Where should the story go?') : translate('Open a chat to set this objective'))}" aria-label="${escapeHtml(objectiveLabel)}"${available ? '' : ' disabled'}>${objective}</textarea>
        </div>`;
    }).join('');
    return `
        <div class="ica--plot-objective-composer ${editor ? '' : panel ? 'ica--tpanel-plot-objective' : 'ica--companion-plot-objective'}">
            <div class="ica--regex-note">Enabled objectives add together. Empty objectives do nothing. ${editor ? 'Save the agent to apply changes.' : 'Save and run to apply changes.'}</div>
            <div class="ica--plot-objective-list">${layers}</div>
            ${editor ? '' : `<button type="button" class="menu_button menu_button_primary ica--plot-objective-save ${panel ? '' : 'ica--companion-control-action'}" data-action="${panel ? 'panel-plot-compass-save' : 'plot-compass-save'}" title="Save objectives and run Plot Compass"><i class="fa-solid fa-compass"></i><span>Save and run</span></button>`}
        </div>`;
}

export function readPlotCompassControls(element) {
    return [...element.querySelectorAll('[data-role="plot-compass-objective"]')]
        .filter(input => input.dataset.plotAvailable !== 'false')
        .map(input => ({
            scope: input.dataset.plotScope,
            objective: input.value,
            enabled: element.querySelector(`[data-role="plot-compass-enabled"][data-plot-scope="${input.dataset.plotScope}"]`).checked,
        }));
}

// The redraw after a save can wait while the reader scrolls. Until then the controls compare edits with
// the values before the save, so a toggle switched back in that wait would look untouched and be undone.
export function markPlotCompassControlsSaved(controls) {
    for (const control of Array.from(controls ?? [])) {
        const role = control?.dataset?.role;
        if (role === 'plot-compass-enabled') control.dataset.plotSavedValue = String(control.checked);
        if (role === 'plot-compass-objective') control.dataset.plotSavedValue = control.value;
    }
}

export function submitPlotCompassOnEnter(event) {
    if (event.key !== 'Enter' || event.isComposing || event.originalEvent?.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.closest('.ica--plot-objective-composer')?.querySelector('[data-action]')?.click();
}
