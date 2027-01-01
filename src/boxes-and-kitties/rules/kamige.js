// The scene chart of a kamige: which scene is open, what it asks, when it ends
// and which comes next. The chart is sealed with the world, scenes keep their
// written order and a condition only shows or skips one, so the same choices
// always give the same record. Pure rules: no model, no dice of its own.

import { approachEffects, stageStep } from './bonds.js';
import { clone } from './canonical.js';
import { evaluateCondition, evaluateEnding } from './endings.js';
import { sceneCheckCards, sceneFallbackCards } from './fallback-choices.js';
import { heartFor } from './hearts.js';
import { bondStage } from './kamige-conditions.js';
import { applyPreview, event } from './preview.js';
import { decisionsOf, ROUTE_DECISION, routeOpen, settledRoute } from './routes.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';
import { hasSettled, hearingOffer, runningHearing, skippedHearing, unsettledIn } from './testimony.js';
import { kamigeTerms } from './version.js';
import { asksEarlier } from './loops.js';

const list = value => (Array.isArray(value) ? value : []);
const lineTopic = id => `line-${id}`;
const applies = (entry, state) => !entry.when || evaluateCondition(entry.when, state);
const hasScript = (world, scene) => {
    const scripts = world?.sealed?.kamige?.scripts?.scenes;
    return Boolean(scripts && Object.hasOwn(scripts, scene.id));
};

export const kamigeOf = world => world?.sealed?.kamige ?? null;

/** Whether an optional system runs here: always in a campaign, by choice in a kamige. */
export function systemOn(state, name) {
    return !state.kamige || state.kamige.systems?.[name] === true;
}

const scenesOf = world => list(kamigeOf(world)?.chart?.scenes);

/** The scene that is open now, as the chart wrote it. */
export function currentScene(state, world) {
    const open = state.kamige?.scene;
    return open && !open.closed ? scenesOf(world).find(scene => scene.id === open.id) ?? null : null;
}

/** The next scene of this chapter whose route and condition fit, or null. */
export function nextScene(state, world) {
    const from = state.kamige?.scene?.index ?? -1;
    const index = scenesOf(world).findIndex((scene, at) => at > from
        && scene.act === state.act
        && (!scene.route || scene.route === 'common' || scene.route === state.kamige.route)
        && applies(scene, state));
    return index < 0 ? null : { ...scenesOf(world)[index], index };
}

// ------------------------------------------------------------- what it asks

const linesOf = (world, scene) => list(kamigeOf(world)?.talks?.[scene.id]);

/** The lines the open scene gives one person, as conversation topics. */
export function sceneTopics(state, world, npc) {
    const scene = currentScene(state, world);
    if (!scene) return [];
    const lines = linesOf(world, scene).filter(line => line.npc === npc);
    const needed = lines.findIndex(line => list(scene.required).includes(line.id));
    return lines.map((line, index) => ({
        id: lineTopic(line.id),
        kind: line.kind,
        scene: scene.id,
        // What the scene needs comes first, then its other lines, then the usual ones. A remembered
        // question written ahead of it keeps that place: the needed line would teach what it already knows.
        order: list(scene.required).includes(line.id) ? -2 : index < needed && asksEarlier(line.when).length ? -3 : -1,
        label: line.label,
        keys: list(line.keys),
        gist: line.gist,
        root: true,
        effects: [...clone(list(line.effects)), ...approachEffects(state, world, line.tags, [line.npc])],
        ...(line.failGist ? { failGist: line.failGist } : {}),
        ...(line.when ? { when: line.when } : {}),
        ...(line.check ? { check: clone(line.check) } : {}),
    }));
}

function isHeard(state, line) {
    return list(state.kamige.scene.done).includes(line.id)
        || list(state.adventure?.topics?.[line.npc]?.spent).includes(lineTopic(line.id))
        || (state.adventure?.talk?.npc === line.npc && list(state.adventure.talk.spent).includes(lineTopic(line.id)));
}

function requiredLines(state, world, scene) {
    return linesOf(world, scene).filter(line => list(scene.required).includes(line.id) && applies(line, state));
}

const unheardLines = (state, world, scene) => requiredLines(state, world, scene).filter(line => !isHeard(state, line));

export function sceneNeedsEvidence(state, world, scene) {
    return unheardLines(state, world, scene).length > 0 || Boolean(unsettledIn(state, world, scene));
}

