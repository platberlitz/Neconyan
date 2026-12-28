import assert from 'node:assert/strict';
import { expect, test } from '@playwright/test';
import narration from '../src/boxes-and-kitties/modules/narration.js';
import { turnContext } from '../src/boxes-and-kitties/prompts/context.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { partyChatEvent, preparePartyChat } from '../src/boxes-and-kitties/rules/party-chat.js';
import { isUnlocked } from '../src/boxes-and-kitties/rules/routes.js';
import { choose, present, turnRuling } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { newKamige, nextCard, playKamige, press, toNextScene } from './boxes-and-kitties-kamige-fixture.js';
import { hearingGame, open } from './boxes-and-kitties-kamige-hearing-fixture.js';
import { ENDINGS, othersThan, player, start, worldOf } from './boxes-and-kitties-kamige-reader.js';

function partyAtDecision() {
    const play = newKamige();
    const cards = [
        { id: 'ada', name: 'Ada Marsh', role: 'starter' },
        { id: 'martin', name: 'Martin Crane', role: 'starter' },
        { id: 'same-name', name: 'Martin Crane', role: 'starter' },
        { id: 'guest', name: 'Visitor', role: 'guest' },
        { id: 'gone', name: 'Gone', role: 'starter' },
        { id: 'host', name: 'Host', role: 'starter' },
    ];
    play.game.cast = { members: cards };
    play.state.party = {
        active: ['ada', 'same-name', 'gone'],
        reserve: ['martin', 'guest', 'host'],
        members: Object.fromEntries(cards.map(({ id, name }) => [id, { id, castId: id, name, loyalty: 5 }])),
        fallen: [{ id: 'gone' }],
    };
    play.state.party.members.host.gm = 'beau';
    return play;
}

const view = play => publicKamige(play.state, play.game.world, { cast: play.game.cast, telling: play.game.campaignId });

function reachDecision(play) {
    press(play, offeredTalks(play.state, play.game).find(choice => choice.npc === 'ada'));
    press(play, play.state.choices.offered.find(choice => choice.line?.topic === 'line-c1s1-must'));
    press(play, play.state.choices.offered.at(-1));
}

test('offers the exact eligible active and reserve starters without adding scene actions', () => {
    const play = partyAtDecision();
    expect.soft(view(play).myParty?.roster ?? []).toEqual([]);
    press(play, offeredTalks(play.state, play.game).find(choice => choice.npc === 'ada'));
    expect.soft(view(play).myParty?.roster ?? []).toEqual([]);
    press(play, play.state.choices.offered.find(choice => choice.line?.topic === 'line-c1s1-must'));
    press(play, play.state.choices.offered.at(-1));
    expect(play.state.choices.offered.some(choice => choice.kind === 'decision')).toBe(true);
    expect(view(play).myParty?.roster.map(({ id, reserve }) => ({ id, reserve }))).toEqual([
        { id: 'ada', reserve: false },
        { id: 'same-name', reserve: false },
        { id: 'martin', reserve: true },
    ]);
    expect(view(play).scene.present).toEqual(['ada']);
    expect(offeredTalks(play.state, play.game).some(choice => choice.npc === 'martin')).toBe(false);
});

test('rechecks the same scene and roster at send, including blocked phases and free time', () => {
    const play = partyAtDecision();
    reachDecision(play);
    const input = { seq: play.state.seq, visit: view(play).myParty.visit, person: 'martin', prompt: 'place', requestId: 'blocked' };
    const state = play.state;
    const blocked = [
        { phase: 'narrating', pending: {} },
        { phase: 'awaiting-roll' },
        { mode: 'combat', battle: {} },
        { trade: { held: [{ id: 'full-bag' }] } },
        { choices: { ...state.choices, deduction: {} } },
        { kamige: { ...state.kamige, testimony: {} } },
        { advance: { kind: 'chapter' } },
        { status: 'completed' },
        { parked: true },
    ];
    for (const patch of blocked) {
        expect(view({ ...play, state: { ...state, ...patch } }).myParty.roster).toEqual([]);
        expect(() => preparePartyChat({ ...state, ...patch }, play.game, input)).toThrow(/unavailable here/);
    }
    const scene = play.game.world.sealed.kamige.chart.scenes.find(scene => scene.id === state.kamige.scene.id);
    for (const kind of ['free-time', 'route-lock', 'finale']) {
        scene.kind = kind;
        expect(view(play).myParty.roster.length > 0, kind).toBe(kind !== 'finale');
    }
    scene.kind = 'story';
    expect(() => preparePartyChat(state, play.game, { ...input, visit: '0:another-scene' })).toThrow(/unavailable here/);
    expect(() => preparePartyChat(state, play.game, { ...input, person: 'guest' })).toThrow(/unavailable here/);
    expect(state.kamige.partyChat ?? []).toEqual([]);
});

