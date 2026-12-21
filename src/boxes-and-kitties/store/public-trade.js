import { INVENTORY_SLOTS } from '../rules/constants.js';
import { isKeyItem } from '../rules/adventure.js';
import { itemKind } from '../rules/items.js';
import { catalogueItem, priceAt, sellValue, shopClosed, shopStock, tradeOn } from '../rules/trade.js';
import { ASK_MIN_DISPOSITION, HELD_MAX, SHOP_KINDS } from '../rules/tables/trade-v1.js';
import { dispositionWord } from './state.js';

// What the browser may see of trading: coins, the shops with today's shelves
// and prices, what each carried item sells for and who can help. The salt,
// the shelf order and the gift tables stay on the server.

const text = value => (typeof value === 'string' ? value : '');
const list = value => (Array.isArray(value) ? value : []);

function personName(world, npc) {
    return text(list(world?.sealed?.cast).find(member => member?.id === npc)?.name) || text(npc);
}

function publicItem(item) {
    return {
        key: text(item?.key),
        name: text(item?.name),
        kind: itemKind(item),
        consumable: text(item?.consumable) || null,
        uses: Number.isInteger(item?.uses) ? item.uses : null,
        damaged: item?.damaged === true,
        ...(item?.bonus?.skill ? { bonus: { skill: text(item.bonus.skill), value: Number(item.bonus.value) || 0 } } : {}),
    };
}

function publicShop(state, world, shop) {
    const closed = shopClosed(state, shop);
    const keeper = shop.keeper ? state.npcs?.[shop.keeper] : null;
    const shelf = closed ? [] : shopStock(state.trade, shop, state.act).map(entry => {
        const item = catalogueItem(entry.id, entry.id);
        return {
            id: entry.id,
            name: item.name,
            kind: itemKind(item),
            consumable: item.consumable,
            left: entry.left,
            base: entry.price,
            price: priceAt(state, shop, entry.price),
        };
    });
    return {
        id: text(shop.id),
        name: text(shop.name),
        kind: text(shop.kind),
        label: SHOP_KINDS[shop.kind]?.label ?? SHOP_KINDS.general.label,
        keeper: shop.keeper ? { id: text(shop.keeper), name: personName(world, shop.keeper), mood: dispositionWord(keeper?.disposition ?? 0) } : null,
        open: !closed,
        reason: closed || null,
        shelf,
    };
}

/** Who is here to give things to, or to ask for help. */
function publicPeople(state, world) {
    const cast = list(world?.sealed?.cast);
    return list(state.scene?.npcsPresent)
        .filter(npc => state.npcs?.[npc]?.alive && cast.some(member => member.id === npc))
        .map(npc => {
            const mood = state.npcs[npc].disposition ?? 0;
            const asked = state.trade.asked?.[npc] === state.act;
            const ask = asked
                ? 'They already helped you this act.'
                : mood < ASK_MIN_DISPOSITION ? 'They do not know you well enough to help.' : '';
            return {
                id: npc,
                name: personName(world, npc),
                mood: dispositionWord(mood),
                canAsk: !ask,
                askReason: ask || null,
                warm: state.adventure?.once?.[`gift:${npc}`] !== state.act,
            };
        });
}

export function publicTrade(state, world = null) {
    if (!tradeOn(state)) return null;
    const trade = state.trade;
    const inventory = list(state.sheet?.inventory);
    return {
        version: text(trade.version),
        coins: Number.isInteger(trade.coins) ? trade.coins : 0,
        slots: { used: inventory.length, max: INVENTORY_SLOTS },
        full: inventory.length >= INVENTORY_SLOTS,
        held: list(trade.held).map(publicItem),
        heldMax: HELD_MAX,
        values: Object.fromEntries(inventory.filter(item => text(item?.key) && !isKeyItem(item)).map(item => [item.key, sellValue(item)])),
        shops: list(trade.shops).map(shop => publicShop(state, world, shop)),
        people: publicPeople(state, world),
        deals: list(trade.deals).slice(-6).map(entry => ({
            turn: Number.isInteger(entry?.turn) ? entry.turn : 0,
            action: text(entry?.action),
            name: text(entry?.name),
            coins: Number.isInteger(entry?.coins) ? entry.coins : 0,
        })),
    };
}
