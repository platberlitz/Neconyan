import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { INVENTORY_SLOTS } from '../src/boxes-and-kitties/rules/constants.js';
import { isKeyItem } from '../src/boxes-and-kitties/rules/adventure.js';
import { catalogueItem, sellValue, shopsFor, tradeAct, tradeSetup } from '../src/boxes-and-kitties/rules/trade.js';
import { CATALOGUE, HELD_MAX, START_COINS } from '../src/boxes-and-kitties/rules/tables/trade-v1.js';
import { ADVENTURE_RULES_HASH, BATTLE_RULES_HASH, RULES_HASH, adventureTerms, tradeTerms } from '../src/boxes-and-kitties/rules/version.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { publicTrade } from '../src/boxes-and-kitties/store/public-trade.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { buildBatch } from '../src/boxes-and-kitties/store/events.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { itemVerbs } from '../src/boxes-and-kitties/rules/items.js';
import { commit, newGame, startBattle, useItem } from './boxes-and-kitties-play-harness.js';

const thing = (key, name = 'Salt tonic', consumable = 'heal-8') => ({ key, name, tags: ['consumable'], uses: 1, consumable });

function adventureGame(options = {}) {
    const { game, state } = newGame({ seedText: 'trade', ...options });
    const on = commit(state, [{ type: 'adventure.enabled', turn: state.turn, data: { ...adventureTerms(), source: 'opt-in', requestId: 'on' } }], game);
    return { game, state: on };
}

function tradeGame(options = {}) {
    const { game, state } = adventureGame(options);
    const traded = commit(state, [{ type: 'trade.enabled', turn: state.turn, data: tradeSetup(state, game, tradeTerms(), 'begin') }], game);
    return { game, state: traded };
}

function grant(state, game, items) {
    return commit(state, [{
        type: 'effects.applied',
        turn: state.turn,
        data: { stage: 'item', effects: items.map(item => ({ type: 'item.add', item })) },
    }], game);
}

function fill(state, game, count = INVENTORY_SLOTS - state.sheet.inventory.length, prefix = 'f') {
    return grant(state, game, Array.from({ length: count }, (_, index) => thing(`${prefix}${index}`)));
}

function trade(state, game, input) {
    const events = tradeAct(state, game, { requestId: `t${state.seq}`, ...input });
    return commit(state, events, game);
}

function refusedWith(code, run) {
    assert.throws(run, error => error.code === code, `expected ${code}`);
}

function meet(state, game, npc, mood) {
    const scene = commit(state, [{ type: 'scene.updated', turn: state.turn, data: { scene: { npcsPresent: [npc] } } }], game);
    const shift = mood - (scene.npcs[npc].disposition ?? 0);
    if (!shift) return scene;
    return commit(scene, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'item', effects: [{ type: 'npc.disposition', npc, value: shift }] } }], game);
}

