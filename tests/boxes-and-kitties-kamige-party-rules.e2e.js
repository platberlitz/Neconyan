import { expect, test } from '@playwright/test';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { partyChatEvent, preparePartyChat } from '../src/boxes-and-kitties/rules/party-chat.js';
import { choose } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { newKamige, nextCard, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';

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
