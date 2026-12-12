import { setImageSource } from '../../loaded-images.js';
import { h, icon } from '../ui.js';
import { actorIcon, actorStateOf, actorStateWord, stanceLetter } from '../shared/battle-labels.js';
import { roleLabel, stanceLabel } from '../shared/labels.js';
import { intentBadge } from './intent.js';

const GUARD_PIPS_MAX = 8;

function share(now, max) {
    const top = Math.max(1, Number(max) || 1);
    return Math.round((Math.max(0, Math.min(top, Number(now) || 0)) / top) * 100);
}

export function healthMeter(actor, label = 'Health') {
    const hp = Math.max(0, Number(actor.hp) || 0);
    const max = Math.max(1, Number(actor.hpMax) || 1);
    return h('span', { class: 'bk-actor-health' }, [
        h('span', {
            class: 'bk-meter',
            role: 'meter',
            'aria-label': label,
            'aria-valuemin': '0',
            'aria-valuemax': String(max),
            'aria-valuenow': String(hp),
            style: `--bk-fill: ${share(hp, max)}%`,
        }, [h('span', { class: 'bk-meter-fill' })]),
        h('span', { class: 'bk-num', text: `${hp}/${max}` }),
    ]);
}

export function guardPips(actor, label = 'Guard') {
    const max = Math.min(GUARD_PIPS_MAX, Math.max(0, Number(actor.guardMax) || 0));
    if (!max) return null;
    const guard = Math.max(0, Number(actor.guard) || 0);
    const lit = Math.min(max, Math.ceil((guard / Math.max(1, Number(actor.guardMax))) * max));
    const pips = [];
    for (let index = 0; index < max; index += 1) pips.push(h('span', { class: index < lit ? 'is-on' : '' }));
    return h('span', { class: 'bk-guard', role: 'img', 'aria-label': `${label} ${guard} of ${actor.guardMax}` }, pips);
}

function tokenLabel(actor, { guardLabel, intent }) {
    const parts = [actor.name];
    if (actor.kind === 'member' && actor.role) parts.push(roleLabel(actor.role));
    parts.push(`Health ${Math.max(0, Number(actor.hp) || 0)} of ${Number(actor.hpMax) || 0}`);
    if (Number(actor.guardMax) > 0) parts.push(`${guardLabel || 'Guard'} ${Number(actor.guard) || 0}`);
    const state = actorStateWord(actor);
    if (state) parts.push(state);
    if (actor.statuses?.length) parts.push(actor.statuses.map(status => status.label).join(', '));
    if (actor.kind === 'member' && actor.stance) parts.push(`${stanceLabel(actor.stance)} stance`);
    if (intent?.label) parts.push(intent.label);
    return `${parts.join('. ')}. Show details`;
}

// Section 8.20.1: one person or foe on the plate or the party strip. Each carries a word for its state.
export function actorToken(actor, { battle, intent = null, names = {}, kittyless = false, onInspect = null, chip = false, spriteUrl = null } = {}) {
    const state = actorStateOf(actor);
    const word = actorStateWord(actor);
    const statuses = actor.statuses?.length || 0;
    let medallionContent;
    if (spriteUrl) {
        const img = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false' });
        setImageSource(img, spriteUrl);
        medallionContent = [img];
    } else {
        medallionContent = [icon(actorIcon(actor, { kittyless }))];
    }
    const children = [
        h('span', { class: 'bk-medallion', dataset: { bkHasSprite: spriteUrl ? 'true' : 'false' }, style: `--bk-fill: ${share(actor.hp, actor.hpMax)}%` }, medallionContent),
        h('span', { class: 'bk-actor-text' }, [
            h('span', { class: 'bk-actor-name', 'data-i18n-ignore': 'true', text: actor.name }),
            healthMeter(actor),
            guardPips(actor, battle?.guardLabel || 'Guard'),
            word ? h('span', { class: 'bk-actor-word', text: word }) : null,
        ]),
        actor.kind === 'member' && actor.stance
            ? h('span', { class: 'bk-stance-dot', title: `${stanceLabel(actor.stance)} stance`, text: stanceLetter(actor.stance) })
            : null,
        statuses ? h('span', { class: 'bk-status-count', title: actor.statuses.map(status => status.label).join(', ') }, [icon('fa-circle-exclamation'), h('span', { text: String(statuses) })]) : null,
        state === 'dead' ? h('span', { class: 'bk-ribbon', text: 'Fallen' }) : null,
    ];
    const label = tokenLabel(actor, { guardLabel: battle?.guardLabel, intent });
    const token = typeof onInspect === 'function'
        ? h('button', { type: 'button', class: 'bk-actor-token', 'aria-label': label, onclick: () => onInspect(actor.id) }, children)
        : h('span', { class: 'bk-actor-token', 'aria-label': label, role: 'img' }, children);
    return h('li', {
        class: `bk-actor${chip ? ' bk-actor-chip' : ''}`,
        dataset: { bkSide: actor.side === 'party' ? 'party' : 'foe', bkActorState: state, bkKind: actor.kind || 'enemy', actorId: actor.id },
    }, [token, actor.side === 'party' ? null : intentBadge(intent, names)]);
}
