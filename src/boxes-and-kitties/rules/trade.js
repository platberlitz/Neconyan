// Trading for bk-trade/1: the starting kit, coins, shops at places in the
// world, selling, giving and asking, and the queue for a full bag. Pure:
// events carry everything the reducer needs, so a replay never rolls again.

import { clone, sha256Hex } from './canonical.js';
import { INVENTORY_SLOTS } from './constants.js';
import { isKeyItem } from './adventure.js';
import { PlayError } from './play-error.js';
import { SKILLS, DISPOSITION_MIN } from './tables/v1.js';
import {
    ACT_PURSE,
    ASK_GIFTS,
    ASK_MIN_DISPOSITION,
    CATALOGUE,
    COINS_MAX,
    HELD_MAX,
    KEEPER_WORDS,
    SELL_MIN,
    SELL_RATE,
    SHOP_KINDS,
    SHOP_SLOTS,
    SHOPS_MAX,
    START_COINS,
    START_ITEMS_MIN,
    START_KITS,
    TOOL_SELL_STEP,
    TRADE_REQUESTS_KEPT,
} from './tables/trade-v1.js';

const SETTLED_PHASES = new Set(['awaiting-choice', 'awaiting-advance']);
export const TRADE_ACTIONS = Object.freeze(['buy', 'sell', 'drop', 'ask', 'take', 'leave']);
// A fight leaves no time to shop, chat or hand things over.
const BATTLE_ACTIONS = new Set(['drop', 'take', 'leave']);

const list = value => (Array.isArray(value) ? value : []);
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');
const clampCoins = value => Math.max(0, Math.min(COINS_MAX, Math.trunc(value) || 0));

function hashIndex(salt, label, count) {
    if (!(count > 0)) return 0;
    return Number.parseInt(sha256Hex(`${salt}:${label}`).slice(0, 8), 16) % count;
}

