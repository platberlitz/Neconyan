// Model-written choices (plan 6.10 rung 3, 9.5.4). The model proposes cards in
// the compact line format; code reads them through closed alias tables,
// checks each one with the Rules Core validators, tops the set up from the
// code-made proposals and seals the result through the same path as every
// code-made set. The model writes words and picks from closed lists; it never
// decides a target, a chance or an outcome row.

import { compilePrompt } from '../prompts/compiler.js';
import { sheetSummary } from '../prompts/context.js';
import { CHOICE_TEXT_MAX } from '../rules/constants.js';
import { buildFallbackChoices, proposeChoices, sealChoices } from '../rules/fallback-choices.js';
import { signatureFor } from '../rules/signature.js';
import { intentKey, stripCheckTags, validateChoice, validateChoiceSet } from '../rules/stakes.js';
import { BANDS, FATE_SKILL, REWARDS, RISKS, SKILLS, STAKES } from '../rules/tables/v1.js';
import { firstJson, modelText, unmark } from '../soft-state.js';
import { StepParseError } from './narrative.js';
import { specialityLine } from './free-action-adjudicate.js';
import { characterSheetText } from '../prompts/character-sheet.js';
import { acceptedSpeciality } from '../rules/persona-sheet.js';

export const CHOICE_SET_TARGET = 4;
const MAX_MODEL_LINES = 6;
const NPC_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2, deadly: 3 });
const PREFILL = '1 |';

function table(groups) {
    const out = {};
    for (const [value, words] of Object.entries(groups)) {
        for (const word of [value, ...words]) out[word] = value;
    }
    return Object.freeze(out);
}

/** Closed alias tables: a word not listed here is never guessed at. */
export const ALIASES = Object.freeze({
    skill: table({
        melee: ['fight', 'fighting', 'combat', 'attack', 'brawl', 'brawling', 'strike', 'swordplay'],
        ranged: ['shoot', 'shooting', 'archery', 'aim', 'marksmanship', 'throw', 'throwing'],
        defence: ['defense', 'defend', 'block', 'guard', 'parry'],
        athletics: ['athletic', 'climb', 'climbing', 'run', 'running', 'jump', 'agility', 'acrobatics', 'swim'],
        stealth: ['sneak', 'sneaking', 'hide', 'hiding', 'stealthy'],
        survival: ['survive', 'wilderness', 'tracking', 'track', 'navigate', 'navigation'],
        tinker: ['tinkering', 'craft', 'crafting', 'repair', 'mechanics', 'engineering', 'lockpicking'],
        lore: ['knowledge', 'history', 'arcana', 'study', 'recall', 'research'],
        notice: ['perception', 'perceive', 'spot', 'observe', 'search', 'investigate', 'investigation', 'awareness'],
        persuade: ['persuasion', 'diplomacy', 'charm', 'negotiate', 'negotiation', 'convince'],
        deceive: ['deception', 'lie', 'bluff', 'bluffing', 'trickery'],
        intimidate: ['intimidation', 'threaten', 'menace', 'coerce'],
        [FATE_SKILL]: ['luck', 'chance', 'fortune'],
    }),
    band: table({
        trivial: ['veryeasy'],
        easy: ['simple'],
        standard: ['normal', 'medium', 'average', 'moderate', 'regular'],
        hard: ['difficult', 'tough', 'challenging'],
        severe: ['veryhard', 'verydifficult'],
        desperate: ['extreme', 'nearimpossible', 'impossible'],
    }),
    risk: table({
        low: ['minor', 'safe', 'small'],
        medium: ['moderate', 'normal', 'standard', 'mid'],
        high: ['serious', 'dangerous', 'risky', 'major'],
        deadly: ['lethal', 'fatal', 'extreme'],
    }),
    stake: table({
        harm: ['health', 'injury', 'hurt', 'damage', 'wound', 'wounds', 'pain'],
        nerve: ['fear', 'stress', 'morale', 'resolve', 'sanity', 'composure'],
        resource: ['resources', 'supplies', 'supply'],
        time: ['delay', 'doom', 'clock'],
        exposure: ['exposed', 'noticed', 'detection', 'detected', 'discovery', 'spotted'],
        relationship: ['relationships', 'trust', 'reputation', 'standing'],
        gear: ['equipment', 'item', 'items', 'tools'],
        position: ['positioning', 'footing', 'cornered', 'ground'],
    }),
    reward: table({
        progress: ['advance', 'objective', 'forward'],
        loot: ['treasure', 'item', 'items', 'gear', 'salvage'],
        info: ['information', 'clue', 'clues', 'intel', 'knowledge', 'secret', 'secrets'],
        ally: ['allies', 'friend', 'friendship', 'goodwill'],
        recover: ['recovery', 'rest', 'heal', 'healing'],
        position: ['advantage', 'edge', 'positioning'],
    }),
});

