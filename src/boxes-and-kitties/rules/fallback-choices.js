// Builds choice sets by code alone: from the location's sealed affordances,
// the act's push-on line and the generic per-skill lines. Phase 1 offers every
// set this way, so a campaign is playable with no model calls.

import { rollFor } from './dice.js';
import { isOverBudget } from './effects.js';
import { actFor, finaleBand } from './arc.js';
import { evaluateCondition } from './endings.js';
import { skillRating } from './character.js';
import { intentKey, sealChoice, validateChoice, validateChoiceSet } from './stakes.js';
import { assistAvailable, assistProposal } from './gm-avatar.js';
import { signatureFor } from './signature.js';
import { CONSUMABLES, GENERIC_SKILL_LINES, SKILLS, STATUSES } from './tables/v1.js';

const TARGET_SET_SIZE = 4;
const RECENT_TURNS = 2;
const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2, deadly: 3 });

const PROGRESS_LINES = Object.freeze({
    melee: { stakes: ['harm'], text: 'Fight your way forward through whatever stands in the path' },
    ranged: { stakes: ['harm'], text: 'Clear the way ahead from a distance before moving up' },
    defence: { stakes: ['harm'], text: 'Shoulder through the danger and keep your guard up' },
    athletics: { stakes: ['harm'], text: 'Run for the next stretch of the way while you still can' },
    stealth: { stakes: ['exposure'], text: 'Slip forward unseen while nobody is looking your way' },
    survival: { stakes: ['resource'], text: 'Find the safest route onward and take it at once' },
    tinker: { stakes: ['time'], text: 'Rig something together that gets you past the obstacle' },
    lore: { stakes: ['nerve'], text: 'Work out where the trail must lead from what you know' },
    notice: { stakes: ['time'], text: 'Look for the detail everyone else has missed and follow it' },
    persuade: { stakes: ['time'], text: 'Talk your way through to the next place you need to be' },
    deceive: { stakes: ['exposure'], text: 'Bluff your way past and hope nobody checks your story' },
    intimidate: { stakes: ['time'], text: 'Make it plain that you are going through, one way or another' },
});

function proposalFrom(line, extra = {}) {
    const proposal = {
        text: line.text,
        skill: line.skill,
        band: line.band,
        risk: line.risk,
        stakes: [...line.stakes],
        reward: [...line.reward],
        kind: line.kind || 'act',
    };
    for (const key of ['npc', 'item', 'flagOnSuccess', 'flagOnFailure', 'factOnSuccess']) {
        if (line[key] !== undefined && line[key] !== null) proposal[key] = line[key];
    }
    if (line.id) proposal.affordance = line.id;
    return { ...proposal, ...extra };
}

/** The checked actions of a kamige's scene that are still to try, each once. */
export function sceneCheckCards(scene, state, world, ctx, done) {
    const actions = (world.sealed.locations ?? []).find(location => location.id === scene.place)?.affordances ?? [];
    return (scene.checked ?? [])
        .filter(id => !done.includes(`check-${id}`))
        .map(id => actions.find(action => action.id === id))
        .filter(Boolean)
        .map((action, index) => ({
            ...sealChoice(proposalFrom(action), { ...ctx, state, world, index: 10 + index }),
            sceneCard: { done: [`check-${action.id}`] },
        }));
}

/**
 * Ordinary playable story actions for a scene whose authored actions are missing
 * or filtered out. They use generic skill lines, never sealed build prose, add a
 * recovery action when the hero is hurt, and always leave a way forward.
 */