/** What Skip may pass over in a scene written as you play: the lines it needs, in order, up to the first that is rolled for. */
export function skippableLines(state, world) {
    const scene = currentScene(state, world);
    if (state.kamige?.script !== 'live' || scene?.kind !== 'story') return [];
    if (state.status !== 'active' || state.phase !== 'awaiting-choice') return [];
    if (state.battle || state.adventure?.talk || state.kamige.testimony) return [];
    const lines = unheardLines(state, world, scene);
    const rolled = lines.findIndex(line => line.check);
    return rolled < 0 ? lines : lines.slice(0, rolled);
}

function pendingDecision(state, world, scene) {
    for (const decision of decisionsOf(kamigeOf(world), scene)) {
        if (Object.hasOwn(state.kamige.chose, decision.id)) continue;
        const options = list(decision.options).filter(option => applies(option, state) && (!option.route || routeOpen(option.route, state)));
        if (options.length) return { decision, options };
    }
    return null;
}

/** What a set of cut lines still hands over: facts, flags and items, never closeness. */
function summaryOf(lines) {
    return {
        gists: lines.map(line => line.gist).filter(Boolean),
        effects: lines.flatMap(line => list(line.effects))
            .filter(effect => KAMIGE_TABLES.summaryEffects.includes(effect?.type))
            .map(effect => ({ ...effect })),
    };
}

/** What a conversation that ran out of patience leaves unsaid with one person. */
export function cutShort(state, world, npc) {
    const scene = currentScene(state, world);
    const lines = scene ? unheardLines(state, world, scene).filter(line => line.npc === npc) : [];
    return { ids: lines.map(line => line.id), ...summaryOf(lines) };
}

/**
 * What a successful free action may settle in the open scene: its needed
 * lines become a cut summary and its ordinary questions get an improvised
 * answer. Route choices, hearings and deductions stay explicit so the story's
 * special rules and endings still apply.
 */
function conditionUsesDecision(condition, decisionId) {
    if (typeof condition === 'string') return condition.split(':')[0] === decisionId;
    if (!condition || typeof condition !== 'object') return false;
    if (Array.isArray(condition)) return condition.some(entry => conditionUsesDecision(entry, decisionId));
    for (const [key, value] of Object.entries(condition)) {
        if (key === 'chose' && typeof value === 'string' && value.split(':')[0] === decisionId) return true;
        if (conditionUsesDecision(value, decisionId)) return true;
    }
    return false;
}

export function freeformScenePlan(state, world) {
    if (!state?.kamige) return null;
    const kamige = kamigeOf(world);
    const scene = currentScene(state, world);
    if (!scene || scene.kind === 'finale' || hasScript(world, scene) || state.kamige.testimony || state.kamige.deduction) return null;
    if (scene.deduction || scene.testimony || unsettledIn(state, world, scene)) return null;
    if (kamige?.routes?.lock?.scene === scene.id) return null;
    const unheard = unheardLines(state, world, scene);
    if (unheard.some(line => line.check)) return null;
    const pending = decisionsOf(kamige, scene)
        .filter(decision => !Object.hasOwn(state.kamige.chose, decision.id))
        .filter(decision => list(decision.options).some(option => applies(option, state) && (!option.route || routeOpen(option.route, state))));
    if (pending.length > 1) return null;
    const decisions = [];
    for (const decision of pending) {
        if (decision.id === ROUTE_DECISION) return null;
        if (list(decision.options).some(option => option?.route)) return null;
        const endings = list(kamige?.endings ?? world?.sealed?.endings);
        if (endings.some(ending => conditionUsesDecision(ending?.when ?? ending?.conditions, decision.id))) return null;
        decisions.push(decision.id);
    }
    const summary = summaryOf(unheard);
    return {
        scene: scene.id,
        cut: unheard.map(line => line.id),
        effects: summary.effects,
        decisions,
    };
}

// ---------------------------------------------------------------- the cards

function plainCard(id, kind, text, extra) {
    return {
        id, kind, text, skill: null, band: null, risk: 'low', stakes: [], reward: [], target: null, chance: null, modifiers: [], ...extra,
    };
}

/**
 * The cards of the open scene. Lines the scene needs come first, then its
 * decisions; a scene that asks nothing, or whose people cannot speak, gets a
 * card that goes on, so no scene can hold the story up.
 * @param {object} ctx the choice context, with `canTalk(npc)`
 * @returns {{choices: object[], decision?: {id: string, prompt: string}}}
 */
