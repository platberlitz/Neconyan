import { describe, expect, it } from '@jest/globals';
import {
    attributeValue,
    bestItemModifier,
    buildCharacter,
    CharacterError,
    computeTarget,
    itemBonusValue,
    maxHealthFor,
    maxResolveFor,
    skillRating,
    validatePointBuy,
} from '../src/boxes-and-kitties/rules/character.js';
import {
    bkOutcome,
    formatRuling,
    isSuccessOutcome,
    OUTCOMES,
    outcomeKey,
    successChance,
} from '../src/boxes-and-kitties/rules/outcome.js';
import {
    applyEffect,
    applyEffects,
    consumedStatusEffects,
    drawCalamity,
    EffectError,
    isOverBudget,
    resolveEffects,
    scarGroupFor,
    turnTickEffects,
} from '../src/boxes-and-kitties/rules/effects.js';
import { harmAmount } from '../src/boxes-and-kitties/rules/stakes.js';
import { MAX_REROLLS_PER_TURN, RULES_VERSION } from '../src/boxes-and-kitties/rules/constants.js';
import { ARCHETYPES, ATTRIBUTES, LENGTHS, SKILLS, TIER_ORDER, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { CAMPAIGN_ID, makeState, makeWorld, SEED } from './boxes-and-kitties-fixtures.js';

const WORKED_EXAMPLE = {
    name: 'Mouse',
    attributes: { strength: 4, perception: 6, endurance: 5, presence: 4, intelligence: 5, agility: 6, luck: 5 },
    training: { stealth: 15, notice: 25, athletics: 20 },
};

function ctxFor(state, extra = {}) {
    return { seed: SEED, campaignId: CAMPAIGN_ID, turn: state.turn, world: makeWorld(), tierId: 'alley-cat', ...extra };
}

describe('Boxes & Kitties character rules', () => {
    it('ships eight archetypes that fit the point-buy budget', () => {
        expect(Object.keys(ARCHETYPES)).toHaveLength(8);
        for (const [id, archetype] of Object.entries(ARCHETYPES)) {
            const attributes = Object.fromEntries(ATTRIBUTES.map((name, index) => [name, archetype.attributes[index]]));
            expect(() => validatePointBuy(attributes, archetype.training)).not.toThrow();
            expect(buildCharacter({ name: 'Cat', archetype: id }, 'alley-cat').archetype).toBe(id);
        }
    });

    it('derives vitals from Endurance and Presence, and supplies and Second Winds from the tier', () => {
        expect(maxHealthFor(1)).toBe(24);
        expect(maxHealthFor(10)).toBe(60);
        expect(maxResolveFor(1)).toBe(11);
        expect(maxResolveFor(10)).toBe(20);
        const sheet = buildCharacter({ name: '  Pip   the   Brave ', archetype: 'scout' }, 'housecat');
        expect(sheet.name).toBe('Pip the Brave');
        expect(sheet.health).toEqual({ now: 40, max: 40 });
        expect(sheet.resolve).toEqual({ now: 13, max: 13 });
        expect(sheet.supplies).toBe(6);
        expect(sheet.secondWinds).toBe(2);
        expect(Object.keys(sheet.skills).sort()).toEqual(Object.keys(SKILLS).sort());
        expect(buildCharacter({ name: 'Pip', archetype: 'scout' }, 'ironcat').secondWinds).toBe(0);
    });

    it('refuses point buys that break the budget or caps', () => {
        const attributes = { ...WORKED_EXAMPLE.attributes };
        expect(() => validatePointBuy(attributes, WORKED_EXAMPLE.training)).not.toThrow();
        expect(() => validatePointBuy({ ...attributes, strength: 9, luck: 0 }, WORKED_EXAMPLE.training)).toThrow(CharacterError);
        expect(() => validatePointBuy({ ...attributes, strength: 5 }, WORKED_EXAMPLE.training)).toThrow(CharacterError);
        expect(() => validatePointBuy({ ...attributes, charm: 3 }, WORKED_EXAMPLE.training)).toThrow(CharacterError);
        expect(() => validatePointBuy(attributes, { stealth: 26, notice: 20, athletics: 14 })).toThrow(CharacterError);
        expect(() => validatePointBuy(attributes, { stealth: 15, notice: 25 })).toThrow(CharacterError);
        expect(() => validatePointBuy(attributes, { stealth: 15, notice: 25, cooking: 20 })).toThrow(CharacterError);
        expect(() => buildCharacter({ name: '', archetype: 'scout' }, 'alley-cat')).toThrow(CharacterError);
        expect(() => buildCharacter({ name: 'x'.repeat(41), archetype: 'scout' }, 'alley-cat')).toThrow(CharacterError);
        expect(() => buildCharacter({ name: 'Pip', archetype: 'wizard' }, 'alley-cat')).toThrow(CharacterError);
        expect(() => buildCharacter({ name: 'Pip', archetype: 'scout' }, 'lion')).toThrow(CharacterError);
    });

    it('rates skills from attribute times four plus training, capped at 80, and scars cost five', () => {
        const sheet = buildCharacter(WORKED_EXAMPLE, 'alley-cat');
        expect(skillRating(sheet, 'stealth')).toBe(39);
        expect(skillRating(sheet, 'fate')).toBe(40);
        sheet.attributes.strength = 3;
        sheet.attributes.presence = 7;
        expect(attributeValue(sheet, 'intimidate')).toBe(7);
        sheet.attributes.agility = 10;
        sheet.skills.stealth = 40;
        expect(skillRating(sheet, 'stealth')).toBe(80);
        sheet.skills.stealth = 99;
        expect(skillRating(sheet, 'stealth')).toBe(80);
        sheet.skills.stealth = 15;
        sheet.scars.push({ group: 'utility' }, { group: 'combat' });
        expect(skillRating(sheet, 'stealth')).toBe(50);
        expect(skillRating(sheet, 'persuade')).toBe(28);
    });

    it('matches the worked target example in the rules', () => {
        const sheet = buildCharacter(WORKED_EXAMPLE, 'alley-cat');
        expect(computeTarget({ sheet, skill: 'stealth', band: 'standard', tierId: 'alley-cat' }).target).toBe(41);
        sheet.statuses.push({ id: 'wounded', since: 1 });
        const wounded = computeTarget({ sheet, skill: 'stealth', band: 'hard', tierId: 'alley-cat' });
        expect(wounded.target).toBe(16);
        expect(wounded.rating).toBe(39);
        expect(wounded.modifiers).toEqual([
            { source: 'band:hard', value: -15 },
            { source: 'tier:alley-cat', value: 2 },
            { source: 'status:wounded', value: -10 },
        ]);
        expect(computeTarget({ sheet, skill: 'stealth', band: 'hard', tierId: 'ironcat' }).target).toBe(8);
        expect(computeTarget({ sheet, skill: 'stealth', band: 'desperate', tierId: 'ironcat' }).target).toBe(5);
        expect(computeTarget({ sheet, skill: 'notice', band: 'easy', tierId: 'housecat' }).target).toBe(82);
        sheet.skills.notice = 40;
        expect(computeTarget({ sheet, skill: 'notice', band: 'trivial', tierId: 'housecat' }).target).toBe(95);
    });

    it('clamps situational modifiers to plus or minus 20 and uses only the best item', () => {
        const sheet = buildCharacter(WORKED_EXAMPLE, 'alley-cat');
        sheet.inventory.push(
            { key: 'a', name: 'Rope', bonus: { skill: 'athletics', value: 10 } },
            { key: 'b', name: 'Hook', bonus: { skill: 'athletics', value: 15 } },
            { key: 'c', name: 'Cracked hook', bonus: { skill: 'athletics', value: 15 }, damaged: true },
        );
        expect(itemBonusValue(sheet.inventory[2])).toBe(7);
        expect(bestItemModifier(sheet, 'athletics')).toEqual({ source: 'item:b', value: 15 });
        expect(bestItemModifier(sheet, 'stealth')).toBeNull();
        sheet.statuses.push({ id: 'advantage', since: 1 }, { id: 'inspired', since: 1 });
        const result = computeTarget({ sheet, skill: 'athletics', band: 'standard', tierId: 'alley-cat', extra: [{ source: 'assist', value: 10 }] });
        // 24 + 20 rating, situational +45 clamped to +20.
        expect(result.rating).toBe(44);
        expect(result.target).toBe(66);
        expect(result.modifiers.at(-1)).toEqual({ source: 'cap:situational', value: -25 });
        expect(() => computeTarget({ sheet, skill: 'athletics', band: 'impossible', tierId: 'alley-cat' })).toThrow(RangeError);
    });

    it('scales harm by tier, Ironcat deadly critical hitting for 33', () => {
        expect(harmAmount('deadly', true, 'ironcat')).toBe(33);
        expect(harmAmount('low', false, 'housecat')).toBe(2);
        expect(harmAmount('medium', false, 'feral')).toBe(6);
        expect(harmAmount('high', true, 'alley-cat')).toBe(18);
    });
});

describe('Boxes & Kitties outcomes', () => {
    it('keeps one roll table with natural 100 a critical failure', () => {
        const tier = TIERS['alley-cat'];
        expect(bkOutcome(1, 5, tier)).toBe(OUTCOMES.CRITICAL_SUCCESS);
        expect(bkOutcome(100, 95, tier)).toBe(OUTCOMES.CRITICAL_FAILURE);
        expect(bkOutcome(30, 40, tier)).toBe(OUTCOMES.SUCCESS);
        expect(bkOutcome(31, 40, tier)).toBe(OUTCOMES.PARTIAL_SUCCESS);
        expect(bkOutcome(50, 40, tier)).toBe(OUTCOMES.PARTIAL_SUCCESS);
        expect(bkOutcome(51, 40, tier)).toBe(OUTCOMES.FAILURE);
    });

    it('widens critical bands by tier, failure band checked first', () => {
        expect(bkOutcome(3, 50, TIERS.housecat)).toBe(OUTCOMES.CRITICAL_SUCCESS);
        expect(bkOutcome(3, 50, TIERS['alley-cat'])).toBe(OUTCOMES.SUCCESS);
        expect(bkOutcome(98, 95, TIERS.feral)).toBe(OUTCOMES.CRITICAL_FAILURE);
        expect(bkOutcome(97, 95, TIERS.feral)).toBe(OUTCOMES.PARTIAL_SUCCESS);
        expect(bkOutcome(96, 95, TIERS.ironcat)).toBe(OUTCOMES.CRITICAL_FAILURE);
        expect(() => bkOutcome(0, 50, TIERS.feral)).toThrow(RangeError);
        expect(() => bkOutcome(101, 50, TIERS.feral)).toThrow(RangeError);
        expect(() => bkOutcome(2.5, 50, TIERS.feral)).toThrow(RangeError);
    });

    it('maps outcomes to sealed table rows and chances', () => {
        expect(outcomeKey(OUTCOMES.CRITICAL_SUCCESS)).toBe('criticalSuccess');
        expect(outcomeKey(OUTCOMES.PARTIAL_SUCCESS)).toBe('partial');
        expect(outcomeKey(OUTCOMES.CRITICAL_FAILURE)).toBe('criticalFailure');
        expect(() => outcomeKey('MAYBE')).toThrow();
        expect(isSuccessOutcome(OUTCOMES.PARTIAL_SUCCESS)).toBe(true);
        expect(isSuccessOutcome(OUTCOMES.FAILURE)).toBe(false);
        expect(successChance(40, TIERS['alley-cat'])).toBe(50);
        expect(successChance(95, TIERS['alley-cat'])).toBe(99);
        expect(successChance(95, TIERS.ironcat)).toBe(95);
        expect(successChance(5, TIERS.housecat)).toBe(15);
    });

    it('formats a ruling with the shared roll line', () => {
        expect(formatRuling({ action: 'Slip past the guard', skillLabel: 'Stealth', roll: 12, target: 39, outcome: OUTCOMES.SUCCESS }))
            .toBe('🎲 Slip past the guard - rolled 12 vs 39 (Stealth check, d100 roll under) - SUCCESS');
    });

    it('pins the rules version and the reroll constant', () => {
        expect(RULES_VERSION).toBe('bk-rules/1');
        expect(MAX_REROLLS_PER_TURN).toBe(1);
        for (const id of TIER_ORDER) expect(TIERS[id].rerollsPerTurn).toBeLessThanOrEqual(MAX_REROLLS_PER_TURN);
    });
});

describe('Boxes & Kitties effects', () => {
    it('clamps vitals and tracks exhaustion with supplies', () => {
        const state = makeState();
        applyEffect(state, { type: 'health', value: -100 });
        expect(state.sheet.health.now).toBe(0);
        applyEffect(state, { type: 'health', value: 500 });
        expect(state.sheet.health.now).toBe(state.sheet.health.max);
        applyEffect(state, { type: 'resolve', value: -3 });
        expect(state.sheet.resolve.now).toBe(10);
        applyEffect(state, { type: 'supplies', value: -10 });
        expect(state.sheet.supplies).toBe(0);
        expect(state.sheet.statuses.map(status => status.id)).toContain('exhausted');
        applyEffect(state, { type: 'supplies', value: 2 });
        expect(state.sheet.statuses.map(status => status.id)).not.toContain('exhausted');
        expect(() => applyEffect(state, { type: 'health', value: 1.5 })).toThrow(EffectError);
    });

    it('only lowers Doom through the time-crit rule and never undoes progress', () => {
        const state = makeState();
        applyEffect(state, { type: 'doom', value: 3 });
        expect(state.clocks.doom.now).toBe(3);
        expect(() => applyEffect(state, { type: 'doom', value: -1 })).toThrow(EffectError);
        expect(() => applyEffect(state, { type: 'doom', value: -2, rule: 'time-crit' })).toThrow(EffectError);
        applyEffect(state, { type: 'doom', value: -1, rule: 'time-crit' });
        expect(state.clocks.doom.now).toBe(2);
        expect(state.clocks.extra.timeCritAct).toBe(1);
        applyEffect(state, { type: 'doom', value: 99 });
        expect(state.clocks.doom.now).toBe(state.clocks.doom.max);
        applyEffect(state, { type: 'objective', value: 2 });
        expect(state.clocks.objective.now).toBe(2);
        expect(() => applyEffect(state, { type: 'objective', value: -1 })).toThrow(EffectError);
    });

    it('refreshes statuses, keeps six at most and refuses unknown ones', () => {
        const state = makeState();
        for (const id of ['wounded', 'bleeding', 'poisoned', 'frightened', 'marked', 'cornered', 'hidden']) {
            applyEffect(state, { type: 'status.add', id });
        }
        expect(state.sheet.statuses).toHaveLength(6);
        expect(state.sheet.statuses.map(status => status.id)).not.toContain('wounded');
        state.turn = 4;
        applyEffect(state, { type: 'status.add', id: 'bleeding' });
        expect(state.sheet.statuses.filter(status => status.id === 'bleeding')).toEqual([{ id: 'bleeding', since: 4 }]);
        applyEffect(state, { type: 'status.remove', id: 'bleeding' });
        expect(state.sheet.statuses.map(status => status.id)).not.toContain('bleeding');
        expect(() => applyEffect(state, { type: 'status.add', id: 'sleepy' })).toThrow();
        applyEffect(state, { type: 'momentum' });
        expect(state.sheet.statuses.map(status => status.id)).toContain('inspired');
    });

    it('adds, uses, damages and loses items within eight slots', () => {
        const state = makeState();
        applyEffect(state, { type: 'item.add', item: { key: 'k1', name: 'Tonic', uses: 2 } });
        applyEffect(state, { type: 'item.add', item: { key: 'k1', name: 'Tonic again', uses: 2 } });
        applyEffect(state, { type: 'item.add', item: { key: 'k2', name: 'Rope', uses: null, bonus: { skill: 'athletics', value: 10 } } });
        expect(state.sheet.inventory.map(item => item.key)).toEqual(['k1', 'k2']);
        applyEffect(state, { type: 'item.use', key: 'k1' });
        expect(state.sheet.inventory[0].uses).toBe(1);
        applyEffect(state, { type: 'item.use', key: 'k1' });
        expect(state.sheet.inventory.map(item => item.key)).toEqual(['k2']);
        applyEffect(state, { type: 'item.use', key: 'k2' });
        expect(state.sheet.inventory[0].damaged).toBe(true);
        applyEffect(state, { type: 'item.lose', key: 'k2' });
        expect(state.sheet.inventory).toEqual([]);
        for (let index = 0; index < 10; index++) applyEffect(state, { type: 'item.add', item: { key: `x${index}`, name: 'Pebble' } });
        expect(state.sheet.inventory).toHaveLength(8);
        expect(() => applyEffect(state, { type: 'item.add', item: { name: 'No key' } })).toThrow(EffectError);
    });

    it('moves NPC dispositions within the five steps and leaves the dead alone', () => {
        const state = makeState();
        applyEffect(state, { type: 'npc.disposition', npc: 'ada', value: -5 });
        expect(state.npcs.ada.disposition).toBe(-2);
        applyEffect(state, { type: 'npc.disposition', npc: 'ada', value: 9 });
        expect(state.npcs.ada.disposition).toBe(2);
        applyEffect(state, { type: 'npc.kill', npc: 'ada' });
        expect(state.npcs.ada.alive).toBe(false);
        expect(state.scene.npcsPresent).toEqual([]);
        applyEffect(state, { type: 'npc.disposition', npc: 'ada', value: -1 });
        expect(state.npcs.ada.disposition).toBe(2);
    });

    it('records facts, flags, scene moves, scars and Second Winds', () => {
        const state = makeState();
        applyEffect(state, { type: 'fact.reveal', id: 'f1' });
        applyEffect(state, { type: 'fact.reveal', id: 'f1' });
        expect(state.revealedFacts).toEqual(['f1']);
        applyEffect(state, { type: 'flag.set', id: 'guards_alerted' });
        expect(state.flags).toEqual({ guards_alerted: true });
        applyEffect(state, { type: 'scene.move', location: 'tide-caves' });
        expect(state.scene.location).toBe('tide-caves');
        expect(() => applyEffect(state, { type: 'scene.move' })).toThrow(EffectError);
        applyEffect(state, { type: 'scar.add', group: 'combat', source: 'physical' });
        expect(state.sheet.health).toEqual({ now: 36, max: 36 });
        expect(state.sheet.scars).toEqual([{ group: 'combat', source: 'physical', turn: 1 }]);
        applyEffect(state, { type: 'health', value: -100 });
        applyEffect(state, { type: 'secondWind.spend' });
        expect(state.sheet.health.now).toBe(1);
        expect(state.sheet.secondWinds).toBe(0);
        expect(() => applyEffect(state, { type: 'secondWind.spend' })).toThrow(EffectError);
    });

    it('has no undo, revive or refill effect', () => {
        const state = makeState();
        for (const type of ['undo', 'revive', 'scar.remove', 'flag.clear', 'refill', 'secondWind.add', 'calamity']) {
            expect(() => applyEffect(state, { type })).toThrow(EffectError);
        }
        const copy = applyEffects(state, [{ type: 'health', value: -5 }]);
        expect(copy.sheet.health.now).toBe(35);
        expect(state.sheet.health.now).toBe(40);
    });

    it('wounds on a hit of a quarter of max Health or more', () => {
        const state = makeState();
        const light = resolveEffects(state, [{ type: 'health', value: -9, source: 'physical' }], ctxFor(state));
        expect(light.effects).toEqual([{ type: 'health', value: -9, source: 'physical' }]);
        const heavy = resolveEffects(state, [{ type: 'health', value: -10, source: 'physical' }], ctxFor(state));
        expect(heavy.effects).toEqual([{ type: 'health', value: -10, source: 'physical' }, { type: 'status.add', id: 'wounded' }]);
        expect(heavy.state.sheet.statuses.map(status => status.id)).toEqual(['wounded']);
        expect(state.sheet.statuses).toEqual([]);
    });

    it('spends a Second Wind at Health 0 and leaves a Scar in the right group', () => {
        const state = makeState();
        const result = resolveEffects(state, [{ type: 'health', value: -40, source: 'physical' }], ctxFor(state));
        expect(result.killedBy).toBeNull();
        expect(result.effects.map(effect => effect.type)).toEqual(['health', 'secondWind.spend', 'scar.add']);
        expect(result.effects[2]).toEqual({ type: 'scar.add', group: 'combat', source: 'physical' });
        expect(result.events).toEqual([{ type: 'secondwind.spent', data: { source: 'physical', group: 'combat', left: 0 } }]);
        expect(result.state.sheet.health).toEqual({ now: 1, max: 36 });
        // Replaying the concrete effects gives the same state.
        expect(applyEffects(state, result.effects).sheet).toEqual(result.state.sheet);

        const again = resolveEffects(result.state, [{ type: 'health', value: -5, source: 'poisoned' }], ctxFor(result.state));
        expect(again.killedBy).toBe('poisoned');
        expect(again.state.sheet.health.now).toBe(0);
        const gentle = resolveEffects(state, [{ type: 'health', value: -40, source: 'physical' }], ctxFor(state, { noSecondWind: true }));
        expect(gentle.killedBy).toBe('physical');
    });

    it('settles scar groups by harm source, with dice for unknown sources', () => {
        const ctx = { seed: SEED, campaignId: CAMPAIGN_ID, turn: 3 };
        expect(scarGroupFor('physical', ctx)).toBe('combat');
        expect(scarGroupFor('bleeding', ctx)).toBe('utility');
        expect(scarGroupFor('nerve', ctx)).toBe('social');
        const rolled = scarGroupFor('mystery', ctx);
        expect(['combat', 'utility', 'social']).toContain(rolled);
        expect(scarGroupFor('mystery', ctx)).toBe(rolled);
    });

    it('draws Calamities from the sealed deck, matching the stake and never twice', () => {
        const state = makeState();
        state.sheet.inventory.push(
            { key: 'rope', name: 'Rope', bonus: { skill: 'athletics', value: 10 } },
            { key: 'lens', name: 'Lens', bonus: { skill: 'notice', value: 5 } },
        );
        const marker = { type: 'calamity', slot: 'calamity:10', stakes: ['gear'] };
        const result = resolveEffects(state, [marker], ctxFor(state));
        expect(result.events[0]).toEqual({
            type: 'calamity.drawn',
            data: { cardId: 'cal-01', slot: 'calamity:10', stake: 'gear', title: 'The rope gives way', mustDepict: 'The rope snaps.' },
        });
        expect(result.effects).toEqual([
            { type: 'item.lose', key: 'rope', source: 'calamity' },
            { type: 'health', value: -4, source: 'calamity' },
        ]);
        expect(result.state.clocks.extra.calamitiesUsed).toEqual(['cal-01']);
        expect(drawCalamity(result.state, marker, ctxFor(result.state)).id).not.toBe('cal-01');

        const housecatCard = drawCalamity(state, marker, ctxFor(state, { tierId: 'housecat' }));
        expect(housecatCard.minor).toBe(true);
        const empty = makeState();
        empty.clocks.extra.calamitiesUsed = ['cal-01', 'cal-02', 'cal-03'];
        expect(resolveEffects(empty, [marker], ctxFor(empty)).effects).toEqual([]);
    });

    it('drops effects with nothing left to act on', () => {
        const state = makeState();
        state.revealedFacts = ['f1'];
        state.clocks.extra.timeCritAct = 1;
        state.clocks.doom.now = 2;
        const result = resolveEffects(state, [
            { type: 'item.use', key: 'missing' },
            { type: 'fact.reveal', id: 'f1' },
            { type: 'doom', value: -1, rule: 'time-crit' },
            { type: 'scene.move', location: 'quay' },
            { type: 'fact.reveal', id: 'f2' },
        ], ctxFor(state));
        expect(result.effects).toEqual([{ type: 'fact.reveal', id: 'f2' }]);
    });

    it('consumes next-check statuses that applied to the skill', () => {
        const state = makeState();
        state.sheet.statuses.push({ id: 'advantage', since: 1 }, { id: 'hidden', since: 1 }, { id: 'wounded', since: 1 });
        expect(consumedStatusEffects(state, 'notice')).toEqual([{ type: 'status.remove', id: 'advantage' }]);
        expect(consumedStatusEffects(state, 'stealth')).toEqual([
            { type: 'status.remove', id: 'advantage' },
            { type: 'status.remove', id: 'hidden' },
        ]);
    });

    it('ticks bleeding and poison, expires timed statuses and adds overtime Doom', () => {
        const state = makeState();
        state.sheet.statuses.push({ id: 'bleeding', since: 1 }, { id: 'poisoned', since: 1 });
        expect(turnTickEffects(state, { tierId: 'alley-cat', lengthId: 'standard' })).toEqual([
            { type: 'health', value: -2, source: 'bleeding' },
            { type: 'health', value: -1, source: 'poisoned' },
        ]);
        state.turn = 3;
        expect(turnTickEffects(state, { tierId: 'alley-cat', lengthId: 'standard' })).toContainEqual({ type: 'status.remove', id: 'bleeding' });
        state.turn = 4;
        expect(turnTickEffects(state, { tierId: 'alley-cat', lengthId: 'standard' })).toContainEqual({ type: 'status.remove', id: 'poisoned' });

        const budget = LENGTHS.standard.actBudget;
        const late = makeState();
        late.clocks.extra.actTurns = budget - 1;
        expect(isOverBudget(late, 'standard')).toBe(false);
        expect(turnTickEffects(late, { tierId: 'alley-cat', lengthId: 'standard' })).toEqual([]);
        late.clocks.extra.actTurns = budget;
        expect(isOverBudget(late, 'standard')).toBe(true);
        for (const tierId of Object.keys(TIERS)) {
            const every = TIERS[tierId].overtimeDoomEvery;
            for (let over = 1; over <= 6; over += 1) {
                late.clocks.extra.actTurns = budget + over - 1;
                const expected = over % every === 0 ? [{ type: 'doom', value: 1, source: 'overtime' }] : [];
                expect(turnTickEffects(late, { tierId, lengthId: 'standard' })).toEqual(expected);
            }
        }
        late.clocks.extra.actTurns = budget;
        expect(turnTickEffects(late, { tierId: 'alley-cat', lengthId: 'standard' })).toEqual([]);
        late.clocks.extra.actTurns = budget + 1;
        expect(turnTickEffects(late, { tierId: 'alley-cat', lengthId: 'standard' })).toEqual([{ type: 'doom', value: 1, source: 'overtime' }]);
    });
});
