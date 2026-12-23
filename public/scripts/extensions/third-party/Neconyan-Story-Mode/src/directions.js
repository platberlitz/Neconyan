/**
 * Suggested directions: a few short cards that say where the next passage could go.
 *
 * The cards come from the Prewriter role (or Scene Beats when only that role has a saved
 * connection) through the `suggestDirections` template. Guided Mode asks for fresh cards after
 * every passage. Picking a card either fills the direction box or writes straight away.
 */
import * as api from './api.js';
import { button, h } from './dom.js';
import { parseJsonArray, renderTemplate, requestState, storyExcerpt, systemPromptFor } from './prompt-blocks.js';
import { ROLE_BEATS, ROLE_PREWRITER, resolveRoleRoute } from './routing.js';
import { setUiVisibility } from '../../../../ui-motion.js';

export const PACINGS = Object.freeze(['slow', 'steady', 'fast']);
export const PACING_LABELS = Object.freeze({ slow: 'Slow', steady: 'Steady', fast: 'Fast' });
export const MIN_DIRECTIONS = 3;
export const MAX_DIRECTIONS = 4;
export const TRAY_ID = 'sbstory-prewrite-tray';

const TITLE_CHARS = 80;
const DESCRIPTION_CHARS = 280;
const INSTRUCTION_CHARS = 600;

/** Used when the model's reply has nothing usable in it. */
export const FALLBACK_DIRECTIONS = Object.freeze([
    Object.freeze({ pacing: 'slow', title: 'Stay in the moment', description: 'Linger on what the characters notice and feel right now.', instruction: 'Slow down and stay in the current moment: describe what the characters notice, think and feel before anything new happens.' }),
    Object.freeze({ pacing: 'steady', title: 'Follow the thread', description: 'Carry on with what is already under way.', instruction: 'Continue the current thread naturally, letting the characters act on what they want most.' }),
    Object.freeze({ pacing: 'fast', title: 'Raise the stakes', description: 'Bring in a complication that forces a choice.', instruction: 'Introduce a complication that raises the stakes and forces a character to make a choice.' }),
]);

function clean(value, max) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
}

function pacingOf(value) {
    const pacing = String(value ?? '').toLowerCase().trim();
    if (PACINGS.includes(pacing)) return pacing;
    if (/slow|calm|gentle|linger/u.test(pacing)) return 'slow';
    if (/fast|quick|rapid|urgent|action/u.test(pacing)) return 'fast';
    return 'steady';
}

/** One card from whatever shape the model used, or null when it carries no direction. */
export function normalizeDirection(raw) {
    if (typeof raw === 'string') {
        const instruction = clean(raw, INSTRUCTION_CHARS);
        if (!instruction) return null;
        return { pacing: 'steady', title: clean(instruction.split(/[.!?:]/u)[0], TITLE_CHARS), description: '', instruction };
    }
    if (!raw || typeof raw !== 'object') return null;
    const instruction = clean(raw.instruction ?? raw.direction ?? raw.prompt ?? raw.description ?? raw.summary, INSTRUCTION_CHARS);
    if (!instruction) return null;
    const description = clean(raw.description ?? raw.summary ?? '', DESCRIPTION_CHARS);
    const title = clean(raw.title ?? raw.name ?? raw.label ?? instruction.split(/[.!?:]/u)[0], TITLE_CHARS);
    return {
        pacing: pacingOf(raw.pacing ?? raw.pace ?? raw.speed),
        title,
        description: description === instruction ? '' : description,
        instruction,
    };
}

/** Numbered or bulleted lines, for replies that ignored the JSON request. */
function linesToDirections(reply) {
    return String(reply ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, '')
        .split('\n')
        .map((line) => line.match(/^\s*(?:\d+[.)]|[-*\u2022])\s+(.+)$/u)?.[1])
        .filter(Boolean)
        .map((line) => {
            const [head, ...rest] = line.replace(/\*\*/gu, '').split(/:\s+/u);
            return rest.length ? { title: head, instruction: rest.join(': ') } : line;
        });
}

/**
 * Turns a reply into 3 or 4 cards. Malformed JSON, a fenced block, an object wrapper or a plain
 * list all work; anything short is topped up from the fallback cards.
 */
