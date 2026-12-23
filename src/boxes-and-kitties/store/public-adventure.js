import { quickState } from '../rules/adventure.js';
import { publicCheck } from '../rules/check-record.js';
import { itemKind, itemTargets, itemVerbs } from '../rules/items.js';
import { hintTexts, nextHint } from '../rules/puzzles.js';

// What the browser may see of the adventure rules. Puzzle definitions, their
// conditions, unsolved steps, recipes and topic trees stay on the server.

const text = value => (typeof value === 'string' ? value : '');
const list = value => (Array.isArray(value) ? value : []);

function publicPocketItem(item) {
    return {
        key: text(item?.key),
        name: text(item?.name),
        tags: list(item?.tags).map(String),
    };
}

function publicPrimed(entry) {
    return {
        source: text(entry?.source),
        value: Number.isInteger(entry?.value) ? entry.value : 0,
        group: text(entry?.group) || null,
        edge: entry?.edge === 'edge' || entry?.edge === 'setback' ? entry.edge : null,
        left: Number.isInteger(entry?.left) ? entry.left : 0,
    };
}

/** The price of the next hint before it is paid, or null when no more is offered. */
function publicNextHint(puzzle, tierId) {
    const offer = nextHint(puzzle, tierId);
    if (!offer) return null;
    return { level: offer.level, costs: offer.costs.map(cost => ({ type: text(cost.type), value: Number(cost.value) || 0 })), free: offer.free };
}

/** A lead the hero has found: what it is about, the steps already done and the hints already bought. */
function publicLead(id, puzzle, tierId) {
    const def = puzzle?.def ?? {};
    const steps = list(def.steps);
    return {
        id,
        title: text(def.title),
        goal: text(def.goal),
        solved: puzzle.status === 'solved',
        foundTurn: Number.isInteger(puzzle.foundTurn) ? puzzle.foundTurn : null,
        done: steps.filter(step => puzzle.steps?.[step.id]).map(step => ({ id: text(step.id), text: text(step.reveal) })),
        hints: steps.flatMap((step, index) => {
            const level = puzzle.hints?.[step.id];
            if (!Number.isInteger(level) || level < 0 || puzzle.steps?.[step.id]) return [];
            return [{ step: text(step.id), texts: hintTexts(def, index, level).map(text) }];
        }),
        nextHint: publicNextHint(puzzle, tierId),
    };
}

// What was said so far: the line as offered, the reply and a roll's outcome.
// Topic trees, conditions and what a line leads to stay on the server.
function publicLines(log) {
    return list(log).map(entry => ({
        topic: text(entry?.topic),
        kind: text(entry?.kind),
        label: text(entry?.label),
        ...(text(entry?.typed) ? { typed: text(entry.typed) } : {}),
        ...(text(entry?.spoken) ? { spoken: text(entry.spoken) } : {}),
        reply: text(entry?.reply) || null,
        ...(text(entry?.expression) ? { expression: text(entry.expression) } : {}),
        outcome: text(entry?.outcome) || null,
    }));
}

function personName(world, npc) {
    return text(list(world?.sealed?.cast).find(member => member?.id === npc)?.name) || text(npc);
}

function publicTalk(talk, world) {
    if (!talk || typeof talk !== 'object') return null;
    const replyExpr = text(talk.reply?.expression);
    return {
        npc: text(talk.npc),
        name: text(talk.partner?.name) || personName(world, talk.npc),
        exchange: Number.isInteger(talk.exchange) ? talk.exchange : 0,
        patience: Number.isInteger(talk.patience) ? talk.patience : 0,
        max: Number.isInteger(talk.max) ? talk.max : Number.isInteger(talk.patience) ? talk.patience : 0,
        lines: publicLines(talk.log),
        reply: talk.reply ? { topic: text(talk.reply.topic) || null, text: text(talk.reply.text), ...(replyExpr ? { expression: replyExpr } : {}), source: talk.reply.source === 'model' ? 'model' : 'gist' } : null,
        check: talk.check?.check ? publicCheck(talk.check.check) : null,
    };
}

// A conversation that has just ended, kept until its turn is narrated.
function publicLastTalk(last, world) {
    if (!last || typeof last !== 'object' || !text(last.npc)) return null;
    return {
        npc: text(last.npc),
        name: text(last.partner?.name) || personName(world, last.npc),
        exchanges: Number.isInteger(last.exchanges) ? last.exchanges : 0,
        reason: text(last.reason),
        lines: publicLines(last.log),
    };
}

/** Each carried item's kind and what the hero may do with it now; the server decides, the bag only shows it. */
function publicItems(state, world, targets) {
    const carried = [...list(state.sheet?.inventory), ...list(state.adventure.pockets)];
    return carried.filter(item => text(item?.key)).map(item => ({
        key: item.key,
        kind: itemKind(item),
        verbs: itemVerbs(state, item, { tierId: state.tierId, world, targets }).map(verb => ({ id: verb.id, enabled: verb.enabled, reason: verb.reason || null })),
    }));
}

export function publicAdventure(state, world = null, people = {}) {
    const adventure = state?.adventure;
    if (!adventure || typeof adventure !== 'object') return null;
    const quick = quickState(state, state.tierId);
    const targets = itemTargets(state, world, people);
    return {
        version: text(adventure.version),
        pockets: list(adventure.pockets).map(publicPocketItem),
        items: publicItems(state, world, targets),
        targets: {
            npcs: targets.npcs.map(npc => ({ id: text(npc.id), name: text(npc.name), ...(npc.showOnly ? { showOnly: true } : {}) })),
            objects: targets.objects.map(object => ({ id: text(object.id), name: text(object.name) })),
        },
        quick: { left: quick.left, max: quick.max },
        primed: list(adventure.primed).map(publicPrimed),
        leftBehind: list(adventure.leftBehind).map(item => text(item?.name)).filter(Boolean),
        leads: Object.entries(adventure.puzzles ?? {})
            .filter(([, puzzle]) => puzzle && puzzle.status !== 'hidden')
            .map(([id, puzzle]) => publicLead(id, puzzle, state.tierId)),
        talk: publicTalk(adventure.talk, world),
        ...(publicLastTalk(adventure.lastTalk, world) ? { lastTalk: publicLastTalk(adventure.lastTalk, world) } : {}),
    };
}

/** Item uses recorded on a narrated turn, as the story log shows them. */
export function publicItemActs(acts) {
    return list(acts).map(act => {
        const out = { action: text(act?.action), key: text(act?.key), result: text(act?.result) };
        for (const field of ['withKey', 'npc', 'object', 'made', 'line']) {
            if (text(act?.[field])) out[field] = act[field];
        }
        return out;
    });
}

export function publicTurnTalk(talk) {
    if (!talk || typeof talk !== 'object') return null;
    return { npc: text(talk.npc), exchanges: Number.isInteger(talk.exchanges) ? talk.exchanges : 0, reason: text(talk.reason) };
}
