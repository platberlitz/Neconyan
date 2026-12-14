import { describe, expect, it } from '@jest/globals';

import { powerUsable } from '../src/boxes-and-kitties/rules/battle-ai.js';
import { buildDeck, deckChoiceId, situationalIds } from '../src/boxes-and-kitties/rules/battle-deck.js';
import { standingFoes } from '../src/boxes-and-kitties/rules/battle-math.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { MAX_SITUATIONAL_CARDS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { newGame, run, startBattle } from './boxes-and-kitties-play-harness.js';

function battleGame({ tierId = 'alley-cat', encounterId = 'quay-wreckers', seedText = 'deck', companion = 'beau' } = {}) {
    const { game, state } = newGame({ tierId, seedText, party: { companion } });
    return { game, state: startBattle({ game, state }, encounterId) };
}

function deckFor(state, game, battle = state.battle, sheet = state.sheet, set = 0) {
    return buildDeck(battle, {
        sheet,
        tierId: game.tierId,
        ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn, set },
    });
}

const types = choices => choices.map(choice => choice.card.type);

describe('Boxes & Kitties battle deck', () => {
    it('opens a battle with a code-built deck of battle cards', () => {
        const { state } = battleGame();
        expect(state.mode).toBe('battle');
        expect(state.phase).toBe('awaiting-choice');
        const offered = state.choices.offered;
        offered.forEach((choice, index) => {
            expect(choice.id).toBe(deckChoiceId(state.turn, 1, 0, index));
            expect(choice.kind).toBe('battle');
            expect(typeof choice.text).toBe('string');
        });
        expect(types(offered)).toEqual(expect.arrayContaining(['strike', 'power', 'defend', 'coordinate', 'retreat']));
        expect(types(offered).filter(type => type === 'situational').length).toBeLessThanOrEqual(MAX_SITUATIONAL_CARDS);
        expect(offered[0].card.type).toBe('strike');
    });

    it('builds the same deck from the same battle every time', () => {
        const { game, state } = battleGame();
        expect(deckFor(state, game)).toEqual(deckFor(state, game));
        expect(deckFor(state, game)).toEqual(state.choices.offered);
    });

    it('offers every usable power and skips powers on cooldown or past the resource pool', () => {
        const { game, state } = battleGame();
        const pc = state.battle.actors.pc;
        const powers = pc.powers;
        const primaryPowers = choices => choices.filter(choice => choice.card.type === 'power' && choice.card.default !== false);
        const powerCards = primaryPowers(deckFor(state, game));
        const usable = powers.filter(power => powerUsable(pc, power, state.battle.frame)).map(power => power.id);
        expect(powerCards.map(choice => choice.card.powerId)).toEqual(usable);
        expect(usable.length).toBeGreaterThan(0);

        const close = clone(state.battle);
        close.actors.pc.position = 'close';
        expect(primaryPowers(deckFor(state, game, close)).map(choice => choice.card.powerId))
            .toEqual(powers.map(power => power.id));

        const battle = clone(state.battle);
        for (const power of powers) battle.actors.pc.cooldowns[power.id] = 2;
        battle.actors.pc.resource.cur = 0;
        expect(deckFor(state, game, battle).some(choice => choice.card.type === 'power')).toBe(false);
    });

    it('appends legal alternate-target variants after primary choices without changing default order or IDs', () => {
        const { game, state } = battleGame();
        const offered = deckFor(state, game);
        const strike = offered[0];
        expect(strike.card.type).toBe('strike');
        expect(strike.card.default).toBe(true);
        expect(strike.card.groupId).toBe(strike.id);

        const strikeGroup = offered.filter(choice => choice.card.groupId === strike.id);
        const foes = standingFoes(state.battle);
        expect(foes.length).toBeGreaterThan(1);
        expect(strikeGroup).toHaveLength(foes.length);
        expect(new Set(strikeGroup.map(choice => choice.card.targetId))).toEqual(new Set(foes.map(actor => actor.id)));
        expect(strikeGroup.slice(1).every(choice => choice.card.default === false)).toBe(true);
        expect(strikeGroup.slice(1).every(choice => typeof choice.chance === 'number')).toBe(true);

        const showdown = clone(state.battle);
        showdown.frame = 'showdown';
        const showdownDefend = deckFor(state, game, showdown).find(choice => choice.card.type === 'defend');
        expect(showdownDefend.text).toContain('Alibi');

        const chase = clone(state.battle);
        chase.frame = 'chase';
        const chaseMove = deckFor(state, game, chase).find(choice => choice.card.type === 'reposition');
        expect(chaseMove.text).toContain('shortcut');
    });

    it('applies the tier retreat modifier and drops retreat when the way out is shut', () => {
        const alley = battleGame();
        const retreat = alley.state.choices.offered.find(choice => choice.card.type === 'retreat');
        expect(retreat.card.extra).toEqual([{ source: 'tier:retreat', value: 10 }]);

        const iron = battleGame({ tierId: 'ironcat' });
        const hard = iron.state.choices.offered.find(choice => choice.card.type === 'retreat');
        expect(hard.card.extra).toEqual([{ source: 'tier:retreat', value: -10 }]);

        const shut = clone(alley.state.battle);
        shut.escape = null;
        expect(types(deckFor(alley.state, alley.game, shut))).not.toContain('retreat');

        const cornered = clone(alley.state.battle);
        cornered.actors.pc.statuses.push({ id: 'cornered', rounds: 3, since: 1 });
        expect(types(deckFor(alley.state, alley.game, cornered))).not.toContain('retreat');
    });

    it('offers Yield only near the end, with a capture branch, below Ironcat', () => {
        const { game, state } = battleGame();
        expect(types(state.choices.offered)).not.toContain('yield');
        const low = clone(state.battle);
        low.actors.pc.hp = Math.floor(low.actors.pc.hpMax / 4);
        const yieldCard = deckFor(state, game, low).find(choice => choice.card.type === 'yield');
        expect(yieldCard.card.noCheck).toBe(true);
        expect(yieldCard.chance).toBe(100);

        const noBranch = clone(low);
        noBranch.captureBranch = null;
        expect(types(deckFor(state, game, noBranch))).not.toContain('yield');

        const iron = battleGame({ tierId: 'ironcat' });
        const ironLow = clone(iron.state.battle);
        ironLow.actors.pc.hp = 1;
        expect(types(deckFor(iron.state, iron.game, ironLow))).not.toContain('yield');
    });

    it('offers Accept surrender once a leader has offered to yield', () => {
        const { game, state } = battleGame();
        const offered = clone(state.battle);
        offered.yieldOffered = true;
        const surrender = deckFor(state, game, offered).find(choice => choice.card.type === 'surrender');
        expect(surrender.card.noCheck).toBe(true);
    });

    it('turns a usable pack item into a card that needs no roll', () => {
        const { game, state } = battleGame();
        const sheet = clone(state.sheet);
        sheet.inventory.push({ key: 'tonic-1', id: 'salt-tonic', name: 'Salt tonic', tags: ['consumable'], uses: 1, consumable: 'heal-8' });
        const item = deckFor(state, game, state.battle, sheet).find(choice => choice.card.type === 'item');
        expect(item.card.itemKey).toBe('tonic-1');
        expect(item.card.noCheck).toBe(true);
    });

    it('offers a combo only when a member set one up last round', () => {
        const { game, state } = battleGame();
        expect(types(state.choices.offered)).not.toContain('combo');
        const battle = clone(state.battle);
        battle.round = 2;
        const foe = battle.actors['e-wrecker-captain-1'];
        foe.statuses.push({ id: 'exposed', rounds: 2, since: 1 });
        foe.guard = 0;
        battle.setups = [{ status: 'exposed', by: 'beau', on: foe.id, round: 1 }];
        const combo = deckFor(state, game, battle).find(choice => choice.card.type === 'combo');
        expect(combo.card).toMatchObject({ setup: 'exposed', memberId: 'beau', targetId: foe.id });
    });

    it('rerolls burn the two situational cards and draw others, leaving the foes alone', () => {
        const { game, state } = battleGame();
        const before = situationalIds(state.choices.offered);
        expect(before.length).toBe(2);
        const spent = run(state, game, tm.reroll, { seq: state.seq });
        expect(spent.state.phase).toBe('rerolling');
        const rerolled = run(spent.state, game, tm.rerollJob);
        const after = rerolled.state;
        expect(after.choices.set).toBe(1);
        expect(after.battle.deck.situationalBurned).toEqual(before);
        const drawn = situationalIds(after.choices.offered);
        drawn.forEach(id => expect(before).not.toContain(id));
        expect(after.battle.intents).toEqual(state.battle.intents);
        expect(after.choices.offered[0].id).toBe(deckChoiceId(state.turn, 1, 1, 0));
    });

    it('allows no rerolls in an Ironcat battle', () => {
        const { game, state } = battleGame({ tierId: 'ironcat' });
        expect(() => tm.reroll(state, game, { seq: state.seq })).toThrow(expect.objectContaining({ code: 'reroll_unavailable' }));
    });
});
