import { describe, expect, it } from '@jest/globals';

import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { actJoinEvents, recruitEvents, rewardAllyEvents, starterMembers } from '../src/boxes-and-kitties/rules/recruits.js';
import { checkWorld } from '../src/boxes-and-kitties/worldgen/checks.js';
import { commit, newGame } from './boxes-and-kitties-play-harness.js';

const ADA_CHOICE = { id: 'h-ada', npc: 'ada', reward: ['ally'], skill: 'persuade' };

function withWorld(edit) {
    const world = clone(LANTERN_BELOW_WORLD);
    edit(world.sealed);
    return world;
}

function trusted(state) {
    return { ...state, flags: { ...state.flags, ada_trusts_you: true } };
}

describe('Boxes & Kitties recruits', () => {
    it('recruits Ada when winning her over succeeds and her sealed predicate holds', () => {
        const { game, state } = newGame({ party: {} });
        const events = recruitEvents(trusted(state), game, { choice: ADA_CHOICE, outcome: OUTCOMES.SUCCESS });
        expect(events).toHaveLength(1);
        expect(events[0].type).toBe('ally.joined');
        expect(events[0].data.from).toBe('recruit');
        expect(events[0].data.member).toMatchObject({ id: 'ada', npcId: 'ada', name: 'Ada Marsh', role: 'support' });
        expect(events[0].data.member.powers).toHaveLength(2);

        const after = commit(trusted(state), events, game);
        expect(after.party.members.ada.status).toBe('active');
        expect(recruitEvents(after, game, { choice: ADA_CHOICE, outcome: OUTCOMES.SUCCESS })).toEqual([]);
    });

    it('never recruits on a failure, without the predicate, from the dead or without the ally reward', () => {
        const { game, state } = newGame({ party: {} });
        expect(recruitEvents(trusted(state), game, { choice: ADA_CHOICE, outcome: OUTCOMES.FAILURE })).toEqual([]);
        expect(recruitEvents(state, game, { choice: ADA_CHOICE, outcome: OUTCOMES.SUCCESS })).toEqual([]);
        const dead = trusted(state);
        dead.npcs = { ...dead.npcs, ada: { ...dead.npcs.ada, alive: false } };
        expect(recruitEvents(dead, game, { choice: ADA_CHOICE, outcome: OUTCOMES.SUCCESS })).toEqual([]);
        expect(recruitEvents(trusted(state), game, { choice: { ...ADA_CHOICE, reward: ['clue'] }, outcome: OUTCOMES.SUCCESS })).toEqual([]);
        const fallen = trusted(state);
        fallen.party = { ...fallen.party, fallen: [{ id: 'ada', name: 'Ada Marsh' }] };
        expect(recruitEvents(fallen, game, { choice: ADA_CHOICE, outcome: OUTCOMES.SUCCESS })).toEqual([]);
    });

    it('starts starters beside the player and walks late allies in at their act', () => {
        const world = withWorld(sealed => {
            sealed.cast.find(entry => entry.id === 'martin').starter = true;
            sealed.allies.push({ id: 'nell', name: 'Nell Quay', role: 'vanguard', joinsAct: 2, loyalty: 6, about: 'A net-mender.' });
        });
        expect(starterMembers(world, { tierId: 'alley-cat' }).map(member => member.id)).toEqual(['martin', 'tam']);
        expect(checkWorld(world, { minCast: 1 }).errors).toEqual([]);

        const { game, state } = newGame({ world, party: {} });
        expect(state.party.active).toEqual(['martin', 'tam']);
        expect(actJoinEvents(state, game, 1)).toEqual([]);
        const arrivals = actJoinEvents(state, game, 2);
        expect(arrivals.map(entry => entry.data.member.id)).toEqual(['nell']);
        expect(arrivals[0].data.from).toBe('act');
        const after = commit(state, arrivals, game);
        expect(after.party.active).toEqual(['martin', 'tam', 'nell']);
        expect(actJoinEvents(after, game, 2)).toEqual([]);
    });

    it('leaves an encounter ally behind only after a victory', () => {
        const world = withWorld(sealed => {
            sealed.allies.push({ id: 'nell', name: 'Nell Quay', role: 'vanguard', joinsAct: 3, loyalty: 6, about: 'A net-mender.' });
            sealed.encounters[0].rewards.ally = 'nell';
        });
        expect(checkWorld(world, { minCast: 1 }).errors).toEqual([]);
        const { game, state } = newGame({ world, party: {} });
        const rewards = world.sealed.encounters[0].rewards;
        expect(rewardAllyEvents(state, game, { rewards, result: 'escaped' })).toEqual([]);
        const joins = rewardAllyEvents(state, game, { rewards, result: 'victory' });
        expect(joins.map(entry => [entry.data.member.id, entry.data.from])).toEqual([['nell', 'encounter']]);
    });

    it('checks recruit terms, starters and encounter allies in a sealed world', () => {
        const world = withWorld(sealed => {
            for (const entry of sealed.cast.slice(0, 3)) entry.starter = true;
            sealed.cast[0].recruitable = { role: 'wizard', when: { flag: 'Bad Flag' } };
            sealed.encounters[0].rewards.ally = 'nobody';
        });
        const { errors } = checkWorld(world);
        expect(errors).toEqual(expect.arrayContaining([
            'cast:starters',
            'cast.ada:recruit-role',
            'cast.ada.recruit:flag',
            `encounter.${world.sealed.encounters[0].id}:ally`,
        ]));
    });
});