test('a party line and a repeated request leave the same choices, roll and ending as the control', () => {
    const control = partyAtDecision();
    const play = partyAtDecision();
    reachDecision(control);
    reachDecision(play);
    const before = view(play).myParty;
    const person = 'martin';
    const input = { seq: play.state.seq, visit: before.visit, person, text: '  I brought my own lantern.  ', requestId: 'a-line' };
    const { entry } = preparePartyChat(play.state, play.game, input);
    play.state = play.step(play.state, [partyChatEvent(play.state, entry)]);
    const after = view(play).myParty;
    expect(after.roster.find(row => row.id === person).patience.now).toBe(before.roster.find(row => row.id === person).patience.now - 1);
    expect(after.log).toEqual([expect.objectContaining({ player: input.text, reply: 'I hear you.', person, status: 'quick' })]);
    expect(preparePartyChat(play.state, play.game, input).duplicate).toMatchObject({ requestId: input.requestId, number: 1 });
    expect(() => preparePartyChat(play.state, play.game, { ...input, requestId: 'stale' })).toThrow(/table moved on/);
    expect(play.state.choices).toEqual(control.state.choices);
    const checked = play.state.choices.offered.find(choice => Number.isInteger(choice.target));
    expect(checked).toBeDefined();
    const roll = current => choose(current.state, current.game, { seq: current.state.seq, choiceId: checked.id });
    expect(roll(play).events).toEqual(roll(control).events);
    const pick = (_cards, state) => nextCard(state, play.game.world, answers => answers[0]);
    playKamige(play, pick);
    playKamige(control, pick);
    expect(play.state.ending).toEqual(control.state.ending);
    expect(play.state.clocks).toEqual(control.state.clocks);
    expect(play.state.revealedFacts).toEqual(control.state.revealedFacts);
    expect(view(play).myParty.log).toHaveLength(1);
    expect(view(play).myParty.roster).toEqual([]);
});

const TRAVELLER = 'travelling-test-friend';

function withFriend(play) {
    const card = { id: TRAVELLER, name: 'Aubrey Reed', role: 'starter' };
    play.game.cast = { members: [card] };
    play.state.party = {
        ...play.state.party,
        active: [TRAVELLER],
        members: { [TRAVELLER]: { id: TRAVELLER, castId: TRAVELLER, name: card.name, loyalty: 5 } },
    };
    return play;
}

function chat(play) {
    const { visit, roster, log } = view(play).myParty;
    if (!roster.length || log.some(entry => entry.visit === visit)) return;
    const { entry } = preparePartyChat(play.state, play.game, {
        seq: play.state.seq, visit, person: TRAVELLER, text: 'I brought a spare lantern.', requestId: `party-${visit}`,
    });
    play.state = play.step(play.state, [partyChatEvent(play.state, entry)]);
}

function storyState(state, partyRecords = 0) {
    const copy = { ...state, kamige: { ...state.kamige } };
    delete copy.seq;
    delete copy.headHash;
    delete copy.kamige.partyChat;
    copy.eventCount -= partyRecords;
    return copy;
}

function sameStory(control, play) {
    const storyEvents = play.log.filter(entry => !entry.type.startsWith('party-chat.'));
    // Each chat is persisted as one event and its batch-end record.
    const partyRecords = 2 * (play.log.length - storyEvents.length);
    assert.deepEqual(storyState(play.state, partyRecords), storyState(control.state));
    assert.deepEqual(storyEvents, control.log);
    const storyView = run => {
        const result = { ...view(run) };
        delete result.myParty;
        return result;
    };
    assert.deepEqual(storyView(play), storyView(control));
}

function laterPrompts(play) {
    const messages = [];
    const { step, game } = play;
    play.step = (state, events) => {
        const told = events.find(entry => entry.type === 'turn.narrated');
        if (state.phase === 'narrating' && told) {
            const loaded = { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state, cast: game.cast };
            const context = turnContext(loaded, turnRuling(state), { text: told.data.narration });
            messages.push(narration.buildMessages(context).messages);
        }
        return step(state, events);
    };
    return messages;
}

