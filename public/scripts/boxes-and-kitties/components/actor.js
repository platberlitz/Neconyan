import { setImageSource } from '../../loaded-images.js';
import { h, icon } from '../ui.js';
import { actorIcon, actorStateOf, actorStateWord, frameCopy, stanceWord } from '../shared/battle-labels.js';
import { monogramOf } from '../shared/actor-art.js';
import { intentBadge } from './intent.js';

const pct = (now, max) => (Number(max) > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, Number(now) || 0) / Number(max)) * 100))) : 0);

function guardPips(actor, label) {
    const max = Number(actor.guardMax) || 0;
    if (max <= 0) return null;
    const cur = Math.max(0, Math.min(max, Number(actor.guard) || 0));
    return h('span', { class: 'bk-guard', role: 'img', 'aria-label': `${label} ${cur} of ${max}` },
        Array.from({ length: max }, (_, i) => h('span', { class: i < cur ? 'is-on' : '' })));
}

function actorLabel(actor, battle, intent, names, copy, targeted) {
    const p = [actor.name];
    const w = actorStateWord(actor);
    if (w) p.push(w);
    p.push(`${copy.pool} ${Math.max(0, Number(actor.hp) || 0)} of ${actor.hpMax}`);
    if (Number(actor.guardMax) > 0) p.push(`${battle?.guardLabel || copy.guard} ${Math.max(0, Number(actor.guard) || 0)} of ${actor.guardMax}`);
    if (actor.stance) p.push(`${stanceWord(actor.stance)} stance`);
    if (actor.statuses?.length) p.push(actor.statuses.map(s => s.label).join(', '));
    if (intent) p.push(intent.targetId && names[intent.targetId] ? `Next: ${intent.label} at ${names[intent.targetId]}` : `Next: ${intent.label}`);
    if (targeted) p.push('Selected target');
    return p.join('. ');
}

export function actorToken(actor, opts = {}) {
    const {
        battle = null, intent = null, names = {}, kittyless = false, chip = false, compact = false,
        onInspect = null, onTarget = null, art = null, spriteUrl = '', targetable = false, targeted = false, speaking = false,
    } = opts;
    const state = actorStateOf(actor), frame = battle?.frame || 'fight', copy = frameCopy(frame);
    const statuses = actor.statuses || [], word = actorStateWord(actor), hpNow = Math.max(0, Number(actor.hp) || 0);
    const url = art?.url || spriteUrl || '', focal = art?.focal || { x: 50, y: 20, framing: 'standing' }, monogram = art?.monogram || monogramOf(actor.name);

    const fallback = () => h('span', { class: 'bk-bust-motion bk-bust-fallback', 'aria-hidden': 'true' }, [
        h('span', { class: 'bk-monogram', text: monogram }), icon(actorIcon(actor, { kittyless })),
    ]);
    let med = null;
    const portrait = url ? h('span', { class: 'bk-bust-motion' }, [(() => {
        const img = h('img', {
            class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false',
            onerror: () => {
                if (!med) return;
                med.dataset.bkHasSprite = 'false';
                med.dataset.bkFraming = 'monogram';
                portrait.replaceWith(fallback());
            },
        });
        setImageSource(img, url);
        return img;
    })()]) : fallback();

    const tags = [
        actor.kind === 'member' && actor.stance ? h('span', { class: 'bk-stance-pill', dataset: { bkStance: actor.stance }, text: stanceWord(actor.stance) }) : null,
        statuses.length ? h('span', { class: 'bk-status-count', title: statuses.map(s => s.label).join(', '), text: `${statuses.length} ${statuses.length === 1 ? 'effect' : 'effects'}` }) : null,
        targeted ? h('span', { class: 'bk-target-pill is-chosen', text: 'Target' }) : targetable ? h('span', { class: 'bk-target-pill', text: 'Tap to target' }) : null,
        word ? h('span', { class: 'bk-actor-word', text: word }) : null,
    ].filter(Boolean);

    const tf = v => (v ? 'true' : 'false');
    med = h('span', {
        class: 'bk-medallion',
        dataset: { bkHasSprite: tf(url), bkFraming: url ? (focal.framing || 'standing') : 'monogram' },
        style: `--bk-focal-x:${Number(focal.x ?? 50)}%;--bk-focal-y:${Number(focal.y ?? 20)}%`,
    }, [portrait, state === 'dead' ? h('span', { class: 'bk-ribbon', text: 'Fallen' }) : null]);

    const btn = h('button', {
        type: 'button', class: 'bk-actor-token',
        'aria-label': actorLabel(actor, battle, intent, names, copy, targeted),
        'aria-pressed': targetable ? tf(targeted) : undefined,
        onclick: () => (targetable && onTarget ? onTarget(actor.id) : onInspect?.(actor.id)),
    }, [
        med,
        h('span', { class: 'bk-actor-text' }, [
            h('span', { class: 'bk-actor-name', 'data-i18n-ignore': 'true', text: actor.name }),
            h('span', { class: 'bk-actor-health' }, [
                h('span', { class: 'bk-meter', 'aria-hidden': 'true' }, [h('span', { class: 'bk-meter-fill', style: `--bk-fill:${pct(hpNow, actor.hpMax)}%` })]),
                h('span', { class: 'bk-num', text: `${hpNow}/${actor.hpMax}` }),
            ]),
            guardPips(actor, battle?.guardLabel || copy.guard),
            tags.length ? h('span', { class: 'bk-actor-tags' }, tags) : null,
        ]),
    ]);

    return h('li', {
        class: `bk-actor${chip || compact ? ' bk-actor-chip' : ''}`,
        dataset: {
            actorId: actor.id, bkSide: actor.side === 'party' ? 'party' : 'foe', bkKind: actor.kind || 'enemy',
            bkActorState: state, bkTargetable: tf(targetable), bkTargeted: tf(targeted), bkSpeaking: tf(speaking),
        },
    }, [btn, intent ? intentBadge(intent, names, { frame }) : null]);
}
