const TIER_LABELS = Object.freeze({
    housecat: 'Housecat',
    'alley-cat': 'Alley Cat',
    feral: 'Feral',
    ironcat: 'Ironcat',
});

const KITTYLESS_TIER_LABELS = Object.freeze({
    housecat: 'Story',
    'alley-cat': 'Standard',
    feral: 'Hard',
    ironcat: 'Ironman',
});

const TIER_NOTES = Object.freeze({
    housecat: 'Gentle odds, two Second Winds.',
    'alley-cat': 'Fair odds, one Second Wind.',
    feral: 'Hard odds, no Second Winds, limited rerolls.',
    ironcat: 'Brutal odds, no Second Winds, no rerolls.',
});

const LENGTH_LABELS = Object.freeze({
    short: 'Short',
    standard: 'Standard',
    long: 'Long',
    epic: 'Epic',
});

const SKILL_LABELS = Object.freeze({
    melee: 'Melee',
    ranged: 'Ranged',
    defence: 'Defence',
    athletics: 'Athletics',
    stealth: 'Stealth',
    survival: 'Survival',
    tinker: 'Tinker',
    lore: 'Lore',
    notice: 'Notice',
    persuade: 'Persuade',
    deceive: 'Deceive',
    intimidate: 'Intimidate',
    fate: 'Fate',
});

const SKILL_ICONS = Object.freeze({
    melee: 'fa-fire',
    ranged: 'fa-crosshairs',
    defence: 'fa-shield-cat',
    athletics: 'fa-person-running',
    stealth: 'fa-eye-slash',
    survival: 'fa-compass',
    tinker: 'fa-screwdriver-wrench',
    lore: 'fa-book-atlas',
    notice: 'fa-magnifying-glass',
    persuade: 'fa-comments',
    deceive: 'fa-masks-theater',
    intimidate: 'fa-bolt',
    fate: 'fa-dice-d20',
});

const BAND_LABELS = Object.freeze({
    trivial: 'Trivial',
    easy: 'Easy',
    standard: 'Standard',
    hard: 'Hard',
    severe: 'Severe',
    desperate: 'Desperate',
});

const RISK_LABELS = Object.freeze({
    low: 'Low risk',
    medium: 'Medium risk',
    high: 'High risk',
    deadly: 'Deadly',
});

const RISK_PIPS = Object.freeze({ low: 1, medium: 2, high: 3, deadly: 4 });

const STAKE_WORDS = Object.freeze({
    harm: 'Health',
    nerve: 'nerve',
    resource: 'supplies',
    time: 'time',
    exposure: 'being noticed',
    relationship: 'goodwill',
    gear: 'gear',
    position: 'your footing',
});

const REWARD_WORDS = Object.freeze({
    progress: 'progress',
    loot: 'a find',
    info: 'a clue',
    ally: 'an ally',
    recover: 'recovery',
    position: 'an edge',
});

const OUTCOME_KEYS = Object.freeze({
    'CRITICAL SUCCESS': 'critical-success',
    SUCCESS: 'success',
    'PARTIAL SUCCESS': 'partial',
    FAILURE: 'failure',
    'CRITICAL FAILURE': 'critical-failure',
});

const ENDING_CLASS_LABELS = Object.freeze({
    triumph: 'Triumph',
    victory: 'Victory',
    pyrrhic: 'Pyrrhic victory',
    defeat: 'Defeat',
    broken: 'Broken',
    death: 'Death',
    forfeit: 'Forfeit',
});

const ADVANCE_LABELS = Object.freeze({
    'train-most': 'Sharpen what worked',
    'train-two': 'Learn something new',
    hardy: 'Grow tougher',
});

const STATUS_LABELS = Object.freeze({
    wounded: 'Wounded',
    bleeding: 'Bleeding',
    poisoned: 'Poisoned',
    frightened: 'Frightened',
    exhausted: 'Exhausted',
    marked: 'Marked',
    cornered: 'Cornered',
    inspired: 'Inspired',
    hidden: 'Hidden',
});

