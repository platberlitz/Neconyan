import { noteSceneDone } from './kamige-reducer.js';
import { clone } from '../rules/canonical.js';
import { emptyAdventure, touchQuick } from '../rules/adventure.js';
import { HINT_LEVELS } from '../rules/tables/adventure-v1.js';

// Reducer handlers for the adventure rules events. Every one is a no-op on a
// campaign that never turned the rules on.

const list = value => (Array.isArray(value) ? value : []);
const text = value => (typeof value === 'string' ? value : null);

function act(state, data) {
    const out = { turn: Number.isInteger(data.turn) ? data.turn : state.turn, action: String(data.action ?? ''), key: String(data.key ?? ''), result: String(data.result ?? '') };
    for (const field of ['withKey', 'npc', 'object', 'made', 'line']) {
        if (text(data[field])) out[field] = data[field];
    }
    return out;
}

/** Primed bonuses a rolled check used up: one check each, one Edge or Setback, and a ward that held. */
export function spendPrimed(state, check, ward = null) {
    const adventure = state.adventure;
    if (!adventure) return;
    let wardSpent = false;
    for (const entry of adventure.primed) {
        if (entry.ward && !wardSpent && text(ward) && entry.source === ward) {
            entry.left -= 1;
            wardSpent = true;
        }
    }
    if (check && typeof check === 'object') spendCheck(adventure, check);
    adventure.primed = adventure.primed.filter(entry => entry.left > 0);
}

const held = entry => Number.isInteger(entry?.left) && entry.left > 0;

function spendCheck(adventure, check) {
    const sources = new Set(list(check.modifiers).map(mod => mod?.source).filter(source => typeof source === 'string' && source.startsWith('primed:')));
    // An Edge and a Setback held together cancel on a one-die check: one of each is spent.
    const cancel = !check.edge
        && adventure.primed.some(entry => held(entry) && entry.edge === 'edge')
        && adventure.primed.some(entry => held(entry) && entry.edge === 'setback');
    const cancelled = new Set();
    let edgeSpent = false;
    for (const entry of adventure.primed) {
        if (entry.ward) continue;
        if (entry.edge) {
            if (cancel) {
                if (held(entry) && !cancelled.has(entry.edge)) {
                    entry.left -= 1;
                    cancelled.add(entry.edge);
                }
            } else if (!edgeSpent && check.edge === entry.edge) {
                entry.left -= 1;
                edgeSpent = true;
            }
        } else if (sources.has(`primed:${entry.source}`)) {
            entry.left -= 1;
            sources.delete(`primed:${entry.source}`);
        }
    }
}

/**
 * A roll on a conversation line (slot talk:<n>). It spends what a check
 * spends, but it is not the turn's own roll: one conversation is one turn, so
 * the turn counter moved when the talk began and the turn's roll stays empty.
 */
export function talkRolled(state, data) {
    if (state.adventure) spendPrimed(state, data.check, data.ward);
    if (data.outcome === 'CRITICAL SUCCESS') state.counters.criticalSuccesses += 1;
    if (data.outcome === 'CRITICAL FAILURE') state.counters.criticalFailures += 1;
    const talk = state.adventure?.talk;
    if (talk) {
        talk.check = {
            slot: String(data.slot),
            roll: data.roll,
            target: data.target,
            outcome: data.outcome,
            skill: data.skill ?? null,
            ...(data.check && typeof data.check === 'object' ? { check: clone(data.check) } : {}),
        };
        const last = talk.log?.[talk.log.length - 1];
        if (last) last.outcome = String(data.outcome ?? '');
    }
    return state;
}

/** The item uses and the conversation of a turn, moved onto its narrated record. */
export function closeAdventureTurn(state) {
    const adventure = state.adventure;
    if (!adventure) return {};
    const extra = {};
    if (adventure.acts?.length) extra.itemActs = clone(adventure.acts);
    if (adventure.lastTalk) extra.talk = clone(adventure.lastTalk);
    adventure.acts = [];
    adventure.lastTalk = null;
    return extra;
}

