import { h } from '../ui.js';
import { outcomeKey } from '../shared/labels.js';
import { chipText, marginLine, rollFace, targetLine } from '../shared/check-labels.js';
import { diceDigits, tensFace } from '../shared/dice-path.js';
import { dieShape } from './dice-shape.js';
import { setRollCard, stamp } from './tray.js';

/* The still roll card: rating, modifiers, target, roll, margin and stamp. Also what reduced motion and Lite show. */
const die = (kind, text) => h('span', { class: 'bk-dt-die', dataset: { bkDie: kind } }, [dieShape(), h('span', { class: 'bk-dt-window', text })]);

function rollCard(check, outcome, { kittyless = false, items = null } = {}) {
    if (!check || !Number.isInteger(check.target)) return null;
    const roll = check.dice?.[check.kept ?? 0];
    const { tens, units } = diceDigits(roll);
    return h('div', { class: 'bk-roll-card', dataset: { bkOutcome: outcomeKey(outcome) } }, [
        h('span', { class: 'bk-roll-rating', text: `Rating ${check.rating}` }),
        check.modifiers?.length ? h('ul', { class: 'bk-roll-chips' }, check.modifiers.map(mod => h('li', { text: chipText(mod, { kittyless, items }) }))) : null,
        h('strong', { class: 'bk-roll-line', text: targetLine(check) }),
        Number.isInteger(roll) ? h('span', { class: 'bk-roll-dice', 'aria-hidden': 'true' }, [die('tens', tensFace(tens)), die('units', String(units))]) : null,
        Number.isInteger(roll) ? h('span', { class: 'bk-roll-face', text: `Rolled ${rollFace(roll)}` }) : null,
        h('span', { class: 'bk-roll-margin', text: marginLine(check) }),
        stamp(outcome),
    ].filter(Boolean));
}

setRollCard(rollCard);
