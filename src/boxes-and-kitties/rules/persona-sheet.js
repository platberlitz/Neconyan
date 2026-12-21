// Persona sheets (plan 8.2, 8.3 and 8.5). The model only proposes: this module
// clamps, rebalances and checks every proposal against the archetype budget and
// the closed effect catalogue, records each change as a plain note, and works
// out which sheet entries apply to one check. The same input always gives the
// same sheet; nothing here is random.

import { clone } from './canonical.js';
import { ARCHETYPES, ATTRIBUTES, FATE_SKILL, SKILL_GROUPS, SKILLS, STAKES, STATUSES } from './tables/v1.js';
import {
    ARCHETYPE_SETS,
    COST_BITE,
    FALLBACK_TRAITS,
    FALLBACK_WEAKNESSES,
    MEMBER_TRAITS,
    SCALE_WORDS,
    SHEET_BUDGET,
    SHEET_CONDITIONS,
    SHEET_CONDITION_STATUSES,
    SHEET_COUNTS,
    SHEET_EFFECTS,
    SHEET_TEXT,
    SHEET_TIMED_STATUSES,
    SPECIALITY_BATTLE_CONDITIONS,
    SPECIALITY_RULES,
} from './tables/sheet-v1.js';

const SKILL_IDS = Object.keys(SKILLS);
const ARCHETYPE_IDS = Object.keys(ARCHETYPES);
const GROUPS = SKILL_GROUPS.filter(group => group !== 'special');
const ATTRIBUTE_LABELS = Object.fromEntries(ATTRIBUTES.map(name => [name, name[0].toUpperCase() + name.slice(1)]));
const STAKE_WORDS = { harm: 'harm', nerve: 'nerve', resource: 'supplies', time: 'time', exposure: 'exposure', relationship: 'a relationship', gear: 'gear', position: 'position' };
const GROUP_LABELS = { combat: 'Combat', utility: 'Utility', social: 'Social' };

export const SHEET_SOURCES = Object.freeze(['speciality', 'perk', 'weakness', 'trait']);

function whole(value) {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return Number.isFinite(number) ? Math.round(number) : null;
}

