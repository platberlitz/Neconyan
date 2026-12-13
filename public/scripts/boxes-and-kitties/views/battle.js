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
    CARD_GROUPS,
    DECK_FILTERS,
    actorStateOf,
    actorStateWord,
    cardGroup,
    intentSentence,
    isExitCard,
    poolLabel,
} from '../shared/battle-labels.js';
import { frameLabel, roleLabel, stanceLabel } from '../shared/labels.js';
import { personaSpriteOf } from '../shared/gm-face.js';

// Section 8.20: the battle view. The table keeps its top bar, story column and tabs;
// this module draws the plate, the battle sheet, the report and the grouped deck.
export const DECK_PHONE_CARDS = 6;
const PHONE_FOES = 3;

function namesOf(battle) {
    return Object.fromEntries((battle?.actors || []).map(actor => [actor.id, actor.name]));
}

function intentsOf(battle) {
    return Object.fromEntries((battle?.intents || []).map(intent => [intent.enemyId, intent]));
}

function standing(actor) {
    return actorStateOf(actor) === 'up';
}

function statusWords(actor) {
    return (actor.statuses || []).map(status => {
        const rounds = Number(status.rounds) || 0;
        return rounds > 0 ? `${status.label} (${rounds} ${rounds === 1 ? 'round' : 'rounds'})` : status.label;
    });
}

function warningLine(battle) {
    if (Number(battle.escalation) > 0) return 'The fight is turning: Doom rises every round and the enemy hits harder.';
    if (battle.escalatesNext) return 'From next round, Doom rises every round.';
    return '';
}

function objectiveLine(battle) {
    const objective = battle.objective;
    if (!objective) return '';
    return `${objective.label}: ${objective.progress} of ${objective.need}${objective.done ? ', done' : ''}`;
}

