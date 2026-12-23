import { getPlotCompassScopeKey, movePlotCompassCharacter, movePlotCompassChat } from './companion-shared.js';

// Controls can stay on screen after the chat behind them changes: a redraw waits while the reader
// scrolls, and an automatic chat name can arrive while the agent editor is open. So the controls carry
// the card, group and chat they were drawn for, and a save uses that rather than whatever is open now.
const renames = [];

/** Chat renames name a chatId; character renames leave it out and cover every chat of that card. */
export function recordPlotCompassRename(from = {}, to = {}) {
    const rename = { from, to, moved: false };
    renames.push(rename);
    return rename;
}

export function movePlotCompassRename(settings, { from, to }) {
    return from.chatId ? movePlotCompassChat(settings, from, to) : movePlotCompassCharacter(settings, from.avatar, to.avatar);
}

export function getPendingPlotCompassRenames() {
    return renames.filter(rename => !rename.moved);
}

/** A save under the new name goes in after the move, which would otherwise put the older value back. */
export function applyPendingPlotCompassRenames(settings = {}) {
    return getPendingPlotCompassRenames().reduce(movePlotCompassRename, settings);
}

export function stampPlotCompassIdentity({ groupId = '', avatar = '', chatId = '' } = {}) {
    return JSON.stringify({ groupId: String(groupId), avatar: String(avatar), chatId: String(chatId), seen: renames.length });
}

/** Where the stamped card, group and chat are now, following renames made since the stamp. */
export function resolvePlotCompassStamp(stamp) {
    let parsed;
    try {
        parsed = JSON.parse(stamp);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;
    let { groupId = '', avatar = '', chatId = '' } = parsed;
    for (const { from, to } of renames.slice(parsed.seen)) {
        if (from.groupId ? from.groupId !== groupId : groupId || from.avatar !== avatar) continue;
        if (from.chatId) {
            if (from.chatId === chatId) chatId = to.chatId;
        } else {
            avatar = to.avatar;
        }
    }
    return { groupId, avatar, chatId };
}

export function getPlotCompassStamp(element) {
    const composer = element?.closest?.('[data-plot-identity]') ?? element?.querySelector?.('[data-plot-identity]');
    return composer?.dataset?.plotIdentity ?? '';
}

/** An editor left open after its save keeps counting a saved field as edited, so changing it back is saved too. */
export function isPlotCompassControlEdited(control) {
    const value = /-(?:enabled|auto-rewrite)$/.test(control.dataset.role) ? control.checked : control.value;
    return control.dataset.plotEdited === 'true' || String(value) !== control.dataset.plotSavedValue;
}

export function keepPlotCompassControlsEdited(element) {
    for (const control of element?.querySelectorAll('[data-plot-saved-value]') ?? []) {
        if (isPlotCompassControlEdited(control)) control.dataset.plotEdited = 'true';
    }
}

export function isSamePlotCompassIdentity(left, right) {
    return ['groupId', 'avatar', 'chatId'].every(field => String(left?.[field] ?? '') === String(right?.[field] ?? ''));
}

export function getPlotCompassControlScopeKey(control) {
    const scope = control?.dataset?.plotScope;
    const identity = scope && resolvePlotCompassStamp(getPlotCompassStamp(control));
    return identity ? getPlotCompassScopeKey(scope, identity) : '';
}