function squash(value) {
    return String(value ?? '').toLowerCase().replace(/[^a-z]/g, '');
}

function pick(kind, value) {
    return ALIASES[kind][squash(value)] ?? null;
}

function pickList(kind, value) {
    const parts = Array.isArray(value)
        ? value.map(String)
        : String(value ?? '').split(/\s*(?:[,;/+&]|\band\b)\s*/i);
    const out = [];
    for (const part of parts.map(unmark).filter(Boolean)) {
        const picked = pick(kind, part);
        if (!picked) return null;
        if (!out.includes(picked)) out.push(picked);
    }
    return out.length ? out : null;
}

/**
 * Normalises one proposed choice from its raw fields.
 * @returns {{choice?: object, error?: string}}
 */
export function readChoiceFields({ skill, band, risk, stakes, reward, text, npc }) {
    const out = {
        skill: pick('skill', skill),
        band: pick('band', band),
        risk: pick('risk', risk),
        stakes: pickList('stake', stakes),
        reward: pickList('reward', reward),
    };
    for (const key of ['skill', 'band', 'risk', 'stakes', 'reward']) {
        if (!out[key]) return { error: key };
    }
    const clean = modelText(stripCheckTags(typeof text === 'string' ? text : ''), { max: CHOICE_TEXT_MAX, overflow: 'cap' });
    if (!clean) return { error: 'text' };
    const choice = { ...out, text: clean };
    if (npc !== undefined && npc !== null && npc !== '') {
        const id = unmark(npc);
        if (!NPC_ID.test(id)) return { error: 'npc' };
        choice.npc = id;
    }
    return { choice };
}

const BULLET = /^\s*(?:[-*\u2022+>]\s*)+/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}/;
const INDEX = /^(?:#|no\.?\s*)?\d{1,2}[.):]?$/i;
const INDEX_PREFIX = /^\d{1,2}[.):]\s+/;
const SPECIALITY_TAG = /^sp\s*=\s*([a-z0-9]{1,8})$/i;

/**
 * Reads one compact line: index | skill | band | risk | stakes | reward | text,
 * with an optional trailing speaker id. Stray spaces, bullets, numbering,
 * bold and table pipes are tolerated.
 * @returns {{choice?: object, error?: string}|null} null for a line that is not a choice line
 */
export function readChoiceLine(line) {
    const raw = String(line ?? '');
    if (!raw.includes('|') || TABLE_RULE.test(raw)) return null;
    const fields = raw.replace(BULLET, '').split('|').map(unmark);
    if (fields[0] === '') fields.shift();
    if (fields.length && fields.at(-1) === '') fields.pop();
    if (fields.length && INDEX.test(fields[0])) fields.shift();
    else if (fields.length) fields[0] = fields[0].replace(INDEX_PREFIX, '');
    // A trailing 'sp=<id>' names a speciality of the character's own (plan 8.5).
    const tag = fields.length ? SPECIALITY_TAG.exec(fields.at(-1)) : null;
    if (tag) fields.pop();
    if (fields.length < 6 || fields.length > 7) return { error: 'fields' };
    const [skill, band, risk, stakes, reward, text, npc] = fields;
    const read = readChoiceFields({ skill, band, risk, stakes, reward, text, npc });
    if (tag && read.choice) read.choice.speciality = tag[1].toLowerCase();
    return read;
}

function fromJson(text) {
    const list = firstJson(text, '[');
    if (!list) return null;
    return list.slice(0, MAX_MODEL_LINES).map(entry => {
        if (!entry || typeof entry !== 'object') return { error: 'fields' };
        return readChoiceFields({
            skill: entry.skill,
            band: entry.band ?? entry.difficulty,
            risk: entry.risk,
            stakes: entry.stakes ?? entry.stake,
            reward: entry.reward ?? entry.rewards,
            text: entry.text,
            npc: entry.npc,
        });
    }).map((read, index) => {
        const tag = list[index]?.speciality ?? list[index]?.sp;
        if (read.choice && typeof tag === 'string' && tag) read.choice.speciality = tag.toLowerCase().slice(0, 8);
        return read;
    });
}

