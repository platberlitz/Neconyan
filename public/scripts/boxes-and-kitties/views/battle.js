import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, h, icon, sectionTitle } from '../ui.js';
import { actorToken } from '../components/actor.js';
import { stancePicker, vitalBar } from '../components/battle.js';
import { battleReport, reportBeats as buildReportBeats } from '../components/battle-report.js';
import { intentBadge } from '../components/intent.js';
import { partyStrip } from '../components/party-strip.js';
import { cooldownList, decorateCard, inertPower } from '../components/power-card.js';
import { roundDial } from '../components/round-dial.js';
import {
    DECK_FILTERS, actorStateOf, actorStateWord, cardGroup, cardGroupsFor,
    chaseLeadText, exitLine, frameCopy, harmRangeText, intentSentence, isExitCard,
} from '../shared/battle-labels.js';
import { bandLabel, roleLabel, stanceLabel } from '../shared/core-labels.js';
import { resolveActorArt } from '../shared/actor-art.js';
import { fitBattleBust } from '../components/bust-fit.js';

export const DECK_PHONE_CARDS = 6;
const PHONE_FOES = 3;
const ORDER_LIMIT = 5;

const namesOf = b => Object.fromEntries((b?.actors || []).map(a => [a.id, a.name]));
const intentsOf = b => Object.fromEntries((b?.intents || []).map(i => [i.enemyId, i]));
const standing = a => actorStateOf(a) === 'up';
const targetIdOf = c => c?.card?.targetId || c?.card?.memberId || '';
const groupKeyOf = c => c?.card?.groupId || c?.id || '';
const statusWords = a => (a.statuses || []).map(s => (Number(s.rounds) > 0 ? `${s.label} (${s.rounds} ${s.rounds === 1 ? 'round' : 'rounds'})` : s.label));

function warningLine(b) {
    if (Number(b.escalation) > 0) {
        if (b.frame === 'showdown') return 'The room is turning tense: Doom rises each round and scrutiny bites harder.';
        if (b.frame === 'chase') return 'The pace is punishing: Doom rises each round and pursuit closes faster.';
        return 'The fight is turning: Doom rises every round and the enemy hits harder.';
    }
    return b.escalatesNext ? 'From next round, Doom rises every round.' : '';
}

const objectiveLine = b => (b.objective ? `${b.objective.label}: ${b.objective.progress} of ${b.objective.need}${b.objective.done ? ', done' : ''}` : '');

const RESULT_WORDS = Object.freeze({
    victory: 'Victory', escaped: 'Escaped', withdrew: 'Withdrew', yielded: 'Yielded',
    surrendered: 'Surrendered', broken: 'Broken', defeat: 'Defeat', settled: 'Settled',
});
const battleOf = v => v?.state?.battle || (v?.state?.phase === 'narrating' && v.state.battleClose) || null;
const motionReduced = () => Boolean(
    (typeof document !== 'undefined' && document.body?.classList?.contains('reduced-motion'))
    || (typeof globalThis !== 'undefined' && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches),
);

