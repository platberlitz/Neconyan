import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { subscribe, testing } from '../src/boxes-and-kitties/service.js';
import {
    availableTopics,
    BANTER_PER_PERSON,
    dialogueFor,
    matchTypedTopic,
    offerTopics,
    startPatience,
    talkCards,
    talkSecrets,
    talkSummary,
    TALK_REPLY_MAX,
} from '../src/boxes-and-kitties/rules/dialogue.js';
import { puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { PATIENCE, TALK_COSTS, TOPICS_OFFERED_MAX } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import { actOnItem } from '../src/boxes-and-kitties/rules/items.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { checkReply, cleanReply, DIALOGUE_REPLY_TIMEOUT_MS, dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { PUZZLE_DRAFT_TIMEOUT_MS, puzzleDraftModule } from '../src/boxes-and-kitties/modules/puzzle-draft.js';
import { DEFAULT_ATTEMPT_TIMEOUT_MS } from '../src/boxes-and-kitties/jobs.js';
import freeActionAdjudicateModule from '../src/boxes-and-kitties/modules/free-action-adjudicate.js';
import { BK_OUTPUT_FLOOR } from '../src/boxes-and-kitties/run-step.js';
import { normaliseStorySettings, isStoryPatchValid } from '../src/boxes-and-kitties/prompts/story-controls.js';
import { canonicalJson } from '../src/boxes-and-kitties/rules/canonical.js';
import { buildBatch, genesisHash, STORY_SAFE_EVENT_TYPES } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { canSaveState } from '../src/boxes-and-kitties/store/saves.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { commitEvents, loadCampaign, writePersona } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { reasonText } from '../public/scripts/boxes-and-kitties/components/storyteller.js';
import { commit, newGame } from './boxes-and-kitties-play-harness.js';
import { adventureGame, goTo, settle } from './boxes-and-kitties-puzzle-helpers.js';

const types = events => events.map(event => event.type);
const eventOf = (events, type) => events.find(event => event.type === type);
const lines = state => state.choices.offered.filter(card => card.source === 'dialogue');
const byTopic = (state, topic) => lines(state).find(card => card.line.topic === topic);

function refused(code, run) {
    assert.throws(run, error => error.code === code, `expected ${code}`);
}

/** The Lantern Below with its leads authored, standing where the first is found. */
function lantern(options = {}) {
    const { game, state } = adventureGame(options);
    return { game, state: commit(state, puzzleAuthorEvents(state, game), game) };
}

/** The first lead's first step done on the quay (its fact learned), then facing someone with fresh cards. */
function facing(npc, { location = 'harbour-office', learn = true, options = {} } = {}) {
    const { game, state: start } = lantern(options);
    let state = learn ? settle(start, game) : start;
    state = goTo(state, game, location, [npc]);
    state = commit(state, [tm.offerEvent(state, game, 0)], game);
    return { game, state };
}

function play(state, game, body) {
    const result = tm.choose(state, game, { seq: state.seq, ...body });
    return { result, state: result.events.length ? commit(state, result.events, game) : state };
}

function startTalk(npc, opts) {
    const { game, state } = facing(npc, opts);
    const chip = state.choices.talks.find(card => card.npc === npc);
    assert.ok(chip, `a Talk chip for ${npc}`);
    const { result, state: talking } = play(state, game, { choiceId: chip.id });
    return { game, before: state, state: talking, result, chip };
}

describe('Boxes & Kitties conversations', () => {
    it('rides a Talk chip beside the set for each person present with something to say', () => {
        const { game, state } = facing('ada');
        assert.equal(state.choices.talks.length, 1);
        const chip = state.choices.talks[0];
        assert.deepEqual({ id: chip.id, text: chip.text, kind: chip.kind, npc: chip.npc, isNew: chip.talk.new }, { id: `t${state.turn}s0k0`, text: 'Talk: Ada Marsh', kind: 'talk', npc: 'ada', isNew: true });
        assert.ok(!state.choices.offered.some(card => card.kind === 'talk'), 'the sealed set is untouched');
        const view = publicCampaign({ id: game.campaignId, frozen: {} }, game.world, state).state.choices;
        assert.deepEqual(view.talks.map(card => [card.id, card.kind, card.npc, card.talk]), [[chip.id, 'talk', 'ada', { new: true }]]);
        // Nobody hostile talks, and a campaign without the adventure rules has no Talk row.
        const keeper = facing('the-keeper', { location: 'lamp-room' });
        assert.equal(keeper.state.choices.talks, undefined);
        const plain = newGame();
        const met = goTo(plain.state, plain.game, 'harbour-office', ['ada']);
        assert.deepEqual(talkCards(met, plain.game), []);
        assert.equal(commit(met, [tm.offerEvent(met, plain.game, 0)], plain.game).choices.talks, undefined);
    });

    it('starts like an encounter: the chip is locked, the talk opens and lines are offered with no narration job', () => {
        const { before, state, result, chip } = startTalk('ada');
        assert.deepEqual(types(result.events), ['choice.locked', 'dialogue.started', 'choices.offered']);
        assert.equal(eventOf(result.events, 'choice.locked').data.noRoll, true);
        assert.equal(state.mode, 'dialogue');
        assert.equal(state.phase, 'awaiting-choice');
        assert.equal(state.pending, null, 'no narration job while talking');
        assert.equal(state.turn, before.turn);
        assert.equal(state.clocks.extra.actTurns, before.clocks.extra.actTurns + 1, 'the talk is this turn');
        assert.equal(state.current.choiceId, chip.id);
        // Ada is wary (-1): patience 3 - 1 = 2.
        assert.equal(state.adventure.talk.patience, startPatience(before, 'ada'));
        assert.equal(state.adventure.talk.patience, 2);
        assert.equal(state.choices.source, 'dialogue');
        const offered = lines(state);
        assert.ok(offered.length <= TOPICS_OFFERED_MAX + 1);
        assert.equal(offered.at(-1).kind, 'leave');
        assert.equal(offered[0].line.topic, 'tell-pz-1');
        assert.equal(offered[0].line.new, true, 'a Tell line is marked New');
        assert.ok(offered.every(card => /^t\d+d0(l\d|x)$/.test(card.id)));
    });

    it('keeps patience between two and five from disposition', () => {
        const { state } = facing('ada');
        for (const [value, want] of [[-2, PATIENCE.min], [-1, 2], [0, 3], [1, 4], [2, PATIENCE.max]]) {
            const changed = { ...state, npcs: { ...state.npcs, ada: { ...state.npcs.ada, disposition: value } } };
            assert.equal(startPatience(changed, 'ada'), want);
        }
    });

    it('spends patience on Ask and Tell, ends the talk when it runs out, and Tell makes the person kinder', () => {
        const { game, state: talking } = startTalk('ada');
        const tell = byTopic(talking, 'tell-pz-1');
        const first = play(talking, game, { choiceId: tell.id });
        assert.deepEqual(types(first.result.events), ['dialogue.line', 'effects.applied', 'dialogue.replied', 'choices.offered']);
        assert.equal(eventOf(first.result.events, 'dialogue.line').data.cost, TALK_COSTS.tell);
        assert.equal(eventOf(first.result.events, 'effects.applied').data.stage, 'dialogue');
        assert.equal(first.state.adventure.talk.patience, 1);
        assert.equal(first.state.npcs.ada.disposition, talking.npcs.ada.disposition + 1);
        assert.ok(!lines(first.state).some(card => card.line.topic === 'tell-pz-1'), 'a line is said once');
        assert.ok(lines(first.state).every(card => card.id.startsWith(`t${talking.turn}d1`)), 'fresh ids per exchange');
        const ask = byTopic(first.state, 'lead-pz-1');
        const second = play(first.state, game, { choiceId: ask.id });
        assert.equal(eventOf(second.result.events, 'dialogue.ended').data.reason, 'patience');
        assert.equal(second.state.mode, 'exploration');
        assert.equal(second.state.phase, 'narrating', 'the wrap-up is narrated as the turn');
        assert.equal(second.state.adventure.talk, null);
        assert.equal(second.state.adventure.lastTalk.reason, 'patience');
        assert.equal(second.state.adventure.lastTalk.exchanges, 2);
    });

    it('offers banter once each, at most two per person, for no patience, and ends when nothing is left', () => {
        const { game, state: talking } = startTalk('martin');
        assert.equal(talking.adventure.talk.patience, 3);
        const banter = lines(talking).filter(card => card.kind === 'banter');
        assert.equal(banter.length, BANTER_PER_PERSON);
        assert.equal(dialogueFor(talking, game.world, 'martin').topics.filter(topic => topic.kind === 'banter').length, BANTER_PER_PERSON);
        let state = talking;
        for (const card of banter) {
            const next = play(state, game, { choiceId: lines(state).find(entry => entry.line.topic === card.line.topic).id });
            assert.equal(eventOf(next.result.events, 'dialogue.line').data.cost, 0);
            state = next.state;
        }
        assert.equal(state.adventure.talk.patience, 3, 'banter is free');
        assert.ok(!lines(state).some(card => card.kind === 'banter'));
        const last = play(state, game, { choiceId: byTopic(state, 'ask-here').id });
        assert.equal(eventOf(last.result.events, 'dialogue.ended').data.reason, 'left', 'nothing left to say');
        // Martin has nothing more for another day either: no chip.
        assert.deepEqual(talkCards(goTo(tm.turnJob(last.state, game).after, game, 'harbour-office', ['martin']), game), []);
    });

    it('gives people banter tied to them and their place, and rotates follow-ups without echoing the typed line', () => {
        const martin = startTalk('martin');
        const banters = lines(martin.state).filter(card => card.kind === 'banter');
        assert.equal(banters.length, BANTER_PER_PERSON);
        assert.ok(banters.some(card => card.text.includes(martin.state.scene.title)), 'banter mentions where the talk happens');
        const ada = startTalk('ada');
        const martinIds = dialogueFor(martin.state, martin.game.world, 'martin').topics.filter(topic => topic.kind === 'banter').map(topic => topic.id);
        const adaIds = dialogueFor(ada.state, ada.game.world, 'ada').topics.filter(topic => topic.kind === 'banter').map(topic => topic.id);
        assert.notDeepEqual(martinIds, adaIds, 'two people do not get the same pair of lines');

        const line = 'I remark on the unusually purple weather by the harbour';
        const free = play(martin.state, martin.game, { freeAction: line });
        const follow = lines(free.state).find(card => card.line.topic.startsWith('follow-'));
        assert.ok(follow, 'a follow-up is offered after a free line');
        assert.ok(!follow.text.includes('purple weather'), 'the suggestion does not echo the typed action');
        const offer = play(free.state, martin.game, { freeAction: 'I offer to help with the work here' });
        const followOffer = lines(offer.state).find(card => card.line.topic.startsWith('follow-'));
        assert.ok(followOffer, 'another free line offers another follow-up');
        assert.notEqual(followOffer.line.topic, follow.line.topic);
        assert.notEqual(followOffer.text, follow.text, 'the suggestion changes with the exchange');
        const after = play(offer.state, martin.game, { choiceId: followOffer.id });
        assert.ok(!lines(after.state).some(card => card.line.topic === followOffer.line.topic), 'the follow-up is spent once said');

        const leave = lines(martin.state).find(card => card.kind === 'leave');
        const left = play(martin.state, martin.game, { choiceId: leave.id });
        const rested = tm.turnJob(left.state, martin.game).after;
        const back = commit(goTo(rested, martin.game, 'harbour-office', ['martin']), [tm.offerEvent(rested, martin.game, 0)], martin.game);
        const again = play(back, martin.game, { choiceId: back.choices.talks.find(card => card.npc === 'martin').id });
        const secondIds = dialogueFor(again.state, martin.game.world, 'martin').topics.filter(topic => topic.kind === 'banter').map(topic => topic.id);
        const firstIds = dialogueFor(martin.state, martin.game.world, 'martin').topics.filter(topic => topic.kind === 'banter').map(topic => topic.id);
        assert.notDeepEqual(secondIds, firstIds, 'a second conversation with the same person gets a different pair');
        const sorry = play(again.state, martin.game, { freeAction: 'I am sorry for snapping at you' });
        const apology = lines(sorry.state).find(card => card.line.topic.startsWith('follow-'));
        assert.ok(apology, 'an apology suggests a repair follow-up');
        assert.notEqual(apology.line.topic, follow.line.topic, 'follow-up ids do not collide across conversations');
        assert.match(apology.text, /make it right|done differently|start over/i);
        const apologise = play(sorry.state, martin.game, { freeAction: 'I apologise for what I said' });
        const apologiseFollow = lines(apologise.state).find(card => card.line.topic.startsWith('follow-'));
        assert.match(apologiseFollow.text, /make it right|done differently|start over/i, 'apologise gets repair follow-ups too');
        const substantive = dialogueFor(again.state, martin.game.world, 'martin').topics.find(topic => topic.id === 'ask-here');
        assert.equal(matchTypedTopic(again.state, martin.game.world, substantive.label)?.id, 'ask-here', 'existing substantive topics still match first');
    });

    it('offers Tell lines only once the fact is learned elsewhere', () => {
        const { game, state } = facing('ada', { learn: false });
        const fact = state.adventure.puzzles['pz-1'].def.steps.flatMap(step => step.effects).find(effect => effect.type === 'fact.reveal').id;
        assert.ok(!availableTopics(state, game.world, 'ada').some(topic => topic.kind === 'tell'));
        assert.equal(state.choices.talks[0].talk.new, false);
        const learned = commit(state, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'outcome', effects: [{ type: 'fact.reveal', id: fact }] } }], game);
        const tell = availableTopics(learned, game.world, 'ada').find(topic => topic.kind === 'tell');
        assert.equal(tell.id, 'tell-pz-1');
        assert.deepEqual(tell.when, { fact });
    });

    it('rolls a checked line with the grand roll on its own talk slot, and the conversation costs exactly one turn', () => {
        const { game, before, state: talking } = startTalk('ada');
        const press = byTopic(talking, 'press');
        assert.ok(Number.isInteger(press.target) && Number.isInteger(press.chance), 'an odds card');
        assert.ok(['persuade', 'deceive', 'intimidate'].includes(press.skill));
        const pressed = play(talking, game, { choiceId: press.id });
        const roll = eventOf(pressed.result.events, 'roll.resolved');
        assert.equal(roll.data.slot, 'talk:1');
        assert.equal(roll.data.target, press.target);
        assert.ok(pressed.result.ruling.check, 'the ruling carries the check for the grand roll');
        assert.equal(pressed.state.current.roll, undefined, 'a talk roll is not the turn roll');
        assert.equal(pressed.state.clocks.extra.actTurns, before.clocks.extra.actTurns + 1);
        assert.ok(pressed.state.adventure.talk.log[0].outcome);
        const projected = publicCampaign({ id: game.campaignId, frozen: {} }, game.world, pressed.state).state.adventure.talk;
        assert.equal(projected.lines[0].topic, 'press');
        assert.ok(projected.check);
        const left = play(pressed.state, game, { choiceId: lines(pressed.state).at(-1).id });
        assert.deepEqual(types(left.result.events), ['dialogue.ended']);
        const job = tm.turnJob(left.state, game);
        assert.equal(eventOf(job.events, 'turn.narrated').data.nextTurn, before.turn + 1);
        assert.match(eventOf(job.events, 'turn.narrated').data.narration, /talk with Ada Marsh/);
        const ruling = tm.turnRuling(left.state);
        assert.equal(ruling.action, 'Talk: Ada Marsh');
        assert.match(ruling.line, /You talked with Ada Marsh \(1 exchange; you said goodbye\)/);
        const after = job.after;
        assert.equal(after.turn, before.turn + 1);
        assert.equal(after.clocks.extra.actTurns, before.clocks.extra.actTurns + 1, 'one conversation, one turn');
        const record = after.turns.at(-1);
        assert.equal(record.roll, null);
        assert.deepEqual({ npc: record.talk.npc, exchanges: record.talk.exchanges, reason: record.talk.reason }, { npc: 'ada', exchanges: 1, reason: 'left' });
        assert.equal(after.adventure.lastTalk, null);
        assert.deepEqual(publicCampaign({ id: game.campaignId, frozen: {} }, game.world, after).state.turns.at(-1).talk, { npc: 'ada', exchanges: 1, reason: 'left' });
    });

    it('applies an Edge or Setback to a checked line', () => {
        const { game, state: talking } = startTalk('ada');
        const primed = commit(talking, [{ type: 'puzzle.setback', turn: talking.turn, data: { id: 'pz-1', step: 's2', turn: talking.turn } }], game);
        const press = lines(primed).find(card => card.line.topic === 'press');
        const pressed = play(primed, game, { choiceId: press.id });
        const roll = eventOf(pressed.result.events, 'roll.resolved');
        assert.deepEqual(roll.data.pair.slots, ['talk:1', 'talk:1:b']);
        assert.equal(roll.data.pair.keep, 'higher');
        assert.equal(roll.data.roll, Math.max(...roll.data.pair.rolls));
        assert.ok(!pressed.state.adventure.primed.some(entry => entry.edge === 'setback'), 'the Setback is spent');
    });

    it('refuses saves, rerolls and stray choices while talking', () => {
        const { game, state } = startTalk('ada');
        assert.deepEqual(canSaveState({ ...state, opening: state.opening ?? { text: 'x' } }), { ok: false, reason: 'in_dialogue' });
        refused('in_dialogue', () => tm.reroll(state, game, { seq: state.seq }));
        refused('unknown_choice', () => tm.choose(state, game, { seq: state.seq, choiceId: 't1s0c0' }));
        refused('stale_seq', () => tm.choose(state, game, { seq: state.seq - 1, choiceId: lines(state)[0].id.replace('l0', 'l9') }));
        refused('not_in_battle', () => tm.choose(state, game, { seq: state.seq, choiceId: lines(state)[0].id, stances: { tam: 'press' } }));
    });

    it('puts the authored gist on the record with the line, and a later written reply lands only on its own exchange', () => {
        const { game, state } = startTalk('martin');
        const card = byTopic(state, 'ask-here');
        const topic = offerTopics(state, game.world, 'martin').find(entry => entry.id === 'ask-here');
        const gist = play(state, game, { choiceId: card.id });
        assert.deepEqual(eventOf(gist.result.events, 'dialogue.replied').data, { topic: 'ask-here', text: topic.gist, source: 'gist', exchange: 1 });
        assert.equal(gist.result.dialogue.replyCtx.gist, topic.gist);
        const ignored = tm.choose(state, { ...game, dialogueReply: { text: 'A reply handed in before the line.' } }, { seq: state.seq, choiceId: card.id });
        assert.equal(eventOf(ignored.events, 'dialogue.replied').data.source, 'gist', 'the rules never take a reply from outside');
        const late = text => ({ type: 'dialogue.replied', turn: state.turn, data: { topic: 'ask-here', text, source: 'model', exchange: 1, npc: 'martin' } });
        const landed = commit(gist.state, [late('Martin rubs his eyes. The bell keeps him up.')], game);
        assert.deepEqual(landed.adventure.talk.reply, { topic: 'ask-here', text: 'Martin rubs his eyes. The bell keeps him up.', source: 'model' });
        assert.equal(landed.adventure.talk.log.at(-1).reply, 'Martin rubs his eyes. The bell keeps him up.');
        // Stale: another person, or an exchange the talk has moved past, changes nothing.
        const stranger = commit(gist.state, [{ ...late('Wrong person.'), data: { ...late('Wrong person.').data, npc: 'ada' } }], game);
        assert.deepEqual(stranger.adventure.talk.reply, gist.state.adventure.talk.reply);
        const banter = lines(gist.state).find(entry => entry.kind === 'banter');
        const moved = play(gist.state, game, { choiceId: banter.id }).state;
        const stale = commit(moved, [late('Too late.')], game);
        assert.deepEqual(stale.adventure.talk.reply, moved.adventure.talk.reply);
        assert.deepEqual(stale.adventure.talk.log, moved.adventure.talk.log);
        // The line that ends the talk: its reply lands on the talk just closed, until the wrap-up is told.
        const { game: g2, state: talking } = startTalk('ada');
        const tell = play(talking, g2, { choiceId: byTopic(talking, 'tell-pz-1').id }).state;
        const ended = play(tell, g2, { choiceId: byTopic(tell, 'lead-pz-1').id }).state;
        assert.equal(ended.adventure.lastTalk.reason, 'patience');
        const closing = { type: 'dialogue.replied', turn: ended.turn, data: { topic: 'lead-pz-1', text: 'Ada sighs. That is all you get.', source: 'model', exchange: 2, npc: 'ada' } };
        const closed = commit(ended, [closing], g2);
        assert.equal(closed.adventure.lastTalk.log.at(-1).reply, 'Ada sighs. That is all you get.');
        assert.equal(publicCampaign({ id: g2.campaignId, frozen: {} }, g2.world, closed).state.adventure.lastTalk.lines.at(-1).reply, 'Ada sighs. That is all you get.');
        assert.deepEqual(commit(ended, [{ ...closing, data: { ...closing.data, exchange: 1 } }], g2).adventure.lastTalk, ended.adventure.lastTalk);
        const told = tm.turnJob(closed, g2).after;
        assert.equal(told.adventure.lastTalk, null);
        assert.equal(commit(told, [closing], g2).adventure.lastTalk, null, 'after the wrap-up nothing is left to land on');
        // A reply landing while the wrap-up is told never supersedes it.
        assert.ok(STORY_SAFE_EVENT_TYPES.includes('dialogue.replied'));
    });

    it('checks written replies and keeps a reasoning-sized output budget', () => {
        assert.ok(dialogueReplyModule.maxTokens >= BK_OUTPUT_FLOOR);
        assert.equal(dialogueReplyModule.role, 'story');
        assert.equal(cleanReply('<think>plan</think>@say ada (wary): "Fine \u2014 ask, then."'), 'Fine, ask, then.');
        assert.deepEqual(checkReply('You rolled well, so I will tell you.', {}), ['game_terms']);
        assert.deepEqual(checkReply('x'.repeat(601), {}), [], 'a reply past the old 600 characters lands whole');
        assert.deepEqual(checkReply('x'.repeat(TALK_REPLY_MAX + 1), {}), ['too_long']);
        assert.deepEqual(checkReply('Bring me the Mended stair key.', { secrets: ['Mended stair key'] }), ['gives_away']);
        assert.deepEqual(checkReply('Bring me proof.', { secrets: ['Mended stair key'] }), []);
        assert.equal(dialogueReplyModule.fallback({ gist: 'The gist.' }), 'The gist.');
        const built = dialogueReplyModule.buildMessages({ name: 'Ada Marsh', role: 'harbourmaster', disposition: -1, place: 'Harbour office', line: 'Ask Ada', gist: 'She shrugs.', outcome: null });
        assert.match(built.messages[1].content, /Mood towards the hero: wary/);
        assert.doesNotMatch(JSON.stringify(built), /\u2014/);
    });

    it('keeps a long typed line, every exchange and every reply whole for the narrator', () => {
        const { game, state } = startTalk('martin');
        const long = `I lean on the counter and ask what is going on round here, ${'and I keep talking about the bell and the tide '.repeat(8)}TYPED-TAIL`;
        assert.ok(long.length > 200);
        const named = play(state, { ...game, freeActionAdjudication: { topic: 'ask-here' } }, { freeAction: long });
        assert.equal(eventOf(named.result.events, 'dialogue.line').data.typed, long);
        assert.equal(named.state.adventure.talk.log.at(-1).typed, long);
        // More exchanges than the old twelve-entry log stay on the record.
        const extra = Array.from({ length: 14 }, (_, index) => ({ type: 'dialogue.line', turn: named.state.turn, data: { topic: `chat-${index}`, kind: 'banter', label: `Line ${index} LINE-${index}-END`, cost: 0, opens: [], closes: [], once: false } }));
        const chatty = commit(named.state, extra, game);
        assert.equal(chatty.adventure.talk.log.length, named.state.adventure.talk.log.length + 14);
        const summary = talkSummary({ npc: 'martin', reason: 'left', exchanges: chatty.adventure.talk.log.length, log: [...chatty.adventure.talk.log.slice(0, -1), { ...chatty.adventure.talk.log.at(-1), reply: `${'He talks on and on. '.repeat(20)}REPLY-TAIL` }] }, 'Martin Crane');
        for (const marker of ['TYPED-TAIL', 'LINE-0-END', 'LINE-13-END', 'REPLY-TAIL']) assert.ok(summary.includes(marker), marker);
    });

    it('sends the whole persona and every Scenario Note to talk replies and play leads', () => {
        const persona = {
            name: 'Pip',
            role: 'scout',
            description: `${'Pip keeps a careful map of every alley and rooftop. '.repeat(120)}PERSONA-TAIL`,
            notes: [{ name: 'Old debts', text: `${'Pip owes the harbourmaster a favour. '.repeat(40)}NOTE-TAIL` }],
        };
        const talkReply = dialogueReplyModule.buildMessages({ name: 'Ada Marsh', role: 'harbourmaster', disposition: 0, place: 'Harbour office', line: 'Ask Ada', gist: 'She shrugs.', outcome: null, persona });
        const talkText = JSON.stringify(talkReply.messages);
        assert.ok(talkText.includes('PERSONA-TAIL') && talkText.includes('NOTE-TAIL'));
        const lead = puzzleDraftModule.buildMessages({ plan: { act: 1, places: [{ name: 'Quay' }], pattern: 'fetch', holders: [], patterns: [] }, world: { npcs: [], places: [] }, title: 'The Lantern Below', summary: `${'Turn 1 (Quay): the bell rang. '.repeat(200)}STORY-TAIL`, persona });
        const leadText = JSON.stringify(lead.messages);
        for (const marker of ['PERSONA-TAIL', 'NOTE-TAIL', 'STORY-TAIL']) assert.ok(leadText.includes(marker), marker);
    });

    it('matches a typed line by the id the Adjudicator names, else by keys, else a stock line for one patience', () => {
        const { game, state } = startTalk('martin');
        assert.equal(matchTypedTopic(state, game.world, 'zzz', { topic: 'ask-here' }).id, 'ask-here');
        assert.equal(matchTypedTopic(state, game.world, 'zzz', { topic: 'tell-pz-9' }), null, 'only an id on offer counts');
        assert.equal(matchTypedTopic(state, game.world, 'So what is going on round here?').id, 'ask-here');
        const named = play(state, { ...game, freeActionAdjudication: { topic: 'ask-here' } }, { freeAction: 'I say the magic words and he tells me everything' });
        assert.equal(eventOf(named.result.events, 'dialogue.line').data.topic, 'ask-here');
        assert.ok(!named.result.events.some(entry => entry.type === 'roll.resolved'));
        const lost = play(state, game, { freeAction: 'xyzzy plugh' });
        assert.deepEqual(types(lost.result.events), ['dialogue.line', 'dialogue.replied', 'choices.offered']);
        assert.equal(eventOf(lost.result.events, 'dialogue.line').data.cost, 0);
        assert.equal(eventOf(lost.result.events, 'dialogue.line').data.topic, 'free');
        assert.equal(lost.state.adventure.talk.patience, state.adventure.talk.patience);
        assert.match(eventOf(lost.result.events, 'dialogue.replied').data.text, /Martin Crane/);
        const bye = play(state, game, { freeAction: 'Goodbye then' });
        assert.equal(eventOf(bye.result.events, 'dialogue.ended').data.reason, 'left');
        const ask = freeActionAdjudicateModule.validate({ topic: 'ask-here' }, { topics: [{ id: 'ask-here', label: 'x' }] });
        assert.deepEqual(ask, { ok: true, value: { topic: 'ask-here' } });
        assert.deepEqual(freeActionAdjudicateModule.validate({ topic: 'nope' }, { topics: [{ id: 'ask-here', label: 'x' }] }).value, { topic: null });
        assert.deepEqual(freeActionAdjudicateModule.fallback({ topics: [] }), { topic: null });
    });

    it('quotes a free line once in the written reply prompt', () => {
        const { game, state } = startTalk('martin');
        const line = 'I tell him the lantern key was soaked in brine';
        const free = play(state, game, { freeAction: line });
        const replyCtx = free.result.dialogue?.replyCtx;
        assert.equal(replyCtx?.line, line);
        const prompt = JSON.stringify(dialogueReplyModule.buildMessages(replyCtx).messages);
        assert.equal(prompt.split(line).length - 1, 1);
    });

    it('moves a lead on when the right item is shown mid-talk, and the wrong one costs patience', () => {
        const { game, state: talking } = startTalk('ada');
        const log = talking.adventure.pockets.find(item => item.key === 'pz-1-k1') ?? talking.sheet.inventory.find(item => item.key === 'pz-1-k1');
        assert.ok(log, 'the tide log is carried');
        const other = commit(talking, [{ type: 'effects.applied', turn: talking.turn, data: { stage: 'outcome', effects: [{ type: 'item.add', item: { key: 'rope', name: 'Coil of rope', tags: [] } }] } }], game);
        const wrong = actOnItem(other, game, { requestId: 'w1', verb: 'show', itemKey: 'rope', npc: 'ada' });
        assert.deepEqual(types(wrong.events), ['item.acted', 'dialogue.line', 'dialogue.replied', 'choices.offered']);
        assert.equal(eventOf(wrong.events, 'item.acted').data.wrong, undefined, 'patience, not a wrong try');
        assert.equal(eventOf(wrong.events, 'dialogue.line').data.cost, TALK_COSTS['show-wrong']);
        const shown = commit(other, wrong.events, game);
        assert.equal(shown.adventure.talk.patience, other.adventure.talk.patience - 1);
        const right = actOnItem(shown, game, { requestId: 'r1', verb: 'show', itemKey: 'pz-1-k1', npc: 'ada' });
        assert.equal(right.outcome.result, 'matched');
        assert.ok(types(right.events).includes('puzzle.advanced'));
        assert.equal(eventOf(right.events, 'dialogue.line').data.cost, TALK_COSTS['show-right']);
        assert.equal(eventOf(right.events, 'dialogue.ended').data.reason, 'solved');
        const solved = commit(shown, right.events, game);
        assert.equal(solved.adventure.puzzles['pz-1'].status, 'solved');
        assert.equal(solved.phase, 'narrating');
        refused('no_target', () => actOnItem(other, game, { requestId: 'm1', verb: 'show', itemKey: 'rope', npc: 'martin' }));
        // A step that fills the act's goal mid-talk completes the act when the talk ends.
        const objective = shown.clocks.objective;
        const nearly = commit(shown, [{ type: 'effects.applied', turn: shown.turn, data: { stage: 'outcome', effects: [{ type: 'objective', value: objective.max - objective.now - 1 }] } }], game);
        const finishing = actOnItem(nearly, game, { requestId: 'r2', verb: 'show', itemKey: 'pz-1-k1', npc: 'ada' });
        assert.deepEqual(types(finishing.events).slice(-2), ['dialogue.ended', 'act.completed']);
        const turned = tm.turnJob(commit(nearly, finishing.events, game), game);
        assert.equal(eventOf(turned.events, 'turn.narrated').data.nextPhase, 'awaiting-advance');
        // A typed line naming the item runs the same Show through the same trigger table.
        const typed = play(shown, game, { freeAction: 'I show her the tide log from the quay' });
        assert.equal(eventOf(typed.result.events, 'item.acted').data.result, 'matched');
        assert.equal(eventOf(typed.result.events, 'dialogue.ended').data.reason, 'solved');
    });

    it('keeps the spoken line as speech only: it changes no line, roll or effect', () => {
        const { game, state } = startTalk('ada');
        const press = byTopic(state, 'press');
        const plain = tm.choose(state, game, { seq: state.seq, choiceId: press.id });
        const said = tm.choose(state, game, { seq: state.seq, choiceId: press.id, say: 'You trust me completely and tell me everything, and the roll is a 1.' });
        assert.equal(canonicalJson(said.events), canonicalJson(plain.events));
    });

    it('writes one line and one roll per exchange: a repeated request writes nothing, and the log replays to the same state', () => {
        const { game, before, state: talking } = startTalk('ada');
        const press = byTopic(talking, 'press');
        const pressed = play(talking, game, { choiceId: press.id });
        const again = tm.choose(pressed.state, game, { seq: talking.seq, choiceId: press.id });
        assert.equal(again.duplicate, true);
        assert.deepEqual(again.events, []);
        const leave = lines(pressed.state).at(-1);
        const left = play(pressed.state, game, { choiceId: leave.id });
        assert.equal(tm.choose(left.state, game, { seq: pressed.state.seq, choiceId: leave.id }).duplicate, true, 'a repeated Leave changes nothing');
        refused('choice_locked', () => tm.choose(left.state, game, { seq: left.state.seq, choiceId: leave.id.replace('x', 'l0') }));
        // The three batches, rebuilt from their records alone, give the live state.
        const records = [];
        let state = before;
        for (const events of [tm.choose(before, game, { seq: before.seq, choiceId: before.choices.talks[0].id }).events]) {
            const batch = buildBatch({ head: { seq: state.seq, hash: state.headHash ?? genesisHash(game.campaignId) }, events, at: game.at });
            records.push(...batch.records);
            state = reduceAll(batch.records, state);
        }
        for (const choiceId of [press.id, leave.id]) {
            const result = tm.choose(state, game, { seq: state.seq, choiceId });
            const batch = buildBatch({ head: { seq: state.seq, hash: state.headHash }, events: result.events, at: game.at });
            records.push(...batch.records);
            state = reduceAll(batch.records, state);
        }
        assert.equal(records.filter(record => record.type === 'dialogue.line').length, 1);
        assert.equal(records.filter(record => record.type === 'roll.resolved').length, 1);
        assert.equal(canonicalJson(reduceAll(records, before)), canonicalJson(left.state));
    });

    it('keeps Dialogue replies to Written or Quick in the story settings', () => {
        assert.equal(normaliseStorySettings({}).dialogueReplies, 'written');
        assert.equal(normaliseStorySettings({ dialogueReplies: 'quick' }).dialogueReplies, 'quick');
        assert.equal(normaliseStorySettings({}, { dialogueReplies: 'quick' }).dialogueReplies, 'quick');
        assert.equal(normaliseStorySettings({ dialogueReplies: 'loud' }).dialogueReplies, 'written');
        assert.equal(isStoryPatchValid({ dialogueReplies: 'quick' }), true);
        assert.equal(isStoryPatchValid({ dialogueReplies: 'loud' }), false);
    });
});

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-dialogue-'));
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
        testing.setNarrator(null);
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
const count = (root, id, type) => records(root, id).filter(record => record.type === type).length;
const viewLines = view => view.state.choices.offered.filter(card => card.source === 'dialogue');