/**
 * Parses a reply: compact lines first, then a JSON array of objects. The
 * reply continues the '1 |' prefill, so its first line may lack the index.
 * @returns {{choices: object[], dropped: string[]}}
 */
export function parseChoices(text) {
    const source = String(text ?? '');
    const read = source.split('\n').map(readChoiceLine).filter(Boolean).slice(0, MAX_MODEL_LINES);
    let results = read;
    if (!read.some(entry => entry.choice)) {
        const json = fromJson(source);
        if (json?.some(entry => entry.choice)) results = json;
    }
    const choices = results.filter(entry => entry.choice).map(entry => entry.choice);
    const dropped = results.filter(entry => entry.error).map(entry => `line:${entry.error}`);
    return { choices, dropped };
}

function shapeKey(choice) {
    const assist = choice.kind === 'assist' ? '|assist' : '';
    return `${intentKey(choice)}|${[...(choice.stakes || [])].sort().join('+')}${assist}`;
}

function needsNpc(choice) {
    return choice.stakes.includes('relationship') || choice.reward.includes('ally');
}

function livingPresent(state) {
    return (state.scene?.npcsPresent ?? []).filter(id => state.npcs?.[id]?.alive);
}

function resolveNpc(choice, state, world) {
    if (choice.npc) {
        const wanted = choice.npc.toLowerCase();
        const member = (world?.sealed?.cast ?? []).find(entry => entry.id.toLowerCase() === wanted || String(entry.name ?? '').toLowerCase() === wanted);
        return member?.id ?? choice.npc;
    }
    // Only one person can be meant when only one is here; with more, the line must say who.
    const present = livingPresent(state);
    return needsNpc(choice) && present.length === 1 ? present[0] : undefined;
}

const MAX_REJECTED_TEXTS = 12;
const RECENT_BEAT_MAX_CHARS = 500;

function cleanRejectedText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, CHOICE_TEXT_MAX);
}

/**
 * Concise, deduplicated list of choice texts the player already rerolled past
 * on the current turn, bounded so reroll prompts stay compact.
 */
function rejectedChoiceTexts(state, seal) {
    const out = [];
    const seen = new Set();
    const push = text => {
        const clean = cleanRejectedText(text);
        if (!clean) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(clean);
    };
    const burnedBySet = new Map();
    for (const entry of state?.choices?.burned ?? []) {
        if (Array.isArray(entry?.ids) && entry.ids.length) {
            burnedBySet.set(entry.set, new Set(entry.ids));
        }
    }
    const burnedSets = (state?.turnSets ?? []).filter(entry => entry?.burned);
    for (const entry of burnedSets) {
        const ids = burnedBySet.get(entry.set) ?? null;
        for (const choice of entry.choices ?? []) {
            if (ids ? !ids.has(choice?.id) : choice?.kind === 'lead') continue;
            push(choice?.text);
        }
    }
    if (!out.length && (state?.phase === 'rerolling' || (Number(seal?.set) > 0 && (state?.choices?.burned?.length ?? 0) > 0))) {
        for (const choice of state?.choices?.offered ?? []) {
            push(choice?.text);
        }
    }
    return out.slice(-MAX_REJECTED_TEXTS);
}

function recentBeatLine(ctx) {
    const recent = ctx?.history?.recent;
    let beat = '';
    if (Array.isArray(recent) && recent.length) {
        const last = recent[recent.length - 1];
        beat = typeof last === 'string' ? last : String(last?.text ?? '');
    } else {
        const state = ctx?.offer?.state;
        const lastTurn = state?.turns?.[state.turns.length - 1];
        if (lastTurn?.narration) beat = String(lastTurn.narration);
        else if (state?.opening?.text) beat = String(state.opening.text);
    }
    const clean = beat.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const snippet = clean.length > RECENT_BEAT_MAX_CHARS ? `${clean.slice(0, RECENT_BEAT_MAX_CHARS - 3).trimEnd()}...` : clean;
    return `Most recent moment in the story (offer choices that follow directly from it): ${snippet}`;
}

