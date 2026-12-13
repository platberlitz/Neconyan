/**
 * The connection and preset switch in the Studio header, with per-role routing.
 *
 * The switch changes the app's active connection or completion preset the same way the host's own
 * selectors do (through its slash commands), so nothing here writes Connection Manager's settings.
 * Role routing is stored in Story Mode's own extension settings and read by api.getRoleBinding().
 */
import * as api from './api.js';
import { button, floatRoot, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat, storyOwnsKey } from './dom.js';
import {
    FOLLOW_ACTIVE_LABEL,
    MAX_TEMPERATURE,
    MIN_TEMPERATURE,
    ROLE_DEFINITIONS,
    normalizeTemperature,
    roleBindingSummary,
    withRoleBinding,
    withRoleTemperature,
} from './routing.js';
import { registerHeaderSlot } from './studio.js';

/** Fired on document when Edit Prompt Blocks is pressed and no handler was given; the Studio opens Prompts & Debug. */
export const EDIT_PROMPT_BLOCKS_EVENT = 'sbstory:edit-prompt-blocks';
/** Shown in an empty temperature field: the role uses its preset's own value. */
const TEMPERATURE_PLACEHOLDER = 'Preset';

const PRESET_DEFAULT_LABEL = 'Profile default';
/** Shown when the active connection has no preset list (a text API without saved presets). */
const NO_PRESETS_LABEL = 'No presets';
/** Shown in the connection list while no saved connection is active. */
const NO_PROFILE_LABEL = 'No saved connection';

/** Quotes a name for a slash command argument. */
export function slashQuote(value) {
    return `"${String(value ?? '').replace(/["\\]/gu, '\\$&')}"`;
}

/** The host's /profile and /preset take the name as their unnamed argument. */
export function profileCommand(name) {
    return `/profile await=false ${slashQuote(name)}`;
}

export function presetCommand(name) {
    return `/preset ${slashQuote(name)}`;
}

