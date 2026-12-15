import { describe, expect, it } from '@jest/globals';

import {
    battleTurns,
    encounterById,
    finishBattle,
    reportHash,
    resolveRound,
    rosterFor,
    threatBudget,
} from '../src/boxes-and-kitties/rules/battle.js';
import { enemyTarget, escalationLevel } from '../src/boxes-and-kitties/rules/battle-math.js';
import { clone, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { frameFor, framesFor } from '../src/boxes-and-kitties/rules/frames.js';
import { BATTLE_TIERS, MAX_ROUNDS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { publicBattle } from '../src/boxes-and-kitties/store/public-battle.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

function setup({ tierId = 'alley-cat', encounterId = 'quay-wreckers', companion = 'beau', seedText = 'rules', ...rest } = {}) {
    const { game, state } = newGame({ tierId, seedText, party: { companion }, ...rest });
    return { game, state: startBattle({ game, state }, encounterId) };
}

function roundWith(state, game, battle, card = { type: 'defend', skill: 'defence', band: 'standard', extra: [] }) {
    return resolveRound(battle, {
        card,
        sheet: state.sheet,
        tierId: game.tierId,
        ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn },
    });
}

const quay = encounterById(LANTERN_BELOW_WORLD, 'quay-wreckers');

describe('Boxes & Kitties battle rules', () => {
    it('sizes the foes to the threat budget for the tier, the act and the party', () => {
        expect(threatBudget({ tierId: 'housecat', act: 1, members: 1 })).toBe(5);
        expect(threatBudget({ tierId: 'alley-cat', act: 1, members: 1 })).toBe(6);
        expect(threatBudget({ tierId: 'ironcat', act: 2, members: 2 })).toBe(12);
        const names = units => units.map(unit => unit.name);
        expect(names(rosterFor(quay, { tierId: 'housecat', act: 1, members: 1 }))).toEqual(['Wrecker Captain']);
        expect(names(rosterFor(quay, { tierId: 'alley-cat', act: 1, members: 1 }))).toEqual(['Wrecker Captain', 'Wrecker']);
        expect(names(rosterFor(quay, { tierId: 'feral', act: 1, members: 1 }))).toEqual(['Wrecker Captain', 'Wrecker', 'Wrecker']);
    });

    it('counts a battle as one turn per three rounds, at least one', () => {
        expect([1, 3, 4, 6, 7, 10].map(battleTurns)).toEqual([1, 1, 2, 2, 3, 4]);
    });

    it('lets the Cosy Mystery genre fight only in showdowns and chases', () => {
        expect(framesFor('cosy-mystery')).toEqual(['showdown', 'chase']);
        expect(frameFor('fight', 'cosy-mystery')).toBe('showdown');
        expect(frameFor('fight', 'cosmic-horror')).toBe('fight');
    });

    it('escalates from round 7 (round 6 on Ironcat): Doom +1 a round and foes +5 to hit, stacking', () => {
        for (const tierId of ['alley-cat', 'ironcat']) {
            const { game, state } = setup({ tierId });
            const from = BATTLE_TIERS[tierId].escalationFrom;
            expect(from).toBe(tierId === 'ironcat' ? 6 : 7);
            const foe = Object.values(state.battle.actors).find(actor => actor.side === 'foe');
            const targets = [];
            for (const round of [from - 1, from, from + 1]) {
                const battle = clone(state.battle);
                battle.round = round;
                expect(escalationLevel(battle)).toBe(Math.max(0, round - from + 1));
                targets.push(enemyTarget({ battle, enemy: foe, defender: battle.actors.pc, tierId }).target);
                expect(roundWith(state, game, battle).log.escalation).toBe(round >= from ? 1 : 0);
            }
            expect(targets[1] - targets[0]).toBe(5);
            expect(targets[2] - targets[1]).toBe(5);
        }
    });

    it('breaks off after round 10, with the side holding more of its strength keeping the field', () => {
        const { game, state } = setup();
        const battle = clone(state.battle);
        battle.round = MAX_ROUNDS;
        const res = roundWith(state, game, battle);
        expect(res.end.result).toBe('broken-off');
        expect(['party', 'foe']).toContain(res.end.holds);
        expect(res.battle.result).toBe('broken-off');
        expect(res.battle.rounds).toBe(MAX_ROUNDS);
    });

    it('writes a deterministic, authoritative round report and hashes it', () => {
        const { game, state } = setup();
        const one = roundWith(state, game, state.battle);
        const two = roundWith(state, game, clone(state.battle));
        expect(two.report).toBe(one.report);
        expect(one.reportHash).toBe(reportHash(one.report));
        expect(one.reportHash).toBe(sha256Hex(one.report));
        const lines = one.report.split('\n');
        expect(lines[0]).toBe('<battle_round_outcome round="1" of="10" frame="fight" trust="authoritative">');
        expect(lines.at(-1)).toBe('</battle_round_outcome>');
        expect(lines[1].startsWith('ORDER: ')).toBe(true);
        expect(lines.some(line => line.startsWith('STANDING:'))).toBe(true);
        expect(lines.some(line => line.startsWith('NEXT:'))).toBe(true);
        expect(lines.some(line => /^1 \S/.test(line))).toBe(true);
    });

    it('keeps what the player says out of the maths', () => {
        const { game, state } = setup();
        const choiceId = state.choices.offered[0].id;
        const quiet = tm.choose(state, game, { seq: state.seq, choiceId });
        const loud = tm.choose(state, game, { seq: state.seq, choiceId, say: 'Have at you, you barnacled cowards!' });
        const round = result => result.events.find(entry => entry.type === 'battle.round-resolved').data;
        expect(round(loud).battle).toEqual(round(quiet).battle);
        expect(round(loud).report).toBe(round(quiet).report);
        expect(round(loud).report).not.toContain('barnacled');
    });

    it('takes stances only for members in the battle', () => {
        const { game, state } = setup();
        const choiceId = state.choices.offered[0].id;
        const ok = tm.choose(state, game, { seq: state.seq, choiceId, stances: { beau: 'protective' } });
        expect(ok.after.battle.actors.beau.stance).toBe('protective');
        expect(() => tm.choose(state, game, { seq: state.seq, choiceId, stances: { beau: 'reckless' } }))
            .toThrow(expect.objectContaining({ code: 'bad_stance' }));
        expect(() => tm.choose(state, game, { seq: state.seq, choiceId, stances: { pc: 'balanced' } }))
            .toThrow(expect.objectContaining({ code: 'bad_stance' }));
        const outside = newGame({ seedText: 'rules', party: { companion: 'beau' } });
        const exploring = outside.state;
        expect(() => tm.choose(exploring, outside.game, { seq: exploring.seq, choiceId: exploring.choices.offered[0].id, stances: { beau: 'balanced' } }))
            .toThrow(expect.objectContaining({ code: 'not_in_battle' }));
    });

    it('pays out each result as the rules table says', () => {
        const { state } = setup();
        const sheet = clone(state.sheet);
        sheet.supplies = 3;
        sheet.inventory.push({ key: 'k1', id: 'brass-lens', name: 'Brass spyglass', tags: ['tool'], bonus: { skill: 'notice', value: 10 }, uses: null });
        const pay = (result, extra = {}) => finishBattle(state.battle, { result, ...extra }, { sheet, tierId: 'alley-cat' }).effects;
        const types = effects => effects.map(effect => `${effect.type}:${effect.value ?? effect.id ?? effect.key ?? effect.item?.key}`);
        expect(types(pay('victory'))).toEqual(['objective:2', 'fact.reveal:lb-f1', 'item.add:battle-wrecker-gaff', 'flag.set:wreckers_scattered']);
        expect(types(pay('yielded'))).toEqual(['objective:2', 'flag.set:wreckers_yielded']);
        expect(types(pay('escaped'))).toEqual(['doom:1']);
        expect(pay('escaped', { noCost: true })).toEqual([]);
        expect(types(pay('captured'))).toEqual(['item.lose:k1', 'doom:2', 'supplies:-3', 'flag.set:taken_by_wreckers']);
        expect(types(pay('broken-off', { holds: 'party' }))).toEqual(['objective:1']);
        expect(types(pay('broken-off', { holds: 'foe' }))).toEqual(['doom:1']);
        expect(pay('defeat')).toEqual([]);
    });

    it('treats a member left behind on a lost fight by tier', () => {
        const { state } = setup();
        const battle = clone(state.battle);
        battle.actors.tam.hp = 0;
        battle.actors.tam.downed = { round: 3, dying: 0 };
        battle.leftBehind = ['tam'];
        const fate = tierId => finishBattle(battle, { result: 'escaped' }, { sheet: state.sheet, tierId });
        expect(fate('housecat').died).toEqual([]);
        expect(fate('housecat').injured.map(entry => entry.memberId)).toEqual(['tam']);
        for (const tierId of ['alley-cat', 'feral', 'ironcat']) {
            expect(fate(tierId).died).toEqual([{ memberId: 'tam', cause: 'left behind' }]);
        }
    });

    it('never kills in a Cosy Mystery showdown: a lost showdown breaks you instead', () => {
        let broken = 0;
        for (let i = 0; i < 12; i += 1) {
            const { game, state: opened } = setup({
                tierId: 'ironcat',
                encounterId: 'stair-faithful',
                seedText: `cosy-${i}`,
                signatureId: 'gentle-stakes',
                genreId: 'cosy-mystery',
                companion: null,
            });
            expect(opened.battle.frame).toBe('showdown');
            const state = clone(opened);
            state.sheet.resolve.now = 2;
            state.battle.actors.pc.hp = 2;
            const done = playBattle({ game, state }).state;
            expect(done.ending?.class).not.toBe('death');
            expect(done.party.fallen).toEqual([]);
            if (done.ending?.class === 'broken') broken += 1;
        }
        expect(broken).toBeGreaterThan(0);
    });

    it('projects likelyOrder, chaseLead, combat cues and closing battle snapshot while narrating', () => {
        const { game, state } = setup();
        const chaseBattle = clone(state.battle);
        chaseBattle.frame = 'chase';
        const pcName = chaseBattle.actors.pc.name;
        const beauName = chaseBattle.actors.beau.name;
        const captainName = chaseBattle.actors['e-wrecker-captain-1'].name;
        chaseBattle.lastReport = [
            '<battle_round_outcome round="1" of="6" frame="chase" trust="authoritative">',
            `ORDER: ${pcName}, ${beauName}, ${captainName}`,
            `1 ${pcName}: Strike on ${captainName}. roll 24 vs 65, SUCCESS. ${captainName} takes 4 harm.`,
            `2 ${beauName}: Brace. roll 31 vs 60, SUCCESS. ${beauName} gains 1 guard.`,
            `3 ${beauName}: Mend on ${pcName}. roll 20 vs 70, SUCCESS. ${pcName} heals 3 health.`,
            '</battle_round_outcome>',
        ].join('\n');
        const pub = publicBattle(chaseBattle, { partyMembers: state.party?.members });
        expect(Array.isArray(pub.likelyOrder)).toBe(true);
        expect(pub.likelyOrder.length).toBeGreaterThan(1);
        expect(pub.chaseLead).toEqual(expect.objectContaining({
            partyPct: expect.any(Number),
            foePct: expect.any(Number),
            diffPct: expect.any(Number),
        }));
        expect(pub.cues).toEqual({
            'e-wrecker-captain-1': 'hit',
            beau: 'guard',
            pc: 'heal',
        });

        const ended = reduce({ ...state, current: {} }, {
            seq: state.seq + 1,
            type: 'battle.ended',
            data: {
                result: 'victory',
                report: chaseBattle.lastReport,
                effects: [],
                turnsUsed: 1,
            },
        });
        expect(ended.battle).toBeNull();
        expect(ended.current.battleClose.snapshot.result).toBe('victory');
        const campaign = {
            id: game.campaignId,
            title: 'Test Battle',
            tierId: game.tierId,
            genreId: game.genreId,
            signatureId: game.signatureId,
            frozen: { gm: { id: 'beau', name: 'Beau' } },
        };
        const narrating = { ...ended, phase: 'narrating' };
        const viewWhileStreaming = publicCampaign(campaign, LANTERN_BELOW_WORLD, narrating);
        expect(viewWhileStreaming.state.battleClose).toBeTruthy();
        expect(viewWhileStreaming.state.battleClose.result).toBe('victory');
        expect(viewWhileStreaming.state.battleClose.actors.length).toBeGreaterThan(0);

        const settled = { ...ended, phase: 'ready' };
        const viewAfterStream = publicCampaign(campaign, LANTERN_BELOW_WORLD, settled);
        expect(viewAfterStream.state.battleClose).toBeNull();
    });
});