/**
 * Turns parsed choices into proposals the Rules Core accepts: closed fields,
 * a present NPC where one is needed, never a burned intent, never a duplicate.
 * @returns {{proposals: object[], errors: string[]}}
 */
export function acceptModelChoices(parsed, offer) {
    const { state, world, seal } = offer;
    const burned = seal.burnedIntents ?? new Set();
    const rejected = new Set(rejectedChoiceTexts(state, seal).map(text => text.toLowerCase()));
    const rules = { state, world, tierId: seal.tierId, assistAvailable: false, fateAllowed: true };
    const proposals = [];
    const errors = [];
    const shapes = new Set();
    const texts = new Set();
    const tagged = new Set();
    for (const entry of parsed) {
        const proposal = {
            text: entry.text,
            skill: entry.skill,
            band: entry.band,
            risk: entry.risk,
            stakes: [...entry.stakes],
            reward: [...entry.reward],
            kind: entry.skill === FATE_SKILL ? 'fate' : 'act',
            source: 'model',
        };
        const npc = resolveNpc(entry, state, world);
        if (npc && needsNpc(proposal)) proposal.npc = npc;
        const problems = validateChoice(proposal, rules);
        if (problems.length) {
            errors.push(...problems.map(code => `choice:${code}`));
            continue;
        }
        const text = proposal.text.toLowerCase();
        if (burned.has(intentKey(proposal)) || rejected.has(text)) {
            errors.push('choice:burned');
            continue;
        }
        if (shapes.has(shapeKey(proposal)) || texts.has(text)) {
            errors.push('choice:duplicate');
            continue;
        }
        shapes.add(shapeKey(proposal));
        texts.add(text);
        // At most one offered choice carries a given speciality, and only one the character owns for this skill.
        const speciality = acceptedSpeciality(state?.sheet, proposal.skill, entry.speciality);
        if (speciality && !tagged.has(speciality)) {
            tagged.add(speciality);
            proposal.speciality = speciality;
        }
        proposals.push(proposal);
    }
    return { proposals, errors };
}

function isSafe(choice) {
    return RISK_RANK[choice.risk] <= RISK_RANK.medium;
}

function isSpecial(choice) {
    return ['assist', 'use-item', 'fate'].includes(choice.kind || 'act');
}

// Adds code-made proposals until the set reaches the target, preferring the
// ones that supply what the set still lacks.
function topUp(base, pool, tierId) {
    const set = [...base];
    while (set.length < CHOICE_SET_TARGET) {
        const shapes = new Set(set.map(shapeKey));
        const skills = new Set(set.map(choice => choice.skill));
        const bands = new Set(set.map(choice => choice.band));
        const hasProgress = set.some(choice => choice.reward.includes('progress'));
        const hasSafe = tierId === 'ironcat' || set.some(isSafe);
        const hasSpecial = set.some(isSpecial);
        let best = null;
        let bestScore = -Infinity;
        for (const candidate of pool) {
            if (set.includes(candidate) || shapes.has(shapeKey(candidate))) continue;
            if (hasSpecial && isSpecial(candidate)) continue;
            let score = 0;
            if (!hasProgress && candidate.reward.includes('progress')) score += 8;
            if (!hasSafe && isSafe(candidate)) score += 4;
            if (bands.size < 2 && !bands.has(candidate.band)) score += 2;
            score += skills.has(candidate.skill) ? -4 : 1;
            if (score > bestScore) {
                best = candidate;
                bestScore = score;
            }
        }
        if (!best) break;
        set.push(best);
    }
    return set;
}

/**
 * Builds a valid set that keeps as many model proposals as it can, topped up
 * from the code-made proposals. Null when no set with a model card is valid.
 * @returns {{proposals: object[], modelCount: number}|null}
 */
export function composeSet(modelProposals, offer) {
    const { state, world, seal } = offer;
    const pool = proposeChoices(state, world, seal);
    const discovery = pool.find(choice => choice.factOnSuccess && !state.revealedFacts?.includes(choice.factOnSuccess));
    const fatePerSet = signatureFor(seal.signatureId ?? 'none').fatePerSet;
    const eligible = discovery ? modelProposals.filter(choice => shapeKey(choice) !== shapeKey(discovery)) : modelProposals;
    for (let count = Math.min(eligible.length, CHOICE_SET_TARGET - Number(Boolean(discovery))); count >= 1; count -= 1) {
        const base = eligible.slice(0, count);
        if (discovery) base.push(discovery);
        const set = topUp(base, pool, seal.tierId);
        if (validateChoiceSet(set, { tierId: seal.tierId, fatePerSet }).length === 0) return { proposals: set, modelCount: count };
    }
    return null;
}

