import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { loadBundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { activeEdge } from '../src/boxes-and-kitties/rules/adventure.js';
import { actOnItem, resealOffered } from '../src/boxes-and-kitties/rules/items.js';
import {
    answerText,
    autoNudgeEvent,
    campaignPuzzles,
    checkPuzzle,
    hintLead,
    leadCards,
    matchTrigger,
    nextHint,
    puzzleAuthorEvents,
    stepRewards,
} from '../src/boxes-and-kitties/rules/puzzles.js';
import { HINT_PRICES, PUZZLE_PATTERNS, PUZZLE_REWARDS, PUZZLE_STEPS, PUZZLES_PER_LENGTH, TRIGGER_TYPES } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { leadsText } from '../src/boxes-and-kitties/prompts/context.js';
import { verifyNarration } from '../src/boxes-and-kitties/narration-verify.js';
import { narrationQuestions, narrationState } from '../src/boxes-and-kitties/decision-sites.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { buildPuzzles, NPC_PATTERNS } from '../src/boxes-and-kitties/worldgen/puzzles.js';
import { stockWorld } from '../src/boxes-and-kitties/worldgen/stock.js';
import { commit } from './boxes-and-kitties-play-harness.js';
import { adventureGame, author, carried, goTo, settle, solveByItems } from './boxes-and-kitties-puzzle-helpers.js';

const types = events => events.map(event => event.type);
const eventOf = (events, type) => events.find(event => event.type === type);

/** The Lantern Below with its standard leads authored, standing on the quay where the first is found. */
function lantern(options = {}) {
    const { game, state } = adventureGame(options);
    return { game, state: commit(state, puzzleAuthorEvents(state, game), game) };
}

/** The first lead found and its first step done, the hero facing Ada with fresh cards (and the lead's route cards). */
function facingAda(options = {}) {
    const { game, state: start } = lantern(options);
    let state = settle(start, game);
    state = goTo(state, game, 'harbour-office', ['ada']);
    state = commit(state, [tm.offerEvent(state, game, 0)], game);
    return { game, state };
}

function refused(code, run) {
    assert.throws(run, error => error.code === code, `expected ${code}`);
}

const WINS = new Set(['SUCCESS', 'PARTIAL SUCCESS', 'CRITICAL SUCCESS']);

/** A seed whose check on the lead skill card wins (or fails), found by playing it. */
function seededFor(wantWin) {
    for (let n = 0; n < 400; n += 1) {
        const { game, state } = facingAda({ seedText: `route-${n}` });
        const card = state.choices.leads.find(entry => entry.lead.route === 'skill');
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: card.id });
        if (WINS.has(eventOf(chosen.events, 'roll.resolved').data.outcome) === wantWin) return { game, state, card };
    }
    throw new Error('no seed found');
}

