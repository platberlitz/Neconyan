import { readBattleBlock } from '../prompts/battle-block.js';
import { hpShare, partyHarm, speedOrder, standing } from '../rules/battle-math.js';
import { clone } from '../rules/canonical.js';
import { battleStats } from '../rules/party.js';
import { publicMemberTrait } from '../rules/persona-sheet-view.js';
import { ACT_HP_FACTOR, BATTLE_STATUSES, BATTLE_TIERS, ENEMY_HARM, FRAMES } from '../rules/tables/battle-v1.js';

/**
 * Browser-facing views of battles, the party and the power sheet. Like the
 * rest of the projection every field is copied from an allow-list: enemy
 * resources, cooldowns, powers and intent patterns, unrevealed weaknesses
 * and the reserve wave stay on the server (spec 14.15). The last round's
 * report is shown as its action lines and MUST SHOW items only.
 */

function text(value, fallback = '') {
    return typeof value === 'string' ? value : fallback;
}

function list(value) {
    return Array.isArray(value) ? value : [];
}

export function publicPower(card) {
    return {
        id: text(card?.id),
        name: text(card?.name),
        description: text(card?.description),
        source: card?.source ?? null,
        kind: card?.kind ?? null,
        skill: card?.skill ?? null,
        band: card?.band ?? null,
        target: card?.target ?? null,
        range: card?.range ?? null,
        cost: Number(card?.cost) || 0,
        cooldown: Number(card?.cooldown) || 0,
        rider: card?.rider ? { status: card.rider.status, rounds: card.rider.rounds ?? null } : null,
        drawback: card?.drawback ? { kind: card.drawback.kind ?? null, note: text(card.drawback.note) } : null,
        points: Number(card?.points) || 0,
        clampNotes: list(card?.clampNotes).map(String),
    };
}

export function publicPowers(powers) {
    if (!powers) {
        return null;
    }
    return {
        cards: list(powers.cards).map(publicPower),
        hash: powers.hash ?? null,
        budget: powers.budget ? clone(powers.budget) : null,
        notes: list(powers.notes).map(String),
        earned: Number(powers.earned) || 0,
    };
}

// Health as the next fight starts it: the act's maximum, and for the Game
// Master in the story the one pool they share with their avatar.
function memberHealth(member, { act, avatar }) {
    const hpMax = Math.max(1, battleStats(member, ACT_HP_FACTOR[act] ?? 1).hpMax);
    const shared = avatar?.alive && member.gm && member.gm === avatar.gmId;
    const hp = shared ? Math.max(0, Math.min(hpMax, Number(avatar.health?.now) || 0)) : hpMax;
    return { hp, hpMax };
}

function linkedPortraitFor(entry, portraits) {
    if (!portraits || !(portraits instanceof Map) || !entry) return null;
    const candidates = [entry.npcId, entry.castId, entry.id].filter(Boolean);
    for (const key of candidates) {
        const url = portraits.get(key);
        if (url) return url;
    }
    return null;
}

function publicMember(member, context) {
    const portraitUrl = linkedPortraitFor(member, context?.invitedCastPortraits);
    return {
        id: member.id,
        name: text(member.name),
        role: member.role ?? null,
        gm: member.gm ?? null,
        ...(member.npcId ? { npcId: member.npcId } : {}),
        ...(member.castId ? { castId: member.castId } : {}),
        ...(portraitUrl ? { portraitUrl } : {}),
        ...memberHealth(member, context),
        injuries: list(member.injuries).map(injury => ({ group: injury.group ?? null })),
        loyalty: Number(member.loyalty) || 0,
        stance: member.stance ?? 'balanced',
        status: member.status ?? null,
        powers: list(member.powers).map(publicPower),
        // With persona sheets on, each member's one light trait (plan 8.6).
        ...(context?.traits && publicMemberTrait(member.role) ? { trait: publicMemberTrait(member.role) } : {}),
    };
}

function publicGone(entry, extra) {
    return {
        id: entry.id,
        name: text(entry.name),
        role: entry.role ?? null,
        act: entry.act ?? null,
        turn: entry.turn ?? null,
        [extra]: text(entry[extra]),
    };
}

export function publicParty(party, { act = 1, avatar = null, invitedCastPortraits = null, traits = false } = {}) {
    const members = party?.members ?? {};
    const pick = ids => list(ids).filter(id => members[id]).map(id => publicMember(members[id], { act, avatar, invitedCastPortraits, traits }));
    return {
        active: pick(party?.active),
        reserve: pick(party?.reserve),
        fallen: list(party?.fallen).map(entry => publicGone(entry, 'cause')),
        parted: list(party?.parted).map(entry => publicGone(entry, 'reason')),
    };
}

