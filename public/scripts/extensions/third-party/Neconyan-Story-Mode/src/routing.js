/**
 * Per-role connection routing for the Story Studio. Pure helpers: no host, no DOM.
 *
 * A role binding names an optional saved Connection Manager profile and, with it,
 * an optional completion preset. Nothing here changes the active connection.
 */

export const ROLE_CONTINUATION = 'continuation';
export const ROLE_SELECTION = 'selection';
export const ROLE_BEATS = 'beats';
export const ROLE_WORKSHOP = 'workshop';

export const ROLE_DEFINITIONS = Object.freeze([
    Object.freeze({ id: ROLE_CONTINUATION, label: 'Prose Continuation', hint: 'Continue and Retry' }),
    Object.freeze({ id: ROLE_SELECTION, label: 'Selection Tools', hint: 'Rewrites of a selected passage' }),
    Object.freeze({ id: ROLE_BEATS, label: 'Scene Beats', hint: 'Drafting a scene beat' }),
    Object.freeze({ id: ROLE_WORKSHOP, label: 'Workshop Brainstorming', hint: 'Workshop requests' }),
]);

export const ROLE_IDS = Object.freeze(ROLE_DEFINITIONS.map((role) => role.id));

/** Shown for a role with no binding of its own. */
export const FOLLOW_ACTIVE_LABEL = 'Follow active connection';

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

/** `{ connectionProfileId, presetName? }` for a bound role, `{}` when it follows the active connection. */
export function normalizeRoleBinding(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const connectionProfileId = normalizeConnectionProfileId(source.connectionProfileId);
    if (!connectionProfileId) {
        // A preset only means something beside the connection it belongs to.
        return {};
    }
    const presetName = normalizePresetName(source.presetName);
    return presetName ? { connectionProfileId, presetName } : { connectionProfileId };
}

export function isRoleBound(binding) {
    return Boolean(normalizeRoleBinding(binding).connectionProfileId);
}

/** Every known role, unknown roles dropped, empty bindings omitted. */
export function normalizeRoleBindings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const id of ROLE_IDS) {
        const binding = normalizeRoleBinding(source[id]);
        if (binding.connectionProfileId) {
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
    if (next.connectionProfileId) {
        out[role] = next;
    } else {
        delete out[role];
    }
    return out;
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
 * What a request carries for a role: the saved profile, its optional preset, and the
 * role it runs for. `{}` when the role follows the active connection.
 */
export function resolveRoleRoute(settings, role) {
    const binding = roleBindingFrom(settings, role);
    if (!binding.connectionProfileId) {
        return {};
    }
    return { ...binding, connectionRole: role };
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
    if (!bound.connectionProfileId) {
        return { bound: false, label: FOLLOW_ACTIVE_LABEL, profileName: '', presetName: '', connectionProfileId: '', title: '' };
    }
    const profile = profileName || bound.connectionProfileId;
    return {
        bound: true,
        label: bound.presetName ? `${profile} · ${bound.presetName}` : profile,
        profileName: profile,
        presetName: bound.presetName ? (presetName || bound.presetName) : '',
        connectionProfileId: bound.connectionProfileId,
        title: bound.presetName ? `${profile} with the ${bound.presetName} preset` : profile,
    };
}
