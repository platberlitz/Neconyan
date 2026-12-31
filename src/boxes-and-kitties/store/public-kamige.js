// What the browser may know about a kamige: the open scene, the question it
// asks, and the player's own meters and bonds as rough fifths. Nothing ahead of
// the open scene leaves the server: no chart, conditions, thresholds, other
// routes, or what an answer is worth.

import { currentStage, driftOf, hasLeft, isComplicated, nextStage } from '../rules/bonds.js';
import { currentScene, systemOn } from '../rules/kamige.js';
import { isSevered } from '../rules/meters.js';
import { publicPartyChat } from '../rules/party-chat.js';
import { SOLO, decisionsOf, isUnlocked } from '../rules/routes.js';
import { scripted } from '../rules/script.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { finalHearingWarning, knownPeople, openHints, runningHearing, unsettledIn } from '../rules/testimony.js';

const FIFTHS = 5;
const CLUE_TIERS = Object.freeze(['housecat', 'alley-cat']);
const STAGES = new Map([...KAMIGE_TABLES.stages, ...KAMIGE_TABLES.coldStages].map(stage => [stage.id, stage.label]));

/** A stage by its id and the word the player reads. */
const stageLabel = id => (STAGES.has(id) ? { id, label: STAGES.get(id) } : null);
const sceneTitle = (world, id) => (world?.sealed?.kamige?.chart?.scenes ?? []).find(scene => scene.id === id)?.title ?? '';

/** What just moved: a meter by how much, an approach somebody liked or not, a new stage. Only once it has happened. */
function publicChanges(state, world) {
    const { changes } = state.kamige;
    if (!changes?.list.length) return null;
    return {
        turn: changes.turn,
        list: changes.list.map(({ npc = null, meter = null, amount = null, like = null, dislike = null, from = null, to = null }) => ({
            npc,
            meter,
            amount,
            like,
            dislike,
            from: stageLabel(from),
            to: stageLabel(to),
            scene: to ? sceneTitle(world, state.kamige.bonds[npc]?.last?.scene) : null,
        })),
    };
}

/** The word beside a meter, by the lowest figure it stands for. None of them is a stage word. */
const LEVELS = Object.freeze({
    closeness: [[9, 'Tender'], [7, 'Fond'], [5, 'Warm'], [4, 'Cordial'], [3, 'Curious'], [1, 'Polite'], [-Infinity, 'Distant']],
    safety: [[9, 'Certain'], [7, 'Sure'], [5, 'Steady'], [3, 'Easing'], [1, 'Careful'], [0, 'Unsure'], [-2, 'Uneasy'], [-Infinity, 'Alarmed']],
    free: [[9, 'Full'], [7, 'High'], [4, 'Rising'], [1, 'Low'], [-Infinity, 'None yet']],
});

const isBondMeter = meter => meter.role === 'closeness' || meter.role === 'safety';

function publicMeter(meter, values, exact) {
    const value = Number(values?.[meter.id]) || 0;
    const [, max] = meter.role === 'safety' ? KAMIGE_TABLES.meters.safetyRange : KAMIGE_TABLES.meters.range;
    return {
        id: meter.id,
        name: meter.name,
        icon: meter.icon,
        // Five segments that fill in halves.
        fifths: Math.max(0, Math.min(FIFTHS, Math.ceil(value * FIFTHS * 2 / max) / 2)),
        level: (LEVELS[meter.role] ?? LEVELS.free).find(([from]) => value >= from)[1],
        ...(exact ? { value } : {}),
    };
}

/** The scene that last moved somebody, the answer given there that they saw, and the stage it led to. */
function lastMoment(state, world, npc) {
    const { bonds, chose } = state.kamige;
    const { moment, last } = bonds[npc];
    if (!moment) return null;
    const scene = (world?.sealed?.kamige?.chart?.scenes ?? []).find(entry => entry.id === moment);
    const answers = (scene?.decisions ?? []).map(decision => decision.options.find(option => option.id === chose[decision.id]));
    const seen = answers.find(option => option?.effects?.some(effect => effect.npc === npc)
        || (option?.tags?.length && scene.present?.includes(npc)));
    const stepped = last?.scene === moment;
    const heart = (bonds[npc].events ?? []).find(entry => entry.scene === moment);
    return {
        title: scene?.title ?? '',
        answer: seen?.label ?? null,
        heart: heart ? world.sealed.kamige.people[npc].events.find(entry => entry.id === heart.id)?.title ?? null : null,
        from: stepped ? stageLabel(last.from) : null,
        to: stepped ? stageLabel(last.to) : null,
    };
}

