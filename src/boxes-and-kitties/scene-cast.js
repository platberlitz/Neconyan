/**
 * Which chosen main characters must take part in a scene, and how often they
 * have. Pure: reads campaign state and the frozen cast, returns plain data.
 *
 * A main is a cast member the player chose as a starter. Every eligible main
 * appears in the opening and contributes to each ordinary turn. One missed
 * turn is allowed; a second miss in a row earns one targeted repair. A main
 * who fell, parted from the party or was never in it is recorded as absent
 * with a reason, never forced into the scene.
 */
import { isMemberId, memberIdFor } from './rules/party.js';

export const ABSENCE_REASONS = Object.freeze(['fallen', 'parted', 'not-in-party']);

function partyIdOf(id) {
    return isMemberId(id) ? id : memberIdFor(id, 'ally');
}

function absenceOf(party, partyId, member) {
    const fallen = party?.fallen?.find(entry => entry.id === partyId);
    if (fallen) return { reason: 'fallen', sinceTurn: fallen.turn ?? null };
    const parted = party?.parted?.find(entry => entry.id === partyId);
    if (parted) return { reason: 'parted', sinceTurn: parted.turn ?? null };
    const inParty = party?.members?.[partyId];
    if (inParty?.alive === false || inParty?.status === 'dead') return { reason: 'fallen', sinceTurn: null };
    const others = Object.values(party?.members ?? {});
    if (others.length && !inParty && !others.some(entry => entry?.name === member.name)) {
        return { reason: 'not-in-party', sinceTurn: null };
    }
    return null;
}

export function resolveSceneCast({ state = null, cast = null } = {}) {
    const required = [];
    const absent = [];
    const due = [];
    const record = state?.castParticipation && typeof state.castParticipation === 'object' ? state.castParticipation : {};
    for (const member of cast?.members ?? []) {
        if (member?.role !== 'starter' || typeof member.id !== 'string' || !member.name) continue;
        const partyId = partyIdOf(member.id);
        const away = absenceOf(state?.party, partyId, member);
        if (away) {
            absent.push({ id: member.id, name: member.name, ...away });
            continue;
        }
        required.push({ id: member.id, name: member.name, partyId });
        if ((record[member.id]?.consecutiveMisses ?? 0) >= 1) due.push(member.id);
    }
    return Object.freeze({ required, absent, due });
}

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function named(text, member) {
    const full = String(member.name ?? '').trim().toLowerCase();
    if (full && text.includes(full)) return true;
    const first = full.split(/\s+/)[0] ?? '';
    return first.length >= 3 && new RegExp(`(^|[^\\p{L}])${escape(first)}([^\\p{L}]|$)`, 'u').test(text);
}

/** Which of `members` the lines show: by speaker id, alias or by name in the prose. */
export function castShown(lines = [], members = [], { aliases = {} } = {}) {
    const seen = [];
    const spoke = [];
    const aside = [];
    const list = Array.isArray(lines) ? lines : [];
    const text = list.map(line => String(line?.text ?? '')).join('\n').toLowerCase();
    for (const member of members) {
        const ids = new Set([member.id, member.partyId].filter(Boolean));
        for (const [alias, id] of Object.entries(aliases ?? {})) if (ids.has(id)) ids.add(alias);
        const own = list.filter(line => line?.speaker && ids.has(line.speaker));
        if (own.some(line => line.tag === 'say')) spoke.push(member.id);
        if (own.some(line => line.tag === 'aside')) aside.push(member.id);
        if (own.length || named(text, member)) seen.push(member.id);
    }
    return { seen, spoke, aside };
}

/** Mains a draft leaves out. On an ordinary turn only mains already one miss down count. */
export function missingMains(lines, sceneCast, { kind = 'turn', aliases = {} } = {}) {
    if (!sceneCast?.required?.length) return [];
    const watch = kind === 'opening' ? sceneCast.required : sceneCast.required.filter(member => sceneCast.due.includes(member.id));
    if (!watch.length) return [];
    const { seen } = castShown(lines, watch, { aliases });
    return watch.filter(member => !seen.includes(member.id));
}

/** The participation record a narrated scene stores beside its lines. */
export function participationFor(sceneCast, lines, { aliases = {} } = {}) {
    if (!sceneCast || (!sceneCast.required.length && !sceneCast.absent.length)) return null;
    const shown = castShown(lines, sceneCast.required, { aliases });
    return {
        required: sceneCast.required.map(member => member.id),
        ...shown,
        absent: sceneCast.absent.map(({ id, reason, sinceTurn }) => ({ id, reason, sinceTurn })),
    };
}

/** Folds one scene's participation into the per-main record. Returns a new object. */
export function nextParticipation(previous, participation, turn) {
    const next = { ...(previous && typeof previous === 'object' ? previous : {}) };
    if (!participation) return next;
    for (const id of participation.required ?? []) {
        const prior = next[id] ?? {};
        const seen = participation.seen?.includes(id);
        next[id] = {
            lastSeenTurn: seen ? turn : prior.lastSeenTurn ?? null,
            lastSpokeTurn: participation.spoke?.includes(id) ? turn : prior.lastSpokeTurn ?? null,
            lastAsideTurn: participation.aside?.includes(id) ? turn : prior.lastAsideTurn ?? null,
            consecutiveMisses: seen ? 0 : (prior.consecutiveMisses ?? 0) + 1,
        };
    }
    for (const entry of participation.absent ?? []) {
        const prior = next[entry.id] ?? {};
        next[entry.id] = {
            lastSeenTurn: prior.lastSeenTurn ?? null,
            lastSpokeTurn: prior.lastSpokeTurn ?? null,
            lastAsideTurn: prior.lastAsideTurn ?? null,
            consecutiveMisses: 0,
            absence: { reason: entry.reason, sinceTurn: entry.sinceTurn ?? prior.absence?.sinceTurn ?? turn },
        };
    }
    return next;
}
