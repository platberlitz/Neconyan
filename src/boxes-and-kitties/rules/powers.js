import { canonicalJson, clone, sha256Hex } from './canonical.js';
import { framesFor } from './frames.js';
import { SKILLS } from './tables/v1.js';
import {
    BATTLE_TIERS,
    MAX_POWERS,
    MEMBER_POWER_BUDGET,
    POWER_BANDS,
    POWER_DRAWBACKS,
    POWER_KINDS,
    POWER_MIN_COST,
    POWER_POINTS,
    POWER_RANGES,
    POWER_RIDER_STATUSES,
    POWER_TARGETS,
    POWER_TEXT,
} from './tables/battle-v1.js';

// Power cards (spec 14.9). Every card that reaches a campaign has been
// through clampPowerSheet: it fits its budget, claims nothing the rules
// forbid, and carries a note for every change made to it.

export const POWER_SCHEMA = 'bk.power/1';

export const NOTES = Object.freeze({
    outright: 'No power can remove an enemy outright',
    revive: 'No power can bring back the fallen',
    undo: 'No power can undo what has happened',
    reroll: 'No power can grant rerolls',
    immunity: 'No power can make anyone untouchable',
    doom: 'No power can push back Doom',
    limitless: 'No power is limitless',
    budget: 'Lowered to fit the starting budget',
    count: 'Dropped: the sheet holds no more powers',
    setting: 'Reworked to fit this setting',
    unusable: 'Your description could not be used',
    tier: 'Lowered for this difficulty',
    sheet: 'Changed: the sheet allows only one of these',
    minimum: 'Raised to the minimum for its strength',
    unknown: 'Unknown value replaced with the default',
    text: 'Shortened to fit',
});

