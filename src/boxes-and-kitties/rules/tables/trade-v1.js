import { deepFreeze } from '../canonical.js';

// Trade tables for bk-trade/1: the starting kit, coins, shops and what
// people hand over. Kept apart from the exploration and adventure tables so
// campaigns begun before trading keep their frozen hashes.

export const TRADE_RULES_VERSION = 'bk-trade/1';

// Every new campaign starts with at least this many ordinary items.
export const START_ITEMS_MIN = 2;
export const COINS_MAX = 99;
export const START_COINS = Object.freeze({ housecat: 12, 'alley-cat': 9, feral: 7, ironcat: 5 });
// Items waiting for room in a full bag. One decision at a time is enough.
export const HELD_MAX = 4;
export const SHOP_SLOTS = 4;
export const SHOPS_MAX = 6;
export const ASKS_PER_PERSON_PER_ACT = 1;
export const TRADE_REQUESTS_KEPT = 16;
// Coins found beside loot when an act completes.
export const ACT_PURSE = 3;

// Everything a shop can stock, with its price in coins.
export const CATALOGUE = {
    'field-dressing': { name: 'Field dressing', tags: ['consumable'], uses: 1, consumable: 'heal-8', price: 4 },
    'steadying-draught': { name: 'Steadying draught', tags: ['consumable'], uses: 1, consumable: 'steady-3', price: 4 },
    'bandage-roll': { name: 'Bandage roll', tags: ['consumable'], uses: 1, consumable: 'cure:bleeding', price: 3 },
    'spare-provisions': { name: 'Spare provisions', tags: ['consumable'], uses: 1, consumable: 'supplies-2', price: 3 },
    'lucky-token': { name: 'Lucky token', tags: ['consumable'], uses: 1, consumable: 'cure:frightened', price: 3 },
    'hard-won-charm': { name: 'Hard-won charm', tags: ['consumable'], uses: 1, consumable: 'boost-15', price: 7 },
    'strong-coffee': { name: 'Strong coffee', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:utility', price: 5 },
    'rehearsed-speech': { name: 'Rehearsed speech', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:social', price: 5 },
    whetstone: { name: 'Whetstone', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:combat', price: 5 },
    'lucky-bone-die': { name: 'Lucky bone die', tags: ['consumable', 'luck'], uses: 1, consumable: 'luck-die', price: 6 },
    'charm-against-delay': { name: 'Charm against delay', tags: ['consumable', 'ward'], uses: 1, consumable: 'ward-1', price: 6 },
    'folded-map-scrap': { name: 'Folded map scrap', tags: ['consumable', 'insight'], uses: 1, consumable: 'insight-1', price: 5 },
    'tin-of-good-biscuits': { name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', price: 3 },
};

// The kit a new character packs, by their strongest skill group.
export const START_KITS = {
    combat: ['whetstone', 'field-dressing'],
    social: ['rehearsed-speech', 'field-dressing'],
    utility: ['strong-coffee', 'field-dressing'],
};

// Shop kinds, the words that suggest them and what they keep on the shelf.
export const SHOP_KINDS = {
    apothecary: {
        label: 'Apothecary',
        words: ['apothecary', 'pharmacy', 'chemist', 'herbal', 'herbalist', 'clinic', 'infirmary', 'healer', 'surgery', 'temple', 'shrine'],
        stock: ['field-dressing', 'steadying-draught', 'bandage-roll', 'lucky-token', 'strong-coffee'],
    },
    provisioner: {
        label: 'Provisioner',
        words: ['inn', 'tavern', 'pub', 'bar', 'cafe', 'café', 'tea', 'bakery', 'kitchen', 'canteen', 'diner', 'galley', 'grocer', 'pantry', 'larder'],
        stock: ['spare-provisions', 'strong-coffee', 'tin-of-good-biscuits', 'field-dressing', 'rehearsed-speech'],
    },
    curio: {
        label: 'Curio stall',
        words: ['curio', 'antique', 'pawn', 'bazaar', 'library', 'archive', 'bookshop', 'books', 'museum', 'oddities', 'fortune'],
        stock: ['lucky-bone-die', 'charm-against-delay', 'folded-map-scrap', 'lucky-token', 'hard-won-charm'],
    },
    smith: {
        label: 'Outfitter',
        words: ['smith', 'forge', 'armoury', 'armory', 'workshop', 'garage', 'hardware', 'outfitter', 'quartermaster', 'barracks', 'dock', 'yard'],
        stock: ['whetstone', 'spare-provisions', 'bandage-roll', 'hard-won-charm', 'charm-against-delay'],
    },
    general: {
        label: 'General store',
        words: ['shop', 'store', 'market', 'stall', 'trader', 'merchant', 'emporium', 'mart', 'kiosk', 'vendor', 'peddler', 'trading', 'post', 'square'],
        stock: ['field-dressing', 'spare-provisions', 'strong-coffee', 'folded-map-scrap', 'tin-of-good-biscuits', 'whetstone', 'rehearsed-speech'],
    },
    // A travelling pack that sets up at the start of an act with no shop of its own.
    pedlar: {
        label: 'Pedlar',
        words: [],
        stock: ['field-dressing', 'spare-provisions', 'bandage-roll', 'strong-coffee', 'lucky-token', 'folded-map-scrap', 'tin-of-good-biscuits'],
    },
};

// Cast roles that run a shop wherever they stand.
export const KEEPER_WORDS = ['merchant', 'shopkeeper', 'trader', 'peddler', 'vendor', 'innkeeper', 'barkeep', 'bartender', 'apothecary', 'smith', 'quartermaster', 'grocer', 'baker', 'pawnbroker'];

// What a friendly face hands over when asked: one item per person per act.
export const ASK_GIFTS = {
    friendly: ['strong-coffee', 'tin-of-good-biscuits', 'field-dressing', 'folded-map-scrap', 'spare-provisions'],
    devoted: ['lucky-bone-die', 'charm-against-delay', 'hard-won-charm', 'steadying-draught'],
};
export const ASK_MIN_DISPOSITION = 1;

// Selling: half the shelf price, rounded down, never under 1.
export const SELL_RATE = 0.5;
export const SELL_MIN = 1;
// A tool sells for a coin per point of bonus it gives over this step.
export const TOOL_SELL_STEP = 5;

export const TRADE_TABLES = deepFreeze({
    TRADE_RULES_VERSION,
    START_ITEMS_MIN,
    COINS_MAX,
    START_COINS,
    HELD_MAX,
    SHOP_SLOTS,
    SHOPS_MAX,
    ASKS_PER_PERSON_PER_ACT,
    TRADE_REQUESTS_KEPT,
    ACT_PURSE,
    CATALOGUE,
    START_KITS,
    SHOP_KINDS,
    KEEPER_WORDS,
    ASK_GIFTS,
    ASK_MIN_DISPOSITION,
    SELL_RATE,
    SELL_MIN,
    TOOL_SELL_STEP,
});
