import { h, sectionTitle } from '../ui.js';
import { STANCE_CHOICES, frameLabel, roleLabel } from '../shared/labels.js';

const POOL_LABELS = Object.freeze({
    health: 'Health',
    resolve: 'Resolve',
    stamina: 'Stamina',
});

function actorState(actor) {
    if (actor.out === 'dead') return 'Fallen';
    if (actor.out === 'fled' || actor.out === 'broke') return 'Fled';
    if (actor.out === 'yielded') return 'Yielded';
    if (Number(actor.dying) === 1) return 'Dying: stabilise within one round';
    if (Number(actor.dying) > 1) return `Dying: stabilise within ${actor.dying} rounds`;
    if (actor.downed) return 'Down';
    if (actor.out) return 'Out of the fight';
    return '';
}

// Section 14.11.5: a stance is picked between rounds and travels with the next move.
function stancePicker(actor, picked, onStance) {
    const current = picked || actor.stance || 'balanced';
    return h('div', { class: 'bk-stances', role: 'group', 'aria-label': `${actor.name}'s stance` }, STANCE_CHOICES.map(choice => h('button', {
        type: 'button',
        class: 'bk-stance',
        title: choice.note,
        'aria-pressed': String(choice.id === current),
        dataset: { stance: choice.id, memberId: actor.id },
        onclick: () => onStance(actor.id, choice.id),
    }, [h('span', { text: choice.label })])));
}

function actorRow(actor, battle, options = {}) {
    const parts = [`${Number(actor.hp) || 0} of ${Number(actor.hpMax) || 0}`];
    if (Number(actor.guardMax) > 0) parts.push(`${battle.guardLabel || 'Guard'} ${Number(actor.guard) || 0}`);
    if (actor.resource) parts.push(`${actor.resource.label} ${actor.resource.cur} of ${actor.resource.max}`);
    const statuses = (actor.statuses || []).map(status => status.label).filter(Boolean);
    const weak = (actor.weak || []).length ? `Weak to ${actor.weak.join(', ')}` : '';
    const resist = (actor.resist || []).length ? `Resists ${actor.resist.join(', ')}` : '';
    const state = actorState(actor);
    const role = actor.kind === 'member' && actor.role ? roleLabel(actor.role) : '';
    const canStance = actor.kind === 'member' && !state && typeof options.onStance === 'function';
    return h('li', { class: 'bk-battle-actor', dataset: { bkSide: actor.side, bkOut: state ? 'true' : 'false', bkKind: actor.kind || '' } }, [
        h('strong', { text: actor.name }),
        role ? h('span', { class: 'bk-quiet bk-battle-role', text: role }) : null,
        h('span', { text: parts.join(' · ') }),
        [state, ...statuses, weak, resist].filter(Boolean).length
            ? h('span', { class: 'bk-quiet', text: [state, ...statuses, weak, resist].filter(Boolean).join(', ') })
            : null,
        canStance ? stancePicker(actor, options.stances?.[actor.id], options.onStance) : null,
    ]);
}

export function battlePanel(battle, options = {}) {
    if (!battle) return null;
    const party = (battle.actors || []).filter(actor => actor.side === 'party');
    const foes = (battle.actors || []).filter(actor => actor.side !== 'party');
    const warning = battle.escalation > 0
        ? 'The battle is escalating: Doom rises every round and the enemy hits harder.'
        : battle.escalatesNext ? 'From next round, Doom rises every round.' : '';
    const objective = battle.objective
        ? `${battle.objective.label}: ${battle.objective.progress} of ${battle.objective.need}${battle.objective.done ? ', done' : ''}`
        : '';
    return h('section', { class: 'bk-battle', 'aria-label': 'Battle', dataset: { bkFrame: battle.frame || 'fight', bkRound: String(battle.round ?? '') } }, [
        sectionTitle(`${frameLabel(battle.frame)}: ${battle.name}`),
        h('p', { class: 'bk-battle-round', text: `Round ${battle.round} of ${battle.maxRounds}. ${POOL_LABELS[battle.pool] || 'Health'} is what you stand to lose.` }),
        warning ? h('p', { class: 'bk-battle-warning', role: 'note', text: warning }) : null,
        objective ? h('p', { class: 'bk-quiet', text: objective }) : null,
        h('div', { class: 'bk-battle-sides' }, [
            h('ul', { class: 'bk-battle-list', 'aria-label': 'Your side' }, party.map(actor => actorRow(actor, battle, options))),
            h('ul', { class: 'bk-battle-list', 'aria-label': 'The other side' }, foes.map(actor => actorRow(actor, battle))),
        ]),
        (battle.intents || []).length
            ? h('div', { class: 'bk-battle-intents' }, [
                h('strong', { text: 'Coming next' }),
                h('ul', { class: 'bk-journal-list' }, battle.intents.map(intent => h('li', {
                    text: Number(intent.harm) > 0 ? `${intent.label} About ${intent.harm} harm.` : intent.label,
                }))),
            ])
            : null,
    ]);
}
