// What a model is told about a hearing, what its words may claim, and what they can change.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MOMENT_ART_MAX, hearingMoment, momentLimit } from '../src/boxes-and-kitties/art/moments.js';
import { checkReply, dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { findInventedBond, findInventedContradiction, verifyNarration } from '../src/boxes-and-kitties/narration-verify.js';
import { narrationQuestions, narrationState } from '../src/boxes-and-kitties/decision-sites.js';
import { turnContext } from '../src/boxes-and-kitties/prompts/context.js';
import { bondBrief, bondLines } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { EXPRESSIONS } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { event } from '../src/boxes-and-kitties/rules/preview.js';
import { reactionContext, reactionLands } from '../src/boxes-and-kitties/rules/testimony.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { kamigeWorld, newKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { cardOf, hearingGame, live, open, show } from './boxes-and-kitties-kamige-hearing-fixture.js';

const pressed = () => {
    const play = open(hearingGame());
    press(play, cardOf(play, card => card.press === 's1'));
    return play;
};
const shown = (statement, evidence) => {
    const play = open(hearingGame());
    show(play, statement, evidence);
    return play;
};
const askedOf = play => {
    const { ctx } = reactionContext(play.state, play.game.world);
    const [system, user] = dialogueReplyModule.buildMessages(ctx).messages;
    return { ctx, system: system.content, user: user.content };
};

/** Everything but the words somebody said. */
function outcomes(state) {
    const { sheet, clocks, kamige, revealedFacts, flags, npcs, turn, phase, choices } = structuredClone(state);
    if (kamige.testimony?.said) {
        delete kamige.testimony.said.text;
        delete kamige.testimony.said.expression;
    }
    return { sheet, clocks, kamige, revealedFacts, flags, npcs, turn, phase, choices };
}

describe('What a model is told of a hearing', () => {
    it('gives the settled outcome, and no number, id or later secret', () => {
        const told = {
            pressed: askedOf(pressed()),
            wrong: askedOf(shown('s1', { item: 'spoon' })),
            right: askedOf(shown('s2', { fact: 'lb-f1' })),
        };
        for (const [name, { user, system }] of Object.entries(told)) {
            assert.match(user, /Already settled, keep to it: \S/, name);
            assert.doesNotMatch(user, /\d/, `a number in the prompt: ${name}`);
            assert.doesNotMatch(user, /patience|lb-f|\bs[1-4]\b|the-lamp|It left at nine|Tide slip/, name);
            for (const expression of EXPRESSIONS) assert.ok(system.includes(expression), `${name}: ${expression}`);
        }
        assert.match(told.wrong.user, /What the hero shows them: Bent spoon/);
        assert.doesNotMatch(told.wrong.user, /Somebody did/);
        assert.match(told.right.user, /Somebody did\./);
        const settled = Object.values(told).map(({ user }) => user.match(/Already settled, keep to it: (.*)/)[1]);
        assert.equal(new Set(settled).size, 3, 'each outcome is told in its own words');
    });

    it('catches a reply that claims a different outcome', () => {
        const wrong = askedOf(shown('s1', { item: 'spoon' })).ctx;
        const right = askedOf(shown('s2', { fact: 'lb-f1' })).ctx;
        assert.ok(checkReply('You caught me. I lied about the lamp.', wrong).includes('invented-contradiction'));
        assert.ok(checkReply('That proves nothing.', right).includes('invented-contradiction'));
        assert.deepEqual(checkReply('It is a spoon, and a bent one.', wrong), []);
        assert.deepEqual(checkReply('Somebody did come up. I heard the stair.', right), []);
        assert.equal(findInventedContradiction('I never lied to you.', wrong), false);
    });

    it('tells a turn spent on the hearing how it went, and holds the prose to it', () => {
        const seen = new Set();
        const spend = (route, seedText) => {
            const play = open(hearingGame({ seedText }));
            const card = cardOf(play, entry => entry.hearing?.route === route);
            const result = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: card.id });
            const state = play.step(play.state, result.events);
            return turnContext({ campaign: { id: play.game.campaignId, frozen: {} }, world: play.game.world, state }, result.ruling, '');
        };
        const holds = (ctx, result, words) => {
            assert.equal(ctx.hearing?.result, result);
            assert.ok(ctx.ruling.mustShow.some(line => words.test(line)), JSON.stringify(ctx.ruling.mustShow));
            const claim = result === 'contradiction' ? 'That proves nothing.' : 'You caught me. I lied about the lamp.';
            assert.ok(verifyNarration(claim, { hearing: ctx.hearing }).errors.includes('invented-contradiction'));
        };
        for (let n = 0; n < 60 && seen.size < 2; n += 1) {
            const ctx = spend('skill', `hard-${n}`);
            const won = ctx.hearing?.result === 'marked';
            holds(ctx, won ? 'marked' : 'no-match', won ? /falters.*Nobody came up the stair\..*nothing is proved yet/ : /stands by every word/);
            seen.add(won);
        }
        assert.equal(seen.size, 2, 'a won and a lost roll were both told');
        holds(spend('costly', 'cost'), 'contradiction', /tells the truth/);
    });
});

