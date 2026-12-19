import { describe, expect, it } from '@jest/globals';

import { HOUSE_GMS } from '../src/boxes-and-kitties/content/gm-packs.js';
import { avatarHealthFor, createAvatar } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { ROLES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { commit, newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

// The Game Master in the story is one person with one Health pool: the same
// number beside you, at camp and in battle, and a death outside battle keeps
// them off every later battle roster.

function storyGame(gmId, { tierId = 'housecat', seedText = 'gm-health' } = {}) {
    const setup = newGame({ tierId, seedText: `${seedText}|${gmId}`, archetype: 'bruiser', party: { companion: gmId } });
    const state = commit(setup.state, [{ type: 'avatar.joined', turn: 0, data: { avatar: createAvatar(HOUSE_GMS[gmId], { tierId }) } }], setup.game);
    return { game: setup.game, state };
}

function view(state, game, gmId) {
    const campaign = { id: 'c', title: 't', createdAt: game.at, frozen: { gm: { id: gmId, kind: 'bundled', displayName: HOUSE_GMS[gmId].displayName } } };
    return publicCampaign(campaign, game.world, state, null, null).state;
}

function harm(state, game, now, alive = now > 0) {
    return commit(state, [{ type: 'avatar.harmed', turn: state.turn, data: { turn: state.turn, amount: state.avatar.health.now - now, now, alive } }], game);
}

describe('one Health pool for the Game Master in the story', () => {
    it('matches the battle role: Bella 14, Beau 22, a custom Game Master their role base', () => {
        expect(avatarHealthFor(HOUSE_GMS.bella)).toBe(ROLES.controller.hp);
        expect(avatarHealthFor(HOUSE_GMS.beau)).toBe(ROLES.vanguard.hp);
        expect(ROLES.controller.hp).toBe(14);
        expect(ROLES.vanguard.hp).toBe(22);
        const custom = createAvatar({ id: 'custom-mo', displayName: 'Mo', avatarNpc: { role: 'support' } }, { tierId: 'housecat' });
        expect(custom.health).toEqual({ now: ROLES.support.hp, max: ROLES.support.hp });
        expect(createAvatar({ id: 'custom-plain', displayName: 'Plain' }, { tierId: 'housecat' }).health.max).toBe(ROLES.support.hp);
    });

    for (const gmId of ['bella', 'beau']) {
        it(`shows ${gmId} with the same Health beside you, at camp and in battle`, () => {
            const { state, game } = storyGame(gmId);
            const max = avatarHealthFor(HOUSE_GMS[gmId]);
            let shown = view(state, game, gmId);
            const member = [...shown.party.active, ...shown.party.reserve].find(entry => entry.gm === gmId);
            expect(shown.avatar.health).toEqual({ now: max, max });
            expect({ now: member.hp, max: member.hpMax }).toEqual({ now: max, max });

            const hurt = harm(state, game, max - 5);
            shown = view(hurt, game, gmId);
            const camp = [...shown.party.active, ...shown.party.reserve].find(entry => entry.gm === gmId);
            expect(shown.avatar.health).toEqual({ now: max - 5, max });
            expect({ now: camp.hp, max: camp.hpMax }).toEqual({ now: max - 5, max });

            const fighting = startBattle({ game, state: hurt }, 'quay-wreckers');
            const actor = fighting.battle.actors[camp.id];
            expect({ now: actor.hp, max: actor.hpMax }).toEqual({ now: max - 5, max });
            expect(fighting.avatar.health).toEqual({ now: max - 5, max });

            let checked = 0;
            const { state: after } = playBattle({ game, state: fighting }, {
                onRound: (result, next) => {
                    const live = next.battle?.actors?.[camp.id];
                    if (!live || !next.avatar.alive) return;
                    expect(next.avatar.health).toEqual({ now: live.hp, max: live.hpMax });
                    checked += 1;
                },
            });
            expect(checked).toBeGreaterThan(0);
            const settled = view(after, game, gmId);
            const line = [...settled.party.active, ...settled.party.reserve].find(entry => entry.gm === gmId) ?? null;
            const fell = after.party.fallen.some(entry => entry.id === camp.id);
            expect(after.avatar.alive).toBe(!fell);
            expect(fell || (after.avatar.health.now >= 1 && after.avatar.health.max === max)).toBe(true);
            expect(line && { now: line.hp, max: line.hpMax }).toEqual(fell ? null : settled.avatar.health);
        });
    }

    it('refills at the rest between acts and grows with the act', () => {
        const { state, game } = storyGame('bella');
        const hurt = harm(state, game, 3);
        const rested = commit(hurt, [{ type: 'advance.chosen', turn: hurt.turn, data: { act: 1, nextAct: 2, advanceId: 'hardy', rest: 2 } }], game);
        const max = Math.round(ROLES.controller.hp * 1.25);
        expect(rested.avatar.health).toEqual({ now: max, max });
        const member = view(rested, game, 'bella').party.active.find(entry => entry.gm === 'bella');
        expect({ now: member.hp, max: member.hpMax }).toEqual({ now: max, max });
    });
});

describe('a Game Master who dies outside battle', () => {
    it('leaves the roster for good and is remembered among the fallen', () => {
        const { state, game } = storyGame('bella');
        const memberId = Object.values(state.party.members).find(member => member.gm === 'bella').id;
        const dead = harm(state, game, 0, false);
        expect(dead.avatar).toMatchObject({ alive: false, health: { now: 0 } });
        expect(dead.party.active).not.toContain(memberId);
        expect(dead.party.reserve).not.toContain(memberId);
        expect(dead.party.fallen.filter(entry => entry.id === memberId)).toHaveLength(1);

        const fighting = startBattle({ game, state: dead }, 'quay-wreckers');
        const fighters = Object.values(fighting.battle.actors).filter(actor => actor.side === 'party');
        expect(fighters.map(actor => actor.id)).not.toContain(memberId);
        expect(fighters.every(actor => actor.kind === 'pc' || actor.name !== 'Bella')).toBe(true);

        const shown = view(fighting, game, 'bella');
        expect(shown.party.active.map(entry => entry.id)).not.toContain(memberId);
        expect(shown.party.fallen.map(entry => entry.name)).toContain('Bella');
        expect(shown.battle.actors.map(actor => actor.id)).not.toContain(memberId);
    });

    it('stays out even if the stored party still lists them', () => {
        const { state, game } = storyGame('bella');
        const memberId = Object.values(state.party.members).find(member => member.gm === 'bella').id;
        const dead = harm(state, game, 0, false);
        const forged = { ...dead, party: { ...dead.party, active: [...dead.party.active, memberId], members: { ...dead.party.members, [memberId]: { ...state.party.members[memberId], status: 'active' } } } };
        const fighting = startBattle({ game, state: forged }, 'quay-wreckers');
        expect(Object.keys(fighting.battle.actors)).not.toContain(memberId);
    });
});
