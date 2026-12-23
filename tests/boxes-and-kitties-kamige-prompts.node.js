// What a model is told about a hearing, what its words may claim, and what they can change.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MOMENT_ART_MAX, hearingMoment, momentLimit } from '../src/boxes-and-kitties/art/moments.js';
import { checkReply, dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { findInventedContradiction, verifyNarration } from '../src/boxes-and-kitties/narration-verify.js';
import { turnContext } from '../src/boxes-and-kitties/prompts/context.js';
import { EXPRESSIONS } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { event } from '../src/boxes-and-kitties/rules/preview.js';
import { reactionContext, reactionLands } from '../src/boxes-and-kitties/rules/testimony.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { press } from './boxes-and-kitties-kamige-fixture.js';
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
