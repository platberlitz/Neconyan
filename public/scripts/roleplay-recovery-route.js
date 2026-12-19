import { t } from './i18n.js';

// Kept free of script.js so error toasts anywhere can offer the review without an import cycle.
export const ROLEPLAY_REVIEW_EVENT = 'neconyan:roleplay-recovery-review';
const CARD_WAIT_MS = 4000;
let pendingReview = null;

/** The open chat as the review endpoint names it, or null when none is open. */
export function currentRoleplayFocus() {
    const context = globalThis.SillyTavern?.getContext?.();
    const chat = String(context?.chatId ?? '').replace(/\.jsonl$/, '');
    if (!chat) return null;
    if (context.groupId) return { chat: { group: true, chat }, groupId: String(context.groupId) };
    const avatar = context.characters?.[context.characterId]?.avatar;
    return typeof avatar === 'string' && avatar ? { chat: { group: false, avatar, chat } } : null;
}

/** Turns a chat locator from a failed load or save into a review focus. */
export function roleplayFocusFromLocator(locator) {
    if (!locator?.chat) return currentRoleplayFocus();
    const chat = String(locator.chat).replace(/\.jsonl$/, '');
    if (locator.group) {
        const groupId = locator.groupId ?? globalThis.SillyTavern?.getContext?.()?.groupId;
        return groupId ? { chat: { group: true, chat }, groupId: String(groupId) } : null;
    }
    return locator.avatar ? { chat: { group: false, avatar: String(locator.avatar), chat } } : null;
}

/** The card takes the request when it mounts or when it hears the event, whichever comes first. */
export function takePendingRoleplayReview() {
    const request = pendingReview;
    pendingReview = null;
    return request;
}

async function waitForCard() {
    const started = performance.now();
    while (performance.now() - started < CARD_WAIT_MS) {
        const card = document.getElementById('sb-roleplay-recovery');
        if (card) return card;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return null;
}

/** Opens Settings → Account & data → Import & Restore at the repair card and starts a review of the given chat. */
export async function openRoleplayRecoveryReview(focus = currentRoleplayFocus()) {
    pendingReview = { focus: focus ?? null };
    const shell = globalThis.NeconyanShell;
    const section = document.getElementById('SillyTavernImportSection');
    if (section) shell?.revealSettingsElement?.(section);
    else shell?.openTab?.('right', 'settings');
    const card = await waitForCard();
    if (!card) return false;
    shell?.revealSettingsElement?.(card);
    document.dispatchEvent(new CustomEvent(ROLEPLAY_REVIEW_EVENT));
    return true;
}

/**
 * Shows a recovery error toast that stays until dismissed and carries a button into the review.
 * The message keeps the written route, so the toast still helps where the button cannot open Settings.
 */
export function showRoleplayRecoveryToast(message, title = '', focus = currentRoleplayFocus()) {
    const toastr = globalThis.toastr;
    if (!toastr?.error) return null;
    const toast = toastr.error(message, title || undefined, {
        escapeHtml: true, timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, closeButton: true,
    });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button menu_button_primary neconyan-roleplay-review-action';
    button.textContent = t`Review changed files`;
    button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        toastr.clear?.(toast, { force: true });
        void openRoleplayRecoveryReview(focus);
    });
    toast?.find?.('.toast-message').append(button);
    return toast;
}

const RECOVERY_CODES = new Set(['ROLEPLAY_SOURCE_CHANGED', 'ROLEPLAY_FOREIGN_SOURCE', 'ROLEPLAY_RECOVERY_REQUIRED']);

/** A chat that failed to open: recovery errors get the review toast and return true; the caller shows anything else as before. */
export function offerRoleplayRecovery(message, error, focus = currentRoleplayFocus()) {
    if (!RECOVERY_CODES.has(error?.code)) return false;
    return Boolean(showRoleplayRecoveryToast(message, '', focus));
}
