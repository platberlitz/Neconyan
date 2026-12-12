import fs from 'node:fs';

import { describe, expect, it } from '@jest/globals';

import { reportHash } from '../src/boxes-and-kitties/rules/battle.js';
import { STANCES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { readBattleBlock } from '../src/boxes-and-kitties/prompts/battle-block.js';
import { battleTemplate } from '../src/boxes-and-kitties/templates/battle-narration.js';
import { battlePick, newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

// Pins 200 resolved battle rounds: the card taken, the stances given and the
// sealed report each round writes. Regenerate with BK_WRITE_BATTLE_ROUNDS=1
// only when a rules change is meant to move the numbers.
const FIXTURE = new URL('./fixtures/boxes-and-kitties/battle-rounds.json', import.meta.url);
const TARGET_ROUNDS = 200;

const CASES = [];
for (const tierId of ['housecat', 'alley-cat', 'feral', 'ironcat']) {
    for (const encounterId of ['quay-wreckers', 'stair-faithful', 'cave-pursuit']) {
        for (const companion of ['beau', 'bella']) {
            for (const take of [1, 2]) {
                CASES.push({ tierId, encounterId, companion, seedText: `rounds-${tierId}-${encounterId}-${companion}-${take}` });
            }
        }
    }
}

function stancesFor(state, round) {
    const members = Object.values(state.battle.actors).filter(actor => actor.kind === 'member' && !actor.out);
    if (!members.length || round % 2) return undefined;
    return Object.fromEntries(members.map((member, index) => [member.id, STANCES[(round + index) % STANCES.length]]));
}

function play(entry, script = null) {
    const { game, state } = newGame({ tierId: entry.tierId, seedText: entry.seedText, party: { companion: entry.companion } });
    const rounds = [];
    let stances = null;
    const pick = current => {
        const scripted = script?.[rounds.length];
        stances = scripted ? scripted.stances ?? null : stancesFor(current, current.battle.round) ?? null;
        const choiceId = scripted ? scripted.choiceId : battlePick(current).choiceId;
        return { choiceId, ...(stances ? { stances } : {}) };
    };
    const onRound = (result, after) => {
        const resolved = result.events.find(item => item.type === 'battle.round-resolved');
        const locked = result.events.find(item => item.type === 'choice.locked');
        const ended = after.mode !== 'battle' ? after.battles.at(-1)?.result ?? null : null;
        rounds.push({
            round: resolved.data.round,
            choiceId: locked.data.choiceId,
            ...(stances ? { stances } : {}),
            reportHash: resolved.data.reportHash,
            report: resolved.data.report,
            result: ended,
        });
    };
    const maxRounds = script ? script.length : 30;
    try {
        playBattle({ game, state: startBattle({ game, state }, entry.encounterId) }, { pick, onRound, maxRounds });
    } catch (error) {
        // A script cut short at the 200th round stops the replay there.
        if (!script || rounds.length !== script.length) throw error;
    }
    return rounds;
}

function build() {
    const battles = [];
    let total = 0;
    for (const entry of CASES) {
        if (total >= TARGET_ROUNDS) break;
        const rounds = play(entry).slice(0, TARGET_ROUNDS - total);
        total += rounds.length;
        battles.push({
            ...entry,
            rounds: rounds.map(({ report, result, ...round }) => round),
            lastReport: rounds.at(-1).report,
            result: rounds.at(-1).result,
        });
    }
    return { schema: 'bk.battle-rounds/1', rounds: total, battles };
}

if (process.env.BK_WRITE_BATTLE_ROUNDS === '1') {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(build(), null, 4)}\n`);
}

const DATA = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

describe('Boxes & Kitties battle rounds fixture', () => {
    it('holds 200 resolved rounds across tiers, frames and both house GMs', () => {
        expect(DATA.schema).toBe('bk.battle-rounds/1');
        expect(DATA.rounds).toBe(TARGET_ROUNDS);
        expect(DATA.battles.reduce((sum, battle) => sum + battle.rounds.length, 0)).toBe(TARGET_ROUNDS);
        expect(new Set(DATA.battles.map(battle => battle.tierId)).size).toBeGreaterThanOrEqual(3);
        expect(new Set(DATA.battles.map(battle => battle.encounterId)).size).toBe(3);
        expect(DATA.battles.some(battle => battle.rounds.some(round => round.stances))).toBe(true);
    });

    it('replays every round to the same sealed report', () => {
        for (const battle of DATA.battles) {
            const rounds = play(battle, battle.rounds);
            expect(rounds.map(round => round.reportHash)).toEqual(battle.rounds.map(round => round.reportHash));
            expect(rounds.map(round => round.round)).toEqual(battle.rounds.map(round => round.round));
            const last = rounds.at(-1);
            expect(last.report).toBe(battle.lastReport);
            expect(reportHash(last.report)).toBe(last.reportHash);
            expect(last.result ?? null).toBe(battle.result ?? last.result ?? null);
        }
    });

    it('writes a block the narrator and the template can read for every last round', () => {
        for (const battle of DATA.battles) {
            const block = readBattleBlock(battle.lastReport);
            expect(block).not.toBeNull();
            expect(block.round).toBe(battle.rounds.at(-1).round);
            expect(block.actions.length).toBeGreaterThan(0);
            const { text } = battleTemplate(battle.lastReport, { pcName: 'Pip' });
            for (const item of block.mustShow) expect(text).toContain(item);
        }
    });
});
