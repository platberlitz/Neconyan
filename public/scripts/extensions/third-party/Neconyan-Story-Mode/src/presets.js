/**
 * The connection and preset switch in the Studio header, with per-role routing.
 *
 * The switch changes the app's active connection or completion preset the same way the host's own
 * selectors do (through its slash commands), so nothing here writes Connection Manager's settings.
 * Role routing is stored in Story Mode's own extension settings and read by api.getRoleBinding().
 */
import * as api from './api.js';
import { button, floatRoot, hideFloat, isFloatOpen, onDismiss, placeFixed, showFloat } from './dom.js';
import { FOLLOW_ACTIVE_LABEL, ROLE_DEFINITIONS, roleBindingSummary, withRoleBinding } from './routing.js';
import { registerHeaderSlot } from './studio.js';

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

/** The bindings after one role's selects change. An empty profile removes the role's binding. */
export function changeBinding(bindings, role, { connectionProfileId = '', presetName = '' } = {}) {
    return withRoleBinding(bindings, role, { connectionProfileId, presetName });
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
    if (context?.ConnectionManagerRequestService) return context.ConnectionManagerRequestService;
    try {
        return (await import('../../../shared.js')).ConnectionManagerRequestService ?? null;
    } catch {
        return null;
    }
}

async function supportedIds(service) {
    if (!service) return null;
    try {
        return new Set((service.getSupportedProfiles?.() ?? []).map((profile) => profile.id));
    } catch {
        return null;
    }
}

