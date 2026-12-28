// Testimony and deductions (bk.testimony/1). A hearing is a list of numbered
// statements: Press hears more, Present puts an item or a fact against one. Code
// owns every outcome here: what breaks a statement, what a mistake costs, and the
// three ways through (the right evidence, a skill, a costly way that never rolls).
// Definitions live only on the server; no rule here needs a model.

import { clone } from './canonical.js';
import { skillRating } from './character.js';
import { resolveEffects } from './effects.js';
import { chartEnding, evaluateEnding, pickEnding } from './endings.js';
import { PlayError } from './play-error.js';
import { applyPreview, event } from './preview.js';
import { signatureFor } from './signature.js';
import { partialCost, sealChoice } from './stakes.js';
import { HINT_LEVELS, HINT_PRICES } from './tables/adventure-v1.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';
import { CONSUMABLES } from './tables/v1.js';

const HEARING = KAMIGE_TABLES.testimonies;
const QUESTION = KAMIGE_TABLES.deductions;
const WON = new Set(['CRITICAL SUCCESS', 'SUCCESS', 'PARTIAL SUCCESS']);
const WIN_CLASSES = new Set(['triumph', 'victory']);
const EVIDENCE_KINDS = Object.freeze(['item', 'fact', 'npc']);

export const DECISIVE_WARNING = 'This hearing is final. If your patience runs out, the story ends here.';

export const LOST_HEARING_ANSWERS = 'answers';
export const answersStand = kamige => kamige?.lostHearing === LOST_HEARING_ANSWERS;

export function finalHearingWarning(kamige) {
    return answersStand(kamige)
        ? 'This hearing is final. If your patience runs out it is over, and what you have already decided stands.'
        : DECISIVE_WARNING;
}

const list = value => (Array.isArray(value) ? value : []);
const byId = (entries, id) => list(entries).find(entry => entry.id === id) ?? null;

// ---------------------------------------------------------- what a scene asks

export const hearingOf = (world, scene) => (scene?.testimony ? byId(world?.sealed?.kamige?.testimonies, scene.testimony) : null);
export const questionOf = (world, scene) => (scene?.deduction ? byId(world?.sealed?.kamige?.deductions, scene.deduction) : null);

/** Whether a hearing or a question is over, however it went. */
function isSettled(state, id) {
    return Object.hasOwn(state.kamige.solved ?? {}, id) || list(state.kamige.scene?.done).includes(id);
}

/** What the scene still has to settle: its hearing first, then its question. */
export function unsettledIn(state, world, scene) {
    const hearing = hearingOf(world, scene);
    if (hearing && !isSettled(state, hearing.id)) return { hearing };
    const question = questionOf(world, scene);
    return question && !isSettled(state, question.id) ? { question } : null;
}

export const hasSettled = (state, world, scene) => [hearingOf(world, scene), questionOf(world, scene)]
    .some(entry => entry && isSettled(state, entry.id));

/** The hearing that is running now, with its definition, or null. */
export function runningHearing(state, world) {
    const live = state.kamige?.testimony;
    const def = live ? byId(world?.sealed?.kamige?.testimonies, live.id) : null;
    return def ? { live, def } : null;
}

const unbroken = (def, live) => list(def.contradictions).filter((entry, index) => !live.broken.includes(index));
const statementNumber = (def, id) => list(def.statements).findIndex(entry => entry.id === id) + 1;

// ------------------------------------------------------------------ evidence

/** One piece of evidence as { kind, id }, or null when the request names none or several. */
function readEvidence(raw) {
    const kinds = EVIDENCE_KINDS.filter(kind => typeof raw?.[kind] === 'string' && raw[kind]);
    return kinds.length === 1 ? { kind: kinds[0], id: raw[kinds[0]] } : null;
}

const sameEvidence = (wanted, given) => wanted?.[given.kind] === given.id;

function carriedItem(state, key) {
    return [...list(state.sheet?.inventory), ...list(state.adventure?.pockets)].find(item => item?.key === key) ?? null;
}

const wordsIn = text => String(text).split(/[^\p{L}]+/u);