describe('What the words of a hearing can change', () => {
    it('stores words and nothing else', () => {
        const play = shown('s1', { item: 'spoon' });
        const before = outcomes(play.state);
        const { key } = reactionContext(play.state, play.game.world);
        assert.equal(reactionLands(play.state, key), true);
        play.state = play.step(play.state, [event('testimony.replied', play.state.turn, { ...key, text: 'A spoon, love?' })]);
        assert.equal(live(play).said.text, 'A spoon, love?');
        assert.deepEqual(outcomes(play.state), before);
    });

    it('drops words that come after a newer answer', () => {
        const play = shown('s1', { item: 'spoon' });
        const { key } = reactionContext(play.state, play.game.world);
        show(play, 's1', { item: 'slip' });
        assert.equal(reactionLands(play.state, key), false);
        play.state = play.step(play.state, [event('testimony.replied', play.state.turn, { ...key, text: 'Too late.' })]);
        assert.equal(live(play).said.text, undefined);
    });
});

describe('Moment pictures of a hearing', () => {
    it('allows six in a kamige and still three in a campaign', () => {
        assert.equal(momentLimit(hearingGame().state), 6);
        assert.equal(momentLimit({}), 3);
        assert.equal(MOMENT_ART_MAX, 3);
    });

    it('offers the moment the account breaks, once it is broken', () => {
        const play = shown('s2', { fact: 'lb-f1' });
        const people = [{ name: 'Pip', look: 'a small scout', player: true }, { name: 'Ada Marsh', look: 'a harbourmaster' }];
        assert.equal(hearingMoment(play.state, play.game.world, people), null);
        show(play, 's4', { item: 'slip' });
        const moment = hearingMoment(play.state, play.game.world, people);
        assert.equal(moment.key, 'hearing-the-lamp');
        assert.equal(moment.kind, 'testimony');
        assert.match(moment.sentence, /It left at nine/);
    });
});

/** A game whose first person is Ada, with her words and one bond as given. */
function bondGame({ values = {}, stage = 'acquaintance', changes = null } = {}) {
    const world = structuredClone(kamigeWorld('short'));
    world.sealed.kamige.meters = [
        { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' }, { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' },
        { id: 'rumour', name: 'Rumour', icon: 'eye' },
    ];
    world.sealed.kamige.people = { ada: { likes: ['honest'], words: { want: 'Her log back.', guard: 'Who rang the bell.' } } };
    const play = newKamige({ world });
    Object.assign(play.state.kamige.bonds.ada, { values, stage });
    if (changes) play.state.kamige.changes = { turn: play.state.turn, list: changes };
    return play;
}
const contextOf = play => turnContext(
    { campaign: { id: play.game.campaignId, frozen: {} }, world: play.game.world, state: play.state },
    { action: 'Talk', line: 'You talk.', outcome: null }, 'You talk.',
);