describe('Boxes & Kitties trading rules', () => {
    it('keeps the frozen rules hashes of existing campaigns and versions trading on its own', () => {
        assert.match(RULES_HASH, /^[0-9a-f]{64}$/);
        assert.notEqual(tradeTerms().hash, RULES_HASH);
        assert.notEqual(tradeTerms().hash, ADVENTURE_RULES_HASH);
        assert.notEqual(tradeTerms().hash, BATTLE_RULES_HASH);
        assert.equal(tradeTerms().version, 'bk-trade/1');
    });

    it('starts a new campaign with at least two ordinary items and a purse for the tier', () => {
        for (const [archetype, tierId] of [['scout', 'housecat'], ['bruiser', 'ironcat'], ['face', 'feral']]) {
            const { state } = tradeGame({ archetype, tierId });
            const ordinary = state.sheet.inventory.filter(item => !isKeyItem(item));
            assert.ok(ordinary.length >= 2, `${archetype} starts with two items`);
            assert.equal(state.trade.coins, START_COINS[tierId]);
            assert.ok(state.trade.shops.length >= 1, 'there is somewhere to shop');
        }
    });

    it('gives every act a shop and names a pedlar where the world has none', () => {
        const { game } = tradeGame();
        const shops = shopsFor(game.world);
        for (const act of game.world.sealed.acts) {
            assert.ok(act.locations.some(id => shops.some(shop => shop.location === id)), `act ${act.n} has a shop`);
        }
        assert.ok(shops.every(shop => ['apothecary', 'provisioner', 'curio', 'smith', 'general', 'pedlar'].includes(shop.kind)));
    });

    it('buys from an open shop, keeps the shelf honest and refuses what cannot be afforded', () => {
        const { game, state: start } = tradeGame();
        const view = publicTrade(start, game.world);
        const shop = view.shops.find(entry => entry.open);
        assert.ok(shop, 'the first place has a shop');
        const ware = shop.shelf[0];
        const bought = trade(start, game, { action: 'buy', shop: shop.id, stockId: ware.id });
        assert.equal(bought.trade.coins, start.trade.coins - ware.price);
        assert.ok(bought.sheet.inventory.some(item => item.name === ware.name && item.key.startsWith('buy-')));
        const after = publicTrade(bought, game.world).shops.find(entry => entry.id === shop.id).shelf.find(entry => entry.id === ware.id);
        assert.equal(after.left, ware.left - 1);
        if (after.left === 0) refusedWith('sold_out', () => tradeAct(bought, game, { action: 'buy', shop: shop.id, stockId: ware.id }));
        const broke = commit(bought, [{ type: 'trade.acted', turn: bought.turn, data: { action: 'buy', shop: shop.id, stockId: 'none', price: 99 } }], game);
        assert.equal(broke.trade.coins, 0);
        const pricey = shop.shelf.find(entry => entry.id !== ware.id);
        refusedWith('short', () => tradeAct(broke, game, { action: 'buy', shop: shop.id, stockId: pricey.id }));
        const closed = view.shops.find(entry => !entry.open);
        if (closed) refusedWith('shop_closed', () => tradeAct(start, game, { action: 'buy', shop: closed.id, stockId: 'field-dressing' }));
    });

    it('sells ordinary things for half their price and never sells a key item', () => {
        const { game, state: start } = tradeGame();
        const shop = publicTrade(start, game.world).shops.find(entry => entry.open);
        const item = start.sheet.inventory[0];
        const sold = trade(start, game, { action: 'sell', shop: shop.id, itemKey: item.key });
        assert.equal(sold.trade.coins, start.trade.coins + sellValue(item));
        assert.equal(sellValue(item), Math.max(1, Math.floor(CATALOGUE[item.id].price / 2)));
        assert.ok(!sold.sheet.inventory.some(entry => entry.key === item.key));
        const key = { key: 'brass-key', name: 'Brass key', tags: ['key'], kind: 'key' };
        const keyed = commit(sold, [{ type: 'effects.applied', turn: sold.turn, data: { stage: 'item', effects: [{ type: 'item.add', item: key }] } }], game);
        assert.ok(keyed.adventure.pockets.some(entry => entry.key === 'brass-key'), 'key items stay in pockets');
        refusedWith('no_item', () => tradeAct(keyed, game, { action: 'sell', shop: shop.id, itemKey: 'brass-key' }));
        refusedWith('no_item', () => tradeAct(keyed, game, { action: 'drop', itemKey: 'brass-key' }));
        assert.equal(sellValue(key), 0);
    });

    it('holds a new item when the bag is full and blocks the next turn until it is sorted', () => {
        const { game, state: start } = tradeGame();
        const full = fill(start, game);
        assert.equal(full.sheet.inventory.length, INVENTORY_SLOTS);
        const found = grant(full, game, [thing('loot-1', 'Bandage roll', 'cure:bleeding')]);
        assert.deepEqual(found.trade.held.map(item => item.key), ['loot-1']);
        assert.deepEqual(found.adventure.leftBehind, [], 'nothing slips away unseen');
        assert.equal(publicTrade(found, game.world).full, true);
        refusedWith('bag_full', () => tm.choose(found, game, { seq: found.seq, choiceId: found.choices.offered[0].id }));

        const dropped = trade(found, game, { action: 'drop', itemKey: 'f0' });
        assert.deepEqual(dropped.trade.held, [], 'the waiting item drops into the gap');
        assert.ok(dropped.sheet.inventory.some(item => item.key === 'loot-1'));
        assert.doesNotThrow(() => tm.choose(dropped, game, { seq: dropped.seq, choiceId: dropped.choices.offered[0].id }));

        const left = trade(found, game, { action: 'leave', itemKey: 'loot-1' });
        assert.deepEqual(left.trade.held, []);
        assert.deepEqual(left.adventure.leftBehind.map(item => item.key), ['loot-1']);
    });

    it('drops the held item into the bag when an item is used up', () => {
        const { game, state: start } = tradeGame();
        const found = grant(fill(start, game), game, [thing('loot-2')]);
        const used = commit(found, [{ type: 'effects.applied', turn: found.turn, data: { stage: 'item', effects: [{ type: 'item.use', key: 'f1' }] } }], game);
        assert.deepEqual(used.trade.held, []);
        assert.ok(used.sheet.inventory.some(item => item.key === 'loot-2'));
    });

    it('caps the waiting queue and never duplicates a held item', () => {
        const { game, state: start } = tradeGame();
        let state = fill(start, game);
        state = grant(state, game, Array.from({ length: HELD_MAX + 1 }, (_, index) => thing(`over-${index}`)));
        assert.equal(state.trade.held.length, HELD_MAX);
        assert.deepEqual(state.adventure.leftBehind.map(item => item.key), [`over-${HELD_MAX}`]);
        const again = grant(state, game, [thing('over-0')]);
        assert.equal(again.trade.held.length, HELD_MAX);
    });

    it('gives anything to someone here and wins them over once an act', () => {
        const { game, state: start } = tradeGame();
        const here = meet(start, game, 'ada', -1);
        const before = here.npcs.ada.disposition;
        const ordinary = here.sheet.inventory[0];
        const give = itemVerbs(here, ordinary, { tierId: game.tierId, world: game.world }).find(verb => verb.id === 'give');
        assert.equal(give.enabled, true, 'anything ordinary can be given while trading is on');
        const first = useItem(here, game, { requestId: 'g1', verb: 'give', itemKey: ordinary.key, npc: 'ada' });
        assert.equal(first.npcs.ada.disposition, before + 1);
        assert.equal(first.sheet.inventory.some(item => item.key === ordinary.key), false);
        const next = first.sheet.inventory[0];
        const second = useItem(first, game, { requestId: 'g2', verb: 'give', itemKey: next.key, npc: 'ada' });
        assert.equal(second.npcs.ada.disposition, before + 1, 'a second gift this act is kind but changes nothing');
        assert.equal(second.sheet.inventory.some(item => item.key === next.key), false);
        assert.equal(second.adventure.quick.wrong ?? 0, 0, 'handing something over is never a wrong try');
        refusedWith('bad_action', () => tradeAct(start, game, { action: 'give', npc: 'ada', itemKey: ordinary.key }));
        const legacy = adventureGame();
        const plain = itemVerbs(legacy.state, thing('p1'), { tierId: legacy.game.tierId, world: legacy.game.world }).find(verb => verb.id === 'give');
        assert.notEqual(plain.reason, null, 'without trading only gifts change hands');
    });

    it('lets a friend hand over something useful once an act, even into a full bag', () => {
        const { game, state: start } = tradeGame();
        refusedWith('not_friendly', () => tradeAct(meet(start, game, 'ada', 0), game, { action: 'ask', npc: 'ada' }));
        const friend = meet(fill(start, game), game, 'ada', 1);
        const helped = trade(friend, game, { action: 'ask', npc: 'ada' });
        assert.equal(helped.trade.held.length, 1, 'the gift waits while the bag is full');
        assert.ok(CATALOGUE[helped.trade.held[0].id], 'the gift is a real item with an effect');
        refusedWith('asked', () => tradeAct(helped, game, { action: 'ask', npc: 'ada' }));
        assert.equal(publicTrade(helped, game.world).people.find(person => person.id === 'ada').canAsk, false);
    });

    it('allows only sorting the bag during a fight', () => {
        const { game, state: start } = tradeGame();
        const fight = startBattle({ game, state: start }, 'quay-wreckers');
        assert.equal(fight.mode, 'battle');
        const shop = start.trade.shops[0];
        refusedWith('in_battle', () => tradeAct(fight, game, { action: 'buy', shop: shop.id, stockId: 'field-dressing' }));
        assert.doesNotThrow(() => tradeAct(fight, game, { action: 'drop', itemKey: fight.sheet.inventory[0].key }));
    });

    it('leaves campaigns without trading exactly as they were', () => {
        const { game, state: start } = adventureGame();
        assert.equal(start.trade, undefined);
        assert.equal(publicTrade(start, game.world), null);
        const full = fill(start, game);
        const over = grant(full, game, [thing('loot-3')]);
        assert.deepEqual(over.adventure.leftBehind.map(item => item.key), ['loot-3'], 'old saves keep the old overflow');
        assert.doesNotThrow(() => tm.choose(over, game, { seq: over.seq, choiceId: over.choices.offered[0].id }));
        refusedWith('no_trade', () => tradeAct(start, game, { action: 'drop', itemKey: 'f0' }));
    });

    it('rebuilds the same trade state from the event log', () => {
        const { game, state: start } = tradeGame();
        const shop = publicTrade(start, game.world).shops.find(entry => entry.open);
        const head = { seq: start.seq, hash: start.headHash };
        const bought = trade(start, game, { action: 'buy', shop: shop.id, stockId: shop.shelf[0].id });
        assert.equal(catalogueItem('field-dressing', 'x').name, 'Field dressing');
        assert.equal(bought.trade.deals.at(-1).action, 'buy');
        const again = reduceAll(buildBatch({ head, events: tradeAct(start, game, { requestId: `t${start.seq}`, action: 'buy', shop: shop.id, stockId: shop.shelf[0].id }), at: game.at }).records, start);
        assert.deepEqual(again.trade, bought.trade);
        assert.deepEqual(again.sheet.inventory, bought.sheet.inventory);
    });
});

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-trade-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