export function parseDirections(reply, count = MAX_DIRECTIONS) {
    const limit = Math.min(MAX_DIRECTIONS, Math.max(MIN_DIRECTIONS, Number(count) || MAX_DIRECTIONS));
    const items = parseJsonArray(reply) ?? linesToDirections(reply);
    const seen = new Set();
    const cards = [];
    for (const item of items) {
        const card = normalizeDirection(item);
        const key = card?.instruction.toLowerCase();
        if (!card || seen.has(key)) continue;
        seen.add(key);
        cards.push(card);
        if (cards.length >= limit) break;
    }
    const parsed = cards.length > 0;
    for (const fallback of FALLBACK_DIRECTIONS) {
        if (cards.length >= MIN_DIRECTIONS) break;
        if (!seen.has(fallback.instruction.toLowerCase())) cards.push({ ...fallback });
    }
    return { cards, parsed };
}

/** The role that writes suggestions: Prewriter, unless only Scene Beats has a saved connection. */
export function directionsRole(settings = api.getSettings()) {
    if (resolveRoleRoute(settings, ROLE_PREWRITER).connectionProfileId) return ROLE_PREWRITER;
    if (resolveRoleRoute(settings, ROLE_BEATS).connectionProfileId) return ROLE_BEATS;
    return ROLE_PREWRITER;
}

/** Asks for fresh direction cards. Resolves to `{ cards, parsed }`. */
export async function suggestDirections({ count = MAX_DIRECTIONS, direction = '', signal } = {}) {
    const role = directionsRole();
    const promptRole = role === ROLE_BEATS ? 'continuation' : 'prewriter';
    const state = requestState({ role: promptRole, direction });
    const reply = await api.runRoleRequest(role, {
        kind: 'directions',
        systemPrompt: systemPromptFor('prewriter', state),
        prompt: renderTemplate('suggestDirections', { count: String(count), direction, story: storyExcerpt() }),
        responseLength: 700,
        signal,
    });
    return parseDirections(reply, count);
}

/** Writes the next passage from a card or plain instruction. */
export function guidedContinue(card, options = {}) {
    const instruction = typeof card === 'string' ? card : card?.instruction;
    const direction = clean(instruction, INSTRUCTION_CHARS);
    if (!direction) return Promise.resolve(false);
    return api.continueStory({ ...options, direction, kind: 'continue', guided: true });
}

// ---------------------------------------------------------------- Guided Mode