for (const [story, endings] of Object.entries(ENDINGS)) {
    for (const [ending, { route, npc, prefer = [], avoid, carried }] of Object.entries(endings)) {
        test(`${story}: My party leaves ${ending} and its path unchanged`, () => {
            const world = worldOf(story);
            const [control, play] = [false, true].map(() => withFriend(start(story, { carried: structuredClone(carried ?? null) })));
            const controlPrompts = laterPrompts(control);
            const partyPrompts = laterPrompts(play);
            const pick = player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer });
            const choices = [];
            playKamige(control, (cards, state) => {
                choices.push(cards);
                return pick(cards, state);
            }, { solve: true });
            let index = 0;
            playKamige(play, (cards, state) => {
                chat(play);
                assert.deepEqual(play.state.choices.offered, state.choices.offered);
                assert.deepEqual(cards, choices[index++]);
                return pick(cards, play.state);
            }, { solve: true });
            assert.equal(index, choices.length);
            assert.equal(play.steps, control.steps);
            assert.equal(play.state.ending.id, ending);
            assert.ok(play.log.some(entry => entry.type === 'route.locked' && entry.data.route === route));
            assert.ok(view(play).myParty.log.length);
            assert.ok(controlPrompts.length);
            assert.deepEqual(partyPrompts, controlPrompts);
            const unlocks = current => world.sealed.kamige.routes.routes.map(entry => isUnlocked(entry, current.state.kamige));
            assert.deepEqual(unlocks(play), unlocks(control));
            sameStory(control, play);
        });
    }
}

for (const hasHeart of [false, true]) {
    test(`My party leaves free time ${hasHeart ? 'with' : 'without'} a heart event unchanged`, () => {
        const world = worldOf('kneading-you');
        const toby = 'tobias-toby-penhallow';
        const first = world.sealed.kamige.chart.scenes.find(scene => scene.kind === 'free-time');
        const offer = state => state.choices.offered.find(card => card.decision
            && first.decisions.find(decision => decision.id === card.decision.decision)?.options
                .some(option => option.id === card.decision.option && option.npc === toby));
        const [control, play] = [false, true].map(() => {
            const run = withFriend(start('kneading-you', { tierId: 'alley-cat' }));
            playKamige(run, player(world), {
                until: state => state.kamige.scene.id === first.id && state.phase === 'awaiting-choice' && Boolean(offer(state)),
            });
            Object.assign(run.state.kamige.bonds[toby], {
                stage: hasHeart ? 'familiar' : 'noticed', values: { heart: hasHeart ? 3 : 2, trust: 1 },
            });
            return run;
        });
        chat(play);
        assert.equal(view(play).myParty.log.length, 1);
        press(control, offer(control.state));
        press(play, offer(play.state));
        assert.equal(play.log.filter(entry => entry.type === 'heart.opened').length, hasHeart ? 1 : 0);
        sameStory(control, play);
    });
}

for (const decisive of [false, true]) {
    test(`My party does not change a ${decisive ? 'decisive' : 'pausing'} failed hearing`, () => {
        const [control, play] = [false, true].map(() => withFriend(hearingGame({
            decisive,
            edit(sealed, first) {
                const hearing = sealed.kamige.testimonies[0];
                const next = sealed.kamige.chart.scenes.find(scene => scene.id === 'c1s2a');
                delete first.testimony;
                next.testimony = hearing.id;
                hearing.scene = next.id;
                next.required = [];
                next.present = ['ada'];
                sealed.kamige.talks[next.id] = [];
                if (decisive) sealed.endings.push({
                    id: 'lamp-out', class: 'defeat', priority: 1, title: 'The Lamp Out',
                    when: { all: [{ route: 'ada' }] }, epilogueFacts: ['It is dark.'],
                });
            },
        })));
        chat(play);
        assert.equal(view(play).myParty.log.length, 1);
        for (const run of [control, play]) {
            toNextScene(run);
            open(run);
            if (decisive) run.state.kamige.route = 'ada';
        }
        assert.equal(view(play).myParty.roster.length, 0);
        const resolve = play.state.sheet.resolve.now;
        const fail = (run, n) => {
            const { events, outcome } = present(run.state, run.game, {
                requestId: `wrong-${n}`, statement: 's1', evidence: { item: 'spoon' },
            });
            run.state = run.step(run.state, events);
            return outcome.result;
        };
        const expected = ['no-match', 'no-match', 'no-match', 'no-match', decisive ? 'failed' : 'paused'];
        for (const run of [control, play]) assert.deepEqual(expected.map((_, n) => fail(run, n)), expected);
        if (decisive) assert.equal(play.state.ending.id, 'lamp-out');
        else assert.equal(play.state.sheet.resolve.now, resolve - 1);
        sameStory(control, play);
    });
}
