import { translate } from '../../../i18n.js';
import { escapeHtml } from '../../../utils.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import { forgetPlotCompassDrafts, installPlotCompassDrafts } from './plot-compass-drafts.js';
import { isPlotCompassControlEdited, stampPlotCompassIdentity } from './plot-compass-stamp.js';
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
const ADD_ROLE = 'trope-guard-add';
const ENABLED_ROLE = 'trope-guard-enabled';
const AUTO_REWRITE_ROLE = 'trope-guard-auto-rewrite';
/** The quick-add target and whether Quick add is open outlive a redraw, keyed by agent. */
const quickAddTargets = new Map();
const quickAddOpen = new Map();
let installedRoot = null;
let generatedQuickId = 0;

function getLayerLabels(identity) {
    return { global: translate('Global'), character: identity.groupId ? translate('This group') : translate('This character card'), chat: translate('This chat only') };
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

/**
 * Add typed tropes to a list without removing any. Lines and semicolon-separated entries become
 * separate tropes, a trope already listed is skipped, and a trope that would push the list past its
 * character limit is left out with the rest, so the caller can tell the user the list is full.
 * @returns {{ value: string, added: string[], full: boolean }}
 */
export function addTropeGuardTags(value = '', additions = '') {
    const tags = parseTropeGuardTags(value);
    const added = [];
    let full = false;
    for (const tag of parseTropeGuardTags(additions)) {
        const key = tag.toLocaleLowerCase();
        if (tags.some(item => item.toLocaleLowerCase() === key)) continue;
        if ([...tags, tag].join('\n').length > TROPE_GUARD_LIST_MAX_CHARS) {
            full = true;
            break;
        }
        tags.push(tag);
        added.push(tag);
    }
    return { value: tags.join('\n'), added, full };
}

function getDefaultTarget(agentId, availableScopes) {
    const saved = quickAddTargets.get(agentId);
    return availableScopes.includes(saved) ? saved : availableScopes[0] ?? 'global';
}

/**
 * The Trope Guard controls shared by the Companion panel, the note card under a reply and the
 * agent editor: one list per scope shown as removable tags with a single-line field to add more,
 * common tropes behind a Quick add disclosure, and the automatic rewrite switch.
 */
export function buildTropeGuardControls(agent, { panel = false, editor = false, identity = getPlotCompassIdentity() } = {}) {
    installTropeGuardControls();
    if (!editor) installPlotCompassDrafts();
    const settings = agent?.settings ?? {};
    const labels = getLayerLabels(identity);
    const accessibleLabels = getAccessibleLabels(identity);
    const agentId = agent?.id ?? '';
    const availableScopes = TROPE_GUARD_SCOPES.filter(scope => Boolean(getPlotCompassScopeKey(scope, identity)));
    const target = getDefaultTarget(agentId, availableScopes);
    const targetList = getTropeGuardList(settings, identity, target);
    const addLabel = translate('Add trope');
    const layers = TROPE_GUARD_SCOPES.map(scope => {
        const available = availableScopes.includes(scope);
        const tropes = getTropeGuardList(settings, identity, scope);
        const escaped = escapeHtml(tropes);
        const enabled = isTropeGuardListEnabled(settings, identity, scope);
        const [includeLabel, listLabel] = accessibleLabels[scope];
        const locked = available ? '' : ' disabled';
        return `<div class="ica--plot-objective-layer ica--trope-layer" data-trope-layer="${scope}">
            <label class="checkbox_label"><input type="checkbox" data-role="${ENABLED_ROLE}" data-plot-scope="${scope}" data-plot-saved-value="${enabled}" data-i18n-ignore aria-label="${escapeHtml(includeLabel)}"${enabled ? ' checked' : ''}${available ? '' : ' disabled'}><span>${escapeHtml(labels[scope])}</span></label>
            <div class="ica--trope-list">
                <div class="ica--trope-chips" data-trope-chips="${scope}" aria-live="polite">${buildTropeGuardChips(tropes, scope, !available)}</div>
                <div class="ica--trope-add-row">
                    <input type="text" class="text_pole ica--trope-add-input" data-role="${ADD_ROLE}" data-plot-scope="${scope}" data-plot-available="${available}" maxlength="${TROPE_GUARD_LIST_MAX_CHARS}" autocomplete="off" data-i18n-ignore placeholder="${escapeHtml(available ? translate('Add a trope') : translate('Open a chat to set these tropes'))}" aria-label="${escapeHtml(listLabel)}"${locked}>
                    <button type="button" class="ica--trope-add" data-trope-action="add" data-trope-scope="${scope}" aria-label="${escapeHtml(addLabel)}"${locked}><i class="fa-solid fa-plus" aria-hidden="true"></i><span>${escapeHtml(translate('Add'))}</span></button>
                </div>
            </div>
            <input type="hidden" data-role="${LIST_ROLE}" data-plot-scope="${scope}" data-plot-available="${available}" data-plot-saved-value="${escaped}" value="${escaped}"${locked}>
        </div>`;
    }).join('');
    const targets = availableScopes.map(scope => `<button type="button" class="ica--trope-target" data-trope-action="target" data-trope-scope="${scope}" aria-pressed="${scope === target}">${escapeHtml(labels[scope])}</button>`).join('');
    const presets = TROPE_GUARD_PRESETS.map(preset => {
        const active = hasTropeGuardTag(targetList, preset);
        return `<button type="button" class="ica--trope-preset" data-trope-action="preset" data-trope-tag="${escapeHtml(preset)}" aria-pressed="${active}" data-i18n-ignore><i class="fa-solid ${active ? 'fa-check' : 'fa-plus'}" aria-hidden="true"></i><span>${escapeHtml(preset)}</span></button>`;
    }).join('');
    const quickBodyId = `ica--trope-quick-body-${++generatedQuickId}`;
    const open = quickAddOpen.get(agentId) === true;
    const autoRewrite = isTropeGuardAutoRewriteEnabled(settings);
    return `
        <div class="ica--plot-objective-composer ica--trope-guard-composer ${editor ? '' : panel ? 'ica--tpanel-plot-objective' : 'ica--companion-plot-objective'}" data-trope-agent="${escapeHtml(agentId)}" data-trope-target="${target}" data-plot-identity="${escapeHtml(stampPlotCompassIdentity(identity))}">
            <div class="ica--regex-note">${escapeHtml(editor ? translate('Enabled lists add together. Empty lists do nothing. Save the agent to apply changes.') : translate('Enabled lists add together. Empty lists do nothing. Save and run to apply changes.'))}</div>
            <div class="ica--plot-objective-list">${layers}</div>
            <details class="ica--trope-quick" data-trope-quick${open ? ' open' : ''}>
                <summary class="ica--trope-quick-toggle" data-trope-action="toggle" aria-expanded="${open}" aria-controls="${quickBodyId}"><span class="ica--trope-quick-label">${escapeHtml(translate('Quick add to'))}</span><i class="fa-solid fa-chevron-down ica--trope-quick-chevron" aria-hidden="true"></i></summary>
                <div class="ica--trope-quick-body" id="${quickBodyId}">
                    <div class="ica--trope-targets" role="group" aria-label="${escapeHtml(translate('Quick add to'))}">${targets}</div>
                    <div class="ica--trope-presets" role="group" aria-label="${escapeHtml(translate('Common tropes'))}">${presets}</div>
                </div>
            </details>
            <label class="checkbox_label ica--trope-auto"><input type="checkbox" data-role="${AUTO_REWRITE_ROLE}" data-plot-saved-value="${autoRewrite}"${autoRewrite ? ' checked' : ''}><span>${escapeHtml(translate('Rewrite a reply automatically when a trope slips in'))}</span></label>
            ${editor ? '' : `<button type="button" class="menu_button menu_button_primary ica--plot-objective-save ${panel ? '' : 'ica--companion-control-action'}" data-action="${panel ? 'panel-trope-guard-save' : 'trope-guard-save'}" title="${escapeHtml(translate('Save trope lists and run Trope Guard'))}"><i class="fa-solid fa-shield-halved"></i><span>${escapeHtml(translate('Save and run'))}</span></button>`}
        </div>`;
}

/**
 * Only what was edited: a list nobody touched may hold newer tropes than these controls show.
 * @returns {{ lists: { scope: string, tropes?: string, enabled?: boolean }[], autoRewrite: boolean | undefined }}
 */
export function readTropeGuardControls(element) {
    const lists = [...element.querySelectorAll(`[data-role="${LIST_ROLE}"]`)]
        .filter(input => input.dataset.plotAvailable !== 'false')
        .flatMap(input => {
            const scope = input.dataset.plotScope;
            const toggle = element.querySelector(`[data-role="${ENABLED_ROLE}"][data-plot-scope="${scope}"]`);
            const change = { scope };
            if (isPlotCompassControlEdited(input)) change.tropes = input.value;
            if (toggle && isPlotCompassControlEdited(toggle)) change.enabled = toggle.checked;
            return Object.keys(change).length > 1 ? [change] : [];
        });
    const auto = element.querySelector(`[data-role="${AUTO_REWRITE_ROLE}"]`);
    return { lists, autoRewrite: auto && isPlotCompassControlEdited(auto) ? auto.checked : undefined };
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
    forgetPlotCompassDrafts(controls);
}

function getListField(composer, scope) {
    return composer?.querySelector(`[data-role="${LIST_ROLE}"][data-plot-scope="${scope}"]`) ?? null;
}

function getAddField(composer, scope) {
    return composer?.querySelector(`[data-role="${ADD_ROLE}"][data-plot-scope="${scope}"]`) ?? null;
}

/** Redraw the tags, the starter states and the Quick add disclosure from what the lists hold now. */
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
    const toggle = composer.querySelector('[data-trope-action="toggle"]');
    if (toggle) toggle.setAttribute('aria-expanded', String(Boolean(composer.querySelector('[data-trope-quick]')?.open)));
}

