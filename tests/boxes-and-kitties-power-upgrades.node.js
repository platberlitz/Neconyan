// Power upgrades at levels 3, 6 and 9 (plan 9.5 and P6): code works out the
// options, every option passes the powers checker with the levelled budget,
// Devastating comes only from level 6 and only once, a character with no
// powers is offered nothing, the pick is the existing power.upgraded event,
// and the next battle uses the upgraded card.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createBattle, PC_ID } from '../src/boxes-and-kitties/rules/battle.js';
import { budgetFor, sheetFits } from '../src/boxes-and-kitties/rules/powers.js';
import { powerUpgradeEvent, powerUpgradeOptions, upgradeBudget, upgradeFits, upgradePoints } from '../src/boxes-and-kitties/rules/power-upgrades.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { levelsEnabledData } from '../src/boxes-and-kitties/rules/levels-flow.js';
import { PARTY_HARM } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/pre-sheet-campaign.json', import.meta.url), 'utf8'));

const card = (id, extra = {}) => ({
    schema: 'bk.power/1', id, name: `Power ${id}`, description: '', source: 'stock', tags: { domain: 'martial', school: null, loreRef: null },
    kind: 'attack', skill: 'melee', band: 'light', target: 'single', range: 'close', frames: [], cost: 1, cooldown: 1, rider: null,
    drawback: { kind: 'recoil', note: null }, outside: { asChoice: false, bonus: 0 }, points: 1, groundedIn: null, clampNotes: [], order: 0, ...extra,
});

function levelled(level, cards, { tierId = 'alley-cat', pending = 1 } = {}) {
    let state = structuredClone(golden.state);
    state.tierId = tierId;
    state.lengthId = 'epic';
    state = applyPreview(state, [{ type: 'levels.enabled', turn: state.turn, data: levelsEnabledData() }]);
    state.levels.level = level;
    state.levels.pendingPowerUpgrades = pending;
    state.powers = { cards, hash: null, budget: budgetFor(tierId), notes: [], earned: 0 };
    return state;
}

const optionIds = (state, id) => powerUpgradeOptions(state).find(entry => entry.cardId === id)?.options.map(option => option.id) ?? [];

test('every option passes the powers checker against the budget raised for the level', () => {
    const cards = [card('a'), card('b', { kind: 'guard', skill: 'defence', target: 'ally', range: 'mid', drawback: { kind: 'exposed', note: null } }), card('c', { kind: 'control', rider: { status: 'pinned', rounds: 1 } })];
    const state = levelled(3, cards);
    const offered = powerUpgradeOptions(state);
    assert.equal(offered.length, 3);
    const budget = upgradeBudget('alley-cat', { taken: 1, level: 3 });
    assert.equal(budget.points, budgetFor('alley-cat').points + 1);
    for (const entry of offered) {
        assert.ok(entry.options.length > 0, entry.cardId);
        for (const option of entry.options) {
            const next = cards.map(other => (other.id === entry.cardId ? option.card : other));
            assert.ok(sheetFits(next, budget), `${entry.cardId} ${option.id}`);
            assert.equal(option.card.points, upgradePoints(option.card));
            assert.ok(option.label && option.line);
        }
    }
    // Light cards at the lowest cost: stronger, quicker or a rider; nothing cheaper.
    for (const id of ['a', 'b', 'c']) assert.deepEqual(optionIds(state, id), ['band', 'cooldown', 'rider'], id);
    assert.equal(powerUpgradeEvent(state, 'c', 'rider').card.rider.rounds, 2, 'a one-round rider lasts a round longer');
    assert.equal(powerUpgradeEvent(state, 'a', 'rider').card.rider.status, 'exposed', 'a card without a rider takes its kind\'s');
    // A tight budget leaves out what does not fit.
    const tight = levelled(3, cards, { tierId: 'ironcat' });
    for (const entry of powerUpgradeOptions(tight)) {
        for (const option of entry.options) assert.ok(sheetFits(cards.map(other => (other.id === entry.cardId ? option.card : other)), upgradeBudget('ironcat', { taken: 1, level: 3 })));
    }
});

