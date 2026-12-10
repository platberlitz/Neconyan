// Words and glyphs for the battle view (spec 8.20). Shared files stay free of the DOM.

export const INTENT_ICONS = Object.freeze({
    attack: 'fa-crosshairs',
    heavy: 'fa-burst',
    area: 'fa-burst',
    guard: 'fa-shield-halved',
    buff: 'fa-arrow-up',
    debuff: 'fa-arrow-down',
    summon: 'fa-user-plus',
    special: 'fa-star',
    flee: 'fa-person-running',
    yield: 'fa-flag',
});

const INTENT_WORDS = Object.freeze({
    attack: 'Attack',
    heavy: 'Heavy blow',
    area: 'Hits everyone',
    guard: 'Guards',
    buff: 'Steels itself',
    debuff: 'Weakens',
    summon: 'Calls help',
    special: 'Something nasty',
    flee: 'Flees',
    yield: 'Yields',
});

export const CARD_ICONS = Object.freeze({
    strike: 'fa-hand-fist',
    power: 'fa-wand-sparkles',
    defend: 'fa-shield-halved',
    item: 'fa-flask',
    coordinate: 'fa-people-group',
    combo: 'fa-link',
    reposition: 'fa-arrows-left-right',
    stabilise: 'fa-heart-pulse',
    situational: 'fa-layer-group',
    objective: 'fa-scroll',
    retreat: 'fa-door-open',
    yield: 'fa-flag',
    surrender: 'fa-hand',
});

const CARD_GROUP_OF = Object.freeze({
    strike: 'attack',
    situational: 'attack',
    objective: 'attack',
    power: 'powers',
    coordinate: 'team',
    combo: 'team',
    stabilise: 'team',
    defend: 'move',
    item: 'move',
    reposition: 'move',
    retreat: 'move',
    surrender: 'move',
    yield: 'move',
});

export const CARD_GROUPS = Object.freeze([
    { id: 'attack', label: 'Attack' },
    { id: 'powers', label: 'Powers' },
    { id: 'team', label: 'Team' },
    { id: 'move', label: 'Move' },
]);

export const DECK_FILTERS = Object.freeze([
    { id: 'all', label: 'All' },
    { id: 'powers', label: 'Powers' },
    { id: 'team', label: 'Team' },
]);

const EXIT_CARDS = Object.freeze({
    retreat: 'Leaves the fight; they may give chase.',
    yield: 'Ends the fight on their terms.',
    surrender: 'Ends the fight; they walk away.',
});

const ACTOR_ICONS = Object.freeze({
    pc: 'fa-cat',
    vanguard: 'fa-shield-halved',
    striker: 'fa-hand-fist',
    support: 'fa-heart',
    controller: 'fa-wand-sparkles',
    minion: 'fa-paw',
    skirmisher: 'fa-person-running',
    caster: 'fa-wand-sparkles',
    brute: 'fa-hand-fist',
    elite: 'fa-star',
    boss: 'fa-skull',
});

const HARM_WORDS = Object.freeze({
    light: 'Light',
    solid: 'Solid',
    heavy: 'Heavy',
    deadly: 'Deadly',
});

const STANCE_LETTERS = Object.freeze({
    balanced: 'B',
    aggressive: 'A',
    protective: 'P',
    supportive: 'S',
});

const POOL_WORDS = Object.freeze({
    health: 'Health',
    resolve: 'Resolve',
    stamina: 'Stamina',
});

export function cardGroup(card) {
    return CARD_GROUP_OF[card?.type] ?? 'attack';
}

export function cardIcon(card) {
    return CARD_ICONS[card?.type] ?? null;
}

export function exitLine(card) {
    return EXIT_CARDS[card?.type] ?? '';
}

export function isExitCard(card) {
    return Object.hasOwn(EXIT_CARDS, card?.type ?? '');
}

export function intentIcon(kind) {
    return INTENT_ICONS[kind] ?? 'fa-crosshairs';
}

export function intentWord(kind) {
    return INTENT_WORDS[kind] ?? 'Acts';
}

export function harmWord(band) {
    return HARM_WORDS[band] ?? '';
}

export function stanceLetter(stance) {
    return STANCE_LETTERS[stance] ?? 'B';
}

export function poolLabel(pool) {
    return POOL_WORDS[pool] ?? 'Health';
}

export function actorIcon(actor, { kittyless = false } = {}) {
    if (actor?.kind === 'pc') return kittyless ? 'fa-user' : ACTOR_ICONS.pc;
    return ACTOR_ICONS[actor?.role] ?? 'fa-crosshairs';
}

// Section 8.20.5: up, downed, dead or fled; everything that leaves the fight alive counts as fled.
export function actorStateOf(actor) {
    if (actor?.out === 'dead') return 'dead';
    if (actor?.out) return 'fled';
    if (actor?.downed) return 'downed';
    return 'up';
}

export function actorStateWord(actor) {
    if (actor?.out === 'dead') return 'Fallen';
    if (actor?.out === 'yielded') return 'Yielded';
    if (actor?.out === 'fled' || actor?.out === 'broke') return 'Fled';
    if (Number(actor?.dying) === 1) return 'Dying: stabilise within one round';
    if (Number(actor?.dying) > 1) return `Dying: stabilise within ${actor.dying} rounds`;
    if (actor?.downed) return 'Down';
    if (actor?.out) return 'Out of the fight';
    return '';
}

export function roundLine(battle) {
    return `Round ${Number(battle?.round) || 1} of ${Number(battle?.maxRounds) || 10}`;
}

export function shortRound(battle) {
    return `R${Number(battle?.round) || 1}/${Number(battle?.maxRounds) || 10}`;
}

export function isTurning(battle) {
    return Number(battle?.escalation) > 0;
}

export function cooldownLine(rounds) {
    const left = Number(rounds) || 0;
    if (left <= 0) return 'Ready';
    return left === 1 ? 'Ready next round' : `Ready in ${left} rounds`;
}

// Why a power the player owns is missing from this round's deck (spec 8.20.3).
export function inertReason(power, pc, frame) {
    const cooldown = Number(pc?.cooldowns?.[power.id]) || 0;
    if (cooldown > 0) return cooldownLine(cooldown);
    if (pc?.resource && Number(power.cost) > Number(pc.resource.cur)) return `Needs ${power.cost} of your ${pc.resource.label}`;
    if (frame === 'chase' && power.kind === 'strike') return 'Not in a chase';
    return 'Not usable this round';
}

export function drawbackWords(power) {
    const note = String(power?.drawback?.note ?? '').trim();
    if (!note) return '';
    const words = note.split(/\s+/);
    return words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : note;
}

export function intentSentence(intent, names = {}) {
    if (!intent) return '';
    const parts = [intent.label];
    if (intent.band && harmWord(intent.band)) parts.push(`${harmWord(intent.band)} harm.`);
    if (Number(intent.harm) > 0) parts.push(`About ${intent.harm} harm.`);
    if (intent.targetId && names[intent.targetId] && !String(intent.label).includes(names[intent.targetId])) parts.push(`Aimed at ${names[intent.targetId]}.`);
    return parts.filter(Boolean).join(' ');
}