function setTarget(composer, scope) {
    composer.dataset.tropeTarget = scope;
    quickAddTargets.set(composer.dataset.tropeAgent ?? '', scope);
    syncTropeGuardComposer(composer);
}

function setQuickOpen(composer, open) {
    const section = composer.querySelector('[data-trope-quick]');
    if (!section) return false;
    section.open = Boolean(open);
    quickAddOpen.set(composer.dataset.tropeAgent ?? '', section.open);
    syncTropeGuardComposer(composer);
    return true;
}

function writeListField(field, value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Adds tropes to a list from loose text. Returns true when it acted. */
function addToTropeGuardList(composer, scope, additions) {
    const field = getListField(composer, scope);
    const input = getAddField(composer, scope);
    if (!field || field.disabled || !input) return false;
    const next = addTropeGuardTags(field.value, additions);
    if (next.added.length) writeListField(field, next.value);
    if (next.full) {
        if (next.added.length) {
            // Keep only the entries that still did not fit, so the user does not re-try added ones.
            const listed = new Set(parseTropeGuardTags(next.value).map(tag => tag.toLocaleLowerCase()));
            const remaining = [];
            for (const tag of parseTropeGuardTags(additions)) {
                const key = tag.toLocaleLowerCase();
                if (listed.has(key)) continue;
                listed.add(key);
                remaining.push(tag);
            }
            input.value = remaining.join('; ');
        }
        syncTropeGuardComposer(composer);
        input.focus({ preventScroll: true });
        globalThis.toastr?.warning?.('That list is full. Remove a trope to add another.');
        return true;
    }
    input.value = '';
    syncTropeGuardComposer(composer);
    input.focus({ preventScroll: true });
    return true;
}

/** Adds what the single-line field of that layer holds. Returns true when it acted. */
function addTypedTropes(composer, scope) {
    const input = getAddField(composer, scope);
    return input ? addToTropeGuardList(composer, scope, input.value) : false;
}

/** Handles a tag, add, Quick add, target or starter press inside a composer. Returns true when it acted. */
export function handleTropeGuardControlClick(button) {
    const composer = button?.closest?.(COMPOSER_SELECTOR);
    const action = button?.dataset?.tropeAction;
    if (!composer || !action || button.disabled) return false;
    if (action === 'toggle') return setQuickOpen(composer, !composer.querySelector('[data-trope-quick]')?.open);
    if (action === 'target') {
        setTarget(composer, button.dataset.tropeScope);
        return true;
    }
    if (action === 'add') return addTypedTropes(composer, button.dataset.tropeScope);
    if (action === 'remove') {
        const field = getListField(composer, button.dataset.tropeScope);
        if (!field || field.disabled) return false;
        writeListField(field, removeTropeGuardTag(field.value, button.dataset.tropeTag));
        syncTropeGuardComposer(composer);
        const nextRemove = composer.querySelector(`[data-trope-chips="${button.dataset.tropeScope}"] .ica--trope-chip-remove`);
        (nextRemove ?? getAddField(composer, button.dataset.tropeScope) ?? field).focus({ preventScroll: true });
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
    if (root === installedRoot || !root?.addEventListener) return;
    installedRoot = root;
    root.addEventListener('click', event => {
        const button = event.target?.closest?.('[data-trope-action]');
        if (!button || !button.closest(COMPOSER_SELECTOR)) return;
        // The default press would submit a surrounding form or toggle the disclosure twice.
        event.preventDefault();
        event.stopPropagation();
        handleTropeGuardControlClick(button);
    });
    root.addEventListener('input', event => {
        const field = event.target;
        if (field?.dataset?.role !== LIST_ROLE) return;
        syncTropeGuardComposer(field.closest(COMPOSER_SELECTOR));
    });
    root.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.originalEvent?.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
        const input = event.target;
        if (input?.dataset?.role !== ADD_ROLE) return;
        // Enter adds the trope instead of submitting whatever form surrounds the composer.
        event.preventDefault();
        event.stopPropagation();
        addTypedTropes(input.closest(COMPOSER_SELECTOR), input.dataset.plotScope);
    });
    root.addEventListener('paste', event => {
        const input = event.target;
        if (input?.dataset?.role !== ADD_ROLE) return;
        const text = event.clipboardData?.getData?.('text') ?? '';
        if (!/[\r\n;]/.test(text)) return;
        // A single-line box drops line breaks, so several pasted tropes would merge into one. Add
        // them here instead, replacing any selected slice or appending to what was already typed.
        event.preventDefault();
        const hasSelection = typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number';
        const before = hasSelection ? input.value.slice(0, input.selectionStart) : input.value;
        const after = hasSelection ? input.value.slice(input.selectionEnd) : '';
        const merged = hasSelection && input.selectionStart !== input.selectionEnd
            ? `${before}${text}${after}`
            : [before, text, after].filter(Boolean).join('\n');
        addToTropeGuardList(input.closest(COMPOSER_SELECTOR), input.dataset.plotScope, merged);
    });
    root.addEventListener('focusin', event => {
        const input = event.target;
        if (input?.dataset?.role !== ADD_ROLE || input.dataset.plotAvailable === 'false') return;
        const composer = input.closest(COMPOSER_SELECTOR);
        if (composer && composer.dataset.tropeTarget !== input.dataset.plotScope) setTarget(composer, input.dataset.plotScope);
    });
    root.addEventListener('ica:trope-guard-sync', event => syncTropeGuardComposer(event.target?.closest?.(COMPOSER_SELECTOR)));
}

export function resetTropeGuardControlsForTests() {
    quickAddTargets.clear();
    quickAddOpen.clear();
}
