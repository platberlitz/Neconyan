/**
 * Help buttons for the lines under 'What the chat model sees'.
 *
 * One helper builds the button and its tooltip and binds the behaviour for every surface that
 * shows those lines (the companion card, the companion panel, Quick settings and the editor), so
 * a phone tap, a mouse hover and a keyboard focus all get the same explanation.
 *
 * The tooltip stays in the DOM next to its button (it is never moved to document.body) and is
 * painted in the browser's top layer, so a drawer's overflow or stacking order cannot clip or
 * hide it. Browsers without the Popover API fall back to a tooltip positioned on the button.
 */
import { translate } from '../../../i18n.js';
import { isDiceRollerAgent } from './companion-shared.js';

const BUTTON_SELECTOR = '.ica--prompt-help-btn';
const TIP_SELECTOR = '.ica--prompt-help-tip';
/** The scrolling text inside a tooltip; the tooltip box itself never clips, so its arrow stays whole. */
const TIP_BODY_SELECTOR = '.ica--prompt-help-tip-body';
const WRAP_SELECTOR = '.ica--prompt-help';
const VIEWPORT_MARGIN = 12;
const GAP = 8;

/** The one open tooltip: `{ wrap, btn, tip, pinned }`. */
let open = null;
let globalBound = false;
let frame = 0;
const boundRoots = new WeakSet();

