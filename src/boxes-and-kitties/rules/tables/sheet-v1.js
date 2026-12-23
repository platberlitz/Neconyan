import { deepFreeze } from '../canonical.js';

// Persona sheet tables for bk-sheet/1 (plan 8.2): the budgets, the closed
// effect catalogue and the default set each archetype carries. Kept apart from
// v1.js so RULES_HASH and every campaign begun before sheets stay as they were.
// A shipped change here is a new version file, never an edit.

export const SHEET_RULES_VERSION = 'bk-sheet/1';

export const SHEET_KINDS = ['persona', 'archetype'];

// The archetype budget, exactly: seven attributes of 3 to 8 totalling 35, and
// 60 training points with at most 25 in one skill. The shapes hold a sheet to
// the archetypes' own spread: the highest attribute at most 8, the next at most
// 7, the rest at most 6; the highest training 25, the next 20, then 15, 15 and 10.
export const SHEET_BUDGET = {
    attributeMin: 3,
    attributeMax: 8,
    attributeTotal: 35,
    attributeShape: [8, 7, 6, 6, 6, 6, 6],
    trainingTotal: 60,
    trainingMax: 25,
    trainingShape: [25, 20, 15, 15, 10, 10, 10, 10, 10, 10, 10, 10],
};

// Specialities: 2 to 4, each tied to one parent skill. A rank costs 5 of the
// 60 training points (the plan's starting value of 3 failed the balance gate
// of plan 8.5 by up to 1.2 points); at most 4 ranks in total.
export const SPECIALITY_RULES = {
    min: 2,
    max: 4,
    rankMax: 2,
    ranksTotal: 4,
    rankCost: 5,
    bonus: [0, 5, 10],
};

// The closed battle conditions a combat speciality may carry.
export const SPECIALITY_BATTLE_CONDITIONS = {
    'range-close': { label: 'at close range' },
    'range-mid': { label: 'at middle range' },
    'range-far': { label: 'at long range' },
    'frame-fight': { label: 'in a fight' },
    'frame-showdown': { label: 'in a showdown' },
    'frame-chase': { label: 'in a chase' },
    'target-hurt': { label: 'against a foe below half strength' },
    'first-round': { label: 'in the first round' },
};

export const SHEET_COUNTS = {
    traitsMin: 2,
    traitsMax: 3,
    perks: 3,
    perkPoints: 4,
    weaknesses: 3,
    weaknessPoints: 4,
};

export const SHEET_TEXT = {
    skillLabel: 24,
    name: 32,
    sentence: 160,
    groundedIn: 80,
};

// Conditions: each one a fact code can test without judgement.
export const SHEET_CONDITIONS = {
    always: { label: '' },
    alone: { label: 'when acting alone' },
    party: { label: 'with the party beside them' },
    risky: { label: 'on high or deadly risks' },
    hurt: { label: 'at half Health or less' },
    battle: { label: 'in battle' },
    assisting: { label: 'when helping someone' },
    'frame-fight': { label: 'in a fight' },
    'frame-showdown': { label: 'in a showdown' },
    'frame-chase': { label: 'in a chase' },
    stake: { label: 'when {param} is at stake' },
    status: { label: 'while {param}' },
};

export const SHEET_PARAM_KINDS = ['skill', 'group', 'stake', 'status'];

// Statuses a sheet entry may lengthen or shorten: the ones that run out by turns.
export const SHEET_TIMED_STATUSES = ['bleeding', 'poisoned', 'frightened'];

// Statuses a 'while' condition may name.
export const SHEET_CONDITION_STATUSES = ['wounded', 'frightened', 'exhausted', 'marked', 'cornered', 'hidden', 'poisoned', 'bleeding'];