function prewriterMeta() {
    const meta = api.getStudioMeta?.('prewriter');
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

export function isGuidedMode() {
    return prewriterMeta().guided === true;
}

export async function setGuidedMode(on) {
    const meta = { ...prewriterMeta() };
    if (on) meta.guided = true;
    else delete meta.guided;
    await api.setStudioMeta({ prewriter: Object.keys(meta).length ? meta : null });
}

// ---------------------------------------------------------------- tray

/**
 * Renders the Suggest directions tray into `container`.
 * hooks.onPick(card): fills the writer's direction box; without it a card writes straight away.
 * hooks.toast(kind, message): defaults to the Studio's toast.
 * Returns a cleanup function.
 */
export function renderDirectionsTray(container, hooks = {}) {
    if (!container) return () => {};
    const notify = hooks.toast ?? api.toast;
    let cards = [];
    const kept = new WeakSet();
    let loading = false;
    let controller = null;
    let disposed = false;

    const root = h('div', 'sbstory-directions');
    const header = h('div', 'sbstory-directions-header');
    const suggest = button('Suggest directions', { className: 'sbstory-directions-suggest', onClick: () => refresh() });
    const guided = button('Guided Mode', {
        className: 'sbstory-directions-guided',
        pressed: isGuidedMode(),
        title: 'Suggest new directions after every passage',
        onClick: async () => {
            const next = !isGuidedMode();
            try {
                await setGuidedMode(next);
                guided.setAttribute('aria-pressed', String(next));
                if (next && !cards.length) refresh();
            } catch (error) {
                notify('error', error?.message || 'Guided Mode could not be saved.');
            }
        },
    });
    header.append(suggest, guided);
    const list = h('div', 'sbstory-directions-list', '', { role: 'list' });
    const status = h('p', 'sbstory-directions-status', '', { 'aria-live': 'polite' });
    root.append(header, status, list);
    container.replaceChildren(root);

    async function pick(card, immediate) {
        if (!immediate && typeof hooks.onPick === 'function') {
            hooks.onPick(card);
            return;
        }
        try {
            await guidedContinue(card);
        } catch (error) {
            notify('error', error?.message || 'The passage could not be written.');
        }
    }

    async function keep(card) {
        kept.add(card);
        try {
            await hooks.onKeep(card);
            if (disposed) return;
            status.textContent = 'Kept in Ideas.';
        } catch (error) {
            kept.delete(card);
            notify('error', error?.message || 'That idea wasn\'t kept. Try again.');
        }
        const item = list.children[cards.indexOf(card)];
        const control = item?.querySelector('.sbstory-direction-keep');
        if (control) control.disabled = kept.has(card);
    }

    function draw() {
        suggest.disabled = loading;
        status.textContent = loading ? 'Thinking of directions\u2026' : '';
        list.replaceChildren(...cards.map((card) => {
            const item = h('div', 'sbstory-direction-card', '', { role: 'listitem', dataset: { pacing: card.pacing } });
            const body = h('button', 'sbstory-direction-body', '', {
                type: 'button',
                title: typeof hooks.onPick === 'function' ? 'Use this direction' : 'Write from this direction',
                onclick: () => pick(card, false),
            });
            body.append(
                h('span', 'sbstory-direction-pacing', PACING_LABELS[card.pacing] ?? PACING_LABELS.steady),
                h('span', 'sbstory-direction-title', card.title),
                h('span', 'sbstory-direction-description', card.description || card.instruction),
            );
            const write = button('Write now', { className: 'sbstory-direction-write', onClick: () => pick(card, true) });
            item.append(body, write);
            if (hooks.onKeep) item.append(button('Keep as idea', { className: 'sbstory-direction-keep', disabled: kept.has(card), onClick: () => keep(card) }));
            return item;
        }));
    }

    async function refresh() {
        if (loading) return;
        loading = true;
        controller = new AbortController();
        draw();
        try {
            const result = await suggestDirections({ direction: hooks.currentDirection?.() ?? '', signal: controller.signal });
            if (disposed) return;
            cards = result.cards;
            if (!result.parsed) notify('warning', 'The reply had no directions in it, so here are a few general ones.');
        } catch (error) {
            if (!disposed && error?.name !== 'AbortError') notify('error', error?.message || 'Directions could not be suggested.');
        } finally {
            loading = false;
            controller = null;
            if (!disposed) draw();
        }
    }

    let pendingRefresh = false;
    const stopUnlock = api.onPassageUnlocked(() => {
        if (!pendingRefresh || disposed) return;
        pendingRefresh = false;
        if (isGuidedMode()) void refresh();
    });
    const stopListening = api.onStudioRequest?.((entry) => {
        if (entry.phase !== 'end' || !entry.success || !isGuidedMode()) return;
        if (!['continue', 'retry', 'beat'].includes(entry.kind)) return;
        pendingRefresh = true;
    }) ?? (() => {});

    draw();
    return () => {
        disposed = true;
        controller?.abort();
        stopUnlock();
        stopListening();
        root.remove();
    };
}

let trayCleanup = null;

/** Shows or hides `#sbstory-prewrite-tray` with the app's own motion. */
export function setPrewriteTrayOpen(open, tray = document.getElementById(TRAY_ID)) {
    if (!tray) return false;
    tray.setAttribute('aria-hidden', String(!open));
    setUiVisibility(tray, Boolean(open), (visible) => {
        tray.hidden = !visible;
    }, { distance: 0 });
    return true;
}

/** Fills `#sbstory-prewrite-tray` when it exists. Returns a cleanup function. */
export function mountPrewriteTray(hooks = {}) {
    trayCleanup?.();
    const tray = document.getElementById(TRAY_ID);
    if (!tray) return () => {};
    const stop = renderDirectionsTray(tray, hooks);
    trayCleanup = () => {
        stop();
        trayCleanup = null;
    };
    return trayCleanup;
}