function publicHints(state, world, scene) {
    const hints = openHints(state, world, scene, state.tierId);
    return hints ? {
        id: hints.id,
        texts: hints.texts,
        next: hints.next ? { level: hints.next.level, costs: hints.next.price.map(({ type, value }) => ({ type, value })) } : null,
    } : null;
}

/** The hearing as far as it has been heard: never what is weak, what breaks it, or a statement still to come. */
function publicTestimony(state, world, scene) {
    const running = runningHearing(state, world);
    const warning = decisive => decisive ? finalHearingWarning(world.sealed.kamige) : null;
    if (!running) {
        const hearing = scene ? unsettledIn(state, world, scene)?.hearing : null;
        return hearing ? { title: hearing.title, npc: hearing.npc, warning: warning(hearing.decisive), open: false } : null;
    }
    const { def, live } = running;
    const broken = new Map(live.broken.map(index => [def.contradictions[index].statement, def.contradictions[index].reveal ?? '']));
    return {
        title: def.title,
        npc: def.npc,
        warning: warning(live.decisive),
        open: true,
        patience: { now: live.patience, max: KAMIGE_TABLES.testimonies.patience },
        statements: def.statements.flatMap((statement, index) => (live.shown.includes(statement.id) ? [{
            id: statement.id,
            number: index + 1,
            text: statement.text,
            pressed: live.pressed.includes(statement.id) ? statement.press?.gist ?? '' : null,
            broken: broken.get(statement.id) ?? null,
            marked: (live.marked ?? []).includes(statement.id),
        }] : [])),
        said: live.said ? { statement: live.said.statement, how: live.said.how, text: live.said.text ?? null, expression: live.said.expression ?? null } : null,
        hints: publicHints(state, world, scene),
    };
}

/** How the last hearing or question of this scene ended, in the words the player has earned. */
function publicVerdict(state, world) {
    const { verdict } = state.kamige;
    if (!verdict) return null;
    const { testimonies = [], deductions = [] } = world.sealed.kamige;
    const isHearing = verdict.kind === 'testimony';
    const def = (isHearing ? testimonies : deductions).find(entry => entry.id === verdict.id);
    if (!def) return null;
    const ending = verdict.reason === 'solved' ? def.reveal : def.missed;
    const says = verdict.reason === 'forced' && def.routes.costly.says;
    const heard = says ? `'${says}'` : def.contradictions?.[verdict.breaks]?.reveal;
    return {
        kind: verdict.kind,
        title: isHearing ? def.title : def.question,
        npc: isHearing ? def.npc : null,
        reason: verdict.reason,
        text: verdict.text ?? (isHearing ? heard : ending) ?? '',
        expression: verdict.expression ?? null,
    };
}

function publicDeduction(state, world, scene) {
    if (runningHearing(state, world) || state.choices?.deduction?.id === undefined) return null;
    const { question } = unsettledIn(state, world, scene) ?? {};
    return question ? {
        question: question.question,
        left: state.kamige.tries?.[question.id] ?? KAMIGE_TABLES.deductions.pool,
        max: KAMIGE_TABLES.deductions.pool,
        people: knownPeople(state, world),
        hints: publicHints(state, world, scene),
    } : null;
}

/** Whose story this has become, once the lock has settled it. The player's own has nobody. */
function publicRoute(kamige, routes) {
    const route = routes.find(entry => entry.id === kamige.route);
    return route ? { npc: route.npc === SOLO ? null : route.npc, title: route.title ?? null } : null;
}

/** The people whose stories come before this one's, or null when theirs is open to be earned. */
function closedBehind(kamige, routes, npc) {
    const route = routes.find(entry => entry.npc === npc);
    if (!route?.opensAfter || isUnlocked(route, kamige)) return null;
    return routes.filter(entry => entry.npc !== SOLO && route.opensAfter.routes.includes(entry.id)).map(entry => entry.npc);
}

/** The decisions the player actually answered, even if they have talked since. */
function* answeredDecisions(state, world, current) {
    const story = world.sealed.kamige;
    const { chose, past } = state.kamige;
    for (const id of [current.id, ...past.slice().reverse()]) {
        const scene = id === current.id ? current : story.chart.scenes.find(entry => entry.id === id);
        if (!scene) continue;
        for (const decision of decisionsOf(story, scene).slice().reverse()) {
            const answer = decision.options.find(option => option.id === chose[decision.id]);
            if (answer) yield { scene, decision, answer };
        }
    }
}

const wordsKey = words => words.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Give repeated menu copy its current situation at the public boundary. The
 * saved cards, scripts and choice history keep the original authored words.
 */
