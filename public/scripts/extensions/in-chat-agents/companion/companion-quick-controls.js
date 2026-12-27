import { getCurrentLocale, translate } from '../../../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../../../localization-format.js';
import { shownError } from '../../../shown-error.js';
import { escapeHtml } from '../../../utils.js';
import { getAgents, getCompanionConfig, isCompanionAgent, isCompanionPromptExcluded, setCompanionPromptExcluded } from '../agent-store.js';
import { getCompanionReferenceIds } from './companion-shared.js';
import { bindPromptHelp, buildPromptHelpHtml, getPromptExclusionFollowUp, getPromptHelpText, promptHelpId } from './prompt-help.js';

export function getCompanionHistoryPromptLabel(category) {
    return category === 'tracker' ? translate('Send tracker history') : translate('Send note history');
}

function describeCompanionHistoryCount(all, count) {
    return all ? translate('All') : formatInterfaceCount('ica_latest_notes', count, { translate, getCurrentLocale });
}

/** Keep the bounded draft while an empty count field displays the All placeholder. */
export function prepareCompanionHistoryCount(input, all, latest) {
    let count = input.value;
    input.addEventListener('input', () => { count = input.value; });
    const sync = () => {
        const value = all.checked ? '' : count;
        if (input.value !== value) input.value = value;
        latest.hidden = all.checked;
    };
    return {
        read: () => count,
        write: (value) => { count = String(value); sync(); },
        sync,
    };
}

export function getCompanionPromptExclusionHelp(agent) {
    return getPromptExclusionFollowUp(agent);
}

/** Link lists a companion card can change in place, in the order they are shown. `linked` takes a name or a number of companions. */
export const COMPANION_QUICK_LINKS = Object.freeze([
    { field: 'dependencies', title: 'Runs after', linked: () => translate('Runs after ${0}', 'scoped.agents.link_runs_after'), help: 'Reads their latest notes first and runs again when they change.', flag: 'waitForDependencies' },
    { field: 'contextRecipientAgentIds', title: 'Sends notes to', linked: () => translate('Sends notes to ${0}', 'scoped.agents.link_sends_notes'), help: 'They get this companion’s latest note as extra context.', flag: 'sendContextToCompanions' },
    { field: 'batchAgentIds', title: 'Shares one request with', linked: () => translate('Shares one request with ${0}', 'scoped.agents.link_shares_request'), help: 'Runs with them in one request when their connections and models match.', flag: 'batch' },
]);

const openLinkPanels = new Set();
// Keep the disclosure open if its panel entry briefly leaves the rendered list.
const openPanelPromptSettings = new Set();
const activeCompanionLinkTab = new Map();
const companionLinkSearch = new Map();
const companionLinkSelectedOnly = new Set();

export function isCompanionLinksOpen(scope, agentId) {
    return openLinkPanels.has(`${scope}:${agentId}`);
}

export function setCompanionLinksOpen(scope, agentId, open) {
    const key = `${scope}:${agentId}`;
    if (open) {
        openLinkPanels.add(key);
    } else {
        openLinkPanels.delete(key);
        activeCompanionLinkTab.delete(key);
        companionLinkSearch.delete(key);
        companionLinkSelectedOnly.delete(key);
    }
}

export function getActiveCompanionLinkField(scope, agentId) {
    const field = activeCompanionLinkTab.get(`${scope}:${agentId}`);
    return COMPANION_QUICK_LINKS.some(item => item.field === field)
        ? field
        : COMPANION_QUICK_LINKS[0].field;
}

export function setActiveCompanionLinkField(scope, agentId, field) {
    if (!agentId || !COMPANION_QUICK_LINKS.some(item => item.field === field)) return;
    activeCompanionLinkTab.set(`${scope}:${agentId}`, field);
}

