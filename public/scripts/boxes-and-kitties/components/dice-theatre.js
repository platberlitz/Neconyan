/* The grand roll: two ten-sided dice tumble and land on the number the server already rolled. */
import { finishUiMotion, revealUi } from '../../ui-motion.js';
import { h } from '../ui.js';
import { stamp } from './tray.js';
import { chipText, marginLine, rollFace, targetLine } from '../shared/check-labels.js';
import { dicePath, tensFace } from '../shared/dice-path.js';
import { outcomeKey, skillLabel } from '../shared/labels.js';

const SVG = 'http://www.w3.org/2000/svg';
const FULL = Object.freeze({ count: 260, shake: 300, land: 1200, stamp: 1400, close: 2300 });
const COMPACT = Object.freeze({ count: 0, shake: 100, land: 600, stamp: 700, close: 900 });
const HARD_STOP = 3000;
const SKIP_HOLD = 500;
const SKIP_KEYS = new Set(['Enter', ' ', 'Escape']);

function svg(tag, attrs, children = []) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.append(...children);
    return node;
}

function kite() {
    return svg('svg', { class: 'bk-dt-shape', viewBox: '0 0 100 100', 'aria-hidden': 'true' }, [
        svg('polygon', { class: 'bk-dt-body', points: '50,3 95,38 88,66 50,97 12,66 5,38' }),
        svg('polyline', { class: 'bk-dt-edge', points: '5,38 24,44 50,14 76,44 95,38' }),
        svg('polyline', { class: 'bk-dt-edge', points: '12,66 24,44 50,70 76,44 88,66' }),
        svg('polyline', { class: 'bk-dt-edge', points: '50,3 50,14' }),
        svg('polyline', { class: 'bk-dt-edge', points: '50,70 50,97' }),
    ]);
}

function die(kind, faces, spin, path) {
    const node = h('div', { class: 'bk-dt-die', dataset: { bkDie: kind } }, [
        kite(),
        h('div', { class: 'bk-dt-window' }, [h('div', { class: 'bk-dt-strip' }, faces.map(face => h('span', { text: face })))]),
    ]);
    node.style.setProperty('--bk-dt-spin', `${spin}deg`);
    node.style.setProperty('--bk-dt-dx', `${path.driftX}px`);
    node.style.setProperty('--bk-dt-dy', `${path.driftY}px`);
    return node;
}

function pair(turn, roll, kept) {
    const path = dicePath(turn, roll);
    return h('div', { class: 'bk-dt-pair', dataset: { bkKept: kept ? 'true' : 'false', bkValue: roll } }, [
        die('tens', path.faces.map(([t]) => tensFace(t)), path.spinA, path),
        die('units', path.faces.map(([, u]) => String(u)), path.spinB, path),
    ]);
}

function edgeChip(check) {
    if (check.edge === 'edge') return 'Edge: keep the lower';
    if (check.edge === 'setback') return 'Setback: keep the higher';
    return '';
}

/**
 * Opens the grand roll over `host` and resolves `done` once it has closed.
 * The roll, target and outcome all come from the server ruling; nothing here is random.
 */
