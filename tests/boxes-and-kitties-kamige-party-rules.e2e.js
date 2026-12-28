import { expect, test } from '@playwright/test';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { newKamige, press } from './boxes-and-kitties-kamige-fixture.js';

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

test('offers the exact eligible active and reserve starters without adding scene actions', () => {
    const play = partyAtDecision();
    const view = () => publicKamige(play.state, play.game.world, { cast: play.game.cast });
    expect.soft(view().myParty?.roster ?? []).toEqual([]);
    press(play, offeredTalks(play.state, play.game).find(choice => choice.npc === 'ada'));
    expect.soft(view().myParty?.roster ?? []).toEqual([]);
    press(play, play.state.choices.offered.find(choice => choice.line?.topic === 'line-c1s1-must'));
    press(play, play.state.choices.offered.at(-1));
    expect(play.state.choices.offered.some(choice => choice.kind === 'decision')).toBe(true);
    expect(view().myParty?.roster.map(({ id, reserve }) => ({ id, reserve }))).toEqual([
        { id: 'ada', reserve: false },
        { id: 'same-name', reserve: false },
        { id: 'martin', reserve: true },
    ]);
    expect(view().scene.present).toEqual(['ada']);
    expect(offeredTalks(play.state, play.game).some(choice => choice.npc === 'martin')).toBe(false);
});
