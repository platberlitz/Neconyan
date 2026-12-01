// The sound effect pop plays once, on a reply that has just arrived. Messages
// drawn again (opening a chat, swiping back to an older reply, a redraw) stay
// still, because style.css only animates sound effects inside a marked message.
export const SOUND_EFFECT_POP_ATTRIBUTE = 'data-dc-sfx-pop';
const POP_ANIMATION = 'dc-sfx-pop';
const POP_SWEEP_MS = 1000;

function prefersReducedMotion(doc) {
    if (doc.body?.classList?.contains('reduced-motion')) return true;
    return doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

function hasRunningPop(message) {
    const animations = typeof message.getAnimations === 'function' ? message.getAnimations({ subtree: true }) : [];
    return animations.some(animation => animation.animationName === POP_ANIMATION && animation.playState !== 'finished');
}

// Called with the host's CHARACTER_MESSAGE_RENDERED arguments. A greeting is
// drawn as a chat opens, so it does not count as a new reply.
export function markFreshSoundEffects(messageId, type, doc = globalThis.document) {
    if (!doc?.querySelectorAll) return false;
    for (const marked of doc.querySelectorAll(`#chat .mes[${SOUND_EFFECT_POP_ATTRIBUTE}]`)) {
        marked.removeAttribute(SOUND_EFFECT_POP_ATTRIBUTE);
    }
    const index = Number(messageId);
    if (type === 'first_message' || !Number.isInteger(index) || prefersReducedMotion(doc)) return false;
    const message = doc.querySelector(`#chat .mes[mesid="${index}"]`);
    // A hidden chat would hold the pop until it is shown again, long after the reply arrived.
    if (!message?.querySelector('.custom-dc-sfx') || !message.getClientRects().length) return false;
    // The mark remembers which swipe arrived, as swiping redraws the same element.
    const mark = message.getAttribute('swipeid') ?? '';
    message.setAttribute(SOUND_EFFECT_POP_ATTRIBUTE, mark);
    globalThis.setTimeout?.(() => sweepMarker(message, mark), POP_SWEEP_MS);
    return true;
}

// animationend can arrive late when the page stops painting for a moment (seen
// in WebKit), so a timer also takes the mark off once nothing is popping.
function sweepMarker(message, mark) {
    if (message.isConnected === false || message.getAttribute(SOUND_EFFECT_POP_ATTRIBUTE) !== mark) return;
    if (hasRunningPop(message)) {
        globalThis.setTimeout(() => sweepMarker(message, mark), POP_SWEEP_MS);
        return;
    }
    message.removeAttribute(SOUND_EFFECT_POP_ATTRIBUTE);
}

// Swiping back to an older reply while the new one is still popping redraws the
// marked message. The pop starts at rest, so stopping it here shows nothing.
export function handleSoundEffectPopStart(event) {
    if (event?.animationName !== POP_ANIMATION) return;
    const message = event.target?.closest?.(`.mes[${SOUND_EFFECT_POP_ATTRIBUTE}]`);
    if (message && message.getAttribute(SOUND_EFFECT_POP_ATTRIBUTE) !== (message.getAttribute('swipeid') ?? '')) {
        message.removeAttribute(SOUND_EFFECT_POP_ATTRIBUTE);
    }
}

// Takes the marker off once the pop has played, so a later redraw of the same
// message stays still.
export function handleSoundEffectPopEnd(event) {
    if (event?.animationName !== POP_ANIMATION) return;
    const message = event.target?.closest?.(`.mes[${SOUND_EFFECT_POP_ATTRIBUTE}]`);
    if (message && !hasRunningPop(message)) message.removeAttribute(SOUND_EFFECT_POP_ATTRIBUTE);
}

let cleanupInstalled = false;

export function installSoundEffectPopCleanup(doc = globalThis.document) {
    if (cleanupInstalled || !doc?.addEventListener) return;
    cleanupInstalled = true;
    doc.addEventListener('animationstart', handleSoundEffectPopStart, true);
    doc.addEventListener('animationend', handleSoundEffectPopEnd, true);
    doc.addEventListener('animationcancel', handleSoundEffectPopEnd, true);
}