describe('Boxes & Kitties puzzle leads', () => {
    it('every pattern builds a valid lead: 2 to 5 steps, real triggers, hints per step and three routes per lock', () => {
        const world = stockWorld({ genreId: 'high-fantasy', seed: 'pz-patterns' });
        const defs = [
            ...buildPuzzles(world.sealed, { words: PUZZLE_PATTERNS.slice(0, 4).map(pattern => ({ pattern, act: 1 })) }).puzzles,
            ...buildPuzzles(world.sealed, { words: PUZZLE_PATTERNS.slice(4).map(pattern => ({ pattern, act: 1 })) }).puzzles,
        ];
        assert.deepEqual(defs.map(def => def.pattern), PUZZLE_PATTERNS);
        for (const def of defs) {
            const verdict = checkPuzzle(def, world);
            assert.ok(verdict.ok, `${def.pattern}: ${verdict.errors.join(', ')}`);
            assert.ok(def.steps.length >= PUZZLE_STEPS.min && def.steps.length <= PUZZLE_STEPS.max, def.pattern);
            for (const step of def.steps) assert.ok(TRIGGER_TYPES.includes(step.trigger.type));
            assert.equal(def.hints.length, def.steps.length);
            for (const pair of def.hints) assert.equal(pair.length, 2);
            const lock = def.steps.at(-1);
            assert.equal(def.routes.skill.step, lock.id);
            assert.equal(def.routes.costly.step, lock.id);
            assert.equal(NPC_PATTERNS.includes(def.pattern), Boolean(def.holder.npc), `${def.pattern} holder`);
            const { game, state } = adventureGame({ world, seedText: def.pattern });
            assert.equal(solveByItems(author(state, game, [def]), game, def.id).adventure.puzzles[def.id].status, 'solved');
        }
    });

    it('checkPuzzle refuses a broken lead and repairs missing hint words with stock ones', () => {
        const world = stockWorld({ genreId: 'high-fantasy', seed: 'pz-broken' });
        const [def] = buildPuzzles(world.sealed, { words: [{ pattern: 'combine-and-use', act: 1 }], count: 1 }).puzzles;
        const broken = (change) => {
            const copy = structuredClone(def);
            change(copy);
            return checkPuzzle(copy, world);
        };
        assert.ok(broken(copy => { copy.steps[0].effects = []; }).errors.includes('step.s2:key_unobtainable'), 'a key nobody hands out');
        assert.ok(broken(copy => { copy.steps[2].trigger.item = copy.items[0].key; }).errors.includes('step.s3:key_consumed'), 'a key used up earlier');
        assert.ok(broken(copy => { copy.steps[1].effects.push({ type: 'item.lose', key: copy.items[2].key, pocket: true }); }).errors.includes('step.s2:consumes_other'));
        assert.ok(broken(copy => { copy.pattern = 'riddle'; }).errors.includes('pattern'));
        assert.ok(broken(copy => { copy.steps[0].trigger.type = 'shout'; }).errors.includes('step.s1:trigger'));
        assert.ok(broken(copy => { copy.steps = [copy.steps[0]]; }).errors.includes('steps:count'));
        assert.ok(broken(copy => { delete copy.routes.costly; }).errors.includes('routes'));
        assert.ok(broken(copy => { copy.steps[1].effects.push({ type: 'objective', value: 5 }); }).errors.includes('step.s2:effect'));
        const repaired = broken(copy => { copy.hints = []; });
        assert.ok(repaired.ok);
        assert.ok(repaired.repaired.includes('hints.0.0'));
        assert.equal(repaired.puzzle.hints.length, def.steps.length);
    });

    it('a campaign takes leads by story length, and authoring again never duplicates one', () => {
        for (const [lengthId, count] of Object.entries(PUZZLES_PER_LENGTH)) {
            assert.equal(campaignPuzzles(LANTERN_BELOW_WORLD, { lengthId }).length, count, lengthId);
        }
        assert.deepEqual(campaignPuzzles(LANTERN_BELOW_WORLD, { lengthId: 'standard' }).map(def => def.act), [1, 2]);
        const { game, state } = lantern();
        assert.deepEqual(Object.keys(state.adventure.puzzles), ['pz-1', 'pz-2']);
        assert.deepEqual(puzzleAuthorEvents(state, game), [], 'idempotent');
        const own = structuredClone(LANTERN_BELOW_WORLD);
        delete own.sealed.puzzles;
        assert.equal(campaignPuzzles(own, { lengthId: 'standard', genreId: 'open-table' }).length, 0, 'the player\'s own world gets no stock leads');
        assert.equal(campaignPuzzles(own, { lengthId: 'standard' }).length, 2, 'an older world without leads gets stock ones');
        for (const def of campaignPuzzles(LANTERN_BELOW_WORLD, { lengthId: 'epic' })) assert.ok(checkPuzzle(def, LANTERN_BELOW_WORLD).ok, def.id);
    });

    it('bundled scenarios carry their own words for their leads, including all three Doors leads', () => {
        const { entries, rejected } = loadBundledScenarios();
        assert.deepEqual(rejected, []);
        const titles = id => entries[id].world.sealed.puzzles.map(def => def.title);
        assert.deepEqual(titles('the-lantern-below'), ['The Other Key', 'The Hatch on the Stair', 'The Names in the Font', 'The Oil Store']);
        assert.deepEqual(titles('crown-of-thistles').slice(0, 2), ['A Fresh Horse', 'The Sealed Barrow']);
        assert.deepEqual(titles('the-ninth-bell').slice(0, 2), ['What the Gate Counts', 'Bandages for Marta']);
        assert.equal(entries['crown-of-thistles'].world.sealed.puzzles[0].holder.npc, 'wil-harrow');
        assert.deepEqual(entries['the-ninth-bell'].world.sealed.puzzles[0].rewards.at(-1), { type: 'flag.set', id: 'ilse_varrow_trusts_you' });
        assert.deepEqual(titles('murder-at-wren-cottage').slice(0, 2), ['Winifred\'s Doubts', 'The Roof Fund Accounts']);
        const stockTitles = /^(Proof for |A Trade for |What .* Should Know$|The Locked Hatch$|Past |The Barred Door$|A Deed for |Three Pieces of a Key$)/;
        for (const [id, entry] of Object.entries(entries)) {
            const [first, second] = entry.world.sealed.puzzles;
            for (const def of [first, second]) assert.doesNotMatch(def.title, stockTitles, `${id} ${def.id} has its own words`);
            // The first lead wins over the person whose trust the story's endings and recruits ask for.
            const trust = entry.world.sealed.flags.find(flag => /_trusts_you$/.test(flag.id))?.id;
            if (id !== 'the-lantern-below' && id !== 'doors-at-six') assert.ok(first.rewards.some(effect => effect.type === 'flag.set' && effect.id === trust), `${id} first lead sets ${trust}`);
        }
        assert.deepEqual(entries['doors-at-six'].world.sealed.puzzles.map(def => def.rewards.find(effect => effect.type === 'flag.set')?.id),
            ['miso_first_line', 'taro_page_two', 'nori_surprise_ready']);
        for (const [id, entry] of Object.entries(entries)) {
            assert.equal(entry.world.sealed.puzzles.length, id === 'doors-at-six' ? 3 : 4, id);
            for (const def of entry.world.sealed.puzzles) {
                assert.ok(checkPuzzle(def, entry.world).ok, `${id} ${def.id}`);
                const { game, state } = adventureGame({ world: entry.world, seedText: `${id}-${def.id}` });
                assert.equal(solveByItems(author(state, game, [def]), game, def.id).adventure.puzzles[def.id].status, 'solved', `${id} ${def.id}`);
            }
        }
        assert.ok(buildPuzzles(LANTERN_BELOW_WORLD.sealed, { words: [{ pattern: 'fetch-and-show', holder: 'nobody' }] }).errors.includes('puzzles.0:holder'));
        assert.ok(buildPuzzles(LANTERN_BELOW_WORLD.sealed, { words: [{ pattern: 'password', title: 'x'.repeat(61) }] }).errors.includes('puzzles.0.title:text'));
    });

    it('a lead is found where it starts, its arrival step moves on, and the rest follows an item action with rewards', () => {
        const { game, state: start } = lantern();
        assert.equal(start.scene.location, 'saltmere-quay');
        assert.equal(start.adventure.puzzles['pz-1'].status, 'hidden');
        const settled = tm.turnJob(tm.choose(start, game, { seq: start.seq, choiceId: start.choices.offered[0].id }).after, game);
        const found = eventOf(settled.events, 'puzzle.found');
        const advanced = eventOf(settled.events, 'puzzle.advanced');
        assert.deepEqual(found.data, { id: 'pz-1', turn: found.data.turn });
        assert.deepEqual(advanced.data, { id: 'pz-1', step: 's1', by: 'arrive', solved: false, turn: advanced.data.turn });
        let state = settled.after;
        assert.ok(carried(state, 'pz-1-k1'), 'the tide log is in the pockets');
        assert.equal(state.adventure.puzzles['pz-1'].status, 'open');

        state = goTo(state, game, 'harbour-office', ['ada']);
        const objective = state.clocks.objective.now;
        const disposition = state.npcs.ada.disposition;
        const quick = structuredClone(state.adventure.quick);
        const shown = actOnItem(state, game, { requestId: 'show', verb: 'show', itemKey: 'pz-1-k1', npc: 'ada' });
        assert.deepEqual(types(shown.events), ['item.acted', 'effects.applied', 'puzzle.advanced']);
        assert.equal(shown.outcome.result, 'matched');
        assert.equal(shown.outcome.line, LANTERN_BELOW_WORLD.sealed.puzzles[0].steps[1].reveal, 'a short success line, no refusal');
        assert.deepEqual(eventOf(shown.events, 'puzzle.advanced').data, { id: 'pz-1', step: 's2', by: 'item', solved: true, turn: state.turn });
        state = commit(state, shown.events, game);
        assert.equal(state.adventure.puzzles['pz-1'].status, 'solved');
        assert.equal(state.clocks.objective.now, Math.min(state.clocks.objective.max, objective + 3), 'Objective +1 for the step and +2 for the solve');
        assert.equal(state.npcs.ada.disposition, disposition + 1);
        assert.equal(state.flags.ada_trusts_you, true, 'the solve sets the world flag the better ending wants');
        assert.ok(carried(state, 'pz-1-k1'), 'a shown key is never used up');
        assert.equal(state.adventure.quick.used, quick.used ?? 0, 'no quick use spent');
        assert.equal(state.adventure.quick.wrong, 0, 'not a wrong try');
    });

    it('an arrival step gives no Objective, and on Feral and Ironcat only the first solved lead moves the goal, by one', () => {
        const expected = { housecat: [3, null], 'alley-cat': [3, null], feral: [1, 0], ironcat: [1, 0] };
        for (const [tierId, [first, second]] of Object.entries(expected)) {
            const { game, state: start } = lantern({ tierId, seedText: `rewards-${tierId}` });
            const arrived = settle(start, game);
            assert.equal(arrived.adventure.puzzles['pz-1'].steps.s1?.by, 'arrive', tierId);
            assert.ok(carried(arrived, 'pz-1-k1'), `${tierId}: the arrival still hands over its key`);
            assert.equal(arrived.clocks.objective.now, start.clocks.objective.now, `${tierId}: a hero who leaves the lead alone gains nothing towards the goal`);

            const once = solveByItems(arrived, game, 'pz-1');
            assert.equal(once.clocks.objective.now, arrived.clocks.objective.now + first, `${tierId}: first solve`);
            assert.equal(once.flags.ada_trusts_you, true, `${tierId}: the solve still sets its flag`);
            if (second === null) continue;
            const twice = solveByItems(once, game, 'pz-2');
            assert.equal(twice.adventure.puzzles['pz-2'].status, 'solved', tierId);
            assert.equal(twice.clocks.objective.now, once.clocks.objective.now + second, `${tierId}: a later solve gives its own rewards only`);
        }
        assert.deepEqual(stepRewards({ rewards: [] }, true, { by: 'item', tierId: 'feral', solvedBefore: 1 }), []);
        assert.deepEqual(stepRewards({ rewards: [] }, false, { by: 'arrive', tierId: 'alley-cat' }), []);
        assert.deepEqual(stepRewards({ rewards: [] }, false, { by: 'item', tierId: 'alley-cat', solvedBefore: 3 }), [{ type: 'objective', value: PUZZLE_REWARDS['alley-cat'].step }]);
    });

    it('a lead is found on meeting its holder, and an item shown out of order matches nothing', () => {
        const { game, state: start } = lantern();
        let state = goTo(start, game, 'harbour-office', ['ada']);
        state = settle(state, game);
        assert.equal(state.adventure.puzzles['pz-1'].status, 'open', 'meeting Ada finds her lead');
        assert.deepEqual(state.adventure.puzzles['pz-1'].steps, {}, 'without moving it on');
        assert.equal(matchTrigger(state, { type: 'show', item: 'pz-1-k1', npc: 'ada' }), null, 'step two waits for step one');
    });

    it('the skill route past a lock solves the lead on a success', () => {
        const { game, state, card } = seededFor(true);
        assert.equal(card.lead.route, 'skill');
        assert.ok(['persuade', 'deceive', 'intimidate'].includes(card.skill), 'the hero\'s best social skill');
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: card.id });
        const roll = eventOf(chosen.events, 'roll.resolved').data;
        assert.ok(['SUCCESS', 'PARTIAL SUCCESS', 'CRITICAL SUCCESS'].includes(roll.outcome), roll.outcome);
        assert.deepEqual(eventOf(chosen.events, 'puzzle.advanced').data, { id: 'pz-1', step: 's2', by: 'skill', solved: true, turn: state.turn });
        assert.equal(chosen.after.adventure.puzzles['pz-1'].status, 'solved');
        assert.equal(chosen.after.flags.ada_trusts_you, true);
    });

    it('a failed skill route primes a Setback, and the next sealed check rolls two dice and keeps the higher', () => {
        const { game, state, card } = seededFor(false);
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: card.id });
        assert.ok(['FAILURE', 'CRITICAL FAILURE'].includes(eventOf(chosen.events, 'roll.resolved').data.outcome));
        assert.equal(eventOf(chosen.events, 'puzzle.advanced'), undefined);
        assert.deepEqual(eventOf(chosen.events, 'puzzle.setback').data, { id: 'pz-1', step: 's2', turn: state.turn });
        assert.deepEqual(chosen.after.adventure.primed, [{ source: 'puzzle:pz-1', edge: 'setback', left: 1 }], 'the failing check did not spend it');
        assert.equal(chosen.after.adventure.puzzles['pz-1'].status, 'open', 'the lead stays open for another try');
        const next = tm.turnJob(chosen.after, game).after;
        assert.equal(activeEdge(next), 'setback');
        for (const offered of next.choices.offered) assert.equal(offered.edge, 'setback', offered.id);
        const rolled = tm.choose(next, game, { seq: next.seq, choiceId: next.choices.offered[0].id });
        const resolved = eventOf(rolled.events, 'roll.resolved').data;
        assert.equal(resolved.pair.keep, 'higher');
        assert.equal(resolved.check.edge, 'setback');
        assert.equal(resolved.roll, Math.max(...resolved.pair.rolls));
        assert.deepEqual(rolled.after.adventure.primed, [], 'the Setback is spent by that check');
    });

    it('a Setback can be seeded by committing one event, and the offered cards carry it at once', () => {
        const { game, state } = facingAda();
        const primed = commit(state, [{ type: 'puzzle.setback', turn: state.turn, data: { id: 'pz-1', step: 's2', turn: state.turn } }], game);
        const resealed = resealOffered(primed, game);
        assert.ok(resealed, 'the cards are sealed again');
        const after = commit(primed, [resealed], game);
        for (const offered of after.choices.offered) assert.equal(offered.edge, 'setback', offered.id);
        const again = commit(after, [{ type: 'puzzle.setback', turn: state.turn, data: { id: 'pz-1', step: 's2', turn: state.turn } }], game);
        assert.equal(again.adventure.primed.length, 1, 'one Setback per lead at a time');
    });

    it('an Edge and a Setback held together cancel: one die, and one of each is spent', () => {
        const { game, state } = facingAda();
        const both = commit(state, [
            { type: 'item.acted', turn: state.turn, data: { action: 'use', key: 'bone', result: 'applied', prime: [{ source: 'bone', edge: 'edge', left: 1 }] } },
            { type: 'puzzle.setback', turn: state.turn, data: { id: 'pz-1', step: 's2', turn: state.turn } },
        ], game);
        assert.equal(activeEdge(both), null);
        const reoffered = commit(both, [tm.offerEvent(both, game, 0)], game);
        for (const offered of reoffered.choices.offered) assert.equal(offered.edge, undefined, offered.id);
        const rolled = tm.choose(reoffered, game, { seq: reoffered.seq, choiceId: reoffered.choices.offered[0].id });
        const resolved = eventOf(rolled.events, 'roll.resolved').data;
        assert.equal(resolved.pair, undefined, 'a single die');
        assert.deepEqual(rolled.after.adventure.primed, [], 'both are spent');
    });

    it('the costly route never rolls: it pays 2 Supplies and Doom +1 and solves the lead, taking the turn', () => {
        const { game, state } = facingAda();
        const card = state.choices.leads.find(entry => entry.lead.route === 'costly');
        assert.deepEqual(card.lead.costs, [{ type: 'supplies', value: -2 }, { type: 'doom', value: 1 }]);
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: card.id });
        assert.equal(eventOf(chosen.events, 'roll.resolved'), undefined);
        assert.equal(eventOf(chosen.events, 'choice.locked').data.noRoll, true);
        assert.deepEqual(eventOf(chosen.events, 'puzzle.advanced').data, { id: 'pz-1', step: 's2', by: 'costly', solved: true, turn: state.turn });
        assert.equal(chosen.after.sheet.supplies, state.sheet.supplies - 2);
        assert.equal(chosen.after.clocks.doom.now, state.clocks.doom.now + 1);
        assert.equal(chosen.after.clocks.extra.actTurns, state.clocks.extra.actTurns + 1, 'it still costs the turn');
        assert.equal(chosen.after.adventure.puzzles['pz-1'].status, 'solved');
    });

    it('route cards ride beside the set only at the lock, and drop once an item settles the lead', () => {
        const { game, state } = facingAda();
        assert.deepEqual(state.choices.leads.map(card => card.lead.route), ['skill', 'costly']);
        assert.ok(state.choices.leads.every(card => !state.choices.offered.some(offered => offered.id === card.id)));
        assert.deepEqual(leadCards(goTo(state, game, 'saltmere-quay'), game), [], 'away from the lock');
        const shown = actOnItem(state, game, { requestId: 'show', verb: 'show', itemKey: 'pz-1-k1', npc: 'ada' });
        const resealed = resealOffered(tm.applyPreview(state, shown.events, game.at), game);
        assert.deepEqual(resealed.data.leads, [], 'the solved lead offers no route');
        const stale = commit(state, shown.events, game);
        refused('lead_settled', () => tm.choose(stale, game, { seq: stale.seq, choiceId: state.choices.leads[0].id }));
        assert.equal(commit(stale, [resealed], game).choices.leads, undefined);
    });

    it('hint prices follow the tier, the Answer is composed by code, and levels a tier does not offer are refused', () => {
        const step = LANTERN_BELOW_WORLD.sealed.puzzles[0].steps[1];
        const answer = answerText(LANTERN_BELOW_WORLD.sealed.puzzles[0], step);
        assert.equal(answer, 'Show the keeper\'s last tide log to Ada Marsh.');
        for (const [tierId, prices] of Object.entries(HINT_PRICES)) {
            let { game, state } = facingAda({ tierId });
            for (let level = 0; level < 3; level += 1) {
                const offer = nextHint(state.adventure.puzzles['pz-1'], tierId);
                if (prices[level] === null) {
                    assert.equal(offer, null, `${tierId} ${level} not offered`);
                    refused('hint_not_offered', () => hintLead(state, game, { puzzleId: 'pz-1', requestId: `h${level}` }));
                    break;
                }
                assert.deepEqual(offer.costs, prices[level].map(cost => ({ type: cost.type, value: cost.value })), `${tierId} ${level}`);
                assert.equal(offer.free, prices[level].length === 0);
                const resolve = state.sheet.resolve.now;
                const doom = state.clocks.doom.now;
                const bought = hintLead(state, game, { puzzleId: 'pz-1', requestId: `h${level}` });
                assert.deepEqual(types(bought.events), prices[level].length ? ['puzzle.hinted', 'effects.applied'] : ['puzzle.hinted']);
                assert.deepEqual(bought.events[0].data, { id: 'pz-1', step: 's2', level: ['nudge', 'pointer', 'answer'][level], requestId: `h${level}`, turn: state.turn });
                if (prices[level].length) assert.equal(bought.events[1].data.stage, 'hint');
                state = commit(state, bought.events, game);
                const resolveCost = prices[level].filter(cost => cost.type === 'resolve').reduce((sum, cost) => sum + cost.value, 0);
                const doomCost = prices[level].filter(cost => cost.type === 'doom').reduce((sum, cost) => sum + cost.value, 0);
                assert.equal(state.sheet.resolve.now, resolve + resolveCost);
                assert.equal(state.clocks.doom.now, doom + doomCost);
                if (level === 2) assert.equal(bought.outcome.text, answer);
            }
            if (prices.every(Array.isArray)) {
                assert.equal(nextHint(state.adventure.puzzles['pz-1'], tierId), null, `${tierId}: all used`);
                refused('no_more_hints', () => hintLead(state, game, { puzzleId: 'pz-1', requestId: 'h4' }));
            }
        }
        const { game, state } = facingAda({ tierId: 'alley-cat' });
        const low = commit(state, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'item', effects: [{ type: 'resolve', value: -(state.sheet.resolve.now - 1) }] } }], game);
        const nudged = commit(low, hintLead(low, game, { puzzleId: 'pz-1', requestId: 'n' }).events, game);
        refused('hint_unaffordable', () => hintLead(nudged, game, { puzzleId: 'pz-1', requestId: 'p' }));
        refused('no_lead', () => hintLead(state, game, { puzzleId: 'pz-2', requestId: 'hidden' }));
    });

    it('the free Nudge comes by itself after four turns without progress, on Housecat and Alley Cat only', () => {
        for (const tierId of ['feral', 'ironcat']) {
            const { state } = facingAda({ tierId });
            assert.equal(autoNudgeEvent({ ...state, turn: state.turn + 10 }, tierId), null, tierId);
        }
        const { game, state: start } = facingAda({ tierId: 'housecat' });
        let state = start;
        let nudge = null;
        for (let turn = 0; turn < 6 && !nudge; turn += 1) {
            const job = tm.turnJob(tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[0].id }).after, game);
            nudge = job.events.find(event => event.type === 'puzzle.hinted') ?? null;
            state = job.after;
            if (state.phase !== 'awaiting-choice') break;
        }
        assert.ok(nudge, 'an automatic nudge came');
        assert.equal(nudge.data.auto, true);
        assert.equal(nudge.data.level, 'nudge');
        assert.ok(nudge.data.turn - start.adventure.puzzles['pz-1'].foundTurn >= 4);
        assert.equal(state.adventure.puzzles['pz-1'].hints.s2, 0);
        assert.equal(nextHint(state.adventure.puzzles['pz-1'], 'housecat').level, 'pointer');
    });

    it('solutions stay out of the browser projection and the Chronicle', () => {
        const { game, state: start } = facingAda();
        const records = [];
        const keep = (state, events) => {
            const batch = buildBatch({ head: { seq: state?.seq ?? 0, hash: state?.headHash ?? genesisHash(game.campaignId) }, events, at: game.at });
            records.push(...batch.records);
            return reduceAll(batch.records, state);
        };
        // Replays the same story with its records kept: the start, then a bought nudge.
        let state = null;
        state = keep(state, [{ type: 'campaign.begun', turn: 0, data: { campaignId: game.campaignId, state: { ...start, turns: [], seq: 0 } } }]);
        state = keep(state, hintLead(start, game, { puzzleId: 'pz-1', requestId: 'n' }).events);
        const def = LANTERN_BELOW_WORLD.sealed.puzzles[0];
        const secrets = [answerText(def, def.steps[1]), def.hints[1][1], def.steps[1].reveal, '"trigger"', '"routes"', '"site"'];
        const campaign = { id: game.campaignId, title: 'Lantern', frozen: { tier: 'alley-cat', length: 'standard' } };
        const projected = JSON.stringify(publicCampaign(campaign, LANTERN_BELOW_WORLD, state));
        assert.ok(projected.includes(def.hints[1][0]), 'the bought nudge is shown');
        assert.ok(projected.includes('"nextHint":{"level":"pointer","costs":[{"type":"resolve","value":-1}],"free":false}'));
        for (const secret of secrets) assert.ok(!projected.includes(secret), `projection leaks ${secret}`);
        const chronicle = JSON.stringify(buildChronicle({ campaign, world: LANTERN_BELOW_WORLD, records, seedReveal: null }));
        for (const secret of [...secrets, def.hints[1][0]]) assert.ok(!chronicle.includes(secret), `Chronicle leaks ${secret}`);
    });

    it('the narrator sees each found lead\'s title, goal and verdict, and the checks catch an invented item or solve', () => {
        const { state } = facingAda();
        const text = leadsText(state);
        assert.match(text, /^Leads \(settled by the rules/);
        assert.ok(text.includes('The Other Key: Ada Marsh holds the only other key'));
        assert.ok(text.includes('not solved yet, 1 of 2 steps done'));
        assert.ok(!text.includes('tide log to Ada'), 'no answer');
        assert.ok(!text.includes('Hatch on the Stair'), 'an unfound lead stays unmentioned');
        const leads = {
            items: [{ name: 'Mended stair key', carried: false }, { name: 'Keeper\'s last tide log', carried: true }],
            open: [{ title: 'The Hatch on the Stair', objects: ['Iron hatch on the stair'] }],
        };
        const ctx = { kind: 'turn', leads, speakers: { pc: { alive: true } }, names: { pc: 'Pip' } };
        const verify = body => verifyNarration(`@narrate: ${body} The wind howls on, and the tide keeps rising below you in the dark.`, ctx).errors;
        assert.ok(verify('Ada hands you the mended stair key with a shaking hand.').includes('invented-item'));
        assert.ok(!verify('You turn the keeper\'s last tide log over in your hands once more.').includes('invented-item'), 'a carried item is fine');
        assert.ok(verify('With a shove the iron hatch on the stair swings open.').includes('invented-solve'));
        assert.ok(verify('The Hatch on the Stair is finally solved.').includes('invented-solve'));
        assert.ok(!verify('The iron hatch on the stair does not open, however hard you push.').includes('invented-solve'));
        assert.ok(narrationQuestions({ leads }).some(question => question.key === 'no_invented_progress'));
        assert.ok(!narrationQuestions({}).some(question => question.key === 'no_invented_progress'));
        assert.match(narrationState({ leads }, 'x'), /OPEN LEADS: The Hatch on the Stair\nLEAD ITEMS NOT CARRIED: Mended stair key/);
    });
});

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-puzzles-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

