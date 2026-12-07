/**
 * Per-role connection routing for the Story Studio. Pure helpers: no host, no DOM.
 *
 * A role binding names an optional saved Connection Manager profile and, with it,
 * an optional completion preset. A binding can also carry a temperature for that
 * role's requests only: it rides on the request and never changes a saved preset.
 * Nothing here changes the active connection.
 */

export const ROLE_CONTINUATION = 'continuation';
export const ROLE_SELECTION = 'selection';
export const ROLE_BEATS = 'beats';
export const ROLE_PREWRITER = 'prewriter';
export const ROLE_LIBRARIAN = 'librarian';
export const ROLE_WORKSHOP = 'workshop';

export const ROLE_DEFINITIONS = Object.freeze([
    Object.freeze({ id: ROLE_CONTINUATION, label: 'Prose Continuation', hint: 'Continue and Retry' }),
    Object.freeze({ id: ROLE_SELECTION, label: 'Selection Tools', hint: 'Rewrites of a selected passage' }),
    Object.freeze({ id: ROLE_BEATS, label: 'Scene Beats', hint: 'Drafting a scene beat' }),
    Object.freeze({ id: ROLE_PREWRITER, label: 'Prewriter', hint: 'Briefs, questions and suggested directions' }),
    Object.freeze({ id: ROLE_LIBRARIAN, label: 'Librarian', hint: 'Chapter summaries and compaction' }),
    Object.freeze({ id: ROLE_WORKSHOP, label: 'Workshop Brainstorming', hint: 'Workshop requests' }),
]);

export const ROLE_IDS = Object.freeze(ROLE_DEFINITIONS.map((role) => role.id));

/** Workshop assistants that can each use their own saved connection. */
export const WORKSHOP_ASSISTANTS = Object.freeze(['miso', 'taro', 'nori']);

/** Shown for a role with no binding of its own. */
export const FOLLOW_ACTIVE_LABEL = 'Follow active connection';

export const MIN_TEMPERATURE = 0;
export const MAX_TEMPERATURE = 2;

/** Same shape as the server's saved-connection id rule, so a bad id never leaves the page. */
const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const MAX_PRESET_NAME = 200;

export function normalizeConnectionProfileId(value) {
    const text = String(value ?? '').trim();
    return CONNECTION_ID.test(text) ? text : '';
}

export function normalizePresetName(value) {
    return String(value ?? '').trim().slice(0, MAX_PRESET_NAME);
}

/** A finite temperature in [0, 2], or null when the role inherits the preset's own value. */
export function normalizeTemperature(value) {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    const number = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(number) || number < MIN_TEMPERATURE || number > MAX_TEMPERATURE) {
        return null;
    }
    return Math.round(number * 100) / 100;
}

/**
 * `{ connectionProfileId, presetName?, temperature? }` for a bound role, `{ temperature }` for a role that
 * follows the active connection with its own temperature, `{}` when it follows the active connection as is.
 */
export function normalizeRoleBinding(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const connectionProfileId = normalizeConnectionProfileId(source.connectionProfileId);
    const temperature = normalizeTemperature(source.temperature);
    const out = {};
    if (connectionProfileId) {
        out.connectionProfileId = connectionProfileId;
        // A preset only means something beside the connection it belongs to.
        const presetName = normalizePresetName(source.presetName);
        if (presetName) out.presetName = presetName;
    }
    if (temperature !== null) out.temperature = temperature;
    return out;
}

export function isRoleBound(binding) {
    return Boolean(normalizeRoleBinding(binding).connectionProfileId);
}

function hasSettings(binding) {
    return Boolean(binding.connectionProfileId) || binding.temperature !== undefined;
}

/** Every known role, unknown roles dropped, empty bindings omitted. */
export function normalizeRoleBindings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const id of ROLE_IDS) {
        const binding = normalizeRoleBinding(source[id]);
        if (hasSettings(binding)) {
            out[id] = binding;
        }
    }
    return out;
}

/** A copy of `bindings` with one role set to `binding` (or removed when `binding` is empty). */
export function withRoleBinding(bindings, role, binding) {
    const out = normalizeRoleBindings(bindings);
    if (!ROLE_IDS.includes(role)) {
        return out;
    }
    const next = normalizeRoleBinding(binding);
    if (hasSettings(next)) {
        out[role] = next;
    } else {
        delete out[role];
    }
    return out;
}

/** A copy of `bindings` with one role's temperature set, or cleared with null so the role inherits again. */
export function withRoleTemperature(bindings, role, temperature) {
    const rest = { ...normalizeRoleBindings(bindings)[role] };
    delete rest.temperature;
    const value = normalizeTemperature(temperature);
    return withRoleBinding(bindings, role, value === null ? rest : { ...rest, temperature: value });
}

/**
 * A role's own binding from normalised Story Mode settings (or a `roleBindings` object).
 * `{}` when the role follows the active connection.
 */
export function roleBindingFrom(settings, role) {
    const table = settings?.roleBindings && typeof settings.roleBindings === 'object' ? settings.roleBindings : settings;
    if (!table || typeof table !== 'object' || !ROLE_IDS.includes(role)) {
        return {};
    }
    return normalizeRoleBinding(table[role]);
}

