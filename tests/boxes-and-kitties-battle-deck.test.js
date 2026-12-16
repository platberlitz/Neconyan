import { describe, expect, it } from '@jest/globals';

import { powerUsable } from '../src/boxes-and-kitties/rules/battle-ai.js';
import { buildDeck, buildFreeBattleChoice, deckChoiceId, situationalIds } from '../src/boxes-and-kitties/rules/battle-deck.js';
import { standingFoes } from '../src/boxes-and-kitties/rules/battle-math.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { stockPowers } from '../src/boxes-and-kitties/rules/powers.js';
import { BATTLE_TIERS, MAX_SITUATIONAL_CARDS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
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

    it('shows an area power reaching every visible foe, on the plaque and when typed', () => {
        const { game, state } = battleGame({ tierId: 'feral' });
        const battle = clone(state.battle);
        const volley = { ...clone(stockPowers('high-fantasy').find(card => card.name === 'Dragonfire Volley')), id: 'volley' };
        battle.actors.pc.powers = [volley];
        battle.actors.pc.resource.cur = battle.actors.pc.resource.max;
        const foes = standingFoes(battle);
        foes[2].statuses.push({ id: 'hidden', rounds: 2, since: 1 });
        const card = deckFor(state, game, battle).find(choice => choice.card.powerId === 'volley');
        expect(card.card.areaIds).toEqual([foes[0].id, foes[1].id]);
        expect(card.text).toBe(`Dragonfire Volley on ${foes[0].name}, ${foes[1].name}`);
        expect(deckFor(state, game, battle).filter(choice => choice.card.powerId === 'volley')).toHaveLength(1);

        const typed = buildFreeBattleChoice({ battle, sheet: state.sheet, tierId: game.tierId, draft: { archetype: 'power', powerId: 'volley', targetId: foes[1].id } });
        expect(typed.card.areaIds).toEqual([foes[1].id, foes[0].id]);

        const single = clone(battle);
        single.actors.pc.powers = [{ ...volley, target: 'single' }];
        const plain = deckFor(state, game, single).find(choice => choice.card.powerId === 'volley');
        expect(plain.card.areaIds).toBeUndefined();
    });

    it('offers and takes a Health-only item only in a fight', () => {
        const { game, state } = battleGame();
        const sheet = clone(state.sheet);
        sheet.inventory = [{ key: 'dressing', name: 'Field dressing', consumable: 'heal-8', uses: 1, tags: ['consumable'] }];
        for (const frame of ['fight', 'chase', 'showdown']) {
            const battle = clone(state.battle);
            battle.frame = frame;
            const offered = types(deckFor(state, game, battle, sheet)).includes('item');
            const typed = buildFreeBattleChoice({ battle, sheet, tierId: game.tierId, draft: { archetype: 'item', itemKey: 'dressing' } });
            expect([frame, offered, typed.card.type === 'item']).toEqual([frame, frame === 'fight', frame === 'fight']);
        }
    });

    it('builds the same retreat target for the plaque and a typed retreat on every tier', () => {
        for (const tierId of ['housecat', 'alley-cat', 'feral', 'ironcat']) {
            const { game, state } = battleGame({ tierId });
            for (const leftBehind of [[], ['tam']]) {
                const battle = clone(state.battle);
                battle.leftBehind = leftBehind;
                const plaque = deckFor(state, game, battle).find(choice => choice.card.type === 'retreat');
                const typed = buildFreeBattleChoice({ battle, sheet: state.sheet, tierId, draft: { archetype: 'retreat', skill: plaque.card.skill } });
                const mod = BATTLE_TIERS[tierId].retreatMod;
                const expected = [...(mod ? [{ source: 'tier:retreat', value: mod }] : []), ...(leftBehind.length ? [{ source: 'left-behind', value: -10 }] : [])];
                expect([tierId, leftBehind.length, plaque.card.extra]).toEqual([tierId, leftBehind.length, expected]);
                expect([tierId, leftBehind.length, typed.card.extra ?? []]).toEqual([tierId, leftBehind.length, expected]);
                expect([tierId, leftBehind.length, typed.target]).toEqual([tierId, leftBehind.length, plaque.target]);
                const penalised = buildFreeBattleChoice({ battle, sheet: state.sheet, tierId, draft: { archetype: 'retreat', skill: plaque.card.skill }, calloutPenalty: -5 });
                expect(penalised.card.extra.filter(entry => entry.source === 'callout-penalty')).toHaveLength(1);
            }
        }
    });
});