/** One line of the player's or the model's words: no numbers, no dashes, at most `max` characters. */
export function cleanSheetText(value, max) {
    let text = typeof value === 'string' ? value.normalize('NFC') : '';
    text = text
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/[<>{}[\]|`*_#]/g, ' ')
        .replace(/\s*[\u2012-\u2015]\s*/g, ', ')
        .replace(/[0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,.;:!?])/g, '$1')
        .replace(/^[,.;:\s]+/, '')
        .trim();
    if (text.length > max) {
        const cut = text.slice(0, max + 1);
        const space = cut.lastIndexOf(' ');
        text = (space > max * 0.6 ? cut.slice(0, space) : text.slice(0, max)).replace(/[,;:\s]+$/, '').trim();
    }
    return text;
}

function hadNumbers(value) {
    return typeof value === 'string' && /[0-9]/.test(value);
}

function skillName(skill, labels = {}) {
    return labels?.[skill] || SKILLS[skill]?.label || skill;
}

/** True when a catalogue entry's parameter is one it may take. */
export function validParam(effectId, param) {
    const entry = SHEET_EFFECTS[effectId];
    if (!entry) return false;
    switch (entry.param) {
        case null: return param === null || param === undefined || param === '';
        case 'skill': return SKILL_IDS.includes(param);
        case 'group': return GROUPS.includes(param);
        case 'stake': return STAKES.includes(param);
        case 'status': return entry.effect === 'status-length' ? SHEET_TIMED_STATUSES.includes(param) : SHEET_CONDITION_STATUSES.includes(param);
        default: return false;
    }
}

function paramOf(effectId, param) {
    return SHEET_EFFECTS[effectId]?.param ? String(param) : null;
}

/**
 * Whether an entry may sit on this side of the sheet. Recovery strengths are
 * never offered on Ironcat (plan 8.2); a member's light sheet takes member entries only.
 */
export function entryAllowed(effectId, param, { side = 'edge', tierId = null, member = false } = {}) {
    const entry = SHEET_EFFECTS[effectId];
    if (!entry || !validParam(effectId, param)) return false;
    if (member && !entry.member) return false;
    if (side === 'edge' && entry.recovery && tierId === 'ironcat') return false;
    return true;
}

export function effectPoints(effectId) {
    return SHEET_EFFECTS[effectId]?.points ?? 0;
}

function conditionWords(entry, param) {
    const words = SHEET_CONDITIONS[entry.condition]?.label ?? '';
    if (entry.condition === 'stake') return words.replace('{param}', STAKE_WORDS[param] ?? param);
    if (entry.condition === 'status') return words.replace('{param}', (STATUSES[param]?.label ?? param).toLowerCase());
    return words;
}

/**
 * The rule in plain words, for the sheet panel: '+5 to Stealth when acting alone'.
 * `sign` is 1 for a strength and -1 for a cost.
 */
export function ruleText(effectId, param, sign = 1, labels = {}) {
    const entry = SHEET_EFFECTS[effectId];
    if (!entry) return '';
    const when = conditionWords(entry, param);
    const tail = when ? ` ${when}` : '';
    switch (entry.effect) {
        case 'target': {
            const what = entry.scope === 'skill' ? skillName(param, labels)
                : entry.scope === 'group' ? `${GROUP_LABELS[param] ?? param} checks` : 'every check';
            return `${sign > 0 ? '+' : '-'}${entry.amount} to ${what}${tail}`;
        }
        case 'harm': return `${entry.amount} ${sign > 0 ? 'less' : 'more'} harm taken${tail}`;
        case 'nerve': return `${entry.amount} ${sign > 0 ? 'less' : 'more'} Resolve lost${tail}`;
        case 'status-length': return `${STATUSES[param]?.label ?? param} lasts one turn ${sign > 0 ? 'less' : 'more'}`;
        case 'max-health': return `${sign > 0 ? '+' : '-'}${entry.amount} maximum Health`;
        case 'max-resolve': return `${sign > 0 ? '+' : '-'}${entry.amount} maximum Resolve`;
        case 'rest': return `Rest restores ${entry.amount} ${sign > 0 ? 'more' : 'less'} Health`;
        default: return '';
    }
}

export function scaleWord(rating) {
    const value = Number(rating) || 0;
    return (SCALE_WORDS.find(step => value <= step.max) ?? SCALE_WORDS.at(-1)).word;
}

function attributeVector(attributes) {
    return ATTRIBUTES.map(name => attributes[name]);
}

/** The archetype whose attributes sit closest; ties go to the earlier archetype. */
export function nearestArchetype(attributes) {
    let best = ARCHETYPE_IDS[0];
    let bestDistance = Infinity;
    const mine = attributeVector(attributes);
    for (const id of ARCHETYPE_IDS) {
        const distance = ARCHETYPES[id].attributes.reduce((sum, value, index) => sum + Math.abs(value - (mine[index] ?? 0)), 0);
        if (distance < bestDistance) {
            best = id;
            bestDistance = distance;
        }
    }
    return best;
}

/** Moves values one point at a time to a total: the highest down, or the lowest up; ties by fixed order. */
function rebalance(values, keys, total, min, max) {
    let sum = keys.reduce((acc, key) => acc + values[key], 0);
    while (sum > total) {
        const key = keys.reduce((pick, next) => (values[next] > values[pick] ? next : pick), keys[0]);
        if (values[key] <= min) break;
        values[key] -= 1;
        sum -= 1;
    }
    while (sum < total) {
        const open = keys.filter(key => values[key] < max);
        if (!open.length) break;
        const key = open.reduce((pick, next) => (values[next] < values[pick] ? next : pick), open[0]);
        values[key] += 1;
        sum += 1;
    }
    return sum;
}

// Holds the n-th highest value to shape[n] (ties by fixed order), then brings
// the total back by raising the lowest. Returns the names it lowered.
function holdShape(values, keys, shape, total, min, max) {
    const lowered = [];
    for (let round = 0; round < 64; round++) {
        const order = [...keys].sort((a, b) => values[b] - values[a] || keys.indexOf(a) - keys.indexOf(b));
        let changed = false;
        order.forEach((key, index) => {
            if (values[key] > shape[index]) {
                values[key] = shape[index];
                if (!lowered.includes(key)) lowered.push(key);
                changed = true;
            }
        });
        rebalance(values, keys, total, min, max);
        if (!changed) break;
    }
    return lowered;
}

function checkAttributes(input, notes) {
    const { attributeMin: min, attributeMax: max, attributeTotal: total, attributeShape } = SHEET_BUDGET;
    const out = {};
    for (const name of ATTRIBUTES) {
        const raw = whole(input?.[name]);
        if (raw === null) {
            out[name] = 5;
            notes.push(`${ATTRIBUTE_LABELS[name]} was missing, so it starts at 5.`);
        } else if (raw > max) {
            out[name] = max;
            notes.push(`${ATTRIBUTE_LABELS[name]} ${raw} lowered to ${max}: the limit at creation is ${max}.`);
        } else if (raw < min) {
            out[name] = min;
            notes.push(`${ATTRIBUTE_LABELS[name]} ${raw} raised to ${min}: the floor at creation is ${min}.`);
        } else {
            out[name] = raw;
        }
    }
    const before = ATTRIBUTES.reduce((sum, name) => sum + out[name], 0);
    if (before !== total) {
        rebalance(out, ATTRIBUTES, total, min, max);
        notes.push(before > total
            ? `Attributes came to ${before}; the highest were lowered one point at a time to the total of ${total}.`
            : `Attributes came to ${before}; the lowest were raised one point at a time to the total of ${total}.`);
    }
    const lowered = holdShape(out, ATTRIBUTES, attributeShape, total, min, max);
    if (lowered.length) notes.push(`${lowered.map(name => ATTRIBUTE_LABELS[name]).join(' and ')} lowered: like an archetype, a sheet has one attribute at 8, one at 7 and the rest at 6 or less.`);
    return out;
}

function checkTraining(input, spent, notes) {
    const { trainingMax: max, trainingTotal } = SHEET_BUDGET;
    const total = trainingTotal - spent;
    const out = Object.fromEntries(SKILL_IDS.map(skill => [skill, 0]));
    for (const [skill, value] of Object.entries(input && typeof input === 'object' ? input : {})) {
        if (!SKILLS[skill]) {
            notes.push(`Training in '${cleanSheetText(skill, 24)}' was dropped: there is no such skill.`);
            continue;
        }
        const raw = whole(value);
        if (raw === null || raw < 0) continue;
        if (raw > max) notes.push(`${SKILLS[skill].label} training ${raw} lowered to ${max}: the limit at creation is ${max}.`);
        out[skill] = Math.min(max, raw);
    }
    const before = SKILL_IDS.reduce((sum, skill) => sum + out[skill], 0);
    if (before !== total) {
        rebalance(out, SKILL_IDS, total, 0, max);
        const why = spent ? ` (60 less ${spent} for specialities)` : '';
        notes.push(before > total
            ? `Training came to ${before}; the highest skills were lowered to the total of ${total}${why}.`
            : `Training came to ${before}; the lowest skills were raised to the total of ${total}${why}.`);
    }
    const lowered = holdShape(out, SKILL_IDS, SHEET_BUDGET.trainingShape, total, 0, max);
    if (lowered.length) notes.push(`${lowered.map(skill => SKILLS[skill].label).join(' and ')} training lowered: like an archetype, a sheet trains one skill to 25, one to 20, two to 15 and the rest to 10 or less.`);
    return out;
}

function checkLabels(input, notes) {
    const out = {};
    const taken = new Set();
    for (const skill of SKILL_IDS) {
        const raw = input?.[skill];
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const name = cleanSheetText(raw, SHEET_TEXT.skillLabel);
        const key = name.toLowerCase();
        if (!name || key === SKILLS[skill].label.toLowerCase()) continue;
        if (taken.has(key) || SKILL_IDS.some(other => other !== skill && SKILLS[other].label.toLowerCase() === key)) {
            notes.push(`The name '${name}' for ${SKILLS[skill].label} was dropped: each skill needs its own name.`);
            continue;
        }
        taken.add(key);
        out[skill] = name;
    }
    return out;
}

function checkSpecialities(input, training, notes, { fill = true } = {}) {
    const { min, max, rankMax, ranksTotal } = SPECIALITY_RULES;
    const out = [];
    const names = new Set();
    let ranks = 0;
    for (const raw of Array.isArray(input) ? input : []) {
        if (out.length >= max) {
            notes.push(`A speciality was dropped: a sheet holds at most ${max}.`);
            break;
        }
        const parent = String(raw?.parent ?? '');
        const name = cleanSheetText(raw?.name, SHEET_TEXT.name);
        if (!SKILLS[parent]) {
            notes.push(`The speciality '${name || 'unnamed'}' was dropped: its skill is not on the sheet.`);
            continue;
        }
        if (!name || names.has(name.toLowerCase())) {
            notes.push(`A speciality of ${SKILLS[parent].label} was dropped: it needs a name of its own.`);
            continue;
        }
        let rank = whole(raw?.rank) ?? 1;
        if (rank < 1) rank = 1;
        if (rank > rankMax) {
            notes.push(`${name} rank ${rank} lowered to ${rankMax}: the highest rank is ${rankMax}.`);
            rank = rankMax;
        }
        if (ranks + rank > ranksTotal) {
            const left = ranksTotal - ranks;
            if (left <= 0) {
                notes.push(`${name} was dropped: specialities hold at most ${ranksTotal} ranks in all.`);
                continue;
            }
            notes.push(`${name} lowered to rank ${left}: specialities hold at most ${ranksTotal} ranks in all.`);
            rank = left;
        }
        const combat = SKILLS[parent].group === 'combat';
        let battleCondition = combat ? String(raw?.battleCondition ?? '') : null;
        if (combat && !SPECIALITY_BATTLE_CONDITIONS[battleCondition]) {
            if (raw?.battleCondition) notes.push(`${name} now applies in the first round of a battle: its battle condition is not one the rules know.`);
            battleCondition = 'first-round';
        }
        names.add(name.toLowerCase());
        ranks += rank;
        out.push({ id: `sp${out.length + 1}`, name, parent, rank, battleCondition, groundedIn: cleanSheetText(raw?.groundedIn, SHEET_TEXT.groundedIn) });
    }
    if (fill && out.length < min) {
        const order = [...SKILL_IDS].sort((a, b) => (training?.[b] ?? 0) - (training?.[a] ?? 0) || SKILL_IDS.indexOf(a) - SKILL_IDS.indexOf(b));
        for (const parent of order) {
            if (out.length >= min || ranks >= ranksTotal) break;
            if (out.some(entry => entry.parent === parent)) continue;
            const name = `Practised ${SKILLS[parent].label}`;
            if (names.has(name.toLowerCase())) continue;
            names.add(name.toLowerCase());
            ranks += 1;
            out.push({ id: `sp${out.length + 1}`, name, parent, rank: 1, battleCondition: SKILLS[parent].group === 'combat' ? 'first-round' : null, groundedIn: '' });
            notes.push(`Added the speciality ${name}: a sheet has at least ${min}.`);
        }
    }
    return out;
}

// An effect pick in any of the shapes a proposal may use: `edgeId` and
// `edgeParam`, `edge: { effectId, param }`, `edge: [id, param]` or `edge: 'id'`.
function pairOf(raw, key) {
    const value = raw?.[key];
    const nested = Array.isArray(value) ? { effectId: value[0], param: value[1] }
        : typeof value === 'string' ? { effectId: value, param: null }
            : value && typeof value === 'object' ? { effectId: value.effectId ?? value.effect ?? value.id, param: value.param } : {};
    const effectId = raw?.[`${key}Id`] ?? nested.effectId ?? '';
    const param = raw?.[`${key}Param`] ?? nested.param ?? (key === 'effect' ? raw?.param : null) ?? null;
    return { effectId: String(effectId ?? ''), param: param === null || param === undefined || param === '' ? null : String(param) };
}

function effectKey(effectId, param) {
    return `${effectId}:${param ?? ''}`;
}

function textFor(raw, fallbackName, fallbackSentence, notes) {
    if (hadNumbers(raw?.name) || hadNumbers(raw?.sentence)) notes.push(`Numbers were taken out of '${cleanSheetText(raw?.name, SHEET_TEXT.name) || fallbackName}': the rules keep the numbers.`);
    return {
        name: cleanSheetText(raw?.name, SHEET_TEXT.name) || fallbackName,
        sentence: cleanSheetText(raw?.sentence, SHEET_TEXT.sentence) || fallbackSentence,
    };
}

/** A cost bites when it lands where the sheet is trained (COST_BITE); unscoped costs always do. */
export function costBites(effectId, param, training) {
    const entry = SHEET_EFFECTS[effectId];
    if (!entry || entry.effect !== 'target' || !training) return true;
    if (entry.scope === 'skill') return (training[param] ?? 0) >= COST_BITE.skill;
    if (entry.scope === 'group') return SKILL_IDS.filter(skill => SKILLS[skill].group === param).reduce((sum, skill) => sum + (training[skill] ?? 0), 0) >= COST_BITE.group;
    return true;
}

const PARAM_VALUES = {
    skill: SKILL_IDS,
    group: GROUPS,
    stake: STAKES,
    status: SHEET_CONDITION_STATUSES,
};

function catalogueStock(kind) {
    const out = [];
    for (const [effectId, entry] of Object.entries(SHEET_EFFECTS)) {
        const params = entry.param === null ? [null] : entry.effect === 'status-length' ? SHEET_TIMED_STATUSES : PARAM_VALUES[entry.param];
        for (const param of params) {
            const name = kind === 'perks' ? 'Small Knack' : 'Soft Spot';
            out.push({ entry: { name, sentence: '', effect: [effectId, param] }, from: 'the catalogue' });
        }
    }
    return out;
}

function archetypeOrder(first) {
    return [first, ...ARCHETYPE_IDS.filter(id => id !== first)];
}

function checkTraits(input, { tierId, archetype, used, notes, training }) {
    const out = [];
    for (const raw of Array.isArray(input) ? input : []) {
        if (out.length >= SHEET_COUNTS.traitsMax) {
            notes.push(`A trait was dropped: a sheet holds at most ${SHEET_COUNTS.traitsMax}.`);
            break;
        }
        const edge = pairOf(raw, 'edge');
        const flaw = pairOf(raw, 'flaw');
        const label = cleanSheetText(raw?.name, SHEET_TEXT.name) || 'A trait';
        if (!entryAllowed(edge.effectId, edge.param, { side: 'edge', tierId }) || !entryAllowed(flaw.effectId, flaw.param, { side: 'flaw', tierId })) {
            notes.push(`The trait '${label}' was dropped: its effect is not one the rules allow here.`);
            continue;
        }
        if (effectPoints(edge.effectId) !== effectPoints(flaw.effectId)) {
            notes.push(`The trait '${label}' was dropped: its strength and its cost must be worth the same.`);
            continue;
        }
        if (!costBites(flaw.effectId, flaw.param, training)) {
            notes.push(`The trait '${label}' was dropped: its cost falls on a skill the sheet barely trains.`);
            continue;
        }
        const keys = [effectKey(edge.effectId, paramOf(edge.effectId, edge.param)), effectKey(flaw.effectId, paramOf(flaw.effectId, flaw.param))];
        if (keys[0] === keys[1] || keys.some(key => used.has(key))) {
            notes.push(`The trait '${label}' was dropped: another entry already uses that effect.`);
            continue;
        }
        keys.forEach(key => used.add(key));
        const text = textFor(raw, label, '', notes);
        out.push({
            id: `t${out.length + 1}`,
            ...text,
            edgeId: edge.effectId,
            edgeParam: paramOf(edge.effectId, edge.param),
            flawId: flaw.effectId,
            flawParam: paramOf(flaw.effectId, flaw.param),
            groundedIn: cleanSheetText(raw?.groundedIn, SHEET_TEXT.groundedIn),
        });
    }
    const stock = [
        ...archetypeOrder(archetype).flatMap(setId => ARCHETYPE_SETS[setId].traits.map(trait => ({ trait, from: `the ${ARCHETYPES[setId].label} set` }))),
        ...FALLBACK_TRAITS.map(trait => ({ trait, from: 'the stock traits' })),
    ];
    for (const { trait, from } of stock) {
        if (out.length >= SHEET_COUNTS.traitsMin) break;
        const keys = [effectKey(trait.edge[0], trait.edge[1]), effectKey(trait.flaw[0], trait.flaw[1])];
        if (keys.some(key => used.has(key)) || !entryAllowed(trait.edge[0], trait.edge[1], { side: 'edge', tierId }) || !costBites(trait.flaw[0], trait.flaw[1], training)) continue;
        keys.forEach(key => used.add(key));
        out.push({ id: `t${out.length + 1}`, name: trait.name, sentence: trait.sentence, edgeId: trait.edge[0], edgeParam: trait.edge[1], flawId: trait.flaw[0], flawParam: trait.flaw[1], groundedIn: '' });
        notes.push(`Added the trait '${trait.name}' from ${from}: a sheet has at least ${SHEET_COUNTS.traitsMin} traits.`);
    }
    return out;
}

// Three entries worth 4 points: one of 2 points and two of 1, the model's first
// valid picks first, the gaps filled from the nearest archetype's set.
function checkSide(input, { kind, tierId, archetype, used, notes, training }) {
    const side = kind === 'perks' ? 'edge' : 'flaw';
    const word = kind === 'perks' ? 'perk' : 'weakness';
    const slots = { 2: 1, 1: 2 };
    const out = [];
    for (const raw of Array.isArray(input) ? input : []) {
        const resolved = pairOf(raw, 'effect');
        const label = cleanSheetText(raw?.name, SHEET_TEXT.name) || `A ${word}`;
        if (!entryAllowed(resolved.effectId, resolved.param, { side, tierId })) {
            notes.push(`The ${word} '${label}' was dropped: its effect is not one the rules allow here.`);
            continue;
        }
        const points = effectPoints(resolved.effectId);
        const key = effectKey(resolved.effectId, paramOf(resolved.effectId, resolved.param));
        if (!slots[points]) {
            notes.push(`The ${word} '${label}' was dropped: ${kind} hold one entry of 2 points and two of 1.`);
            continue;
        }
        if (used.has(key)) {
            notes.push(`The ${word} '${label}' was dropped: another entry already uses that effect.`);
            continue;
        }
        if (side === 'flaw' && !costBites(resolved.effectId, resolved.param, training)) {
            notes.push(`The ${word} '${label}' was dropped: it falls on a skill the sheet barely trains.`);
            continue;
        }
        slots[points] -= 1;
        used.add(key);
        out.push({ raw, effectId: resolved.effectId, param: paramOf(resolved.effectId, resolved.param), points, label });
    }
    const stock = [
        ...archetypeOrder(archetype).flatMap(setId => ARCHETYPE_SETS[setId][kind].map(entry => ({ entry, from: `the ${ARCHETYPES[setId].label} set` }))),
        ...(kind === 'weaknesses' ? FALLBACK_WEAKNESSES.map(entry => ({ entry, from: 'the stock weaknesses' })) : []),
        // Last of all, every catalogue entry in order, so a gap is always filled.
        ...catalogueStock(kind),
    ];
    for (const { entry, from } of stock) {
        const points = effectPoints(entry.effect[0]);
        const key = effectKey(entry.effect[0], entry.effect[1]);
        if (!slots[points] || used.has(key) || !entryAllowed(entry.effect[0], entry.effect[1], { side, tierId })) continue;
        if (side === 'flaw' && !costBites(entry.effect[0], entry.effect[1], training)) continue;
        slots[points] -= 1;
        used.add(key);
        out.push({ raw: entry, effectId: entry.effect[0], param: entry.effect[1], points, label: entry.name, stock: true });
        notes.push(`Added the ${word} '${entry.name}' from ${from}: ${kind} come to ${SHEET_COUNTS.perkPoints} points over ${SHEET_COUNTS.perks} entries.`);
    }
    // The 2-point entry first, then the 1-point ones, each group in the order picked.
    out.sort((a, b) => b.points - a.points);
    const prefix = kind === 'perks' ? 'p' : 'w';
    return out.map((entry, index) => {
        const text = entry.stock ? { name: entry.raw.name, sentence: entry.raw.sentence } : textFor(entry.raw, entry.label, '', notes);
        return {
            id: `${prefix}${index + 1}`,
            ...text,
            effectId: entry.effectId,
            param: entry.param,
            groundedIn: entry.stock ? '' : cleanSheetText(entry.raw?.groundedIn, SHEET_TEXT.groundedIn),
            earnedAt: null,
        };
    });
}

function setEntries(setId) {
    const set = ARCHETYPE_SETS[setId];
    return {
        traits: set.traits.map((trait, index) => ({
            id: `t${index + 1}`, name: trait.name, sentence: trait.sentence,
            edgeId: trait.edge[0], edgeParam: trait.edge[1], flawId: trait.flaw[0], flawParam: trait.flaw[1], groundedIn: '',
        })),
        perks: set.perks.map((perk, index) => ({ id: `p${index + 1}`, name: perk.name, sentence: perk.sentence, effectId: perk.effect[0], param: perk.effect[1], groundedIn: '', earnedAt: null })),
        weaknesses: set.weaknesses.map((weak, index) => ({ id: `w${index + 1}`, name: weak.name, sentence: weak.sentence, effectId: weak.effect[0], param: weak.effect[1], groundedIn: '', earnedAt: null })),
    };
}

/**
 * The archetype route (plan 8.4): today's attributes and training, no
 * specialities, and the archetype's default traits, perks and weaknesses.
 * No model call; always ready.
 */
export function archetypeSheet(archetypeId) {
    const preset = ARCHETYPES[archetypeId];
    if (!preset) throw new RangeError(`Unknown archetype: ${archetypeId}`);
    const attributes = Object.fromEntries(ATTRIBUTES.map((name, index) => [name, preset.attributes[index]]));
    const training = Object.fromEntries(SKILL_IDS.map(skill => [skill, preset.training[skill] ?? 0]));
    return {
        kind: 'archetype',
        archetype: archetypeId,
        attributes,
        training,
        skillLabels: {},
        specialities: [],
        ...setEntries(archetypeId),
        clampNotes: [],
    };
}

/**
 * Checks a proposed persona sheet (the model's draft or the player's edit)
 * against the budget and the catalogue. Every change is recorded in
 * clampNotes as a plain sentence. Deterministic: the same proposal and tier
 * always give the same sheet.
 * @param {object} proposal
 * @param {{tierId?: string}} [options]
 */
export function normaliseSheet(proposal, { tierId = 'alley-cat' } = {}) {
    const notes = [];
    const input = proposal && typeof proposal === 'object' ? proposal : {};
    const attributes = checkAttributes(input.attributes, notes);
    const archetype = nearestArchetype(attributes);
    const draftTraining = Object.fromEntries(SKILL_IDS.map(skill => [skill, Math.max(0, whole(input.training?.[skill]) ?? 0)]));
    const specialities = checkSpecialities(input.specialities, draftTraining, notes);
    const spent = specialities.reduce((sum, entry) => sum + entry.rank, 0) * SPECIALITY_RULES.rankCost;
    const training = checkTraining(input.training, spent, notes);
    const skillLabels = checkLabels(input.skillLabels, notes);
    const used = new Set();
    const traits = checkTraits(input.traits, { tierId, archetype, used, notes, training });
    const perks = checkSide(input.perks, { kind: 'perks', tierId, archetype, used, notes, training });
    const weaknesses = checkSide(input.weaknesses, { kind: 'weaknesses', tierId, archetype, used, notes, training });
    return {
        kind: 'persona',
        archetype: null,
        attributes,
        training,
        skillLabels,
        specialities,
        traits,
        perks,
        weaknesses,
        clampNotes: [...new Set(notes)],
    };
}

/** The training points a checked sheet leaves after its specialities, for buildCharacter. */
export function trainingPointsFor(sheet) {
    const ranks = (sheet?.specialities ?? []).reduce((sum, entry) => sum + (entry.rank ?? 0), 0);
    return SHEET_BUDGET.trainingTotal - ranks * SPECIALITY_RULES.rankCost;
}

/** Points a checked sheet spends, for the budget checks and the editor's counters. */
export function sheetBudgetUse(sheet) {
    const attributes = ATTRIBUTES.reduce((sum, name) => sum + (sheet?.attributes?.[name] ?? 0), 0);
    const ranks = (sheet?.specialities ?? []).reduce((sum, entry) => sum + (entry.rank ?? 0), 0);
    const training = SKILL_IDS.reduce((sum, skill) => sum + (sheet?.training?.[skill] ?? 0), 0) + ranks * SPECIALITY_RULES.rankCost;
    const perkPoints = (sheet?.perks ?? []).reduce((sum, entry) => sum + effectPoints(entry.effectId), 0);
    const weaknessPoints = (sheet?.weaknesses ?? []).reduce((sum, entry) => sum + effectPoints(entry.effectId), 0);
    return { attributes, training, ranks, perkPoints, weaknessPoints };
}

/**
 * True when a checked sheet holds every budget (plan 8.2); used by the tests
 * and by Begin before it trusts a stored sheet.
 */
export function sheetWithinBudget(sheet, { tierId = null } = {}) {
    if (!sheet || typeof sheet !== 'object') return false;
    const use = sheetBudgetUse(sheet);
    if (use.attributes !== SHEET_BUDGET.attributeTotal) return false;
    if (ATTRIBUTES.some(name => !Number.isInteger(sheet.attributes?.[name]) || sheet.attributes[name] < SHEET_BUDGET.attributeMin || sheet.attributes[name] > SHEET_BUDGET.attributeMax)) return false;
    if (use.training !== SHEET_BUDGET.trainingTotal) return false;
    if (SKILL_IDS.some(skill => !Number.isInteger(sheet.training?.[skill]) || sheet.training[skill] < 0 || sheet.training[skill] > SHEET_BUDGET.trainingMax)) return false;
    const specialities = sheet.specialities ?? [];
    if (sheet.kind === 'persona' && (specialities.length < SPECIALITY_RULES.min || specialities.length > SPECIALITY_RULES.max)) return false;
    if (use.ranks > SPECIALITY_RULES.ranksTotal || specialities.some(entry => !SKILLS[entry.parent] || entry.rank < 1 || entry.rank > SPECIALITY_RULES.rankMax)) return false;
    const traits = sheet.traits ?? [];
    if (traits.length < SHEET_COUNTS.traitsMin || traits.length > SHEET_COUNTS.traitsMax) return false;
    if (traits.some(trait => effectPoints(trait.edgeId) !== effectPoints(trait.flawId)
        || !entryAllowed(trait.edgeId, trait.edgeParam, { side: 'edge', tierId })
        || !entryAllowed(trait.flawId, trait.flawParam, { side: 'flaw', tierId }))) return false;
    if ((sheet.perks ?? []).length !== SHEET_COUNTS.perks || (sheet.weaknesses ?? []).length !== SHEET_COUNTS.weaknesses) return false;
    if (use.perkPoints !== SHEET_COUNTS.perkPoints || use.weaknessPoints !== SHEET_COUNTS.weaknessPoints) return false;
    if ((sheet.perks ?? []).some(entry => !entryAllowed(entry.effectId, entry.param, { side: 'edge', tierId }))) return false;
    if ((sheet.weaknesses ?? []).some(entry => !entryAllowed(entry.effectId, entry.param, { side: 'flaw', tierId }))) return false;
    return true;
}

/** Every entry of a sheet as { source, name, effectId, param, sign }. */
export function sheetEntries(sheet) {
    const out = [];
    for (const trait of sheet?.traits ?? []) {
        out.push({ source: `trait:${trait.id}`, name: trait.name, effectId: trait.edgeId, param: trait.edgeParam ?? null, sign: 1 });
        out.push({ source: `trait:${trait.id}`, name: trait.name, effectId: trait.flawId, param: trait.flawParam ?? null, sign: -1 });
    }
    for (const perk of sheet?.perks ?? []) out.push({ source: `perk:${perk.id}`, name: perk.name, effectId: perk.effectId, param: perk.param ?? null, sign: 1 });
    for (const weak of sheet?.weaknesses ?? []) out.push({ source: `weakness:${weak.id}`, name: weak.name, effectId: weak.effectId, param: weak.param ?? null, sign: -1 });
    return out.filter(entry => SHEET_EFFECTS[entry.effectId]);
}

/** True when a sheet carries any persona sheet entries at all. */
export function hasSheetEntries(sheet) {
    return Boolean(sheet && (sheet.traits?.length || sheet.perks?.length || sheet.weaknesses?.length || sheet.specialities?.length));
}

/**
 * Whether a condition holds for one check. ctx: { skill, risk, stakes,
 * kind, battle, frame, alone, hurt, statuses }.
 */
export function conditionHolds(condition, param, ctx = {}) {
    switch (condition) {
        case 'always': return true;
        case 'alone': return ctx.alone === true;
        case 'party': return ctx.alone === false;
        case 'risky': return ctx.risk === 'high' || ctx.risk === 'deadly';
        case 'hurt': return ctx.hurt === true;
        case 'battle': return ctx.battle === true;
        case 'assisting': return ctx.kind === 'assist';
        case 'frame-fight': return ctx.battle === true && ctx.frame === 'fight';
        case 'frame-showdown': return ctx.battle === true && ctx.frame === 'showdown';
        case 'frame-chase': return ctx.battle === true && ctx.frame === 'chase';
        case 'stake': return Array.isArray(ctx.stakes) && ctx.stakes.includes(param);
        case 'status': return Array.isArray(ctx.statuses) && ctx.statuses.includes(param);
        default: return false;
    }
}

function scopeHolds(entry, param, skill) {
    if (entry.scope === 'all') return true;
    if (entry.scope === 'skill') return skill === param;
    if (entry.scope === 'group') return SKILLS[skill]?.group === param;
    return false;
}

function battleConditionHolds(condition, ctx) {
    switch (condition) {
        case 'range-close': return ctx.range === 'close';
        case 'range-mid': return ctx.range === 'mid';
        case 'range-far': return ctx.range === 'far';
        case 'frame-fight': return ctx.frame === 'fight';
        case 'frame-showdown': return ctx.frame === 'showdown';
        case 'frame-chase': return ctx.frame === 'chase';
        case 'target-hurt': return ctx.targetHurt === true;
        case 'first-round': return ctx.round === 1;
        default: return false;
    }
}

/**
 * The sheet entries that apply to one check, as { source, value, label }
 * entries for computeTarget's `extra` list, which already clamps the sum of
 * all situational modifiers to -20..+20. Fate is never touched. A speciality
 * applies outside battle only when the check carries its id and uses its
 * parent skill; in battle, a combat speciality applies when its battle condition holds.
 */
export function sheetModifiers(sheet, ctx = {}) {
    const skill = ctx.skill;
    if (!sheet || !skill || skill === FATE_SKILL || !SKILLS[skill]) return [];
    const statuses = (sheet.statuses ?? []).map(status => status.id);
    const full = { ...ctx, statuses: ctx.statuses ?? statuses };
    const out = [];
    for (const speciality of sheet.specialities ?? []) {
        if (speciality.parent !== skill) continue;
        const tagged = !ctx.battle && ctx.speciality === speciality.id;
        const inBattle = ctx.battle === true && SKILLS[skill].group === 'combat' && battleConditionHolds(speciality.battleCondition, full);
        if (!tagged && !inBattle) continue;
        const value = SPECIALITY_RULES.bonus[speciality.rank] ?? 0;
        if (value) out.push({ source: `speciality:${speciality.id}`, value, label: speciality.name });
    }
    for (const entry of sheetEntries(sheet)) {
        const effect = SHEET_EFFECTS[entry.effectId];
        if (effect.effect !== 'target' || !scopeHolds(effect, entry.param, skill)) continue;
        if (!conditionHolds(effect.condition, entry.param, full)) continue;
        out.push({ source: entry.source, value: entry.sign * effect.amount, label: entry.name });
    }
    return out;
}

function sumEffect(sheet, kind, ctx) {
    let total = 0;
    for (const entry of sheetEntries(sheet)) {
        const effect = SHEET_EFFECTS[entry.effectId];
        if (effect.effect !== kind) continue;
        if (!conditionHolds(effect.condition, entry.param, { statuses: (sheet.statuses ?? []).map(status => status.id), ...ctx })) continue;
        total += entry.sign * effect.amount;
    }
    return total;
}

/** Health lost changes by this much before the tier multiplier (a strength lowers it). */
export function sheetHarmDelta(sheet, ctx = {}) {
    return 0 - sumEffect(sheet, 'harm', ctx) || 0;
}

/** Resolve lost changes by this much (a strength lowers it). */
export function sheetNerveDelta(sheet, ctx = {}) {
    return 0 - sumEffect(sheet, 'nerve', ctx) || 0;
}

/** A timed status lasts this many turns longer (negative: shorter). */
export function sheetStatusTurns(sheet, statusId) {
    let total = 0;
    for (const entry of sheetEntries(sheet)) {
        if (SHEET_EFFECTS[entry.effectId].effect === 'status-length' && entry.param === statusId) total -= entry.sign * SHEET_EFFECTS[entry.effectId].amount;
    }
    return total || 0;
}

/** Extra Health a rest restores (negative: less). */
export function sheetRestDelta(sheet) {
    return sumEffect(sheet, 'rest', {});
}

/** Maximum Health and Resolve changes a sheet carries, applied once when it is enabled. */
export function sheetMaxDeltas(sheet) {
    return { health: sumEffect(sheet, 'max-health', {}), resolve: sumEffect(sheet, 'max-resolve', {}) };
}

/** The check context of an exploration check: alone or with the party, hurt or not. */
export function explorationContext(state, choice) {
    const sheet = state?.sheet ?? {};
    const health = sheet.health ?? { now: 0, max: 0 };
    const party = (state?.party?.active?.length ?? 0) > 0 || Boolean(state?.avatar?.alive);
    return {
        skill: choice?.skill,
        risk: choice?.risk,
        stakes: Array.isArray(choice?.stakes) ? choice.stakes : [],
        kind: choice?.kind ?? 'act',
        battle: false,
        alone: !party,
        hurt: health.max > 0 && health.now * 2 <= health.max,
        speciality: typeof choice?.speciality === 'string' ? choice.speciality : null,
    };
}

/**
 * Accepts a speciality tag only when the character owns it and the check uses
 * its parent skill; otherwise the tag is dropped and the check goes ahead without it.
 */
export function acceptedSpeciality(sheet, skill, id) {
    if (typeof id !== 'string' || !id) return null;
    const speciality = (sheet?.specialities ?? []).find(entry => entry.id === id);
    return speciality && speciality.parent === skill ? speciality.id : null;
}

/** The trait a party member's light sheet carries, by battle role (plan 8.6). */
export function memberTrait(role) {
    const trait = MEMBER_TRAITS[role] ?? null;
    if (!trait) return null;
    return { id: 'mt1', name: trait.name, sentence: trait.sentence, edgeId: trait.edge[0], edgeParam: trait.edge[1], flawId: trait.flaw[0], flawParam: trait.flaw[1] };
}

/** A party member's trait modifiers for one battle check. */
export function memberModifiers(trait, ctx = {}) {
    if (!trait) return [];
    const out = [];
    for (const [effectId, param, sign] of [[trait.edgeId, trait.edgeParam, 1], [trait.flawId, trait.flawParam, -1]]) {
        const effect = SHEET_EFFECTS[effectId];
        if (!effect?.member || effect.effect !== 'target') continue;
        if (!conditionHolds(effect.condition, param, ctx)) continue;
        out.push({ source: `trait:${trait.id}`, value: sign * effect.amount, label: trait.name });
    }
    return out;
}

/**
 * The fields sheet.enabled carries into the player's sheet: level, display
 * names, specialities, traits, perks, weaknesses and the clamp notes. Numbers
 * travel in the campaign's first sheet; this adds no attribute or training.
 */
export function sheetFields(checked) {
    return {
        kind: checked.kind === 'persona' ? 'persona' : 'archetype',
        level: 1,
        skillLabels: clone(checked.skillLabels ?? {}),
        specialities: clone(checked.specialities ?? []),
        traits: clone(checked.traits ?? []),
        perks: clone(checked.perks ?? []),
        weaknesses: clone(checked.weaknesses ?? []),
        clampNotes: clone(checked.clampNotes ?? []).slice(0, 24),
    };
}

/** Applies sheet.enabled to a state the caller owns (the reducer's handler). */
export function applySheetEnabled(state, data) {
    if (state.sheetPack || !state.sheet) return state;
    const fields = data.sheet && typeof data.sheet === 'object' ? data.sheet : {};
    state.sheetPack = {
        version: String(data.version ?? ''),
        hash: String(data.hash ?? ''),
        source: data.source === 'opt-in' ? 'opt-in' : 'begin',
        kind: fields.kind === 'persona' ? 'persona' : 'archetype',
        enabledTurn: state.turn,
        ...(typeof data.rulesPromptVersion === 'string' ? { rulesPromptVersion: data.rulesPromptVersion } : {}),
    };
    const sheet = state.sheet;
    sheet.kind = state.sheetPack.kind;
    sheet.level = Number.isInteger(fields.level) && fields.level > 0 ? fields.level : 1;
    sheet.skillLabels = clone(fields.skillLabels ?? {});
    sheet.specialities = clone(Array.isArray(fields.specialities) ? fields.specialities : []);
    sheet.traits = clone(Array.isArray(fields.traits) ? fields.traits : []);
    sheet.perks = clone(Array.isArray(fields.perks) ? fields.perks : []);
    sheet.weaknesses = clone(Array.isArray(fields.weaknesses) ? fields.weaknesses : []);
    sheet.clampNotes = clone(Array.isArray(fields.clampNotes) ? fields.clampNotes : []);
    const deltas = sheetMaxDeltas(sheet);
    if (deltas.health) {
        sheet.health.max = Math.max(1, sheet.health.max + deltas.health);
        sheet.health.now = Math.max(1, Math.min(sheet.health.max, sheet.health.now + deltas.health));
    }
    if (deltas.resolve) {
        sheet.resolve.max = Math.max(1, sheet.resolve.max + deltas.resolve);
        sheet.resolve.now = Math.max(1, Math.min(sheet.resolve.max, sheet.resolve.now + deltas.resolve));
    }
    return state;
}