// The closed effect catalogue (plan 8.2). A strength applies the amount; a cost
// applies it the other way. Prices: 5 on one skill under a condition is 1 point;
// 5 on a group or on every check under a narrow condition, or 10 on one skill,
// is 2; harm 2, Resolve 1, a status turn, maximum Health 2, maximum Resolve 1
// and rest 2 are 1 point each. `member` entries suit a party member's light
// sheet; `recovery` strengths are never offered on Ironcat.
export const SHEET_EFFECTS = {
    'skill-alone': { effect: 'target', scope: 'skill', amount: 5, condition: 'alone', param: 'skill', points: 1 },
    'skill-party': { effect: 'target', scope: 'skill', amount: 5, condition: 'party', param: 'skill', points: 1 },
    'skill-risky': { effect: 'target', scope: 'skill', amount: 5, condition: 'risky', param: 'skill', points: 1 },
    'skill-hurt': { effect: 'target', scope: 'skill', amount: 5, condition: 'hurt', param: 'skill', points: 1 },
    'skill-battle': { effect: 'target', scope: 'skill', amount: 5, condition: 'battle', param: 'skill', points: 1 },
    'skill-assisting': { effect: 'target', scope: 'skill', amount: 5, condition: 'assisting', param: 'skill', points: 1 },
    'skill-ten-alone': { effect: 'target', scope: 'skill', amount: 10, condition: 'alone', param: 'skill', points: 2 },
    'skill-ten-party': { effect: 'target', scope: 'skill', amount: 10, condition: 'party', param: 'skill', points: 2 },
    'skill-ten-risky': { effect: 'target', scope: 'skill', amount: 10, condition: 'risky', param: 'skill', points: 2 },
    'skill-ten-battle': { effect: 'target', scope: 'skill', amount: 10, condition: 'battle', param: 'skill', points: 2 },
    'group-alone': { effect: 'target', scope: 'group', amount: 5, condition: 'alone', param: 'group', points: 2 },
    'group-party': { effect: 'target', scope: 'group', amount: 5, condition: 'party', param: 'group', points: 2 },
    'group-risky': { effect: 'target', scope: 'group', amount: 5, condition: 'risky', param: 'group', points: 2 },
    'group-hurt': { effect: 'target', scope: 'group', amount: 5, condition: 'hurt', param: 'group', points: 2 },
    'group-battle': { effect: 'target', scope: 'group', amount: 5, condition: 'battle', param: 'group', points: 2 },
    'all-stake': { effect: 'target', scope: 'all', amount: 5, condition: 'stake', param: 'stake', points: 2 },
    'all-status': { effect: 'target', scope: 'all', amount: 5, condition: 'status', param: 'status', points: 2 },
    'all-fight': { effect: 'target', scope: 'all', amount: 5, condition: 'frame-fight', param: null, points: 2, member: true },
    'all-showdown': { effect: 'target', scope: 'all', amount: 5, condition: 'frame-showdown', param: null, points: 2, member: true },
    'all-chase': { effect: 'target', scope: 'all', amount: 5, condition: 'frame-chase', param: null, points: 2, member: true },
    'all-hurt': { effect: 'target', scope: 'all', amount: 5, condition: 'hurt', param: null, points: 2, member: true },
    'harm-alone': { effect: 'harm', amount: 2, condition: 'alone', param: null, points: 1 },
    'harm-party': { effect: 'harm', amount: 2, condition: 'party', param: null, points: 1 },
    'harm-risky': { effect: 'harm', amount: 2, condition: 'risky', param: null, points: 1 },
    'harm-hurt': { effect: 'harm', amount: 2, condition: 'hurt', param: null, points: 1 },
    'nerve-alone': { effect: 'nerve', amount: 1, condition: 'alone', param: null, points: 1 },
    'nerve-party': { effect: 'nerve', amount: 1, condition: 'party', param: null, points: 1 },
    'nerve-risky': { effect: 'nerve', amount: 1, condition: 'risky', param: null, points: 1 },
    'nerve-hurt': { effect: 'nerve', amount: 1, condition: 'hurt', param: null, points: 1 },
    'status-length': { effect: 'status-length', amount: 1, condition: 'always', param: 'status', points: 1 },
    'max-health': { effect: 'max-health', amount: 2, condition: 'always', param: null, points: 1 },
    'max-resolve': { effect: 'max-resolve', amount: 1, condition: 'always', param: null, points: 1 },
    rest: { effect: 'rest', amount: 2, condition: 'always', param: null, points: 1, recovery: true },
};

