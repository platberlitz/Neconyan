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
import { buildFreeBattleChoice } from '../src/boxes-and-kitties/rules/battle-deck.js';
import { enemyTarget, escalationLevel, hasBattleStatus, partyOutcome } from '../src/boxes-and-kitties/rules/battle-math.js';
import { clone, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { frameFor, framesFor } from '../src/boxes-and-kitties/rules/frames.js';
import { stockPowers } from '../src/boxes-and-kitties/rules/powers.js';
import { BATTLE_TIERS, MAX_ROUNDS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { publicBattle } from '../src/boxes-and-kitties/store/public-battle.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { commit, newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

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

function pcAction(res) {
    return res.log.actions.find(entry => entry.actorId === 'pc');
}

function volley() {
    return { ...clone(stockPowers('high-fantasy').find(card => card.name === 'Dragonfire Volley')), id: 'dragonfire-volley' };
}

describe('Boxes & Kitties battle accounting', () => {
    it('lands one area power check on every visible foe still up, charging it once', () => {
        const { game, state } = setup({ tierId: 'feral' });
        const battle = clone(state.battle);
        const power = volley();
        battle.actors.pc.powers = [power];
        battle.actors.pc.resource.cur = power.cost;
        const foes = Object.values(battle.actors).filter(actor => actor.side === 'foe');
        expect(foes.length).toBeGreaterThanOrEqual(3);
        foes[2].statuses.push({ id: 'hidden', rounds: 2, since: 1 });
        for (let turn = 1; turn < 60; turn++) {
            const res = resolveRound(battle, {
                card: { type: 'power', powerId: power.id, targetId: foes[0].id },
                sheet: state.sheet,
                tierId: game.tierId,
                ctx: { seed: game.seed, campaignId: game.campaignId, turn },
            });
            const entry = res.log.actions.find(item => item.powerId === power.id);
            if (!entry || partyOutcome(entry.roll, entry.target, game.tierId).key !== 'success') continue;
            const after = res.battle.actors;
            const idle = resolveRound(battle, {
                card: { type: 'defend', skill: 'defence', band: 'standard', extra: [] },
                sheet: state.sheet,
                tierId: game.tierId,
                ctx: { seed: game.seed, campaignId: game.campaignId, turn },
            });
            expect(after.pc.resource.cur).toBe(idle.battle.actors.pc.resource.cur - power.cost);
            expect(after.pc.cooldowns[power.id]).toBe(power.cooldown);
            expect(entry.detail).toContain(`${foes[0].name}: `);
            expect(entry.detail).toContain(`${foes[1].name}: `);
            expect(entry.detail).not.toContain(`${foes[2].name}: `);
            const hits = res.log.actions.filter(item => item.powerId === power.id);
            expect(hits).toHaveLength(1);
            expect(entry.detail).toMatch(new RegExp(`^${foes[0].name}: [^;]*harm[^;]*; ${foes[1].name}: [^;]*harm`));
            expect(entry.harm).toBeGreaterThan(0);
            return;
        }
        throw new Error('no plain success found for the area power');
    });

    it('keeps a single-target power and a failed area power on one foe', () => {
        const { game, state } = setup({ tierId: 'feral' });
        const battle = clone(state.battle);
        const area = volley();
        const single = { ...volley(), id: 'single-volley', target: 'single' };
        battle.actors.pc.powers = [area, single];
        const foes = Object.values(battle.actors).filter(actor => actor.side === 'foe');
        const failedDetails = [];
        const singleDetails = [];
        for (let turn = 1; turn < 80; turn++) {
            const ctx = { seed: game.seed, campaignId: game.campaignId, turn };
            const tryArea = resolveRound(battle, { card: { type: 'power', powerId: area.id, targetId: foes[0].id }, sheet: state.sheet, tierId: game.tierId, ctx });
            const areaEntry = tryArea.log.actions.find(item => item.powerId === area.id);
            if (areaEntry && partyOutcome(areaEntry.roll, areaEntry.target, game.tierId).key === 'failure') failedDetails.push(areaEntry.detail ?? null);
            const trySingle = resolveRound(battle, { card: { type: 'power', powerId: single.id, targetId: foes[0].id }, sheet: state.sheet, tierId: game.tierId, ctx });
            const singleEntry = trySingle.log.actions.find(item => item.powerId === single.id);
            if (singleEntry && partyOutcome(singleEntry.roll, singleEntry.target, game.tierId).key === 'success') singleDetails.push(singleEntry.detail);
        }
        expect(failedDetails.length).toBeGreaterThan(0);
        expect(failedDetails.every(detail => detail === null)).toBe(true);
        expect(singleDetails.length).toBeGreaterThan(0);
        expect(singleDetails.every(detail => /harm/.test(detail) && !detail.includes(`${foes[1].name}: `))).toBe(true);
    });

    it('spends no battle item that cannot help in this frame', () => {
        const seen = {};
        for (const frame of ['fight', 'chase', 'showdown']) {
            const { game, state } = setup();
            const sheet = clone(state.sheet);
            sheet.inventory = [{ key: 'dressing', name: 'Field dressing', consumable: 'heal-8', uses: 2, tags: ['consumable'] }];
            const battle = clone(state.battle);
            battle.frame = frame;
            battle.actors.pc.hp = Math.max(1, battle.actors.pc.hp - 9);
            const res = resolveRound(battle, {
                card: { type: 'item', itemKey: 'dressing', noCheck: true },
                sheet,
                tierId: game.tierId,
                ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn },
            });
            const used = (res.log.sheetEffects ?? []).filter(effect => effect.type === 'item.use').length;
            seen[frame] = [used, pcAction(res).detail.replace(/\d+/g, 'N')];
        }
        expect(seen).toEqual({
            fight: [1, 'uses Field dressing, recovers N'],
            chase: [0, 'Field dressing is no use here'],
            showdown: [0, 'Field dressing is no use here'],
        });
    });

    it('rolls every checked free move against the call-out penalty it showed', () => {
        const { game, state } = setup();
        const battle = clone(state.battle);
        battle.objective = { label: 'Cut the ropes', text: 'Cut the ropes', skill: 'athletics', band: 'standard', need: 2, progress: 0, done: false };
        const pc = battle.actors.pc;
        const power = pc.powers.find(card => !(card.kind === 'attack' && card.range === 'close') && card.target !== 'area');
        expect(power).toBeTruthy();
        const drafts = {
            strike: { archetype: 'strike', skill: 'melee' },
            power: { archetype: 'power', powerId: power.id },
            defend: { archetype: 'defend' },
            coordinate: { archetype: 'coordinate' },
            reposition: { archetype: 'reposition' },
            objective: { archetype: 'objective' },
            retreat: { archetype: 'retreat' },
        };
        for (const [name, draft] of Object.entries(drafts)) {
            const plain = buildFreeBattleChoice({ battle, sheet: state.sheet, tierId: game.tierId, draft, rawText: name });
            const penalised = buildFreeBattleChoice({ battle, sheet: state.sheet, tierId: game.tierId, draft, rawText: name, calloutPenalty: -20 });
            expect([name, penalised.card.type]).toEqual([name, name]);
            expect([name, penalised.target < plain.target]).toEqual([name, true]);
            const res = resolveRound(battle, {
                card: penalised.card,
                sheet: state.sheet,
                tierId: game.tierId,
                ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn },
            });
            expect([name, pcAction(res).target]).toEqual([name, penalised.target]);
        }
        const item = buildFreeBattleChoice({
            battle,
            sheet: { ...state.sheet, inventory: [{ key: 'dressing', name: 'Field dressing', consumable: 'heal-8', uses: 1 }] },
            tierId: game.tierId,
            draft: { archetype: 'item', itemKey: 'dressing' },
            calloutPenalty: -20,
        });
        expect(item.card.extra).toBeUndefined();
        expect(item.chance).toBe(100);
    });

    it('reports Advantage only when a reposition actually grants it', () => {
        const seen = new Map();
        for (const frame of ['showdown', 'fight']) {
            const { game, state } = setup();
            for (let turn = 1; turn < 120; turn++) {
                const battle = clone(state.battle);
                battle.frame = frame;
                const res = resolveRound(battle, {
                    card: { type: 'reposition', skill: 'athletics', to: 'close' },
                    sheet: state.sheet,
                    tierId: game.tierId,
                    ctx: { seed: game.seed, campaignId: game.campaignId, turn },
                });
                const entry = pcAction(res);
                const key = partyOutcome(entry.roll, entry.target, game.tierId).key;
                if (key !== 'partial' && key !== 'success') continue;
                const advantage = hasBattleStatus(res.battle.actors.pc, 'advantage');
                const outcomes = seen.get(`${frame}:${key}`) ?? new Set();
                outcomes.add(`${advantage}|${entry.detail}`);
                seen.set(`${frame}:${key}`, outcomes);
            }
        }
        expect(Object.fromEntries([...seen].sort().map(([name, outcomes]) => [name, [...outcomes]]))).toEqual({
            'fight:partial': ['false|now at close'],
            'fight:success': ['true|now at close, Advantage'],
            'showdown:partial': ['false|no edge gained'],
            'showdown:success': ['true|Advantage'],
        });

        const { game, state } = setup();
        const pinned = clone(state.battle);
        pinned.actors.pc.statuses.push({ id: 'pinned', rounds: 2, since: 1 });
        const res = resolveRound(pinned, {
            card: { type: 'reposition', skill: 'athletics', to: 'close' },
            sheet: state.sheet,
            tierId: game.tierId,
            ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn },
        });
        expect(hasBattleStatus(res.battle.actors.pc, 'advantage')).toBe(false);
        expect(res.battle.actors.pc.position).toBe(pinned.actors.pc.position);
        expect(String(pcAction(res).detail ?? '')).not.toContain('Advantage');
    });

    it('closes a battle that Doom ends mid-fight on the round actually played', () => {
        const { game, state } = setup();
        const rigged = clone(state);
        rigged.battle.round = rigged.battle.escalationFrom;
        rigged.clocks.doom.now = rigged.clocks.doom.max - 1;
        for (const actor of Object.values(rigged.battle.actors)) {
            actor.hp = actor.hpMax = 999;
        }
        const defend = rigged.choices.offered.find(choice => choice.card.type === 'defend');
        const out = tm.choose(rigged, game, { seq: rigged.seq, choiceId: defend.id });
        const ended = out.events.filter(item => item.type === 'battle.ended');
        expect(ended).toHaveLength(1);
        expect(ended[0].data).toMatchObject({ result: 'defeat', rounds: rigged.battle.escalationFrom });
        expect(out.events.some(item => item.type === 'ending.triggered')).toBe(true);
        expect(out.battle).toMatchObject({ round: rigged.battle.escalationFrom, result: 'defeat' });
        const replayed = commit(rigged, out.events, game);
        expect(replayed.current.battleClose.snapshot.round).toBe(rigged.battle.escalationFrom);
        expect(replayed.battles.at(-1).rounds).toBe(rigged.battle.escalationFrom);
        expect(out.after.current.battleClose.snapshot.round).toBe(rigged.battle.escalationFrom);
    });

    it('closes an ordinary battle on its last round too', () => {
        const { game, state } = setup();
        let last = null;
        const played = playBattle({ game, state }, { onRound: result => { last = result; } });
        const ended = last.events.find(item => item.type === 'battle.ended');
        expect(ended).toBeTruthy();
        expect(last.battle.result).toBe(ended.data.result);
        expect(last.after.current?.battleClose?.snapshot?.round ?? ended.data.rounds).toBe(ended.data.rounds);
        expect(played.state.battles.at(-1).rounds).toBe(ended.data.rounds);
    });
});
