/**
 * Which connection a story may use, and what the writer agreed to. A consent names one role, the
 * saved connection it stands in for (or null when the role has none) and the exact connection used
 * instead. It lives in the story's own metadata and never covers another story, role or model.
 */
import { ROLE_BEATS, ROLE_CONTINUATION, ROLE_DEFINITIONS } from './routing.js';

/** A blank story's agreement to the active connection, for every role without a connection of its own. */
export const ANY_ROLE = 'any';
const MAX_CONSENTS = 40;

const text = (value) => (typeof value === 'string' ? value.trim().slice(0, 300) : '');

function cleanUse(value) {
    const use = { profile: text(value?.profile), provider: text(value?.provider), model: text(value?.model) };
    return use.provider || use.model ? use : null;
}

export function normalizeConsents(raw) {
    const out = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
        const use = cleanUse(entry?.use);
        const role = text(entry?.role);
        if (!use || !(role === ANY_ROLE || ROLE_DEFINITIONS.some(item => item.id === role))) continue;
        out.push({ role, saved: text(entry.saved) || null, use, at: Number(entry.at) || 0 });
    }
    return out.slice(-MAX_CONSENTS);
}

export function sameUse(a, b) {
    return Boolean(a && b) && a.profile === b.profile && a.provider === b.provider && a.model === b.model;
}

function consentKey({ role, saved = null }) {
    return saved ? [role, saved] : [ANY_ROLE, null];
}

/** The consent for exactly this role, saved connection and active connection, or null. */
export function findConsent(raw, { role, saved = null, use }) {
    const [wantedRole, wantedSaved] = consentKey({ role, saved });
    return normalizeConsents(raw).find(entry => entry.role === wantedRole && entry.saved === wantedSaved && sameUse(entry.use, use)) ?? null;
}

export function withConsent(raw, { role, saved = null, use, at = Date.now() }) {
    const [wantedRole, wantedSaved] = consentKey({ role, saved });
    const rest = normalizeConsents(raw).filter(entry => !(entry.role === wantedRole && entry.saved === wantedSaved && sameUse(entry.use, use)));
    return normalizeConsents([...rest, { role: wantedRole, saved: wantedSaved, use, at }]);
}

export function withoutConsent(raw, { role, saved = null, use }) {
    return normalizeConsents(raw).filter(entry => !(entry.role === role && entry.saved === saved && sameUse(entry.use, use)));
}

function profileOf(context, id) {
    const profiles = context?.extensionSettings?.connectionManager?.profiles;
    return (id && Array.isArray(profiles) ? profiles.find(profile => profile?.id === id) : null) ?? null;
}

/** The connection the app is using now: `{ profile, provider, model }`, or null with no model connected. */
export function activeConnection(context) {
    const status = text(context?.onlineStatus);
    if (!status || status === 'no_connection') return null;
    const api = text(context.mainApi);
    const profile = profileOf(context, context.extensionSettings?.connectionManager?.selectedProfile)?.id ?? '';
    if (api === 'openai') {
        return cleanUse({ profile, provider: context.chatCompletionSettings?.chat_completion_source || api, model: context.getChatCompletionModel?.() });
    }
    const provider = api === 'textgenerationwebui' ? context.textCompletionSettings?.type || api : api;
    return cleanUse({ profile, provider, model: status });
}

/** 'Name (provider, model)' for a connection, or 'provider, model' when it has no saved name. */
export function describeUse(context, use) {
    const name = text(profileOf(context, use?.profile)?.name);
    const detail = [text(use?.provider), text(use?.model)].filter(Boolean).join(', ');
    return name ? `${name} (${detail})` : detail;
}

/** The short name that fits on a button. */
export function shortUse(context, use) {
    return text(profileOf(context, use?.profile)?.name) || text(use?.model) || text(use?.provider);
}

export function describeSaved(context, id) {
    const profile = profileOf(context, id);
    if (!profile) return 'a saved connection that no longer exists';
    const detail = [text(profile.api), text(profile.model)].filter(Boolean).join(', ');
    return detail ? `${text(profile.name)} (${detail})` : text(profile.name);
}

export function roleLabel(role) {
    return ROLE_DEFINITIONS.find(item => item.id === role)?.label ?? 'Every writing tool';
}

/** What the notice says, in one place so the popup and the tests agree. */
export function consentQuestion(context, { role, saved = null, use, blank = false }) {
    const using = describeUse(context, use);
    if (!saved) {
        return `Use ${using} for this story? When you ask for a passage or a suggestion, the story text it needs is sent there. Nothing is sent until you agree.`;
    }
    const writing = role === ROLE_CONTINUATION || role === ROLE_BEATS;
    const which = role === ROLE_CONTINUATION ? 'This story\'s writing connection' : `The saved connection for ${roleLabel(role)}`;
    const why = blank && writing && profileOf(context, saved) ? 'can\'t be used in a blank story yet' : 'can\'t be used right now';
    return `${which}, ${describeSaved(context, saved)}, ${why}. Use ${using} instead?`;
}

/** Asks once, naming both connections. Resolves to true only when the writer pressed the agree button. */
export async function askConsent(context, request) {
    if (typeof context?.callGenericPopup !== 'function') return false;
    const body = document.createElement('p');
    body.className = 'sbstory-consent';
    body.setAttribute('data-i18n-ignore', 'true');
    body.textContent = consentQuestion(context, request);
    const result = await context.callGenericPopup(body, context.POPUP_TYPE?.CONFIRM ?? 2, '', {
        okButton: `Use ${shortUse(context, request.use)} for this story`,
        cancelButton: 'Cancel',
        // Enter must not agree by accident: the writer may still be typing.
        defaultResult: context.POPUP_RESULT?.NEGATIVE ?? 0,
    });
    return result === (context.POPUP_RESULT?.AFFIRMATIVE ?? 1) || result === true;
}