function titleCase(value) {
    return String(value || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

export function tierLabel(tier, { kittyless = false } = {}) {
    const table = kittyless ? KITTYLESS_TIER_LABELS : TIER_LABELS;
    return table[tier] ?? titleCase(tier);
}

export function tierNote(tier) {
    return TIER_NOTES[tier] ?? '';
}

export function lengthLabel(length) {
    return LENGTH_LABELS[length] ?? titleCase(length);
}

export function skillLabel(skill) {
    return SKILL_LABELS[skill] ?? titleCase(skill);
}

export function skillIcon(skill) {
    return SKILL_ICONS[skill] ?? 'fa-dice-d20';
}

export function bandLabel(band) {
    return BAND_LABELS[band] ?? titleCase(band);
}

export function riskLabel(risk) {
    return RISK_LABELS[risk] ?? titleCase(risk);
}

export function riskPips(risk) {
    return RISK_PIPS[risk] ?? 1;
}

export function statusLabel(status) {
    return STATUS_LABELS[status] ?? titleCase(status);
}

// Outcome and status words come from the server's ids, so they never become exact interface keys that would collide with
// the scoped dice words; they get scoped keys of their own when the mode is translated.
export function outcomeWord(outcome) {
    const text = String(outcome || '').toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
}

export function outcomeKey(outcome) {
    return OUTCOME_KEYS[outcome] ?? 'failure';
}

export function endingClassLabel(cls) {
    return ENDING_CLASS_LABELS[cls] ?? titleCase(cls);
}

export function advanceLabel(id) {
    return ADVANCE_LABELS[id] ?? titleCase(id);
}

function list(words) {
    return words.filter(Boolean).join(', ');
}

const FRAME_LABELS = Object.freeze({
    fight: 'Fight',
    showdown: 'Showdown',
    chase: 'Chase',
});

export function frameLabel(frame) {
    return FRAME_LABELS[frame] ?? 'Fight';
}

const ROLE_LABELS = Object.freeze({
    vanguard: 'Vanguard',
    striker: 'Striker',
    support: 'Support',
    controller: 'Controller',
});

export function roleLabel(role) {
    return ROLE_LABELS[role] ?? 'Ally';
}

// Section 14.11.5: what each stance tells a party member to do.
export const STANCE_CHOICES = Object.freeze([
    Object.freeze({ id: 'balanced', label: 'Balanced', note: 'Fights as they see fit.' }),
    Object.freeze({ id: 'aggressive', label: 'Aggressive', note: 'Hits harder, guards less.' }),
    Object.freeze({ id: 'protective', label: 'Protective', note: 'Stays close and covers you.' }),
    Object.freeze({ id: 'supportive', label: 'Supportive', note: 'Helps and sets up combos.' }),
]);

export function stanceLabel(stance) {
    return STANCE_CHOICES.find(entry => entry.id === stance)?.label ?? 'Balanced';
}

const BATTLE_RESULT_LABELS = Object.freeze({
    victory: 'Won',
    defeat: 'Lost',
    yielded: 'They yielded',
    escaped: 'Escaped',
    captured: 'Captured',
    'broken-off': 'Broken off',
});

export function battleResultLabel(result) {
    return BATTLE_RESULT_LABELS[result] ?? 'Ended';
}

export function stakesLine(choice) {
    if (choice.kind === 'encounter') return 'Up to ten rounds. Your party fights beside you.';
    if (choice.card?.noCheck) return 'Takes effect at once';
    const skill = skillLabel(choice.skill);
    const parts = [`${skill} ${Number(choice.target) || 0}`];
    const costs = list((choice.stakes || []).map(stake => STAKE_WORDS[stake] ?? stake));
    const wins = list((choice.reward || []).map(reward => REWARD_WORDS[reward] ?? reward));
    if (costs) parts.push(`Could cost: ${costs}`);
    if (wins) parts.push(`Could win: ${wins}`);
    return parts.join(' · ');
}

export function oddsLine(choice) {
    if (choice.kind === 'encounter') return `Battle: ${frameLabel(choice.frame)}`;
    if (choice.card?.noCheck) return 'No roll needed';
    return `${Number(choice.chance) || 0}%, ${bandLabel(choice.band)}`;
}

export function oddsBandLabel(chance) {
    const value = Number(chance) || 0;
    if (value >= 80) return 'Very likely';
    if (value >= 60) return 'Likely';
    if (value >= 40) return 'Even odds';
    if (value >= 20) return 'Unlikely';
    return 'Long shot';
}

export function oddsFormula(choice) {
    if (choice.kind === 'encounter' || choice.card?.noCheck) return '';
    return `Roll ${Number(choice.chance) || 0} or under on d100`;
}

function signed(value, word) {
    const amount = Math.abs(Number(value) || 0);
    return `${word} ${value < 0 ? 'minus' : 'plus'} ${amount}`;
}

export function effectLine(effect, names = {}) {
    if (!effect || typeof effect !== 'object') return '';
    switch (effect.type) {
        case 'health': return signed(effect.value, 'Health');
        case 'resolve': return signed(effect.value, 'Resolve');
        case 'supplies': return signed(effect.value, 'Supplies');
        case 'doom': return signed(effect.value, 'Doom');
        case 'objective': return signed(effect.value, 'Objective');
        case 'status.add': return `Now ${statusLabel(effect.id).toLowerCase()}`;
        case 'status.remove': return `No longer ${statusLabel(effect.id).toLowerCase()}`;
        case 'item.add': return `Found ${effect.item?.name ?? 'something'}`;
        case 'item.use': return `Used ${names[effect.key] ?? 'an item'}`;
        case 'item.damage': return `${names[effect.key] ?? 'An item'} is damaged`;
        case 'item.lose': return `Lost ${names[effect.key] ?? 'an item'}`;
        case 'npc.disposition': return `${names[effect.npc] ?? 'Someone'} feels ${effect.value < 0 ? 'worse' : 'better'} about you`;
        case 'npc.kill': return `${names[effect.npc] ?? 'Someone'} is gone`;
        case 'fact.reveal': return 'A clue comes to light';
        case 'flag.set': return '';
        case 'scene.move': return 'You are driven elsewhere';
        case 'scar.add': return `A scar (${titleCase(effect.group)} minus 5)`;
        case 'secondWind.spend':
        case 'secondwind.spent': return 'A Second Wind is spent';
        case 'calamity':
        case 'calamity.drawn': return effect.text ? `Calamity: ${effect.text}` : 'A calamity strikes';
        case 'momentum': return 'Inspired';
        default: return '';
    }
}

function cluesLine(count) {
    if (count === 2) return 'Two clues come to light';
    return count > 2 ? 'Several clues come to light' : 'A clue comes to light';
}

// Reveals fold into one line: a repeated clue is not news, and several new
// clues read as one plaque line rather than the same sentence twice.
export function effectLines(effects, names = {}) {
    const list = effects || [];
    const clues = new Set(list.filter(effect => effect?.type === 'fact.reveal').map(effect => effect.id ?? null));
    let cluesShown = false;
    return list.map(effect => {
        if (effect?.type !== 'fact.reveal') return effectLine(effect, names);
        if (cluesShown) return '';
        cluesShown = true;
        return cluesLine(clues.size);
    }).filter(Boolean);
}

export function rerollLabel(choices, { tier, rerollsPerTurn = 1 } = {}) {
    if (tier === 'ironcat' || rerollsPerTurn < 1) return 'Ironcat: no rerolls';
    if (choices?.turnRerollsUsed >= 1) return 'Reroll spent';
    if (choices?.rerollsLeft === 0) return 'No rerolls left';
    if (typeof choices?.rerollsLeft === 'number') {
        return `Reroll choices (1 this turn, ${choices.rerollsLeft} left this campaign)`;
    }
    return 'Reroll choices (1 left this turn)';
}

export function clockLine(label, clock) {
    return `${label} ${Number(clock?.now) || 0} of ${Number(clock?.max) || 0}`;
}

export function choiceCountLabel(count) {
    return `${count} ${count === 1 ? 'choice' : 'choices'}`;
}

export function rulingSummary(ruling, choice, names = {}) {
    const skill = skillLabel(ruling?.skill ?? choice?.skill);
    const lines = effectLines(ruling?.effects, names);
    const head = `${skill}, target ${ruling?.target}, rolled ${ruling?.roll}. ${outcomeWord(ruling?.outcome)}.`;
    return lines.length ? `${head} ${lines.join('. ')}.` : head;
}

export function chosenChoice(turn) {
    for (const set of turn?.choiceSets || []) {
        const found = (set.choices || []).find(choice => choice.id === turn.chosen);
        if (found) return found;
    }
    return null;
}

export function formatDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
