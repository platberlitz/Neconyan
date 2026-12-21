// Reads a batch of events and writes the levelling events that follow from it
// (plan 9.2 and 9.3): each milestone straight after the event it is read
// from, then any level it completes, then a perk a held slot may take. Only
// events decide; no model output is read. A campaign without levels.enabled
// gets its batch back unchanged.

import { rollFor } from './dice.js';
import { OUTCOMES } from './outcome.js';
import { PC_ID } from './battle.js';
import { applyPreview, event } from './preview.js';
import { levelCap, levelGrant, marksNeeded, milestoneCounted, perkGrant } from './levels.js';
import { DISPOSITION_MAX } from './tables/v1.js';
import { DEADLY_BATTLE_SHARE, LEVEL_ACTS, MILESTONE_ORDER, MILESTONES, PACES, WAY_OF_PLAYING_USES } from './tables/levels-v1.js';
import { levelsTerms } from './version.js';

const PASSED = new Set([OUTCOMES.SUCCESS, OUTCOMES.CRITICAL_SUCCESS]);
const LEVEL_EVENTS = new Set(['levels.enabled', 'milestone.reached', 'level.gained', 'perk.earned']);
const FOLLOW_UPS = new Set(['milestone.reached', 'level.gained', 'perk.earned']);
// The only events a milestone or a level is read from.
const SOURCES = new Set(['levels.enabled', 'roll.resolved', 'battle.ended', 'puzzle.advanced', 'effects.applied', 'act.completed']);

/** The levels.enabled data for a new campaign or an opt-in. */
export function levelsEnabledData({ pace = 'standard', startLevel = 1, source = 'begin' } = {}) {
    return {
        ...levelsTerms(),
        source: source === 'opt-in' ? 'opt-in' : 'begin',
        pace: Object.prototype.hasOwnProperty.call(PACES, pace) ? pace : 'standard',
        startLevel: Number.isInteger(startLevel) && startLevel > 1 ? startLevel : 1,
    };
}

function riskOf(state) {
    const current = state.current;
    if (!current) return null;
    if (current.freeAction?.risk) return current.freeAction.risk;
    const choice = (state.choices?.offered ?? []).find(entry => entry.id === current.choiceId);
    return choice?.risk ?? null;
}

function foeActors(battle) {
    return Object.values(battle?.actors ?? {}).filter(actor => actor.side === 'foe');
}

/**
 * The milestones one event reaches, as [{ kind, ref }], read from the state
 * just before it and just after it. Each kind is tied to its own event (9.3).
 */
export function milestonesFrom(before, record, after) {
    const out = [];
    const data = record.data ?? {};
    switch (record.type) {
        case 'roll.resolved': {
            if (typeof data.slot === 'string' && data.slot.startsWith('talk:')) break;
            if (PASSED.has(data.outcome) && riskOf(before) === 'deadly') out.push({ kind: 'deadly-survived', ref: `turn-${record.turn ?? after.turn}` });
            const uses = after.clocks?.extra?.skillsUsed?.[data.skill] ?? 0;
            if (data.skill && uses >= WAY_OF_PLAYING_USES) out.push({ kind: 'way-of-playing', ref: data.skill });
            break;
        }
        case 'battle.ended': {
            if (data.result !== 'victory') break;
            const battle = before.battle;
            const ref = data.encounterId ?? battle?.encounterId ?? `battle-${record.turn ?? after.turn}`;
            const boss = foeActors(battle).some(actor => actor.defence === 'boss' || actor.template === 'boss');
            if ((data.frame ?? battle?.frame) === 'showdown' || boss) out.push({ kind: 'foe-defeated', ref });
            const pc = battle?.actors?.[PC_ID];
            const downed = (data.downs?.[PC_ID] ?? 0) > 0;
            const low = pc && Number.isInteger(pc.hp) && pc.hpMax > 0 && pc.hp <= pc.hpMax * DEADLY_BATTLE_SHARE;
            if (downed || low) out.push({ kind: 'deadly-survived', ref });
            break;
        }
        case 'puzzle.advanced':
            if (data.solved === true && before.adventure?.puzzles?.[data.id]?.status !== 'solved') out.push({ kind: 'mystery-solved', ref: data.id });
            break;
        case 'effects.applied':
            for (const [id, npc] of Object.entries(after.npcs ?? {})) {
                const was = before.npcs?.[id]?.disposition ?? 0;
                if (npc?.alive !== false && npc?.disposition >= DISPOSITION_MAX && was < DISPOSITION_MAX) out.push({ kind: 'someone-saved', ref: id });
            }
            break;
        default:
            break;
    }
    return out.sort((a, b) => MILESTONE_ORDER.indexOf(a.kind) - MILESTONE_ORDER.indexOf(b.kind));
}