export function sceneFallbackCards(state, world, ctx, done) {
    const seen = new Set(done ?? []);
    const noFights = Boolean(world?.sealed?.noFights);
    const validation = { state, world, tierId: ctx.tierId };
    const marker = key => `fallback-${key}`;
    const proposals = [];
    const shapes = new Set();
    const add = (proposal, key) => {
        if (!proposal || proposals.length >= 3 || seen.has(marker(key))) return false;
        if (validateChoice(proposal, validation).length) return false;
        const shape = `${proposal.skill}|${[...(proposal.reward || [])].sort().join('+')}|${[...(proposal.stakes || [])].sort().join('+')}`;
        if (shapes.has(shape)) return false;
        shapes.add(shape);
        proposals.push({ proposal, key });
        return true;
    };
    const sheet = state.sheet ?? {};
    const hurt = (sheet.health?.now ?? 0) < (sheet.health?.max ?? 0)
        || (sheet.resolve?.now ?? 0) < (sheet.resolve?.max ?? 0)
        || (sheet.statuses ?? []).some(status => (typeof status === 'string' ? status : status?.id) === 'bleeding');
    if (hurt) {
        add(proposalFrom({
            text: 'Take a moment to tend your wounds and catch your breath',
            skill: 'survival', band: 'easy', risk: 'low', stakes: ['resource'], reward: ['recover'],
        }), 'recover');
    }
    const options = Object.entries(PROGRESS_LINES)
        .filter(([skill]) => !noFights || !['melee', 'ranged'].includes(skill))
        .map(([skill, line]) => proposalFrom({
            skill, band: 'trivial', risk: 'medium', stakes: ['resource'], reward: ['progress'], text: line.text,
        }))
        .filter(proposal => validateChoice(proposal, validation).length === 0)
        .sort((a, b) => skillRating(state.sheet, b.skill) - skillRating(state.sheet, a.skill));
    if (options.length) add(options[0], `progress-${options[0].skill}`);
    if (options.length && !proposals.some(entry => (entry.proposal.reward || []).includes('progress'))) {
        const option = { ...options[0], text: 'Push on toward what you came here to do' };
        const key = `again-${option.skill}-${(done || []).length}`;
        if (proposals.length < 3 && validateChoice(option, validation).length === 0) {
            shapes.add(`${option.skill}|${[...(option.reward || [])].sort().join('+')}|${[...(option.stakes || [])].sort().join('+')}`);
            proposals.push({ proposal: option, key });
        }
    }
    if (!proposals.some(entry => (entry.proposal.reward || []).includes('progress'))) {
        add(proposalFrom({
            text: 'Look around for another way forward', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'],
        }), 'look');
    }
    return proposals.map((entry, index) => ({
        ...sealChoice(entry.proposal, { ...ctx, state, world, index: 20 + index }),
        sceneCard: { done: [marker(entry.key)] },
    }));
}

function shapeKey(choice) {
    const assist = choice.kind === 'assist' ? '|assist' : '';
    return `${intentKey(choice)}|${[...(choice.stakes || [])].sort().join('+')}${assist}`;
}

/**
 * Intent keys burned by rerolls on the current turn.
 */
export function burnedIntents(state) {
    const intents = new Set();
    for (const entry of state.choices?.burned ?? []) {
        for (const intent of entry.intents ?? []) intents.add(intent);
    }
    return intents;
}

function recentlyChosenTexts(state) {
    const texts = new Set();
    for (const turn of (state.turns ?? []).slice(-RECENT_TURNS)) {
        for (const set of turn.choiceSets ?? []) {
            for (const choice of set.choices ?? []) {
                if (choice.id === turn.chosen) texts.add(choice.text);
            }
        }
    }
    return texts;
}

function presentNpc(state) {
    return (state.scene?.npcsPresent ?? []).find(id => state.npcs?.[id]?.alive) ?? null;
}

function usefulConsumable(state) {
    const sheet = state.sheet;
    for (const item of sheet.inventory ?? []) {
        if (!item.consumable || !CONSUMABLES[item.consumable]) continue;
        const id = item.consumable;
        if (id === 'heal-8' && sheet.health.now < sheet.health.max * 0.75) return item;
        if (id === 'steady-3' && sheet.resolve.now < sheet.resolve.max) return item;
        if (id === 'supplies-2' && sheet.supplies <= 2) return item;
        if (id.startsWith('cure:') && (sheet.statuses ?? []).some(status => status.id === id.slice(5))) return item;
    }
    return null;
}

function rank(ctx, n) {
    return rollFor(ctx.seed, ctx.campaignId, ctx.turn, `fallback:${n}`);
}