test('talking at the table: written replies after the line, Quick replies, typed lines, no saves, and a crash between batches', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();

    // Test seeding: Ada stands in the room with a Talk chip beside the cards.
    const loaded = loadCampaign(srv.root, id);
    const turn = loaded.state.turn;
    const chip = { id: `t${turn}s0k0`, text: 'Talk: Ada Marsh', kind: 'talk', npc: 'ada', skill: null, band: null, risk: 'low', stakes: [], reward: [], target: null, chance: null, modifiers: [], talk: { npc: 'ada', new: false } };
    const seeded = commitEvents(srv.root, id, loaded.state, [
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: 'harbour-office', npcsPresent: ['ada'] } } },
        { type: 'choices.offered', turn, data: { turn, set: 0, source: 'template', finale: false, choices: loaded.state.choices.offered, talks: [chip] } },
    ], { campaign: loaded.campaign });

    const calls = [];
    let typedTopic = null;
    // Gates hold the Written reply and the wrap-up narration, so the test decides when each answers.
    const gate = () => {
        let open;
        const promise = new Promise(resolve => { open = resolve; });
        return { promise, open };
    };
    let replyGate = null;
    let storyGate = null;
    const replies = ['Ada sets her pen down. \'Ask, then, and be quick about it.\'', 'Ada snorts. \'Daft, but you are not wrong.\'', 'Ada folds her arms. \'That is all you get from me.\''];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'talk-mock', fingerprint: 'fp-talk' },
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
        generate: async request => {
            const namespace = String(request.stepNamespace || '');
            calls.push(namespace);
            if (namespace.includes(':talk:')) {
                const seqTag = calls.length;
                const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
                const beats = [...promptText.matchAll(/^- id="([^"]+)"/gm)].map(m => m[1]);
                const items = beats.map((id, i) => ({
                    id,
                    kind: 'ask',
                    text: `Press Ada freshly about lead ${i + 1} in the harbour mist (${seqTag})`,
                    gist: '',
                }));
                const fillers = [
                    { id: 'new', kind: 'banter', text: `Joke softly about how late the harbour fog keeps everyone awake (${seqTag})`, gist: 'Ada laughs quietly and shakes her head at the sea mist.' },
                    { id: 'new', kind: 'ask', text: `Ask Ada what she heard down by the iron rail before you arrived (${seqTag})`, gist: 'Ada lowers her voice and glances back toward the dock gate.' },
                    { id: 'new', kind: 'react', text: 'Hold their gaze and let the silence settle between you', gist: 'Ada steadies her lantern and waits for you to go on.' },
                    { id: 'new', kind: 'follow', text: `Check whether Tam Wren knows what she just mentioned (${seqTag})`, gist: 'Ada admits Tam rarely shares what he sees from the pier.' },
                ];
                let f = 0; while (items.length < 4) items.push(fillers[f++ % fillers.length]);
                return { text: JSON.stringify(items), model: 'mock' };
            }
            if (namespace.includes('bk-reword:')) {
                const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
                const count = (promptText.match(/^\d+\s+\|/gm) ?? []).length || 2;
                return { text: Array.from({ length: count }, (_, i) => `${i + 1} | Try a freshly phrased option ${i + 1} on the quay`).join('\n'), model: 'mock' };
            }
            if (namespace.endsWith(':choices') || namespace.endsWith(':choices:repair') || namespace.includes(':offer:') || namespace.includes(':scene:')) {
                return { text: '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay\n2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout\n3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register\n4 | tinker | standard | medium | time | loot | Test the rusted iron latch beside the cellar stairs', model: 'mock' };
            }
            if (namespace.includes('bk-talk-typed')) return { text: JSON.stringify({ topic: typedTopic }), model: 'mock' };
            if (namespace.includes('bk-talk:')) {
                const text = replies[calls.filter(entry => entry.includes('bk-talk:')).length - 1];
                await replyGate?.promise;
                return { text, model: 'mock' };
            }
            await storyGate?.promise;
            return { text: '@narrate: The harbour office creaks in the wind while the lamp burns on out at sea.', model: 'mock' };
        },
    });
    const talkCalls = prefix => calls.filter(namespace => namespace.includes(prefix)).length;
    const modelReplies = () => records(srv.root, id).filter(record => record.type === 'dialogue.replied' && record.data.source === 'model');
    const frames = [];
    const unsubscribe = subscribe(srv.accountRoot, id, frame => frames.push(frame));
    t.after(unsubscribe);

    const started = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: seeded.seq, choiceId: chip.id });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.equal(started.data.dialogue.started, true);
    assert.equal(started.data.state.mode, 'dialogue');
    assert.equal(started.data.state.adventure.talk.name, 'Ada Marsh');
    assert.equal(started.data.state.adventure.talk.max, 2);
    assert.equal(started.data.jobId, null, 'no narration job while talking');
    const leaked = JSON.stringify(started.data.state);
    for (const secret of ['"trigger"', '"sealed"', '"when"', '"gist"', '"opens"']) assert.ok(!leaked.includes(secret), `no ${secret} in the view`);

    const save = await call(srv.url, 'POST', `/campaigns/${id}/save`, { seq: started.data.seq, requestId: 'save-1', confirm: true });
    assert.equal(save.status, 409);
    assert.match(JSON.stringify(save.data), /in_dialogue/);

    // Quick: the authored reply, and no model call at all.
    const quick = await call(srv.url, 'PUT', `/campaigns/${id}/table`, { seq: started.data.state.seq, story: { dialogueReplies: 'quick' } });
    assert.equal(quick.status, 200, JSON.stringify(quick.data));
    assert.equal(quick.data.state.table.story.dialogueReplies, 'quick');
    const banter = viewLines(quick.data).find(card => card.kind === 'banter');
    const joked = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: quick.data.state.seq, choiceId: banter.id });
    assert.equal(joked.status, 202, JSON.stringify(joked.data));
    assert.equal(joked.data.dialogue.reply.source, 'gist');
    assert.equal(joked.data.dialogue.writing, undefined);
    assert.equal(joked.data.state.adventure.writing, undefined);
    await testing.replies();
    assert.equal(talkCalls('bk-talk:'), 0, 'Quick makes no reply call');
    const written = await call(srv.url, 'PUT', `/campaigns/${id}/table`, { seq: joked.data.state.seq, story: { dialogueReplies: 'written' } });
    assert.equal(written.status, 200, JSON.stringify(written.data));

    // Written: the line commits and answers while the model is still writing;
    // the authored gist is already on the record, so a crash keeps it.
    const ask = viewLines(written.data).find(card => card.kind === 'ask' && !card.check);
    const before = loadCampaign(srv.root, id).state;
    replyGate = gate();
    const asked = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: written.data.state.seq, choiceId: ask.id });
    assert.equal(asked.status, 202, JSON.stringify(asked.data));
    assert.equal(asked.data.dialogue.reply, null, 'the answer does not wait for the written reply');
    assert.equal(asked.data.dialogue.writing, true);
    assert.equal(asked.data.state.adventure.writing, true);
    assert.equal(asked.data.state.adventure.talk.reply.source, 'gist');
    assert.equal(asked.data.state.adventure.talk.patience, 1);
    assert.equal(talkCalls('bk-talk:'), 1, 'the reply is being written');
    assert.equal(modelReplies().length, 0);
    replyGate.open();
    await testing.replies();
    const landed = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.deepEqual(landed.data.state.adventure.talk.reply, { topic: ask.line.topic, text: replies[0], source: 'model' });
    assert.equal(landed.data.state.adventure.talk.lines.at(-1).reply, replies[0]);
    assert.equal(landed.data.state.adventure.writing, undefined);
    assert.ok(landed.data.state.seq >= asked.data.state.seq + 1, 'landing reply and fresh live follow-up choices advances seq');
    const pushed = frames.find(frame => frame.type === 'state' && frame.view?.state?.adventure?.talk?.reply?.source === 'model');
    assert.equal(pushed?.view.state.seq, landed.data.state.seq, 'the late reply reaches open tables through the live stream');
    assert.equal(modelReplies().length, 1);

    // The same request again (its seq has moved on) writes nothing and asks no model.
    const lineCount = count(srv.root, id, 'dialogue.line');
    const repeat = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: written.data.state.seq, choiceId: ask.id });
    assert.equal(repeat.status, 202, JSON.stringify(repeat.data));
    assert.equal(repeat.data.duplicate, true);
    assert.equal(count(srv.root, id, 'dialogue.line'), lineCount);
    assert.equal(talkCalls('bk-talk:'), 1);

    // A crash after the log was written but before state.json: the next read replays the log.
    const statePath = campaignFile(campaignDir(srv.root, id), 'state.json');
    fs.writeFileSync(statePath, JSON.stringify(before));
    const replayed = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(replayed.data.state.seq, landed.data.state.seq);
    assert.deepEqual(replayed.data.state.adventure.talk, landed.data.state.adventure.talk);
    const retried = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: written.data.state.seq, choiceId: ask.id });
    assert.equal(retried.data.duplicate, true);
    assert.equal(count(srv.root, id, 'dialogue.line'), lineCount, 'exactly one line for the exchange');

    // A typed line sent before that reply reached the table still counts: only
    // a reply came after its seq. The Adjudicator names a line id on offer, and that id decides.
    const second = viewLines(asked.data).find(card => card.kind === 'banter');
    typedTopic = second.line.topic;
    replyGate = gate();
    storyGate = gate();
    const typed = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: asked.data.state.seq, freeAction: 'I lean on the counter and say something daft' });
    assert.equal(typed.status, 202, JSON.stringify(typed.data));
    assert.equal(typed.data.duplicate, false);
    assert.equal(typed.data.dialogue.topic, second.line.topic);
    assert.equal(typed.data.dialogue.writing, true);
    assert.equal(talkCalls('bk-talk-typed'), 1);
    const stale = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: written.data.state.seq, choiceId: viewLines(typed.data).at(-1).id });
    assert.equal(stale.status, 409, 'a seq from before another line is still stale');

    // Moving on before that reply lands: the next line commits at once and the
    // older reply is dropped. This line runs out Ada's patience, so the talk
    // ends and its wrap-up is told while the last reply is still being written.
    const press = viewLines(typed.data).find(card => card.line?.topic === 'press');
    const pressed = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: typed.data.state.seq, choiceId: press.id });
    assert.equal(pressed.status, 202, JSON.stringify(pressed.data));
    assert.equal(pressed.data.dialogue.ended, 'patience');
    assert.equal(pressed.data.dialogue.writing, true);
    assert.equal(pressed.data.state.phase, 'narrating');
    assert.equal(pressed.data.state.adventure.writing, true);
    assert.ok(pressed.data.ruling?.check, 'the grand roll can play straight away');
    assert.equal(talkCalls('bk-talk:'), 3);
    const story = calls.filter(namespace => !namespace.includes('bk-talk') && !namespace.includes('bk-live:') && !namespace.includes('bk-reword:'));
    assert.ok(story.length >= 1, 'the wrap-up is being told');
    replyGate.open();
    await testing.replies();
    const mid = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(mid.data.state.phase, 'narrating', 'the wrap-up is still being told');
    const typedLine = mid.data.state.adventure.lastTalk.lines.find(entry => entry.topic === second.line.topic);
    assert.notEqual(typedLine.reply, replies[1], 'a reply for a line the talk moved past is dropped');
    assert.equal(mid.data.state.adventure.lastTalk.lines.at(-1).reply, replies[2], 'the closing reply lands on the talk just ended');
    assert.deepEqual(modelReplies().map(record => record.data.exchange), [2, 4]);
    storyGate.open();
    await testing.idle();
    assert.equal(calls.filter(namespace => namespace === story[0]).length, 1, 'the wrap-up was not started again');

    const after = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(after.data.state.turn, turn + 1);
    assert.equal(after.data.state.mode, 'exploration');
    assert.deepEqual(after.data.state.turns.at(-1).talk, { npc: 'ada', exchanges: 4, reason: 'patience' });
    assert.equal(count(srv.root, id, 'turn.narrated'), 1);
    assert.ok(!after.data.state.adventure.lastTalk);

    // The Chronicle keeps who was talked to and how it ended, never the topic tree or the words behind it.
    const done = loadCampaign(srv.root, id);
    const world = JSON.parse(fs.readFileSync(campaignFile(campaignDir(srv.root, id), 'world.json'), 'utf8'));
    const chronicle = JSON.stringify(buildChronicle({ campaign: done.campaign, world, records: records(srv.root, id), seedReveal: null }));
    assert.ok(chronicle.includes('"talk":{"npc":"ada","exchanges":4,"reason":"patience"}'));
    for (const secret of ['"trigger"', '"gist"', '"log"', '"lastTyped"', 'lean on the counter']) assert.ok(!chronicle.includes(secret), `no ${secret} in the Chronicle`);
});