/** Whether a fact names somebody, by any longer word of their name. */
export const namesPerson = (fact, person) => wordsIn(person.name).some(word => word.length > 3 && wordsIn(fact.text).includes(word));

/** Everybody the player has found: met in a scene so far, or named by a fact in the Journal. */
export function knownPeople(state, world) {
    const scenes = [state.kamige?.scene?.id, ...list(state.kamige?.past)];
    const met = new Set(list(world.sealed?.kamige?.chart?.scenes).filter(scene => scenes.includes(scene.id)).flatMap(scene => list(scene.present)));
    const facts = list(world.sealed?.facts).filter(fact => list(state.revealedFacts).includes(fact.id));
    return list(world.sealed?.cast)
        .filter(person => met.has(person.id) || facts.some(fact => namesPerson(fact, person)))
        .map(person => ({ id: person.id, name: person.name }));
}

/** Whether the player holds it: carried, in the Journal, or somebody they have found. */
function holds(state, world, { kind, id }) {
    if (kind === 'item') return Boolean(carriedItem(state, id));
    if (kind === 'fact') return list(state.revealedFacts).includes(id);
    return knownPeople(state, world).some(person => person.id === id);
}

function evidenceName(state, world, evidence) {
    const item = evidence.item ? carriedItem(state, evidence.item) : null;
    if (item) return item.name;
    if (evidence.item && !evidence.fact) return 'something you have yet to find';
    if (evidence.fact) return `'${byId(world.sealed?.facts, evidence.fact)?.text ?? evidence.fact}'`;
    return byId(world.sealed?.cast, evidence.npc)?.name ?? evidence.npc;
}

// ------------------------------------------------------------------- effects