function ordered(list, ctx, offset) {
    return list
        .map((entry, index) => ({ entry, index, rank: rank(ctx, offset + index) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(item => item.entry);
}

function genericLines(state, ctx) {
    const npc = presentNpc(state);
    const lines = [];
    for (const skill of Object.keys(SKILLS)) {
        const line = GENERIC_SKILL_LINES[skill];
        if (!line) continue;
        const needsNpc = line.stakes.includes('relationship') || line.reward.includes('ally');
        if (needsNpc && !npc) continue;
        lines.push(proposalFrom({ ...line, skill }, needsNpc ? { npc } : {}));
    }
    return ordered(lines, ctx, ctx.set * 100 + 50);
}

// Progress lines are always at least medium risk, so they stay valid after act 1.
function progressLines(band = 'standard') {
    return Object.entries(PROGRESS_LINES).map(([skill, line]) => proposalFrom({
        skill,
        band,
        risk: 'medium',
        stakes: line.stakes,
        reward: ['progress'],
        text: line.text,
    }));
}

/**
 * Proposes a set of choices by code, before sealing.
 */
export function proposeChoices(state, world, ctx) {
    const burned = ctx.burnedIntents ?? burnedIntents(state);
    const validation = { state, world, tierId: ctx.tierId, assistAvailable: assistAvailable(state) };
    const usable = proposal => validateChoice(proposal, validation).length === 0 && !burned.has(intentKey(proposal));
    const recent = recentlyChosenTexts(state);
    const location = (world.sealed?.locations ?? []).find(entry => entry.id === state.scene?.location);
    const act = actFor(world, state.act);

    const local = (location?.affordances ?? [])
        .filter(line => !recent.has(line.text))
        .filter(line => !line.when || evaluateCondition(line.when, state))
        .map(line => proposalFrom(line))
        .filter(usable);
    const candidates = ordered(local, ctx, ctx.set * 100);
    const pushOn = act?.pushOn ? proposalFrom(act.pushOn) : null;

    const picked = [];
    const skills = new Set();
    const shapes = new Set();
    const take = proposal => {
        if (skills.has(proposal.skill) || shapes.has(shapeKey(proposal))) return false;
        picked.push(proposal);
        skills.add(proposal.skill);
        shapes.add(shapeKey(proposal));
        return true;
    };

    const discovery = candidates.find(choice => choice.factOnSuccess && !state.revealedFacts?.includes(choice.factOnSuccess));
    if (discovery) take(discovery);
    const progress = candidates.find(choice => choice.reward.includes('progress') && !skills.has(choice.skill))
        ?? (pushOn && usable(pushOn) ? pushOn : null)
        ?? progressLines().find(usable);
    if (progress) take(progress);
    // The character can always push on through their best skill, a step easier.
    const strongest = progressLines('easy')
        .filter(choice => usable(choice) && !skills.has(choice.skill))
        .sort((a, b) => skillRating(state.sheet, b.skill) - skillRating(state.sheet, a.skill))[0];
    if (strongest) take(strongest);
    for (const choice of candidates) {
        if (picked.length >= TARGET_SET_SIZE) break;
        take(choice);
    }
    for (const choice of genericLines(state, ctx)) {
        if (picked.length >= TARGET_SET_SIZE) break;
        if (usable(choice)) take(choice);
    }

    if (ctx.tierId !== 'ironcat' && !picked.some(choice => RISK_RANK[choice.risk] <= RISK_RANK.medium)) {
        const safe = genericLines(state, ctx).find(choice => usable(choice) && RISK_RANK[choice.risk] <= RISK_RANK.medium && !skills.has(choice.skill));
        if (safe) picked.splice(picked.length - 1, 1, safe);
    }
    if (new Set(picked.map(choice => choice.band)).size < 2) {
        const bands = new Set(picked.map(choice => choice.band));
        const other = genericLines(state, ctx).find(choice => usable(choice) && !bands.has(choice.band) && !skills.has(choice.skill));
        if (other) picked.splice(picked.length - 1, 1, other);
    }

    const sheet = state.sheet;
    const hurt = sheet.health.now * 2 < sheet.health.max || sheet.resolve.now * 2 < sheet.resolve.max;
    if (hurt && !picked.some(choice => choice.reward.includes('recover'))) {
        const mend = [...candidates, ...genericLines(state, ctx)]
            .find(choice => choice.reward.includes('recover') && usable(choice) && !shapes.has(shapeKey(choice)));
        if (mend) {
            const at = picked.findLastIndex(choice => choice !== discovery && !choice.reward.includes('progress'));
            if (picked.length < TARGET_SET_SIZE + 1 && (at < 0 || picked.length < TARGET_SET_SIZE)) picked.push(mend);
            else if (at >= 0) picked.splice(at, 1, mend);
        }
    }

    const item = usefulConsumable(state);
    if (item && picked.length < 5) {
        const useItem = proposalFrom({
            skill: 'survival',
            band: 'easy',
            risk: 'low',
            stakes: ['time'],
            reward: ['recover'],
            kind: 'use-item',
            item: item.key,
            text: `Take a moment to use the ${String(item.name || 'item').toLowerCase()}`.slice(0, 140),
        });
        if (usable(useItem) && !shapes.has(shapeKey(useItem))) picked.push(useItem);
    }

    const special = picked.some(choice => ['assist', 'use-item', 'fate'].includes(choice.kind || 'act'));
    const base = picked.find(choice => choice.reward.includes('progress'));
    if (validation.assistAvailable && !special && base && picked.length < 5) {
        const assist = assistProposal(base, state.avatar);
        const set = [...picked, assist];
        if (usable(assist) && validateChoiceSet(set, { tierId: ctx.tierId }).length === 0) picked.push(assist);
    }
    return picked;
}

function emergencySet(state, world, ctx) {
    const validation = { state, world, tierId: ctx.tierId };
    const lines = [...progressLines(), ...genericLines(state, ctx)]
        .filter(choice => validateChoice(choice, validation).length === 0);
    const picked = [];
    const skills = new Set();
    for (const choice of lines) {
        if (picked.length === 0 && !choice.reward.includes('progress')) continue;
        if (skills.has(choice.skill)) continue;
        picked.push(choice);
        skills.add(choice.skill);
        if (picked.length >= TARGET_SET_SIZE) break;
    }
    return picked;
}

/**
 * Seals a list of proposals in order. Every offered set, whether code or a
 * model wrote it, is sealed here: the dice and outcome rows depend only on
 * the proposal, its position and the campaign context, never on who wrote it.
 * A proposal may carry its own source ('model'); the rest take ctx.source.
 * @param {object[]} proposals validated proposals
 * @param {object} state
 * @param {object} world full world, including the sealed parts
 * @param {{seed: string, campaignId: string, turn: number, set: number, tierId: string, lengthId?: string, signatureId?: string, source?: string, chargeOvertimeOnFailure?: boolean}} ctx
 */
export function sealChoices(proposals, state, world, ctx) {
    const signature = signatureFor(ctx.signatureId ?? 'none');
    // Overtime Doom is charged once per turn by the turn tick, on the tier's schedule.
    // Sealing it into failure rows as well would charge the same overtime twice.
    const overBudget = ctx.chargeOvertimeOnFailure && ctx.lengthId ? isOverBudget(state, ctx.lengthId) : false;
    return proposals.map((proposal, index) => sealChoice({ ...proposal, source: proposal.source ?? ctx.source ?? 'fallback' }, {
        state,
        world,
        tierId: ctx.tierId,
        turn: ctx.turn,
        set: ctx.set,
        index,
        seed: ctx.seed,
        campaignId: ctx.campaignId,
        overBudget,
        consumables: CONSUMABLES,
        signature,
    }));
}

/**
 * Builds and seals an ordinary choice set.
 * @param {object} state
 * @param {object} world
 * @param {{seed: string, campaignId: string, turn: number, set: number, tierId: string, lengthId?: string, signatureId?: string, source?: string, burnedIntents?: Set<string>}} ctx
 */
export function buildFallbackChoices(state, world, ctx) {
    let proposals = proposeChoices(state, world, ctx);
    const fatePerSet = signatureFor(ctx.signatureId ?? 'none').fatePerSet;
    if (validateChoiceSet(proposals, { tierId: ctx.tierId, fatePerSet }).length) {
        proposals = emergencySet(state, world, ctx);
    }
    return sealChoices(proposals, state, world, ctx);
}

// A finale entry may name several approaches; the character takes the one they are best at.
function finaleSkill(state, entry) {
    const options = Array.isArray(entry.skills) && entry.skills.length ? entry.skills : [entry.skill];
    return [...options].sort((a, b) => skillRating(state.sheet, b) - skillRating(state.sheet, a))[0];
}

/**
 * Builds and seals the finale set: three of the five sealed finale entries.
 * A reroll keeps the two entries that were not offered and draws one of the burned.
 */
export function buildFinaleChoices(state, world, ctx) {
    const entries = world.sealed?.finale ?? [];
    if (entries.length < 3) throw new RangeError('A world needs at least three finale entries.');
    const order = ordered(entries, ctx, 9000 + ctx.set * 10);
    const burnedIds = new Set((state.choices?.burned ?? []).flatMap(entry => entry.ids ?? []));
    const burnedEntries = new Set((state.choices?.offered ?? [])
        .filter(choice => burnedIds.has(choice.id))
        .map(choice => choice.affordance));
    let chosen;
    if (ctx.set > 0 && burnedEntries.size) {
        const fresh = order.filter(entry => !burnedEntries.has(entry.id));
        chosen = [...fresh, ...order.filter(entry => burnedEntries.has(entry.id))].slice(0, 3);
    } else {
        chosen = order.slice(0, 3);
    }
    const band = finaleBand(state, Boolean(ctx.forced));
    const proposals = chosen.map(entry => proposalFrom({
        id: entry.id,
        skill: finaleSkill(state, entry),
        band,
        risk: entry.risk ?? (ctx.forced ? 'deadly' : 'high'),
        stakes: entry.stakes,
        reward: entry.reward ?? ['progress'],
        kind: 'finale',
        flagOnSuccess: entry.flagOnSuccess,
        text: entry.text,
    }));
    return sealChoices(proposals, state, world, ctx);
}

export const NEXT_CHECK_STATUSES = Object.freeze(Object.keys(STATUSES).filter(id => STATUSES[id].nextCheck));