export function publicDecisionWords(state, world, nameOfPlace) {
    const asked = state.phase === 'awaiting-choice' ? state.choices?.decision : null;
    const current = asked && currentScene(state, world);
    if (!current) return null;
    // A finished bundled script can deliberately repeat its exact lines and cues.
    if (world.checks?.source === 'bundled' && scripted(state, world)) return null;
    const history = answeredDecisions(state, world, current);
    const previous = history.next().value;
    if (!previous || previous.decision.id === asked.id) return null;

    const cards = state.choices.offered.filter(card => card.kind === 'decision' && card.decision?.decision === asked.id);
    const earlier = new Set(previous.decision.options.map(option => wordsKey(option.label)));
    const repeated = cards.filter(card => earlier.has(wordsKey(card.text)));
    const sameQuestion = wordsKey(previous.decision.prompt) === wordsKey(asked.prompt);
    if (!repeated.length || (!sameQuestion && repeated.length !== cards.length)) return null;

    const before = history.next().value;
    const answer = previous.answer.label;
    const choseSameAgain = before && wordsKey(before.answer.label) === wordsKey(answer);
    const place = nameOfPlace(current.place);
    const prompt = [
        choseSameAgain ? `You've chosen '${answer}' more than once.` : `Last time you chose '${answer}'.`,
        place && current.place !== previous.scene.place ? `You are now at ${place}.` : '',
        asked.prompt,
    ].filter(Boolean).join(' ');
    const labels = new Map(repeated
        .filter(card => wordsKey(card.text) === wordsKey(answer))
        .map(card => [card.id, `${choseSameAgain ? 'Stick with your choice' : 'Choose it again'}: ${card.text}`]));
    // The old answer may no longer be offered. In that case every card is a
    // different choice, so the question carries the context instead.
    return { prompt, labels };
}

/**
 * @param {object} state
 * @param {object} world the full world, read here and never passed on
 * @param {{exact?: boolean, tierId?: string, cast?: object|null, telling?: string, writing?: function, decisionWords?: object|null}} [options] `exact` shows the figures themselves
 */
export function publicKamige(state, world, { exact = false, tierId = null, cast = null, telling, writing, decisionWords } = {}) {
    const kamige = state.kamige;
    if (!kamige) return null;
    const scene = currentScene(state, world);
    const asked = state.phase === 'awaiting-choice' ? state.choices?.decision : null;
    const bondMeters = kamige.meters.filter(isBondMeter);
    const people = world?.sealed?.kamige?.people ?? {};
    const routes = world?.sealed?.kamige?.routes?.routes ?? [];
    // Learned in an earlier telling: told in the Journal, but never evidence in this one.
    const earlier = (kamige.carried?.facts ?? []).filter(id => !(state.revealedFacts ?? []).includes(id))
        .map(id => (world?.sealed?.facts ?? []).find(fact => fact.id === id)?.text).filter(Boolean);
    // Only the two gentler difficulties say what might move somebody.
    const hinting = CLUE_TIERS.includes(tierId);
    return {
        focus: kamige.focus,
        script: kamige.script,
        fights: systemOn(state, 'fights'),
        trading: systemOn(state, 'trading'),
        myParty: publicPartyChat(state, world, { cast, telling, writing }),
        chapterOpening: state.act > 1 && state.phase === 'awaiting-choice' && state.clocks?.extra?.actTurns === 0,
        scene: scene ? {
            title: scene.title,
            kind: scene.kind,
            place: scene.place,
            present: (scene.present ?? []).filter(npc => state.npcs?.[npc] && state.npcs[npc].alive !== false),
        } : null,
        decision: asked ? { prompt: decisionWords?.prompt ?? asked.prompt } : null,
        testimony: publicTestimony(state, world, scene),
        deduction: scene && state.phase === 'awaiting-choice' ? publicDeduction(state, world, scene) : null,
        verdict: publicVerdict(state, world),
        meters: kamige.meters.filter(meter => !isBondMeter(meter)).map(meter => publicMeter(meter, kamige.story, exact)),
        bonds: Object.entries(kamige.bonds).filter(([npc]) => !hasLeft(kamige, npc)).map(([npc, bond]) => ({
            npc,
            stage: stageLabel(currentStage(kamige, npc)),
            routeType: people[npc]?.routeType ?? people[npc]?.arc ?? null,
            drift: driftOf(bond.history),
            complicated: isComplicated(kamige, npc),
            condition: isSevered(kamige, npc) ? 'Severed' : bond.condition,
            closed: closedBehind(kamige, routes, npc),
            last: lastMoment(state, world, npc),
            clue: hinting ? people[npc]?.clues?.[nextStage(currentStage(kamige, npc))] ?? null : null,
            meters: bondMeters.map(meter => publicMeter(meter, bond.values, exact)),
            likes: [...bond.known.likes],
            dislikes: [...bond.known.dislikes],
        })),
        changes: publicChanges(state, world),
        route: publicRoute(kamige, routes),
        ...(earlier.length ? { earlier } : {}),
    };
}
