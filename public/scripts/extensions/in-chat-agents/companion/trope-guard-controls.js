import { translate } from '../../../i18n.js';
import { escapeHtml } from '../../../utils.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import {
    getPlotCompassScopeKey,
    getTropeGuardList,
    hasTropeGuardTag,
    isTropeGuardAutoRewriteEnabled,
    isTropeGuardListEnabled,
    parseTropeGuardTags,
    removeTropeGuardTag,
    toggleTropeGuardTag,
    TROPE_GUARD_LIST_MAX_CHARS,
    TROPE_GUARD_PRESETS,
    TROPE_GUARD_SCOPES,
} from './companion-shared.js';

const COMPOSER_SELECTOR = '.ica--trope-guard-composer';
const LIST_ROLE = 'trope-guard-tropes';
const ENABLED_ROLE = 'trope-guard-enabled';
const AUTO_REWRITE_ROLE = 'trope-guard-auto-rewrite';
/** The quick-add target outlives a redraw, keyed by agent, so a refresh never moves it. */
const quickAddTargets = new Map();
let installed = false;

function getLayerLabels(identity) {
    return { global: 'Global', character: identity.groupId ? 'This group' : 'This character card', chat: 'This chat only' };
}

function getAccessibleLabels(identity) {
    return {
        global: [
            translate('Include Global tropes', 'scoped.ica.trope_include_global'),
            translate('Global tropes to avoid', 'scoped.ica.trope_edit_global'),
        ],
        character: identity.groupId ? [
            translate('Include This group tropes', 'scoped.ica.trope_include_group'),
            translate('This group tropes to avoid', 'scoped.ica.trope_edit_group'),
        ] : [
            translate('Include This character card tropes', 'scoped.ica.trope_include_character'),
            translate('This character card tropes to avoid', 'scoped.ica.trope_edit_character'),
        ],
        chat: [
            translate('Include This chat only tropes', 'scoped.ica.trope_include_chat'),
            translate('This chat only tropes to avoid', 'scoped.ica.trope_edit_chat'),
        ],
    };
}