// The default set each archetype carries (plan 8.2): two traits, three perks
// worth 4 points and three weaknesses worth 4 points. Target and harm entries
// only, so an archetype keeps today's Health, Resolve and rest exactly.
export const ARCHETYPE_SETS = {
    bruiser: {
        traits: [
            { name: 'Heavy Hands', sentence: 'Every blow lands like a dropped crate, but quiet work feels clumsy.', edge: ['skill-battle', 'melee'], flaw: ['skill-alone', 'stealth'] },
            { name: 'Thick Skin', sentence: 'Shrugs off scrapes that would floor others, yet hates being rushed into talk.', edge: ['harm-risky', null], flaw: ['skill-risky', 'persuade'] },
        ],
        perks: [
            { name: 'Wall of Muscle', sentence: 'Stands firm when a fight turns ugly.', effect: ['group-battle', 'combat'] },
            { name: 'Loud Presence', sentence: 'A raised voice clears a room quickly.', effect: ['skill-party', 'intimidate'] },
            { name: 'Scrapper', sentence: 'Fights harder once bloodied.', effect: ['skill-hurt', 'melee'] },
        ],
        weaknesses: [
            { name: 'All Thumbs', sentence: 'Fine mechanisms and patient tinkering go badly.', effect: ['group-alone', 'utility'] },
            { name: 'Blunt Tongue', sentence: 'Says the true thing at the worst moment.', effect: ['skill-party', 'deceive'] },
            { name: 'Short Fuse', sentence: 'Loses composure when the stakes climb.', effect: ['nerve-risky', null] },
        ],
    },
    scout: {
        traits: [
            { name: 'Keen Eyes', sentence: 'Spots the glint in the grass, but stares a beat too long.', edge: ['skill-alone', 'notice'], flaw: ['skill-party', 'persuade'] },
            { name: 'Light Feet', sentence: 'Moves without a sound, and hits without much weight.', edge: ['skill-alone', 'stealth'], flaw: ['skill-battle', 'melee'] },
        ],
        perks: [
            { name: 'Lone Tracker', sentence: 'Reads a trail best with no one else about.', effect: ['group-alone', 'utility'] },
            { name: 'Steady Aim', sentence: 'Keeps a calm aim when it matters.', effect: ['skill-risky', 'ranged'] },
            { name: 'Wild Sense', sentence: 'Knows the land when the going gets hard.', effect: ['skill-hurt', 'survival'] },
        ],
        weaknesses: [
            { name: 'Awkward in Company', sentence: 'Crowds and small talk wear them thin.', effect: ['group-party', 'social'] },
            { name: 'Lightly Built', sentence: 'A heavy hit lands hard.', effect: ['harm-risky', null] },
            { name: 'No Patience for Books', sentence: 'Old records blur together.', effect: ['skill-alone', 'lore'] },
        ],
    },
    scholar: {
        traits: [
            { name: 'Well Read', sentence: 'Remembers the footnote that matters, but forgets to watch their step.', edge: ['skill-alone', 'lore'], flaw: ['skill-risky', 'athletics'] },
            { name: 'Careful Mind', sentence: 'Thinks before acting, which costs a beat in a brawl.', edge: ['skill-risky', 'notice'], flaw: ['skill-battle', 'defence'] },
        ],
        perks: [
            { name: 'Quick Study', sentence: 'Pieces together puzzles in a quiet room.', effect: ['group-alone', 'utility'] },
            { name: 'Patient Explainer', sentence: 'Makes a hard idea plain to anyone.', effect: ['skill-party', 'persuade'] },
            { name: 'Steady Hands', sentence: 'Works a mechanism calmly under pressure.', effect: ['skill-risky', 'tinker'] },
        ],
        weaknesses: [
            { name: 'Soft Hands', sentence: 'Has never had to throw a punch.', effect: ['group-battle', 'combat'] },
            { name: 'Easily Rattled', sentence: 'Danger shakes their nerve.', effect: ['nerve-hurt', null] },
            { name: 'Poor Liar', sentence: 'A lie shows on their face.', effect: ['skill-party', 'deceive'] },
        ],
    },
    face: {
        traits: [
            { name: 'Silver Tongue', sentence: 'Can talk a guard into anything, but freezes when talk will not do.', edge: ['skill-party', 'persuade'], flaw: ['skill-risky', 'athletics'] },
            { name: 'Reads the Room', sentence: 'Feels a mood shift at once, and dislikes working alone.', edge: ['skill-party', 'notice'], flaw: ['skill-alone', 'survival'] },
        ],
        perks: [
            { name: 'Charming', sentence: 'Wins people over when friends are near.', effect: ['group-party', 'social'] },
            { name: 'Smooth Lie', sentence: 'Keeps a straight face when it counts.', effect: ['skill-risky', 'deceive'] },
            { name: 'Calm Voice', sentence: 'Talks others down in a crisis.', effect: ['skill-assisting', 'persuade'] },
        ],
        weaknesses: [
            { name: 'Not a Fighter', sentence: 'Avoids blows rather than trading them.', effect: ['group-battle', 'combat'] },
            { name: 'City Born', sentence: 'The wild is unfamiliar ground.', effect: ['skill-alone', 'survival'] },
            { name: 'Delicate', sentence: 'Bruises easily.', effect: ['harm-risky', null] },
        ],
    },
    tinkerer: {
        traits: [
            { name: 'Clever Fingers', sentence: 'Can open any lock given a moment, but has little reach in a scuffle.', edge: ['skill-alone', 'tinker'], flaw: ['skill-battle', 'melee'] },
            { name: 'Gadget Belt', sentence: 'Always has a tool to hand, and rattles when trying to sneak.', edge: ['skill-risky', 'tinker'], flaw: ['skill-alone', 'stealth'] },
        ],
        perks: [
            { name: 'Problem Solver', sentence: 'Finds a way through with a quiet moment to think.', effect: ['group-alone', 'utility'] },
            { name: 'Trick Shot', sentence: 'Builds their own sights and uses them well.', effect: ['skill-battle', 'ranged'] },
            { name: 'Spare Parts', sentence: 'Patches gear when things go wrong.', effect: ['skill-hurt', 'tinker'] },
        ],
        weaknesses: [
            { name: 'Absent Minded', sentence: 'Loses the thread of a conversation.', effect: ['group-party', 'social'] },
            { name: 'Frail', sentence: 'Takes a hard knock badly.', effect: ['harm-hurt', null] },
            { name: 'Tunnel Vision', sentence: 'Misses what is not under the bench lamp.', effect: ['skill-risky', 'notice'] },
        ],
    },
    survivor: {
        traits: [
            { name: 'Hard to Kill', sentence: 'Keeps going on grit alone, and trusts few people.', edge: ['harm-hurt', null], flaw: ['skill-party', 'persuade'] },
            { name: 'Lives Rough', sentence: 'Knows the wild well, and little of old books.', edge: ['skill-alone', 'survival'], flaw: ['skill-alone', 'lore'] },
        ],
        perks: [
            { name: 'Endurance', sentence: 'Holds the line when battered.', effect: ['group-hurt', 'combat'] },
            { name: 'Forager', sentence: 'Finds food and shelter in the worst places.', effect: ['skill-risky', 'survival'] },
            { name: 'Watchful', sentence: 'Sleeps with one eye open.', effect: ['skill-alone', 'notice'] },
        ],
        weaknesses: [
            { name: 'Guarded', sentence: 'Struggles to open up to strangers.', effect: ['group-party', 'social'] },
            { name: 'Unschooled', sentence: 'Machines are a mystery.', effect: ['skill-alone', 'tinker'] },
            { name: 'Haunted', sentence: 'Old fears creep in when hurt.', effect: ['nerve-hurt', null] },
        ],
    },
    trickster: {
        traits: [
            { name: 'Slippery', sentence: 'Gone before anyone notices, but a poor hand at an honest plea.', edge: ['skill-alone', 'stealth'], flaw: ['skill-party', 'persuade'] },
            { name: 'Quick Wit', sentence: 'Always has an answer, though rarely the strength to back it.', edge: ['skill-risky', 'deceive'], flaw: ['skill-battle', 'melee'] },
        ],
        perks: [
            { name: 'Light Fingers', sentence: 'Works fastest unseen.', effect: ['group-alone', 'utility'] },
            { name: 'Misdirection', sentence: 'Draws eyes away so friends can act.', effect: ['skill-assisting', 'deceive'] },
            { name: 'Nimble', sentence: 'Scrambles clear when cornered.', effect: ['skill-hurt', 'athletics'] },
        ],
        weaknesses: [
            { name: 'Glass Jaw', sentence: 'Goes down fast in a straight fight.', effect: ['group-battle', 'combat'] },
            { name: 'Reckless', sentence: 'Takes bigger risks than is wise.', effect: ['harm-risky', null] },
            { name: 'Bored by Study', sentence: 'Old lore slips right off.', effect: ['skill-alone', 'lore'] },
        ],
    },
    guardian: {
        traits: [
            { name: 'Shield Bearer', sentence: 'Covers friends in a fight, and moves slowly while doing it.', edge: ['skill-party', 'defence'], flaw: ['skill-alone', 'athletics'] },
            { name: 'Steadfast', sentence: 'Holds firm under pressure, but cannot hide intent.', edge: ['nerve-risky', null], flaw: ['skill-risky', 'deceive'] },
        ],
        perks: [
            { name: 'Protector', sentence: 'Fights hardest with allies close by.', effect: ['group-party', 'combat'] },
            { name: 'Honest Face', sentence: 'People trust their word.', effect: ['skill-party', 'persuade'] },
            { name: 'Last Stand', sentence: 'Holds the line when wounded.', effect: ['skill-hurt', 'defence'] },
        ],
        weaknesses: [
            { name: 'Clanking', sentence: 'Armour and sneaking do not mix.', effect: ['group-alone', 'utility'] },
            { name: 'Straight Talker', sentence: 'Cannot keep up a bluff.', effect: ['skill-party', 'deceive'] },
            { name: 'Slow to Aim', sentence: 'Prefers the shield to the bow.', effect: ['skill-battle', 'ranged'] },
        ],
    },
};

