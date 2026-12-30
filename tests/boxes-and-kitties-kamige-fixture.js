// A small kamige made from The Lantern Below, played in memory with no model.
// Shared by the kamige rule, public view and simulation suites.
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { chapterOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { CAMPAIGN_ID, commit, seedFrom } from './boxes-and-kitties-play-harness.js';
import { evaluateCondition } from '../src/boxes-and-kitties/rules/endings.js';

export const SCENES_PER_CHAPTER = Object.freeze({ short: 4, standard: 5, long: 7, epic: 9 });

const METERS = [
    { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' },
    { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' },
    { id: 'rumour', name: 'Rumour', icon: 'eye' },
];

const locations = LANTERN_BELOW_WORLD.sealed.locations;

function decisionFor(id, npc) {
    return {
        id: `${id}-ask`,
        prompt: `What do you do about ${id}?`,
        options: [
            { id: 'warm', label: `Stay beside them in ${id}`, effects: [{ type: 'meter.add', meter: 'heart', npc, amount: 1 }] },
            { id: 'honest', label: `Tell them the truth in ${id}`, effects: [{ type: 'meter.add', meter: 'trust', npc, amount: 1 }] },
            { id: 'loud', label: `Make a scene in ${id}`, effects: [{ type: 'meter.add', meter: 'rumour', amount: 1 }] },
        ],
    };
}

/**
 * A chart with the pack's number of scenes on every path. Scene 2 of each
 * chapter exists twice, and the first decision picks which one is shown.
 */
export function kamigeSealed(lengthId = 'short', { systems = {} } = {}) {
    const scenes = [];
    const talks = {};
    const count = SCENES_PER_CHAPTER[lengthId];
    const add = (id, act, n, extra = {}) => {
        const place = locations[(act * 2 + n) % locations.length];
        const npc = n % 2 ? 'ada' : 'martin';
        const scene = {
            id,
            act,
            title: `Scene ${id}`,
            place: place.id,
            present: [npc],
            kind: 'story',
            goal: `Secret goal of ${id}`,
            route: 'common',
            decisions: [decisionFor(id, npc)],
            required: [`${id}-must`],
            checked: place.affordances.slice(0, 2).map(entry => entry.id),
            ...extra,
        };
        scenes.push(scene);
        talks[id] = scene.required.length ? [
            { id: `${id}-must`, npc, kind: 'ask', label: `Ask what matters in ${id}`, gist: `They tell you what matters in ${id}.`, effects: [{ type: 'flag.set', id: 'journal_read' }] },
            { id: `${id}-may`, npc, kind: 'tell', label: `Tell them a small thing in ${id}`, gist: `They hear a small thing in ${id}.`, effects: [{ type: 'meter.add', meter: 'heart', npc, amount: 1 }] },
        ] : [];
    };
    for (let act = 1; act <= KAMIGE_TABLES.chapters; act++) {
        for (let n = 1; n <= count; n++) {
            const id = `c${act}s${n}`;
            if (act === KAMIGE_TABLES.chapters && n === count) add(id, act, n, { kind: 'finale', decisions: [], required: [], checked: [] });
            else if (n === 2) {
                add(`${id}a`, act, n, { when: { chose: `c${act}s1-ask:warm` } });
                add(`${id}b`, act, n, { when: { not: { chose: `c${act}s1-ask:warm` } } });
            } else if (n === 3) add(id, act, n, { decisions: [], required: [], checked: [] });
            else add(id, act, n);
        }
    }
    return {
        schema: 'bk.kamige/1',
        focus: 'romance',
        script: 'live',
        meters: METERS,
        bonded: ['ada', 'martin'],
        systems: { fights: false, trading: false, calamities: false, levels: false, ...systems },
        chart: { schema: 'bk.scenes/1', scenes },
        talks,
    };
}

export function kamigeWorld(lengthId = 'short', options) {
    return { ...LANTERN_BELOW_WORLD, sealed: { ...LANTERN_BELOW_WORLD.sealed, kamige: kamigeSealed(lengthId, options) } };
}

/** A begun kamige, its first events in the order the service writes them. */
export function newKamige({ lengthId = 'short', seedText = 'seed', tierId = 'alley-cat', world = kamigeWorld(lengthId), guest, carried } = {}) {
    const game = { campaignId: CAMPAIGN_ID, seed: seedFrom(seedText), tierId, lengthId, signatureId: 'none', genreId: 'cosmic-horror', world, at: '2026-12-23T10:00:00.000Z', guest, carried };
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, tierId);
    const initial = createInitialState({ sheet, world, tierId, lengthId });
    const log = [];
    const step = (state, events) => {
        log.push(...events);
        return commit(state, events, game);
    };
    let state = step(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId: game.campaignId, state: initial } }]);
    const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
    enabled.push(...kamigeBeginEvents(applyPreview(state, enabled, game.at), game));
    enabled.push(...puzzleAuthorEvents(applyPreview(state, enabled, game.at), game));
    state = step(state, enabled);
    state = step(state, tm.openingEvents(state, game));
    return { game, state, log, step };
}