function escapeHelp(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sentences(...parts) {
    return parts.filter(Boolean).join(' ');
}

/** What still works for an excluded companion. Dice Roller has no notes of its own to keep. */
export function getPromptExclusionFollowUp(agent) {
    return isDiceRollerAgent(agent) ? translate('You can still roll and see the results.')
        : translate('This companion can still run, remember its notes and show them where you chose.');
}

/**
 * The explanation for one line, keyed by the setting it describes.
 * @param {'exclude'|'paused'|'history'|'historyCount'|'all'|'feedback'|'feedbackDepth'|'placement'|'insertDepth'|'hiddenHost'} key
 * @param {object} [agent]
 * @param {{ draft?: boolean, block?: boolean, compact?: boolean }} [options] `draft`: the line previews an
 * unsaved choice in the editor. `block`: 'One labelled block' is the chosen placement. `compact`: the line
 * is on the companion card or panel, where a blank History count means all notes.
 * @returns {string}
 */
export function getPromptHelpText(key, agent = {}, { draft = false, block = false, compact = false } = {}) {
    switch (key) {
        case 'exclude':
            return sentences(
                translate('The chat model gets none of this companion’s notes while this is on.'),
                getPromptExclusionFollowUp(agent),
                translate('Untick this to send them again.'),
            );
        case 'paused':
            return draft ? sentences(
                translate('Saved like this, the chat model gets none of this companion’s notes.'),
                translate('Untick Keep this companion out of the chat prompt to send them again.'),
            ) : sentences(
                translate('This companion is kept out of the chat prompt, so the chat model gets none of its notes.'),
                translate('Untick Keep this companion out of the chat prompt to send them again.'),
            );
        case 'history':
            return sentences(
                translate('Sends this companion’s finished notes to the chat model in later replies.'),
                translate('With it off, notes are shown but never kept for the prompt.'),
            );
        case 'historyCount':
            // Only the card and the panel turn a blank count into 'all'. Quick settings and the editor keep
            // the saved number instead, so the blank count is not offered there.
            return sentences(
                translate('Choose all completed notes or set how many recent notes to include.'),
                compact
                    ? translate('Leave the count blank for all of them. A new count applies once the companion has kept its next note.')
                    : translate('A new count applies once the companion has kept its next note.'),
            );
        case 'all':
            return sentences(
                translate('Every finished note this companion keeps goes into the prompt.'),
                translate('Untick it to set a History count instead.'),
            );
        case 'feedback':
            return sentences(
                translate('Adds the most recent notes in a separate block. The default is 1. A note already included in history is sent once.'),
                translate('The block uses this companion’s own Position and Depth.'),
                agent?.category === 'tracker' ? translate('Converting a tracker to a companion turns this on.') : '',
            );
        case 'feedbackDepth':
            return sentences(
                translate('How many of the latest notes go in the separate block.'),
                translate('From 1 to 10. The default is 1.'),
            );
        case 'placement':
            return sentences(
                translate('Newest reply gathers all kept notes onto the newest reply in the prompt.'),
                translate('Each note’s own reply keeps a note with the reply it was written after.'),
                translate('One labelled block sends all kept notes together as one block named after the companion.'),
                block ? translate('A labelled block uses the agent\'s Position, Depth, Role, and World Info scan fields under What it changes.') : '',
            );
        case 'insertDepth':
            return sentences(
                translate('For one labelled block, depth counts messages back from the newest reply.'),
                translate('0 sits right after it. Leave it blank to use the agent’s Position and Depth.'),
            );
        case 'hiddenHost':
            return sentences(
                translate('A reply you hide is left out of the prompt, and so are the notes kept on it.'),
                translate('With this on, notes kept on a hidden reply are still sent. It applies to notes kept after you turn it on.'),
            );
        default:
            return '';
    }
}

/** The accessible name of the button that explains `label`. */
export function getPromptHelpLabel(label) {
    return `${translate(label)}: ${translate('more information')}`;
}

/** Names every `button[data-prompt-help][data-prompt-help-label]` under `root`. */
export function labelPromptHelpButtons(root) {
    if (!(root instanceof Element)) return;
    for (const btn of root.querySelectorAll('[data-prompt-help][data-prompt-help-label]')) {
        btn.setAttribute('aria-label', getPromptHelpLabel(btn.dataset.promptHelpLabel));
    }
}

/** Keeps one part of a tooltip id free of spaces and of characters a selector would have to escape. */
function helpIdPart(value) {
    return String(value ?? '').replace(/[^A-Za-z0-9_-]+/g, '-');
}

/**
 * Stable id for one help tooltip.
 *
 * The companion panel redraws itself by comparing markup, so the same control has to keep the same
 * id every time it is drawn. A fresh id on each render made every section look changed, so each one
 * was replaced and the grip being dragged let go.
 * @param {string} scope The surface the help is drawn on, such as 'card', 'panel' or 'dashboard'.
 * @param {string} ownerId The agent the help is about.
 * @param {string} key The help key, which tells one agent's buttons apart.
 */
export function promptHelpId(scope, ownerId, key) {
    return `ica--prompt-help-${[scope, ownerId, key].map(helpIdPart).join('-')}`;
}

/**
 * Markup for one help button with its tooltip.
 * @param {{ label: string, text: string, id?: string }} options `label` names the setting the
 * button explains; `text` is the tooltip content. Pass `id` from `promptHelpId` whenever the same
 * label can appear twice on one page.
 */
export function buildPromptHelpHtml({ label, text, id } = {}) {
    // Drawing the same markup twice gives the same id, so nothing that compares markup sees a change.
    const tipId = id || `ica--prompt-help-${helpIdPart(label)}`;
    const content = Array.isArray(text) ? text.filter(Boolean).join(' ') : text;
    return `<span class="${WRAP_SELECTOR.slice(1)}">`
        + `<button type="button" class="${BUTTON_SELECTOR.slice(1)}" aria-label="${escapeHelp(getPromptHelpLabel(label))}" aria-describedby="${escapeHelp(tipId)}" aria-controls="${escapeHelp(tipId)}" aria-expanded="false" data-prompt-help></button>`
        + `<span class="${TIP_SELECTOR.slice(1)}" id="${escapeHelp(tipId)}" role="tooltip" popover="manual" hidden data-i18n-ignore>`
        + `<span class="${TIP_BODY_SELECTOR.slice(1)}">${escapeHelp(content)}</span>`
        + '</span>'
        + '</span>';
}

function buttonOf(target) {
    return target instanceof Element ? target.closest(BUTTON_SELECTOR) : null;
}

function tipOf(btn) {
    return btn?.closest(WRAP_SELECTOR)?.querySelector(TIP_SELECTOR) ?? null;
}

function supportsPopover(tip) {
    return typeof tip.showPopover === 'function' && typeof tip.hidePopover === 'function';
}

function place() {
    frame = 0;
    if (!open) return;
    const { wrap, btn, tip } = open;
    if (!btn.isConnected || !tip.isConnected) {
        closePromptHelp();
        return;
    }
    const rect = btn.getBoundingClientRect();
    const topLayer = supportsPopover(tip);
    tip.classList.toggle('ica--prompt-help-tip--local', !topLayer);
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    const centre = rect.left + rect.width / 2;
    const furthestLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - VIEWPORT_MARGIN - width);
    let left = Math.min(Math.max(VIEWPORT_MARGIN, centre - width / 2), furthestLeft);
    let top = rect.bottom + GAP;
    let above = false;
    if (top + height > viewportHeight - VIEWPORT_MARGIN && rect.top - GAP - height >= VIEWPORT_MARGIN) {
        top = rect.top - GAP - height;
        above = true;
    }
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - height)));
    const arrow = centre - left;
    if (!topLayer) {
        // Without the top layer the tooltip is positioned on its wrapper.
        const wrapRect = wrap.getBoundingClientRect();
        left -= wrapRect.left;
        top -= wrapRect.top;
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.style.setProperty('--ica-tip-arrow', `${Math.round(arrow)}px`);
    tip.classList.toggle('ica--prompt-help-tip--above', above);
}

function schedulePlace() {
    if (!open || frame) return;
    frame = requestAnimationFrame(place);
}