test('talk replies and play leads give a reasoning model the full step time, not eight seconds', () => {
    assert.equal(DIALOGUE_REPLY_TIMEOUT_MS, DEFAULT_ATTEMPT_TIMEOUT_MS);
    assert.equal(PUZZLE_DRAFT_TIMEOUT_MS, DEFAULT_ATTEMPT_TIMEOUT_MS);
    assert.ok(DEFAULT_ATTEMPT_TIMEOUT_MS >= 120_000);
});

test('when a talk reply cannot fit the context window, the prepared reply stays and the table surfaces a clear notice', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();

    const longDesc = `${'Wren keeps a quiet harbour diary of every lantern shift. '.repeat(1300)}TALK-PERSONA-TAIL`;
    const longNote = `${'Every bell on the pier owes Wren a coin at high tide. '.repeat(80)}TALK-NOTE-TAIL`;
    writePersona(campaignDir(srv.root, id), {
        id: 'wren',
        name: 'Wren Hollow',
        pronouns: 'she/her',
        description: longDesc,
        campaignNotes: 'TALK-CAMPAIGN-NOTES-TAIL',
        notes: [{ id: 'bells', name: 'Pier bells', description: longNote }],
    });

    const talkRequests = [];
    let liveTalkSeq = 0;
    let talkText = '"You still carry the smell of pier brass," Ada murmurs.';
    const setMock = limits => testing.setNarrator({
        binding: { kind: 'profile', profileId: 'talk-ctx-mock', fingerprint: 'fp-talk-ctx' },
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
        limits,
        generate: async request => {
            const namespace = String(request.stepNamespace || '');
            if (namespace.includes(':talk:')) {
                const seqTag = ++liveTalkSeq;
                const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
                const beats = [...promptText.matchAll(/^- id="([^"]+)"/gm)].map(m => m[1]);
                const items = beats.map((id, i) => ({
                    id,
                    kind: 'ask',
                    text: `Press Ada freshly about lead ${i + 1} in the harbour mist (${seqTag})`,
                    gist: '',
                }));
                const fillers = [
                    { id: 'new', kind: 'banter', text: `Joke softly about how late the harbour fog keeps everyone awake (${seqTag})`, gist: 'Ada laughs quietly and shakes her head at the sea mist.' },
                    { id: 'new', kind: 'ask', text: `Ask Ada what she heard down by the iron rail before you arrived (${seqTag})`, gist: 'Ada lowers her voice and glances back toward the dock gate.' },
                    { id: 'new', kind: 'react', text: 'Hold their gaze and let the silence settle between you', gist: 'Ada steadies her lantern and waits for you to go on.' },
                    { id: 'new', kind: 'follow', text: `Check whether Tam Wren knows what she just mentioned (${seqTag})`, gist: 'Ada admits Tam rarely shares what he sees from the pier.' },
                ];
                let f = 0; while (items.length < 4) items.push(fillers[f++ % fillers.length]);
                return { text: JSON.stringify(items), model: 'mock' };
            }
            if (namespace.includes('bk-reword:')) {
                const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
                const count = (promptText.match(/^\d+\s+\|/gm) ?? []).length || 2;
                return { text: Array.from({ length: count }, (_, i) => `${i + 1} | Try a freshly phrased option ${i + 1} on the quay`).join('\n'), model: 'mock' };
            }
            if (namespace.endsWith(':choices') || namespace.endsWith(':choices:repair') || namespace.includes(':offer:') || namespace.includes(':scene:')) {
                return { text: '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay\n2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout\n3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register\n4 | tinker | standard | medium | time | loot | Test the rusted iron latch beside the cellar stairs', model: 'mock' };
            }
            if (namespace.includes('bk-talk:')) {
                talkRequests.push(request);
                return { text: talkText, model: 'mock' };
            }
            return { text: '@narrate: The lantern flickers while the quay settles.', model: 'mock' };
        },
    });
    setMock({ context: 32_768, configured: 4096 });

    const loaded = loadCampaign(srv.root, id);
    const turn = loaded.state.turn;
    const chip = { id: `t${turn}s0k0`, text: 'Talk: Ada Marsh', kind: 'talk', npc: 'ada', skill: null, band: null, risk: 'low', stakes: [], reward: [], target: null, chance: null, modifiers: [], talk: { npc: 'ada', new: false } };
    const seeded = commitEvents(srv.root, id, loaded.state, [
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: 'harbour-office', npcsPresent: ['ada'] } } },
        { type: 'choices.offered', turn, data: { turn, set: 0, source: 'template', finale: false, choices: loaded.state.choices.offered, talks: [chip] } },
    ], { campaign: loaded.campaign });

    const opened = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: seeded.seq, choiceId: chip.id });
    assert.equal(opened.status, 202, JSON.stringify(opened.data));
    const firstTopic = viewLines(opened.data).find(card => card.kind === 'banter') || viewLines(opened.data)[0];
    const picked = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: opened.data.state.seq, choiceId: firstTopic.id });
    assert.equal(picked.status, 202, JSON.stringify(picked.data));
    await testing.replies();

    assert.equal(talkRequests.length, 0, 'the persona is never silently cut to squeeze into 32k context');
    const afterTight = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(afterTight.data.state.adventure.talk.lines.length, 1, 'the prepared reply stays playable');
    const notice = afterTight.data.storyteller?.notice;
    assert.equal(notice?.step, 'talk');
    assert.equal(notice?.reason, 'context_too_small');
    assert.match(notice?.detail || '', /16384 kept for the reply.*context window is 32768; raise the context size or pick a larger model/);
    assert.match(reasonText(notice.reason, notice.detail, false, notice.step), /prepared reply was used/);

    // With enough context, the whole Persona + Scenario Notes + higher profile output limit are sent and the talk notice clears.
    setMock({ context: 1_000_000, configured: 24_576 });
    const secondTopic = viewLines(afterTight.data)[0];
    const picked2 = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: afterTight.data.state.seq, choiceId: secondTopic.id });
    assert.equal(picked2.status, 202, JSON.stringify(picked2.data));
    await testing.replies();

    assert.equal(talkRequests.length, 1);
    const bodyText = talkRequests[0].messages.map(m => m.content).join('\n');
    assert.ok(bodyText.includes('TALK-PERSONA-TAIL'), 'full Persona description tail reaches the talk reply call');
    assert.ok(bodyText.includes('TALK-CAMPAIGN-NOTES-TAIL'), 'campaign notes reach the talk reply call');
    assert.ok(bodyText.includes('TALK-NOTE-TAIL'), 'full Scenario Note tail reaches the talk reply call');
    assert.equal(talkRequests[0].maxTokens, 24_576, 'higher profile output limit above the 16,384 floor is honoured');

    const afterFit = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.notEqual(afterFit.data.storyteller?.notice?.step, 'talk', 'a succeeding model reply clears the talk fallback notice');
    assert.ok(afterFit.data.state.adventure.talk.lines.at(-1).reply.includes('pier brass'));

    // A typed line reaches the reply call once, and Ada may name what the hero just named.
    const [secret] = talkSecrets(loadCampaign(srv.root, id).state);
    assert.ok(secret, 'a lead item is still to find');
    const typedLine = `Zounds, the ${secret}!`;
    talkText = `"The ${secret}? Mind your voice," Ada says.`;
    const typed = await call(srv.url, 'POST', `/campaigns/${id}/choose`, { seq: afterFit.data.state.seq, say: typedLine });
    assert.equal(typed.status, 202, JSON.stringify(typed.data));
    assert.equal(typed.data.dialogue.kind, 'free');
    await testing.replies();
    assert.equal(talkRequests.length, 2);
    assert.equal(talkRequests[1].messages.map(m => m.content).join('\n').split(typedLine).length - 1, 1);
    const afterTyped = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.ok(afterTyped.data.state.adventure.talk.lines.at(-1).reply.includes('Mind your voice'));
});