export function buildTropeGuardChips(value = '', scope = 'global', disabled = false) {
    const removeLabel = translate('Remove trope');
    return parseTropeGuardTags(value).map(tag => `<span class="ica--trope-chip" data-i18n-ignore><span class="ica--trope-chip-text">${escapeHtml(tag)}</span>${disabled ? '' : `<button type="button" class="ica--trope-chip-remove" data-trope-action="remove" data-trope-scope="${scope}" data-trope-tag="${escapeHtml(tag)}" title="${escapeHtml(removeLabel)}" aria-label="${escapeHtml(`${removeLabel}: ${tag}`)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`}</span>`).join('');
}

function getDefaultTarget(agentId, availableScopes) {
    const saved = quickAddTargets.get(agentId);
    return availableScopes.includes(saved) ? saved : availableScopes[0] ?? 'global';
}

/**
 * The Trope Guard controls shared by the Companion panel, the note card under a reply and the
 * agent editor: one list per scope with removable tags, one-tap starter tropes and the
 * automatic rewrite switch.
 */
export function buildTropeGuardControls(agent, { panel = false, editor = false, identity = getPlotCompassIdentity() } = {}) {
    installTropeGuardControls();
    const settings = agent?.settings ?? {};
    const labels = getLayerLabels(identity);
    const accessibleLabels = getAccessibleLabels(identity);
    const availableScopes = TROPE_GUARD_SCOPES.filter(scope => Boolean(getPlotCompassScopeKey(scope, identity)));
    const target = getDefaultTarget(agent?.id ?? '', availableScopes);
    const targetList = getTropeGuardList(settings, identity, target);
    const layers = TROPE_GUARD_SCOPES.map(scope => {
        const available = availableScopes.includes(scope);
        const tropes = getTropeGuardList(settings, identity, scope);
        const escaped = escapeHtml(tropes);
        const enabled = isTropeGuardListEnabled(settings, identity, scope);
        const [includeLabel, listLabel] = accessibleLabels[scope];
        return `<div class="ica--plot-objective-layer ica--trope-layer" data-trope-layer="${scope}">
            <label class="checkbox_label"><input type="checkbox" data-role="${ENABLED_ROLE}" data-plot-scope="${scope}" data-plot-saved-value="${enabled}" data-i18n-ignore aria-label="${escapeHtml(includeLabel)}"${enabled ? ' checked' : ''}${available ? '' : ' disabled'}><span>${labels[scope]}</span></label>
            <div class="ica--trope-chips" data-trope-chips="${scope}" aria-live="polite">${buildTropeGuardChips(tropes, scope, !available)}</div>
            <textarea class="text_pole textarea_compact ica--trope-input" rows="2" data-role="${LIST_ROLE}" data-plot-scope="${scope}" data-plot-available="${available}" data-plot-saved-value="${escaped}" maxlength="${TROPE_GUARD_LIST_MAX_CHARS}" data-i18n-ignore placeholder="${escapeHtml(available ? translate('One trope per line') : translate('Open a chat to set these tropes'))}" aria-label="${escapeHtml(listLabel)}"${available ? '' : ' disabled'}>${escaped}</textarea>
        </div>`;
    }).join('');
    const targets = availableScopes.map(scope => `<button type="button" class="ica--trope-target" data-trope-action="target" data-trope-scope="${scope}" aria-pressed="${scope === target}">${labels[scope]}</button>`).join('');
    const presets = TROPE_GUARD_PRESETS.map(preset => {
        const active = hasTropeGuardTag(targetList, preset);
        return `<button type="button" class="ica--trope-preset" data-trope-action="preset" data-trope-tag="${escapeHtml(preset)}" aria-pressed="${active}" data-i18n-ignore><i class="fa-solid ${active ? 'fa-check' : 'fa-plus'}" aria-hidden="true"></i><span>${escapeHtml(preset)}</span></button>`;
    }).join('');
    const autoRewrite = isTropeGuardAutoRewriteEnabled(settings);
    return `
        <div class="ica--plot-objective-composer ica--trope-guard-composer ${editor ? '' : panel ? 'ica--tpanel-plot-objective' : 'ica--companion-plot-objective'}" data-trope-agent="${escapeHtml(agent?.id ?? '')}" data-trope-target="${target}">
            <div class="ica--regex-note">Enabled lists add together. Empty lists do nothing. ${editor ? 'Save the agent to apply changes.' : 'Save and run to apply changes.'}</div>
            <div class="ica--plot-objective-list">${layers}</div>
            <div class="ica--trope-quick">
                <div class="ica--trope-quick-head">
                    <span class="ica--trope-quick-label">Quick add to</span>
                    <div class="ica--trope-targets" role="group" aria-label="${escapeHtml(translate('Quick add to'))}">${targets}</div>
                </div>
                <div class="ica--trope-presets" role="group" aria-label="${escapeHtml(translate('Common tropes'))}">${presets}</div>
            </div>
            <label class="checkbox_label ica--trope-auto"><input type="checkbox" data-role="${AUTO_REWRITE_ROLE}" data-plot-saved-value="${autoRewrite}"${autoRewrite ? ' checked' : ''}><span>Rewrite a reply automatically when a trope slips in</span></label>
            ${editor ? '' : `<button type="button" class="menu_button menu_button_primary ica--plot-objective-save ${panel ? '' : 'ica--companion-control-action'}" data-action="${panel ? 'panel-trope-guard-save' : 'trope-guard-save'}" title="Save trope lists and run Trope Guard"><i class="fa-solid fa-shield-halved"></i><span>Save and run</span></button>`}
        </div>`;
}

/** @returns {{ lists: { scope: string, tropes: string, enabled: boolean }[], autoRewrite: boolean | undefined }} */
export function readTropeGuardControls(element) {
    const lists = [...element.querySelectorAll(`[data-role="${LIST_ROLE}"]`)]
        .filter(input => input.dataset.plotAvailable !== 'false')
        .map(input => ({
            scope: input.dataset.plotScope,
            tropes: input.value,
            enabled: Boolean(element.querySelector(`[data-role="${ENABLED_ROLE}"][data-plot-scope="${input.dataset.plotScope}"]`)?.checked),
        }));
    const auto = element.querySelector(`[data-role="${AUTO_REWRITE_ROLE}"]`);
    return { lists, autoRewrite: auto ? Boolean(auto.checked) : undefined };
}

export function getTropeGuardControlFields(element) {
    return [...element.querySelectorAll(`[data-role="${LIST_ROLE}"], [data-role="${ENABLED_ROLE}"], [data-role="${AUTO_REWRITE_ROLE}"]`)]
        .filter(control => !control.disabled);
}

export function markTropeGuardControlsSaved(controls) {
    for (const control of Array.from(controls ?? [])) {
        const role = control?.dataset?.role;
        if (role === ENABLED_ROLE || role === AUTO_REWRITE_ROLE) control.dataset.plotSavedValue = String(control.checked);
        if (role === LIST_ROLE) control.dataset.plotSavedValue = control.value;
    }
}

function getListField(composer, scope) {
    return composer?.querySelector(`[data-role="${LIST_ROLE}"][data-plot-scope="${scope}"]`) ?? null;
}

/** Redraw the tags and the starter states from what the lists hold now. */
export function syncTropeGuardComposer(composer) {
    if (!composer?.querySelectorAll) return;
    const available = [...composer.querySelectorAll(`[data-role="${LIST_ROLE}"]`)]
        .filter(field => field.dataset.plotAvailable !== 'false')
        .map(field => field.dataset.plotScope);
    const agentId = composer.dataset.tropeAgent ?? '';
    let target = composer.dataset.tropeTarget;
    if (!available.includes(target)) target = getDefaultTarget(agentId, available);
    composer.dataset.tropeTarget = target;
    for (const container of composer.querySelectorAll('[data-trope-chips]')) {
        const field = getListField(composer, container.dataset.tropeChips);
        const html = buildTropeGuardChips(field?.value ?? '', container.dataset.tropeChips, !field || field.disabled);
        if (container.innerHTML !== html) container.innerHTML = html;
    }
    for (const button of composer.querySelectorAll('[data-trope-action="target"]')) {
        button.setAttribute('aria-pressed', String(button.dataset.tropeScope === target));
    }
    const targetValue = getListField(composer, target)?.value ?? '';
    for (const button of composer.querySelectorAll('[data-trope-action="preset"]')) {
        const active = hasTropeGuardTag(targetValue, button.dataset.tropeTag);
        button.setAttribute('aria-pressed', String(active));
        const icon = button.querySelector('i');
        if (icon) icon.className = `fa-solid ${active ? 'fa-check' : 'fa-plus'}`;
    }
}

function setTarget(composer, scope) {
    composer.dataset.tropeTarget = scope;
    quickAddTargets.set(composer.dataset.tropeAgent ?? '', scope);
    syncTropeGuardComposer(composer);
}

function writeListField(field, value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Handles a tag, target or starter press inside a composer. Returns true when it acted. */
export function handleTropeGuardControlClick(button) {
    const composer = button?.closest?.(COMPOSER_SELECTOR);
    const action = button?.dataset?.tropeAction;
    if (!composer || !action || button.disabled) return false;
    if (action === 'target') {
        setTarget(composer, button.dataset.tropeScope);
        return true;
    }
    if (action === 'remove') {
        const field = getListField(composer, button.dataset.tropeScope);
        if (!field || field.disabled) return false;
        writeListField(field, removeTropeGuardTag(field.value, button.dataset.tropeTag));
        syncTropeGuardComposer(composer);
        const nextRemove = composer.querySelector(`[data-trope-chips="${button.dataset.tropeScope}"] .ica--trope-chip-remove`);
        (nextRemove ?? field).focus({ preventScroll: true });
        return true;
    }
    if (action === 'preset') {
        const field = getListField(composer, composer.dataset.tropeTarget || 'global');
        if (!field || field.disabled) return false;
        const next = toggleTropeGuardTag(field.value, button.dataset.tropeTag);
        if (next.full) {
            globalThis.toastr?.warning?.('That list is full. Remove a trope to add another.');
            return true;
        }
        writeListField(field, next.value);
        syncTropeGuardComposer(composer);
        return true;
    }
    return false;
}

/** One document listener serves every surface, so a redraw never loses the bindings. */
export function installTropeGuardControls(root = globalThis.document) {
    if (installed || !root?.addEventListener) return;
    installed = true;
    root.addEventListener('click', event => {
        const button = event.target?.closest?.('[data-trope-action]');
        if (!button || !button.closest(COMPOSER_SELECTOR)) return;
        event.preventDefault();
        event.stopPropagation();
        handleTropeGuardControlClick(button);
    });
    root.addEventListener('input', event => {
        const field = event.target;
        if (field?.dataset?.role !== LIST_ROLE) return;
        syncTropeGuardComposer(field.closest(COMPOSER_SELECTOR));
    });
    root.addEventListener('focusin', event => {
        const field = event.target;
        if (field?.dataset?.role !== LIST_ROLE || field.dataset.plotAvailable === 'false') return;
        const composer = field.closest(COMPOSER_SELECTOR);
        if (composer && composer.dataset.tropeTarget !== field.dataset.plotScope) setTarget(composer, field.dataset.plotScope);
    });
    root.addEventListener('ica:trope-guard-sync', event => syncTropeGuardComposer(event.target?.closest?.(COMPOSER_SELECTOR)));
}

export function resetTropeGuardControlsForTests() {
    quickAddTargets.clear();
}
