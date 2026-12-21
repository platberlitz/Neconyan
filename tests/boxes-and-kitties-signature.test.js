import { describe, expect, it } from '@jest/globals';

import {
    CREW_MORALE_LOSS,
    PREP_MAX,
    SIGNATURE_IDS,
    isNightTurn,
    isSignatureImplemented,
    markValue,
    signatureFor,
} from '../src/boxes-and-kitties/rules/signature.js';
import { applyEffect, resolveEffects, turnTickEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { boundaryEffects } from '../src/boxes-and-kitties/rules/arc.js';
import { drawLoot, sealChoice, validateChoiceSet } from '../src/boxes-and-kitties/rules/stakes.js';
import { statusModifiers } from '../src/boxes-and-kitties/rules/character.js';
import { GENRES } from '../src/boxes-and-kitties/genres.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { CAMPAIGN_ID, SEED, makeCtx, makeState, makeWorld } from './boxes-and-kitties-fixtures.js';
import { commit, newGame, startBattle } from './boxes-and-kitties-play-harness.js';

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

function seal(id, choice, state = makeState(), extra = {}) {
    return sealChoice(choice, makeCtx(state, { signature: signatureFor(id), ...extra }));
}

function sources(row) {
    return row.map(effect => effect.source).filter(Boolean);
}

describe('signature rules', () => {
    it('implements every rule named in the table, one per bundled genre', () => {
        expect(SIGNATURE_IDS).toHaveLength(17);
        for (const id of SIGNATURE_IDS) {
            expect(isSignatureImplemented(id)).toBe(true);
            const rule = signatureFor(id);
            expect(rule.id).toBe(id);
        }
        for (const id of SIGNATURE_IDS.filter(name => name !== 'none')) {
            expect(signatureFor(id).terms.length).toBeGreaterThan(10);
        }
        const used = Object.values(GENRES).map(genre => genre.mechanics.signatureRule).sort();
        expect(used).toEqual(SIGNATURE_IDS.filter(id => id !== 'none').sort());
        expect(() => signatureFor('made-up')).toThrow(RangeError);
    });

    it('changes nothing for the plain rule', () => {
        const choice = proposal();
        const state = makeState();
        const plain = sealChoice(choice, makeCtx(state));
        expect(seal('none', choice, state)).toEqual(plain);
    });

    it('heroic-surge: a critical success restores 2 Resolve', () => {
        const sealed = seal('heroic-surge', proposal()).sealed;
        expect(sealed.criticalSuccess).toContainEqual({ type: 'resolve', value: 2, source: 'heroic-surge' });
        expect(sources(sealed.success)).not.toContain('heroic-surge');
    });

    it('grim-toll: a Second Wind scar costs 6 max Health', () => {
        const state = makeState();
        state.sheet.health.now = 3;
        const max = state.sheet.health.max;
        const out = resolveEffects(state, [{ type: 'health', value: -8, source: 'physical' }], {
            seed: SEED, campaignId: CAMPAIGN_ID, turn: 1, world: makeWorld(), tierId: 'alley-cat', signature: signatureFor('grim-toll'),
        });
        expect(out.effects.find(effect => effect.type === 'scar.add').maxHealthCost).toBe(6);
        expect(out.state.sheet.health.max).toBe(max - 6);
        const plain = resolveEffects(state, [{ type: 'health', value: -8, source: 'physical' }], {
            seed: SEED, campaignId: CAMPAIGN_ID, turn: 1, world: makeWorld(), tierId: 'alley-cat', signature: signatureFor('none'),
        });
        expect(plain.state.sheet.health.max).toBe(max - 4);
    });

    it('forbidden-knowledge: every info reward costs 1 Resolve', () => {
        const sealed = seal('forbidden-knowledge', proposal({ reward: ['info'], skill: 'lore' })).sealed;
        for (const row of ['criticalSuccess', 'success', 'partial']) {
            expect(sealed[row]).toContainEqual({ type: 'resolve', value: -1, source: 'forbidden-knowledge' });
        }
        expect(sources(seal('forbidden-knowledge', proposal()).sealed.success)).not.toContain('forbidden-knowledge');
    });

    it('dread-nights: Doom gains double on night turns only', () => {
        expect([1, 4, 5, 8, 9, 13].map(isNightTurn)).toEqual([false, false, true, true, false, true]);
        const choice = proposal({ stakes: ['time'] });
        const day = seal('dread-nights', choice, makeState({ turn: 2 }), { turn: 2 }).sealed.failure;
        const night = seal('dread-nights', choice, makeState({ turn: 6 }), { turn: 6 }).sealed.failure;
        const dayDoom = day.filter(effect => effect.type === 'doom').reduce((sum, effect) => sum + effect.value, 0);
        const nightDoom = night.filter(effect => effect.type === 'doom').reduce((sum, effect) => sum + effect.value, 0);
        expect(dayDoom).toBeGreaterThan(0);
        expect(nightDoom).toBe(dayDoom * 2);
        const crit = seal('dread-nights', choice, makeState({ turn: 6 }), { turn: 6 }).sealed.criticalSuccess;
        expect(crit).toContainEqual({ type: 'doom', value: -1, rule: 'time-crit' });
    });

    it('heat: any failure that risks exposure also raises Doom by 1', () => {
        const sealed = seal('heat', proposal({ stakes: ['exposure'] })).sealed;
        expect(sealed.failure).toContainEqual({ type: 'doom', value: 1, source: 'heat' });
        expect(sealed.criticalFailure).toContainEqual({ type: 'doom', value: 1, source: 'heat' });
        expect(sources(sealed.success)).not.toContain('heat');
        expect(sources(seal('heat', proposal()).sealed.failure)).not.toContain('heat');
    });

    it('ship-systems: with no Ship Power left every check is one band harder', () => {
        const state = makeState();
        const powered = seal('ship-systems', proposal(), state);
        state.sheet.supplies = 0;
        const dark = seal('ship-systems', proposal(), state);
        const plain = sealChoice(proposal(), makeCtx(state));
        expect(powered.target).toBe(plain.target);
        expect(dark.target).toBe(plain.target - 15);
    });

    it('scarcity: rest costs 1 extra Supplies and loot leans towards consumables', () => {
        const state = makeState();
        state.sheet.supplies = 4;
        const rest = boundaryEffects(state, { tierId: 'alley-cat', offer: null, rest: 1, restExtraSupplies: signatureFor('scarcity').restExtraSupplies });
        expect(rest).toContainEqual({ type: 'supplies', value: -1, source: 'scarcity' });
        expect(boundaryEffects(state, { tierId: 'alley-cat', offer: null, rest: 0, restExtraSupplies: 1 })
            .some(effect => effect.source === 'scarcity')).toBe(false);

        let plainConsumables = 0;
        let scarceConsumables = 0;
        for (let turn = 1; turn <= 120; turn++) {
            const ctx = makeCtx(makeState({ turn }), { turn });
            if (drawLoot(ctx, 0).consumable) plainConsumables++;
            if (drawLoot({ ...ctx, signature: signatureFor('scarcity') }, 0).consumable) scarceConsumables++;
        }
        expect(scarceConsumables).toBeGreaterThan(plainConsumables);
    });

    it('leads: the case only moves on clues', () => {
        const progress = seal('leads', proposal()).sealed;
        expect(progress.success).toContainEqual({ type: 'fact.reveal', id: 'f1' });
        const clue = seal('leads', proposal({ reward: ['info'], skill: 'notice' })).sealed;
        expect(clue.success).toContainEqual({ type: 'objective', value: 1, source: 'leads' });
        expect(clue.failure.some(effect => effect.type === 'objective')).toBe(false);
    });

    it('high-noon: fate choices may appear twice in one set', () => {
        const set = [
            proposal(),
            proposal({ skill: 'notice', band: 'easy', risk: 'low', reward: ['info'], text: 'Read the dust on the street' }),
            proposal({ kind: 'fate', skill: 'ranged', band: 'hard', text: 'Draw first and trust the cards' }),
            proposal({ kind: 'fate', skill: 'intimidate', band: 'hard', text: 'Stare him down at high noon' }),
        ];
        expect(validateChoiceSet(set, { tierId: 'alley-cat' })).toContain('special_kinds');
        expect(validateChoiceSet(set, { tierId: 'alley-cat', fatePerSet: signatureFor('high-noon').fatePerSet })).not.toContain('special_kinds');
        const mixed = [...set.slice(0, 3), proposal({ kind: 'assist', skill: 'melee', text: 'Let the deputy take point' })];
        expect(validateChoiceSet(mixed, { tierId: 'alley-cat', fatePerSet: 2 })).toContain('special_kinds');
    });

    it('crew-morale: losing an ally costs 3 Morale', () => {
        const state = makeState();
        state.npcs.ada = { alive: true, disposition: 1 };
        const ctx = { seed: SEED, campaignId: CAMPAIGN_ID, turn: 1, world: makeWorld(), tierId: 'alley-cat', signature: signatureFor('crew-morale') };
        const before = state.sheet.resolve.now;
        const out = resolveEffects(state, [{ type: 'npc.kill', npc: 'ada' }], ctx);
        expect(out.effects).toContainEqual({ type: 'resolve', value: -CREW_MORALE_LOSS, source: 'crew-morale' });
        expect(out.state.sheet.resolve.now).toBe(before - CREW_MORALE_LOSS);
        state.npcs.ada.disposition = -1;
        const stranger = resolveEffects(state, [{ type: 'npc.kill', npc: 'ada' }], ctx);
        expect(stranger.effects.some(effect => effect.source === 'crew-morale')).toBe(false);
    });

    it('pressure-gauge: a critical failure while tinkering always draws an extra Calamity', () => {
        const count = sealed => sealed.criticalFailure.filter(effect => effect.type === 'calamity').length;
        const plain = sealChoice(proposal({ skill: 'tinker' }), makeCtx(makeState())).sealed;
        expect(count(seal('pressure-gauge', proposal({ skill: 'tinker' })).sealed)).toBe(count(plain) + 1);
        expect(count(seal('pressure-gauge', proposal()).sealed)).toBe(count(plain));
        const slots = seal('pressure-gauge', proposal({ skill: 'tinker' })).sealed.criticalFailure
            .filter(effect => effect.type === 'calamity').map(effect => effect.slot);
        expect(new Set(slots).size).toBe(slots.length);
    });

    it('masquerade: an exposed failure marks you as noticed for good and hardens social checks', () => {
        const state = makeState();
        const sealed = seal('masquerade', proposal({ stakes: ['exposure'] }), state).sealed;
        const mark = sealed.failure.find(effect => effect.type === 'mark');
        expect(mark).toMatchObject({ key: 'noticed', value: 1, max: 1 });
        applyEffect(state, mark);
        expect(markValue(state, 'noticed')).toBe(1);
        applyEffect(state, mark);
        expect(markValue(state, 'noticed')).toBe(1);
        expect(seal('masquerade', proposal({ skill: 'persuade' }), state).modifiers).toContainEqual({ source: 'masquerade', value: -10 });
        expect(seal('masquerade', proposal({ skill: 'stealth' }), state).modifiers.some(entry => entry.source === 'masquerade')).toBe(false);
        expect(seal('masquerade', proposal({ stakes: ['exposure'] }), state).sealed.failure.some(effect => effect.type === 'mark')).toBe(false);
    });

    it('momentum-flow: Momentum stacks to two', () => {
        const sealed = seal('momentum-flow', proposal()).sealed;
        const momentum = sealed.criticalSuccess.find(effect => effect.type === 'momentum');
        expect(momentum.stack).toBe(2);
        const state = makeState();
        applyEffect(state, momentum);
        applyEffect(state, momentum);
        applyEffect(state, momentum);
        const inspired = state.sheet.statuses.find(status => status.id === 'inspired');
        expect(inspired.stacks).toBe(2);
        expect(statusModifiers(state.sheet, 'stealth')).toContainEqual({ source: 'status:inspired', value: 20 });
        const plain = makeState();
        applyEffect(plain, { type: 'momentum' });
        applyEffect(plain, { type: 'momentum' });
        expect(statusModifiers(plain.sheet, 'stealth')).toContainEqual({ source: 'status:inspired', value: 10 });
    });

    it('exposure-clock: Supplies drop by 1 every 3 turns', () => {
        const ticks = [1, 2, 3, 4, 5, 6].map(turn => turnTickEffects(makeState({ turn }), {
            tierId: 'alley-cat', lengthId: 'standard', signature: signatureFor('exposure-clock'),
        }).filter(effect => effect.source === 'exposure-clock').length);
        expect(ticks).toEqual([0, 0, 1, 0, 0, 1]);
    });

    it('the-plan: Act 1 successes bank Prep, each spent once in Act 3 for +10', () => {
        const state = makeState();
        const sealed = seal('the-plan', proposal(), state).sealed;
        const bank = sealed.success.find(effect => effect.type === 'mark');
        expect(bank).toMatchObject({ key: 'prep', value: 1, max: PREP_MAX });
        for (let i = 0; i < 5; i++) applyEffect(state, bank);
        expect(markValue(state, 'prep')).toBe(PREP_MAX);
        expect(sealed.failure.some(effect => effect.type === 'mark')).toBe(false);

        state.act = 2;
        const middle = seal('the-plan', proposal(), state);
        expect(middle.sealed.success.some(effect => effect.type === 'mark')).toBe(false);
        state.act = 3;
        const plain = sealChoice(proposal(), makeCtx(state));
        const spend = seal('the-plan', proposal(), state);
        expect(spend.target).toBe(plain.target + 10);
        for (const row of Object.values(spend.sealed)) {
            expect(row[0]).toMatchObject({ type: 'mark', key: 'prep', value: -1 });
        }
        state.clocks.extra.marks.prep = 0;
        expect(seal('the-plan', proposal(), state).target).toBe(plain.target);
    });

    it('gentle-stakes: harm lands mostly on Resolve and Health 0 ends broken, not dead', () => {
        const rule = signatureFor('gentle-stakes');
        expect(rule.healthZeroEnding).toBe('broken');
        const plain = sealChoice(proposal({ risk: 'high' }), makeCtx(makeState())).sealed.failure;
        const gentle = seal('gentle-stakes', proposal({ risk: 'high' })).sealed.failure;
        const hit = row => -row.filter(effect => effect.type === 'health').reduce((sum, effect) => sum + effect.value, 0);
        expect(hit(gentle)).toBeLessThan(hit(plain));
        expect(gentle.some(effect => effect.source === 'gentle-stakes' && effect.type === 'resolve')).toBe(true);
        expect(rule.terms).toBe('This story cannot kill you. It can still end for good.');
    });
});

function windRound(signatureId, { encounterId = 'quay-wreckers', lowMax = false } = {}) {
    for (let i = 0; i < 60; i++) {
        const { game, state } = newGame({ signatureId, seedText: `toll-${i}`, party: { companion: 'beau' } });
        const rigged = clone(startBattle({ game, state }, encounterId));
        const pc = rigged.battle.actors.pc;
        if (lowMax) {
            rigged.sheet.health.max = 5;
            rigged.sheet.health.now = 5;
            if (rigged.battle.frame === 'fight') pc.hpMax = 5;
        }
        pc.hp = 1;
        pc.guard = 0;
        for (const intent of Object.values(rigged.battle.intents)) intent.targetId = 'pc';
        const choice = rigged.choices.offered.find(item => item.card.type === 'strike') ?? rigged.choices.offered[0];
        const out = tm.choose(rigged, game, { seq: rigged.seq, choiceId: choice.id });
        if (out.events.some(item => item.type === 'secondwind.spent')) return { game, rigged, out };
    }
    throw new Error('no Second Wind round found');
}

function zeroPc(state) {
    const rigged = clone(state);
    rigged.battle.actors.pc.hp = 1;
    rigged.battle.actors.pc.guard = 0;
    for (const intent of Object.values(rigged.battle.intents)) intent.targetId = 'pc';
    return rigged;
}

function twoWinds(signatureId) {
    for (let i = 0; i < 80; i++) {
        const { game, state } = newGame({ signatureId, seedText: `winds-${i}`, party: { companion: 'beau' } });
        const started = clone(startBattle({ game, state }, 'quay-wreckers'));
        started.sheet.secondWinds = 2;
        started.battle.actors.pc.secondWinds = 2;
        const first = zeroPc(started);
        const one = tm.choose(first, game, { seq: first.seq, choiceId: first.choices.offered[0].id });
        if (!one.events.some(item => item.type === 'secondwind.spent')) continue;
        let between = commit(first, one.events, game);
        if (between.mode !== 'battle') continue;
        if (between.phase === 'narrating') between = commit(between, tm.turnJob(between, game).events, game);
        const second = zeroPc(between);
        const two = tm.choose(second, game, { seq: second.seq, choiceId: second.choices.offered[0].id });
        if (!two.events.some(item => item.type === 'secondwind.spent')) continue;
        return started.sheet.health.max - commit(second, two.events, game).sheet.health.max;
    }
    throw new Error('no two-wind battle found');
}

const scarsOf = out => out.events.filter(item => item.type === 'effects.applied')
    .flatMap(item => item.data.effects).filter(effect => effect.type === 'scar.add');
const resolvedPc = out => out.events.find(item => item.type === 'battle.round-resolved').data.battle.actors.pc;

describe('Second Winds spent in battle', () => {
    it('charge the Grim Toll scar cost in the fight and on the sheet, before and after replay', () => {
        for (const [signatureId, cost] of [['grim-toll', 6], ['forbidden-knowledge', 4]]) {
            const { game, rigged, out } = windRound(signatureId);
            expect(resolvedPc(out).hpMax).toBe(rigged.battle.actors.pc.hpMax - cost);
            const scars = scarsOf(out);
            expect(scars).toHaveLength(1);
            expect(scars[0].maxHealthCost).toBe(cost === 4 ? undefined : cost);
            expect(out.after.sheet.health.max).toBe(rigged.sheet.health.max - cost);
            expect(commit(rigged, out.events, game).sheet.health.max).toBe(rigged.sheet.health.max - cost);
            expect(out.after.sheet.resolve.max).toBe(rigged.sheet.resolve.max);
        }
    });

    it('charge the Grim Toll scar when the wind restores Resolve, leaving the Resolve maximum alone', () => {
        const { game, rigged, out } = windRound('grim-toll', { encounterId: 'stair-faithful' });
        expect(rigged.battle.frame).toBe('showdown');
        expect(resolvedPc(out).hpMax).toBe(rigged.battle.actors.pc.hpMax);
        expect(scarsOf(out)[0]).toMatchObject({ group: 'social', maxHealthCost: 6 });
        const replayed = commit(rigged, out.events, game);
        expect(replayed.sheet.health.max).toBe(rigged.sheet.health.max - 6);
        expect(replayed.sheet.resolve.max).toBe(rigged.sheet.resolve.max);
    });

    it('never takes maximum Health below 1, and charges each further wind again', () => {
        const low = windRound('grim-toll', { lowMax: true });
        expect(resolvedPc(low.out).hpMax).toBe(1);
        expect(commit(low.rigged, low.out.events, low.game).sheet.health.max).toBe(1);

        expect(twoWinds('grim-toll')).toBe(12);
        expect(twoWinds('forbidden-knowledge')).toBe(8);
    });
});

describe('scarcity rest fee (BK08)', () => {
    it('subtracts restExtraSupplies from restLimit and exposes the fee on public advance state', async () => {
        const { restLimit } = await import('../src/boxes-and-kitties/rules/arc.js');
        const { publicCampaign } = await import('../src/boxes-and-kitties/store/public.js');
        const { game, state } = newGame({ signatureId: 'scarcity', seedText: 'bk08-rest' });
        const strapped = clone(state);
        strapped.sheet.supplies = 1;
        expect(restLimit(strapped, 1)).toBe(0);
        strapped.sheet.supplies = 2;
        expect(restLimit(strapped, 1)).toBe(1);
        const effects = boundaryEffects(strapped, { tierId: 'alley-cat', rest: 2, restExtraSupplies: 1 });
        expect(effects).toContainEqual(expect.objectContaining({ source: 'rest', type: 'supplies', value: -1 }));
        expect(effects).toContainEqual(expect.objectContaining({ source: 'scarcity', type: 'supplies', value: -1 }));
        strapped.phase = 'advancing';
        strapped.advance = { act: 1, done: false, rest: null, supplies: 2 };
        const view = publicCampaign({ id: 'c1', frozen: { genre: game.genreId, signature: 'scarcity' } }, { sealed: { signatureId: 'scarcity' } }, strapped);
        expect(view.state.advance.restExtraSupplies).toBe(1);
    });

    it('rejects typed free actions when a forced finale is due (BK07)', () => {
        const { game, state } = newGame({ seedText: 'bk07-finale', lengthId: 'standard' });
        const finale = clone(state);
        finale.turn = 31;
        finale.choices = { ...finale.choices, finale: true };
        expect(() => tm.choose(finale, game, { seq: finale.seq, freeAction: 'I nod.' })).toThrow(/finale/i);
    });
});