function staleNpc(choice, state) {
    if (!choice.npc || choice.kind === 'assist') return false;
    return !(state.npcs?.[choice.npc]?.alive && (state.scene?.npcsPresent ?? []).includes(choice.npc));
}

function fateLine(seal) {
    const most = signatureFor(seal.signatureId ?? 'none').fatePerSet ?? 1;
    return `The skill ${FATE_SKILL} is pure luck; at most ${most === 1 ? 'one choice uses' : `${most} choices use`} it.`;
}

function burnedLine(seal, state) {
    const lines = [];
    const intents = [...(seal.burnedIntents ?? [])];
    if (intents.length) {
        const words = intents.map(key => {
            const [skill, rewards] = key.split('|');
            return `${skill} for ${String(rewards).split('+').join(' and ')}`;
        });
        lines.push(`The player already turned these down this turn; offer something else: ${words.join('; ')}.`);
    }
    const rejected = rejectedChoiceTexts(state, seal);
    if (rejected.length) {
        const quoted = rejected.map(text => `"${text.replace(/"/g, '\'')}"`).join('; ');
        lines.push(`The player just rerolled past these options on this turn; write genuinely fresh alternatives and do not repeat or paraphrase them: ${quoted}.`);
    }
    return lines.join('\n');
}

function specialityTask(state) {
    const line = specialityLine(state?.sheet);
    return line ? `${line} When a choice clearly draws on one with its own skill, end that line with | sp=its id. At most one choice for each speciality.` : '';
}

function task(ctx) {
    const offer = ctx.offer ?? {};
    const state = offer.state ?? {};
    const seal = offer.seal ?? {};
    const later = (state.act ?? 1) > 1;
    const isReroll = Number(seal.set) > 0 || state.phase === 'rerolling' || (state.turnSets ?? []).some(entry => entry?.burned);
    const wording = ctx.campaign?.voice?.choiceWording === 'flavourful'
        ? 'Give each text a little colour from the world.'
        : 'Keep each text plain and clear.';
    const skills = Object.keys(SKILLS).filter(skill => !offer.world?.sealed?.noFights || !['melee', 'ranged'].includes(skill));
    return [
        `Offer the player character their next ${CHOICE_SET_TARGET} choices, one per line, in exactly this shape:`,
        '1 | skill | band | risk | stakes | reward | what the character does',
        `Skills: ${skills.join(', ')}.`,
        fateLine(seal),
        `Bands (how hard): ${Object.keys(BANDS).join(', ')}.`,
        `Risks (how bad a failure is): ${RISKS.join(', ')}.`,
        `Stakes (what a failure costs; one or two, comma separated): ${STAKES.filter(stake => stake !== 'gear').join(', ')}.`,
        `Rewards (what a success gives; one or two, comma separated): ${REWARDS.join(', ')}.`,
        'At least one choice has the reward progress. Use at least three different skills and two different bands. At least one choice has low or medium risk.',
        later ? 'A choice with the reward progress has medium risk or more.' : '',
        'Use relationship or ally only with someone listed as Present, and end that line with | their speaker id.',
        specialityTask(state),
        `Each text is one sentence of 12 to ${CHOICE_TEXT_MAX} characters saying what the character does next, with no numbers and no brackets.`,
        wording,
        isReroll ? recentBeatLine(ctx) : '',
        burnedLine(seal, state),
        'Write the lines and nothing else.',
    ].filter(Boolean).join('\n');
}