async function presetManager(apiId) {
    try {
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
let activeApi = '';
let subscriptions = [];
let renderToken = 0;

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

function setOptions(node, options, value) {
    node.replaceChildren(...options.map(([optionValue, label]) => element('option', '', label, { value: optionValue })));
    node.value = value;
}

async function snapshot() {
    const service = await requestService();
    const profiles = profileOptions(managerSettings().profiles, await supportedIds(service));
    const selectedId = managerSettings().selectedProfile ?? '';
    const selected = profiles.find((profile) => profile.id === selectedId) ?? null;
    const apiId = selected?.api || String(api.ctx()?.mainApi ?? activeApi ?? '');
    return { service: Boolean(service), profiles, selected, apiId };
}

function updateTrigger(view) {
    if (!trigger) return;
    const roles = api.getSettings().roleBindings ?? {};
    const label = switchLabel({ profileName: view.selected?.name ?? '', presetName: trigger.dataset.preset ?? '', boundRoles: Object.keys(roles).length });
    // The label keeps its own span so a long preset name trims instead of covering the title,
    // and phones show only the icon, as with the other header buttons.
    trigger.replaceChildren(element('i', 'fa-solid fa-plug', '', { 'aria-hidden': 'true' }), element('span', 'sbstory-chip-label', label));
    trigger.setAttribute('aria-label', label);
    trigger.title = view.selected ? `Active connection: ${view.selected.name}. Pick another, or route Studio roles.` : 'Pick the connection and presets Studio roles use.';
}

async function renderPopover() {
    const token = ++renderToken;
    const view = await snapshot();
    if (token !== renderToken || !popover) return;
    activeApi = view.apiId;

    const bindings = api.getSettings().roleBindings ?? {};
    const presets = view.apiId ? await presetsForApi(view.apiId) : [];
    const activePreset = view.apiId ? await activePresetName(view.apiId) : '';
    if (token !== renderToken || !popover || !trigger) return;
    trigger.dataset.preset = activePreset;
    updateTrigger(view);
    popover.replaceChildren();

    const active = element('section', 'sbstory-route-section');
    active.append(element('h4', 'sbstory-route-title', 'Active connection'));
    const note = element('p', 'sbstory-route-note', view.service ? 'Used by everything. Switching here is the same as switching in Connection Manager.' : 'Connection Manager is off, so only the completion preset can be switched here.');
    if (view.profiles.length > 0) {
        const profileSelect = select('sbstory-route-active', { 'aria-label': 'Active connection' },
            view.selected ? [[view.selected.id, view.selected.name]] : [],
            view.selected?.id ?? '');
        const choices = view.profiles.map((profile) => [profile.id, profile.name]);
        setOptions(profileSelect, view.selected ? choices : [['', NO_PROFILE_LABEL], ...choices], view.selected?.id ?? '');
        profileSelect.addEventListener('change', async () => {
            const picked = view.profiles.find((profile) => profile.id === profileSelect.value);
            if (!picked) return;
            profileSelect.disabled = true;
            await runSlash(profileCommand(picked.name));
            profileSelect.disabled = false;
            await renderPopover();
        });
        active.append(profileSelect);
    }
    if (presets.length > 0) {
        const presetSelect = select('sbstory-route-preset', { 'aria-label': 'Completion preset of the active connection' },
            [['', activePreset || NO_PRESETS_LABEL], ...presets.map((name) => [name, name])], activePreset);
        presetSelect.addEventListener('change', async () => {
            if (!presetSelect.value) return;
            presetSelect.disabled = true;
            await runSlash(presetCommand(presetSelect.value));
            presetSelect.disabled = false;
            await renderPopover();
        });
        active.append(presetSelect);
    }
    active.append(note);
    popover.append(active);

    const routing = element('section', 'sbstory-route-section');
    routing.append(element('h4', 'sbstory-route-title', 'Role routing'), element('p', 'sbstory-route-note', 'A role with its own saved connection uses it instead of the active one.'));
    const rows = routingRows(bindings, { profiles: view.profiles, presetsFor: () => [] });
    for (const row of rows) {
        const line = element('div', 'sbstory-route-row');
        const label = element('div', 'sbstory-route-label');
        label.append(element('span', 'sbstory-route-name', row.label), element('span', 'sbstory-route-hint', row.hint));
        const binding = { connectionProfileId: row.binding.connectionProfileId, presetName: row.binding.presetName };
        const profileSelect = select('sbstory-route-role', { 'aria-label': `${row.label} connection`, 'data-sbstory-role': row.role },
            [['', FOLLOW_ACTIVE_LABEL], ...view.profiles.map((profile) => [profile.id, profile.name])], binding.connectionProfileId);
        const presetSelect = select('sbstory-route-role-preset', { 'aria-label': `${row.label} preset`, 'data-sbstory-role-preset': row.role },
            [['', PRESET_DEFAULT_LABEL]], binding.presetName);
        presetSelect.disabled = !binding.connectionProfileId;
        const fillPresets = async () => {
            const profile = view.profiles.find((item) => item.id === profileSelect.value);
            const names = profile ? await presetsForApi(profile.api) : [];
            if (token !== renderToken || !presetSelect.isConnected) return;
            setOptions(presetSelect, [['', PRESET_DEFAULT_LABEL], ...names.map((name) => [name, name])], binding.presetName);
            presetSelect.disabled = !profile || names.length === 0;
        };
        void fillPresets();
        const save = () => {
            const next = changeBinding(api.getSettings().roleBindings ?? {}, row.role, {
                connectionProfileId: profileSelect.value, presetName: presetSelect.value,
            });
            api.updateSettings({ roleBindings: next });
            updateTrigger(view);
        };
        profileSelect.addEventListener('change', () => {
            presetSelect.value = '';
            presetSelect.disabled = true;
            void fillPresets();
            save();
        });
        presetSelect.addEventListener('change', save);
        line.append(label, profileSelect, presetSelect);
        routing.append(line);
    }
    popover.append(routing);
    if (isFloatOpen(popover)) place();
}

function place() {
    if (!popover || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    placeFixed(popover, rect, { prefer: 'below', align: 'start', gap: 6, margin: 8 });
}

function close() {
    if (!popover || !isFloatOpen(popover)) return;
    hideFloat(popover);
    stopDismiss?.();
    stopDismiss = null;
    trigger?.setAttribute('aria-expanded', 'false');
}

function open() {
    renderToken++;
    showFloat(popover);
    trigger.setAttribute('aria-expanded', 'true');
    void renderPopover().then(place);
    stopDismiss?.();
    stopDismiss = onDismiss(popover, close, { anchors: [trigger] });
}

function reposition() {
    if (popover && isFloatOpen(popover)) place();
}

/** Mounts the switch into the Studio header. Safe to call more than once. */
export function mount() {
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
    const context = api.ctx();
    for (const name of ['CONNECTION_PROFILE_LOADED', 'CONNECTION_PROFILE_UPDATED', 'PRESET_CHANGED', 'OAI_PRESET_CHANGED_AFTER']) {
        const type = context?.eventTypes?.[name];
        if (!type || typeof context.eventSource?.on !== 'function') continue;
        const onChange = () => {
            if (popover && isFloatOpen(popover)) void renderPopover().then(place);
            else if (trigger) void snapshot().then(updateTrigger);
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
                onClick: () => (isFloatOpen(popover) ? close() : open()),
            });
            container.append(trigger);
            void snapshot().then(updateTrigger);
        },
    });
}

/** Removes the switch and its popover. */
export function unmount() {
    close();
    renderToken++;
    stopSlot?.();
    stopSlot = null;
    const source = api.ctx()?.eventSource;
    for (const { type, onChange } of subscriptions.splice(0)) {
        source?.removeListener?.(type, onChange);
    }
    listeners?.abort();
    listeners = null;
    popover?.remove();
    popover = null;
    trigger = null;
}
