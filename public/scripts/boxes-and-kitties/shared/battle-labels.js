// Words and glyphs for the battle view (spec 8.20). Shared files stay free of the DOM.

export const INTENT_ICONS = Object.freeze({
    attack: 'fa-crosshairs', heavy: 'fa-burst', area: 'fa-burst', guard: 'fa-shield-halved',
    buff: 'fa-arrow-up', debuff: 'fa-arrow-down', summon: 'fa-user-plus', special: 'fa-star',
    flee: 'fa-person-running', yield: 'fa-flag',
});

const INTENT_WORDS = Object.freeze({
    attack: 'Attack', heavy: 'Heavy blow', area: 'Hits everyone', guard: 'Guards',
    buff: 'Steels itself', debuff: 'Weakens', summon: 'Calls help', special: 'Something nasty',
    flee: 'Flees', yield: 'Yields',
});

const SHOWDOWN_INTENTS = Object.freeze({
    attack: 'Presses', heavy: 'Sharp point', area: 'Presses everyone', guard: 'Holds alibi',
    buff: 'Steadies nerve', debuff: 'Rattles', summon: 'Calls witness', special: 'Springing a trap',
    flee: 'Slips out', yield: 'Concedes',
});

const CHASE_INTENTS = Object.freeze({
    attack: 'Closes in', heavy: 'Hard sprint', area: 'Cuts off route', guard: 'Holds footing',
    buff: 'Catches breath', debuff: 'Slows down', summon: 'Signals ahead', special: 'Daring shortcut',
    flee: 'Breaks away', yield: 'Slows to a halt',
});

const SHOWDOWN_ICONS = Object.freeze({
    attack: 'fa-comment-dots', heavy: 'fa-scale-balanced', area: 'fa-comments', guard: 'fa-shield-halved',
    buff: 'fa-compass', debuff: 'fa-circle-exclamation', summon: 'fa-user-plus', special: 'fa-magnifying-glass',
    flee: 'fa-door-open', yield: 'fa-flag',
});

const CHASE_ICONS = Object.freeze({
    attack: 'fa-person-running', heavy: 'fa-bolt', area: 'fa-route', guard: 'fa-shoe-prints',
    buff: 'fa-arrow-up', debuff: 'fa-arrow-down', summon: 'fa-user-plus', special: 'fa-bolt',
    flee: 'fa-door-open', yield: 'fa-flag',
});

export const FRAME_COPY = Object.freeze({
    fight: Object.freeze({ id: 'fight', title: 'Fight', pool: 'Health', guard: 'Guard', leadLabel: '', groups: Object.freeze({ attack: 'Attack', powers: 'Powers', team: 'Team', move: 'Move' }) }),
    showdown: Object.freeze({ id: 'showdown', title: 'Showdown', pool: 'Composure', guard: 'Alibi', leadLabel: '', groups: Object.freeze({ attack: 'Press', powers: 'Tricks', team: 'Team', move: 'Tactics' }) }),
    chase: Object.freeze({ id: 'chase', title: 'Chase', pool: 'Stamina', guard: 'Footing', leadLabel: 'Stamina lead', groups: Object.freeze({ attack: 'Surge', powers: 'Tricks', team: 'Team', move: 'Pace' }) }),
});

export const frameCopy = frame => FRAME_COPY[frame] ?? FRAME_COPY.fight;

export const CARD_ICONS = Object.freeze({
    strike: 'fa-hand-fist', power: 'fa-wand-sparkles', defend: 'fa-shield-halved', item: 'fa-flask',
    coordinate: 'fa-people-group', combo: 'fa-link', reposition: 'fa-arrows-left-right',
    stabilise: 'fa-heart-pulse', situational: 'fa-layer-group', objective: 'fa-scroll',
    retreat: 'fa-door-open', yield: 'fa-flag', surrender: 'fa-hand',
});