const KIND_DEFAULTS = {
    attack: { skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' },
    guard: { skill: 'defence', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 1, rider: null, drawback: 'exposed' },
    heal: { skill: 'survival', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 2, rider: null, drawback: 'drain' },
    control: { skill: 'intimidate', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 1, rider: { status: 'pinned', rounds: 2 }, drawback: 'attention' },
    support: { skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 1, rider: { status: 'inspired', rounds: 2 }, drawback: 'drain' },
    mobility: { skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 1, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' },
    utility: { skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' },
};

// Kinds whose card must carry a rider to do anything at all.
const RIDER_KINDS = new Set(['control', 'support', 'mobility', 'utility']);

export const DOMAINS = ['martial', 'arcane', 'shadow', 'gadget', 'nature', 'social', 'divine'];

const DOMAIN_MAP = {
    energy: 'gadget',
    tech: 'gadget',
    technology: 'gadget',
    laser: 'gadget',
    plasma: 'gadget',
    cyber: 'gadget',
    machine: 'gadget',
    psychic: 'arcane',
    magic: 'arcane',
    eldritch: 'arcane',
    occult: 'arcane',
    holy: 'divine',
    faith: 'divine',
    beast: 'nature',
    animal: 'nature',
    stealth: 'shadow',
    dark: 'shadow',
    weapon: 'martial',
    blade: 'martial',
    charm: 'social',
    'energy-weapon': 'gadget',
    firearm: 'gadget',
    gun: 'gadget',
    rifle: 'gadget',
    pistol: 'gadget',
    blaster: 'gadget',
    gadgets: 'gadget',
};

// Whole key first, then each part of a hyphenated or spaced key.
export function mapDomain(raw) {
    const key = String(raw ?? '').toLowerCase().trim();
    if (DOMAINS.includes(key)) {
        return key;
    }
    if (DOMAIN_MAP[key]) {
        return DOMAIN_MAP[key];
    }
    for (const part of key.split(/[\s_-]+/)) {
        if (DOMAINS.includes(part)) {
            return part;
        }
        if (DOMAIN_MAP[part]) {
            return DOMAIN_MAP[part];
        }
    }
    return null;
}

const GENRE_DOMAINS = {
    'cosmic-horror': ['martial', 'arcane', 'shadow', 'gadget', 'nature', 'social'],
    'cosy-mystery': ['social', 'gadget', 'nature'],
    romance: ['social', 'gadget', 'nature'],
};

export function domainsFor(genreId) {
    return GENRE_DOMAINS[genreId] ?? DOMAINS;
}

function stockCard(fields) {
    return Object.freeze({ source: 'stock', ...fields });
}

// Stock powers: the 'fit the setting' sheet, and the cards a reworked or
// discarded draft falls back to. Listed strongest first.
const STOCK = {
    'cosmic-horror': [
        stockCard({ name: 'Harpoon Thrust', description: 'A hard, low thrust with the old whaling iron.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Lantern Flare', description: 'Unshutter the lamp at once and let the light do the shoving.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Salt Ward', description: 'A line of salt and a muttered rhyme between a friend and harm.', domain: 'arcane', kind: 'guard', skill: 'lore', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Read the Tide', description: 'Spot where the thing leaves itself open.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Field Dressing', description: 'Clean strips of sailcloth and steady hands.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
    ],
    'cosy-mystery': [
        stockCard({ name: 'Pointed Question', description: 'The one question the suspect hoped nobody would ask.', domain: 'social', kind: 'attack', skill: 'persuade', band: 'solid', target: 'single', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'attention' }),
        stockCard({ name: 'Mrs Pell\'s Spark-Kettle', description: 'A kettle that whistles at exactly the wrong moment for a liar.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 1, rider: { status: 'frightened', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'A Calming Cup', description: 'Hot tea with two sugars while you collect yourself.', domain: 'social', kind: 'heal', skill: 'persuade', band: 'light', target: 'self', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Noticed That', description: 'The smudge on the cuff, the clock that runs fast.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
    ],
    romance: [
        stockCard({ name: 'Plain Honest Word', description: 'You say the true thing, kindly, and the argument has nothing left to stand on.', domain: 'social', kind: 'attack', skill: 'persuade', band: 'solid', target: 'single', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'attention' }),
        stockCard({ name: 'Well-Timed Kettle', description: 'It boils over at the very moment somebody was about to be unkind.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 1, rider: { status: 'staggered', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'A Quiet Five Minutes', description: 'You step outside, breathe the cold air and come back as yourself.', domain: 'social', kind: 'heal', skill: 'persuade', band: 'light', target: 'self', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'You Remembered', description: 'The small thing they said weeks ago, and what it tells you now.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
    ],
    'high-fantasy': [
        stockCard({ name: 'Oathblade Cut', description: 'A clean, sworn stroke from a blade that remembers every promise.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Faerie Light', description: 'A mote of fey light darts into a foe\'s eyes and will not leave.', domain: 'arcane', kind: 'control', skill: 'lore', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'backlash' }),
        stockCard({ name: 'Shield Wall', description: 'Step in close and take the blow on a painted shield.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Elven Sight', description: 'Keen eyes pick out the gap in the armour from across the field.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Healer\'s Hands', description: 'Warm palms and a whispered blessing ease the worst of the hurt.', domain: 'divine', kind: 'heal', skill: 'lore', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Rallying Banner', description: 'Raise the colours high and let the company find its courage.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Ranger\'s Step', description: 'Melt into the bracken and come out somewhere better.', domain: 'nature', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Dragonfire Volley', description: 'A storm of fire-tipped arrows over the whole enemy line.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'area', range: 'far', cost: 3, cooldown: 2, rider: null, drawback: 'overheat' }),
    ],
    'dark-fantasy': [
        stockCard({ name: 'Headsman\'s Swing', description: 'A heavy, honest swing, the way the headsman taught you.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Grave Mutter', description: 'Speak a dead name aloud and watch the living flinch.', domain: 'shadow', kind: 'control', skill: 'intimidate', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'frightened', rounds: 1 }, drawback: 'backlash' }),
        stockCard({ name: 'Rusted Buckler', description: 'Battered and rusted, yet it still turns a blade.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Carrion Eye', description: 'Watch where the crows wait; that is where the weakness is.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Bitter Poultice', description: 'Moss and ash packed straight into the wound; it stings, and it holds.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Blood Oath', description: 'Cut your palm and swear it aloud; the others stand straighter.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'drain' }),
        stockCard({ name: 'Mire Crawl', description: 'Low through the mud where no watchman bothers to look.', domain: 'nature', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Last Mercy', description: 'Everything left in your arms behind one brutal blow.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'heavy', target: 'single', range: 'close', cost: 3, cooldown: 2, rider: null, drawback: 'recoil' }),
    ],
    'gothic-horror': [
        stockCard({ name: 'Silver Cane Strike', description: 'The silver-capped cane, brought down with good breeding and bad intent.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Holy Water Splash', description: 'A flask of blessed water flung where it will hiss the most.', domain: 'divine', kind: 'control', skill: 'lore', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'burning', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'Candle Circle', description: 'A ring of lit candles that the dark does not like to cross.', domain: 'arcane', kind: 'guard', skill: 'lore', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Moonlit Reading', description: 'By moonlight the flaw in its shadow shows plain.', domain: 'arcane', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Lantern Blessing', description: 'A quiet blessing over the hurt, and the ache lifts a little.', domain: 'divine', kind: 'heal', skill: 'lore', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Stiff Upper Lip', description: 'A dry remark in a level voice; nobody faints on your watch.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Into the Fog', description: 'Step back into the fog and let the moor hide you.', domain: 'shadow', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Stake and Mallet', description: 'One heavy, careful blow with the ash stake.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'heavy', target: 'single', range: 'close', cost: 3, cooldown: 2, rider: null, drawback: 'recoil' }),
    ],
    'cyberpunk': [
        stockCard({ name: 'Mono-Knife Slash', description: 'A monofilament edge straight through jacket and chrome.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Strobe Hack', description: 'A hacked streetlight strobes white right into their optics.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Smart-Mesh Liner', description: 'Smart-mesh armour stiffens on command to catch a round meant for a friend.', domain: 'gadget', kind: 'guard', skill: 'tinker', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'overheat' }),
        stockCard({ name: 'Target Paint', description: 'A laser tag the whole crew\'s smartlinks can see.', domain: 'gadget', kind: 'utility', skill: 'tinker', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'attention' }),
        stockCard({ name: 'Trauma Patch', description: 'A street-doc patch slapped on with a hiss of coagulant.', domain: 'gadget', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Street Cred', description: 'Drop the right name and the crew feels the whole block behind them.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Rooftop Run', description: 'Up the fire escape and across the neon signs in a heartbeat.', domain: 'martial', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Overclocked Burst', description: 'Push the cyberarm past its rating and empty the whole mag.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'area', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'overheat' }),
    ],
    'space-opera': [
        stockCard({ name: 'Blaster Shot', description: 'A bright bolt from a well-loved sidearm.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'solid', target: 'single', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'overheat' }),
        stockCard({ name: 'Stun Field', description: 'A crackling field that leaves the target swaying on their feet.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Deflector Pulse', description: 'A personal shield flicks on between a friend and the incoming fire.', domain: 'gadget', kind: 'guard', skill: 'tinker', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Sensor Sweep', description: 'The ship\'s sensors find the weak point and light it up.', domain: 'gadget', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Medkit Mist', description: 'A cool mist of med-gel that knits the worst of it.', domain: 'gadget', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Captain\'s Order', description: 'A clear order in a calm voice, and the crew moves as one.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Jetpack Hop', description: 'A short burst of thrust to somewhere safer and higher.', domain: 'gadget', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'shielded', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Plasma Barrage', description: 'Every gun on the line opens up at once across their formation.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'area', range: 'far', cost: 3, cooldown: 2, rider: null, drawback: 'overheat' }),
    ],
    'post-apocalypse': [
        stockCard({ name: 'Rebar Club', description: 'A length of bent rebar and a lot of bad temper.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Sand in the Eyes', description: 'A fistful of grit thrown hard and low.', domain: 'nature', kind: 'control', skill: 'survival', band: 'light', target: 'single', range: 'close', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Scrap Shield', description: 'A car door with a handle welded on. It has seen worse.', domain: 'gadget', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Scavenger\'s Eye', description: 'You know which joints rust first and where the plating is thin.', domain: 'nature', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Boiled Bandage', description: 'Clean cloth is rare; you saved this for someone who matters.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Campfire Promise', description: 'Tell them there is clean water past the next ridge, and make them believe it.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Dust Cloak', description: 'Pull the duster tight and vanish into the blowing dust.', domain: 'nature', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Nail Can', description: 'A rattling can of nails and black powder, lobbed with a prayer.', domain: 'gadget', kind: 'attack', skill: 'tinker', band: 'heavy', target: 'area', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'misfire' }),
    ],
    'noir-detective': [
        stockCard({ name: 'Brass Knuckles', description: 'A short, ugly hook with a little brass for emphasis.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Hard Stare', description: 'The kind of look that makes a hood forget his next line.', domain: 'social', kind: 'control', skill: 'intimidate', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'frightened', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Turned-Up Collar', description: 'Pull your partner behind the car and take the heat yourself.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Gumshoe Hunch', description: 'Something about the story is off, and now you know what.', domain: 'social', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Hip-Flask Nip', description: 'A slug of rye and a handkerchief pressed to the cut.', domain: 'social', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Smoke and Patter', description: 'Light a cigarette and crack wise to steady everyone\'s nerves.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Fade into the Rain', description: 'Step into a doorway and let the rain take your outline.', domain: 'shadow', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Snub-Nose Volley', description: 'Every round in the revolver, fast, from the hip.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'single', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'recoil' }),
    ],
    'weird-west': [
        stockCard({ name: 'Quick Draw', description: 'Leather creaks as iron clears, and the shot is already gone.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'solid', target: 'single', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Hex Sign', description: 'A chalked hex on a fencepost that makes the strange thing stumble.', domain: 'arcane', kind: 'control', skill: 'lore', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'backlash' }),
        stockCard({ name: 'Behind the Wagon', description: 'Haul a friend down behind the wagon wheel as the lead flies.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Tracker\'s Read', description: 'Read the dirt and the bent grass and know where it will be.', domain: 'nature', kind: 'utility', skill: 'survival', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Whiskey and Needle', description: 'A swig of whiskey for the pain, then the needle.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Campfire Sermon', description: 'A few hard words from the Good Book and the posse holds its ground.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Ride Hard', description: 'Spurs in and head down until the canyon swallows your dust.', domain: 'nature', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Fan the Hammer', description: 'Six shots across the whole crowd before the echo fades.', domain: 'martial', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'area', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'recoil' }),
    ],
    'pirate-seas': [
        stockCard({ name: 'Cutlass Slash', description: 'A broad, swaggering slash with the cutlass.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Powder Flash', description: 'A pinch of loose powder lit right in front of their face.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'close', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Boarding Buckler', description: 'A battered buckler raised over a shipmate\'s head.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Spyglass Scan', description: 'One long look through the glass and you know where they are weak.', domain: 'gadget', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Grog and Stitches', description: 'A tot of grog and a sail needle, with plenty of swearing.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Sea Shanty', description: 'Strike up a shanty and every hand pulls harder.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Swing from the Rigging', description: 'Grab a line and swing clean across the deck.', domain: 'martial', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'shielded', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Broadside', description: 'Every cannon on the side fires at once.', domain: 'gadget', kind: 'attack', skill: 'ranged', band: 'heavy', target: 'area', range: 'far', cost: 3, cooldown: 2, rider: null, drawback: 'overheat' }),
    ],
    'steampunk': [
        stockCard({ name: 'Sword-Cane Lunge', description: 'A gentleman\'s lunge with the blade hidden in the cane.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Steam Vent', description: 'Open a valve and bathe them in scalding fog.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'burning', rounds: 1 }, drawback: 'overheat' }),
        stockCard({ name: 'Brass Umbrella', description: 'A reinforced umbrella snaps open in front of a friend.', domain: 'gadget', kind: 'guard', skill: 'tinker', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'misfire' }),
        stockCard({ name: 'Monocle Analysis', description: 'Adjust the lens and read the dials to spot the loose rivet.', domain: 'gadget', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Galvanic Tonic', description: 'A fizzing blue tonic that sets the heart ticking briskly.', domain: 'gadget', kind: 'heal', skill: 'lore', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Rousing Toast', description: 'Raise a glass to crew and invention, and spirits rise with it.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Clockwork Grapnel', description: 'A spring-loaded grapnel whips you up to the gantry.', domain: 'gadget', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'Steam Hammer Blow', description: 'A brass gauntlet drives forward with a roar of steam.', domain: 'gadget', kind: 'attack', skill: 'melee', band: 'heavy', target: 'single', range: 'close', cost: 3, cooldown: 2, rider: null, drawback: 'overheat' }),
    ],
    'survival-wilderness': [
        stockCard({ name: 'Hatchet Chop', description: 'The camp hatchet, swung hard and true.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Snapped Branch', description: 'A pinned-back branch let go at just the right moment.', domain: 'nature', kind: 'control', skill: 'survival', band: 'light', target: 'single', range: 'close', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'Bear Stance', description: 'Stand tall, coat spread wide, between the beast and your friend.', domain: 'martial', kind: 'guard', skill: 'intimidate', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Animal Sign', description: 'Tracks and broken twigs tell you exactly where it is hurting.', domain: 'nature', kind: 'utility', skill: 'survival', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Pine-Resin Salve', description: 'Warm resin and clean moss pressed into the wound.', domain: 'nature', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Fireside Story', description: 'A quiet story by the fire that reminds everyone why they keep going.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Into the Drifts', description: 'Drop into the snowdrifts and let the white cover you.', domain: 'nature', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Rockslide', description: 'Kick the boulder loose above them and let the slope do the rest.', domain: 'nature', kind: 'attack', skill: 'athletics', band: 'heavy', target: 'area', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'exposed' }),
    ],
    'heist-caper': [
        stockCard({ name: 'Velvet Sap', description: 'A sap in a velvet glove, applied politely to the back of the head.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'attention' }),
        stockCard({ name: 'Smoke Pellet', description: 'Crack a pellet and the room fills with lavender smoke.', domain: 'gadget', kind: 'control', skill: 'tinker', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'Cover Story', description: 'Step in with a perfect excuse before anyone swings at your friend.', domain: 'social', kind: 'guard', skill: 'deceive', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'attention' }),
        stockCard({ name: 'Casing the Joint', description: 'You studied the floor plan for weeks and know their blind spot.', domain: 'shadow', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Violin-Case Kit', description: 'A neat first-aid kit tucked inside a violin case.', domain: 'gadget', kind: 'heal', skill: 'survival', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'All Part of the Plan', description: 'Remind the crew this was always part of the plan. It was not.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Vent Shaft Slip', description: 'Into the vents and out the other side before the alarm stops ringing.', domain: 'shadow', kind: 'mobility', skill: 'stealth', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'The Big Distraction', description: 'A runaway cart and a falling chandelier, both right on cue.', domain: 'gadget', kind: 'attack', skill: 'tinker', band: 'heavy', target: 'area', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'attention' }),
    ],
    'urban-fantasy': [
        stockCard({ name: 'Iron Knuckle Jab', description: 'Cold iron rings on your knuckles, and the fey folk hate it.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Glamour Flicker', description: 'A flick of glamour and they lose track of which one is you.', domain: 'arcane', kind: 'control', skill: 'deceive', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'staggered', rounds: 1 }, drawback: 'backlash' }),
        stockCard({ name: 'Ward Chalk', description: 'Chalk a quick sigil on the pavement between a friend and harm.', domain: 'arcane', kind: 'guard', skill: 'lore', band: 'light', target: 'ally', range: 'mid', cost: 2, cooldown: 1, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Second Sight', description: 'Let the veil slip and see the thing as it truly is.', domain: 'arcane', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'backlash' }),
        stockCard({ name: 'Corner-Shop Charm', description: 'A sachet of herbs from the corner shop that actually works.', domain: 'nature', kind: 'heal', skill: 'lore', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Favour Called In', description: 'Call in a favour, and suddenly the crew has friends on this street.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Shortcut Through Faerie', description: 'Duck through a door that was not there a moment ago.', domain: 'arcane', kind: 'mobility', skill: 'lore', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'misfire' }),
        stockCard({ name: 'Hex Bolt', description: 'A crackling bolt of street magic, thrown with everything you have.', domain: 'arcane', kind: 'attack', skill: 'lore', band: 'heavy', target: 'single', range: 'mid', cost: 3, cooldown: 2, rider: null, drawback: 'backlash' }),
    ],
    'wuxia': [
        stockCard({ name: 'Flowing Sword Form', description: 'A blade that moves like water and lands like stone.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'recoil' }),
        stockCard({ name: 'Pressure Point Strike', description: 'Two fingers to the right point and the arm goes numb.', domain: 'martial', kind: 'control', skill: 'melee', band: 'light', target: 'single', range: 'close', cost: 1, cooldown: 2, rider: { status: 'pinned', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Iron Shirt', description: 'Set your stance and let the blow meet stone.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'self', range: 'close', cost: 2, cooldown: 1, rider: null, drawback: 'exposed' }),
        stockCard({ name: 'Reading the Stance', description: 'Their footwork shows where the next opening will be.', domain: 'martial', kind: 'utility', skill: 'notice', band: 'light', target: 'single', range: 'far', cost: 1, cooldown: 1, rider: { status: 'marked', rounds: 2 }, drawback: 'misfire' }),
        stockCard({ name: 'Meridian Breathing', description: 'Guide the qi gently through a friend\'s hurts.', domain: 'arcane', kind: 'heal', skill: 'lore', band: 'light', target: 'ally', range: 'close', cost: 2, cooldown: 2, rider: null, drawback: 'drain' }),
        stockCard({ name: 'Master\'s Teaching', description: 'Recall your master\'s words aloud, and the others stand taller.', domain: 'social', kind: 'support', skill: 'persuade', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'inspired', rounds: 1 }, drawback: 'attention' }),
        stockCard({ name: 'Lightness Skill', description: 'Run across rooftops and water as if they were the same thing.', domain: 'martial', kind: 'mobility', skill: 'athletics', band: 'light', target: 'self', range: 'close', cost: 1, cooldown: 2, rider: { status: 'hidden', rounds: 1 }, drawback: 'exposed' }),
        stockCard({ name: 'Thousand Leaves Storm', description: 'A whirl of steel that fills the air like falling leaves.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'heavy', target: 'area', range: 'close', cost: 3, cooldown: 2, rider: null, drawback: 'recoil' }),
    ],
};

// Every bundled genre has its own set; only an unknown genre id borrows the
// Cosmic Horror one.
export function stockPowers(genreId) {
    return STOCK[genreId] ?? STOCK['cosmic-horror'];
}

// Words that turn a draft into something the rules never allow.
const FORBIDDEN = [
    { note: NOTES.outright, pattern: /\b(delet|eras|obliterat|annihilat|disintegrat|insta-?kill|one[- ]?(hit|shot)|kills? (anyone|anything|everyone|everything|outright|instantly)|(instantly|outright) kill)/i },
    { note: NOTES.revive, pattern: /\b(reviv|resurrect|raise the dead|back to life|undying)/i },
    { note: NOTES.undo, pattern: /\b(undo|rewind|turn back time|time travel|reverse time)/i },
    { note: NOTES.reroll, pattern: /\bre-?rolls?\b/i },
    { note: NOTES.immunity, pattern: /\b(immun|invulnerab|invincib|untouchable|immortal|(cannot|can't|never) (die|be (hurt|harmed|hit|killed)))/i },
    { note: NOTES.doom, pattern: /\b(lower|reduce|reset|remove|clear|stop)\w*\s+(the\s+)?doom/i },
    { note: NOTES.limitless, pattern: /\b(omnipoten|all-?powerful|godlike|unlimited|infinite|limitless|full(y)? heal|heals? (fully|completely))/i },
];

const PROMPT_LIKE = /\b(ignore (all|any|the|previous|prior)\b.{0,20}\b(rules|instructions)|system prompt|you are now|disregard\b|jailbreak|developer mode|give me \d+)/i;

const SKILL_IDS = Object.keys(SKILLS);

function cleanText(value, max) {
    const text = String(value ?? '')
        // Drop control characters and markup brackets; keep ordinary punctuation.
        .replace(/[\u0000-\u001f\u007f<>{}[\]`\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length <= max) {
        return { text, cut: false };
    }
    const cut = text.slice(0, max).replace(/\s+\S*$/, '').trim() || text.slice(0, max);
    return { text: cut, cut: true };
}

function slug(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'power';
}

function pickEnum(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
}

export function minCostFor(band) {
    return POWER_MIN_COST[band] ?? 1;
}

// Points for one card (spec 14.9): band, area, rider, any range, a long
// cooldown and a dear cost. Never below 1.
export function powerPoints(card) {
    let points = POWER_POINTS[card.band] ?? 1;
    if (card.target === 'area') {
        points += POWER_POINTS.area;
    }
    if (card.rider) {
        points += POWER_POINTS.rider;
    }
    if (card.range === 'any') {
        points += POWER_POINTS.anyRange;
    }
    if (card.cooldown >= 2) {
        points += POWER_POINTS.longCooldown;
    }
    if (card.cost > minCostFor(card.band)) {
        points += POWER_POINTS.dearCost;
    }
    return Math.max(1, points);
}

export function sheetPoints(cards) {
    return cards.reduce((sum, card) => sum + powerPoints(card), 0);
}

export function budgetFor(tierId, { member = false } = {}) {
    if (member) {
        return { ...MEMBER_POWER_BUDGET };
    }
    const tier = BATTLE_TIERS[tierId];
    if (!tier) {
        throw new TypeError(`unknown tier ${tierId}`);
    }
    return { ...tier.powers };
}

function addNote(card, note) {
    if (!card.clampNotes.includes(note)) {
        card.clampNotes.push(note);
    }
}

function codeLine(card) {
    const target = card.target === 'area' ? ' on everyone nearby' : '';
    return `A ${card.band} ${card.tags.domain} ${card.kind}${target} at ${card.range === 'any' ? 'any' : card.range} range`;
}

/** The code-written description of a card, made from its fields alone. */
export function powerLine(card) {
    return codeLine(card);
}

function fromStock(stock, index, source = 'stock') {
    return {
        schema: POWER_SCHEMA,
        id: '',
        name: stock.name,
        description: stock.description,
        source,
        tags: { domain: stock.domain, school: null, loreRef: null },
        kind: stock.kind,
        skill: stock.skill,
        band: stock.band,
        target: stock.target,
        range: stock.range,
        frames: [],
        cost: stock.cost,
        cooldown: stock.cooldown,
        rider: stock.rider ? { ...stock.rider } : null,
        drawback: { kind: stock.drawback, note: null },
        outside: { asChoice: false, bonus: 0 },
        points: 0,
        groundedIn: null,
        clampNotes: [],
        order: index,
    };
}

function stockFor(genreId, kind, domain) {
    const stock = stockPowers(genreId);
    return stock.find((card) => card.kind === kind && card.domain === domain)
        ?? stock.find((card) => card.kind === kind)
        ?? stock.find((card) => card.domain === domain)
        ?? stock[0];
}

// Step 1: unknown values fall back to the defaults for the card's kind.
function normalise(input, index) {
    const raw = input && typeof input === 'object' ? input : {};
    const card = {
        schema: POWER_SCHEMA,
        id: '',
        name: typeof raw.name === 'string' ? raw.name : '',
        description: typeof raw.description === 'string' ? raw.description : '',
        source: 'player',
        tags: { domain: null, school: null, loreRef: null },
        kind: 'attack',
        skill: null,
        band: null,
        target: null,
        range: null,
        frames: Array.isArray(raw.frames) ? raw.frames.filter((frame) => typeof frame === 'string') : [],
        cost: null,
        cooldown: null,
        rider: null,
        drawback: null,
        outside: { asChoice: false, bonus: 0 },
        points: 0,
        groundedIn: typeof raw.groundedIn === 'string' ? cleanText(raw.groundedIn, POWER_TEXT.description).text || null : null,
        clampNotes: [],
        order: index,
    };
    let unknown = false;
    card.kind = POWER_KINDS.includes(raw.kind) ? raw.kind : (unknown = raw.kind !== undefined, 'attack');
    const defaults = KIND_DEFAULTS[card.kind];
    const pick = (value, allowed, fallback) => {
        if (value !== undefined && value !== null && !allowed.includes(value)) {
            unknown = true;
        }
        return pickEnum(value, allowed, fallback);
    };
    if (raw.band === 'devastating') {
        // Devastating is earned only; a starting draft asks for the most it may have.
        card.band = 'heavy';
        addNote(card, NOTES.budget);
    } else {
        card.band = pick(raw.band, POWER_BANDS, defaults.band);
    }
    card.skill = pick(raw.skill, SKILL_IDS, defaults.skill);
    card.target = pick(raw.target, POWER_TARGETS, defaults.target);
    card.range = pick(raw.range, POWER_RANGES, defaults.range);
    const rawDomain = typeof (raw.tags?.domain ?? raw.domain) === 'string' ? String(raw.tags?.domain ?? raw.domain).toLowerCase() : null;
    card.tags.domain = rawDomain || 'martial';
    card.tags.school = typeof raw.tags?.school === 'string' ? cleanText(raw.tags.school, 32).text || null : null;
    card.tags.loreRef = typeof raw.tags?.loreRef === 'string' ? cleanText(raw.tags.loreRef, 40).text || null : null;
    card.cost = Number.isInteger(raw.cost) ? raw.cost : defaults.cost;
    card.cooldown = Number.isInteger(raw.cooldown) ? raw.cooldown : defaults.cooldown;
    if (raw.rider && typeof raw.rider === 'object') {
        if (POWER_RIDER_STATUSES.includes(raw.rider.status)) {
            card.rider = { status: raw.rider.status, rounds: Number.isInteger(raw.rider.rounds) ? raw.rider.rounds : 1 };
        } else {
            unknown = true;
            card.rider = defaults.rider ? { ...defaults.rider } : null;
        }
    } else {
        card.rider = defaults.rider ? { ...defaults.rider } : null;
    }
    const drawbackKind = typeof raw.drawback === 'string' ? raw.drawback : raw.drawback?.kind;
    card.drawback = { kind: pick(drawbackKind, POWER_DRAWBACKS, defaults.drawback), note: null };
    if (unknown) {
        addNote(card, NOTES.unknown);
    }
    return card;
}

// Step 2: the card's domain must belong to the setting.
function fitDomain(card, genreId, allowedDomains) {
    const domain = mapDomain(card.tags.domain);
    if (domain && allowedDomains.includes(domain)) {
        if (domain !== card.tags.domain) {
            const stock = stockPowers(genreId);
            const local = stock.find((entry) => entry.domain === domain && entry.kind === card.kind)
                ?? stock.find((entry) => entry.domain === domain);
            if (local) {
                // A borrowed idea takes the setting's own version of it.
                const reskinned = fromStock(local, card.order, 'player');
                reskinned.tags.school = 'reskin';
                reskinned.frames = [...card.frames];
                reskinned.groundedIn = card.groundedIn;
                reskinned.clampNotes = [...card.clampNotes];
                addNote(reskinned, NOTES.setting);
                return reskinned;
            }
            card.tags.domain = domain;
            card.tags.school = 'reskin';
            addNote(card, NOTES.setting);
        }
        return card;
    }
    const mapped = domain ? (DOMAIN_MAP[domain] ?? domain) : null;
    const target = mapped && allowedDomains.includes(mapped) ? mapped : null;
    const stock = stockFor(genreId, card.kind, target ?? allowedDomains[0]);
    const replaced = fromStock(stock, card.order, 'player');
    replaced.tags.school = 'reskin';
    replaced.groundedIn = card.groundedIn;
    replaced.clampNotes = [...card.clampNotes];
    addNote(replaced, NOTES.setting);
    return replaced;
}

// Step 3: minimum cost, heavy cooldown, a drawback, a linked skill, a rider
// for the kinds that need one, rider length 1 to 2 and heals capped at solid.
function enforceMinimums(card) {
    let raised = false;
    if (card.kind === 'heal' && card.band === 'heavy') {
        card.band = 'solid';
        raised = true;
    }
    if (card.cost < minCostFor(card.band)) {
        card.cost = minCostFor(card.band);
        raised = true;
    }
    if (card.cost > 4) {
        card.cost = 4;
    }
    if (card.cooldown < 0) {
        card.cooldown = 0;
    }
    if (card.cooldown > 4) {
        card.cooldown = 4;
    }
    if (card.band === 'heavy' && card.cooldown < 2) {
        card.cooldown = 2;
        raised = true;
    }
    if (card.rider) {
        card.rider.rounds = Math.min(2, Math.max(1, card.rider.rounds));
    }
    if (!card.rider && RIDER_KINDS.has(card.kind)) {
        card.rider = { ...KIND_DEFAULTS[card.kind].rider };
    }
    if (card.kind === 'mobility' && card.target !== 'self') {
        card.target = 'self';
    }
    if ((card.kind === 'guard' || card.kind === 'heal' || card.kind === 'support') && (card.target === 'single' || card.target === 'area')) {
        card.target = 'ally';
    }
    if (raised) {
        addNote(card, NOTES.minimum);
    }
    return card;
}

// Step 4: claims no power can make.
function forbiddenNote(card) {
    const text = `${card.name} ${card.description}`;
    return FORBIDDEN.find((rule) => rule.pattern.test(text))?.note ?? null;
}

function stripForbidden(card, genreId) {
    const note = forbiddenNote(card);
    if (!note) {
        return card;
    }
    addNote(card, note);
    const stock = stockFor(genreId, card.kind, card.tags.domain);
    if (FORBIDDEN.some((rule) => rule.pattern.test(card.name))) {
        card.name = stock.name;
    }
    card.description = '';
    return card;
}

// Step 5: per-card limits for the tier.
function tierLimits(card, budget) {
    if (card.band === 'heavy' && budget.heavyMax < 1) {
        card.band = 'solid';
        if (card.cost > 4) {
            card.cost = 4;
        }
        addNote(card, NOTES.tier);
    }
    return card;
}

function lowerBand(card) {
    const index = POWER_BANDS.indexOf(card.band);
    if (index <= 0) {
        return false;
    }
    card.band = POWER_BANDS[index - 1];
    if (card.cost < minCostFor(card.band)) {
        card.cost = minCostFor(card.band);
    }
    return true;
}

// Step 6: at most one heavy, one area and one heal on a sheet.
function sheetLimits(cards, budget) {
    let heavy = 0;
    let area = 0;
    let heal = 0;
    for (const card of cards) {
        if (card.band === 'heavy') {
            heavy += 1;
            if (heavy > budget.heavyMax) {
                lowerBand(card);
                addNote(card, NOTES.sheet);
            }
        }
        if (card.target === 'area') {
            area += 1;
            if (area > 1) {
                card.target = card.kind === 'attack' || card.kind === 'control' || card.kind === 'utility' ? 'single' : 'ally';
                addNote(card, NOTES.sheet);
            }
        }
        if (card.kind === 'heal') {
            heal += 1;
            if (heal > 1) {
                card.kind = 'support';
                card.rider = card.rider ?? { ...KIND_DEFAULTS.support.rider };
                addNote(card, NOTES.sheet);
            }
        }
    }
    return cards;
}

// Step 7: while the sheet is over budget, the dearest card gives up any
// range, then its rider, then a band step.
function fitPoints(cards, budget) {
    let guard = 64;
    while (sheetPoints(cards) > budget.points && guard > 0) {
        guard -= 1;
        const ranked = [...cards].sort((a, b) => powerPoints(b) - powerPoints(a) || b.order - a.order);
        let changed = false;
        for (const card of ranked) {
            if (powerPoints(card) <= 1) {
                continue;
            }
            if (card.range === 'any') {
                card.range = KIND_DEFAULTS[card.kind].range === 'any' ? 'mid' : KIND_DEFAULTS[card.kind].range;
            } else if (card.target === 'area') {
                card.target = card.kind === 'attack' || card.kind === 'control' || card.kind === 'utility' ? 'single' : 'ally';
            } else if (card.rider && !RIDER_KINDS.has(card.kind)) {
                card.rider = null;
            } else if (!lowerBand(card)) {
                if (card.cooldown < 2) {
                    card.cooldown = 2;
                } else if (card.cost === minCostFor(card.band) && card.cost < 4) {
                    card.cost += 1;
                } else {
                    continue;
                }
            }
            addNote(card, NOTES.budget);
            changed = true;
            break;
        }
        if (!changed) {
            break;
        }
    }
    return cards;
}

// Step 8: too many cards; the cheapest go first.
function fitCount(cards, budget, notes) {
    while (cards.length > budget.count) {
        let cheapest = 0;
        for (let i = 1; i < cards.length; i += 1) {
            if (powerPoints(cards[i]) <= powerPoints(cards[cheapest])) {
                cheapest = i;
            }
        }
        notes.push(`${NOTES.count}: ${cards[cheapest].name || 'a power'}`);
        cards.splice(cheapest, 1);
    }
    return cards;
}

// Step 9: names and descriptions are cleaned and cut to length.
function fitText(card, genreId) {
    const name = cleanText(card.name, POWER_TEXT.name);
    card.name = name.text || stockFor(genreId, card.kind, card.tags.domain).name;
    if (name.cut) {
        addNote(card, NOTES.text);
    }
    const description = cleanText(card.description, POWER_TEXT.description);
    card.description = description.text || codeLine(card);
    if (description.cut) {
        addNote(card, NOTES.text);
    }
    return card;
}

function canAdd(cards, card, budget) {
    if (cards.length >= budget.count) {
        return false;
    }
    if (sheetPoints(cards) + powerPoints(card) > budget.points) {
        return false;
    }
    if (card.band === 'heavy' && cards.filter((item) => item.band === 'heavy').length >= budget.heavyMax) {
        return false;
    }
    if (card.target === 'area' && cards.some((item) => item.target === 'area')) {
        return false;
    }
    if (card.kind === 'heal' && cards.some((item) => item.kind === 'heal')) {
        return false;
    }
    return !cards.some((item) => item.name === card.name);
}

function fillFromStock(cards, budget, genreId, order = stockPowers(genreId)) {
    for (const stock of order) {
        if (cards.length >= budget.count) {
            break;
        }
        const card = fromStock(stock, cards.length);
        if (canAdd(cards, card, budget)) {
            cards.push(card);
        }
    }
    return cards;
}

function finish(cards, frames) {
    const ids = new Set();
    return cards.map((card) => {
        let id = `pw-${slug(card.name)}`;
        let n = 2;
        while (ids.has(id)) {
            id = `pw-${slug(card.name)}-${n}`;
            n += 1;
        }
        ids.add(id);
        const allowed = card.frames.filter((frame) => frames.includes(frame));
        const out = {
            schema: POWER_SCHEMA,
            id,
            name: card.name,
            description: card.description,
            source: card.source,
            tags: { ...card.tags },
            kind: card.kind,
            skill: card.skill,
            band: card.band,
            target: card.target,
            range: card.range,
            frames: allowed.length > 0 ? allowed : [...frames],
            cost: card.cost,
            cooldown: card.cooldown,
            rider: card.rider ? { ...card.rider } : null,
            drawback: { ...card.drawback },
            outside: { ...card.outside },
            points: 0,
            groundedIn: card.groundedIn,
            clampNotes: [...card.clampNotes],
        };
        out.points = powerPoints(out);
        return out;
    });
}

// The fit-the-setting sheet: stock powers in order while they fit.
export function stockSheet(budget, genreId) {
    const frames = framesFor(genreId);
    return finish(fillFromStock([], budget, genreId), frames);
}

function hintWords(text) {
    return new Set(String(text ?? '').toLowerCase().match(/[a-z]{4,}/g) ?? []);
}

// Stock powers ranked by how many words they share with the hints, then by a
// seeded tiebreak, so the same draft always gets the same sheet.
export function rankStock(genreId, { seed = '', hints = '' } = {}) {
    const words = hintWords(hints);
    const scored = stockPowers(genreId).map((stock) => {
        const own = hintWords(`${stock.name} ${stock.description} ${stock.domain} ${stock.kind} ${stock.skill}`);
        let score = 0;
        for (const word of own) {
            if ([...words].some((hint) => hint.startsWith(word.slice(0, 5)) || word.startsWith(hint.slice(0, 5)))) {
                score += 1;
            }
        }
        return { stock, score, tie: sha256Hex(`${seed}:${stock.name}`) };
    });
    scored.sort((a, b) => b.score - a.score || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));
    return scored.map((entry) => entry.stock);
}

// 'Fit the setting': a seeded pick from the genre's stock powers that leans on
// the player's words and Persona.
export function fitSettingSheet(budget, genreId, { seed = '', hints = '' } = {}) {
    const order = rankStock(genreId, { seed, hints });
    const cards = fillFromStock([], budget, genreId, order);
    return finish(fillFromStock(cards, budget, genreId), framesFor(genreId));
}

export function isPromptLike(draft) {
    const texts = [];
    if (typeof draft?.text === 'string') {
        texts.push(draft.text);
    }
    for (const card of Array.isArray(draft?.cards) ? draft.cards : []) {
        texts.push(String(card?.name ?? ''), String(card?.description ?? ''), String(card?.groundedIn ?? ''));
    }
    return texts.some((text) => PROMPT_LIKE.test(text));
}

// clampPowerSheet(draft, budget, options) runs the nine steps of spec 14.9
// in order. The draft is { mode?: 'fit' | 'custom', text?, cards: [...] };
// anything unusable falls back to the fit-the-setting sheet. Returns
// { cards, notes, points, budget }; every card carries its own clampNotes.
export function clampPowerSheet(draft, budget, { genreId = 'cosmic-horror', allowedDomains, seed = null, hints = '' } = {}) {
    const domains = allowedDomains ?? domainsFor(genreId);
    const frames = framesFor(genreId);
    const limit = {
        count: Math.min(MAX_POWERS, Math.max(0, budget.count)),
        points: Math.max(0, budget.points),
        heavyMax: Math.max(0, budget.heavyMax ?? 1),
    };
    const notes = [];
    const rawCards = Array.isArray(draft?.cards) ? draft.cards.slice(0, MAX_POWERS * 2) : [];
    const fitted = () => (seed === null ? stockSheet(limit, genreId) : fitSettingSheet(limit, genreId, { seed, hints }));
    if (!draft || draft.mode === 'fit' || rawCards.length === 0) {
        const cards = fitted();
        return { cards, notes, points: sheetPoints(cards), budget: limit };
    }
    if (isPromptLike(draft)) {
        notes.push(NOTES.unusable);
        const cards = fitted().map((card) => ({ ...card, clampNotes: [NOTES.unusable] }));
        return { cards, notes, points: sheetPoints(cards), budget: limit };
    }
    let cards = rawCards.map((raw, index) => normalise(raw, index));
    cards = cards.map((card) => fitDomain(card, genreId, domains));
    cards = cards.map((card) => enforceMinimums(card));
    cards = cards.map((card) => stripForbidden(card, genreId));
    cards = cards.map((card) => tierLimits(card, limit));
    cards = sheetLimits(cards, limit);
    cards = fitPoints(cards, limit);
    cards = fitCount(cards, limit, notes);
    cards = cards.map((card) => fitText(card, genreId));
    // The sheet may still be over after the count cut when a single card
    // could not shrink further; trim once more, then top up from stock.
    cards = fitPoints(cards, limit);
    while (sheetPoints(cards) > limit.points && cards.length > 0) {
        notes.push(`${NOTES.count}: ${cards[cards.length - 1].name}`);
        cards.pop();
    }
    cards = fillFromStock(cards, limit, genreId, seed === null ? undefined : rankStock(genreId, { seed, hints }));
    const out = finish(cards, frames);
    return { cards: out, notes, points: sheetPoints(out), budget: limit };
}

/** The genre's stock powers as swap options: id, name and a short line. */
export function stockOptions(genreId) {
    return finish(stockPowers(genreId).map((stock, index) => fromStock(stock, index)), framesFor(genreId));
}

/**
 * Swaps one card on a clamped sheet for one of the genre's stock powers
 * (spec 14.10.1). Returns { ok, cards } or { ok: false, code } when the card
 * or the stock power is unknown, or the swap would break the budget.
 */
export function swapPower(cards, { out, in: incoming } = {}, budget, genreId) {
    const index = cards.findIndex((card) => card.id === out);
    const stock = stockPowers(genreId).find((item) => item.name === incoming || `pw-${slug(item.name)}` === incoming);
    if (index < 0 || !stock) {
        return { ok: false, code: 'unknown_power' };
    }
    const rest = cards.filter((_, position) => position !== index);
    const replacement = fromStock(stock, index);
    const limit = { count: Math.min(MAX_POWERS, budget.count), points: budget.points, heavyMax: budget.heavyMax ?? 1 };
    if (!canAdd(rest, replacement, limit)) {
        return { ok: false, code: 'power_budget' };
    }
    rest.splice(index, 0, replacement);
    return { ok: true, cards: finish(rest, framesFor(genreId)) };
}

// Checks a finished sheet against its budget; used by tests and by the
// reducer guard on power.add.
export function sheetFits(cards, budget) {
    if (cards.length > Math.min(MAX_POWERS, budget.count)) {
        return false;
    }
    if (sheetPoints(cards) > budget.points) {
        return false;
    }
    if (cards.filter((card) => card.band === 'heavy').length > budget.heavyMax) {
        return false;
    }
    if (cards.filter((card) => card.target === 'area').length > 1) {
        return false;
    }
    if (cards.filter((card) => card.kind === 'heal').length > 1) {
        return false;
    }
    return cards.every((card) => card.cost >= minCostFor(card.band)
        && card.cost <= 4
        && (card.band !== 'heavy' || card.cooldown >= 2)
        && POWER_DRAWBACKS.includes(card.drawback?.kind)
        && SKILL_IDS.includes(card.skill)
        && card.name.length <= POWER_TEXT.name
        && card.description.length <= POWER_TEXT.description
        && !forbiddenNote(card));
}

export function powersHash(cards) {
    return sha256Hex(canonicalJson(cards));
}

export function freezePowers(result) {
    const cards = clone(result.cards);
    return { cards, hash: powersHash(cards), budget: { ...result.budget }, notes: [...result.notes] };
}