export function playGrandRoll({ host, ruling, names = {}, kittyless = false, compact = false, cue = () => {} }) {
    const check = ruling?.check;
    if (!host || !check || !Number.isInteger(check.target)) return { done: Promise.resolve(false), skip() {}, settle() {}, close() {} };
    const time = compact ? COMPACT : FULL;
    const turn = Number(ruling.turn ?? ruling.n) || 0;
    const dice = (check.dice || []).filter(Number.isInteger);
    const kept = Math.min(Math.max(0, Number(check.kept) || 0), Math.max(0, dice.length - 1));
    const roll = dice[kept] ?? ruling.roll;
    const key = outcomeKey(ruling.outcome);
    const crit = key === 'critical-success' ? 'success' : key === 'critical-failure' ? 'fail' : '';
    const chips = [
        ...(check.modifiers || []).map(mod => chipText(mod, { kittyless, items: names })),
        edgeChip(check),
        (ruling.effects || []).some(effect => effect?.type === 'secondwind.spent') ? 'A Second Wind is spent' : '',
    ].filter(Boolean);
    const targetNumber = h('span', { class: 'bk-dt-target-n', text: String(compact ? check.target : check.rating) });
    const skipButton = h('button', { type: 'button', class: 'bk-button bk-button-quiet bk-dt-skip', text: 'Skip' });
    const panel = h('section', {
        class: 'bk-theatre',
        role: 'group',
        'aria-label': 'Dice roll',
        dataset: { bkRoll: 'wait', bkOutcome: key, bkCrit: crit, bkCompact: compact ? 'true' : 'false' },
    }, [
        h('div', { class: 'bk-dt-card' }, [
            h('p', { class: 'bk-dt-skill', text: `${skillLabel(ruling.skill || '')} check` }),
            compact ? null : h('p', { class: 'bk-dt-rating', text: `Rating ${check.rating}` }),
            chips.length ? h('ul', { class: 'bk-dt-chips' }, chips.map((text, i) => h('li', { text, style: `--bk-dt-i: ${i}` }))) : null,
            h('p', { class: 'bk-dt-target' }, [targetNumber, h('span', { class: 'bk-dt-target-line', text: targetLine(check) })]),
            h('div', { class: 'bk-dt-dice' }, dice.map((value, i) => pair(turn, value, i === kept))),
            h('p', { class: 'bk-dt-total', text: rollFace(roll) }),
            h('p', { class: 'bk-dt-margin', text: marginLine(check) }),
            stamp(ruling.outcome),
            h('p', { class: 'bk-final', text: 'This result is final.' }),
            skipButton,
        ].filter(Boolean)),
    ]);
    const timers = [];
    let finish;
    let state = 'running';
    let stamped = false;
    const done = new Promise(resolve => { finish = resolve; });
    const later = (ms, fn) => timers.push(setTimeout(fn, ms));
    const stampCue = () => {
        if (stamped) return;
        stamped = true;
        cue('roll-stamp', ruling);
    };

    function close() {
        if (state === 'closed') return;
        state = 'closed';
        for (const id of timers) clearTimeout(id);
        document.removeEventListener('keydown', onKey, true);
        finishUiMotion(panel);
        panel.remove();
        finish(true);
    }

    function skip() {
        if (state === 'closed') return;
        if (state === 'final') {
            close();
            return;
        }
        state = 'final';
        for (const id of timers) clearTimeout(id);
        timers.length = 0;
        targetNumber.textContent = String(check.target);
        panel.dataset.bkRoll = 'done';
        stampCue();
        later(SKIP_HOLD, close);
        later(HARD_STOP, close);
    }

    function settle() {
        if (state === 'running') skip();
    }

    function onKey(event) {
        if (!SKIP_KEYS.has(event.key) || event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
        event.preventDefault();
        event.stopPropagation();
        skip();
    }

    panel.addEventListener('click', skip);
    document.addEventListener('keydown', onKey, true);
    host.append(panel);
    revealUi(panel, { distance: 0 });
    requestAnimationFrame(() => {
        if (state !== 'running') return;
        panel.dataset.bkRoll = 'go';
        cue('roll-shake', ruling);
        // WebKit starts the CSS clock when it styles the dice, not when it paints them; rewind on the first painted frame.
        requestAnimationFrame(() => {
            if (state !== 'running') return;
            for (const animation of panel.getAnimations?.({ subtree: true }) || []) animation.currentTime = 0;
            if (time.count) {
                const from = check.rating;
                const steps = 5;
                for (let i = 1; i <= steps; i++) {
                    later(Math.round((time.count / steps) * i), () => {
                        targetNumber.textContent = String(Math.round(from + ((check.target - from) * i) / steps));
                    });
                }
            }
            later(time.land, () => cue('roll-land', ruling));
            later(time.stamp, stampCue);
            later(time.close, close);
        });
    });
    later(HARD_STOP, close);
    return { done, skip, settle, close, panel };
}