const CARD_GROUP_OF = Object.freeze({
    strike: 'attack', situational: 'attack', objective: 'attack', power: 'powers',
    coordinate: 'team', combo: 'team', stabilise: 'team',
    defend: 'move', item: 'move', reposition: 'move', retreat: 'move', surrender: 'move', yield: 'move',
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

const FRAME_EXITS = Object.freeze({
    showdown: { retreat: 'Step out of the showdown; they may press after you.', yield: 'Concede the point on their terms.', surrender: 'Drop the argument; they walk away.' },
    chase: { retreat: 'Break off the chase and slip down a side street.', yield: 'Give up the pursuit on their terms.', surrender: 'Let them go; the chase ends here.' },
});

const ACTOR_ICONS = Object.freeze({
    pc: 'fa-cat', vanguard: 'fa-shield-halved', striker: 'fa-hand-fist', support: 'fa-heart',
    controller: 'fa-wand-sparkles', minion: 'fa-paw', skirmisher: 'fa-person-running',
    caster: 'fa-wand-sparkles', brute: 'fa-hand-fist', elite: 'fa-star', boss: 'fa-skull',
});

const HARM_WORDS = Object.freeze({ light: 'Light', solid: 'Solid', heavy: 'Heavy', deadly: 'Deadly' });
const STANCE_LETTERS = Object.freeze({ balanced: 'B', aggressive: 'A', protective: 'P', supportive: 'S' });
const STANCE_WORDS = Object.freeze({ balanced: 'Balanced', aggressive: 'Aggressive', protective: 'Protective', supportive: 'Supportive' });
const POOL_WORDS = Object.freeze({ health: 'Health', resolve: 'Composure', stamina: 'Stamina' });
const FRAME_CARD_ICONS = Object.freeze({
    showdown: { strike: 'fa-comment-dots', defend: 'fa-scale-balanced', reposition: 'fa-compass' },
    chase: { strike: 'fa-person-running', defend: 'fa-shoe-prints', reposition: 'fa-route' },
});

export const cardGroup = card => CARD_GROUP_OF[card?.type] ?? 'attack';
export const cardGroupsFor = frame => CARD_GROUPS.map(g => ({ id: g.id, label: frameCopy(frame).groups[g.id] ?? g.label }));
export const cardIcon = (card, frame = 'fight') => FRAME_CARD_ICONS[frame]?.[card?.type] ?? CARD_ICONS[card?.type] ?? null;
export const exitLine = (card, frame = 'fight') => FRAME_EXITS[frame]?.[card?.type] ?? EXIT_CARDS[card?.type] ?? '';
export const isExitCard = card => Object.hasOwn(EXIT_CARDS, card?.type ?? '');
export const intentIcon = (kind, frame = 'fight') => (frame === 'showdown' ? SHOWDOWN_ICONS[kind] ?? 'fa-comment-dots' : frame === 'chase' ? CHASE_ICONS[kind] ?? 'fa-person-running' : INTENT_ICONS[kind] ?? 'fa-crosshairs');
export const intentWord = (kind, frame = 'fight') => (frame === 'showdown' ? SHOWDOWN_INTENTS[kind] ?? 'Acts' : frame === 'chase' ? CHASE_INTENTS[kind] ?? 'Moves' : INTENT_WORDS[kind] ?? 'Acts');
export const harmWord = band => HARM_WORDS[band] ?? '';
export const stanceLetter = stance => STANCE_LETTERS[stance] ?? 'B';
export const stanceWord = stance => STANCE_WORDS[stance] ?? 'Balanced';
export const poolLabel = (pool, frame = null) => (frame ? frameCopy(frame).pool : POOL_WORDS[pool] ?? 'Health');
export const guardLabel = (frame = 'fight') => frameCopy(frame).guard;

export function chaseLeadText(lead) {
    if (!lead || typeof lead.diffPct !== 'number') return 'Neck and neck';
    return lead.diffPct >= 5 ? `Ahead +${lead.diffPct}%` : lead.diffPct <= -5 ? `Behind ${lead.diffPct}%` : 'Neck and neck';
}

export function harmRangeText(range, frame = 'fight') {
    if (!Array.isArray(range) || range.length < 2) return '';
    const lo = Math.max(0, Number(range[0]) || 0);
    const hi = Math.max(lo, Number(range[range.length - 1]) || 0);
    const pool = frameCopy(frame).pool;
    return lo === hi ? `${hi} ${pool}` : `${lo}-${hi} ${pool}`;
}

export const actorIcon = (actor, { kittyless = false } = {}) => (actor?.kind === 'pc' ? (kittyless ? 'fa-user' : ACTOR_ICONS.pc) : ACTOR_ICONS[actor?.role] ?? 'fa-crosshairs');

export function actorStateOf(actor) {
    if (actor?.out === 'dead') return 'dead';
    if (actor?.out) return 'fled';
    return actor?.downed ? 'downed' : 'up';
}

export function actorStateWord(actor) {
    if (actor?.out === 'dead') return 'Fallen';
    if (actor?.out === 'yielded') return 'Yielded';
    if (actor?.out === 'fled' || actor?.out === 'broke') return 'Fled';
    if (Number(actor?.dying) === 1) return 'Dying: stabilise within one round';
    if (Number(actor?.dying) > 1) return `Dying: stabilise within ${actor.dying} rounds`;
    return actor?.downed ? 'Down' : actor?.out ? 'Out of the fight' : '';
}

export const roundLine = b => `Round ${Number(b?.round) || 1} of ${Number(b?.maxRounds) || 10}`;
export const shortRound = b => `R${Number(b?.round) || 1}/${Number(b?.maxRounds) || 10}`;
export const isTurning = b => Number(b?.escalation) > 0;
export const cooldownLine = r => {
    const n = Number(r) || 0;
    return n <= 0 ? 'Ready' : n === 1 ? 'Ready next round' : `Ready in ${n} rounds`;
};

export function inertReason(power, pc, frame) {
    const cd = Number(pc?.cooldowns?.[power.id]) || 0;
    if (cd > 0) return cooldownLine(cd);
    if (pc?.resource && Number(power.cost) > Number(pc.resource.cur)) return `Needs ${power.cost} of your ${pc.resource.label}`;
    return frame === 'chase' && power.kind === 'strike' ? 'Not in a chase' : 'Not usable this round';
}

export function drawbackWords(power) {
    const w = String(power?.drawback?.note ?? '').trim().split(/\s+/).filter(Boolean);
    return !w.length ? '' : w.length > 6 ? `${w.slice(0, 6).join(' ')}…` : w.join(' ');
}

export function intentSentence(intent, names = {}) {
    if (!intent) return '';
    const p = [intent.label];
    if (intent.band && harmWord(intent.band)) p.push(`${harmWord(intent.band)} harm.`);
    if (Number(intent.harm) > 0) p.push(`About ${intent.harm} harm.`);
    if (intent.targetId && names[intent.targetId] && !String(intent.label).includes(names[intent.targetId])) p.push(`Aimed at ${names[intent.targetId]}.`);
    return p.filter(Boolean).join(' ');
}