export function createBattleView({ kittyless = false, onStance = null, onSheet = null } = {}) {
    let view = null;
    let options = { stances: {}, choosing: false };
    let inspectId = null;
    let filter = 'all';
    let foesOpen = false;
    let expandedKey = '';
    let expanded = false;

    const stage = h('section', { class: 'bk-battle', 'aria-label': 'Battle' });
    const side = h('aside', { class: 'bk-side bk-battle-sheet', 'aria-label': 'Battle sheet' });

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

    function canPickStance(actor) {
        return options.choosing && actor.kind === 'member' && standing(actor) && typeof onStance === 'function';
    }

    function inspectSheet(battle) {
        const actor = (battle.actors || []).find(entry => entry.id === inspectId);
        if (!actor) return null;
        const names = namesOf(battle);
        const intent = intentsOf(battle)[actor.id];
        const word = actorStateWord(actor);
        const statuses = statusWords(actor);
        const lines = [
            word ? h('p', { class: 'bk-inspect-state', text: word }) : null,
            statuses.length ? h('p', { text: `Conditions: ${statuses.join(', ')}.` }) : h('p', { class: 'bk-quiet', text: 'No conditions.' }),
            actor.weak?.length ? h('p', { text: `Weak to ${actor.weak.join(', ')}.` }) : null,
            actor.resist?.length ? h('p', { text: `Resists ${actor.resist.join(', ')}.` }) : null,
            intent ? h('p', { class: 'bk-inspect-intent' }, [intentBadge(intent, names), h('span', { text: intentSentence(intent, names) })]) : null,
        ];
        const role = actor.kind === 'pc' ? 'You' : actor.kind === 'member' ? roleLabel(actor.role) : '';
        return h('div', {
            class: 'bk-inspect',
            role: 'dialog',
            'aria-label': `${actor.name}: details`,
            dataset: { bkSide: actor.side === 'party' ? 'party' : 'foe' },
            onkeydown: event => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                closeInspect();
            },
        }, [
            h('div', { class: 'bk-inspect-head' }, [
                h('strong', { class: 'bk-inspect-name', 'data-i18n-ignore': 'true', text: actor.name }),
                role ? h('span', { class: 'bk-quiet', text: role }) : null,
                button('Close', { iconName: 'fa-xmark', className: 'bk-inspect-close', onclick: closeInspect }),
            ]),
            vitalBar('Health', actor.hp, actor.hpMax, 'health'),
            Number(actor.guardMax) > 0 ? vitalBar(battle.guardLabel || 'Guard', actor.guard, actor.guardMax, 'guard') : null,
            actor.resource ? vitalBar(actor.resource.label, actor.resource.cur, actor.resource.max, 'resource') : null,
            ...lines,
            canPickStance(actor) ? stancePicker(actor, options.stances?.[actor.id], onStance) : null,
            actor.kind === 'member' && !canPickStance(actor) && actor.stance
                ? h('p', { class: 'bk-quiet', text: `${stanceLabel(actor.stance)} stance.` })
                : null,
        ]);
    }

    function spriteForActor(actor, index) {
        const actorSprites = view?.art?.actorSprites || null;
        const normalize = raw => {
            if (typeof raw !== 'string' || !raw.trim()) return null;
            const trimmed = raw.trim();
            return trimmed.startsWith('api/') ? `/${trimmed}` : trimmed;
        };
        if (actor.side === 'party' && (actor.kind === 'pc' || actor.id === 'pc')) {
            const pcExpr = Number(actor.hp) < Number(actor.hpMax) * 0.4 ? 'wince' : 'neutral';
            const pcSprite = normalize(personaSpriteOf(view, pcExpr));
            if (pcSprite) return pcSprite;
        }
        if (actorSprites) {
            if (actor.side === 'party') {
                if (actor.kind === 'gm') {
                    const key = Number(actor.hp) < Number(actor.hpMax) ? 'gm:combat-struck' : 'gm:combat-ready';
                    const pose = normalize(actorSprites[key] || actorSprites['gm:combat-ready']);
                    if (pose) return pose;
                }
                if (actor.kind === 'member' && actor.id) {
                    const matched = normalize(actorSprites[`party:${actor.id}`] || actorSprites[`cast:${actor.id}`] || actorSprites[actor.id]);
                    if (matched) return matched;
                }
            } else if (actor.id) {
                const matched = normalize(actorSprites[`enemy:${actor.id}`] || actorSprites[actor.id]);
                if (matched) return matched;
            }
        }
        const sprites = view?.art?.battleSprites;
        if (!sprites) return null;
        if (actor.side === 'party') {
            if (actor.kind === 'gm' && sprites.gmCombat) {
                return Number(actor.hp) < Number(actor.hpMax) ? sprites.gmCombat.struck : sprites.gmCombat.ready;
            }
            if (actor.kind === 'member' && sprites.allies?.length) {
                return sprites.allies[index % sprites.allies.length];
            }
            return null;
        }
        if ((actor.role === 'boss' || actor.boss || actor.tier === 'boss') && sprites.boss) return sprites.boss;
        if (sprites.foes?.length) return sprites.foes[index % sprites.foes.length];
        return null;
    }

    function foeRow(battle, names, intents) {
        const foes = (battle.actors || []).filter(actor => actor.side !== 'party');
        const tokens = foes.map((actor, index) => {
            const token = actorToken(actor, {
                battle,
                intent: intents[actor.id] ?? null,
                names,
                kittyless,
                onInspect: inspect,
                spriteUrl: spriteForActor(actor, index),
            });
            if (index >= PHONE_FOES && foes.length > PHONE_FOES) token.dataset.bkFold = 'true';
            return token;
        });
        if (foes.length > PHONE_FOES) {
            const folded = foes.slice(PHONE_FOES);
            tokens.push(h('li', { class: 'bk-actor bk-foe-more', dataset: { bkSide: 'foe', bkActorState: 'up' } }, [h('button', {
                type: 'button',
                class: 'bk-actor-token',
                'aria-expanded': String(foesOpen),
                'aria-label': `${foesOpen ? 'Fold' : 'Show'} ${folded.length} more: ${folded.map(actor => [actor.name, intents[actor.id]?.label].filter(Boolean).join(', ')).join('; ')}`,
                onclick: () => {
                    foesOpen = !foesOpen;
                    drawStage();
                },
            }, [h('span', { class: 'bk-medallion' }, [h('span', { class: 'bk-num', text: foesOpen ? '−' : `+${folded.length}` })])])]));
        }
        return h('ul', { class: 'bk-actor-row', 'aria-label': 'The other side', dataset: { bkSide: 'foe', bkOpen: String(foesOpen) } }, tokens);
    }

    function drawStage() {
        if (!view?.state?.battle) return;
        const battle = view.state.battle;
        const names = namesOf(battle);
        const intents = intentsOf(battle);
        const warning = warningLine(battle);
        const objective = objectiveLine(battle);
        stage.dataset.bkFrame = battle.frame || 'fight';
        stage.dataset.bkRound = String(battle.round ?? '');
        stage.dataset.bkInspecting = inspectId ? 'true' : 'false';
        const previous = [...stage.childNodes];
        const bgUrl = view?.art?.sceneBg || '';
        let bgImg = null;
        if (bgUrl) {
            bgImg = h('img', { class: 'bk-stage-bg', alt: '', decoding: 'async', draggable: 'false' });
            setImageSource(bgImg, bgUrl);
        }
        const plate = h('div', { class: 'bk-battle-plate', dataset: { bkHasArt: bgImg ? 'true' : 'false' } }, [
            bgImg,
            h('div', { class: 'bk-stage-tint', 'aria-hidden': 'true' }),
            h('div', { class: 'bk-battle-head' }, [
                h('h2', { class: 'bk-battle-title bk-heading', 'data-i18n-ignore': 'true', text: `${frameLabel(battle.frame)}: ${battle.name}` }),
                roundDial(battle),
            ]),
            foeRow(battle, names, intents),
            h('div', { class: 'bk-ground', 'aria-hidden': 'true' }),
            partyStrip(battle, { names, kittyless, onInspect: inspect, spriteForActor }),
            inspectSheet(battle),
        ]);
        const nextNodes = [
            plate,
            warning || objective
                ? h('div', { class: 'bk-battle-notes' }, [
                    warning ? h('p', { class: 'bk-battle-warning', role: 'note', text: warning }) : null,
                    objective ? h('p', { class: 'bk-quiet', text: objective }) : null,
                ])
                : null,
        ].filter(Boolean);
        keepLoadedImages(previous, nextNodes);
        stage.replaceChildren(...nextNodes);
        syncBattleMotion(battle);
    }

    let battleMotion = null;
    let battleMotionLoading = null;
    function syncBattleMotion(battle) {
        if (!battle) return;
        const root = typeof document !== 'undefined' && typeof document.getElementById === 'function'
            ? document.getElementById('bk-root')
            : null;
        if (battleMotion) {
            battleMotion.update({ stage, battle });
            return;
        }
        battleMotionLoading ??= import('../components/stage-motion.js').then(({ createBattleMotion }) => {
            battleMotion = createBattleMotion(root);
            battleMotion.update({ stage, battle, isInitial: true });
        }).catch(() => {
            battleMotionLoading = null;
        });
    }

    function partyList(battle) {
        const party = (battle.actors || []).filter(actor => actor.kind === 'member');
        if (!party.length) return null;
        return h('div', { class: 'bk-battle-party' }, [
            sectionTitle('Your party'),
            h('ul', { class: 'bk-battle-party-list', 'aria-label': 'Party' }, party.map(actor => h('li', {
                class: 'bk-battle-member',
                dataset: { memberId: actor.id, bkActorState: actorStateOf(actor) },
            }, [
                h('div', { class: 'bk-battle-member-head' }, [
                    h('strong', { 'data-i18n-ignore': 'true', text: actor.name }),
                    h('span', { class: 'bk-quiet', text: [roleLabel(actor.role), `Health ${Math.max(0, Number(actor.hp) || 0)} of ${actor.hpMax}`, actorStateWord(actor)].filter(Boolean).join(' · ') }),
                ]),
                canPickStance(actor)
                    ? stancePicker(actor, options.stances?.[actor.id], onStance)
                    : h('span', { class: 'bk-quiet', text: actor.stance ? `${stanceLabel(actor.stance)} stance` : '' }),
            ]))),
        ]);
    }

    function drawSide() {
        if (!view?.state?.battle) return;
        const battle = view.state.battle;
        const pc = (battle.actors || []).find(actor => actor.kind === 'pc');
        const statuses = pc ? statusWords(pc) : [];
        side.replaceChildren(...[
            h('div', { class: 'bk-battle-sheet-head' }, [
                sectionTitle(pc?.name ? `You: ${pc.name}` : 'You'),
                typeof onSheet === 'function'
                    ? button('Campaign sheet', { iconName: 'fa-scroll', className: 'bk-sheet-switch', onclick: onSheet })
                    : null,
            ]),
            pc ? vitalBar(poolLabel(battle.pool), pc.hp, pc.hpMax, 'health') : null,
            pc && Number(pc.guardMax) > 0 ? vitalBar(battle.guardLabel || 'Guard', pc.guard, pc.guardMax, 'guard') : null,
            pc?.resource ? vitalBar(pc.resource.label, pc.resource.cur, pc.resource.max, 'resource') : null,
            statuses.length
                ? h('div', { class: 'bk-statuses' }, statuses.map(word => h('span', { class: 'bk-chip', text: word })))
                : h('p', { class: 'bk-quiet', text: 'No conditions.' }),
            cooldownList(pc, view.state.powers?.cards || []),
            partyList(battle),
        ].filter(Boolean));
    }

    function update(next, nextOptions = {}) {
        view = next;
        options = { stances: {}, choosing: false, ...nextOptions };
        const battle = view?.state?.battle;
        if (inspectId && !(battle?.actors || []).some(actor => actor.id === inspectId)) inspectId = null;
        drawStage();
        drawSide();
    }

    function report(next, { short = false } = {}) {
        const callout = next?.state?.battle?.report?.callout || null;
        return battleReport(next?.state?.battle?.report, { short, callout });
    }

    // Plaques come from the table (it owns choosing); here they are dressed and grouped.
    function deck(next, entries, setKey) {
        const battle = next?.state?.battle;
        const powers = next?.state?.powers?.cards || [];
        if (setKey !== expandedKey) {
            expandedKey = setKey;
            expanded = false;
        }
        for (const { choice, node } of entries) decorateCard(node, choice, { powers, battle });
        const offeredPowers = new Set(entries.map(({ choice }) => choice.card?.powerId).filter(Boolean));
        const inert = powers.filter(power => !offeredPowers.has(power.id)).map(power => inertPower(power, battle));
        const group = h('div', {
            class: 'bk-plaques bk-deck',
            role: 'group',
            'aria-label': 'Battle moves',
            dataset: { bkFilter: filter },
        });
        if (expanded) group.dataset.bkExpanded = 'true';
        let shown = 0;
        const sections = CARD_GROUPS.map(({ id, label }) => {
            const cards = entries.filter(({ choice }) => cardGroup(choice.card) === id)
                .sort((a, b) => Number(isExitCard(a.choice.card)) - Number(isExitCard(b.choice.card)))
                .map(({ node }) => node);
            const extras = id === 'powers' ? inert : [];
            if (!cards.length && !extras.length) return null;
            for (const node of cards) {
                if (shown >= DECK_PHONE_CARDS) node.dataset.bkExtra = 'true';
                shown += 1;
            }
            return h('div', { class: 'bk-deck-group', role: 'group', 'aria-label': label, dataset: { bkGroup: id } }, [
                h('div', { class: 'bk-deck-title', 'aria-hidden': 'true' }, [h('span', { text: label })]),
                ...cards,
                ...extras,
            ]);
        }).filter(Boolean);
        group.append(...sections);
        const filters = h('div', { class: 'bk-deck-filters', role: 'group', 'aria-label': 'Show moves' }, DECK_FILTERS.map(entry => h('button', {
            type: 'button',
            class: 'bk-deck-filter',
            'aria-pressed': String(entry.id === filter),
            dataset: { bkFilter: entry.id },
            onclick: () => {
                filter = entry.id;
                group.dataset.bkFilter = filter;
                for (const node of filters.querySelectorAll('.bk-deck-filter')) node.setAttribute('aria-pressed', String(node.dataset.bkFilter === filter));
            },
        }, [h('span', { text: entry.label })])));
        const hidden = Math.max(0, shown - DECK_PHONE_CARDS);
        const more = hidden && !expanded
            ? h('button', {
                type: 'button',
                class: 'bk-button bk-button-quiet bk-battle-more',
                onclick: () => {
                    expanded = true;
                    group.dataset.bkExpanded = 'true';
                    more.remove();
                },
            }, [icon('fa-chevron-down'), h('span', { text: `${hidden} more ${hidden === 1 ? 'move' : 'moves'}` })])
            : null;
        return [filters, group, more].filter(Boolean);
    }

    function reportBeats(next, options = {}) {
        const callout = next?.state?.battle?.report?.callout || null;
        return buildReportBeats(next?.state?.battle?.report, { ...options, callout });
    }

    return {
        stage,
        side,
        update,
        report,
        reportBeats,
        deck,
        close() {
            closeInspect();
            battleMotion?.stop();
        },
        destroy() {
            closeInspect();
            battleMotion?.destroy();
            battleMotion = null;
        },
    };
}