function getOtherCompanions(agent) {
    return getAgents().filter(candidate => candidate.id !== agent.id && isCompanionAgent(candidate))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function isLinked(ids, candidate) {
    return getCompanionReferenceIds(candidate).some(id => ids.has(id));
}

/** Plain summary of a companion's links, such as 'Runs after Plot Compass · Sends notes to 2'. */
export function describeCompanionLinks(agent, companions = getOtherCompanions(agent)) {
    const config = getCompanionConfig(agent);
    const parts = COMPANION_QUICK_LINKS.map(({ field, linked: caption }) => {
        const ids = new Set(config[field] ?? []);
        const linked = companions.filter(candidate => isLinked(ids, candidate));
        if (!linked.length) return '';
        return formatLocaleSlots(caption(), linked.length === 1 ? linked[0].name : linked.length);
    }).filter(Boolean);
    if (parts.length) return parts.join(' · ');
    return companions.length ? translate('Not connected') : translate('No other companions yet');
}

/** Quiet 1-line summary shown on paused companion cards instead of the full quick-controls tray. */
export function describePausedCompanionSummary(agent, companions = getOtherCompanions(agent)) {
    const config = getCompanionConfig(agent);
    const parts = [];
    if (isCompanionPromptExcluded(agent.id)) {
        parts.push(translate('Nothing is sent to the main chat model'));
    } else if (config.includeInChatHistory) {
        parts.push(formatLocaleSlots(translate('Note history sent to the main chat model: ${0}'), describeCompanionHistoryCount(config.includeAllChatHistory, config.chatHistoryDepth)));
    } else {
        parts.push(translate('Note history is off'));
    }
    if (companions.length) parts.push(describeCompanionLinks(agent, companions));
    return parts.join(' · ');
}

/**
 * Returns a changed copy of a companion or an account preference for one quick control.
 * @param {object} agent
 * @param {{ kind: 'exclude'|'keep'|'feedback', checked: boolean } | { kind: 'depth'|'insertDepth'|'feedbackDepth', value: string } | { kind: 'link', field: string, candidate: object, checked: boolean }} change
 */
export function applyCompanionQuickChange(agent, change) {
    if (change.kind === 'exclude') return { excluded: Boolean(change.checked) };
    const draft = structuredClone(agent);
    const config = { ...getCompanionConfig(draft) };
    if (change.kind === 'keep') {
        config.includeInChatHistory = Boolean(change.checked);
    } else if (change.kind === 'feedback') {
        config.feedback = { ...config.feedback, enabled: Boolean(change.checked) };
    } else if (change.kind === 'feedbackDepth') {
        const count = Number(change.value);
        if (!Number.isInteger(count) || count < 1 || count > 10) return null;
        config.feedback = { ...config.feedback, depth: count };
    } else if (change.kind === 'depth') {
        const value = String(change.value ?? '').trim();
        const count = Number(value);
        if (!value) {
            config.includeAllChatHistory = true;
        } else if (Number.isInteger(count) && count >= 1) {
            config.includeAllChatHistory = false;
            config.chatHistoryDepth = count;
        } else {
            return null;
        }
        config.includeInChatHistory = true;
    } else if (change.kind === 'insertDepth') {
        const value = String(change.value ?? '').trim();
        const depth = Number(value);
        if (!value) {
            config.chatHistoryInsertDepth = null;
        } else if (Number.isInteger(depth) && depth >= 0 && depth <= 99) {
            config.chatHistoryInsertDepth = depth;
            config.chatHistoryPlacement = 'block';
            config.includeInChatHistory = true;
        } else {
            return null;
        }
    } else if (change.kind === 'link') {
        const link = COMPANION_QUICK_LINKS.find(item => item.field === change.field);
        if (!link || !change.candidate) return null;
        const references = new Set(getCompanionReferenceIds(change.candidate));
        const ids = (config[link.field] ?? []).filter(id => !references.has(id));
        if (change.checked) ids.push(change.candidate.id);
        config[link.field] = [...new Set(ids)];
        if (link.flag) config[link.flag] = config[link.field].length > 0;
    } else {
        return null;
    }
    draft.companion = config;
    return draft;
}

/**
 * Checkbox groups inside the Connections panel. Every companion lists every other companion three
 * times, so a closed panel leaves them out and {@link bindCompanionQuickControls} fills them in when
 * it opens.
 */
export function buildCompanionQuickGroupsHtml(agent, companions = getOtherCompanions(agent), { scope = 'card', displayAgentName } = {}) {
    if (!companions.length) return '<p class="ica--companion-quick-help">Make another agent a companion to connect them.</p>';
    const config = getCompanionConfig(agent);
    const key = `${scope}:${agent?.id ?? ''}`;
    const activeField = getActiveCompanionLinkField(scope, agent?.id);
    const searchQuery = companionLinkSearch.get(key) ?? '';
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const selectedOnly = companionLinkSelectedOnly.has(key);
    const countsByField = new Map(COMPANION_QUICK_LINKS.map(({ field }) => {
        const ids = new Set(config[field] ?? []);
        const count = companions.filter(candidate => isLinked(ids, candidate)).length;
        return [field, count];
    }));
    const tabButtonsHtml = COMPANION_QUICK_LINKS.map(({ field, title }) => {
        const count = countsByField.get(field) ?? 0;
        const active = field === activeField;
        return `<button type="button" class="ica--companion-quick-tab${active ? ' is-active' : ''}${count > 0 ? ' has-links' : ''}" data-quick-tab="${field}" aria-pressed="${active ? 'true' : 'false'}"><span class="ica--companion-quick-tab-label">${title}</span><span class="ica--companion-quick-count">${count}</span></button>`;
    }).join('');
    const tabsHtml = `
        <div class="ica--companion-quick-tabs" role="group" aria-label="Connection type">
            ${tabButtonsHtml}
        </div>`;
    const toolbarHtml = companions.length > 1 ? `
        <div class="ica--companion-quick-toolbar">
            <label class="ica--companion-quick-search">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <input type="search" class="text_pole" placeholder="Filter companions..." value="${escapeHtml(searchQuery)}" data-quick-search data-role="quick-search" aria-label="Filter companions">
            </label>
            <button type="button" class="ica--companion-quick-filter${selectedOnly ? ' is-active' : ''}" data-quick-selected-only aria-pressed="${selectedOnly ? 'true' : 'false'}" title="Show only connected companions in this tab">
                <span>Connected</span>
            </button>
        </div>` : '';
    const groupsHtml = COMPANION_QUICK_LINKS.map(({ field, title, help }) => {
        const ids = new Set(config[field] ?? []);
        const active = field === activeField;
        const sortedCompanions = [...companions].sort((a, b) => {
            const aLinked = isLinked(ids, a);
            const bLinked = isLinked(ids, b);
            if (aLinked !== bLinked) return aLinked ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
        let visibleCount = 0;
        const optionsHtml = sortedCompanions.map(candidate => {
            const linked = isLinked(ids, candidate);
            const name = displayAgentName?.(candidate) ?? candidate.name;
            const searchName = name === candidate.name ? name.toLowerCase() : [candidate.name, name].join('\n').toLowerCase();
            const matchesQuery = !normalizedQuery || searchName.includes(normalizedQuery);
            const matchesSelected = !selectedOnly || linked;
            const visible = matchesQuery && matchesSelected;
            if (visible) visibleCount += 1;
            return `<label class="checkbox_label ica--companion-quick-option${linked ? ' is-selected' : ''}${visible ? '' : ' displayNone'}" data-candidate-name="${escapeHtml(searchName)}"><input type="checkbox" data-quick-link="${field}" data-candidate-id="${escapeHtml(candidate.id)}"${linked ? ' checked' : ''}><span data-i18n-ignore>${escapeHtml(name)}</span></label>`;
        }).join('');
        const emptyText = selectedOnly && !normalizedQuery
            ? 'No connected companions in this tab yet.'
            : 'No matching companions.';
        return `
            <fieldset class="ica--companion-quick-group" data-quick-group="${field}"${active ? '' : ' hidden'}>
                <legend>${title}</legend>
                <p class="ica--companion-quick-help">${help}</p>
                <div class="ica--companion-quick-options">
                    ${optionsHtml}
                </div>
                <p class="ica--companion-quick-empty" data-quick-empty${visibleCount === 0 ? '' : ' hidden'}>${emptyText}</p>
            </fieldset>`;
    }).join('');
    return `${tabsHtml}${toolbarHtml}${groupsHtml}`;
}

function applyCompanionQuickFilter(container, scope, agentId) {
    if (!container || !agentId) return;
    const key = `${scope}:${agentId}`;
    const normalizedQuery = (companionLinkSearch.get(key) ?? '').trim().toLowerCase();
    const selectedOnly = companionLinkSelectedOnly.has(key);
    const emptyText = selectedOnly && !normalizedQuery
        ? 'No connected companions in this tab yet.'
        : 'No matching companions.';
    container.querySelectorAll('[data-quick-group]').forEach(group => {
        let visibleCount = 0;
        group.querySelectorAll('.ica--companion-quick-option').forEach(option => {
            const name = option.getAttribute('data-candidate-name') ?? option.textContent?.toLowerCase() ?? '';
            const input = option.querySelector('input[type="checkbox"]');
            const checked = Boolean(input?.checked);
            if (option.classList.contains('is-selected') !== checked) option.classList.toggle('is-selected', checked);
            const matchesQuery = !normalizedQuery || name.includes(normalizedQuery);
            const matchesSelected = !selectedOnly || checked;
            const visible = matchesQuery && matchesSelected;
            // A class, not the hidden attribute: Chrome restyles the whole panel for every
            // hidden change because :has() rules watch it.
            if (option.classList.contains('displayNone') === visible) option.classList.toggle('displayNone', !visible);
            if (visible) visibleCount += 1;
        });
        const emptyEl = group.querySelector('[data-quick-empty]');
        if (emptyEl) {
            if (emptyEl.textContent !== emptyText) emptyEl.textContent = emptyText;
            if (emptyEl.hidden !== visibleCount > 0) emptyEl.hidden = visibleCount > 0;
        }
    });
}

function fillCompanionQuickGroups(details, scope, displayAgentName) {
    const groups = details?.querySelector(':scope > .ica--companion-quick-groups[data-quick-groups-pending]');
    if (!groups) return;
    const agentId = details.closest('[data-companion-quick]')?.getAttribute('data-companion-quick');
    const agent = getAgents().find(item => item.id === agentId);
    if (!agent) return;
    groups.innerHTML = buildCompanionQuickGroupsHtml(agent, getOtherCompanions(agent), { scope, displayAgentName });
    groups.removeAttribute('data-quick-groups-pending');
}

/**
 * Prompt controls and inline connections for one companion.
 * Callers bind the controls with {@link readCompanionQuickChange}.
 */
export function buildCompanionQuickControlsHtml(agent, { scope = 'card', enabled = true, displayAgentName } = {}) {
    if (!agent || !isCompanionAgent(agent)) return '';
    const config = getCompanionConfig(agent);
    const companions = getOtherCompanions(agent);
    const id = escapeHtml(agent.id);
    // The help ids carry the surface and the agent, so a redraw draws the same ids (see promptHelpId).
    const promptHelp = (key, label, options) => buildPromptHelpHtml({
        label: translate(label),
        text: getPromptHelpText(key, agent, options),
        id: promptHelpId(scope, agent.id, key),
    });
    if (scope === 'card' && enabled === false) {
        const pausedSummary = describePausedCompanionSummary(agent, companions);
        return `
            <div class="ica--companion-quick ica--companion-quick--paused" data-companion-quick="${id}" data-companion-quick-paused="true">
                <span class="ica--companion-quick-paused-summary" data-i18n-ignore>${escapeHtml(pausedSummary)}</span>
            </div>`;
    }
    const excluded = isCompanionPromptExcluded(agent.id);
    const disabled = excluded ? ' disabled' : '';
    const depth = config.includeAllChatHistory ? '' : String(config.chatHistoryDepth);
    const insertDepth = config.chatHistoryInsertDepth === null || config.chatHistoryInsertDepth === undefined ? '' : String(config.chatHistoryInsertDepth);
    const open = isCompanionLinksOpen(scope, agent.id);
    const summaryText = describeCompanionLinks(agent, companions);
    const isConnected = COMPANION_QUICK_LINKS.some(({ field }) => companions.some(candidate => isLinked(new Set(config[field] ?? []), candidate)));
    const groups = open
        ? `<div class="ica--companion-quick-groups">${buildCompanionQuickGroupsHtml(agent, companions, { scope, displayAgentName })}</div>`
        : '<div class="ica--companion-quick-groups" data-quick-groups-pending></div>';
    const insertDepthHtml = config.includeInChatHistory || excluded
        ? `
                    <span class="ica--prompt-line">
                        <label class="ica--companion-quick-depth ica--companion-quick-insert">
                            <span>Block depth</span>
                            <input type="number" class="text_pole" min="0" max="99" step="1" inputmode="numeric" placeholder="${escapeHtml(translate('Auto'))}" value="${insertDepth}" data-quick-insert-depth${disabled}>
                        </label>
                        ${promptHelp('insertDepth', 'Block depth')}
                    </span>`
        : '';
    const feedback = config.feedback;
    const historyLabel = getCompanionHistoryPromptLabel(agent.category);
    /* Each label shares a line with the button that explains it (see .ica--prompt-line). */
    const promptFields = `
                <div class="ica--companion-quick-history ica--companion-quick-history--exclude">
                    <span class="ica--prompt-line">
                        <label class="checkbox_label">
                            <input type="checkbox" data-quick-exclude${excluded ? ' checked' : ''}>
                            <span>Send nothing to the main chat model</span>
                        </label>
                        ${promptHelp('exclude', 'Send nothing to the main chat model')}
                    </span>
                    ${excluded ? `<span class="ica--prompt-line"><small>Nothing is sent to the main chat model</small>${promptHelp('paused', 'Nothing is sent to the main chat model')}</span>` : ''}
                </div>
                <div class="ica--companion-quick-history ica--companion-quick-history--group"${excluded ? ' data-prompt-disabled="true"' : ''}>
                    <span class="ica--prompt-line">
                        <label class="checkbox_label">
                            <input type="checkbox" data-quick-keep${config.includeInChatHistory ? ' checked' : ''}${disabled}>
                            <span data-i18n-ignore>${escapeHtml(historyLabel)}</span>
                        </label>
                        ${promptHelp('history', historyLabel)}
                    </span>
                    <span class="ica--prompt-line">
                        <label class="ica--companion-quick-depth">
                            <span>How many history notes</span>
                            ${depth ? '<span aria-hidden="true">Latest</span>' : ''}
                            <input type="number" class="text_pole" min="1" step="1" inputmode="numeric" placeholder="${escapeHtml(translate('All'))}" value="${depth}" data-quick-depth${disabled}>
                        </label>
                        ${promptHelp('historyCount', 'How many history notes', { compact: true })}
                    </span>
                    ${insertDepthHtml}
                </div>
                <div class="ica--companion-quick-history ica--companion-quick-history--group"${excluded ? ' data-prompt-disabled="true"' : ''}>
                    <span class="ica--prompt-line">
                        <label class="checkbox_label">
                            <input type="checkbox" data-quick-feedback${feedback?.enabled ? ' checked' : ''}${disabled}>
                            <span>Send the newest notes</span>
                        </label>
                        ${promptHelp('feedback', 'Send the newest notes')}
                    </span>
                    <span class="ica--prompt-line">
                        <label class="ica--companion-quick-depth">
                            <span>How many newest notes</span>
                            <input type="number" class="text_pole" min="1" max="10" step="1" required inputmode="numeric" value="${feedback?.depth ?? 1}" data-quick-feedback-depth${disabled}>
                        </label>
                        ${promptHelp('feedbackDepth', 'How many newest notes')}
                    </span>
                </div>`;
    const scopeHint = '<p class="ica--prompt-scope-hint">This is the model that writes your replies. To share notes with other companions, use Connections.</p>';
    const promptSettings = scope === 'panel'
        ? `<details class="ica--companion-prompt-settings ica--advanced-options" data-quick-prompt-settings${openPanelPromptSettings.has(agent.id) ? ' open' : ''}>
                <summary class="ica--companion-prompt-summary" aria-label="Sent to the main chat model">Sent to the main chat model</summary>
                ${scopeHint}
                ${promptFields}
            </details>`
        : `<div class="ica--companion-prompt-group" role="group" aria-label="Sent to the main chat model">
                <div class="ica--companion-prompt-header"><strong>Sent to the main chat model</strong></div>
                ${scopeHint}
                ${promptFields}
            </div>`;
    return `
        <div class="ica--companion-quick" data-companion-quick="${id}">
            ${promptSettings}
            <details class="ica--companion-quick-links"${open ? ' open' : ''}${isConnected ? ' data-connected="true"' : ''}>
                <summary><i class="fa-solid fa-link" aria-hidden="true"></i><span data-i18n="scoped.links.connections">Connections</span><small data-i18n-ignore>${escapeHtml(summaryText)}</small></summary>
                ${groups}
                ${companions.length ? '<button type="button" class="menu_button ica--companion-quick-more" data-quick-more data-i18n="scoped.companion.more_link_options">More connection options</button>' : ''}
            </details>
        </div>`;
}

/** Turns an input event inside the quick controls into a change for {@link applyCompanionQuickChange}. */
export function readCompanionQuickChange(target) {
    if (!(target instanceof HTMLInputElement) || target.disabled) return null;
    if (target.matches('[data-quick-exclude]')) return { kind: 'exclude', checked: target.checked };
    if (target.matches('[data-quick-keep]')) return { kind: 'keep', checked: target.checked };
    if (target.matches('[data-quick-feedback]')) return { kind: 'feedback', checked: target.checked };
    if (target.matches('[data-quick-feedback-depth]')) {
        if (!target.checkValidity()) {
            target.reportValidity();
            return null;
        }
        return { kind: 'feedbackDepth', value: target.value };
    }
    if (target.matches('[data-quick-depth]')) {
        if (!target.checkValidity()) {
            target.reportValidity();
            return null;
        }
        return { kind: 'depth', value: target.value };
    }
    if (target.matches('[data-quick-insert-depth]')) {
        if (!target.checkValidity()) {
            target.reportValidity();
            return null;
        }
        return { kind: 'insertDepth', value: target.value };
    }
    if (target.matches('[data-quick-link]')) {
        const candidate = getAgents().find(agent => agent.id === target.dataset.candidateId);
        return candidate ? { kind: 'link', field: target.dataset.quickLink, candidate, checked: target.checked } : null;
    }
    return null;
}

/** CSS selector that finds the same control again after the list re-renders. */
export function getCompanionQuickControlSelector(target) {
    if (target.matches('[data-quick-exclude]')) return '[data-quick-exclude]';
    if (target.matches('[data-quick-keep]')) return '[data-quick-keep]';
    if (target.matches('[data-quick-feedback]')) return '[data-quick-feedback]';
    if (target.matches('[data-quick-feedback-depth]')) return '[data-quick-feedback-depth]';
    if (target.matches('[data-quick-depth]')) return '[data-quick-depth]';
    if (target.matches('[data-quick-insert-depth]')) return '[data-quick-insert-depth]';
    if (target.matches('[data-quick-search]')) return '[data-quick-search]';
    if (target.matches('[data-quick-selected-only]')) return '[data-quick-selected-only]';
    if (target.matches('[data-quick-tab]')) return `[data-quick-tab="${target.dataset.quickTab}"]`;
    if (target.matches('[data-quick-link]')) return `[data-quick-link="${target.dataset.quickLink}"][data-candidate-id="${CSS.escape(target.dataset.candidateId)}"]`;
    return '';
}

/**
 * Saves quick-control changes as soon as they are made and keeps focus on the same control after
 * the caller re-renders. `save(agentId, draft)` writes the draft; `openMore(agentId)` opens the
 * full connection options.
 */
export function bindCompanionQuickControls(root, { scope, save, refreshPromptControls, openMore, displayAgentName, getRoot = () => root }) {
    if (typeof root?.addEventListener !== 'function' || root.dataset.companionQuickBound === scope) return;
    root.dataset.companionQuickBound = scope;
    bindPromptHelp(root);
    root.addEventListener('toggle', event => {
        const details = event.target;
        if (!(details instanceof HTMLDetailsElement)) return;
        const isPromptSettings = scope === 'panel' && details.matches('[data-quick-prompt-settings]');
        if (!isPromptSettings && !details.matches('.ica--companion-quick-links')) return;
        const agentId = details.closest('[data-companion-quick]')?.getAttribute('data-companion-quick');
        if (!agentId) return;
        if (isPromptSettings) {
            if (details.open) openPanelPromptSettings.add(agentId);
            else openPanelPromptSettings.delete(agentId);
            return;
        }
        setCompanionLinksOpen(scope, agentId, details.open);
        if (details.open) fillCompanionQuickGroups(details, scope, displayAgentName);
    }, true);
    // Fill the groups before the summary opens the panel, so it never paints empty.
    root.addEventListener('click', event => {
        const summary = event.target instanceof Element ? event.target.closest('.ica--companion-quick-links > summary') : null;
        if (summary) fillCompanionQuickGroups(summary.parentElement, scope, displayAgentName);
    }, true);
    root.addEventListener('click', async event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const tabButton = target.closest('[data-quick-tab]');
        if (tabButton) {
            const container = tabButton.closest('[data-companion-quick]');
            const agentId = container?.getAttribute('data-companion-quick');
            const field = tabButton.getAttribute('data-quick-tab');
            if (!container || !agentId || !field) return;
            setActiveCompanionLinkField(scope, agentId, field);
            container.querySelectorAll('[data-quick-tab]').forEach(btn => {
                const active = btn.getAttribute('data-quick-tab') === field;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            container.querySelectorAll('[data-quick-group]').forEach(group => {
                group.hidden = group.getAttribute('data-quick-group') !== field;
            });
            return;
        }
        const filterButton = target.closest('[data-quick-selected-only]');
        if (filterButton) {
            const container = filterButton.closest('[data-companion-quick]');
            const agentId = container?.getAttribute('data-companion-quick');
            if (!container || !agentId) return;
            const key = `${scope}:${agentId}`;
            const nextActive = !companionLinkSelectedOnly.has(key);
            if (nextActive) companionLinkSelectedOnly.add(key);
            else companionLinkSelectedOnly.delete(key);
            filterButton.classList.toggle('is-active', nextActive);
            filterButton.setAttribute('aria-pressed', nextActive ? 'true' : 'false');
            applyCompanionQuickFilter(container, scope, agentId);
            return;
        }
        const button = target.closest('[data-quick-more]');
        const agentId = button?.closest('[data-companion-quick]')?.getAttribute('data-companion-quick');
        if (!agentId) return;
        await openMore?.(agentId);
    });
    root.addEventListener('input', event => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || !target.matches('[data-quick-search]')) return;
        const container = target.closest('[data-companion-quick]');
        const agentId = container?.getAttribute('data-companion-quick');
        if (!container || !agentId) return;
        event.stopPropagation();
        const key = `${scope}:${agentId}`;
        if (target.value) companionLinkSearch.set(key, target.value);
        else companionLinkSearch.delete(key);
        applyCompanionQuickFilter(container, scope, agentId);
    });
    root.addEventListener('keydown', event => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || !target.matches('[data-quick-search]')) return;
        if (event.key === 'Escape' && target.value) {
            event.preventDefault();
            event.stopPropagation();
            target.value = '';
            const container = target.closest('[data-companion-quick]');
            const agentId = container?.getAttribute('data-companion-quick');
            if (container && agentId) {
                companionLinkSearch.delete(`${scope}:${agentId}`);
                applyCompanionQuickFilter(container, scope, agentId);
            }
        }
    });
    root.addEventListener('change', async event => {
        const target = event.target;
        const container = target instanceof Element ? target.closest('[data-companion-quick]') : null;
        if (!container) return;
        event.stopPropagation();
        const agentId = container.getAttribute('data-companion-quick');
        const agent = getAgents().find(item => item.id === agentId);
        const change = readCompanionQuickChange(target);
        const draft = agent && change ? applyCompanionQuickChange(agent, change) : null;
        if (!draft) {
            if (change?.kind === 'depth' || change?.kind === 'insertDepth') target.reportValidity?.();
            return;
        }
        const selector = getCompanionQuickControlSelector(target);
        const optionsEl = target instanceof Element ? target.closest('.ica--companion-quick-options') : null;
        const savedScrollTop = optionsEl ? optionsEl.scrollTop : 0;
        const activeGroupField = target instanceof Element ? (target.closest('[data-quick-group]')?.getAttribute('data-quick-group') || '') : '';
        // Redrawing the panel moves the live search field into the replacement section.
        const inputsToRestore = container.querySelectorAll('input:enabled');
        inputsToRestore.forEach(input => { input.disabled = true; });
        try {
            if (change.kind === 'exclude') {
                if (await setCompanionPromptExcluded(agentId, draft.excluded)) {
                    await refreshPromptControls?.();
                }
            } else {
                await save(agentId, draft);
            }
        } catch (error) {
            if (change.kind === 'exclude') target.checked = isCompanionPromptExcluded(agentId);
            toastr.error(escapeHtml(shownError(error)), 'Could not save the companion');
        } finally {
            inputsToRestore.forEach(input => { input.disabled = false; });
            const rendered = [...getRoot().querySelectorAll('[data-companion-quick]')]
                .find(element => element.getAttribute('data-companion-quick') === agentId);
            if (rendered && activeGroupField && savedScrollTop > 0) {
                const nextOptionsEl = rendered.querySelector(`[data-quick-group="${activeGroupField}"] .ica--companion-quick-options`);
                if (nextOptionsEl) nextOptionsEl.scrollTop = savedScrollTop;
            }
            const control = selector ? rendered?.querySelector(selector) : null;
            if (control instanceof HTMLElement) control.focus({ preventScroll: true });
        }
    });
}
