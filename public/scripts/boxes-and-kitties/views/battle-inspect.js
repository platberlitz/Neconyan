import { setImageSource } from '../../loaded-images.js';
import { button, h } from '../ui.js';
import { fitBust } from '../components/actor.js';
import { stancePicker, vitalBar } from '../components/battle.js';
import { intentBadge } from '../components/intent.js';
import { actorStateWord, frameCopy, intentSentence } from '../shared/battle-labels.js';
import { roleLabel, stanceLabel } from '../shared/core-labels.js';

const statusWords = a => (a.statuses || []).map(s => (Number(s.rounds) > 0 ? `${s.label} (${s.rounds} ${s.rounds === 1 ? 'round' : 'rounds'})` : s.label));

export function inspectSheet(battle, { actorId, artForActor, canPickStance, stances = {}, onStance, onClose }) {
    const actor = (battle.actors || []).find(a => a.id === actorId);
    if (!actor) return null;
    const frame = battle.frame || 'fight';
    const copy = frameCopy(frame);
    const names = Object.fromEntries((battle.actors || []).map(a => [a.id, a.name]));
    const intent = (battle.intents || []).find(i => i.enemyId === actor.id);
    const word = actorStateWord(actor);
    const statuses = statusWords(actor);
    const art = artForActor(actor);
    let thumb = null;
    if (art.url) {
        const img = h('img', { class: 'bk-inspect-portrait', alt: '', decoding: 'async', draggable: 'false' });
        setImageSource(img, art.url);
        thumb = h('span', { class: 'bk-inspect-thumb', style: `--bk-focal-x: ${Number(art.focal?.x ?? 50)}%; --bk-focal-y: ${Number(art.focal?.y ?? 20)}%` }, [img]);
        fitBust(img, thumb, art.url, art.focal);
    }
    const role = actor.kind === 'pc' ? 'You' : actor.kind === 'member' ? roleLabel(actor.role) : '';
    const pickable = canPickStance(actor);
    return h('div', {
        class: 'bk-inspect', role: 'dialog', 'aria-label': `${actor.name}: details`,
        dataset: { bkSide: actor.side === 'party' ? 'party' : 'foe' },
        onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } },
    }, [
        h('div', { class: 'bk-inspect-head' }, [
            thumb,
            h('div', { class: 'bk-inspect-title' }, [
                h('strong', { class: 'bk-inspect-name', 'data-i18n-ignore': 'true', text: actor.name }),
                role ? h('span', { class: 'bk-quiet', text: role }) : null,
            ]),
            button('Close', { iconName: 'fa-xmark', className: 'bk-inspect-close', onclick: onClose }),
        ]),
        vitalBar(copy.pool, actor.hp, actor.hpMax, 'health'),
        Number(actor.guardMax) > 0 ? vitalBar(battle.guardLabel || copy.guard, actor.guard, actor.guardMax, 'guard') : null,
        actor.resource ? vitalBar(actor.resource.label, actor.resource.cur, actor.resource.max, 'resource') : null,
        word ? h('p', { class: 'bk-inspect-state', text: word }) : null,
        statuses.length ? h('p', { text: `Conditions: ${statuses.join(', ')}.` }) : h('p', { class: 'bk-quiet', text: 'No conditions.' }),
        actor.weak?.length ? h('p', { text: `Weak to ${actor.weak.join(', ')}.` }) : null,
        actor.resist?.length ? h('p', { text: `Resists ${actor.resist.join(', ')}.` }) : null,
        intent ? h('p', { class: 'bk-inspect-intent' }, [intentBadge(intent, names, { frame }), h('span', { text: intentSentence(intent, names) })]) : null,
        pickable ? stancePicker(actor, stances[actor.id], onStance) : null,
        actor.kind === 'member' && !pickable && actor.stance ? h('p', { class: 'bk-quiet', text: `${stanceLabel(actor.stance)} stance.` }) : null,
    ]);
}
