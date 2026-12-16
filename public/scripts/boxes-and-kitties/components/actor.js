import { setImageSource } from '../../loaded-images.js';
import { h, icon } from '../ui.js';
import { actorIcon, actorStateOf, actorStateWord, frameCopy, stanceWord } from '../shared/battle-labels.js';
import { monogramOf } from '../shared/actor-art.js';
import { intentBadge } from './intent.js';

const pct = (n, m) => (Number(m) > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, Number(n) || 0) / Number(m)) * 100))) : 0);
const tf = v => (v ? 'true' : 'false');
let fitMod = null;

export function fitBust(...args) {
    if (fitMod) return fitMod.fitBattleBust(...args);
    import('./bust-fit.js').then((m) => { fitMod = m; if (args[1]?.isConnected) m.fitBattleBust(...args); }).catch(() => {});
}
export const releaseFits = () => fitMod?.fitBattleBust();

function guardPips(a, label) {
    const max = Number(a.guardMax) || 0;
    if (max <= 0) return null;
    const cur = Math.max(0, Math.min(max, Number(a.guard) || 0));
    return h('span', { class: 'bk-guard', role: 'img', 'aria-label': `${label} ${cur} of ${max}` }, Array.from({ length: max }, (_, i) => h('span', { class: i < cur ? 'is-on' : '' })));
}

function actorLabel(a, b, intent, names, copy, targeted) {
    const p = [a.name], w = actorStateWord(a);
    if (w) p.push(w);
    p.push(`${copy.pool} ${Math.max(0, Number(a.hp) || 0)} of ${a.hpMax}`);
    if (Number(a.guardMax) > 0) p.push(`${b?.guardLabel || copy.guard} ${Math.max(0, Number(a.guard) || 0)} of ${a.guardMax}`);
    if (a.stance) p.push(`${stanceWord(a.stance)} stance`);
    if (a.statuses?.length) p.push(a.statuses.map(s => s.label).join(', '));
    if (intent) p.push(intent.targetId && names[intent.targetId] ? `Next: ${intent.label} at ${names[intent.targetId]}` : `Next: ${intent.label}`);
    if (targeted) p.push('Selected target');
    return p.join('. ');
}

export function actorToken(a, opts = {}) {
    const { battle = null, intent = null, names = {}, kittyless = false, chip = false, compact = false, onInspect = null, onTarget = null, art = null, spriteUrl = '', targetable = false, targeted = false, speaking = false } = opts;
    const state = actorStateOf(a), frame = battle?.frame || 'fight', copy = frameCopy(frame);
    const statuses = a.statuses || [], word = actorStateWord(a), hpNow = Math.max(0, Number(a.hp) || 0);
    const url = art?.url || spriteUrl || '', focal = art?.focal || { x: 50, y: 20, framing: 'standing' }, mono = art?.monogram || monogramOf(a.name);
    const fallback = () => h('span', { class: 'bk-bust-motion bk-bust-fallback', 'aria-hidden': 'true' }, [h('span', { class: 'bk-monogram', text: mono }), icon(actorIcon(a, { kittyless }))]);
    let med = null, img = null;
    const portrait = url ? h('span', { class: 'bk-bust-motion' }, [(() => {
        img = h('img', { class: 'bk-actor-sprite', alt: '', decoding: 'async', draggable: 'false', onerror: () => { if (!med) return; med.dataset.bkHasSprite = 'false'; med.dataset.bkFraming = 'monogram'; portrait.replaceWith(fallback()); } });
        setImageSource(img, url);
        return img;
    })()]) : fallback();
    const tags = [
        a.kind === 'member' && a.stance ? h('span', { class: 'bk-stance-pill', dataset: { bkStance: a.stance }, text: stanceWord(a.stance) }) : null,
        statuses.length ? h('span', { class: 'bk-status-count', title: statuses.map(s => s.label).join(', '), text: `${statuses.length} ${statuses.length === 1 ? 'effect' : 'effects'}` }) : null,
        targeted ? h('span', { class: 'bk-target-pill is-chosen', text: 'Target' }) : targetable ? h('span', { class: 'bk-target-pill', text: 'Tap to target' }) : null,
        word ? h('span', { class: 'bk-actor-word', text: word }) : null,
    ].filter(Boolean);
    med = h('span', { class: 'bk-medallion', dataset: { bkHasSprite: tf(url), bkFraming: url ? (focal.framing || 'standing') : 'monogram' }, style: `--bk-focal-x:${Number(focal.x ?? 50)}%;--bk-focal-y:${Number(focal.y ?? 20)}%` }, [portrait, state === 'dead' ? h('span', { class: 'bk-ribbon', text: 'Fallen' }) : null]);
    if (img) fitBust(img, med, url, focal);
    const btn = h('button', { type: 'button', class: 'bk-actor-token', 'aria-label': actorLabel(a, battle, intent, names, copy, targeted), 'aria-pressed': targetable ? tf(targeted) : undefined, onclick: () => (targetable && onTarget ? onTarget(a.id) : onInspect?.(a.id)) }, [
        med,
        h('span', { class: 'bk-actor-text' }, [
            h('span', { class: 'bk-actor-name', 'data-i18n-ignore': 'true', text: a.name }),
            h('span', { class: 'bk-actor-health' }, [h('span', { class: 'bk-meter', 'aria-hidden': 'true' }, [h('span', { class: 'bk-meter-fill', style: `--bk-fill:${pct(hpNow, a.hpMax)}%` })]), h('span', { class: 'bk-num', text: `${hpNow}/${a.hpMax}` })]),
            guardPips(a, battle?.guardLabel || copy.guard),
            tags.length ? h('span', { class: 'bk-actor-tags' }, tags) : null,
        ]),
    ]);
    return h('li', { class: `bk-actor${chip || compact ? ' bk-actor-chip' : ''}`, dataset: { actorId: a.id, bkSide: a.side === 'party' ? 'party' : 'foe', bkKind: a.kind || 'enemy', bkActorState: state, bkTargetable: tf(targetable), bkTargeted: tf(targeted), bkSpeaking: tf(speaking) } }, [btn, intent ? intentBadge(intent, names, { frame }) : null]);
}