export function sceneOffer(state, game, ctx) {
    const id = name => `t${state.turn}s${ctx.set ?? 0}${name}`;
    const goOn = (text, extra) => plainCard(id('go'), 'scene-on', text, extra);
    const scene = currentScene(state, game.world);
    if (!scene) return { choices: [goOn('Move on')] };
    // A scene's actions belong to its first question, and go once it is answered.
    const answered = decisionsOf(kamigeOf(game.world), scene).some(decision => Object.hasOwn(state.kamige.chose, decision.id));
    const done = list(state.kamige.scene.done);
    const scripted = hasScript(game.world, scene);
    const checks = answered ? [] : sceneCheckCards(scene, state, game.world, ctx, done);
    // Fallback actions stand in only for a live scene that would otherwise
    // offer talk and nothing else, and only when success can move the scene on.
    const fallback = () => (scripted || !freeformScenePlan(state, game.world)
        ? []
        : sceneFallbackCards(state, game.world, ctx, done));
    const unheard = unheardLines(state, game.world, scene);
    if (unheard.length) {
        if (unheard.some(line => ctx.canTalk(line.npc))) {
            return { choices: checks.length ? checks : fallback() };
        }
        return { choices: [...checks, goOn('Move on without them', { sceneCard: { done: unheard.map(line => line.id), cut: true } })] };
    }
    const pending = pendingDecision(state, game.world, scene);
    // A decision marked first is taken before anybody is heard or anything is asked.
    const hearing = pending?.decision.first ? null : hearingOffer(state, game, scene, ctx, id);
    if (hearing) return { ...hearing, choices: [...hearing.choices, ...(runningHearing(state, game.world) ? [] : checks)] };
    if (!pending) return { choices: [...checks, goOn('Move on')] };
    const { decision, options } = pending;
    return {
        choices: [
            ...options.map((option, index) => plainCard(id(`d${index}`), 'decision', option.label, {
                decision: { scene: scene.id, decision: decision.id, option: option.id },
            })),
            ...checks,
        ],
        decision: { id: decision.id, prompt: decision.prompt },
    };
}

/** The answer a decision card stands for, as the chart wrote it. */
function answerOf(world, scene, choice) {
    const decision = decisionsOf(kamigeOf(world), scene).find(entry => entry.id === choice.decision?.decision);
    return list(decision?.options).find(entry => entry.id === choice.decision?.option);
}

/** The heart event a free-time answer opens, as its own event. */
export function heartEvents(state, game, choice) {
    const scene = choice.decision ? currentScene(state, game.world) : null;
    const heart = scene && heartFor(state, game.world, scene, answerOf(game.world, scene, choice));
    return heart ? [event('heart.opened', state.turn, { npc: heart.npc, event: heart.id, scene: scene.id, decision: choice.decision.decision })] : [];
}

/** What a decision or a go-on card does. The chart says it; the card never carries it. */
export function sceneCardEffects(state, game, choice) {
    const scene = currentScene(state, game.world);
    if (!scene) return [];
    if (choice.kind === 'scene-on') {
        const cut = list(choice.sceneCard?.done);
        return [
            ...summaryOf(linesOf(game.world, scene).filter(line => cut.includes(line.id))).effects,
            ...skippedHearing(game.world, scene, cut),
        ];
    }
    const option = answerOf(game.world, scene, choice);
    const effects = [...clone(list(option?.effects)), ...approachEffects(state, game.world, option?.tags, list(scene.present))];
    const heart = heartFor(state, game.world, scene, option);
    if (!heart) return effects;
    // A heart event counts for more than the hour it happened in, and takes its place.
    return [...effects.filter(effect => effect.type !== 'meter.add' || effect.npc !== heart.npc), ...clone(heart.effects)];
}

// --------------------------------------------------------- ending and opening

/** Closes the open scene once everything it asked is done. Each bond's word may then move one rung. */
export function settleScene(state, game, { force = false } = {}) {
    const scene = currentScene(state, game.world);
    if (!scene || scene.kind === 'finale') return [];
    if (unheardLines(state, game.world, scene).length || unsettledIn(state, game.world, scene) || pendingDecision(state, game.world, scene)) return [];
    const asked = requiredLines(state, game.world, scene).length > 0
        || hasSettled(state, game.world, scene)
        || decisionsOf(kamigeOf(game.world), scene).some(decision => Object.hasOwn(state.kamige.chose, decision.id));
    if (!asked && !force) return [];
    const steps = list(state.kamige.bonded).map(npc => stageStep(state.kamige, npc, game.lengthId)).filter(Boolean)
        .map(step => event('bond.stage', state.turn, { ...step, scene: scene.id }));
    // The words move first, so that a scene which asks for one is chosen by the new word.
    let after = steps.length ? applyPreview(state, steps, game.at) : state;
    const kamige = kamigeOf(game.world);
    if (kamige.routes?.lock?.scene === scene.id) {
        const route = settledRoute(kamige, after);
        steps.push(event('route.locked', state.turn, { route: route?.id ?? null, mode: kamige.routes.lock.mode }));
        after = applyPreview(after, steps.slice(-1), game.at);
    }
    return [...steps, event('scene.closed', state.turn, {
        scene: scene.id,
        next: nextScene(after, game.world)?.id ?? null,
        ...(state.kamige.scene.cut ? { cut: true } : {}),
    })];
}