// When no archetype set can fill a persona sheet's gap with a cost that bites,
// these unscoped ones do.
export const FALLBACK_TRAITS = [
    { name: 'Tough but Jumpy', sentence: 'Takes a blow well, but frets over every risk.', edge: ['harm-risky', null], flaw: ['nerve-risky', null] },
    { name: 'Lone Wolf', sentence: 'Steadier alone, shakier in company.', edge: ['nerve-alone', null], flaw: ['nerve-party', null] },
    { name: 'Safe in Numbers', sentence: 'Hard to hurt among friends, easy to hurt alone.', edge: ['harm-party', null], flaw: ['harm-alone', null] },
    { name: 'Grim Resolve', sentence: 'Keeps their nerve when hurt, though wounds bite deeper.', edge: ['nerve-hurt', null], flaw: ['harm-hurt', null] },
    { name: 'Sturdy but Brittle', sentence: 'A strong frame with a fragile spirit.', edge: ['max-health', null], flaw: ['max-resolve', null] },
];

export const FALLBACK_WEAKNESSES = [
    { name: 'Shaken When Hurt', sentence: 'Pain makes every task harder.', effect: ['all-status', 'wounded'] },
    { name: 'Jumpy', sentence: 'Fear takes hold quickly and lingers.', effect: ['all-status', 'frightened'] },
    { name: 'Fades Fast', sentence: 'Once bloodied, nothing comes easily.', effect: ['all-hurt', null] },
    { name: 'Glass Nerves', sentence: 'Danger rattles them once they are hurt.', effect: ['nerve-hurt', null] },
    { name: 'Bruises Easily', sentence: 'Small knocks add up when no one is near.', effect: ['harm-alone', null] },
    { name: 'Worrier', sentence: 'Frets for everyone in the party.', effect: ['nerve-party', null] },
    { name: 'Careless Guard', sentence: 'Drops their guard among friends.', effect: ['harm-party', null] },
];