export function createBattleView({ kittyless = false, onStance = null, onSheet = null, onChoose = null } = {}) {
    let view = null;
    let options = { stances: {}, choosing: false };
    let inspectId = null;
    let filter = 'all';
    let foesOpen = false;
    let expandedKey = '';
    let expanded = false;
    let offeredAll = [];
    let previewGroupKey = '';
    let previewChoiceId = '';
    let previewSlot = null;
    let deckEl = null;
    let liveSpeaker = null;
    let lastCueKey = '';
    let cueTimer = null;
    let battleMotion = null;
    let battleMotionLoading = null;

    const stage = h('section', { class: 'bk-battle', 'aria-label': 'Battle' });
    const side = h('aside', { class: 'bk-side bk-battle-sheet', 'aria-label': 'Battle sheet' });

    const variantsFor = key => (key ? offeredAll.filter(c => groupKeyOf(c) === key) : []);
    const activePreview = () => (previewChoiceId ? offeredAll.find(c => c.id === previewChoiceId) || null : null);
    const artForActor = actor => resolveActorArt(view, actor, { battle: true, respectStagePersona: true });
    const canPickStance = actor => options.choosing && actor.kind === 'member' && standing(actor) && typeof onStance === 'function';

    function previewTargets() {
        const active = activePreview();
        if (!active) return { ids: null, current: '' };
        const ids = new Set(variantsFor(previewGroupKey).map(targetIdOf).filter(Boolean));
        return { ids: ids.size ? ids : null, current: targetIdOf(active) };
    }

    function inspect(id) {
        inspectId = inspectId === id ? null : id;
        drawStage();
        stage.querySelector(inspectId ? '.bk-inspect-close' : `.bk-actor[data-actor-id='${id}'] .bk-actor-token`)?.focus?.();
    }

    function closeInspect() {
        const id = inspectId;
        inspectId = null;
        drawStage();
        if (id) stage.querySelector(`.bk-actor[data-actor-id='${id}'] .bk-actor-token`)?.focus?.();
    }

    function selectTarget(actorId) {
        if (!previewGroupKey || !actorId) return;
        const match = variantsFor(previewGroupKey).find(c => targetIdOf(c) === actorId);
        if (!match) return;
        previewChoiceId = match.id;
        drawStage();
        drawPreview();
    }

    function preview(choice) {
        if (!choice || !options.choosing) return;
        previewGroupKey = groupKeyOf(choice);
        previewChoiceId = choice.id;
        inspectId = null;
        drawStage();
        drawPreview();
        previewSlot?.querySelector('.bk-preview-confirm')?.focus?.({ preventScroll: true });
    }

    function clearPreview({ focusPlaque = false } = {}) {
        const prev = previewChoiceId;
        previewGroupKey = '';
        previewChoiceId = '';
        drawStage();
        drawPreview();
        if (focusPlaque && prev && deckEl) deckEl.querySelector(`.bk-plaque[data-choice-id="${CSS.escape(prev)}"]`)?.focus?.({ preventScroll: true });
    }

    function inspectSheet(battle) {
        const actor = (battle.actors || []).find(a => a.id === inspectId);
        if (!actor) return null;
        const frame = battle.frame || 'fight';
        const copy = frameCopy(frame);
        const names = namesOf(battle);
        const intent = intentsOf(battle)[actor.id];
        const word = actorStateWord(actor);
        const statuses = statusWords(actor);
        const art = artForActor(actor);
        let thumb = null;
        if (art.url) {
            const img = h('img', { class: 'bk-inspect-portrait', alt: '', decoding: 'async', draggable: 'false' });
            setImageSource(img, art.url);
            thumb = h('span', { class: 'bk-inspect-thumb', style: `--bk-focal-x: ${Number(art.focal?.x ?? 50)}%; --bk-focal-y: ${Number(art.focal?.y ?? 20)}%` }, [img]);
        }
        const role = actor.kind === 'pc' ? 'You' : actor.kind === 'member' ? roleLabel(actor.role) : '';
        return h('div', {
            class: 'bk-inspect', role: 'dialog', 'aria-label': `${actor.name}: details`,
            dataset: { bkSide: actor.side === 'party' ? 'party' : 'foe' },
            onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); closeInspect(); } },
        }, [
            h('div', { class: 'bk-inspect-head' }, [
                thumb,
                h('div', { class: 'bk-inspect-title' }, [
                    h('strong', { class: 'bk-inspect-name', 'data-i18n-ignore': 'true', text: actor.name }),
                    role ? h('span', { class: 'bk-quiet', text: role }) : null,
                ]),
                button('Close', { iconName: 'fa-xmark', className: 'bk-inspect-close', onclick: closeInspect }),
            ]),
            vitalBar(copy.pool, actor.hp, actor.hpMax, 'health'),
            Number(actor.guardMax) > 0 ? vitalBar(battle.guardLabel || copy.guard, actor.guard, actor.guardMax, 'guard') : null,
            actor.resource ? vitalBar(actor.resource.label, actor.resource.cur, actor.resource.max, 'resource') : null,
            word ? h('p', { class: 'bk-inspect-state', text: word }) : null,
            statuses.length ? h('p', { text: `Conditions: ${statuses.join(', ')}.` }) : h('p', { class: 'bk-quiet', text: 'No conditions.' }),
            actor.weak?.length ? h('p', { text: `Weak to ${actor.weak.join(', ')}.` }) : null,
            actor.resist?.length ? h('p', { text: `Resists ${actor.resist.join(', ')}.` }) : null,
            intent ? h('p', { class: 'bk-inspect-intent' }, [intentBadge(intent, names, { frame }), h('span', { text: intentSentence(intent, names) })]) : null,
            canPickStance(actor) ? stancePicker(actor, options.stances?.[actor.id], onStance) : null,
            actor.kind === 'member' && !canPickStance(actor) && actor.stance ? h('p', { class: 'bk-quiet', text: `${stanceLabel(actor.stance)} stance.` }) : null,
        ]);
    }

    function chaseTrack(b) {
        if (b.frame !== 'chase' || !b.chaseLead) return null;
        const { partyPct = 50, foePct = 50 } = b.chaseLead;
        return h('div', { class: 'bk-chase-lead', role: 'region', 'aria-label': 'Stamina lead' }, [
            h('span', { class: 'bk-chase-label', text: 'Stamina lead' }),
            h('span', {
                class: 'bk-chase-bar', role: 'meter', 'aria-label': 'Stamina lead',
                'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(partyPct),
                style: `--bk-lead-party: ${partyPct}%; --bk-lead-foe: ${foePct}%`,
            }, [h('span', { class: 'bk-chase-fill-party' }), h('span', { class: 'bk-chase-fill-foe' })]),
            h('strong', { class: 'bk-chase-delta bk-num', text: chaseLeadText(b.chaseLead) }),
        ]);
    }

    function orderStrip(b) {
        const order = Array.isArray(b.likelyOrder) ? b.likelyOrder : [];
        if (!order.length) return null;
        const byId = Object.fromEntries((b.actors || []).map(a => [a.id, a]));
        const items = order.slice(0, ORDER_LIMIT).map(id => byId[id]).filter(Boolean);
        if (!items.length) return null;
        return h('div', { class: 'bk-order-strip bk-rail', role: 'group', 'aria-label': 'Likely order' }, [
            h('span', { class: 'bk-order-label', text: 'Likely order' }),
            ...items.map((a, i) => h('span', {
                class: 'bk-order-pip', 'data-i18n-ignore': 'true',
                dataset: { bkSide: a.side === 'party' ? 'party' : 'foe', bkFirst: String(i === 0), bkSpeaking: String(liveSpeaker?.actorId === a.id) },
                text: a.name.split(/\s+/)[0],
            })),
        ]);
    }

    function speakerCutout(b) {
        if (!liveSpeaker?.name) return null;
        const actor = (b.actors || []).find(a => a.id === liveSpeaker.actorId) || null;
        const art = actor ? artForActor(actor) : (liveSpeaker.portraitUrl ? { url: liveSpeaker.portraitUrl, focal: { x: 50, y: 20 } } : null);
        let portrait = null;
        if (art?.url) {
            const img = h('img', { class: 'bk-speaker-img', alt: '', decoding: 'async', draggable: 'false' });
            setImageSource(img, art.url);
            portrait = h('span', { class: 'bk-speaker-frame', style: `--bk-focal-x: ${Number(art.focal?.x ?? 50)}%; --bk-focal-y: ${Number(art.focal?.y ?? 20)}%` }, [img]);
            fitBattleBust(img, portrait, art.url, art.focal);
        }
        return h('div', { class: 'bk-battle-speaker', dataset: { bkSide: actor?.side === 'party' ? 'party' : 'foe' }, 'aria-live': 'polite' }, [
            portrait,
            h('span', { class: 'bk-speaker-copy' }, [
                h('strong', { class: 'bk-speaker-name', 'data-i18n-ignore': 'true', text: liveSpeaker.name }),
                liveSpeaker.line ? h('span', { class: 'bk-speaker-line', 'data-i18n-ignore': 'true', text: liveSpeaker.line }) : null,
            ]),
        ]);
    }

    function foeRow(b, names, intents, targetState) {
        const foes = (b.actors || []).filter(a => a.side !== 'party');
        const tokens = foes.map((a, i) => {
            const tok = actorToken(a, {
                battle: b, intent: intents[a.id] ?? null, names, kittyless,
                onInspect: inspect, onTarget: selectTarget, art: artForActor(a),
                targetable: Boolean(targetState.ids?.has(a.id)),
                targeted: Boolean(targetState.current && targetState.current === a.id),
                speaking: Boolean(liveSpeaker?.actorId && liveSpeaker.actorId === a.id),
            });
            if (i >= PHONE_FOES && foes.length > PHONE_FOES) tok.dataset.bkFold = 'true';
            return tok;
        });
        if (foes.length > PHONE_FOES) {
            const folded = foes.slice(PHONE_FOES);
            tokens.push(h('li', { class: 'bk-actor bk-foe-more', dataset: { bkSide: 'foe', bkActorState: 'up' } }, [h('button', {
                type: 'button', class: 'bk-actor-token', 'aria-expanded': String(foesOpen),
                'aria-label': `${foesOpen ? 'Fold' : 'Show'} ${folded.length} more: ${folded.map(a => [a.name, intents[a.id]?.label].filter(Boolean).join(', ')).join('; ')}`,
                onclick: () => { foesOpen = !foesOpen; drawStage(); },
            }, [h('span', { class: 'bk-medallion', dataset: { bkHasSprite: 'false' } }, [h('span', { class: 'bk-num', text: foesOpen ? '−' : `+${folded.length}` })])])]));
        }
        return h('ul', { class: 'bk-actor-row', 'aria-label': 'The other side', dataset: { bkSide: 'foe', bkOpen: String(foesOpen) } }, tokens);
    }

    function syncBattleMotion(b) {
        if (!b) return;
        const root = typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById('bk-root') : null;
        if (battleMotion) { battleMotion.update({ stage, battle: b }); return; }
        battleMotionLoading ??= import('../components/stage-motion.js').then(({ createBattleMotion }) => {
            battleMotion = createBattleMotion(root);
            battleMotion.update({ stage, battle: b, isInitial: true });
        }).catch(() => { battleMotionLoading = null; });
    }

    function applyCues(b) {
        const key = `${b.encounterId || ''}:${b.round ?? ''}:${b.result || ''}`;
        if (key === lastCueKey) return;
        lastCueKey = key;
        if (cueTimer) { clearTimeout(cueTimer); cueTimer = null; }
        const cues = b.cues && typeof b.cues === 'object' ? Object.entries(b.cues) : [];
        if (!cues.length || motionReduced()) return;
        for (const [id, cue] of cues) {
            const node = stage.querySelector(`.bk-actor[data-actor-id='${id}']`);
            if (node) node.dataset.bkCue = cue;
        }
        cueTimer = setTimeout(() => {
            cueTimer = null;
            for (const n of stage.querySelectorAll('.bk-actor[data-bk-cue]')) delete n.dataset.bkCue;
        }, 420);
    }

    function outcomeBanner(b) {
        if (!b.result) return null;
        return h('span', { class: 'bk-battle-outcome', role: 'status', dataset: { bkResult: b.result }, text: RESULT_WORDS[b.result] || b.result });
    }

    function drawStage() {
        const b = battleOf(view);
        if (!b) return;
        const frame = b.frame || 'fight';
        const copy = frameCopy(frame);
        const names = namesOf(b);
        const intents = intentsOf(b);
        const warning = warningLine(b);
        const objective = objectiveLine(b);
        const targetState = previewTargets();
        stage.dataset.bkFrame = frame;
        stage.dataset.bkRound = String(b.round ?? '');
        stage.dataset.bkClosing = String(Boolean(b.result));
        stage.dataset.bkInspecting = String(Boolean(inspectId));
        stage.dataset.bkPreviewing = String(Boolean(previewChoiceId));
        const prev = [...stage.childNodes];
        const bgUrl = view?.art?.sceneBg || '';
        let bgImg = null;
        if (bgUrl) {
            bgImg = h('img', { class: 'bk-stage-bg', alt: '', decoding: 'async', draggable: 'false' });
            setImageSource(bgImg, bgUrl);
        }
        const focus = view?.art?.backdropFocus || { x: 50, y: 50 };
        const plate = h('div', {
            class: 'bk-battle-plate',
            dataset: { bkHasArt: String(Boolean(bgImg)), bkFrame: frame },
            style: `--bk-focus-x: ${Number(focus.x ?? 50)}%; --bk-focus-y: ${Number(focus.y ?? 50)}%`,
        }, [
            bgImg,
            h('div', { class: 'bk-stage-tint', 'aria-hidden': 'true' }),
            h('div', { class: 'bk-battle-head' }, [
                h('div', { class: 'bk-battle-heading' }, [
                    h('span', { class: 'bk-frame-badge', dataset: { bkFrame: frame }, text: copy.title }),
                    h('h2', { class: 'bk-battle-title bk-heading', 'data-i18n-ignore': 'true', text: b.name }),
                ]),
                roundDial(b),
            ]),
            chaseTrack(b),
            foeRow(b, names, intents, targetState),
            h('div', { class: 'bk-ground' }, [outcomeBanner(b), speakerCutout(b)].filter(Boolean)),
            partyStrip(b, {
                names, kittyless, onInspect: inspect, onTarget: selectTarget, artForActor,
                targetableIds: targetState.ids, targetedId: targetState.current, speakingId: liveSpeaker?.actorId || '',
            }),
            inspectSheet(b),
        ]);
        const nextNodes = [
            plate,
            orderStrip(b),
            warning || objective ? h('div', { class: 'bk-battle-notes' }, [
                warning ? h('p', { class: 'bk-battle-warning', role: 'note', text: warning }) : null,
                objective ? h('p', { class: 'bk-quiet', text: objective }) : null,
            ]) : null,
        ].filter(Boolean);
        keepLoadedImages(prev, nextNodes);
        stage.replaceChildren(...nextNodes);
        syncBattleMotion(b);
        applyCues(b);
    }

    function drawSide() {
        const b = battleOf(view);
        if (!b) return;
        const copy = frameCopy(b.frame);
        const pc = (b.actors || []).find(a => a.kind === 'pc');
        const party = (b.actors || []).filter(a => a.kind === 'member');
        const statuses = pc ? statusWords(pc) : [];
        side.replaceChildren(...[
            h('div', { class: 'bk-battle-sheet-head' }, [
                sectionTitle(pc?.name ? `You: ${pc.name}` : 'You'),
                typeof onSheet === 'function' ? button('Campaign sheet', { iconName: 'fa-scroll', className: 'bk-sheet-switch', onclick: onSheet }) : null,
            ]),
            pc ? vitalBar(copy.pool, pc.hp, pc.hpMax, 'health') : null,
            pc && Number(pc.guardMax) > 0 ? vitalBar(b.guardLabel || copy.guard, pc.guard, pc.guardMax, 'guard') : null,
            pc?.resource ? vitalBar(pc.resource.label, pc.resource.cur, pc.resource.max, 'resource') : null,
            statuses.length ? h('div', { class: 'bk-statuses' }, statuses.map(w => h('span', { class: 'bk-chip', text: w }))) : h('p', { class: 'bk-quiet', text: 'No conditions.' }),
            cooldownList(pc, view.state.powers?.cards || []),
            party.length ? h('div', { class: 'bk-battle-party' }, [
                sectionTitle('Your party'),
                h('ul', { class: 'bk-battle-party-list', 'aria-label': 'Party' }, party.map(a => h('li', {
                    class: 'bk-battle-member', dataset: { memberId: a.id, bkActorState: actorStateOf(a) },
                }, [
                    h('div', { class: 'bk-battle-member-head' }, [
                        h('strong', { 'data-i18n-ignore': 'true', text: a.name }),
                        h('span', { class: 'bk-quiet', text: [roleLabel(a.role), `${copy.pool} ${Math.max(0, Number(a.hp) || 0)} of ${a.hpMax}`, actorStateWord(a)].filter(Boolean).join(' · ') }),
                    ]),
                    canPickStance(a) ? stancePicker(a, options.stances?.[a.id], onStance) : h('span', { class: 'bk-quiet', text: a.stance ? `${stanceLabel(a.stance)} stance` : '' }),
                ]))),
            ]) : null,
        ].filter(Boolean));
    }

    function drawPreview() {
        if (!previewSlot) return;
        const active = activePreview();
        const b = view?.state?.battle;
        if (deckEl) {
            for (const n of deckEl.querySelectorAll('.bk-plaque')) {
                const hit = Boolean(active && (n.dataset.choiceId === active.id || n.dataset.bkGroupKey === previewGroupKey));
                n.dataset.bkPreviewSelected = String(hit);
                n.setAttribute('aria-pressed', String(hit));
            }
        }
        if (!active || !b || !options.choosing) {
            previewSlot.hidden = true;
            previewSlot.replaceChildren();
            return;
        }
        const frame = b.frame || 'fight';
        const names = namesOf(b);
        const variants = variantsFor(previewGroupKey);
        const tid = targetIdOf(active);
        const targetName = tid ? (names[tid] || '') : '';
        const meta = [Number.isFinite(active.chance) ? `${active.chance}%` : '', active.band ? bandLabel(active.band) : '', harmRangeText(active.card?.harmRange, frame)].filter(Boolean);
        const exitNote = isExitCard(active.card) ? exitLine(active.card, frame) : '';
        const deadly = active.risk === 'deadly';
        const targetRow = variants.length > 1
            ? h('div', { class: 'bk-preview-targets bk-rail', role: 'group', 'aria-label': 'Choose target' }, variants.map(v => {
                const id = targetIdOf(v);
                return h('button', {
                    type: 'button', class: 'bk-target-chip', 'aria-pressed': String(v.id === active.id),
                    dataset: { bkTargetId: id }, onclick: () => selectTarget(id),
                }, [h('span', { 'data-i18n-ignore': 'true', text: names[id] || 'Target' }), Number.isFinite(v.chance) ? h('strong', { class: 'bk-num', text: `${v.chance}%` }) : null]);
            }))
            : targetName ? h('p', { class: 'bk-preview-target-line' }, [h('span', { class: 'bk-quiet', text: 'Target: ' }), h('strong', { 'data-i18n-ignore': 'true', text: targetName })]) : null;
        previewSlot.hidden = false;
        previewSlot.replaceChildren(h('div', { class: 'bk-preview-bar', role: 'region', 'aria-label': 'Move preview', dataset: { bkDeadly: String(deadly) } }, [
            h('div', { class: 'bk-preview-head' }, [
                h('div', { class: 'bk-preview-summary' }, [
                    h('strong', { class: 'bk-preview-title', text: active.text }),
                    meta.length ? h('span', { class: 'bk-preview-meta', text: meta.join(' · ') }) : null,
                ]),
                deadly ? h('span', { class: 'bk-deadly', text: 'Deadly' }) : null,
            ]),
            targetRow,
            exitNote ? h('p', { class: 'bk-quiet bk-preview-note', text: exitNote }) : null,
            h('div', { class: 'bk-preview-actions' }, [
                button(deadly ? 'Confirm deadly move' : 'Confirm move', {
                    variant: 'primary', iconName: 'fa-check', className: 'bk-preview-confirm', dataset: { bkConfirmMove: 'true' },
                    onclick: () => {
                        const chosen = activePreview();
                        if (!chosen || typeof onChoose !== 'function') return;
                        previewGroupKey = '';
                        previewChoiceId = '';
                        drawStage();
                        drawPreview();
                        onChoose(chosen, { confirmed: true });
                    },
                }),
                button('Back', { iconName: 'fa-arrow-left', className: 'bk-preview-cancel', onclick: () => clearPreview({ focusPlaque: true }) }),
            ]),
        ]));
    }

    function update(next, nextOptions = {}) {
        view = next;
        options = { stances: {}, choosing: false, ...nextOptions };
        const b = battleOf(view);
        if (inspectId && !(b?.actors || []).some(a => a.id === inspectId)) inspectId = null;
        if (!options.choosing) { previewGroupKey = ''; previewChoiceId = ''; }
        drawStage();
        drawSide();
        drawPreview();
    }

    function deck(next, entries, setKey, allChoices = null) {
        const b = next?.state?.battle;
        const frame = b?.frame || 'fight';
        const powers = next?.state?.powers?.cards || [];
        offeredAll = Array.isArray(allChoices) && allChoices.length ? allChoices : entries.map(e => e.choice);
        if (setKey !== expandedKey) { expandedKey = setKey; expanded = false; previewGroupKey = ''; previewChoiceId = ''; }
        for (const { choice, node } of entries) {
            decorateCard(node, choice, { powers, battle: b });
            node.dataset.bkGroupKey = groupKeyOf(choice);
        }
        const offeredPowers = new Set(entries.map(e => e.choice.card?.powerId).filter(Boolean));
        const inert = powers.filter(p => !offeredPowers.has(p.id)).map(p => inertPower(p, b));
        const group = h('div', { class: 'bk-plaques bk-deck', role: 'group', 'aria-label': 'Battle moves', dataset: { bkFilter: filter, bkFrame: frame } });
        if (expanded) group.dataset.bkExpanded = 'true';
        let shown = 0;
        group.append(...cardGroupsFor(frame).map(({ id, label }) => {
            const cards = entries.filter(e => cardGroup(e.choice.card) === id).sort((a, z) => Number(isExitCard(a.choice.card)) - Number(isExitCard(z.choice.card))).map(e => e.node);
            const extras = id === 'powers' ? inert : [];
            if (!cards.length && !extras.length) return null;
            for (const n of cards) { if (shown >= DECK_PHONE_CARDS) n.dataset.bkExtra = 'true'; shown += 1; }
            return h('div', { class: 'bk-deck-group', role: 'group', 'aria-label': label, dataset: { bkGroup: id } }, [
                h('div', { class: 'bk-deck-title', 'aria-hidden': 'true' }, [h('span', { text: label })]),
                ...cards, ...extras,
            ]);
        }).filter(Boolean));
        deckEl = group;
        previewSlot = h('div', { class: 'bk-preview-slot', hidden: true });
        const filters = h('div', { class: 'bk-deck-filters bk-rail', role: 'group', 'aria-label': 'Show moves' }, DECK_FILTERS.map(entry => h('button', {
            type: 'button', class: 'bk-deck-filter', 'aria-pressed': String(entry.id === filter), dataset: { bkFilter: entry.id },
            onclick: () => {
                filter = entry.id;
                group.dataset.bkFilter = filter;
                for (const n of filters.querySelectorAll('.bk-deck-filter')) n.setAttribute('aria-pressed', String(n.dataset.bkFilter === filter));
            },
        }, [h('span', { text: entry.label })])));
        const hidden = Math.max(0, shown - DECK_PHONE_CARDS);
        const more = hidden && !expanded ? h('button', {
            type: 'button', class: 'bk-button bk-button-quiet bk-battle-more',
            onclick: () => { expanded = true; group.dataset.bkExpanded = 'true'; more.remove(); },
        }, [icon('fa-chevron-down'), h('span', { text: `${hidden} more ${hidden === 1 ? 'move' : 'moves'}` })]) : null;
        drawPreview();
        return [previewSlot, filters, group, more].filter(Boolean);
    }

    function resolveSpeaker(beat) {
        if (!beat || typeof beat !== 'object') return null;
        const b = battleOf(view);
        const actors = b?.actors || [];
        const rawId = beat.actorId || beat.speakerId || beat.speaker || '';
        const rawName = beat.speakerName || beat.name || '';
        const norm = s => String(s || '').trim().toLowerCase();
        const hit = actors.find(a => a.id === rawId || (rawId === 'pc' && a.kind === 'pc') || (rawId && a.gm === rawId) || (rawName && norm(a.name) === norm(rawName)));
        const name = hit?.name || rawName || (rawId === 'pc' ? (view?.persona?.name || view?.state?.sheet?.name || '') : '');
        if (!name) return null;
        const line = String(beat.line ?? beat.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 110);
        return { actorId: hit?.id || '', name, line, portraitUrl: beat.portraitUrl || beat.avatar || '', aside: beat.tag === 'aside' || beat.role === 'aside' };
    }

    return {
        stage, side, update, preview, clearPreview, deck,
        setSpeaker(sp) {
            const next = resolveSpeaker(sp);
            const same = next?.actorId === liveSpeaker?.actorId && next?.name === liveSpeaker?.name && next?.line === liveSpeaker?.line;
            if (same) return;
            liveSpeaker = next;
            if (battleOf(view)) drawStage();
        },
        report: (next, { short = false } = {}) => battleReport(battleOf(next)?.report, { short, callout: battleOf(next)?.report?.callout || null }),
        reportBeats: (next, ro = {}) => buildReportBeats(battleOf(next)?.report, { ...ro, callout: battleOf(next)?.report?.callout || null }),
        close() { previewGroupKey = ''; previewChoiceId = ''; liveSpeaker = null; lastCueKey = ''; if (cueTimer) { clearTimeout(cueTimer); cueTimer = null; } closeInspect(); battleMotion?.stop(); },
        destroy() { previewGroupKey = ''; previewChoiceId = ''; liveSpeaker = null; lastCueKey = ''; if (cueTimer) { clearTimeout(cueTimer); cueTimer = null; } closeInspect(); battleMotion?.destroy(); battleMotion = null; },
    };
}