/**
 * The batch with its levelling events added. ctx: { tierId, draw(level) }
 * where draw returns the campaign's seeded 1 to 100 die for a perk at that
 * level. Returns { events, state }: state is the batch applied, or null when
 * the campaign has no levelling and the batch comes back as it was.
 */
export function withLevelEvents(state, events, { tierId, draw, at = null }) {
    if (!state?.levels && !events.some(item => item.type === 'levels.enabled')) return { events, state: null };
    const out = [];
    let now = state;
    const push = item => {
        out.push(item);
        now = applyPreview(now, [item], at);
    };
    for (const item of events) {
        const before = now;
        push(item);
        if (!now.levels || LEVEL_EVENTS.has(item.type) && item.type !== 'levels.enabled') continue;
        const turn = Number.isInteger(item.turn) ? item.turn : now.turn;
        if (item.type === 'levels.enabled') {
            for (let level = 2; level <= Math.min(item.data?.startLevel ?? 1, levelCap(now)); level += 1) {
                push(event('level.gained', turn, levelGrant(now, { tierId, reasons: [{ kind: 'start' }] })));
            }
            continue;
        }
        const reasons = [];
        for (const milestone of milestonesFrom(before, item, now)) {
            if (now.levels.level >= levelCap(now) || milestoneCounted(now, milestone.kind, milestone.ref)) continue;
            push(event('milestone.reached', turn, { kind: milestone.kind, marks: MILESTONES[milestone.kind].marks, ref: milestone.ref, turn }));
            reasons.push({ kind: milestone.kind, ref: milestone.ref });
        }
        while (now.levels.level < levelCap(now) && now.levels.marks >= marksNeeded(now.levels.pace)) {
            push(event('level.gained', turn, levelGrant(now, { tierId, reasons: reasons.splice(0) })));
            grantPerk(now, turn, { tierId, draw }, push);
        }
        if (item.type === 'act.completed' && LEVEL_ACTS.includes(item.data?.act) && now.levels.level < levelCap(now)
            && !now.levels.seen.acts.includes(item.data.act)) {
            push(event('level.gained', turn, levelGrant(now, { tierId, reasons: [{ kind: 'act-complete', ref: item.data.act }], atActEnd: true })));
            grantPerk(now, turn, { tierId, draw }, push);
        }
    }
    return { events: out, state: now };
}

function grantPerk(state, turn, { tierId, draw }, push) {
    const levels = state.levels;
    if (!levels || levels.heldPerkSlots < 1 || typeof draw !== 'function') return;
    const data = perkGrant(state, { tierId, roll: draw(levels.level) });
    if (data) push(event('perk.earned', turn, data));
}

/** The seeded die for an earned perk at a level: one 'perk:<level>' slot per level, so a replay draws the same. */
export function perkDraw(seed, campaignId) {
    return level => rollFor(typeof seed === 'function' ? seed() : seed, campaignId, 0, `perk:${level}`);
}

/**
 * A batch about to be committed, with its levelling events added. A batch
 * that already carries them (levelled before narration), or holds no event a
 * milestone is read from, or belongs to a campaign without levelling, comes
 * back as it was. `seed` may be a function, read only when a perk is drawn.
 */
export function levelledBatch(state, events, { campaignId, seed, at = null }) {
    if (!Array.isArray(events) || !events.some(item => SOURCES.has(item.type))) return events;
    if (!state?.levels && !events.some(item => item.type === 'levels.enabled')) return events;
    if (events.some(item => FOLLOW_UPS.has(item.type))) return events;
    return withLevelEvents(state, events, { tierId: state.tierId, draw: perkDraw(seed, campaignId), at }).events;
}