function publicStatus(status) {
    return { id: status.id, label: BATTLE_STATUSES[status.id]?.label ?? status.id, rounds: status.rounds ?? null };
}

function actorRank(actor) {
    return actor.kind === 'pc' ? 0 : actor.side === 'party' ? 1 : 2;
}

function publicActor(actor, battle, context = {}) {
    const member = actor.kind === 'member' ? (context?.partyMembers?.[actor.id] ?? null) : null;
    const gm = member?.gm ?? actor.gm ?? null;
    const npcId = member?.npcId ?? actor.npcId ?? null;
    const portraitUrl = linkedPortraitFor({ id: actor.id, npcId, castId: actor.castId ?? member?.castId ?? null }, context?.invitedCastPortraits);
    const view = {
        id: actor.id,
        side: actor.side,
        kind: actor.kind,
        name: text(actor.name),
        role: actor.role ?? null,
        ...(gm ? { gm } : {}),
        ...(npcId ? { npcId } : {}),
        ...(portraitUrl ? { portraitUrl } : {}),
        hp: actor.hp,
        hpMax: actor.hpMax,
        guard: actor.guard,
        guardMax: actor.guardMax,
        position: actor.position ?? null,
        statuses: list(actor.statuses).map(publicStatus),
        downed: !!actor.downed,
        dying: actor.downed?.dying ?? null,
        out: actor.out || null,
    };
    if (actor.side === 'party') {
        view.resource = actor.resource ? { label: text(actor.resource.label), cur: actor.resource.cur, max: actor.resource.max } : null;
        view.cooldowns = { ...(actor.cooldowns ?? {}) };
        view.stance = actor.stance ?? null;
        view.morale = actor.kind === 'member' ? actor.morale ?? null : null;
        view.speed = actor.speed ?? null;
        return view;
    }
    const revealed = new Set(battle.revealed?.[actor.id] ?? []);
    view.weak = list(actor.weak).filter(tag => revealed.has(tag));
    view.resist = list(actor.resist).filter(tag => revealed.has(tag));
    return view;
}

const QUIET_LABELS = {
    heavy: name => `${name} readies a heavy blow.`,
    area: name => `${name} winds up to hit everyone nearby.`,
    guard: name => `${name} braces behind its guard.`,
    buff: name => `${name} steels itself.`,
    debuff: name => `${name} means to leave someone worse off.`,
    summon: name => `${name} calls for help.`,
    special: name => `${name} lines up something nasty.`,
};

function publicIntent(intent, battle) {
    const detail = new Set(BATTLE_TIERS[battle.tierId]?.intentDetail ?? []);
    const enemy = battle.actors?.[intent.enemyId];
    const selfTarget = intent.targetId === intent.enemyId;
    const showTarget = selfTarget || detail.has('target') || (detail.has('single-target') && !intent.area);
    const name = text(enemy?.name, 'An enemy');
    const quiet = QUIET_LABELS[intent.kind] ?? (who => `${who} means to strike.`);
    const view = {
        enemyId: intent.enemyId,
        kind: intent.kind,
        band: detail.has('band') ? intent.band : null,
        area: !!intent.area,
        targetId: showTarget ? intent.targetId ?? null : null,
        label: showTarget ? text(intent.label) : quiet(name),
    };
    if (detail.has('harm')) {
        const base = ENEMY_HARM[intent.band]?.success ?? 0;
        view.harm = base ? Math.max(1, Math.round(base * (BATTLE_TIERS[battle.tierId]?.enemyHarm ?? 1))) : 0;
    }
    return view;
}

function publicCues(battle) {
    const block = readBattleBlock(battle?.lastReport);
    if (!block?.actions?.length) return {};
    const byName = new Map(Object.values(battle.actors ?? {}).map(actor => [actor.name, actor.id]));
    const cues = {};
    for (const action of block.actions) {
        const detail = String(action.detail ?? '').toLowerCase();
        const actorId = byName.get(action.name);
        const targetId = byName.get(action.targetName);
        const outcome = String(action.outcome ?? '').toLowerCase();
        if (/\b(heal|recov|stabilis|mends?|restor|reviv)/.test(detail) || /\b(heal|stabilis|mend|recover)\b/i.test(action.verb || '')) {
            if (targetId || actorId) cues[targetId || actorId] = 'heal';
        } else if (/\b(guard|alibi|footing|brace|deflect|shield)\b/.test(detail) || /\b(defend|guard|brace|deflect)\b/i.test(action.verb || '')) {
            if (actorId) cues[actorId] = 'guard';
        } else if (/\b(harm|hit|damage|down|shatter|rattl|wind|broke|strike)\b/.test(detail) || outcome === 'success' || outcome === 'critical success' || outcome === 'critical_success') {
            if (targetId && targetId !== actorId) cues[targetId] = 'hit';
        }
    }
    return cues;
}