function effectCtx(state, game) {
    return {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: true,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
}

/** Adds events to the list and plays them on the state, so the next rule sees them. */
function recorder(state, game) {
    const events = [];
    let after = state;
    const add = (...items) => {
        events.push(...items);
        after = applyPreview(after, items, game.at);
    };
    const apply = effects => {
        if (!list(effects).length) return;
        const resolved = resolveEffects(after, clone(effects), effectCtx(after, game));
        if (resolved.effects.length) add(event('effects.applied', after.turn, { effects: resolved.effects, stage: 'testimony' }));
        if (resolved.events.length) add(...resolved.events.map(item => event(item.type, after.turn, item.data)));
    };
    return { events, add, apply, state: () => after };
}

/** Ends the game when what just happened left nothing to go on with. */
function endIfOver(record, game) {
    const after = record.state();
    const ending = evaluateEnding(after, game.world, { signatureId: game.signatureId ?? 'none' });
    if (ending) record.add(event('ending.triggered', after.turn, { ...ending, at: game.at ?? null }));
}

const ofRoute = (ending, route) => ending.when?.route === route || list(ending.when?.all).some(part => part?.route === route);

/** The first of a route's endings that is not a good one, or null. */
export function badEnding(sealed, route) {
    return list(sealed?.endings)
        .filter(ending => route && !WIN_CLASSES.has(ending.class) && ofRoute(ending, route))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

/** A lost final hearing either keeps the answers or takes the route's bad ending. */
function lostEnding(state, world) {
    const own = answersStand(world.sealed.kamige) ? chartEnding(world.sealed, state) : null;
    if (own) return { class: own.class, id: own.id, title: own.title, cause: 'The hearing ended with the answers already given.', turn: state.turn };
    const bad = badEnding(world.sealed, state.kamige.route);
    const picked = bad
        ? pickEnding({ sealed: { ...world.sealed, endings: [{ ...bad, when: undefined }] } }, bad.class, state)
        : pickEnding(world, 'defeat', state);
    return { ...picked, cause: 'The final hearing was lost.', turn: state.turn };
}

// --------------------------------------------------------------------- cards

function card(id, kind, text, extra) {
    return {
        id, kind, text, skill: null, band: null, risk: 'low', stakes: [], reward: [], target: null, chance: null, modifiers: [], ...extra,
    };
}

/** What breaking one contradiction gives, with the hearing's rewards when it is the last. */
function breakEffects(def, live, entry) {
    const last = unbroken(def, live).length === 1;
    return clone([...list(entry.effects), ...(last ? list(def.rewards) : [])]);
}

function costsPayable(state, costs) {
    const total = type => costs.filter(effect => effect.type === type).reduce((sum, effect) => sum + effect.value, 0);
    return state.sheet.supplies + total('supplies') >= 0
        && state.clocks.doom.now + total('doom') < state.clocks.doom.max
        && state.sheet.resolve.now + total('resolve') > 0;
}

/** The next statement pressing hard would show up as weak: shown, still standing and not marked yet. */
const weakPoint = (def, live) => unbroken(def, live)
    .find(entry => live.shown.includes(entry.statement) && !list(live.marked).includes(entry.statement)) ?? null;

/** Pressing hard never breaks a statement. It only shows which one is weak. */
function skillCard(state, game, { def, live }, ctx, id) {
    const route = def.routes?.skill;
    const entry = weakPoint(def, live);
    if (!route || !entry) return null;
    const options = list(route.skills).length ? route.skills : [route.skill];
    const proposal = {
        text: route.text,
        skill: [...options].sort((a, b) => skillRating(state.sheet, b) - skillRating(state.sheet, a))[0],
        band: route.band,
        risk: route.risk,
        stakes: [...route.stakes],
        reward: ['progress'],
        kind: 'act',
    };
    const sealCtx = { ...ctx, state, world: game.world, index: 0, consumables: CONSUMABLES, signature: signatureFor(game.signatureId ?? 'none') };
    const sealed = sealChoice(proposal, sealCtx);
    sealed.sealed.criticalSuccess = [{ type: 'momentum' }];
    sealed.sealed.success = [];
    sealed.sealed.partial = partialCost(proposal, sealCtx);
    return { ...sealed, id: id('hard'), hearing: { id: def.id, route: 'skill' } };
}

const COST_NAMES = Object.freeze({ resolve: 'Resolve', supplies: 'Supplies', doom: 'Doom' });

/** The price in words. A meter's exact points stay with the game, as everywhere else. */
function priceOf(state, costs) {
    return costs.map(effect => {
        if (effect.type !== 'meter.add') return COST_NAMES[effect.type] ? `${COST_NAMES[effect.type]} ${effect.value > 0 ? '+' : ''}${effect.value}` : '';
        const { name } = byId(state.kamige.meters, effect.meter) ?? {};
        return name ? `${name} ${effect.amount > 0 ? 'rises' : 'falls'}` : '';
    }).filter(Boolean).join(', ');
}

/** Taking the costly way can give the facts without earning credit for proving them. */
export function costlyHearingEffects(def, remaining = list(def.contradictions)) {
    const route = def.routes?.costly;
    const proof = remaining.flatMap(entry => list(entry?.effects));
    const earned = route?.proofRewards === false ? proof.filter(effect => KAMIGE_TABLES.summaryEffects.includes(effect?.type)) : proof;
    return [...list(route?.effects), ...earned, ...list(def.rewards)];
}

function costlyCard(state, { def, live }, id) {
    const route = def.routes?.costly;
    const costs = list(route?.effects);
    if (!route || !costsPayable(state, costs)) return null;
    const rows = clone(costlyHearingEffects(def, unbroken(def, live)));
    return card(id('cost'), 'act', route.text, {
        chance: 100,
        sealed: { criticalSuccess: rows, success: rows, partial: rows, failure: rows, criticalFailure: rows },
        hearing: { id: def.id, route: 'costly', price: priceOf(state, costs) },
    });
}

/**
 * The cards of a hearing or a question, or null when the scene has neither left.
 * @param {(name: string) => string} id makes a card id for this offer
 * @returns {{choices: object[], deduction?: {id: string, question: string}}|null}
 */
export function hearingOffer(state, game, scene, ctx, id) {
    const open = unsettledIn(state, game.world, scene);
    if (!open) return null;
    if (open.question) return { choices: [], deduction: { id: open.question.id, question: open.question.question } };
    const running = runningHearing(state, game.world);
    if (!running) {
        const { hearing } = open;
        if (!ctx.canTalk(hearing.npc)) {
            // Nobody left to hear: the scene goes on with what the hearing always gives.
            return { choices: [card(id('go'), 'scene-on', 'Move on without them', { sceneCard: { done: [hearing.id], cut: true } })] };
        }
        return { choices: [card(id('hear'), 'hearing', `Hear what ${ctx.nameOf(hearing.npc)} has to say`, { npc: hearing.npc, hearing: { id: hearing.id } })] };
    }
    const { def, live } = running;
    return {
        choices: [
            ...live.shown.filter(statement => !live.pressed.includes(statement)).map(statement => card(
                id(`p${statementNumber(def, statement)}`), 'press', `Press statement ${statementNumber(def, statement)}`, { press: statement },
            )),
            skillCard(state, game, running, ctx, id),
            costlyCard(state, running, id),
        ].filter(Boolean),
    };
}

/** What a hearing nobody could hold still gives, so its facts are never lost. */
export function skippedHearing(world, scene, done) {
    const hearing = hearingOf(world, scene);
    return hearing && done.includes(hearing.id)
        ? clone(list(hearing.rewards).filter(effect => KAMIGE_TABLES.summaryEffects.includes(effect.type)))
        : [];
}

// ---------------------------------------------------------- start, press, end

/** Opens the scene's hearing with full patience. Starting again after a pause does the same. */
export function startHearing(state, game, scene) {
    const def = unsettledIn(state, game.world, scene)?.hearing;
    if (!def || state.kamige.testimony) throw new PlayError(409, 'no_testimony', 'There is no hearing to open here. Look at the choices on offer.');
    return [event('testimony.started', state.turn, {
        id: def.id,
        decisive: def.decisive === true,
        shown: list(def.statements).filter(statement => !statement.later).map(statement => statement.id),
        patience: HEARING.patience,
    })];
}

/** Presses one statement: they say more, and it costs nothing. */
export function pressStatement(state, game, statementId) {
    const running = runningHearing(state, game.world);
    if (!running) throw new PlayError(409, 'no_testimony', 'Nobody is giving testimony now. Look at the choices on offer.');
    const statement = running.live.shown.includes(statementId) ? byId(running.def.statements, statementId) : null;
    if (!statement) throw new PlayError(400, 'statement_unknown', 'They have not said that. Pick one of the statements shown.');
    if (running.live.pressed.includes(statementId)) return [];
    const record = recorder(state, game);
    record.add(event('testimony.pressed', state.turn, {
        id: running.def.id,
        statement: statementId,
        ...(statement.press?.adds ? { shows: statement.press.adds } : {}),
    }));
    if (statement.press?.reveals) record.apply([{ type: 'fact.reveal', id: statement.press.reveals }]);
    return record.events;
}

/** Breaks one contradiction, and ends the hearing when it was the last. */
function breakStatement(record, def, entry, data) {
    const live = record.state().kamige.testimony;
    const last = unbroken(def, live).length === 1;
    const shows = byId(def.statements, entry.next)?.later ? entry.next : null;
    record.add(event('testimony.presented', record.state().turn, {
        id: def.id,
        statement: entry.statement,
        result: 'contradiction',
        breaks: def.contradictions.indexOf(entry),
        ...(shows ? { shows } : {}),
        ...data,
    }));
    return last;
}

function presentInHearing(state, game, { def, live }, input, evidence) {
    if (!live.shown.includes(input.statement)) throw new PlayError(400, 'statement_unknown', 'They have not said that. Pick one of the statements shown.');
    const aimed = list(def.contradictions).filter(item => item.statement === input.statement);
    if (aimed.length && !unbroken(def, live).some(item => aimed.includes(item))) {
        throw new PlayError(409, 'statement_broken', 'That statement is already broken. Pick one that still stands.');
    }
    const record = recorder(state, game);
    const data = { evidence: { [evidence.kind]: evidence.id }, requestId: input.requestId };
    const entry = unbroken(def, live).find(item => item.statement === input.statement && sameEvidence(item.evidence, evidence));
    if (entry) {
        const effects = breakEffects(def, live, entry);
        const last = breakStatement(record, def, entry, data);
        record.apply(effects);
        if (last) record.add(event('testimony.ended', state.turn, { id: def.id, reason: 'solved' }));
        endIfOver(record, game);
        return { events: record.events, outcome: { result: 'contradiction', text: entry.reveal ?? '' } };
    }
    record.add(event('testimony.presented', state.turn, { id: def.id, statement: input.statement, result: 'no-match', ...data }));
    if (record.state().kamige.testimony.patience > 0) return { events: record.events, outcome: { result: 'no-match' } };
    if (live.decisive) {
        record.add(event('testimony.ended', state.turn, { id: def.id, reason: 'failed' }));
        record.add(event('ending.triggered', state.turn, { ...lostEnding(record.state(), game.world), at: game.at ?? null }));
        return { events: record.events, outcome: { result: 'failed' } };
    }
    record.add(event('testimony.ended', state.turn, { id: def.id, reason: 'paused' }));
    record.apply([{ type: 'resolve', value: -HEARING.pausedResolve }]);
    endIfOver(record, game);
    return { events: record.events, outcome: { result: 'paused' } };
}

function answerQuestion(state, game, question, input, evidence) {
    const record = recorder(state, game);
    const right = sameEvidence(question.answer, evidence);
    const left = (state.kamige.tries?.[question.id] ?? QUESTION.pool) - (right ? 0 : QUESTION.wrong);
    record.add(event('deduction.answered', state.turn, {
        id: question.id,
        evidence: { [evidence.kind]: evidence.id },
        result: right ? 'right' : left > 0 ? 'wrong' : 'failed',
        left,
        requestId: input.requestId,
    }));
    // What the story cannot do without comes with the end of the question, however it ends.
    record.apply([...(right ? list(question.effects) : []), ...(right || left <= 0 ? list(question.rewards) : [])]);
    endIfOver(record, game);
    return { events: record.events, outcome: { result: right ? 'right' : left > 0 ? 'wrong' : 'failed', text: right ? question.reveal ?? '' : left > 0 ? '' : question.missed ?? '' } };
}

/**
 * Puts an item or a fact against a statement, or answers the scene's question.
 * It costs no turn. The caller has checked that the table is settled.
 * @returns {{events: object[], outcome: {result: string, text?: string}}}
 */
export function presentEvidence(state, game, scene, input) {
    if (!state.kamige) throw new PlayError(409, 'not_a_kamige', 'Only a kamige has testimony. Open one from Kamige Maker.');
    const running = runningHearing(state, game.world);
    const question = running ? null : unsettledIn(state, game.world, scene)?.question;
    if (!running && !question) throw new PlayError(409, 'no_testimony', 'Nobody is asking for evidence now. Look at the choices on offer.');
    const evidence = readEvidence(input.evidence);
    if (!evidence || (running && evidence.kind === 'npc') || !holds(state, game.world, evidence)) {
        throw new PlayError(400, 'evidence_unknown', 'You do not have that. Pick something from your Items or your Journal.');
    }
    return running ? presentInHearing(state, game, running, input, evidence) : answerQuestion(state, game, question, input, evidence);
}

const wordsOf = text => new Set(String(text ?? '').toLowerCase().match(/[a-z']{4,}/g) ?? []);

/** Words that say nothing about what a line is about. */
const FILLER = new Set(('the and you your yours she her hers him his its they them their was were are had has have been did does not for but how who why what when where which with '
    + 'that this than then there here from into out any all can could would should will just very really about over some one own say says said tell told again ever never time think know mean like want sure thing things anyone everyone everything nothing else only you\'re don\'t didn\'t i\'m it\'s').split(' '));

/** What a typed line and a statement are about: short names and nouns count too ('Kit', 'bus'). */
const topicsOf = text => new Set((String(text ?? '').toLowerCase().match(/[a-z']{3,}/g) ?? []).map(word => word.replace(/^'+|'s?$/g, '').replace(/(..[^s])s$/, '$1')).filter(word => word.length > 2 && !FILLER.has(word)));

/** Something carried whose name is in the words, by its last word. */
function namedItem(state, text) {
    const said = wordsOf(text);
    return [...list(state.adventure?.pockets), ...list(state.sheet?.inventory)]
        .find(item => typeof item?.key === 'string' && said.has([...wordsOf(item.name)].at(-1))) ?? null;
}

/**
 * Typed words in a hearing: they can press a statement, and only point at evidence.
 * Showing something is always the player's own press, so a guess never costs a pip.
 * @returns {{statement: string}|{text: string}}
 */
export function readTyped(state, world, text) {
    const { def, live } = runningHearing(state, world);
    const item = namedItem(state, text);
    if (item) return { text: `To show ${item.name}, pick a statement and use Present. Typing it changes nothing.` };
    const said = topicsOf(text);
    const number = Number(/\bstatement (\d)\b/i.exec(text)?.[1]);
    const shared = statement => [...topicsOf(statement.text)].filter(word => said.has(word)).length;
    const best = def.statements
        .filter(statement => live.shown.includes(statement.id))
        .map(statement => ({ id: statement.id, score: statementNumber(def, statement.id) === number ? 99 : shared(statement) }))
        .sort((a, b) => b.score - a.score)[0];
    return best?.score >= 2 ? { statement: best.id } : { text: 'That matches no statement. Press one, or present something against it.' };
}

/**
 * What the person heard is asked to say about the newest press or present, once
 * the game has decided it. `key` tells which answer the words belong to.
 * @returns {{key: {id: string, statement: string, n: number}, ctx: object}|null}
 */
export function reactionContext(state, world) {
    const { testimony, verdict } = state.kamige ?? {};
    const said = testimony ? testimony.said : verdict?.breaks === undefined ? null : { ...verdict, how: 'contradiction' };
    const def = said ? byId(world?.sealed?.kamige?.testimonies, testimony?.id ?? verdict.id) : null;
    const statement = byId(def?.statements, said?.statement);
    if (!statement) return null;
    const result = ['contradiction', 'no-match'].includes(said.how) ? said.how : 'pressed';
    const evidence = testimony ? testimony.presented.at(-1)?.evidence : said.evidence;
    const member = byId(world.sealed?.cast, def.npc);
    const name = member?.name ?? def.npc;
    const broken = def.contradictions[testimony ? testimony.broken.at(-1) : verdict.breaks];
    return {
        key: { id: def.id, statement: statement.id, n: said.n },
        ctx: {
            npc: def.npc,
            name,
            role: String(member?.role ?? ''),
            disposition: Number(state.npcs?.[def.npc]?.disposition) || 0,
            place: String(state.scene?.title ?? ''),
            line: result === 'pressed' ? 'Tell me more about that.' : 'Then how do you explain this?',
            kind: 'ask',
            outcome: null,
            won: result !== 'no-match',
            gist: { 'pressed': statement.press?.gist, 'contradiction': broken?.reveal }[result]
                || `${name} sees nothing in it that touches what they said.`,
            hearing: {
                result,
                statement: statement.text,
                ...(result !== 'pressed' && evidence ? { shown: evidenceName(state, world, evidence) } : {}),
            },
        },
    };
}

/** Whether the answer these words were written for is still the newest one. */
export function reactionLands(state, key) {
    const newest = state.status === 'active' ? reactionContextKey(state) : null;
    return Boolean(newest) && newest.id === key.id && newest.statement === key.statement && newest.n === key.n;
}

function reactionContextKey({ kamige }) {
    const said = kamige?.testimony ? kamige.testimony.said : kamige?.verdict;
    return said?.statement ? { id: kamige.testimony?.id ?? said.id, statement: said.statement, n: said.n } : null;
}

/** After a turn spent on 'press hard' or the costly way: what it did to the hearing. */
export function hearingTurnEvents(state, game, choice, outcome) {
    const running = runningHearing(state, game.world);
    if (!running || choice.hearing?.id !== running.def.id || !choice.hearing.route) return [];
    const { def, live } = running;
    const record = recorder(state, game);
    if (choice.hearing.route === 'costly') {
        record.add(event('testimony.ended', state.turn, { id: def.id, reason: 'forced' }));
    } else if (WON.has(outcome)) {
        const weak = weakPoint(def, live);
        if (weak) record.add(event('testimony.marked', state.turn, { id: def.id, statement: weak.statement }));
    }
    return record.events;
}

// --------------------------------------------------------------------- hints

/** What a hint can be about now: a statement still standing, or the open question. */
function hintSubject(state, world, scene) {
    const running = runningHearing(state, world);
    if (running) {
        const entry = unbroken(running.def, running.live)[0];
        const index = running.def.contradictions.indexOf(entry);
        const answer = `Present ${evidenceName(state, world, entry.evidence)} against statement ${statementNumber(running.def, entry.statement)}.`;
        return { id: running.def.id, key: `${running.def.id}:${index}`, hints: list(entry.hints), answer };
    }
    const question = unsettledIn(state, world, scene)?.question;
    return question
        ? { id: question.id, key: question.id, hints: list(question.hints), answer: `Answer with ${evidenceName(state, world, question.answer)}.` }
        : null;
}

/** The hints already bought for what is open now, and whether another is sold here. */
export function openHints(state, world, scene, tierId) {
    const subject = hintSubject(state, world, scene);
    if (!subject) return null;
    const bought = state.kamige.hints?.[subject.key] ?? 0;
    const texts = [...subject.hints.slice(0, HINT_LEVELS.length - 1), subject.hints[HINT_LEVELS.length - 1] ?? subject.answer];
    const price = HINT_PRICES[tierId]?.[bought];
    return {
        id: subject.id,
        texts: texts.slice(0, bought),
        next: bought < HINT_LEVELS.length && Array.isArray(price) ? { level: HINT_LEVELS[bought], price: clone(price) } : null,
    };
}

/** Buys the next hint, at the price a lead's hint has on this difficulty. */
export function hintHearing(state, game, scene, input) {
    const subject = hintSubject(state, game.world, scene);
    if (!subject || subject.id !== input.puzzleId) throw new PlayError(409, 'no_testimony', 'There is nothing open to give a hint on. Look at the choices on offer.');
    const level = state.kamige.hints?.[subject.key] ?? 0;
    if (level >= HINT_LEVELS.length) throw new PlayError(409, 'no_more_hints', 'You already have every hint for this.');
    const price = HINT_PRICES[game.tierId]?.[level];
    if (!Array.isArray(price)) throw new PlayError(409, 'hint_not_offered', 'This difficulty offers no further hint here.');
    if (!costsPayable(state, price)) throw new PlayError(409, 'hint_unaffordable', 'You do not have enough to spare for that hint.');
    const record = recorder(state, game);
    record.add(event('testimony.hinted', state.turn, { id: subject.id, key: subject.key, level: HINT_LEVELS[level], requestId: input.requestId }));
    record.apply(price);
    const { texts } = openHints(record.state(), game.world, scene, game.tierId);
    return { events: record.events, outcome: { puzzleId: subject.id, level: HINT_LEVELS[level], text: texts.at(-1) ?? '' } };
}

/** What the person says when the costly way gets through to them, as the turn's own words. */
export function yielded(state, world) {
    const choice = list(state.choices?.offered).find(entry => entry.id === state.current?.choiceId);
    if (choice?.hearing?.route !== 'costly') return [];
    const def = byId(world?.sealed?.kamige?.testimonies, choice.hearing.id);
    return def?.routes.costly.says ? [{ tag: 'say', speaker: def.npc, text: def.routes.costly.says }] : [];
}

/**
 * What a turn spent on 'press hard' or the costly way settled, for the story's
 * words and the check that they claim nothing else. Null for any other turn.
 */
export function turnHearing(state, world, outcome) {
    const choice = list(state.choices?.offered).find(entry => entry.id === state.current?.choiceId);
    const def = choice?.hearing?.route ? byId(world?.sealed?.kamige?.testimonies, choice.hearing.id) : null;
    if (!def) return null;
    const name = byId(world.sealed?.cast, def.npc)?.name ?? def.npc;
    if (choice.hearing.route === 'costly') {
        const { says } = def.routes.costly;
        return { result: 'contradiction', statement: '', show: `${name} stops holding out and tells the truth${says ? `: '${says}'` : '.'}` };
    }
    if (!WON.has(outcome)) return { result: 'no-match', statement: '', show: `${name} gives nothing away and stands by every word.` };
    const statement = byId(def.statements, list(state.kamige.testimony?.marked).at(-1))?.text ?? '';
    return { result: 'marked', statement, show: `${name} falters over one thing they said: '${statement}' They take nothing back, and nothing is proved yet.` };
}
