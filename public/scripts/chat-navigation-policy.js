// Shared URL policy. Only these three parameters belong to chat navigation.
export const CHAT_NAVIGATION_KEYS = Object.freeze(['chat', 'mode', 'view']);
export const CHAT_LINK_MODES = Object.freeze(['roleplay', 'conversation', 'story']);
export const CHAT_LINK_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function parseChatNavigation(input) {
    const url = input instanceof URL ? input : new URL(input, 'https://localhost/');
    const values = Object.fromEntries(CHAT_NAVIGATION_KEYS.map(key => [key, url.searchParams.getAll(key)]));
    if (!CHAT_NAVIGATION_KEYS.some(key => values[key].length)) return { kind: 'root' };
    if (CHAT_NAVIGATION_KEYS.some(key => values[key].length > 1)) return { kind: 'invalid' };
    if (values.view.length) {
        return values.view[0] === 'home' && !values.chat.length && !values.mode.length ? { kind: 'home' } : { kind: 'invalid' };
    }
    const id = values.chat[0];
    const mode = values.mode[0];
    return typeof id === 'string' && CHAT_LINK_ID.test(id) && CHAT_LINK_MODES.includes(mode)
        ? { kind: 'chat', id, mode } : { kind: 'invalid' };
}

export function chatNavigationUrl(input, destination, { minimal = false } = {}) {
    const url = new URL(input);
    if (minimal) { url.search = ''; url.hash = ''; } else {
        for (const key of CHAT_NAVIGATION_KEYS) url.searchParams.delete(key);
    }
    if (destination?.kind === 'home') url.searchParams.set('view', 'home');
    if (destination?.kind === 'chat') {
        if (typeof destination.id !== 'string' || !CHAT_LINK_ID.test(destination.id) || !CHAT_LINK_MODES.includes(destination.mode)) throw new TypeError('Invalid chat destination.');
        url.searchParams.set('chat', destination.id);
        url.searchParams.set('mode', destination.mode);
    }
    return url;
}

export function sameChatDestination(a, b) {
    return a?.kind === b?.kind && (a?.kind !== 'chat' || (a.id === b.id && a.mode === b.mode));
}

/**
 * True when the foreground already shows exactly the resolved saved chat, so
 * restoring the page from the back/forward cache can keep it as it is.
 * @param {object} captured What the page shows (no `kind` for an open chat).
 * @param {object} resolved The server's resolution of the requested destination.
 * @returns {boolean}
 */
export function isOpenChatDestination(captured, resolved) {
    if (!captured || captured.kind || !resolved || !CHAT_LINK_MODES.includes(resolved.mode) || captured.mode !== resolved.mode) return false;
    const knownId = captured.sourceId || captured.expectedBranch?.navigationId;
    if (knownId && knownId !== resolved.id) return false;
    if (resolved.target) {
        return Boolean(captured.target) && ['avatar', 'groupId', 'personaId', 'branchId']
            .every(key => String(captured.target[key] ?? '') === String(resolved.target[key] ?? ''));
    }
    const open = captured.locator;
    const saved = resolved.locator;
    if (!open || !saved || Boolean(open.group) !== Boolean(saved.group) || String(open.chat) !== String(saved.chat)) return false;
    return saved.group ? String(captured.groupId ?? '') === String(resolved.groupId ?? '') && Boolean(resolved.groupId)
        : open.avatar === saved.avatar;
}

export function chatHistoryAction({ current, next, linksEnabled, reason = 'foreground' }) {
    if (sameChatDestination(current, next)) return 'none';
    if (reason !== 'foreground') return 'replace';
    return linksEnabled ? 'push' : 'replace';
}