/**
 * What a request carries for a role: the saved profile, its optional preset, the role it
 * runs for and, when set, the role's temperature. `{}` when the role follows the active
 * connection as is; `{ temperature }` when it follows it with its own temperature.
 */
export function resolveRoleRoute(settings, role) {
    const binding = roleBindingFrom(settings, role);
    if (!binding.connectionProfileId) {
        return binding.temperature !== undefined ? { temperature: binding.temperature } : {};
    }
    return { ...binding, connectionRole: role };
}

/** The role's temperature, or null when it inherits the preset's own value. */
export function roleTemperature(settings, role) {
    return roleBindingFrom(settings, role).temperature ?? null;
}

/** `{ miso?, taro?, nori? }`, each a role binding with its own saved connection. */
export function normalizeWorkshopAssistantProfiles(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const id of WORKSHOP_ASSISTANTS) {
        const saved = source[id];
        const binding = normalizeRoleBinding(typeof saved === 'string' ? { connectionProfileId: saved } : saved);
        if (hasSettings(binding)) {
            out[id] = binding;
        }
    }
    return out;
}

/**
 * The route for one Workshop assistant: its own saved connection, else the Workshop
 * Brainstorming role, else the active connection (`{}`).
 */
export function resolveWorkshopRoute(settings, assistant) {
    const own = WORKSHOP_ASSISTANTS.includes(assistant)
        ? normalizeRoleBinding(normalizeWorkshopAssistantProfiles(settings?.workshopAssistantProfiles)[assistant])
        : {};
    if (own.connectionProfileId) {
        return { ...own, connectionRole: ROLE_WORKSHOP };
    }
    const role = resolveRoleRoute(settings, ROLE_WORKSHOP);
    if (own.temperature !== undefined) {
        return { ...role, temperature: own.temperature };
    }
    return role;
}

/** `name` when it is one of the offered presets, otherwise ''. */
export function pickPresetName(offered, name) {
    const wanted = normalizePresetName(name);
    if (!wanted || !Array.isArray(offered)) {
        return '';
    }
    return offered.some((preset) => preset === wanted) ? wanted : '';
}

/** Reads `label` (profile or preset name) and a fallback off a binding for display. */
export function roleBindingSummary(binding, { profileName = '', presetName = '' } = {}) {
    const bound = normalizeRoleBinding(binding);
    const temperature = bound.temperature ?? null;
    if (!bound.connectionProfileId) {
        return { bound: false, label: FOLLOW_ACTIVE_LABEL, profileName: '', presetName: '', connectionProfileId: '', title: '', temperature };
    }
    const profile = profileName || bound.connectionProfileId;
    return {
        bound: true,
        label: bound.presetName ? `${profile} · ${bound.presetName}` : profile,
        profileName: profile,
        presetName: bound.presetName ? (presetName || bound.presetName) : '',
        connectionProfileId: bound.connectionProfileId,
        title: bound.presetName ? `${profile} with the ${bound.presetName} preset` : profile,
        temperature,
    };
}

/** Validate the captured settings against the live host immediately before dispatch. */
export function assertRoleRoute(context, route) {
    if (!route.connectionProfileId) {
        if (route.temperature != null && context.generationTakesRequestTemperature === false) {
            throw new Error('Choose a connection that supports a request temperature or clear the role temperature.');
        }
        return;
    }
    const settings = context.extensionSettings;
    if (settings?.disabledExtensions?.includes('connection-manager')) {
        throw new Error('Enable Connection Manager or choose Follow active in Role routing.');
    }
    const profile = settings?.connectionManager?.profiles?.find(item => item.id === route.connectionProfileId);
    if (!profile) throw new Error('The saved connection no longer exists. Pick another in Role Routing.');
    const presetName = route.presetName || profile.preset;
    const api = context.CONNECT_API_MAP?.[profile.api]?.selected;
    const manager = presetName && api ? context.getPresetManager?.(api) : null;
    const preset = manager?.getCompletionPresetByName?.(presetName);
    if (presetName && (!manager?.getAllPresets?.().includes(presetName) || (manager.getCompletionPresetByName && !preset))) {
        throw new Error('The saved preset is unavailable. Pick another in Role routing.');
    }
    const instruct = profile.mode === 'tc' && profile.instruct
        ? context.getPresetManager?.('instruct')?.getCompletionPresetByName?.(profile.instruct) : null;
    if (profile.mode === 'tc' && profile.instruct && !instruct) throw new Error('The saved instruct preset is unavailable. Pick another in Role routing.');
    return [profile, preset, instruct];
}

/** Pin the effective saved destination, sampler and instruct settings for one request. */
export function captureRoleRoute(getContext, route, checkSource) {
    function signature() {
        checkSource?.();
        return JSON.stringify(assertRoleRoute(getContext(), route));
    }
    const captured = signature();
    return () => {
        if (signature() !== captured) throw new Error('The saved connection or preset changed. Review Role routing and retry.');
    };
}
