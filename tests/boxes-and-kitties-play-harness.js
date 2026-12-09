// Plays Boxes & Kitties campaigns in memory through the pure turn machine.
// Shared by the turn machine, reroll, endings and balance suites.
import crypto from 'node:crypto';

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { pickIndex, rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';

export const CAMPAIGN_ID = 'abcdefghijklmnopqrst';

export function seedFrom(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export function newGame({
    tierId = 'alley-cat',
    lengthId = 'standard',
    seedText = 'seed',
    archetype = 'scout',
    world = LANTERN_BELOW_WORLD,
    signatureId = 'forbidden-knowledge',
    genreId = 'cosmic-horror',
    campaignId = CAMPAIGN_ID,
} = {}) {
    const game = {
        campaignId,
        seed: seedFrom(seedText),
        tierId,
        lengthId,
        signatureId,
        genreId,
        world,
        at: '2026-12-09T10:00:00.000Z',
    };
    const sheet = buildCharacter({ name: 'Pip', archetype }, tierId);
    const initial = createInitialState({ sheet, world, tierId, lengthId });
    let state = commit(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId, state: initial } }], game);
    state = commit(state, tm.openingEvents(state, game), game);
    return { game, state };
}

/**
 * Commits events the way the store does: one hash-chained batch per command,
 * so seq moves on by one each time.
 */
export function commit(state, events, game) {
    const head = { seq: state?.seq ?? 0, hash: state?.headHash ?? genesisHash(game.campaignId) };
    const batch = buildBatch({ head, events, at: game.at });
    return reduceAll(batch.records, state);
}

/** Runs one turn machine command and commits its events. */
export function run(state, game, command, ...args) {
    const result = command(state, game, ...args);
    return { ...result, state: result.events.length ? commit(state, result.events, game) : state };
}

function best(choices, score) {
    return [...choices].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))[0];
}

/** Players pick a choice id (or forfeit) from the offered set. */
export const PLAYERS = Object.freeze({
    random(state, game) {
        if (rollFor(game.seed, game.campaignId, state.turn, 'surprise:2') === 100) return { forfeit: true };
        const offered = state.choices.offered;
        return { choiceId: offered[pickIndex(rollFor(game.seed, game.campaignId, state.turn, 'surprise:1'), offered.length)].id };
    },
    cautious(state) {
        return { choiceId: best(state.choices.offered, choice => choice.chance).id };
    },
    greedy(state) {
        const offered = state.choices.offered;
        const sheet = state.sheet;
        if (sheet.health.now / sheet.health.max < 0.35 || sheet.resolve.now / sheet.resolve.max < 0.35) {
            const recover = offered.filter(choice => choice.reward.includes('recover'));
            if (recover.length) return { choiceId: best(recover, choice => choice.chance).id };
        }
        const progress = offered.filter(choice => choice.reward.includes('progress'));
        return { choiceId: best(progress.length ? progress : offered, choice => choice.chance).id };
    },
});

/**
 * Plays one campaign to its sealed-ready end. Returns the final state and a
 * count of turns resolved. Throws if the campaign ever runs past the turn cap.
 */
export function playCampaign({ game, state }, player = PLAYERS.greedy, { advanceId = 'hardy', rest = 2, maxSteps = 400 } = {}) {
    let steps = 0;
    while (state.status === 'active') {
        if (steps++ > maxSteps) throw new Error('campaign did not end');
        if (state.phase === 'awaiting-choice') {
            const pick = player(state, game);
            if (pick.forfeit) {
                state = tm.forfeit(state, game, { seq: state.seq, confirm: 'forfeit' }).after;
                break;
            }
            state = tm.choose(state, game, { seq: state.seq, choiceId: pick.choiceId }).after;
            if (state.status !== 'active') break;
            state = tm.turnJob(state, game).after;
        } else if (state.phase === 'awaiting-advance') {
            state = tm.advance(state, game, { seq: state.seq, advanceId, rest }).after;
        } else {
            throw new Error(`unexpected phase ${state.phase}`);
        }
    }
    if (state.status === 'ending') state = tm.epilogueJob(state, game).after;
    return state;
}