function seededOrder(salt, label, values) {
    return values
        .map((value, index) => ({ value, key: sha256Hex(`${salt}:${label}:${index}`) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(entry => entry.value);
}

export function tradeOn(state) {
    return Boolean(state?.trade && state.trade.v === 1);
}

/** A catalogue entry as a carried item with its own key. */
export function catalogueItem(id, key) {
    const entry = CATALOGUE[id];
    if (!entry) return null;
    const item = clone(entry);
    delete item.price;
    return { key, id, ...item, damaged: false };
}

/** The catalogue entry that matches a carried item, by consumable. */
export function catalogueFor(item) {
    if (!item || typeof item !== 'object') return null;
    if (typeof item.id === 'string' && CATALOGUE[item.id]) return item.id;
    const consumable = text(item.consumable);
    if (!consumable) return null;
    return Object.keys(CATALOGUE).find(id => CATALOGUE[id].consumable === consumable) ?? null;
}

/** What a shop pays for an item, or 0 when it cannot be sold. */
export function sellValue(item) {
    if (!item || isKeyItem(item)) return 0;
    const id = catalogueFor(item);
    let value;
    if (id) value = Math.max(SELL_MIN, Math.floor(CATALOGUE[id].price * SELL_RATE));
    else if (item.bonus && Number.isInteger(item.bonus.value)) value = Math.max(SELL_MIN, Math.floor(item.bonus.value / TOOL_SELL_STEP));
    else value = SELL_MIN;
    if (item.damaged) value = Math.max(SELL_MIN, Math.floor(value / 2));
    return value;
}

function strongestGroup(sheet) {
    const totals = { combat: 0, social: 0, utility: 0 };
    for (const [skill, value] of Object.entries(sheet?.skills ?? {})) {
        const group = SKILLS[skill]?.group;
        if (group && Number.isFinite(value)) totals[group] += value;
    }
    // Ties go to utility, the most broadly useful kit.
    return ['combat', 'social'].reduce((best, group) => (totals[group] > totals[best] ? group : best), 'utility');
}

const words = value => String(value ?? '').toLowerCase().split(/[^a-z0-9é]+/).filter(Boolean);

function kindFor(location) {
    const bag = new Set([...words(location?.name), ...list(location?.tags).flatMap(words), ...list(location?.affordances).flatMap(words)]);
    for (const [kind, entry] of Object.entries(SHOP_KINDS)) {
        if (entry.words.some(word => bag.has(word))) return kind;
    }
    return null;
}

function keeperAt(cast, location) {
    const here = cast.filter(member => member?.id && (member.location ?? null) === location.id);
    const keeper = here.find(member => words(member.role).some(word => KEEPER_WORDS.includes(word)));
    return keeper?.id ?? null;
}

/**
 * Shops for a world, fixed when trading starts: every place that reads as a
 * shop, then the first place of any act that has none, so each act offers one.
 */
export function shopsFor(world) {
    const sealed = world?.sealed ?? {};
    const locations = list(sealed.locations).filter(location => text(location?.id));
    const cast = list(sealed.cast);
    const byId = new Map(locations.map(location => [location.id, location]));
    const shops = [];
    const add = (location, kind) => {
        if (!location || shops.some(shop => shop.location === location.id) || shops.length >= SHOPS_MAX) return;
        shops.push({
            id: `shop-${location.id}`,
            location: location.id,
            name: text(location.name) || location.id,
            kind,
            keeper: keeperAt(cast, location),
        });
    };
    for (const location of locations) {
        const kind = kindFor(location);
        if (kind) add(location, kind);
    }
    for (const member of cast) {
        if (words(member?.role).some(word => KEEPER_WORDS.includes(word))) add(byId.get(member.location), 'general');
    }
    const acts = list(sealed.acts).length ? list(sealed.acts) : [{ locations: locations.slice(0, 1).map(location => location.id) }];
    for (const act of acts) {
        const places = list(act?.locations);
        if (places.some(id => shops.some(shop => shop.location === id))) continue;
        add(byId.get(places[0]) ?? locations[0], 'pedlar');
    }
    if (!shops.length && locations[0]) add(locations[0], 'pedlar');
    return shops;
}

/**
 * The trade.enabled data for a campaign. A new campaign ('begin') also packs
 * its starting kit, topping the bag up to two ordinary items.
 */
export function tradeSetup(state, game, terms, source) {
    const salt = sha256Hex(`${game?.seed ?? ''}:${game?.campaignId ?? ''}:trade`).slice(0, 16);
    const data = {
        ...terms,
        source,
        salt,
        coins: clampCoins(START_COINS[state?.tierId] ?? START_COINS.housecat),
        shops: shopsFor(game?.world),
        items: [],
    };
    if (source === 'begin') {
        const inventory = list(state?.sheet?.inventory);
        const ordinary = inventory.filter(item => !isKeyItem(item)).length;
        const need = Math.min(INVENTORY_SLOTS - inventory.length, Math.max(0, START_ITEMS_MIN - ordinary));
        const kit = START_KITS[strongestGroup(state?.sheet)];
        data.items = kit.slice(0, need).map((id, index) => catalogueItem(id, `start-${index + 1}`));
    }
    return data;
}

export function emptyTrade(data) {
    return {
        v: 1,
        version: String(data.version ?? ''),
        hash: String(data.hash ?? ''),
        source: data.source === 'begin' ? 'begin' : 'opt-in',
        salt: String(data.salt ?? ''),
        coins: clampCoins(data.coins),
        shops: clone(list(data.shops)),
        bought: {},
        held: [],
        asked: {},
        requests: [],
        deals: [],
    };
}

/** The shelf of one shop for an act: fixed by the campaign, minus what was bought. */
export function shopStock(trade, shop, act) {
    const kind = SHOP_KINDS[shop?.kind] ?? SHOP_KINDS.general;
    const picks = seededOrder(trade.salt, `${shop.id}:${act}`, kind.stock).slice(0, SHOP_SLOTS);
    return picks.map(id => {
        const count = 1 + hashIndex(trade.salt, `${shop.id}:${act}:${id}:count`, 2);
        const sold = trade.bought?.[`${shop.id}:${act}:${id}`] ?? 0;
        return { id, left: Math.max(0, count - sold), price: CATALOGUE[id].price };
    });
}

function keeperMood(state, shop) {
    if (!shop?.keeper) return 0;
    const npc = state.npcs?.[shop.keeper];
    return npc?.alive === false ? null : npc?.disposition ?? 0;
}

/** A shop price after the keeper's mood: friends knock a coin or two off. */
export function priceAt(state, shop, base) {
    const mood = keeperMood(state, shop) ?? 0;
    const shift = mood <= -1 ? 1 : mood >= 2 ? -2 : mood >= 1 ? -1 : 0;
    return Math.max(1, base + shift);
}

/** Why a shop is shut to the player now, or '' when it trades. */
export function shopClosed(state, shop) {
    if (!shop) return 'There is no shop like that here.';
    const here = state.scene?.location === shop.location;
    const keeperHere = shop.keeper && list(state.scene?.npcsPresent).includes(shop.keeper);
    if (!here && !keeperHere) return 'That shop is somewhere else.';
    const mood = keeperMood(state, shop);
    if (shop.keeper && mood === null) return 'Nobody is minding this shop any more.';
    if (shop.keeper && mood <= DISPOSITION_MIN) return 'The keeper will not trade with you.';
    return '';
}

export function openShops(state) {
    return list(state.trade?.shops).filter(shop => !shopClosed(state, shop));
}

export function bagFull(state) {
    return list(state.sheet?.inventory).length >= INVENTORY_SLOTS;
}

/**
 * Puts an item into the bag, or holds it when the bag is full. Returns where
 * it went: 'bag', 'held', 'left' (past the hold limit) or 'already'.
 */
export function stowItem(state, item) {
    const trade = state.trade;
    const inventory = state.sheet.inventory;
    if (inventory.some(entry => entry.key === item.key) || list(trade?.held).some(entry => entry.key === item.key)) return 'already';
    if (inventory.length < INVENTORY_SLOTS) {
        inventory.push(clone(item));
        return 'bag';
    }
    if (trade && trade.held.length < HELD_MAX) {
        trade.held.push(clone(item));
        return 'held';
    }
    const adventure = state.adventure;
    if (adventure && !adventure.leftBehind.some(entry => entry.key === item.key)) adventure.leftBehind.push(clone(item));
    return 'left';
}

/** Moves held items into the bag while it has room. */
export function packHeld(state) {
    const trade = state.trade;
    if (!trade?.held?.length) return;
    while (trade.held.length && state.sheet.inventory.length < INVENTORY_SLOTS) {
        state.sheet.inventory.push(trade.held.shift());
    }
}

function removeFromBag(state, key) {
    const index = state.sheet.inventory.findIndex(item => item.key === key);
    if (index === -1) return null;
    return state.sheet.inventory.splice(index, 1)[0];
}

function removeHeld(trade, key) {
    const index = trade.held.findIndex(item => item.key === key);
    return index === -1 ? null : trade.held.splice(index, 1)[0];
}

/** Applies one trade.acted record in place. */
export function applyTradeAct(state, data) {
    const trade = state.trade;
    if (!trade) return;
    const action = data.action;
    if (action === 'buy') {
        trade.coins = clampCoins(trade.coins - (data.price || 0));
        const slot = `${data.shop}:${data.act ?? state.act}:${data.stockId}`;
        trade.bought[slot] = (trade.bought[slot] ?? 0) + 1;
        if (data.item) stowItem(state, data.item);
    } else if (action === 'sell') {
        if (removeFromBag(state, data.itemKey)) trade.coins = clampCoins(trade.coins + (data.price || 0));
    } else if (action === 'drop') {
        if (!removeHeld(trade, data.itemKey)) removeFromBag(state, data.itemKey);
    } else if (action === 'ask') {
        if (data.npc) trade.asked[data.npc] = state.act;
        if (data.item) stowItem(state, data.item);
    } else if (action === 'take') {
        if (state.sheet.inventory.length < INVENTORY_SLOTS) {
            const item = removeHeld(trade, data.itemKey);
            if (item) state.sheet.inventory.push(item);
        }
    } else if (action === 'leave') {
        const item = removeHeld(trade, data.itemKey);
        const adventure = state.adventure;
        if (item && adventure && !adventure.leftBehind.some(entry => entry.key === item.key)) adventure.leftBehind.push(item);
    }
    if (text(data.requestId)) trade.requests = [...trade.requests, data.requestId].slice(-TRADE_REQUESTS_KEPT);
    trade.deals = [...list(trade.deals), { turn: state.turn, action, name: text(data.name), coins: trade.coins }].slice(-TRADE_REQUESTS_KEPT);
    packHeld(state);
}

/** Coins found between acts. */
export function payActPurse(state) {
    if (!state.trade) return;
    state.trade.coins = clampCoins(state.trade.coins + ACT_PURSE);
}

function personHere(state, world, npc) {
    if (!text(npc) || !state.npcs?.[npc]?.alive) return false;
    if (!list(state.scene?.npcsPresent).includes(npc)) return false;
    return list(world?.sealed?.cast).some(member => member.id === npc);
}

const fail = (code, message, status = 409) => new PlayError(status, code, message);

function carriedItem(state, key) {
    return list(state.sheet?.inventory).find(item => item.key === key) ?? null;
}

/**
 * Validates one trade action and returns the events that record it.
 * Throws PlayError when the action cannot happen now.
 */
export function tradeAct(state, game, input) {
    if (!tradeOn(state)) throw fail('no_trade', 'Trading is not on for this campaign.', 400);
    const action = String(input?.action ?? '');
    if (!TRADE_ACTIONS.includes(action)) throw fail('bad_action', 'Unknown trade action.', 400);
    if (!SETTLED_PHASES.has(state.phase) || state.pending) throw fail('not_settled', 'Wait for the table to settle first.');
    if (state.mode === 'battle' && !BATTLE_ACTIONS.has(action)) throw fail('in_battle', 'Not in the middle of a fight.');
    const trade = state.trade;
    const world = game?.world;
    const base = { action, turn: state.turn, act: state.act, requestId: text(input.requestId) || null };
    const record = data => [{ type: 'trade.acted', turn: state.turn, data: { ...base, ...data } }];

    if (action === 'buy' || action === 'sell') {
        const shop = trade.shops.find(entry => entry.id === input.shop);
        const closed = shopClosed(state, shop);
        if (closed) throw fail('shop_closed', closed);
        if (action === 'sell') {
            const item = carriedItem(state, input.itemKey);
            if (!item) throw fail('no_item', 'That is not in your bag.');
            if (isKeyItem(item)) throw fail('key_item', 'You need that.');
            return record({ shop: shop.id, itemKey: item.key, price: sellValue(item), name: item.name });
        }
        const shelf = shopStock(trade, shop, state.act).find(entry => entry.id === input.stockId);
        if (!shelf) throw fail('not_stocked', 'That is not on the shelf.');
        if (shelf.left < 1) throw fail('sold_out', 'That has sold out.');
        const price = priceAt(state, shop, shelf.price);
        if (trade.coins < price) throw fail('short', 'You do not have enough coins.');
        if (bagFull(state)) throw fail('bag_full', 'Your bag is full. Make room first.');
        const sold = trade.bought?.[`${shop.id}:${state.act}:${shelf.id}`] ?? 0;
        const item = catalogueItem(shelf.id, `buy-${state.act}-${shop.id}-${shelf.id}-${sold + 1}`);
        return record({ shop: shop.id, stockId: shelf.id, price, item, name: item.name });
    }
    if (action === 'drop') {
        const item = carriedItem(state, input.itemKey) ?? trade.held.find(entry => entry.key === input.itemKey);
        if (!item) throw fail('no_item', 'That is not in your bag.');
        if (isKeyItem(item)) throw fail('key_item', 'You need that.');
        return record({ itemKey: item.key, name: item.name });
    }
    if (action === 'ask') {
        if (!personHere(state, world, input.npc)) throw fail('not_here', 'They are not here.');
        const mood = state.npcs[input.npc].disposition ?? 0;
        if (mood < ASK_MIN_DISPOSITION) throw fail('not_friendly', 'They do not know you well enough to help.');
        if (trade.asked?.[input.npc] === state.act) throw fail('asked', 'They already helped you this act.');
        if (trade.held.length >= HELD_MAX) throw fail('bag_full', 'Your bag is full. Make room first.');
        const pool = mood >= 2 ? ASK_GIFTS.devoted : ASK_GIFTS.friendly;
        const id = pool[hashIndex(trade.salt, `ask:${input.npc}:${state.act}`, pool.length)];
        const item = catalogueItem(id, `gift-${state.act}-${input.npc}`);
        return record({ npc: input.npc, item, name: item.name });
    }
    const held = trade.held.find(entry => entry.key === input.itemKey);
    if (!held) throw fail('no_item', 'Nothing like that is waiting.');
    if (action === 'take' && bagFull(state)) throw fail('bag_full', 'Your bag is full. Make room first.');
    return record({ itemKey: held.key, name: held.name });
}

/** The check before a turn: a full bag with something waiting must be sorted first. */
export function requireRoom(state) {
    if (state.mode === 'battle' || !state.trade?.held?.length) return;
    throw fail('bag_full', 'Your bag is full. Use, drop, give or sell something, or leave the new item here.');
}