function openScene(state, world, scene) {
    const place = list(world.sealed.locations).find(location => location.id === scene.place);
    return [
        event('scene.opened', state.turn, { scene: scene.id, turn: state.turn, act: state.act, index: scene.index, kind: scene.kind }),
        event('scene.updated', state.turn, {
            scene: {
                location: scene.place,
                title: place?.name ?? scene.title,
                npcsPresent: list(scene.present).filter(npc => state.npcs?.[npc] && state.npcs[npc].alive !== false),
                stage: 0,
                act: state.act,
                artCue: null,
            },
        }),
    ];
}

/** Opens the scene the last one named when it closed. */
export function openNextScene(state, game) {
    const last = state.kamige.scene;
    if (!last?.closed || !last.next) return [];
    const index = scenesOf(game.world).findIndex(scene => scene.id === last.next);
    return index < 0 ? [] : openScene(state, game.world, { ...scenesOf(game.world)[index], index });
}

/** Opens a chapter's first scene. */
export function openChapter(state, game) {
    const scene = state.kamige ? nextScene(state, game.world) : null;
    return scene ? openScene(state, game.world, scene) : [];
}

/** The events that make a new game a kamige and open its first scene. */
export function kamigeBeginEvents(state, game) {
    const kamige = kamigeOf(game.world);
    if (!kamige || state.kamige) return [];
    const enabled = event('kamige.enabled', state.turn, {
        ...kamigeTerms(),
        source: 'begin',
        focus: kamige.focus,
        script: kamige.script ?? 'live',
        meters: clone(list(kamige.meters)),
        bonded: [...list(kamige.bonded)],
        bonds: Object.fromEntries(list(kamige.bonded).map(npc => {
            const values = { ...kamige.people?.[npc]?.start };
            return [npc, { values, stage: bondStage(values, list(kamige.meters)) }];
        })),
        systems: { ...kamige.systems },
        ...(game.carried ? { carried: clone(game.carried) } : {}),
        ...(kamige.scripts?.guest && game.guest ? { guest: game.guest } : {}),
    });
    return [enabled, ...openChapter(applyPreview(state, [enabled], game.at), game)];
}

/**
 * The events after a conversation in a scene: what cut lines hand over, the
 * scene's close and nothing else. `state` is the state after dialogue.ended.
 */
export function afterTalk(state, game, summary, resolve) {
    const events = [];
    let after = state;
    const push = batch => {
        events.push(...batch);
        after = applyPreview(after, batch, game.at);
    };
    const effects = summary.effects.length ? resolve(after, summary.effects) : [];
    if (effects.length) push([event('effects.applied', state.turn, { effects, stage: 'dialogue' })]);
    if (!evaluateEnding(after, game.world, { signatureId: game.signatureId ?? 'none', killedBy: null, finale: null, check: null })) push(settleScene(after, game));
    return { events, after };
}

// ----------------------------------------------------------------- its words

/** Plain words for a turn only a kamige has, or null for the usual ones. */
export function sceneNarration(state, choice, name) {
    if (choice.kind === 'decision') return `You decide: ${choice.text}`;
    if (choice.kind === 'scene-on') return 'The moment passes, and the story moves on.';
    const last = choice.kind === 'talk' ? state.adventure?.lastTalk : null;
    if (last && last.reason !== 'patience') return `You leave it there with ${name} for now.`;
    if (!list(last?.summary).length) return null;
    return `They cut it short. Before turning away, ${name} leaves you with this much. ${last.summary.join(' ')}`;
}

/** A turn's effects as the browser may see them: no flags, and a meter's direction only. */
export function publicKamigeEffects(effects) {
    return list(effects).filter(effect => effect.type !== 'flag.set').map(effect => (effect.type === 'meter.add'
        ? { type: effect.type, meter: effect.meter, ...(effect.npc ? { npc: effect.npc } : {}), up: typeof effect.up === 'boolean' ? effect.up : Number(effect.amount) > 0 }
        : clone(effect)));
}