/** Everything the player can press now: the offered cards and the Talk chips. */
export function cardsOf(state) {
    return [...(state.choices?.offered ?? []), ...(state.choices?.talks ?? [])];
}

/** One press, and the narration after it when the turn is over. */
export function press(play, card) {
    const { game, step } = play;
    play.state = step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: card.id }).events);
    if (play.state.status === 'active' && play.state.phase === 'narrating') play.state = step(play.state, tm.turnJob(play.state, game).events);
    return play.state;
}

/** Plays on to the next scene. `answer(cards, state)` picks among a decision's answers. */
export function toNextScene(play, answer = cards => cards[0]) {
    const first = play.state.kamige.scene.id;
    for (let n = 0; play.state.kamige.scene.id === first && play.state.phase === 'awaiting-choice' && play.state.status === 'active'; n++) {
        if (n > 30) throw new Error(`stuck in ${first}`);
        const { offered = [], talks = [] } = play.state.choices;
        const answers = offered.filter(card => card.decision);
        if (play.state.mode === 'dialogue') press(play, offered.find(card => card.line?.topic === `line-${first}-must`) ?? offered.at(-1));
        else if (answers.length) press(play, answer(answers, play.state));
        else press(play, offered.find(card => card.kind === 'scene-on') ?? talks[0] ?? offered.at(-1));
    }
    return play.state;
}

export function chapterOfferId(state) {
    const offers = chapterOffers(state);
    const offer = offers.find(entry => entry.id === 'hardy') ?? offers.find(entry => entry.id === 'train-most');
    if (!offer) throw new Error('Expected a chapter break with Hardy or training on offer');
    return offer.id;
}

export function nextChapter(play) {
    play.state = play.step(play.state, tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: chapterOfferId(play.state), rest: 2 }).events);
    return play.state;
}

/**
 * The next press of a reader who hears every line before answering.
 * `answer(cards, state)` picks among a decision's answers.
 */
export function nextCard(state, world, answer) {
    const { offered } = state.choices;
    const talks = offeredTalks(state, { world });
    if (state.adventure.talk) return offered.find(card => card.line?.topic.startsWith('line-')) ?? offered.at(-1);
    const unheard = (world.sealed.kamige.talks[state.kamige.scene.id] ?? [])
        .filter(line => !line.when || evaluateCondition(line.when, state))
        .filter(line => !state.adventure.topics?.[line.npc]?.spent?.includes(`line-${line.id}`));
    const chip = talks.find(card => unheard.some(line => line.npc === card.npc));
    if (chip) return chip;
    const heard = offered.find(card => card.kind === 'hearing' || card.kind === 'press');
    if (heard) return heard;
    const answers = offered.filter(card => card.decision);
    return answers.length ? answer(answers, state) : offered.find(card => card.kind === 'scene-on') ?? offered.at(-1);
}

/** The answer named in `names` as '<decision>:<option>', if it is offered. */
export function named(cards, names) {
    return cards.find(card => names.includes(`${card.decision.decision}:${card.decision.option}`));
}

/** The one form of the right evidence the reader holds. */
export function held(state, { npc, fact, item }) {
    if (npc) return { npc };
    return fact && state.revealedFacts.includes(fact) ? { fact } : { item };
}

/** What the open hearing or question needs next, or null. */
export function evidenceFor(state, world) {
    const { deduction } = state.choices;
    const { deductions = [], testimonies = [] } = world.sealed.kamige;
    if (deduction) return { evidence: held(state, deductions.find(entry => entry.id === deduction.id).answer) };
    const live = state.kamige.testimony;
    if (!live || state.choices.offered.some(card => card.kind === 'press')) return null;
    const open = testimonies.find(entry => entry.id === live.id).contradictions.find((entry, index) => !live.broken.includes(index));
    return { statement: open.statement, evidence: held(state, open.evidence) };
}

/**
 * Plays to an ending. `pick(cards, state, n)` returns the card to press.
 * `solve` shows the right evidence whenever it is asked for, and `until(state)`
 * stops the play early. `tell: false` leaves a finished game without its last words.
 */
export function playKamige(play, pick, { maxSteps = 600, solve = false, until = () => false, tell = true } = {}) {
    let steps = 0;
    while (play.state.status === 'active' && !until(play.state)) {
        if (++steps > maxSteps) throw new Error(`no ending after ${maxSteps} steps, in ${play.state.kamige?.scene?.id} (${play.state.phase})`);
        const needed = solve && play.state.phase === 'awaiting-choice' ? evidenceFor(play.state, play.game.world) : null;
        if (needed) play.state = play.step(play.state, tm.present(play.state, play.game, { requestId: `show-${steps}`, ...needed }).events);
        else if (play.state.phase === 'awaiting-advance') nextChapter(play);
        else if (play.state.phase === 'awaiting-choice') press(play, pick(cardsOf(play.state), play.state, steps));
        else throw new Error(`unexpected phase ${play.state.phase}`);
    }
    if (tell && play.state.status === 'ending') play.state = play.step(play.state, tm.epilogueJob(play.state, play.game).events);
    play.steps = steps;
    return play;
}