const records = (root, id) => fs.readFileSync(campaignFile(campaignDir(root, id), 'events.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(line => JSON.parse(line));

test('a new campaign authors its leads, and the hint route prices, replays and refuses like the item route', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();
    const authored = records(srv.root, id).filter(record => record.type === 'puzzle.authored');
    assert.deepEqual(authored.map(record => record.data.puzzle.id), ['pz-1', 'pz-2'], 'standard length: two leads');
    const loaded = loadCampaign(srv.root, id);
    // Test seeding: the lead is found by committing the event, as a browser test would.
    const found = commitEvents(srv.root, id, loaded.state, [{ type: 'puzzle.found', turn: loaded.state.turn, data: { id: 'pz-1', turn: loaded.state.turn } }], { campaign: loaded.campaign });

    const view = await call(srv.url, 'GET', `/campaigns/${id}`);
    const lead = view.data.state.adventure.leads.find(entry => entry.id === 'pz-1');
    assert.deepEqual(lead.nextHint, { level: 'nudge', costs: [], free: true });
    assert.ok(!JSON.stringify(view.data.state).includes('"trigger"'));

    const body = { seq: found.seq, requestId: 'hint-1', puzzleId: 'pz-1' };
    const bought = await call(srv.url, 'POST', `/campaigns/${id}/hint`, body);
    assert.equal(bought.status, 200, JSON.stringify(bought.data));
    assert.deepEqual(Object.keys(bought.data).sort(), ['duplicate', 'result', 'seq', 'state']);
    assert.equal(bought.data.duplicate, false);
    assert.equal(bought.data.result.level, 'nudge');
    assert.equal(bought.data.result.text, LANTERN_BELOW_WORLD.sealed.puzzles[0].hints[0][0]);
    const after = bought.data.state.adventure.leads.find(entry => entry.id === 'pz-1');
    assert.deepEqual(after.hints, [{ step: 's1', texts: [LANTERN_BELOW_WORLD.sealed.puzzles[0].hints[0][0]] }]);
    assert.deepEqual(after.nextHint, { level: 'pointer', costs: [{ type: 'resolve', value: -1 }], free: false });
    const count = records(srv.root, id).length;
    const hinted = records(srv.root, id).filter(record => record.type === 'puzzle.hinted');
    assert.deepEqual(hinted.map(record => record.data), [{ id: 'pz-1', step: 's1', level: 'nudge', requestId: 'hint-1', turn: found.turn }]);

    const replay = await call(srv.url, 'POST', `/campaigns/${id}/hint`, body);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.duplicate, true);
    assert.equal(records(srv.root, id).length, count, 'a replay writes nothing');

    const stale = await call(srv.url, 'POST', `/campaigns/${id}/hint`, { ...body, requestId: 'hint-2' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code ?? stale.data.error, 'stale_seq');

    const hidden = await call(srv.url, 'POST', `/campaigns/${id}/hint`, { seq: bought.data.seq, requestId: 'hint-3', puzzleId: 'pz-2' });
    assert.equal(hidden.status, 409);
    assert.equal(hidden.data.code ?? hidden.data.error, 'no_lead');

    const extra = await call(srv.url, 'POST', `/campaigns/${id}/hint`, { seq: bought.data.seq, requestId: 'hint-4', puzzleId: 'pz-1', level: 'answer' });
    assert.equal(extra.status, 400, 'the body is closed');

    const pointer = await call(srv.url, 'POST', `/campaigns/${id}/hint`, { seq: bought.data.seq, requestId: 'hint-5', puzzleId: 'pz-1' });
    assert.equal(pointer.status, 200, JSON.stringify(pointer.data));
    assert.equal(pointer.data.result.level, 'pointer');
    assert.deepEqual(pointer.data.result.effects, [{ type: 'resolve', value: -1 }]);
    assert.equal(pointer.data.state.sheet.resolve.now, bought.data.state.sheet.resolve.now - 1);
});

async function lanternCampaign(srv, tier) {
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier, length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    return begun.data.campaignId;
}

test('an item between turns that fills the act goal opens the act break at once, and a hint that fills Doom ends the campaign at once', async t => {
    const srv = await startServer(t);
    const id = await lanternCampaign(srv, 'alley-cat');
    const loaded = loadCampaign(srv.root, id);
    const { state } = loaded;
    assert.equal(state.phase, 'awaiting-choice');
    const turn = state.turn;
    const key = LANTERN_BELOW_WORLD.sealed.puzzles[0].items[0];
    const objective = state.clocks.objective;
    // Test seeding: the first step of the first lead done, Ada in the room, the goal three short of full.
    const seeded = commitEvents(srv.root, id, state, [
        { type: 'puzzle.found', turn, data: { id: 'pz-1', turn } },
        { type: 'effects.applied', turn, data: { stage: 'outcome', effects: [
            { type: 'item.add', item: { key: key.key, name: key.name, tags: ['key'], kind: 'key' } },
            { type: 'objective', value: objective.max - objective.now - 3 },
        ] } },
        { type: 'puzzle.advanced', turn, data: { id: 'pz-1', step: 's1', by: 'arrive', solved: false, turn } },
        { type: 'scene.updated', turn, data: { scene: { ...state.scene, location: 'harbour-office', npcsPresent: ['ada'] } } },
    ], { campaign: loaded.campaign });
    assert.equal(seeded.clocks.objective.now, objective.max - 3);

    // Showing the log to Ada solves the lead: +1 for the step and +2 for the solve fill the goal.
    const shown = await call(srv.url, 'POST', `/campaigns/${id}/item`, { seq: seeded.seq, requestId: 'show-1', verb: 'show', itemKey: key.key, npc: 'ada' });
    assert.equal(shown.status, 200, JSON.stringify(shown.data));
    assert.equal(shown.data.result.result, 'matched');
    assert.equal(shown.data.state.clocks.objective.now, objective.max);
    assert.equal(shown.data.state.phase, 'awaiting-advance', 'the act break opens straight after the item settles');
    assert.equal(shown.data.state.turn, turn, 'no turn passed');
    assert.equal(shown.data.state.advance.act, 1);
    assert.deepEqual(shown.data.state.advance.offers.map(offer => offer.id), ['train-most', 'train-two', 'hardy']);
    // New campaigns level (plan 9.3): the solved lead is a milestone and the act end a level, in the same batch.
    const tail = records(srv.root, id).filter(record => record.type !== 'batch.end').slice(-4);
    assert.deepEqual(tail.map(record => record.type), ['puzzle.advanced', 'milestone.reached', 'act.completed', 'level.gained']);
    assert.equal(tail[1].data.kind, 'mystery-solved');
    assert.equal(tail[2].data.settled, true);
    assert.equal(tail[3].data.atActEnd, true);
    assert.equal(records(srv.root, id).filter(record => record.type === 'choices.resealed' && record.seq > seeded.seq).length, 0, 'no cards are sealed again for a closed act');
    await testing.idle();
    assert.equal(records(srv.root, id).filter(record => record.type === 'turn.narrated').length, 0, 'nothing to narrate: the item took no turn');
    // The replayed log gives the same act break.
    const replayed = loadCampaign(srv.root, id).state;
    assert.equal(replayed.phase, 'awaiting-advance');
    // The act break plays on as after any turn: the next act opens with a fresh set.
    const next = await call(srv.url, 'POST', `/campaigns/${id}/advance`, { seq: shown.data.seq, advanceId: 'hardy' });
    assert.equal(next.status, 200, JSON.stringify(next.data));
    await testing.idle();
    const act2 = (await call(srv.url, 'GET', `/campaigns/${id}`)).data.state;
    assert.equal(act2.act, 2);
    assert.equal(act2.phase, 'awaiting-choice');
    assert.equal(act2.turn, turn, 'the act break took no turn either');
    assert.ok(act2.clocks.objective.now < act2.clocks.objective.max);
    assert.ok(act2.choices.offered.length > 0);

    // Feral: the third hint costs Doom +1. Bought with Doom one short of full, it ends the campaign there and then.
    const feral = await lanternCampaign(srv, 'feral');
    const before = loadCampaign(srv.root, feral);
    const doom = before.state.clocks.doom;
    let seq = commitEvents(srv.root, feral, before.state, [
        { type: 'puzzle.found', turn: before.state.turn, data: { id: 'pz-1', turn: before.state.turn } },
        { type: 'effects.applied', turn: before.state.turn, data: { stage: 'outcome', effects: [{ type: 'doom', value: doom.max - doom.now - 1 }] } },
    ], { campaign: before.campaign }).seq;
    for (const level of ['nudge', 'pointer']) {
        const bought = await call(srv.url, 'POST', `/campaigns/${feral}/hint`, { seq, requestId: `h-${level}`, puzzleId: 'pz-1' });
        assert.equal(bought.status, 200, JSON.stringify(bought.data));
        assert.equal(bought.data.state.status, 'active');
        seq = bought.data.seq;
    }
    const answer = await call(srv.url, 'POST', `/campaigns/${feral}/hint`, { seq, requestId: 'h-answer', puzzleId: 'pz-1' });
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    assert.equal(answer.data.result.level, 'answer');
    assert.notEqual(answer.data.state.status, 'active', 'a full Doom clock ends the campaign at once');
    assert.equal(answer.data.state.status, 'ending');
    assert.equal(answer.data.state.ending.class, 'defeat');
    assert.equal(answer.data.state.ending.turn, before.state.turn, 'on the turn the hint was bought, not the next one');
    assert.deepEqual(answer.data.state.clocks.doom, { now: doom.max, max: doom.max });
});

describe('Boxes & Kitties leads and battles', () => {
    /** The first lead tied to the quay fight, solved by its items, then back on the quay with a fresh set. */
    function tied(effect) {
        const def = structuredClone(LANTERN_BELOW_WORLD.sealed.puzzles[0]);
        def.steps.at(-1).encounter = { id: 'quay-wreckers', effect };
        assert.ok(checkPuzzle(def, LANTERN_BELOW_WORLD).ok);
        const { game, state: start } = adventureGame();
        let state = author(start, game, [def]);
        const before = commit(state, [tm.offerEvent(state, game, 0)], game);
        assert.equal(before.choices.encounter?.encounterId, 'quay-wreckers', 'the fight waits on the quay before the lead is solved');
        state = solveByItems(state, game, def.id);
        state = goTo(state, game, 'saltmere-quay');
        return { game, before, state };
    }

    function fight(state, game) {
        const offered = commit(state, [tm.offerEvent(state, game, 0)], game);
        const chosen = tm.choose(offered, game, { seq: offered.seq, choiceId: offered.choices.encounter.id });
        return eventOf(chosen.events, 'battle.started').data.battle;
    }

    const foes = battle => Object.values(battle.actors).filter(actor => actor.side === 'foe' || actor.kind === 'enemy');

    it('a solved step can start its named fight softened: every foe begins with Lost tempo', () => {
        const plain = adventureGame();
        const usual = fight(goTo(plain.state, plain.game, 'saltmere-quay'), plain.game);
        assert.ok(foes(usual).length > 0);
        assert.ok(foes(usual).every(foe => !(foe.statuses || []).some(status => status.id === 'lost-tempo')), 'an ordinary fight starts even');
        const { game, state } = tied('soften');
        const softened = fight(state, game);
        assert.deepEqual(foes(softened).map(foe => foe.id), foes(usual).map(foe => foe.id), 'the same foes');
        for (const foe of foes(softened)) assert.ok(foe.statuses.some(status => status.id === 'lost-tempo'), `${foe.id} starts off balance`);
    });

    it('a solved step can remove its named fight: no card, a stale card is dropped, and choosing it is refused', () => {
        const { game, before, state } = tied('remove');
        const offered = commit(state, [tm.offerEvent(state, game, 0)], game);
        assert.equal(offered.choices.encounter, undefined, 'the fight is off the table');
        // Solved with the fight card already out: the item use seals the set again without it.
        let stale = before;
        for (const step of LANTERN_BELOW_WORLD.sealed.puzzles[0].steps) {
            stale = settle(stale, game);
            if (stale.adventure.puzzles['pz-1'].steps[step.id]) continue;
            stale = goTo(stale, game, 'harbour-office', ['ada']);
            const shown = actOnItem(stale, game, { requestId: `s-${step.id}`, verb: 'show', itemKey: step.trigger.item, npc: 'ada' });
            stale = commit(stale, shown.events, game);
        }
        assert.equal(stale.adventure.puzzles['pz-1'].status, 'solved');
        assert.ok(stale.choices.encounter, 'the old card is still in the set');
        refused('encounter_gone', () => tm.choose(stale, game, { seq: stale.seq, choiceId: stale.choices.encounter.id }));
        const resealed = resealOffered(stale, game);
        assert.equal(resealed.data.encounter, null);
        assert.equal(commit(stale, [resealed], game).choices.encounter, undefined);
    });

    it('checks a tie names a real fight and a known effect, and scenario words can lay one on a lead', () => {
        const def = structuredClone(LANTERN_BELOW_WORLD.sealed.puzzles[0]);
        def.steps.at(-1).encounter = { id: 'no-such-fight', effect: 'remove' };
        assert.ok(checkPuzzle(def, LANTERN_BELOW_WORLD).errors.includes('step.s2:encounter'));
        def.steps.at(-1).encounter = { id: 'quay-wreckers', effect: 'befriend' };
        assert.ok(checkPuzzle(def, LANTERN_BELOW_WORLD).errors.includes('step.s2:encounter'));
        const built = buildPuzzles(LANTERN_BELOW_WORLD.sealed, { words: [{ pattern: 'fetch-and-show', act: 1, encounter: { id: 'quay-wreckers', effect: 'soften' } }], count: 1 });
        assert.deepEqual(built.errors, []);
        assert.deepEqual(built.puzzles[0].steps.at(-1).encounter, { id: 'quay-wreckers', effect: 'soften' });
        assert.ok(buildPuzzles(LANTERN_BELOW_WORLD.sealed, { words: [{ pattern: 'fetch-and-show', act: 1, encounter: { id: 'nope', effect: 'soften' } }], count: 1 }).errors.includes('puzzles.0:encounter'));
        // The tie is a solution detail: it never reaches the browser.
        const { game, state } = tied('soften');
        const view = JSON.stringify(publicCampaign({ id: game.campaignId, frozen: {} }, game.world, state));
        assert.ok(!view.includes('"effect":"soften"'), 'no tie in the view');
    });
});