/** Profiles that can run a request, in name order, each with the name to show. */
export function profileOptions(profiles, supportedIds = null) {
    const allowed = supportedIds instanceof Set ? supportedIds : null;
    return (Array.isArray(profiles) ? profiles : [])
        .filter((profile) => profile && typeof profile.id === 'string' && (!allowed || allowed.has(profile.id)))
        .map((profile) => ({ id: profile.id, name: String(profile.name || profile.id).trim() || profile.id, api: profile.api ?? '' }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The rows of the routing table. Each role shows its binding, the profile name it resolves to and
 * the preset list of that profile's API, so a role on another API offers that API's presets.
 */
export function routingRows(bindings, { profiles = [], presetsFor = () => [] } = {}) {
    const byId = new Map((Array.isArray(profiles) ? profiles : []).map((profile) => [profile.id, profile]));
    return ROLE_DEFINITIONS.map((role) => {
        const binding = roleBindingSummary(bindings?.[role.id], {
            profileName: byId.get(bindings?.[role.id]?.connectionProfileId)?.name ?? '',
        });
        const profile = byId.get(binding.connectionProfileId);
        return {
            role: role.id, label: role.label, hint: role.hint, binding,
            presets: binding.bound ? presetsFor(profile?.api ?? '') : [],
            missing: binding.bound && !profile,
        };
    });
}

/**
 * The bindings after one role's selects change. An empty profile removes the role's connection;
 * the role's temperature stays unless the change names another.
 */
export function changeBinding(bindings, role, { connectionProfileId = '', presetName = '', temperature } = {}) {
    const kept = temperature === undefined ? bindings?.[role]?.temperature : temperature;
    return withRoleBinding(bindings, role, { connectionProfileId, presetName, temperature: kept });
}

/** The bindings after a role's temperature field changes; an empty or invalid value inherits the preset's. */
export function changeTemperature(bindings, role, value) {
    return withRoleTemperature(bindings, role, normalizeTemperature(value));
}

/** How many roles use a saved connection of their own (a temperature alone does not count). */
export function boundRoleCount(bindings) {
    return Object.values(bindings ?? {}).filter((binding) => binding?.connectionProfileId).length;
}

/** The short text on the header button: the active profile and its preset. */
export function switchLabel({ profileName = '', presetName = '', boundRoles = 0 } = {}) {
    const profile = String(profileName || '').trim();
    const preset = String(presetName || '').trim();
    if (!profile && !preset) return 'Connection';
    const text = [profile, preset].filter(Boolean).join(' \u00b7 ');
    return boundRoles > 0 ? `${text} \u2731${boundRoles}` : text;
}

// ---------------------------------------------------------------- host data

function settings() {
    return api.ctx()?.extensionSettings ?? {};
}

function managerSettings() {
    return settings().connectionManager ?? {};
}

/** Connection Manager's request service, or null when the extension is off or not installed. */
async function requestService() {
    const context = api.ctx();
    if (context?.extensionSettings?.disabledExtensions?.includes('connection-manager')) return null;
    if (context?.ConnectionManagerRequestService) return context.ConnectionManagerRequestService;
    try {
        return (await import('../../../shared.js')).ConnectionManagerRequestService ?? null;
    } catch {
        return null;
    }
}

async function supportedIds(service) {
    if (!service) return new Set();
    try {
        return new Set((service.getSupportedProfiles?.() ?? []).map((profile) => profile.id));
    } catch {
        return new Set();
    }
}

async function presetManager(apiId) {
    try {
        const context = api.ctx();
        if (context.getPresetManager) return await context.getPresetManager(apiId);
        const { getPresetManager } = await import('../../../../preset-manager.js');
        return getPresetManager(apiId) ?? null;
    } catch {
        return null;
    }
}

async function activePresetName(apiId) {
    const manager = await presetManager(apiId);
    try {
        return manager?.getSelectedPresetName?.() ?? '';
    } catch {
        return '';
    }
}

async function presetsForApi(apiId) {
    const manager = await presetManager(apiId);
    try {
        return (manager?.getAllPresets?.() ?? []).map((name) => String(name)).filter(Boolean);
    } catch {
        return [];
    }
}

async function runSlash(command) {
    try {
        return await api.ctx()?.executeSlashCommandsWithOptions?.(command) ?? '';
    } catch {
        return '';
    }
}

// ---------------------------------------------------------------- the popover

let stopSlot = null;
let stopDismiss = null;
let listeners = null;
let popover = null;
let trigger = null;
/** The phone header's icon button, when the Studio gives it a slot. */
let phoneTrigger = null;
/** The button the open popover hangs from. */
let anchor = null;
let stopPhoneSlot = null;
let editPromptBlocks = null;
let activePresetLabel = '';
let liveMenu = null;
let displayedSettings = '';
let subscriptions = [];
let renderToken = 0;

function triggers() {
    return [trigger, phoneTrigger].filter((node) => node?.isConnected !== false && node);
}

/** Opens Prompts & Debug: the handler given to mount(), else an event the Studio listens for. */
function openPromptBlocks() {
    close();
    if (typeof editPromptBlocks === 'function') {
        editPromptBlocks();
        return;
    }
    document.dispatchEvent(new CustomEvent(EDIT_PROMPT_BLOCKS_EVENT, { detail: { tab: 'prompts' } }));
}

/** Sets what Edit Prompt Blocks does; null restores the document event. */
export function setEditPromptBlocksHandler(handler) {
    editPromptBlocks = typeof handler === 'function' ? handler : null;
}

function element(tag, className, text = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) {
        if (value !== null && value !== undefined && value !== false) node.setAttribute(key, String(value));
    }
    return node;
}

function select(className, attrs, options, value) {
    const node = element('select', `sbstory-select ${className}`.trim(), '', { 'data-i18n-ignore': '', ...attrs });
    for (const [optionValue, label] of options) {
        const option = element('option', '', label, { value: optionValue });
        option.selected = optionValue === value;
        node.append(option);
    }
    return node;
}

/** Keep the saved value selectable even when the manager no longer lists it. */
export function rolePickerOptions(defaultLabel, choices, saved, unavailable) {
    const options = [['', defaultLabel], ...choices];
    if (saved && !choices.some(([value]) => value === saved)) options.push([saved, unavailable(saved)]);
    return options;
}

function setOptions(node, options, value) {
    node.replaceChildren(...options.map(([optionValue, label]) => element('option', '', label, { value: optionValue })));
    node.value = value;
}

async function snapshot() {
    const service = await requestService();
    const profiles = profileOptions(managerSettings().profiles, await supportedIds(service));
    const selectedId = managerSettings().selectedProfile ?? '';
    const selected = profiles.find((profile) => profile.id === selectedId) ?? null;
    const context = api.ctx();
    const apiId = context.CONNECT_API_MAP?.[selected?.api]?.selected || context.mainApi || '';
    return { service: Boolean(service), profiles, selected, apiId };
}

function routingSettingsKey() {
    const { profiles, selectedProfile } = managerSettings();
    return JSON.stringify([api.ctx().mainApi, settings().disabledExtensions?.includes('connection-manager'), selectedProfile,
        profiles?.map(profile => [profile.id, profile.api, profile.name]), api.getSettings().roleBindings]);
}

function updateTrigger(view) {
    const roles = api.getSettings().roleBindings ?? {};
    for (const node of triggers()) {
        const label = switchLabel({ profileName: view.selected?.name ?? '', presetName: activePresetLabel, boundRoles: boundRoleCount(roles) });
        // The label keeps its own span so a long preset name trims instead of covering the title,
        // and phones show only the icon, as with the other header buttons.
        node.replaceChildren(element('i', 'fa-solid fa-plug', '', { 'aria-hidden': 'true' }), element('span', 'sbstory-chip-label', label));
        node.setAttribute('aria-label', label);
        node.title = view.selected ? `Active connection: ${view.selected.name}. Pick another, or route Studio roles.` : 'Pick the connection and presets Studio roles use.';
    }
}

/** The per-role temperature field and its reset button. Empty means the role uses its preset's value. */
function temperatureControl(row) {
    const wrap = element('div', 'sbstory-route-temperature-wrap');
    const field = element('input', 'text_pole sbstory-route-temperature', '', {
        type: 'number',
        inputmode: 'decimal',
        min: MIN_TEMPERATURE,
        max: MAX_TEMPERATURE,
        step: '0.05',
        placeholder: TEMPERATURE_PLACEHOLDER,
        'aria-label': `${row.label} temperature`,
        title: api.ctx().t`Temperature for ${row.label} requests only. Empty uses the preset's own value. On the Custom API, temperature in Include Body YAML overrides the role temperature.`,
        'data-sbstory-role-temperature': row.role,
        'data-i18n-ignore': '',
    });
    field.defaultValue = field.value = row.binding.temperature == null ? '' : String(row.binding.temperature);
    const reset = button('Reset', {
        title: `Use the preset's temperature for ${row.label}`,
        className: 'sbstory-route-temperature-reset',
        disabled: field.value === '',
        onClick: () => {
            field.value = '';
            commit();
        },
    });
    const commit = () => {
        const value = normalizeTemperature(field.value);
        if (field.value !== '' && value === null) {
            field.setCustomValidity?.(`Pick a temperature from ${MIN_TEMPERATURE} to ${MAX_TEMPERATURE}.`);
            field.reportValidity?.();
            return;
        }
        field.setCustomValidity?.('');
        api.updateSettings({ roleBindings: changeTemperature(api.getSettings().roleBindings ?? {}, row.role, value) });
        announceRoleChange(row.role);
        field.defaultValue = field.value = value === null ? '' : String(value);
        reset.disabled = value === null;
    };
    field.addEventListener('change', commit);
    wrap.append(element('span', 'sbstory-route-temperature-label', 'Temperature', { 'aria-hidden': 'true' }), field, reset);
    return wrap;
}

function refreshRoleAvailability() {
    if (!popover || !isFloatOpen(popover)) return;
    const retry = api.storyRetryAvailability?.();
    const rewrite = api.storyRewriteControls?.();
    for (const note of popover.querySelectorAll('[data-route-availability]')) {
        const role = note.dataset.routeAvailability;
        const state = role === 'selection' ? rewrite : role === (retry?.role ?? 'continuation') ? retry : null;
        const reason = state?.available === false ? state.reason : '';
        note.textContent = reason || '';
        note.hidden = !reason;
    }
}

function announceRoleChange(role) {
    displayedSettings = routingSettingsKey();
    window.dispatchEvent(new CustomEvent('sbstory:role-routing-changed', { detail: { role } }));
}

async function renderPopover(focusRole = '') {
    const token = ++renderToken;
    const view = await snapshot();
    if (token !== renderToken || !popover) return;

    const presets = view.apiId ? await presetsForApi(view.apiId) : [];
    const activePreset = view.apiId ? await activePresetName(view.apiId) : '';
    if (token !== renderToken || !popover || !anchor) return;
    activePresetLabel = activePreset;
    for (const node of triggers()) node.dataset.preset = activePreset;
    updateTrigger(view);
    if (!liveMenu) liveMenu = createMenu();
    liveMenu.update(view, presets, activePreset, token);
    displayedSettings = routingSettingsKey();
    refreshRoleAvailability();
    if (isFloatOpen(popover)) {
        place();
        if (ROLE_DEFINITIONS.some(role => role.id === focusRole)) popover.querySelector(`[data-sbstory-role="${focusRole}"]`)?.focus();
    }
}

/** Keep native controls mounted on host refresh so a current edit, focus and scroll position survive. */
function createMenu() {
    let view;
    const active = element('section', 'sbstory-route-section');
    active.append(element('h4', 'sbstory-route-title', 'Active connection'));
    const activeProfile = select('sbstory-route-active', { 'aria-label': 'Active connection' }, [], '');
    const activePresetSelect = select('sbstory-route-preset', { 'aria-label': 'Completion preset of the active connection' }, [], '');
    const note = element('p', 'sbstory-route-note');
    active.append(activeProfile, activePresetSelect, note);
    activeProfile.addEventListener('change', async () => {
        const picked = view.profiles.find(profile => profile.id === activeProfile.value);
        if (!picked) return;
        activeProfile.disabled = true;
        try { await runSlash(profileCommand(picked.name)); } finally { activeProfile.disabled = false; }
        if (isFloatOpen(popover)) void renderPopover();
    });
    activePresetSelect.addEventListener('change', async () => {
        if (!activePresetSelect.value) return;
        activePresetSelect.disabled = true;
        try { await runSlash(presetCommand(activePresetSelect.value)); } finally { activePresetSelect.disabled = false; }
        if (isFloatOpen(popover)) void renderPopover();
    });
    const routing = element('section', 'sbstory-route-section');
    routing.append(element('h4', 'sbstory-route-title', 'Role routing'), element('p', 'sbstory-route-note', 'A role with its own saved connection uses it instead of the active one.'));
    const refreshRows = [];
    const { t, translate } = api.ctx();
    const unavailable = name => t`Unavailable: ${name}`;
    for (const row of routingRows(api.getSettings().roleBindings)) {
        const line = element('div', 'sbstory-route-row');
        const label = element('div', 'sbstory-route-label');
        label.append(element('span', 'sbstory-route-name', row.label), element('span', 'sbstory-route-hint', row.hint));
        const noteId = `sbstory-route-status-${row.role}`;
        const explanation = element('span', 'sbstory-route-hint', '', { id: noteId, role: 'status' });
        const capabilityId = `sbstory-route-availability-${row.role}`;
        const capability = element('span', 'sbstory-route-hint', '', { id: capabilityId, role: 'status', 'data-route-availability': row.role });
        capability.hidden = true;
        label.append(explanation, capability);
        const describedBy = [noteId, capabilityId].join(' ');
        const saved = () => api.getSettings().roleBindings?.[row.role] ?? {};
        const profileSelect = select('sbstory-route-role', {
            'aria-label': `${row.label} connection`, 'aria-describedby': describedBy, 'data-sbstory-role': row.role,
        }, [], '');
        const presetSelect = select('sbstory-route-role-preset', {
            'aria-label': `${row.label} preset`, 'aria-describedby': describedBy, 'data-sbstory-role-preset': row.role,
        }, [], '');
        let rowToken = 0;
        let request = 0;
        let names = [];
        function showPresets(loading = false) {
            presetSelect.setAttribute('aria-busy', String(loading));
            const preset = saved().presetName ?? '';
            const missing = Boolean(preset && !names.includes(preset) && !loading);
            const choices = names.map(name => [name, name]);
            setOptions(presetSelect, rolePickerOptions(translate(PRESET_DEFAULT_LABEL), choices, preset, loading ? name => name : unavailable), preset);
            presetSelect.disabled = !preset && !names.length;
            const missingProfile = profileSelect.value && !view.profiles.some(item => item.id === profileSelect.value);
            explanation.hidden = !missingProfile && !missing;
            explanation.textContent = explanation.hidden ? '' : translate('Choose a replacement or clear the unavailable value.');
        }
        async function fillPresets() {
            const ticket = ++request;
            const profileId = profileSelect.value;
            const profile = view.profiles.find(item => item.id === profileId);
            const backend = profile && api.ctx().CONNECT_API_MAP?.[profile.api]?.selected;
            names = [];
            showPresets(Boolean(backend));
            if (!backend) return;
            const found = await presetsForApi(backend);
            if (ticket !== request || rowToken !== renderToken || !presetSelect.isConnected || profileSelect.value !== profileId) return;
            if (saved().connectionProfileId !== profileId) {
                void renderPopover();
                return;
            }
            names = found;
            showPresets();
        }
        function save(presetName) {
            const next = changeBinding(api.getSettings().roleBindings, row.role, { connectionProfileId: profileSelect.value, presetName });
            api.updateSettings({ roleBindings: next });
            announceRoleChange(row.role);
            updateTrigger(view);
        }
        profileSelect.addEventListener('change', () => {
            const selected = profileSelect.value;
            save('');
            showProfiles(selected);
            void fillPresets();
        });
        presetSelect.addEventListener('change', () => {
            if (saved().connectionProfileId !== profileSelect.value) {
                void renderPopover();
                return;
            }
            save(presetSelect.value);
            showPresets();
        });
        const temperature = temperatureControl(row);
        const field = temperature.querySelector('input');
        function showProfiles(selected) {
            const choices = view.profiles.map(profile => [profile.id, profile.name]);
            setOptions(profileSelect, rolePickerOptions(translate(FOLLOW_ACTIVE_LABEL), choices, selected, unavailable), selected);
        }
        refreshRows.push(token => {
            rowToken = token;
            const current = saved();
            showProfiles(current.connectionProfileId ?? '');
            const value = current.temperature == null ? '' : String(current.temperature);
            if (field.defaultValue !== value) {
                field.defaultValue = field.value = value;
                temperature.querySelector('button').disabled = !value;
            }
            void fillPresets();
        });
        line.append(label, profileSelect, presetSelect, temperature);
        routing.append(line);
    }

    const prompts = element('section', 'sbstory-route-section');
    prompts.append(
        element('h4', 'sbstory-route-title', 'Prompt blocks'),
        element('p', 'sbstory-route-note', 'Change the instructions each role sends, or add blocks of your own.'),
        button('Edit Prompt Blocks', {
            title: 'Open Prompts & Debug to edit the prompt blocks',
            className: 'sbstory-route-prompts',
            onClick: openPromptBlocks,
        }),
    );
    popover.replaceChildren(active, routing, prompts);
    return { update(next, presets, activePreset, token) {
        view = next;
        const choices = view.profiles.map(profile => [profile.id, profile.name]);
        setOptions(activeProfile, view.selected ? choices : [['', NO_PROFILE_LABEL], ...choices], view.selected?.id ?? '');
        activeProfile.hidden = !choices.length;
        setOptions(activePresetSelect, [['', activePreset || NO_PRESETS_LABEL], ...presets.map(name => [name, name])], activePreset);
        activePresetSelect.hidden = !presets.length;
        note.textContent = view.service ? 'Used by roles set to Follow active connection. Changing it here also changes the active connection for the app.' : 'Connection Manager is off, so only the completion preset can be switched here.';
        for (const refresh of refreshRows) refresh(token);
    } };
}

function place() {
    const from = anchor ?? trigger;
    if (!popover || !from) return;
    const rect = from.getBoundingClientRect();
    placeFixed(popover, rect, { prefer: 'below', align: 'start', gap: 6, margin: 8 });
}

function close() {
    if (!popover || !isFloatOpen(popover)) return;
    renderToken++;
    hideFloat(popover);
    stopDismiss?.();
    stopDismiss = null;
    for (const node of triggers()) node.setAttribute('aria-expanded', 'false');
}

function open(from = trigger, focusRole = '') {
    if (!popover || !from) return;
    anchor = from;
    renderToken++;
    showFloat(popover);
    from.setAttribute('aria-expanded', 'true');
    void renderPopover(focusRole);
    stopDismiss?.();
    stopDismiss = onDismiss(popover, close, { anchors: triggers() });
}

/** Opens the same routing controls the header uses and focuses the requested role. */
export function openRoleRouting(role) {
    const visible = triggers().find(node => node.getClientRects().length);
    if (visible) open(visible, role);
}

function toggle(from) {
    if (popover && isFloatOpen(popover)) {
        const same = anchor === from;
        close();
        if (same) return;
    }
    if (!storyOwnsKey()) from.focus({ preventScroll: true });
    open(from);
}

/**
 * The phone header's connection button: an icon-only trigger for the same popover, at least 44px
 * square. Returns a function that removes it.
 */
export function mountPhonePresetButton(container) {
    if (!container) return () => {};
    phoneTrigger?.remove();
    const node = button('Connection', {
        title: 'Pick the connection and presets Studio roles use',
        className: 'sbstory-route-trigger sbstory-route-trigger-phone',
        attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
        onClick: () => toggle(node),
    });
    phoneTrigger = node;
    container.append(node);
    void snapshot().then(updateTrigger);
    return () => {
        if (anchor === node) close();
        node.remove();
        if (phoneTrigger === node) phoneTrigger = null;
    };
}

function reposition() {
    if (popover && isFloatOpen(popover)) place();
}

/**
 * Mounts the switch into the Studio header, plus the phone header's icon button when the Studio
 * has a slot for it. Safe to call more than once.
 */
export function mount({ onEditPromptBlocks } = {}) {
    if (onEditPromptBlocks !== undefined) setEditPromptBlocksHandler(onEditPromptBlocks);
    if (stopSlot) return;
    popover = popover ?? floatRoot('sbstory-route', { role: 'dialog', 'aria-label': 'Connection and role routing' });
    popover.addEventListener('pointerdown', (event) => {
        if (!event.target?.closest?.('select, input, textarea, option')) event.preventDefault();
    });
    popover.addEventListener('keydown', (event) => event.stopPropagation());
    listeners ??= new AbortController();
    const { signal } = listeners;
    document.addEventListener('scroll', reposition, { capture: true, passive: true, signal });
    globalThis.visualViewport?.addEventListener('resize', reposition, { signal });
    globalThis.visualViewport?.addEventListener('scroll', reposition, { signal });
    globalThis.addEventListener?.('resize', reposition, { signal });
    window.addEventListener('neconyan:story-state-changed', (event) => {
        if (event.detail?.enabled === false) close();
        else refreshRoleAvailability();
    }, { signal });
    window.addEventListener('sbstory:role-routing-changed', refreshRoleAvailability, { signal });
    if (api.RETRY_AVAILABILITY_EVENT) {
        window.addEventListener(api.RETRY_AVAILABILITY_EVENT, refreshRoleAvailability, { signal });
    }
    const context = api.ctx();
    for (const name of ['GENERATION_ENDED', 'GENERATION_STOPPED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED']) {
        const type = context?.eventTypes?.[name];
        if (!type || typeof context.eventSource?.on !== 'function') continue;
        context.eventSource.on(type, refreshRoleAvailability);
        subscriptions.push({ type, onChange: refreshRoleAvailability });
    }
    for (const name of [
        'CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_LOADED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED',
        'PRESET_CHANGED', 'PRESET_DELETED', 'PRESET_RENAMED', 'OAI_PRESET_CHANGED_AFTER', 'SETTINGS_LOADED', 'SETTINGS_UPDATED',
    ]) {
        const type = context?.eventTypes?.[name];
        if (!type || typeof context.eventSource?.on !== 'function') continue;
        const onChange = () => {
            if (name === 'SETTINGS_UPDATED' && displayedSettings === routingSettingsKey()) return;
            if (popover && isFloatOpen(popover)) void renderPopover();
            else if (triggers().length > 0) void snapshot().then(updateTrigger);
        };
        context.eventSource.on(type, onChange);
        subscriptions.push({ type, onChange });
    }
    stopSlot = registerHeaderSlot('presetSlot', {
        render: (container) => {
            trigger = button('Connection', {
                title: 'Pick the connection and presets Studio roles use',
                className: 'sbstory-route-trigger',
                attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
                onClick: (event) => toggle(event?.currentTarget ?? trigger),
            });
            container.append(trigger);
            void snapshot().then(updateTrigger);
        },
    });
    let stopPhoneButton = null;
    const stopPhoneHeader = registerHeaderSlot('phonePresetSlot', {
        render: (container) => {
            stopPhoneButton?.();
            stopPhoneButton = mountPhonePresetButton(container);
        },
    });
    stopPhoneSlot = () => {
        stopPhoneButton?.();
        stopPhoneButton = null;
        stopPhoneHeader();
    };
}

/** Removes the switch and its popover. */
export function unmount() {
    close();
    renderToken++;
    stopSlot?.();
    stopSlot = null;
    stopPhoneSlot?.();
    stopPhoneSlot = null;
    phoneTrigger?.remove();
    phoneTrigger = null;
    anchor = null;
    const source = api.ctx()?.eventSource;
    for (const { type, onChange } of subscriptions.splice(0)) {
        source?.removeListener?.(type, onChange);
    }
    listeners?.abort();
    listeners = null;
    popover?.remove();
    popover = null;
    liveMenu = null;
    trigger = null;
}