export function closePromptHelp() {
    if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
    }
    if (!open) return;
    const { tip, btn } = open;
    open = null;
    try {
        if (tip.matches(':popover-open')) tip.hidePopover();
    } catch {
        // The tooltip was never in the top layer.
    }
    tip.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
}

/** Whether a tooltip is open for the given button, or for any button when none is given. */
export function isPromptHelpOpen(btn = null) {
    return Boolean(open) && (!btn || open.btn === btn);
}

function openPromptHelp(btn, { pinned = false } = {}) {
    const wrap = btn.closest(WRAP_SELECTOR);
    const tip = tipOf(btn);
    if (!wrap || !tip) return;
    if (open?.btn === btn) {
        if (pinned) open.pinned = true;
        return;
    }
    closePromptHelp();
    open = { wrap, btn, tip, pinned };
    tip.hidden = false;
    if (supportsPopover(tip)) {
        try {
            tip.showPopover();
        } catch {
            // Already in the top layer, or the browser refused: the fixed fallback still shows it.
        }
    }
    place();
    btn.setAttribute('aria-expanded', 'true');
}

function leavesWrap(event, wrap) {
    const next = event.relatedTarget;
    return !(next instanceof Node) || !wrap.contains(next);
}

function onPointerOver(event) {
    if (event.pointerType !== 'mouse') return;
    const btn = buttonOf(event.target);
    if (!btn || !this.contains(btn) || !leavesWrap(event, btn.closest(WRAP_SELECTOR))) return;
    openPromptHelp(btn);
}

function onPointerOut(event) {
    const btn = buttonOf(event.target);
    if (!btn || !open || open.btn !== btn || open.pinned) return;
    if (leavesWrap(event, open.wrap)) closePromptHelp();
}

function onFocusIn(event) {
    const btn = buttonOf(event.target);
    if (btn && this.contains(btn)) openPromptHelp(btn);
}

function onFocusOut(event) {
    if (!open || open.pinned || !this.contains(open.btn)) return;
    if (leavesWrap(event, open.wrap)) closePromptHelp();
}

function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !this.contains(target)) return;
    const btn = buttonOf(target);
    if (!btn) {
        // Reading the tooltip and tapping it dismisses it; the tap never reaches the control below.
        if (open && open.tip.contains(target)) {
            event.preventDefault();
            event.stopPropagation();
            closePromptHelp();
        }
        return;
    }
    // A button beside a label must never reach the label's checkbox.
    event.preventDefault();
    event.stopPropagation();
    if (!open || open.btn !== btn) openPromptHelp(btn, { pinned: true });
    else if (open.pinned) closePromptHelp();
    else open.pinned = true;
}

function onKeydown(event) {
    if (event.key !== 'Escape' || !open || !this.contains(open.btn)) return;
    const btn = open.btn;
    event.preventDefault();
    event.stopPropagation();
    // Focus first: focusing a button that was only hovered opens its tooltip again.
    btn.focus({ preventScroll: true });
    closePromptHelp();
}

function onDocumentPointerDown(event) {
    if (!open) return;
    const target = event.target;
    if (target instanceof Node && open.wrap.contains(target)) return;
    closePromptHelp();
}

function onDocumentKeydown(event) {
    if (event.key !== 'Escape' || !open) return;
    const btn = open.btn;
    event.preventDefault();
    event.stopPropagation();
    btn.focus({ preventScroll: true });
    closePromptHelp();
}

function bindGlobal() {
    if (globalBound) return;
    globalBound = true;
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeydown, true);
    document.addEventListener('scroll', schedulePlace, true);
    window.addEventListener('resize', schedulePlace);
}

/**
 * Binds hover, focus, tap, outside-press and Escape behaviour for every help button under `root`.
 * Safe to call more than once for the same root.
 * @param {EventTarget} root
 */
export function bindPromptHelp(root) {
    if (!root || typeof root.addEventListener !== 'function' || boundRoots.has(root)) return;
    boundRoots.add(root);
    if (typeof window !== 'undefined' && typeof document?.addEventListener === 'function') bindGlobal();
    root.addEventListener('pointerover', onPointerOver);
    root.addEventListener('pointerout', onPointerOut);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeydown);
}

/** Re-points a control's `aria-describedby` at the tooltip that explains it. */
export function describeWithPromptHelp(control, tipId) {
    if (!(control instanceof Element) || !tipId) return;
    control.setAttribute('aria-describedby', tipId);
}

/** Replaces a tooltip's text (for lines whose explanation follows a chosen option). */
export function setPromptHelpText(tip, text) {
    if (!(tip instanceof Element) || typeof text !== 'string') return;
    // The text lives in the body when the tooltip has one; a tooltip built elsewhere keeps its own text node.
    (tip.querySelector(TIP_BODY_SELECTOR) ?? tip).textContent = text;
    if (open?.tip === tip) place();
}