const choicesModule = Object.freeze({
    id: 'choices',
    sourceTemplateId: 'bk-choices',
    sourceTemplateVersion: 1,
    role: 'choices',
    maxTokens: 320,
    buildMessages(ctx) {
        const ruling = ctx.ruling?.sheet ? ctx.ruling : { ...(ctx.ruling ?? {}), sheet: sheetSummary(ctx.offer?.state) || 'Condition: on their feet' };
        return compilePrompt({
            moduleId: 'choices',
            campaign: ctx.campaign,
            world: ctx.world,
            guests: ctx.guests ?? null,
            history: ctx.history,
            persona: ctx.persona,
            ruling,
            characterSheet: ctx.characterSheet ?? characterSheetText(ctx.offer?.state),
            story: ctx.story ?? ctx.offer?.state?.table?.story ?? null,
            dead: Boolean(ctx.death || ctx.dead || ctx.offer?.state?.status === 'dead'),
            task: task(ctx),
            prefill: PREFILL,
            budget: ctx.budget,
        });
    },
    parse(text) {
        const parsed = parseChoices(text);
        if (!parsed.choices.length) throw new StepParseError(['no-choice-lines', ...parsed.dropped]);
        return parsed;
    },
    validate(parsed, ctx = {}) {
        const offer = ctx.offer;
        if (!offer?.state || !offer.seal) return { ok: false, value: null, errors: ['no-offer'] };
        const { proposals, errors } = acceptModelChoices(parsed.choices, offer);
        const advisories = [...(parsed.dropped ?? []), ...errors];
        if (!proposals.length) return { ok: false, value: null, errors: ['no-valid-choice', ...new Set(errors)] };
        const set = composeSet(proposals, offer);
        if (!set) return { ok: false, value: null, errors: ['set-invalid', ...new Set(errors)] };
        const choices = sealChoices(set.proposals, offer.state, offer.world, offer.seal);
        // The proposals stay beside the sealed cards so J4 can drop one and seal the set again.
        return { ok: true, value: { choices, source: 'model', modelCount: set.modelCount, proposals: set.proposals }, errors: [], advisories };
    },
    repairHint(errors) {
        const list = Array.isArray(errors) ? errors : [];
        return [
            `Write ${CHOICE_SET_TARGET} choices again, one per line, exactly as: 1 | skill | band | risk | stakes | reward | what the character does`,
            `Use only these skills: ${[...Object.keys(SKILLS), FATE_SKILL].join(', ')}; bands: ${Object.keys(BANDS).join(', ')}; risks: ${RISKS.join(', ')}.`,
            list.some(code => /stakes|reward/.test(code)) ? `Stakes come from: ${STAKES.filter(stake => stake !== 'gear').join(', ')}. Rewards come from: ${REWARDS.join(', ')}.` : '',
            list.includes('choice:npc') ? 'Use relationship or ally only with someone listed as Present, and end that line with | their speaker id.' : '',
            list.includes('choice:text_length') || list.includes('line:text') ? `Each text is one plain sentence of 12 to ${CHOICE_TEXT_MAX} characters.` : '',
            list.includes('choice:burned') ? 'Do not repeat any skill-and-reward pairing or wording the player already rerolled past this turn.' : '',
            list.includes('set-invalid') ? 'Include one progress choice, three different skills, two bands and one low or medium risk.' : '',
        ].filter(Boolean).join('\n');
    },
    fallback(ctx = {}) {
        const offer = ctx.offer ?? {};
        const kept = Array.isArray(offer.fallback) ? offer.fallback : null;
        const source = offer.source ?? 'template';
        // The code-made set stays unless a scene update took away someone it names.
        if (kept && !kept.some(choice => staleNpc(choice, offer.state ?? {}))) return { choices: kept, source, modelCount: 0 };
        if (!offer.state || !offer.seal) return { choices: kept ?? [], source, modelCount: 0 };
        return { choices: buildFallbackChoices(offer.state, offer.world, offer.seal), source, modelCount: 0 };
    },
    toDiff(value) {
        return { choices: value.choices ?? [], source: value.modelCount > 0 ? 'model' : value.source ?? 'template' };
    },
});

export default choicesModule;

/**
 * Cards are sealed against the offer in hand. A step reused from an earlier
 * pass keeps its model-written proposals, but its targets and outcome rows
 * are made again from the state this pass commits onto.
 */
export function resealChoices(value, ctx = {}) {
    const offer = ctx.offer;
    if (!value || !offer?.state || !offer.seal) return value;
    if (value.modelCount > 0 && Array.isArray(value.proposals)) {
        const set = composeSet(value.proposals.slice(0, value.modelCount), offer);
        if (!set) return choicesModule.fallback(ctx);
        const choices = sealChoices(set.proposals, offer.state, offer.world, offer.seal);
        return { ...value, choices, modelCount: set.modelCount, proposals: set.proposals };
    }
    if (value.modelCount === 0 || value.source === 'fallback' || value.source === 'template') return choicesModule.fallback(ctx);
    return value;
}
