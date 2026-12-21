import { describe, expect, it } from '@jest/globals';

import { effectLines } from '../public/scripts/boxes-and-kitties/shared/labels.js';
import {
    choiceId,
    drawLoot,
    harmAmount,
    intentKey,
    partialCost,
    reconcileOutcomeEffects,
    rewardEffects,
    sealChoice,
    stakeCost,
    stripCheckTags,
    validateChoice,
    validateChoiceSet,
} from '../src/boxes-and-kitties/rules/stakes.js';
import { pickIndex, rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { CONSUMABLES, HARM, NERVE, STAKES, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { CAMPAIGN_ID, SEED, makeCtx, makeState, makeWorld } from './boxes-and-kitties-fixtures.js';

const ROPE = { key: 'rope-1', name: 'Coil of rope', tags: ['tool'], bonus: { skill: 'athletics', value: 10 }, uses: null, damaged: false };
const TONIC = { key: 'tonic-1', name: 'Salt tonic', tags: ['consumable'], uses: 1, consumable: 'heal-8', damaged: false };
const BOOST = { key: 'boost-1', name: 'Strong coffee', tags: ['consumable'], uses: 1, consumable: 'boost-15', damaged: false };

function stateWithItems(options = {}) {
    const state = makeState(options);
    state.sheet.inventory = [structuredClone(ROPE), structuredClone(TONIC), structuredClone(BOOST)];
    return state;
}

function proposal(overrides = {}) {
    return {
        text: 'Slip along the sea wall while the guards change watch',
        skill: 'stealth',
        band: 'standard',
        risk: 'medium',
        stakes: ['harm'],
        reward: ['progress'],
        kind: 'act',
        ...overrides,
    };
}

describe('Boxes & Kitties stakes: costs', () => {
    it('scales harm by tier and rounds up', () => {
        for (const tierId of Object.keys(TIERS)) {
            for (const risk of Object.keys(HARM)) {
                expect(harmAmount(risk, false, tierId)).toBe(Math.ceil(HARM[risk][0] * TIERS[tierId].harmMultiplier));
                expect(harmAmount(risk, true, tierId)).toBe(Math.ceil(HARM[risk][1] * TIERS[tierId].harmMultiplier));
            }
        }
        expect(harmAmount('deadly', true, 'ironcat')).toBe(33);
        expect(harmAmount('low', false, 'housecat')).toBe(2);
    });

    it('turns every stake into concrete failure and critical failure effects', () => {
        const state = stateWithItems();
        const ctx = makeCtx(state);
        const choice = proposal({ risk: 'high', npc: 'ada', item: 'rope-1' });
        expect(stakeCost('harm', choice, false, ctx)).toEqual([{ type: 'health', value: -9, source: 'physical' }]);
        expect(stakeCost('harm', choice, true, ctx)).toEqual([{ type: 'health', value: -18, source: 'physical' }]);
        expect(stakeCost('nerve', choice, false, ctx)).toEqual([{ type: 'resolve', value: -NERVE.high, source: 'nerve' }]);
        expect(stakeCost('nerve', choice, true, ctx)).toEqual([{ type: 'resolve', value: -NERVE.high * 2, source: 'nerve' }]);
        expect(stakeCost('resource', choice, false, ctx)).toEqual([{ type: 'supplies', value: -1 }]);
        expect(stakeCost('resource', choice, true, ctx)).toEqual([{ type: 'supplies', value: -2 }]);
        expect(stakeCost('time', choice, false, ctx)).toEqual([{ type: 'doom', value: 1, source: 'time' }]);
        expect(stakeCost('time', choice, true, ctx)).toEqual([{ type: 'doom', value: 2, source: 'time' }]);
        expect(stakeCost('exposure', choice, false, ctx)).toEqual([{ type: 'status.add', id: 'marked' }]);
        expect(stakeCost('exposure', choice, true, ctx)).toEqual([
            { type: 'status.add', id: 'marked' },
            { type: 'doom', value: 1, source: 'exposure' },
        ]);
        expect(stakeCost('relationship', choice, false, ctx)).toEqual([{ type: 'npc.disposition', npc: 'ada', value: -1 }]);
        expect(stakeCost('relationship', choice, true, ctx)).toEqual([{ type: 'npc.disposition', npc: 'ada', value: -2 }]);
        expect(stakeCost('gear', choice, false, ctx)).toEqual([{ type: 'item.damage', key: 'rope-1' }]);
        expect(stakeCost('gear', { ...choice, item: 'tonic-1' }, false, ctx)).toEqual([{ type: 'item.use', key: 'tonic-1' }]);
        expect(stakeCost('gear', choice, true, ctx)).toEqual([{ type: 'item.lose', key: 'rope-1' }]);
        expect(stakeCost('position', choice, false, ctx)).toEqual([{ type: 'status.add', id: 'cornered' }]);
        expect(stakeCost('position', choice, true, ctx)).toEqual([
            { type: 'status.add', id: 'cornered' },
            { type: 'scene.move', location: 'tide-caves' },
        ]);
        expect(() => stakeCost('luck', choice, false, ctx)).toThrow(RangeError);
    });

    it('does not move the scene on a critical position failure where there is no worse exit', () => {
        const state = makeState({ scene: { title: 'Caves', location: 'tide-caves', npcsPresent: [] } });
        expect(stakeCost('position', proposal(), true, makeCtx(state))).toEqual([{ type: 'status.add', id: 'cornered' }]);
    });

    it('charges a partial success half of the first stake only, rounded up', () => {
        const state = stateWithItems();
        const ctx = makeCtx(state);
        expect(partialCost(proposal({ risk: 'high', stakes: ['harm', 'time'] }), ctx))
            .toEqual([{ type: 'health', value: -5, source: 'physical' }]);
        expect(partialCost(proposal({ risk: 'deadly', stakes: ['harm'] }), makeCtx(state, { tierId: 'ironcat' })))
            .toEqual([{ type: 'health', value: -9, source: 'physical' }]);
        expect(partialCost(proposal({ stakes: ['nerve'] }), ctx)).toEqual([{ type: 'resolve', value: -1, source: 'nerve' }]);
        expect(partialCost(proposal({ stakes: ['resource'] }), ctx)).toEqual([{ type: 'supplies', value: -1 }]);
        expect(partialCost(proposal({ stakes: ['time', 'harm'] }), ctx)).toEqual([{ type: 'doom', value: 1, source: 'time' }]);
        expect(partialCost(proposal({ stakes: ['exposure'] }), ctx)).toEqual([{ type: 'status.add', id: 'marked' }]);
        expect(partialCost(proposal({ stakes: ['relationship'], npc: 'ada' }), ctx)).toEqual([{ type: 'npc.disposition', npc: 'ada', value: -1 }]);
        expect(partialCost(proposal({ stakes: ['gear'], item: 'tonic-1' }), ctx)).toEqual([{ type: 'item.use', key: 'tonic-1' }]);
        expect(partialCost(proposal({ stakes: ['position'] }), ctx)).toEqual([{ type: 'status.add', id: 'cornered' }]);
    });
});

describe('Boxes & Kitties stakes: rewards', () => {
    it('gives progress, information, ally and position rewards by the table', () => {
        const state = makeState();
        const ctx = makeCtx(state);
        const choice = proposal({ npc: 'ada' });
        expect(rewardEffects('progress', choice, false, ctx)).toEqual([{ type: 'objective', value: 1 }]);
        expect(rewardEffects('progress', choice, true, ctx)).toEqual([{ type: 'objective', value: 2 }]);
        expect(rewardEffects('info', choice, false, ctx)).toEqual([{ type: 'fact.reveal', id: 'f1' }]);
        expect(rewardEffects('info', choice, true, ctx)).toEqual([{ type: 'fact.reveal', id: 'f1' }, { type: 'fact.reveal', id: 'f2' }]);
        state.revealedFacts = ['f1'];
        expect(rewardEffects('info', choice, true, ctx)).toEqual([{ type: 'fact.reveal', id: 'f2' }]);
        expect(rewardEffects('ally', choice, false, ctx)).toEqual([{ type: 'npc.disposition', npc: 'ada', value: 1 }]);
        expect(rewardEffects('ally', choice, true, ctx)).toEqual([{ type: 'npc.disposition', npc: 'ada', value: 2 }]);
        expect(rewardEffects('position', choice, false, ctx)).toEqual([{ type: 'status.add', id: 'advantage' }]);
        expect(rewardEffects('position', choice, true, ctx)).toEqual([
            { type: 'status.add', id: 'advantage' },
            { type: 'status.remove', id: 'cornered' },
            { type: 'status.remove', id: 'marked' },
        ]);
        expect(() => rewardEffects('fame', choice, false, ctx)).toThrow(RangeError);
    });

    it('recovers whichever of Health or Resolve is lower as a share of its maximum', () => {
        const state = makeState();
        const ctx = makeCtx(state);
        state.sheet.health.now = 10;
        expect(rewardEffects('recover', proposal(), false, ctx)).toEqual([
            { type: 'health', value: 6 },
            { type: 'status.remove', id: 'bleeding' },
        ]);
        expect(rewardEffects('recover', proposal(), true, ctx)[0]).toEqual({ type: 'health', value: 10 });
        state.sheet.health.now = state.sheet.health.max;
        state.sheet.resolve.now = 2;
        expect(rewardEffects('recover', proposal(), false, ctx)[0]).toEqual({ type: 'resolve', value: 2 });
        expect(rewardEffects('recover', proposal(), true, ctx)[0]).toEqual({ type: 'resolve', value: 3 });
    });

    it('draws loot with the campaign dice and gives each item a fresh key', () => {
        const state = makeState();
        const ctx = makeCtx(state, { turn: 3, set: 1, index: 2 });
        const table = makeWorld().sealed.acts[0].lootTable;
        const expected = table[pickIndex(rollFor(SEED, CAMPAIGN_ID, 3, 'loot:s1c2-0'), table.length)];
        const item = drawLoot(ctx, 0);
        expect(item).toEqual({ ...expected, key: 'i3s1c2-0', damaged: false });
        expect(drawLoot(ctx, 0)).toEqual(item);
        const effects = rewardEffects('loot', proposal(), true, ctx);
        expect(effects).toHaveLength(2);
        expect(effects.map(effect => effect.item.key)).toEqual(['i3s1c2-0', 'i3s1c2-1']);
    });

    it('lets Luck 7 or more draw twice and keep the better item', () => {
        const table = [
            { id: 'pebble', name: 'Pebble', tags: [], uses: null, rank: 0 },
            { id: 'charm', name: 'Charm', tags: [], uses: null, rank: 9 },
        ];
        const world = makeWorld();
        world.sealed.acts[0].lootTable = table;
        let luckyWins = 0;
        let plainWins = 0;
        let luckyLostPlainCharm = 0;
        for (let turn = 1; turn <= 200; turn++) {
            const plain = makeState({ turn });
            const lucky = makeState({ turn });
            lucky.sheet.attributes.luck = 7;
            const plainItem = drawLoot({ ...makeCtx(plain), world }, 0);
            const luckyItem = drawLoot({ ...makeCtx(lucky), world }, 0);
            plainWins += plainItem.id === 'charm' ? 1 : 0;
            luckyWins += luckyItem.id === 'charm' ? 1 : 0;
            luckyLostPlainCharm += plainItem.id === 'charm' && luckyItem.id !== 'charm' ? 1 : 0;
        }
        expect(luckyLostPlainCharm).toBe(0);
        expect(luckyWins).toBeGreaterThan(plainWins);
    });

    it('draws nothing from an empty loot table', () => {
        const state = makeState({ act: 2 });
        expect(drawLoot(makeCtx(state), 0)).toBeNull();
        expect(rewardEffects('loot', proposal(), false, makeCtx(state))).toEqual([]);
    });
});

describe('Boxes & Kitties stakes: sealing', () => {
    it('seals the five-row table, target, chance and id for an ordinary choice', () => {
        const state = makeState();
        const ctx = makeCtx(state, { turn: 7, set: 0, index: 2 });
        const sealed = sealChoice(proposal({
            text: 'Slip along the sea wall [Stealth, standard]',
            stakes: ['harm', 'exposure'],
            flagOnFailure: 'guards_alerted',
        }), ctx);
        expect(sealed.id).toBe('t7s0c2');
        expect(sealed.text).toBe('Slip along the sea wall');
        expect(sealed.kind).toBe('act');
        expect(sealed.target).toBe(45);
        expect(sealed.chance).toBe(55);
        expect(sealed.modifiers).toEqual([{ source: 'tier:alley-cat', value: 2 }]);
        expect(sealed.flagOnFailure).toBe('guards_alerted');
        expect(sealed.sealed).toEqual({
            criticalSuccess: [{ type: 'objective', value: 2 }, { type: 'momentum' }],
            success: [{ type: 'objective', value: 1 }],
            partial: [{ type: 'objective', value: 1 }, { type: 'health', value: -3, source: 'physical' }],
            failure: [
                { type: 'health', value: -5, source: 'physical' },
                { type: 'status.add', id: 'marked' },
                { type: 'flag.set', id: 'guards_alerted' },
            ],
            criticalFailure: [
                { type: 'health', value: -11, source: 'physical' },
                { type: 'status.add', id: 'marked' },
                { type: 'doom', value: 1, source: 'exposure' },
                { type: 'flag.set', id: 'guards_alerted' },
                { type: 'doom', value: 1, source: 'critical' },
                { type: 'calamity', slot: 'calamity:70', stakes: ['harm', 'exposure'] },
            ],
        });
    });

    it('lets a critical success on a time stake lower Doom by one', () => {
        const sealed = sealChoice(proposal({ stakes: ['time'] }), makeCtx(makeState()));
        expect(sealed.sealed.criticalSuccess).toContainEqual({ type: 'doom', value: -1, rule: 'time-crit' });
        expect(sealed.sealed.success).not.toContainEqual(expect.objectContaining({ type: 'doom' }));
    });

    it('adds overtime Doom to failure when the act is over its turn budget', () => {
        const sealed = sealChoice(proposal(), makeCtx(makeState(), { overBudget: true }));
        expect(sealed.sealed.failure).toContainEqual({ type: 'doom', value: 1, source: 'overtime' });
        expect(sealed.sealed.partial).not.toContainEqual(expect.objectContaining({ source: 'overtime' }));
    });

    it('follows each tier for extra Doom and the number of Calamity cards', () => {
        for (const tierId of Object.keys(TIERS)) {
            const state = makeState({ tierId });
            const sealed = sealChoice(proposal(), makeCtx(state, { tierId, turn: 4 }));
            const row = sealed.sealed.criticalFailure;
            const extra = row.filter(effect => effect.source === 'critical');
            const cards = row.filter(effect => effect.type === 'calamity');
            expect(extra.reduce((sum, effect) => sum + effect.value, 0)).toBe(TIERS[tierId].critFailExtraDoom);
            expect(cards.map(card => card.slot)).toEqual(
                Array.from({ length: TIERS[tierId].calamity.cards }, (_, card) => `calamity:${40 + card}`));
        }
    });

    it('seals an assist with its +10 and a boost item with its +15', () => {
        const state = stateWithItems();
        const assist = sealChoice(proposal({ kind: 'assist', npc: 'ada' }), makeCtx(state));
        expect(assist.modifiers).toContainEqual({ source: 'assist', value: 10 });
        expect(assist.target).toBe(55);
        expect(assist.npc).toBe('ada');
        const boost = sealChoice(proposal({ kind: 'use-item', item: 'boost-1' }), makeCtx(state, { consumables: CONSUMABLES }));
        expect(boost.modifiers).toContainEqual({ source: 'item:boost-1', value: 15 });
        expect(boost.target).toBe(60);
        for (const row of Object.values(boost.sealed)) {
            expect(row[0]).toEqual({ type: 'item.use', key: 'boost-1' });
        }
    });

    it('applies a used consumable only on rows that succeed', () => {
        const state = stateWithItems();
        const sealed = sealChoice(proposal({ kind: 'use-item', item: 'tonic-1' }), makeCtx(state, { consumables: CONSUMABLES }));
        for (const key of ['criticalSuccess', 'success', 'partial']) {
            expect(sealed.sealed[key]).toContainEqual({ type: 'health', value: 8 });
        }
        for (const key of ['failure', 'criticalFailure']) {
            expect(sealed.sealed[key]).not.toContainEqual({ type: 'health', value: 8 });
            expect(sealed.sealed[key][0]).toEqual({ type: 'item.use', key: 'tonic-1' });
        }
    });

    it('is deterministic and lets a genre signature adjust the sealed table', () => {
        const state = makeState();
        const choice = proposal({ reward: ['info'] });
        expect(sealChoice(choice, makeCtx(state))).toEqual(sealChoice(choice, makeCtx(state)));
        const signature = {
            onSeal(sealedChoice, table) {
                if (sealedChoice.reward.includes('info')) {
                    for (const key of ['criticalSuccess', 'success', 'partial']) {
                        table[key].push({ type: 'resolve', value: -1, source: 'forbidden-knowledge' });
                    }
                }
            },
        };
        const sealed = sealChoice(choice, makeCtx(state, { signature }));
        expect(sealed.sealed.success).toEqual([
            { type: 'fact.reveal', id: 'f1' },
            { type: 'resolve', value: -1, source: 'forbidden-knowledge' },
        ]);
    });

    it('never puts a revive, undo or unknown effect in a sealed table', () => {
        const state = stateWithItems();
        const allowed = new Set([
            'health', 'resolve', 'supplies', 'doom', 'objective', 'status.add', 'status.remove', 'item.add', 'item.use',
            'item.damage', 'item.lose', 'npc.disposition', 'npc.kill', 'fact.reveal', 'flag.set', 'scene.move', 'scar.add',
            'secondWind.spend', 'momentum', 'calamity',
        ]);
        for (const stake of STAKES) {
            for (const reward of ['progress', 'loot', 'info', 'ally', 'recover', 'position']) {
                const sealed = sealChoice(proposal({ stakes: [stake], reward: [reward], npc: 'ada', item: 'rope-1', risk: 'high' }), makeCtx(state));
                for (const row of Object.values(sealed.sealed)) {
                    for (const effect of row) expect(allowed.has(effect.type)).toBe(true);
                }
            }
        }
    });
});

describe('Boxes & Kitties stakes: validation', () => {
    const ctx = () => makeCtx(stateWithItems());

    it('accepts a well-formed choice', () => {
        expect(validateChoice(proposal(), ctx())).toEqual([]);
        expect(validateChoice(proposal({ stakes: ['gear', 'relationship'], reward: ['ally'], npc: 'ada', item: 'rope-1' }), ctx())).toEqual([]);
    });

    it('rejects each broken rule with its own code', () => {
        expect(validateChoice(null, ctx())).toEqual(['not_a_choice']);
        expect(validateChoice(proposal({ text: 'Too short' }), ctx())).toContain('text_length');
        expect(validateChoice(proposal({ text: `${'a'.repeat(141)}` }), ctx())).toContain('text_length');
        expect(validateChoice(proposal({ text: '[Stealth, hard] Hide [now]' }), ctx())).toContain('text_length');
        expect(validateChoice(proposal({ kind: 'cheat' }), ctx())).toContain('kind');
        expect(validateChoice(proposal({ skill: 'flying' }), ctx())).toContain('skill');
        expect(validateChoice(proposal({ skill: 'flying' }), { ...ctx(), extraSkills: ['flying'] })).toEqual([]);
        expect(validateChoice(proposal({ kind: 'fate', skill: 'stealth' }), ctx())).toEqual(expect.arrayContaining(['skill', 'fate_unavailable']));
        expect(validateChoice(proposal({ kind: 'fate', skill: 'fate' }), { ...ctx(), fateAllowed: true })).toEqual([]);
        expect(validateChoice(proposal({ band: 'impossible' }), ctx())).toContain('band');
        expect(validateChoice(proposal({ risk: 'mild' }), ctx())).toContain('risk');
        expect(validateChoice(proposal({ stakes: [] }), ctx())).toContain('stakes');
        expect(validateChoice(proposal({ stakes: ['harm', 'harm'] }), ctx())).toContain('stakes');
        expect(validateChoice(proposal({ stakes: ['harm', 'time', 'nerve'] }), ctx())).toContain('stakes');
        expect(validateChoice(proposal({ stakes: ['luck'] }), ctx())).toContain('stakes');
        expect(validateChoice(proposal({ reward: [] }), ctx())).toContain('reward');
        expect(validateChoice(proposal({ reward: ['fame'] }), ctx())).toContain('reward');
        expect(validateChoice(proposal({ reward: ['ally'] }), ctx())).toContain('npc');
        expect(validateChoice(proposal({ stakes: ['relationship'], npc: 'ghost' }), ctx())).toContain('npc');
        expect(validateChoice(proposal({ stakes: ['gear'], item: 'missing' }), ctx())).toContain('item');
        expect(validateChoice(proposal({ kind: 'use-item' }), ctx())).toContain('item');
        expect(validateChoice(proposal({ flagOnSuccess: 'made_up' }), ctx())).toContain('flag');
        expect(validateChoice(proposal({ reward: ['recover'], risk: 'deadly' }), ctx())).toContain('recover_risk');
    });

    it('needs the assisting NPC alive, present and with tokens to spare', () => {
        const base = ctx();
        expect(validateChoice(proposal({ kind: 'assist', npc: 'ada' }), { ...base, assistAvailable: true })).toEqual([]);
        expect(validateChoice(proposal({ kind: 'assist', npc: 'ada' }), base)).toContain('assist_unavailable');
        base.state.npcs.ada.alive = false;
        expect(validateChoice(proposal({ kind: 'assist', npc: 'ada' }), { ...base, assistAvailable: true })).toContain('npc');
        const away = makeCtx(makeState({ scene: { title: 'Caves', location: 'tide-caves', npcsPresent: [] } }));
        expect(validateChoice(proposal({ reward: ['ally'], npc: 'ada' }), away)).toContain('npc');
    });

    it('needs medium risk or more for progress after the first act', () => {
        expect(validateChoice(proposal({ risk: 'low' }), ctx())).toEqual([]);
        const later = makeCtx(makeState({ act: 2 }));
        expect(validateChoice(proposal({ risk: 'low' }), later)).toContain('progress_risk');
        expect(validateChoice(proposal({ risk: 'medium' }), later)).toEqual([]);
    });
});

describe('Boxes & Kitties stakes: choice sets', () => {
    const set = () => [
        proposal({ skill: 'stealth', band: 'standard', risk: 'medium', reward: ['progress'] }),
        proposal({ skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'] }),
        proposal({ skill: 'athletics', band: 'hard', risk: 'high', stakes: ['harm'], reward: ['progress', 'loot'] }),
    ];

    it('accepts a balanced set', () => {
        expect(validateChoiceSet(set(), { tierId: 'alley-cat' })).toEqual([]);
    });

    it('checks size, progress, variety, safety, special kinds and duplicates', () => {
        expect(validateChoiceSet(set().slice(0, 2), { tierId: 'alley-cat' })).toEqual(['set_size']);
        expect(validateChoiceSet([...set(), ...set()], { tierId: 'alley-cat' })).toEqual(['set_size']);
        expect(validateChoiceSet(null, { tierId: 'alley-cat' })).toEqual(['set_size']);

        const noProgress = set().map(choice => ({ ...choice, reward: ['info'] }));
        expect(validateChoiceSet(noProgress, { tierId: 'alley-cat' })).toContain('no_progress');

        const sameSkill = set().map(choice => ({ ...choice, skill: 'stealth' }));
        expect(validateChoiceSet(sameSkill, { tierId: 'alley-cat' })).toContain('skill_variety');
        const four = [...set(), proposal({ skill: 'stealth', band: 'easy', reward: ['position'] })];
        four[2].skill = 'notice';
        expect(validateChoiceSet(four, { tierId: 'alley-cat' })).toContain('skill_variety');

        const sameBand = set().map(choice => ({ ...choice, band: 'hard' }));
        expect(validateChoiceSet(sameBand, { tierId: 'alley-cat' })).toContain('band_variety');

        const allRisky = set().map(choice => ({ ...choice, risk: 'high' }));
        expect(validateChoiceSet(allRisky, { tierId: 'alley-cat' })).toContain('no_safe_choice');
        expect(validateChoiceSet(allRisky, { tierId: 'ironcat' })).not.toContain('no_safe_choice');

        const specials = set();
        specials[1].kind = 'assist';
        specials[2].kind = 'use-item';
        expect(validateChoiceSet(specials, { tierId: 'alley-cat' })).toContain('special_kinds');

        const dupes = set();
        dupes[1] = { ...dupes[0], band: 'easy', text: 'Another way of saying the same thing' };
        expect(validateChoiceSet(dupes, { tierId: 'alley-cat' })).toContain('duplicate_shape');
    });

    it('refuses to repeat a burned choice after a reroll', () => {
        const burned = [proposal({ skill: 'stealth', reward: ['progress'], stakes: ['time'] })];
        expect(validateChoiceSet(set(), { tierId: 'alley-cat', burned })).toContain('repeats_burned');
        expect(intentKey(burned[0])).toBe('stealth|progress');
        expect(validateChoiceSet(set(), { tierId: 'alley-cat', burned: [proposal({ skill: 'lore', reward: ['info'] })] })).toEqual([]);
    });

    it('shapes a finale set as exactly three finale choices', () => {
        const finale = set().map(choice => ({ ...choice, kind: 'finale' }));
        expect(validateChoiceSet(finale, { tierId: 'alley-cat', finale: true })).toEqual([]);
        const wrong = [...finale];
        wrong[0] = { ...wrong[0], kind: 'act' };
        expect(validateChoiceSet(wrong, { tierId: 'alley-cat', finale: true })).toEqual(['finale_shape']);
    });

    it('builds ids and strips bracket tags', () => {
        expect(choiceId(12, 1, 3)).toBe('t12s1c3');
        expect(stripCheckTags('  Climb [Athletics, hard]   the   rope ')).toBe('Climb the rope');
    });

    it('never emits contradictory same-NPC disposition lines on a partial success', () => {
        const state = makeState();
        const ctx = makeCtx(state);
        const soloStake = sealChoice(proposal({
            skill: 'persuade',
            stakes: ['relationship'],
            reward: ['ally'],
            npc: 'ada',
        }), ctx);
        const dispSolo = soloStake.sealed.partial.filter(effect => effect.type === 'npc.disposition' && effect.npc === 'ada');
        expect(dispSolo).toEqual([{ type: 'npc.disposition', npc: 'ada', value: 1 }]);
        expect(soloStake.sealed.partial).toContainEqual({ type: 'resolve', value: -1, source: 'nerve' });
        const linesSolo = effectLines(soloStake.sealed.partial, { ada: 'Father Ambrose Bellamy' });
        expect(linesSolo).toContain('Father Ambrose Bellamy feels better about you');
        expect(linesSolo).not.toContain('Father Ambrose Bellamy feels worse about you');

        const twoStakes = sealChoice(proposal({
            skill: 'persuade',
            stakes: ['relationship', 'time'],
            reward: ['ally'],
            npc: 'ada',
        }), ctx);
        expect(twoStakes.sealed.partial.filter(effect => effect.type === 'npc.disposition')).toEqual([
            { type: 'npc.disposition', npc: 'ada', value: 1 },
        ]);
        expect(twoStakes.sealed.partial).toContainEqual({ type: 'doom', value: 1, source: 'time' });

        // Defensive reconciliation also nets opposite same-NPC disposition deltas in both rules and UI labels.
        const rawOpposite = [
            { type: 'npc.disposition', npc: 'ada', value: 1 },
            { type: 'npc.disposition', npc: 'ada', value: -1 },
            { type: 'doom', value: 1 },
        ];
        expect(reconcileOutcomeEffects(rawOpposite)).toEqual([{ type: 'doom', value: 1 }]);
        expect(effectLines(rawOpposite, { ada: 'Father Ambrose Bellamy' })).toEqual(['Doom plus 1']);
    });
});