export function publicBattle(battle, context = {}) {
    if (!battle) {
        return null;
    }
    const rawActors = Object.values(battle.actors ?? {});
    const actors = rawActors
        .sort((a, b) => actorRank(a) - actorRank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(actor => publicActor(actor, battle, context));
    const likelyOrder = speedOrder(rawActors.filter(standing)).map(actor => actor.id);
    const chaseLead = battle.frame === 'chase' ? (() => {
        const partyPct = Math.round(hpShare(rawActors.filter(actor => actor.side === 'party')) * 100);
        const foePct = Math.round(hpShare(rawActors.filter(actor => actor.side === 'foe')) * 100);
        return { partyPct, foePct, diffPct: partyPct - foePct };
    })() : null;
    const level = battle.round >= battle.escalationFrom ? battle.round - battle.escalationFrom + 1 : 0;
    return {
        encounterId: battle.encounterId,
        name: text(battle.name),
        frame: battle.frame,
        pool: FRAMES[battle.frame]?.pool ?? null,
        guardLabel: FRAMES[battle.frame]?.guardLabel ?? null,
        round: battle.round,
        maxRounds: battle.maxRounds,
        escalationFrom: battle.escalationFrom,
        escalation: level,
        escalatesNext: !level && battle.round + 1 >= battle.escalationFrom,
        result: typeof battle.result === 'string' ? battle.result : null,
        yieldOffered: !!battle.yieldOffered,
        canEscape: battle.escape !== null,
        likelyOrder,
        chaseLead,
        cues: publicCues(battle),
        objective: battle.objective ? {
            label: text(battle.objective.label),
            text: text(battle.objective.text),
            progress: Number(battle.objective.progress) || 0,
            need: Number(battle.objective.need) || 2,
            done: !!battle.objective.done,
        } : null,
        actors,
        intents: Object.values(battle.intents ?? {})
            .filter(intent => !intent.done)
            .sort((a, b) => (a.enemyId < b.enemyId ? -1 : 1))
            .map(intent => publicIntent(intent, battle)),
        setups: list(battle.setups).map(entry => ({ status: entry.status, by: entry.by, on: entry.on, round: entry.round })),
        narration: text(battle.lastNarration),
        report: publicReport(battle),
    };
}

/**
 * The last round's tally as the battle report shows it: the action lines and
 * the MUST SHOW items of the saved block, without the NEXT line.
 */
export function publicReport(battle) {
    const block = readBattleBlock(battle?.lastReport);
    if (!block) {
        return null;
    }
    const sides = new Map(Object.values(battle.actors ?? {}).map(actor => [actor.name, actor.side]));
    return {
        round: block.round,
        of: block.of,
        actions: block.actions.map(action => ({
            n: action.n,
            name: action.name,
            side: sides.get(action.name) ?? null,
            verb: action.verb,
            targetName: action.targetName,
            roll: action.roll,
            target: action.target,
            outcome: action.outcome,
            detail: action.detail,
            fumble: /(?:^|\. )Fumble\b/.test(action.detail),
        })),
        mustShow: block.mustShow,
    };
}

export function publicBattleSummary(entry) {
    return {
        encounterId: entry.encounterId ?? null,
        name: text(entry.name),
        frame: entry.frame ?? null,
        result: entry.result ?? null,
        rounds: entry.rounds ?? null,
        turn: entry.turn ?? null,
        act: entry.act ?? null,
    };
}

const CARD_FIELDS = ['type', 'style', 'powerId', 'itemKey', 'memberId', 'setup', 'situationalId', 'targetId', 'areaIds', 'harmBand', 'status', 'to', 'noCheck', 'groupId', 'default'];

export function publicCard(card) {
    const view = {};
    for (const field of CARD_FIELDS) {
        if (card[field] !== undefined) {
            view[field] = card[field];
        }
    }
    if (card.harmBand) {
        view.harmRange = [
            partyHarm(card.harmBand, 'partial'),
            partyHarm(card.harmBand, 'success'),
            partyHarm(card.harmBand, 'criticalSuccess'),
        ];
    }
    return view;
}
