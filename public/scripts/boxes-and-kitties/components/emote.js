// Mood marks: a small original symbol that pops up beside a speaker's head
// when their mood turns, such as a flower for joy or a rain cloud for sorrow.
// They are rare on purpose: only the speaker, only when the mood changes, one
// at a time and with a long cooldown. Drawn as fixed SVG, no innerHTML.

const SVG_NS = 'http://www.w3.org/2000/svg';
export const EMOTE_COOLDOWN_MS = 9000;
export const EMOTE_SHOW_MS = 2600;

const MOODS = Object.freeze({
    pleased: 'bloom',
    laughing: 'bloom',
    proud: 'bloom',
    mourning: 'rain',
    shocked: 'burst',
    worried: 'sweat',
    flustered: 'fluster',
    grim: 'storm',
});

const PETALS = [0, 72, 144, 216, 288].map(turn => ['ellipse', {
    class: 'bk-emote-petal', cx: '16', cy: '9.5', rx: '3.6', ry: '5.2', transform: `rotate(${turn} 16 16)`,
}]);

const CLOUD = 'M9 19.5a4.5 4.5 0 0 1-.6-9 6.2 6.2 0 0 1 11.8-1.6A4.3 4.3 0 1 1 23 19.5Z';

const MARKS = Object.freeze({
    bloom: [...PETALS, ['circle', { class: 'bk-emote-heart', cx: '16', cy: '16', r: '3.1' }]],
    rain: [
        ['path', { class: 'bk-emote-cloud', d: CLOUD }],
        ['path', { class: 'bk-emote-drop', d: 'M11 23v3.5' }],
        ['path', { class: 'bk-emote-drop', d: 'M16 23v3.5' }],
        ['path', { class: 'bk-emote-drop', d: 'M21 23v3.5' }],
    ],
    burst: [
        ['path', { class: 'bk-emote-ray', d: 'M16 3v6M16 23v6M3 16h6M23 16h6M6.8 6.8l4.2 4.2M21 21l4.2 4.2M25.2 6.8 21 11M11 21l-4.2 4.2' }],
        ['circle', { class: 'bk-emote-heart', cx: '16', cy: '16', r: '2.6' }],
    ],
    sweat: [
        ['path', { class: 'bk-emote-bead', d: 'M16 5c3.6 5.2 6.2 9 6.2 12.4a6.2 6.2 0 0 1-12.4 0C9.8 14 12.4 10.2 16 5Z' }],
        ['path', { class: 'bk-emote-shine', d: 'M13.4 17.6a2.8 2.8 0 0 0 2.2 2.6' }],
    ],
    fluster: [
        ['path', { class: 'bk-emote-scribble', d: 'M6 18c2-6 6-8 8-5s-3 7-1 8 6-9 9-7-1 7 2 7 3-3 3-3' }],
    ],
    storm: [
        ['path', { class: 'bk-emote-cloud bk-emote-cloud-dark', d: CLOUD }],
        ['path', { class: 'bk-emote-bolt', d: 'M17 20.5 13.5 26h4l-2.5 5 6-7.5h-4l2-3Z' }],
    ],
});

/** The mark for an expression, or '' when that mood has none. */
export function moodMark(expression) {
    return MOODS[String(expression || '').trim().toLowerCase()] || '';
}

function drawMark(mark) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    for (const [k, v] of [['viewBox', '0 0 32 32'], ['aria-hidden', 'true'], ['focusable', 'false'], ['class', 'bk-emote-svg']]) {
        svg.setAttribute(k, v);
    }
    for (const [tag, attrs] of MARKS[mark]) {
        const el = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        svg.append(el);
    }
    return svg;
}

// Beside the head when the sprite fit knows where it is, else near the top of the figure.
function headOf(slot) {
    const read = name => Number.parseFloat(slot.style.getPropertyValue(name));
    const [x, y, s] = ['--bk-head-x', '--bk-head-y', '--bk-head-s'].map(read);
    if ([x, y, s].every(Number.isFinite) && s > 0) return [slot.offsetLeft + x, slot.offsetTop + y, s];
    return [slot.offsetLeft + slot.offsetWidth / 2, slot.offsetTop + slot.offsetHeight * 0.12, slot.offsetWidth * 0.4];
}

export function createStageEmotes(root, { now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id) } = {}) {
    const seen = new Map();
    let campaign = null;
    let cue = '';
    let lastAt = -Infinity;
    let shown = null;
    let timer = null;

    function clear() {
        if (timer !== null) cancel(timer);
        timer = null;
        shown?.remove();
        shown = null;
    }

    function show(slot, mark, side) {
        const host = slot.parentElement;
        if (!host) return;
        const [x, y, s] = headOf(slot);
        const node = document.createElement('span');
        node.className = 'bk-emote';
        node.setAttribute('aria-hidden', 'true');
        node.dataset.bkMood = mark;
        node.dataset.bkSide = side;
        node.style.setProperty('--bk-emote-x', `${Math.round(side === 'end' ? x - s * 0.55 : x + s * 0.35)}px`);
        node.style.setProperty('--bk-emote-y', `${Math.round(y - s * 0.15)}px`);
        node.append(drawMark(mark));
        host.append(node);
        shown = node;
        lastAt = now();
        timer = later(() => { timer = null; clear(); }, EMOTE_SHOW_MS);
    }

    function update(snap) {
        if (!snap) return;
        if (snap.campaignId !== campaign) {
            campaign = snap.campaignId;
            seen.clear();
            cue = '';
            lastAt = -Infinity;
            clear();
        }
        const fresh = Boolean(snap.cueKey) && snap.cueKey !== cue;
        if (fresh) {
            cue = snap.cueKey;
            clear();
        }
        if (snap.isHistory) clear();
        const quiet = !fresh || snap.isInitial || snap.isHistory || snap.isReplay;
        let pick = null;
        for (const [slot, actor, side] of [[snap.primarySlot, snap.primaryActor, 'start'], [snap.secondarySlot, snap.secondaryActor, 'end']]) {
            if (!actor) continue;
            const id = String(actor.actorId || actor.id || actor.role || '');
            const expression = String(actor.expression || 'neutral');
            const before = seen.get(id);
            seen.set(id, expression);
            if (quiet || pick || before === expression || !slot || slot.hidden) continue;
            if (slot.dataset.bkFocus !== 'speaking' || !actor.portraitUrl) continue;
            const mark = moodMark(expression);
            if (mark) pick = { slot, mark, side };
        }
        if (!pick || now() - lastAt < EMOTE_COOLDOWN_MS) return;
        show(pick.slot, pick.mark, pick.side);
    }

    return {
        update,
        destroy() {
            clear();
            seen.clear();
        },
    };
}