describe('What a model is told of a bond, and may claim', () => {
    it('tells the scene, the word, the drift, the want and the guard, and never a figure', () => {
        const play = bondGame({ values: { heart: 7, trust: 3 }, stage: 'friendly', changes: [{ npc: 'ada', meter: 'heart', amount: 2 }] });
        const ctx = contextOf(play);
        const text = bondLines(ctx.bonds).join('\n');
        for (const part of ['Secret goal of c', 'Friendly', 'holding steady', 'Her log back.', 'Who rang the bell.', 'warmer after this turn']) assert.ok(text.includes(part), part);
        assert.doesNotMatch(text.replace(/Aim of this scene.*/, ''), /\d|Heart|Trust|honest/, 'no figure, no meter and nothing the player has not found');
        assert.ok(JSON.stringify(ctx).includes(bondLines(ctx.bonds)[1].slice(0, 40)), 'and it stands in the scene block');
        assert.deepEqual(ctx.bonds.people.map(person => person.npc), ['ada'], 'only who is there');
    });

    it('forgets what an earlier turn moved', () => {
        const play = bondGame({ changes: [{ npc: 'ada', meter: 'heart', amount: 1 }] });
        play.state.kamige.changes.turn -= 1;
        assert.deepEqual(bondBrief(play.state, play.game.world, 'ada').moved, []);
    });

    it('finds a change that was made up, and lets a real one and plain prose stand', () => {
        const still = contextOf(bondGame());
        for (const text of [
            'She smiles. Heart +1.', 'Your Trust with Ada rises.', 'You feel her Heart meter climb.', 'You and Ada are now Close.', 'Ada\u2019s Trust falls to 2.', 'The town\u2019s Rumour grows.',
        ]) assert.equal(findInventedBond(text, still), true, text);
        for (const text of [
            'Her heart fell at the news.', 'Trust grows slowly in this town.', 'You are close to the door now.', 'Your trust in the ladder drops.', 'Nobody says that your Trust rises.', 'The Heart Inn rises above the quay.', 'She is close now, two steps away.',
        ]) assert.equal(findInventedBond(text, still), false, text);
        const warm = contextOf(bondGame({ changes: [{ npc: 'ada', meter: 'heart', amount: 1 }, { npc: 'ada', from: 'friendly', to: 'close' }] }));
        assert.equal(findInventedBond('You feel her Heart rise. You are now Close.', warm), false);
        assert.equal(findInventedBond('You feel her Heart fall.', warm), true, 'the other way');
        assert.equal(findInventedBond('Heart +1.', warm), true, 'a figure is never for the storyteller');
        assert.equal(findInventedBond('Heart +1.', {}), false, 'a campaign has no meters');
    });

    it('stops somebody declaring love at Acquaintance, and not at Close', () => {
        const said = text => [{ tag: 'say', speaker: 'ada', text }];
        const early = contextOf(bondGame());
        const later = contextOf(bondGame({ values: { heart: 9, trust: 4 }, stage: 'close' }));
        assert.equal(findInventedBond('', early, said('I love you.')), true);
        assert.equal(findInventedBond('', early, said('I\u2019m in love with you, you fool.')), true);
        assert.equal(findInventedBond('', later, said('I love you.')), false);
        for (const text of ['I do not love you.', 'I love your coat.', 'I would love you to stay.', 'I love you for asking.']) assert.equal(findInventedBond('', early, said(text)), false, text);
        assert.equal(findInventedBond('', early, [{ tag: 'say', speaker: 'pc', text: 'I love you.' }]), false, 'the hero may say what they like');
        const { errors } = verifyNarration('@narrate: The lamp burns low.\n@say ada (neutral): I love you.', { ...early, speakers: { ...early.speakers, ada: { alive: true } } });
        assert.ok(errors.includes('invented-bond'), errors.join());
    });

    it('asks the second model whether anybody came too close, only where there is a bond', () => {
        const ctx = contextOf(bondGame());
        const question = narrationQuestions(ctx).find(entry => entry.key === 'bond_overreach');
        assert.deepEqual([question.hard, question.fails], [true, 'yes']);
        assert.match(narrationState(ctx, 'She kisses you.'), /HOW CLOSE THEY ARE: .*Acquaintance \(allows easy small talk/);
        const campaign = { ...ctx };
        delete campaign.bonds;
        assert.equal(narrationQuestions(campaign).some(entry => entry.key === 'bond_overreach'), false);
        assert.doesNotMatch(narrationState(campaign, 'She kisses you.'), /HOW CLOSE/);
    });

    it('gives the written reply the same word, and refuses a change in it', () => {
        const play = bondGame();
        const bond = { ...bondBrief(play.state, play.game.world, 'ada'), meters: ['Heart', 'Trust'] };
        const ctx = { name: 'Ada', line: 'Good evening.', gist: 'She nods.', disposition: 2, bond };
        const [, user] = dialogueReplyModule.buildMessages(ctx).messages;
        assert.match(user.content, /Acquaintance \(easy small talk/);
        assert.doesNotMatch(user.content, /Mood towards the hero/);
        assert.deepEqual(checkReply('Your Trust in me rises, I can tell.', ctx), ['invented-bond']);
        assert.deepEqual(checkReply('I love you.', ctx), ['invented-bond']);
        assert.deepEqual(checkReply('Mind the step.', ctx), []);
    });
});