export const ADVENTURE_HANDLERS = {
    'adventure.enabled'(state, data) {
        if (!state.adventure) {
            state.adventure = emptyAdventure({ version: String(data.version ?? ''), hash: String(data.hash ?? '') });
            state.adventure.source = data.source === 'opt-in' ? 'opt-in' : 'begin';
            state.adventure.enabledTurn = state.turn;
            state.adventure.requestId = text(data.requestId);
        }
        return state;
    },
    'item.acted'(state, data) {
        const adventure = state.adventure;
        if (!adventure) return state;
        const quick = touchQuick(state);
        if (data.quick === true) quick.used += 1;
        if (data.wrong === true) quick.wrong += 1;
        for (const entry of list(data.prime)) {
            if (entry && typeof entry === 'object' && Number.isInteger(entry.left) && entry.left > 0) adventure.primed.push(clone(entry));
        }
        if (text(data.retrieve)) adventure.leftBehind = adventure.leftBehind.filter(item => item.key !== data.retrieve);
        if (text(data.once)) (adventure.once ??= {})[data.once] = state.act;
        if (text(data.requestId)) adventure.requests = [...list(adventure.requests), data.requestId].slice(-16);
        if (data.battle && typeof data.battle === 'object' && state.mode === 'battle' && state.battle) state.battle = clone(data.battle);
        adventure.counters.item += 1;
        (adventure.acts ??= []).push(act(state, data));
        return state;
    },
    'choices.resealed'(state, data) {
        // Swaps the numbers on the same cards. Never a new deal, so no reroll comes back.
        if (data.turn !== state.turn || data.set !== state.choices?.set) return state;
        // A Battle round's cards are sealed again only within that round.
        if (data.round !== undefined && data.round !== state.battle?.round) return state;
        const fresh = new Map(list(data.choices).map(choice => [choice?.id, choice]));
        for (const card of list(state.choices?.offered)) {
            const next = fresh.get(card.id);
            if (!next) continue;
            for (const field of ['target', 'chance', 'modifiers', 'sealed']) {
                if (next[field] !== undefined) card[field] = clone(next[field]);
            }
            if (next.edge === null) delete card.edge;
            else if (text(next.edge)) card.edge = next.edge;
        }
        if (data.encounter === null) delete state.choices.encounter;
        // The lead cards are made again whole: a lead the use just moved on drops its cards.
        if (Array.isArray(data.leads)) {
            if (data.leads.length) state.choices.leads = clone(data.leads);
            else delete state.choices.leads;
            for (const card of data.leads) if (card?.id) fresh.set(card.id, card);
        }
        const last = state.turnSets?.[state.turnSets.length - 1];
        for (const card of list(last?.choices)) {
            const next = fresh.get(card.id);
            if (Number.isInteger(next?.target)) card.target = next.target;
        }
        return state;
    },
    'puzzle.authored'(state, data) {
        const adventure = state.adventure;
        const id = text(data.puzzle?.id);
        if (!adventure || !id || adventure.puzzles[id]) return state;
        adventure.puzzles[id] = { def: clone(data.puzzle), steps: {}, hints: {}, status: 'hidden', foundTurn: null };
        adventure.counters.puzzle += 1;
        return state;
    },
    'puzzle.found'(state, data) {
        const puzzle = state.adventure?.puzzles?.[data.id];
        if (puzzle && puzzle.status === 'hidden') {
            puzzle.status = 'open';
            puzzle.foundTurn = data.turn ?? state.turn;
        }
        return state;
    },
    'puzzle.advanced'(state, data) {
        const puzzle = state.adventure?.puzzles?.[data.id];
        if (!puzzle || !text(data.step)) return state;
        if (puzzle.status === 'hidden') {
            puzzle.status = 'open';
            puzzle.foundTurn = data.turn ?? state.turn;
        }
        puzzle.steps[data.step] = { turn: data.turn ?? state.turn, by: String(data.by ?? '') };
        if (data.solved === true) {
            puzzle.status = 'solved';
            puzzle.solvedTurn = data.turn ?? state.turn;
        }
        return state;
    },
    'puzzle.hinted'(state, data) {
        const adventure = state.adventure;
        const puzzle = adventure?.puzzles?.[data.id];
        const level = HINT_LEVELS.indexOf(data.level);
        if (!puzzle || !text(data.step) || level === -1) return state;
        puzzle.hints[data.step] = Math.max(puzzle.hints[data.step] ?? -1, level);
        if (data.auto === true) adventure.autoNudgeTurn = Number.isInteger(data.turn) ? data.turn : state.turn;
        if (text(data.requestId)) adventure.requests = [...list(adventure.requests), data.requestId].slice(-16);
        return state;
    },
    'puzzle.setback'(state, data) {
        // A failed skill route past a lock: the next check rolls two dice and keeps the higher.
        const adventure = state.adventure;
        if (!adventure || !text(data.id)) return state;
        const source = `puzzle:${data.id}`;
        if (!adventure.primed.some(entry => entry.source === source && entry.edge === 'setback' && held(entry))) {
            adventure.primed.push({ source, edge: 'setback', left: 1 });
        }
        return state;
    },
    'dialogue.started'(state, data) {
        const adventure = state.adventure;
        if (!adventure || !text(data.npc)) return state;
        if (state.choices) {
            delete state.choices.live;
            delete state.choices.liveTopics;
        }
        adventure.talk = {
            npc: data.npc,
            ...(data.partner ? { partner: clone(data.partner) } : {}),
            turn: data.turn ?? state.turn,
            exchange: 0,
            patience: Number.isInteger(data.patience) ? data.patience : 3,
            max: Number.isInteger(data.patience) ? data.patience : 3,
            open: list(data.open).filter(text),
            spent: [],
            reply: null,
            fromMode: state.mode === 'dialogue' ? 'exploration' : state.mode ?? 'exploration',
        };
        adventure.counters.talk += 1;
        // A kamige's people mind being left alone for a whole chapter.
        if (state.kamige && Object.hasOwn(state.kamige.bonds, data.npc)) state.kamige.bonds[data.npc].spoken = state.act;
        state.mode = 'dialogue';
        return state;
    },
    'dialogue.line'(state, data) {
        const talk = state.adventure?.talk;
        if (!talk || !text(data.topic)) return state;
        talk.exchange += 1;
        talk.patience = Math.max(0, talk.patience - (Number.isInteger(data.cost) ? data.cost : 0));
        talk.spent.push(data.topic);
        talk.open = talk.open.filter(id => id !== data.topic && !list(data.closes).includes(id));
        for (const id of list(data.opens).filter(text)) if (!talk.open.includes(id)) talk.open.push(id);
        if (data.once === true) {
            const topics = (state.adventure.topics[talk.npc] ??= { spent: [] });
            if (!topics.spent.includes(data.topic)) topics.spent.push(data.topic);
        }
        talk.reply = null;
        talk.check = null;
        talk.lastChoiceId = text(data.choiceId);
        talk.lastTyped = text(data.typed);
        talk.log = [...list(talk.log), {
            topic: data.topic,
            kind: String(data.kind ?? ''),
            label: String(data.label ?? ''),
            cost: Number.isInteger(data.cost) ? data.cost : 0,
            reply: null,
            outcome: null,
            ...(text(data.typed) ? { typed: String(data.typed) } : {}),
            ...(text(data.spoken) ? { spoken: String(data.spoken) } : {}),
        }];
        return state;
    },
    'dialogue.replied'(state, data) {
        const talk = state.adventure?.talk;
        const closed = state.adventure?.lastTalk;
        const expression = text(data.expression) || null;
        const spoken = text(data.spoken) || null;
        if (text(data.npc) && data.npc !== (talk ?? closed)?.npc) return state;
        if (!talk) {
            // A written reply to the line that ended the talk lands on the talk just closed.
            const entry = closed?.log?.at(-1);
            if (entry && Number.isInteger(data.exchange) && data.exchange === closed.exchanges && entry.topic === data.topic) {
                entry.reply = String(data.text ?? '');
                if (expression) entry.expression = expression;
                if (spoken) entry.spoken = spoken;
            }
            return state;
        }
        // A reply for an exchange that has already moved on is kept off the table.
        if (Number.isInteger(data.exchange) && data.exchange !== talk.exchange) return state;
        talk.reply = {
            topic: text(data.topic),
            text: String(data.text ?? ''),
            source: data.source === 'model' ? 'model' : 'gist',
            ...(expression ? { expression } : {}),
            ...(spoken ? { spoken } : {}),
        };
        const last = talk.log?.[talk.log.length - 1];
        if (last && last.topic === data.topic) {
            last.reply = talk.reply.text;
            if (expression) last.expression = expression;
            if (spoken) last.spoken = spoken;
        }
        return state;
    },
    'dialogue.ended'(state, data) {
        const adventure = state.adventure;
        const talk = adventure?.talk;
        if (!talk) return state;
        adventure.lastTalk = {
            npc: talk.npc,
            ...(talk.partner ? { partner: talk.partner } : {}),
            exchanges: talk.exchange,
            reason: String(data.reason ?? 'left'),
            lastChoiceId: text(data.choiceId) ?? talk.lastChoiceId ?? null,
            lastTyped: talk.lastTyped ?? null,
            log: clone(list(talk.log)),
            ...(data.summary ? { summary: [...data.summary] } : {}),
            ...(data.answered === true ? { answered: true } : {}),
        };
        if (data.cut) noteSceneDone(state, data.cut, true);
        state.mode = talk.fromMode ?? 'exploration';
        adventure.talk = null;
        // The conversation was the turn: it is narrated now, as a battle's close is.
        if (state.status === 'active') {
            state.phase = 'narrating';
            state.pending = { kind: 'turn', jobId: null, failures: 0, attempt: 1 };
        }
        return state;
    },
};