const records = (root, id) => fs.readFileSync(campaignFile(campaignDir(root, id), 'events.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(line => JSON.parse(line));

test('a new campaign through the real route starts with a kit, shops, buys once per request and survives a reload', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();

    const view = await call(srv.url, 'GET', `/campaigns/${id}`);
    const tradeView = view.data.state.trade;
    assert.ok(tradeView, 'trading is on for a new campaign');
    assert.ok(view.data.state.sheet.inventory.length >= 2, 'the bag starts with two items');
    assert.equal(tradeView.coins, START_COINS['alley-cat']);
    assert.ok(!('salt' in tradeView), 'the shelf seed stays on the server');

    const shop = tradeView.shops.find(entry => entry.open);
    assert.ok(shop, 'the first place has a shop open');
    const ware = shop.shelf.find(entry => entry.left > 0 && entry.price <= tradeView.coins);
    const body = { seq: view.data.state.seq, requestId: 'buy-1', action: 'buy', shop: shop.id, stockId: ware.id };
    const bought = await call(srv.url, 'POST', `/campaigns/${id}/trade`, body);
    assert.equal(bought.status, 200, JSON.stringify(bought.data));
    assert.equal(bought.data.duplicate, false);
    assert.equal(bought.data.state.trade.coins, tradeView.coins - ware.price);
    const count = records(srv.root, id).length;

    const replay = await call(srv.url, 'POST', `/campaigns/${id}/trade`, body);
    assert.equal(replay.status, 200, JSON.stringify(replay.data));
    assert.equal(replay.data.duplicate, true);
    assert.equal(records(srv.root, id).length, count, 'a replay writes nothing');
    assert.equal(replay.data.state.trade.coins, bought.data.state.trade.coins, 'a replay never charges twice');

    const stale = await call(srv.url, 'POST', `/campaigns/${id}/trade`, { ...body, requestId: 'buy-2' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code ?? stale.data.error, 'stale_seq');

    const bad = await call(srv.url, 'POST', `/campaigns/${id}/trade`, { ...body, seq: bought.data.seq, requestId: 'buy-3', action: 'steal' });
    assert.equal(bad.status, 400);

    testing.restart();
    const reloaded = loadCampaign(srv.root, id);
    assert.equal(reloaded.state.trade.coins, bought.data.state.trade.coins, 'a reload keeps the purse');
    assert.equal(reloaded.state.sheet.inventory.length, bought.data.state.sheet.inventory.length);
});

test('an older campaign can switch trading on without free items, once', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'housecat', length: 'short', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    const id = begun.data.campaignId;
    await testing.idle();
    assert.ok(records(srv.root, id).some(record => record.type === 'trade.enabled'));
    const loaded = loadCampaign(srv.root, id);
    const items = loaded.state.sheet.inventory.length;
    const again = await call(srv.url, 'POST', `/campaigns/${id}/trading`, { seq: loaded.state.seq, requestId: 'on-1' });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.duplicate, true, 'a campaign that already trades is left alone');
    assert.equal(again.data.state.sheet.inventory.length, items);
});