// A cost must bite: one aimed at a skill needs at least this much training in
// it, one aimed at a group this much across the group (plan 8.5 balance gate).
export const COST_BITE = { skill: 10, group: 20 };

// A party member's light sheet (plan 8.6): one trait, a strength with its cost,
// from the member-safe entries, by battle role.
export const MEMBER_TRAITS = {
    vanguard: { name: 'Front Liner', sentence: 'Strongest toe to toe, least sure in a war of words.', edge: ['all-fight', null], flaw: ['all-showdown', null] },
    striker: { name: 'Quick Strike', sentence: 'Best on the move, slower to hold a fixed line.', edge: ['all-chase', null], flaw: ['all-fight', null] },
    support: { name: 'Calm Under Fire', sentence: 'Steadies when things look grim, flags in a long run.', edge: ['all-hurt', null], flaw: ['all-chase', null] },
    controller: { name: 'Cool Head', sentence: 'Wins arguments with nerve, struggles in a brawl.', edge: ['all-showdown', null], flaw: ['all-fight', null] },
};

// The Agent's scale words beside a rating; ratings stop at 80 here.
export const SCALE_WORDS = [
    { max: 10, word: 'Very Low' },
    { max: 25, word: 'Low' },
    { max: 45, word: 'Below Average' },
    { max: 60, word: 'Average' },
    { max: 75, word: 'Above Average' },
    { max: 90, word: 'High' },
];

export const SHEET_TABLES = deepFreeze({
    SHEET_RULES_VERSION,
    SHEET_KINDS,
    SHEET_BUDGET,
    SPECIALITY_RULES,
    SPECIALITY_BATTLE_CONDITIONS,
    SHEET_COUNTS,
    SHEET_TEXT,
    SHEET_CONDITIONS,
    SHEET_PARAM_KINDS,
    SHEET_TIMED_STATUSES,
    SHEET_CONDITION_STATUSES,
    SHEET_EFFECTS,
    ARCHETYPE_SETS,
    FALLBACK_TRAITS,
    FALLBACK_WEAKNESSES,
    COST_BITE,
    MEMBER_TRAITS,
    SCALE_WORDS,
});