test('Devastating comes only from level 6, only once, never on a heal', () => {
    const heavy = card('h', { band: 'heavy', cost: 3, cooldown: 2 });
    const before = levelled(5, [heavy]);
    assert.ok(!optionIds(before, 'h').includes('band'), 'not before level 6');
    const six = levelled(6, [heavy]);
    const event = powerUpgradeEvent(six, 'h', 'band');
    assert.equal(event.card.band, 'devastating');
    assert.ok(event.card.cooldown >= 3 && event.card.cost >= 3);
    assert.ok(upgradeFits([event.card], upgradeBudget('alley-cat', { taken: 1, level: 6 })));
    assert.equal(PARTY_HARM.devastating, 16, 'the battle tables hold the harm for a Devastating power');
    const second = levelled(9, [event.card, card('h2', { band: 'heavy', cost: 3, cooldown: 2 })], { pending: 1 });
    assert.ok(!optionIds(second, 'h2').includes('band'), 'once per character');
    const heal = levelled(9, [card('m', { kind: 'heal', band: 'solid', cost: 2, cooldown: 2, target: 'ally', range: 'mid', drawback: { kind: 'drain', note: null } })]);
    assert.ok(!optionIds(heal, 'm').includes('band'), 'a heal stops at solid');
    assert.equal(upgradeFits([{ ...event.card, cost: 2 }], upgradeBudget('alley-cat', { taken: 1, level: 6 })), false);
});

test('nothing is offered without powers, without a waiting upgrade, or during a battle', () => {
    assert.deepEqual(powerUpgradeOptions(levelled(3, [])), []);
    assert.deepEqual(powerUpgradeOptions(levelled(3, [card('a')], { pending: 0 })), []);
    const fighting = levelled(3, [card('a')]);
    fighting.mode = 'battle';
    assert.deepEqual(powerUpgradeOptions(fighting), []);
    assert.deepEqual(powerUpgradeOptions(golden.state), [], 'a campaign without levelling');
    assert.equal(powerUpgradeEvent(levelled(3, [card('a')]), 'a', 'cost'), null, 'an option not on offer');
});

test('power.upgraded replaces the card, spends the waiting upgrade, and the next battle uses the new card', () => {
    const state = levelled(3, [card('a')]);
    const event = powerUpgradeEvent(state, 'a', 'band');
    const after = applyPreview(state, [{ type: 'power.upgraded', turn: state.turn, data: event }]);
    assert.equal(after.powers.cards[0].band, 'solid');
    assert.equal(after.levels.pendingPowerUpgrades, 0);
    assert.equal(after.levels.powerUpgrades, 1);
    const battle = createBattle({ encounter: { id: 'test-fight', frame: 'fight', enemies: [] }, state: after, tierId: 'alley-cat', genreId: 'cosmic-horror', ctx: {} });
    assert.equal(battle.actors[PC_ID].powers[0].band, 'solid');
});

test('the upgrade route takes one offered option outside a battle and refuses the rest', async t => {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'epic', accept: true, character: { name: 'Pip', archetype: 'scout' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await testing.idle();
    const id = made.data.campaignId;
    const loaded = loadCampaign(server.root, id);
    assert.ok(loaded.state.powers?.cards?.length, 'the campaign has powers');
    // Two act ends in a row take the character to level 3, which holds an upgrade.
    let state = commitEvents(server.root, id, loaded.state, [{ type: 'act.completed', turn: loaded.state.turn, data: { act: 1, offers: [{ id: 'hardy', maxHealth: 2, heal: 2 }], settled: true } }], { campaign: loaded.campaign });
    state = commitEvents(server.root, id, state, [{ type: 'act.completed', turn: state.turn, data: { act: 2, offers: [{ id: 'hardy', maxHealth: 2, heal: 2 }] } }], { campaign: loaded.campaign });
    assert.equal(state.levels.level, 3);
    assert.equal(state.levels.pendingPowerUpgrades, 1);
    const view = (await call(server, 'GET', `/campaigns/${id}`)).data;
    const [first] = view.state.levels.upgrades;
    assert.ok(first?.options?.length, JSON.stringify(view.state.levels.upgrades));
    const pick = first.options[0];
    assert.equal((await call(server, 'POST', `/campaigns/${id}/power-upgrade`, { seq: view.state.seq - 1, cardId: first.cardId, option: pick.id })).status, 409, 'a stale seq');
    assert.equal((await call(server, 'POST', `/campaigns/${id}/power-upgrade`, { seq: view.state.seq, cardId: first.cardId, option: 'wings' })).status, 400);
    const done = await call(server, 'POST', `/campaigns/${id}/power-upgrade`, { seq: view.state.seq, cardId: first.cardId, option: pick.id });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal(done.data.state.levels.pendingPowerUpgrades, 0);
    assert.deepEqual(done.data.state.levels.upgrades, []);
    const log = loadCampaign(server.root, id).log.events;
    assert.equal(log.filter(record => record.type === 'power.upgraded').length, 1);
    assert.equal(log.at(-1).type === 'batch.end' ? log.at(-2).type : log.at(-1).type, 'power.upgraded');
    const again = await call(server, 'POST', `/campaigns/${id}/power-upgrade`, { seq: done.data.seq, cardId: first.cardId, option: pick.id });
    assert.equal(again.status, 409);
    assert.equal(again.data.error, 'no_upgrade');
});
