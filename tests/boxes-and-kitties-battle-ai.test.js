import { describe, expect, it } from '@jest/globals';

import { legalMoves, pickMove, scoreMove } from '../src/boxes-and-kitties/rules/battle-ai.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { AI_WEIGHTS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { newGame, startBattle } from './boxes-and-kitties-play-harness.js';

function battleOf({ tierId = 'alley-cat', encounterId = 'quay-wreckers', companion = 'beau', seedText = 'ai' } = {}) {
    const { game, state } = newGame({ tierId, seedText, party: { companion } });
    const started = startBattle({ game, state }, encounterId);
    const ctx = { tierId, seed: game.seed, campaignId: game.campaignId, turn: started.turn };
    return { battle: clone(started.battle), ctx };
}

const typesOf = moves => new Set(moves.map(move => move.type));

describe('Boxes & Kitties battle AI', () => {
    it('lists strikes, powers, guard and intercepts for a standing member, and nothing for foes or the player', () => {
        const { battle } = battleOf();
        const moves = legalMoves(battle, battle.actors.beau);
        expect([...typesOf(moves)]).toEqual(expect.arrayContaining(['strike', 'power', 'guard', 'intercept']));
        expect(moves.filter(move => move.type === 'intercept').map(move => move.targetId).sort()).toEqual(['pc', 'tam']);
        expect(legalMoves(battle, battle.actors.pc)).toEqual([]);
        expect(legalMoves(battle, battle.actors['e-wrecker-captain-1'])).toEqual([]);
    });

    it('never moves for a member who is down', () => {
        const { battle } = battleOf();
        battle.actors.tam.downed = { round: 1, dying: 0 };
        expect(legalMoves(battle, battle.actors.tam)).toEqual([]);
    });

    it('an aggressive member never guards itself', () => {
        const { battle } = battleOf();
        battle.actors.beau.stance = 'aggressive';
        expect(typesOf(legalMoves(battle, battle.actors.beau)).has('guard')).toBe(false);
    });

    it('a member at loyalty 2 or below will not intercept for the player', () => {
        const { battle } = battleOf();
        battle.actors.beau.loyalty = 2;
        const targets = legalMoves(battle, battle.actors.beau).filter(move => move.type === 'intercept').map(move => move.targetId);
        expect(targets).toEqual(['tam']);
    });

    it('offers and favours stabilising a dying ally', () => {
        const { battle, ctx } = battleOf({ tierId: 'feral' });
        battle.actors.tam.hp = 0;
        battle.actors.tam.downed = { round: 1, dying: 2 };
        const moves = legalMoves(battle, battle.actors.beau);
        expect(moves).toContainEqual({ type: 'stabilise', targetId: 'tam' });
        const pick = pickMove(battle, battle.actors.beau, ctx);
        expect(pick.move).toEqual({ type: 'stabilise', targetId: 'tam' });
    });

    it('studies a foe whose weakness is still hidden, and stops once it is revealed', () => {
        const { battle } = battleOf();
        const captain = 'e-wrecker-captain-1';
        expect(legalMoves(battle, battle.actors.beau)).toContainEqual({ type: 'study', targetId: captain });
        battle.revealed[captain] = [...battle.actors[captain].weak];
        expect(legalMoves(battle, battle.actors.beau)).not.toContainEqual({ type: 'study', targetId: captain });
    });

    it('a protective stance values an intercept above an aggressive one', () => {
        const { battle, ctx } = battleOf();
        battle.actors.tam.hp = 3;
        for (const intent of Object.values(battle.intents)) {
            intent.targetId = 'tam';
            intent.band = 'heavy';
        }
        const move = { type: 'intercept', targetId: 'tam' };
        const protective = { ...battle.actors.beau, stance: 'protective' };
        const aggressive = { ...battle.actors.beau, stance: 'aggressive' };
        expect(scoreMove(battle, protective, move, ctx.tierId)).toBeGreaterThan(scoreMove(battle, aggressive, move, ctx.tierId));
    });

    it('picks deterministically and keeps at most the top three', () => {
        const { battle, ctx } = battleOf();
        const first = pickMove(battle, battle.actors.tam, ctx);
        const again = pickMove(clone(battle), clone(battle.actors.tam), ctx);
        expect(again).toEqual(first);
        expect(first.top.length).toBeLessThanOrEqual(AI_WEIGHTS.keepTop);
        expect(first.score).toBe(first.top[0].score);
    });

    it('falls back to guarding when it has no legal move', () => {
        const { battle, ctx } = battleOf();
        for (const actor of Object.values(battle.actors)) if (actor.side === 'foe') actor.out = 'fled';
        battle.actors.beau.stance = 'aggressive';
        battle.actors.beau.powers = [];
        battle.actors.pc.out = 'defeated';
        battle.actors.tam.out = 'broke';
        expect(pickMove(battle, battle.actors.beau, ctx).move).toEqual({ type: 'guard', targetId: 'beau' });
    });
});
