// Reads a typed power description into a draft by plain keyword matching.
// Used when no model is set up, or when the model's reply could not be used.
// clampPowerSheet still decides what the sheet may hold.
import { rankStock } from './powers.js';

export const POWER_TEXT_MAX = 600;
const MAX_PIECES = 4;

const KIND_WORDS = [
    ['heal', /\b(heal|mend|cure|restor|patch|soothe|revive|medic|bandag)/],
    ['guard', /\b(shield|ward|protect|armou?r|block|barrier|deflect|parry|guard)/],
    ['control', /\b(fear|frighten|scare|terrif|freez|bind|stun|trap|confus|hypno|entangl|pin|startl)/],
    ['mobility', /\b(teleport|fly|flight|dash|sprint|leap|jump|phase|blink|climb|swim|wall-?run|speed)/],
    ['support', /\b(inspir|rally|bless|aid|encourag|empower|buff)/],
    ['utility', /\b(sense|detect|track|notice|read|hack|disguis|invisib|sneak|scan|see through|deduc|clue)/],
    ['attack', /\b(delet|strike|slash|punch|kick|shoot|blast|rifle|gun|pistol|blaster|sword|blade|kill|destroy|smite|fire|lightning|bolt|claw|stab|bite|hit|attack|fight|plasma|laser)/],
];

const DOMAIN_WORDS = [
    ['energy-weapon', /\b(plasma|laser|ray gun|blaster|phaser|energy (weapon|rifle|beam))/],
    ['firearm', /\b(rifle|gun|pistol|revolver|shotgun|musket)/],
    ['gadget', /\b(gadget|cyber|robot|drone|tech|device|tool|machine|clockwork|invent)/],
    ['arcane', /\b(magic|spell|arcane|wizard|witch|sorcer|rune|psychic|telekine|mind)/],
    ['shadow', /\b(shadow|stealth|sneak|invisib|darkness|assassin|ninja)/],
    ['martial', /\b(sword|blade|fist|martial|kung|karate|boxing|spear|axe|knife|brawl)/],
    ['nature', /\b(nature|beast|animal|plant|vine|wolf|bird|herb|weather|storm)/],
    ['social', /\b(charm|talk|persuad|silver tongue|bluff|wit\b|witty|question)/],
    ['divine', /\b(holy|prayer|faith|priest|saint|blessed|smite)/],
];

const HEAVY_WORDS = /\b(omnipoten|godlike|a god|instant|unstoppable|ultimate|infinite|unlimited|devastat|obliterat|annihilat|destroy|massive|deadly)/;
const LIGHT_WORDS = /\b(small|minor|little|quick|tiny|gentle|simple|subtle)/;
const AREA_WORDS = /\b(everyone|all (enemies|foes)|crowd|area|wave|explosion|swarm|room)/;
const FAR_WORDS = /\b(rifle|gun|shoot|bolt|snipe|beam|ray|pistol|arrow|bow|far)/;
const CLOSE_WORDS = /\b(sword|fist|punch|kick|claw|bite|stab|blade|touch|grapple)/;
const SHOWDOWN_WORDS = /\b(rifle|gun|pistol|blaster|sword|duel|shoot)/;

function clean(text) {
    return String(text ?? '')
        .normalize('NFC')
        .replace(/[\p{Cc}\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function pieces(text) {
    const parts = text
        .split(/(?<=[.!?;])\s+|\n+/)
        .map((part) => part.trim())
        .filter((part) => /[a-z]/i.test(part));
    return parts.slice(0, MAX_PIECES);
}

function firstMatch(list, text, fallback = null) {
    return list.find(([, pattern]) => pattern.test(text))?.[0] ?? fallback;
}

function readPiece(piece, index) {
    const text = piece.toLowerCase();
    const kind = firstMatch(KIND_WORDS, text, 'attack');
    const heavy = HEAVY_WORDS.test(text);
    const band = heavy ? 'devastating' : LIGHT_WORDS.test(text) ? 'light' : (kind === 'attack' ? 'solid' : 'light');
    const card = { kind, band, description: piece };
    const domain = firstMatch(DOMAIN_WORDS, text);
    if (domain) {
        card.domain = domain;
    }
    if (AREA_WORDS.test(text) && kind !== 'mobility') {
        card.target = 'area';
    }
    if (kind === 'attack') {
        if (FAR_WORDS.test(text)) {
            card.range = 'far';
        } else if (CLOSE_WORDS.test(text)) {
            card.range = 'close';
        }
    }
    if (band === 'devastating') {
        card.cost = 3;
        card.cooldown = 2;
        card.drawback = 'backlash';
    }
    if (SHOWDOWN_WORDS.test(text)) {
        card.frames = ['showdown'];
    }
    card.order = index;
    return card;
}

// Names come from the setting's own stock list, picked by the same seeded
// ranking 'Fit the setting' uses, so a typed idea never names itself.
function nameCards(cards, genreId, seed, hints) {
    const ranked = rankStock(genreId, { seed, hints });
    const used = new Set();
    for (const card of cards) {
        const stock = ranked.find((entry) => entry.kind === card.kind && !used.has(entry.name))
            ?? ranked.find((entry) => !used.has(entry.name));
        card.name = stock ? stock.name : `Power ${card.order + 1}`;
        if (stock && !card.domain) {
            card.domain = stock.domain;
        }
        used.add(card.name);
    }
    return cards;
}

export function readPowerText(typed, { genreId = 'cosmic-horror', seed = '', hints = '' } = {}) {
    const text = clean(typed).slice(0, POWER_TEXT_MAX);
    if (!text) {
        return { mode: 'fit', text: '', cards: [] };
    }
    const cards = nameCards(pieces(text).map(readPiece), genreId, seed, `${text} ${hints}`);
    return { mode: 'custom', text, cards };
}
