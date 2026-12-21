// Battle rules in bulk: thousands of seeded battles through the pure turn
// machine, with no model anywhere in the loop. Each battle is checked as it
// runs: it ends inside ten rounds, escalation lands on time, showdowns and
// chases never kill, and the fallen and the injured stay that way.
import assert from 'node:assert/strict';
import test from 'node:test';

import { canonicalJson, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { joinParty } from '../src/boxes-and-kitties/rules/party.js';
import { BATTLE_OUTCOMES, BATTLE_TIERS, MAX_ROUNDS } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { battlePick, newGame, playBattle, playCampaign, PLAYERS, seedFrom, startBattle } from './boxes-and-kitties-play-harness.js';

const ENCOUNTERS = Object.freeze(['quay-wreckers', 'stair-faithful', 'cave-pursuit']);
const COMPANIONS = Object.freeze([null, 'beau', 'bella']);
const ARCHETYPES = Object.freeze(['scout', 'bruiser', 'scholar']);
const SEEDS_PER_CELL = 45;
const COSY = Object.freeze({ genreId: 'cosy-mystery', signatureId: 'gentle-stakes' });

/** A blind player: any card on offer, picked from a hash of the moment. */
function randomPick(state) {
    const offered = state.choices.offered;
    const digest = seedFrom(`${state.seq}|${state.battle?.round}|${offered.length}`);
    return { choiceId: offered[parseInt(digest.slice(0, 8), 16) % offered.length].id };
}

function eventsOf(result, type) {
    return result.events.filter(item => item.type === type);
}

/** Plays one battle and checks every round as it resolves. */
function playChecked({ tierId, encounterId, companion, archetype, seedText, pick, cosy = false }) {
    const setup = newGame({ tierId, seedText, archetype, party: { companion }, ...(cosy ? COSY : {}) });
    let state = startBattle(setup, encounterId);
    const frame = state.battle.frame;
    const escalationFrom = state.battle.escalationFrom;
    const fallen = new Set();
    const injuries = {};
    const problems = [];
    let doomFromEscalation = 0;
    let rounds = 0;

    const onRound = (result, after) => {
        const resolved = eventsOf(result, 'battle.round-resolved')[0];
        if (!resolved) {
            problems.push('a round resolved without battle.round-resolved');
            return;
        }
        const round = resolved.data.round;
        rounds = Math.max(rounds, round);
        if (round > MAX_ROUNDS) problems.push(`round ${round} past the cap`);
        const doom = eventsOf(result, 'effects.applied')
            .flatMap(item => item.data.effects)
            .filter(effect => effect.type === 'doom' && effect.source === 'escalation')
            .reduce((sum, effect) => sum + effect.value, 0);
        const expected = round >= escalationFrom ? 1 : 0;
        if (doom !== expected) problems.push(`round ${round}: escalation doom ${doom}, expected ${expected}`);
        doomFromEscalation += doom;
        if (!/^<battle_round_outcome round="\d+" of="10" frame="[a-z]+" trust="authoritative">/.test(resolved.data.report)) {
            problems.push('report block is malformed');
        }
        if (resolved.data.reportHash !== sha256Hex(resolved.data.report)) problems.push('report hash does not match');
        for (const died of eventsOf(result, 'ally.died')) fallen.add(died.data.memberId);
        for (const id of fallen) {
            if (after.party.active.includes(id) || after.party.reserve.includes(id) || after.party.members[id]) {
                problems.push(`${id} came back after falling`);
            }
        }
        for (const [id, member] of Object.entries(after.party.members)) {
            const count = member.injuries.length;
            if (count < (injuries[id] ?? 0)) problems.push(`${id} lost an injury`);
            injuries[id] = count;
        }
        if (after.sheet.health.now < 0 || after.sheet.health.now > after.sheet.health.max) problems.push('health out of range');
        if (after.sheet.resolve.now < 0 || after.sheet.resolve.now > after.sheet.resolve.max) problems.push('resolve out of range');
    };

    const played = playBattle({ game: setup.game, state }, { pick, onRound, maxRounds: MAX_ROUNDS + 1 });
    state = played.state;
    const summary = state.battles.at(-1) ?? null;
    return { state, frame, summary, fallen, problems, doomFromEscalation, rounds, game: setup.game };
}

function scenarios() {
    const list = [];
    for (const tierId of TIER_ORDER) {
        for (const encounterId of ENCOUNTERS) {
            for (const companion of COMPANIONS) {
                for (let i = 0; i < SEEDS_PER_CELL; i += 1) {
                    list.push({
                        tierId,
                        encounterId,
                        companion,
                        archetype: ARCHETYPES[i % ARCHETYPES.length],
                        seedText: `battle-node|${tierId}|${encounterId}|${companion}|${i}`,
                        pick: i % 4 === 3 ? randomPick : battlePick,
                        cosy: false,
                    });
                }
            }
        }
        for (const encounterId of ENCOUNTERS) {
            for (let i = 0; i < SEEDS_PER_CELL; i += 1) {
                list.push({
                    tierId,
                    encounterId,
                    companion: i % 2 ? 'bella' : null,
                    archetype: ARCHETYPES[i % ARCHETYPES.length],
                    seedText: `battle-node|cosy|${tierId}|${encounterId}|${i}`,
                    pick: i % 3 === 2 ? randomPick : battlePick,
                    cosy: true,
                });
            }
        }
    }
    return list;
}

const RUNS = scenarios().map(scenario => ({ scenario, run: playChecked(scenario) }));

test('plays more than two thousand seeded battles', () => {
    assert.ok(RUNS.length >= 2000, `only ${RUNS.length} battles`);
});

test('no battle sticks: every one ends inside ten rounds with a known result', () => {
    for (const { scenario, run } of RUNS) {
        if (run.state.status !== 'active') {
            assert.ok(run.state.ending, `${scenario.seedText}: sealed without an ending`);
            continue;
        }
        assert.equal(run.state.mode, 'exploration', scenario.seedText);
        assert.equal(run.state.battle, null, scenario.seedText);
        assert.ok(run.summary, `${scenario.seedText}: no battle summary`);
        assert.ok(BATTLE_OUTCOMES.includes(run.summary.result), `${scenario.seedText}: ${run.summary.result}`);
        assert.ok(run.summary.rounds >= 1 && run.summary.rounds <= MAX_ROUNDS, `${scenario.seedText}: ${run.summary.rounds} rounds`);
        assert.equal(run.state.phase, 'awaiting-choice', scenario.seedText);
    }
});

test('every round passes its own checks: escalation, report block, ranges, permanence', () => {
    const failing = RUNS.filter(({ run }) => run.problems.length);
    assert.deepEqual(failing.slice(0, 5).map(({ scenario, run }) => [scenario.seedText, run.problems]), []);
});

test('escalation starts on round seven, round six on Ironcat, and adds Doom every round after', () => {
    for (const tierId of TIER_ORDER) {
        const from = BATTLE_TIERS[tierId].escalationFrom;
        const runs = RUNS.filter(({ scenario }) => scenario.tierId === tierId);
        if (tierId !== 'housecat') assert.ok(runs.some(({ run }) => run.rounds >= from), `${tierId}: no battle reached escalation`);
        for (const { scenario, run } of runs) {
            assert.equal(run.doomFromEscalation, Math.max(0, run.rounds - from + 1), scenario.seedText);
        }
    }
});

test('showdowns and chases never kill the player or a party member', () => {
    for (const { scenario, run } of RUNS) {
        if (run.frame === 'fight') continue;
        assert.notEqual(run.state.ending?.class, 'death', scenario.seedText);
        assert.equal(run.fallen.size, 0, scenario.seedText);
        assert.equal(run.state.party.fallen.length, 0, scenario.seedText);
    }
});

test('Cosy Mystery battles never fight and never kill', () => {
    const cosy = RUNS.filter(({ scenario }) => scenario.cosy);
    assert.ok(cosy.length > 0);
    for (const { scenario, run } of cosy) {
        assert.notEqual(run.frame, 'fight', scenario.seedText);
        assert.notEqual(run.state.ending?.class, 'death', scenario.seedText);
        assert.equal(run.state.party.fallen.length, 0, scenario.seedText);
    }
});

test('fights can cost lives on Feral and Ironcat, and the fallen are recorded for good', () => {
    for (const tierId of ['feral', 'ironcat']) {
        const deaths = RUNS.filter(({ scenario, run }) => scenario.tierId === tierId && run.state.party.fallen.length);
        assert.ok(deaths.length > 0, `${tierId}: nobody ever fell`);
        for (const { run } of deaths) {
            for (const entry of run.state.party.fallen) {
                assert.ok(entry.cause, 'a fallen member keeps a cause');
                assert.equal(run.state.party.members[entry.id], undefined);
                const member = { id: entry.id, name: entry.name, role: entry.role, injuries: [], status: 'reserve' };
                const again = joinParty(run.state.party, member);
                assert.ok(!again.active.includes(entry.id) && !again.reserve.includes(entry.id), 'the fallen cannot rejoin');
            }
        }
    }
});

test('Housecat never kills a party member', () => {
    for (const { scenario, run } of RUNS) {
        if (scenario.tierId === 'housecat') assert.equal(run.state.party.fallen.length, 0, scenario.seedText);
    }
});

test('battles replay byte for byte from the same seed', () => {
    for (const { scenario, run } of RUNS.filter((_, index) => index % 50 === 0)) {
        const again = playChecked(scenario);
        assert.equal(sha256Hex(canonicalJson(again.state)), sha256Hex(canonicalJson(run.state)), scenario.seedText);
    }
});

test('narration is the template: no model takes part in any round', () => {
    for (const { run } of RUNS.slice(0, 200)) {
        for (const turn of run.state.turns) assert.equal(turn.narrationSource, 'template');
    }
});

test('a battle moves the campaign clock on by one turn per three rounds', () => {
    for (const { scenario, run } of RUNS) {
        if (run.state.status !== 'active') continue;
        assert.equal(run.state.turn, 1 + Math.max(1, Math.ceil(run.summary.rounds / 3)), scenario.seedText);
    }
});

test('fighters play whole campaigns through every battle on offer', () => {
    const tally = {};
    for (const tierId of TIER_ORDER) {
        for (let i = 0; i < 12; i += 1) {
            const cosy = i % 4 === 3;
            const setup = newGame({
                tierId,
                seedText: `battle-node|campaign|${tierId}|${i}`,
                archetype: ARCHETYPES[i % ARCHETYPES.length],
                party: { companion: COMPANIONS[i % COMPANIONS.length] },
                ...(cosy ? COSY : {}),
            });
            const state = playCampaign(setup, PLAYERS.fighter);
            assert.notEqual(state.status, 'active');
            assert.ok(state.ending, `${tierId} ${i}: no ending`);
            if (cosy) assert.notEqual(state.ending.class, 'death');
            assert.ok(state.battles.length > 0, `${tierId} ${i}: no battle was fought`);
            for (const battle of state.battles) assert.ok(BATTLE_OUTCOMES.includes(battle.result));
            tally[state.ending.class] = (tally[state.ending.class] ?? 0) + 1;
        }
    }
    console.log('fighter campaigns', JSON.stringify(tally));
});
