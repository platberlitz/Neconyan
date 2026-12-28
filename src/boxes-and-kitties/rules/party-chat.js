import { hasLeft } from './bonds.js';
import { FREE_ACTION_MAX_CHARS } from './constants.js';
import { castMember, localWillTalk, startPatience } from './dialogue.js';
import { evaluateCondition } from './endings.js';
import { currentScene, sceneNeedsEvidence } from './kamige.js';
import { PlayError } from './play-error.js';
import { event } from './preview.js';
import { memberDisposition, travellingStarters } from './talk-targets.js';
import { knownPeople } from './testimony.js';

export const PARTY_CHAT_PROMPTS = Object.freeze({
    wellbeing: { player: 'How are you?', answer: 'I’m here with you.' },
    place: { player: 'What do you make of this place?', answer: 'This is where we are for now.' },
});
const ACKNOWLEDGEMENT = 'I hear you.';
const PLAYABLE_SCENES = new Set(['story', 'free-time', 'route-lock']);

/** Heart and return lines finish in the turn's narration before choices are offered again. */
export function partyChatScene(state, world) {
    if (!state.kamige || !state.adventure || state.status !== 'active' || state.parked
        || state.phase !== 'awaiting-choice' || state.mode !== 'exploration' || state.pending
        || state.advance || state.battle || state.trade?.held?.length || state.adventure.talk
        || state.choices?.finale || state.choices?.deduction || state.kamige.testimony
        || !state.choices?.offered?.length) return null;
    const scene = currentScene(state, world);
    return PLAYABLE_SCENES.has(scene?.kind) && !sceneNeedsEvidence(state, world, scene) ? scene : null;
}

const visitOf = (state, scene) => `${state.kamige.scene.index}:${scene.id}`;
export const partyChatLog = state => state.kamige?.partyChat ?? [];

function rosterFor(state, world, cast) {
    const known = new Set([...(state.met ?? []), ...knownPeople(state, world).map(person => person.id)]);
    return travellingStarters(state, cast).filter(({ card, member }) => {
        const record = state.npcs?.[card.id];
        if (!record) return true;
        const local = castMember(world, card.id);
        // The exact link has already been resolved. An alias on the public party sheet
        // does not introduce that same person's concealed story identity.
        const travellingOpenly = local?.name === card.name && member.name === card.name.slice(0, 40);
        return localWillTalk(record) && !hasLeft(state.kamige, card.id)
            && (!local?.when || evaluateCondition(local.when, state))
            && (known.has(card.id) || travellingOpenly);
    });
}

function forVisit(state, visit, person) {
    return partyChatLog(state).filter(entry => entry.visit === visit && entry.person === person);
}

function allowance(state, person, member, exchanges) {
    const latest = exchanges.at(-1);
    if (latest) return latest.patience;
    const max = startPatience(state, person, null, memberDisposition(member));
    return { now: max, max };
}

export function partyChatExchange(entry, { available, writing }) {
    const unsettled = entry.status === 'pending' || entry.status === 'failed';
    const status = !unsettled ? entry.status : !available ? 'kept' : writing ? 'pending' : 'failed';
    const { visit, person, name, number, player, spoken, prompt, reply, reason, expression } = entry;
    return { visit, person, name, number, player, spoken, prompt, reply: status === 'pending' ? null : reply, reason, expression, status };
}

export function publicPartyChat(state, world, { cast, telling, writing = () => false } = {}) {
    const scene = partyChatScene(state, world);
    const visit = scene ? visitOf(state, scene) : null;
    const roster = scene ? rosterFor(state, world, cast).map(({ card, member, reserve, position }) => ({
        id: card.id,
        member: member.id,
        name: card.name,
        reserve,
        position,
        patience: allowance(state, card.id, member, forVisit(state, visit, card.id)),
    })) : [];
    const eligible = new Set(roster.map(person => person.id));
    const log = partyChatLog(state).map(entry => partyChatExchange(entry, {
        available: entry.telling === telling && entry.visit === visit && entry.turn === state.turn && eligible.has(entry.person),
        writing: writing(entry),
    }));
    return { visit, roster, log };
}

export function partyChatTarget(state, game, input) {
    const scene = partyChatScene(state, game.world);
    if (!scene || input.visit !== visitOf(state, scene)) throw new PlayError(409, 'party_chat_closed', 'My party is unavailable here.');
    const person = rosterFor(state, game.world, game.cast).find(({ card }) => card.id === input.person);
    if (!person) throw new PlayError(409, 'party_chat_closed', 'This person is unavailable here.');
    return { scene, person, exchanges: forVisit(state, input.visit, input.person) };
}

/** Prepare only a transcript event. Nothing from ordinary Talk or a story turn runs. */
export function preparePartyChat(state, game, input) {
    const duplicate = partyChatLog(state).find(entry => entry.requestId === input.requestId);
    if (duplicate) {
        if (duplicate.person !== input.person || duplicate.visit !== input.visit
            || (duplicate.prompt ?? null) !== (input.prompt ?? null) || (!input.prompt && duplicate.player !== input.text)) {
            throw new PlayError(409, 'party_chat_request', 'This message identifier was already used.');
        }
        return { duplicate };
    }
    if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
    const target = partyChatTarget(state, game, input);
    const current = target.exchanges.at(-1);
    if (current?.telling === game.campaignId && current.turn === state.turn && ['pending', 'failed'].includes(current.status)) {
        throw new PlayError(409, 'party_chat_pending', 'Finish the previous reply first.');
    }
    const patience = allowance(state, input.person, target.person.member, target.exchanges);
    if (patience.now <= 0) throw new PlayError(409, 'party_chat_patience', 'This person has no patience left for this visit.');
    const prompted = Object.hasOwn(PARTY_CHAT_PROMPTS, input.prompt);
    const prompt = prompted ? PARTY_CHAT_PROMPTS[input.prompt] : null;
    const player = prompt?.player ?? input.text;
    if ((input.prompt != null && !prompted) || typeof player !== 'string' || !player.trim() || player.length > FREE_ACTION_MAX_CHARS
        || (prompt && input.text != null)) throw new PlayError(400, 'party_chat_line', 'Choose a prompt or enter a line of up to 2,000 characters.');
    return {
        ...target,
        entry: {
            telling: game.campaignId,
            seq: input.seq,
            turn: state.turn,
            visit: input.visit,
            person: input.person,
            name: target.person.card.name,
            number: target.exchanges.length + 1,
            requestId: input.requestId,
            prompt: prompted ? input.prompt : null,
            player,
            fallback: prompt?.answer ?? ACKNOWLEDGEMENT,
            patience: { ...patience, now: patience.now - 1 },
        },
    };
}

export function partyChatEvent(state, entry, { status = 'quick', reason = null } = {}) {
    return event('party-chat.sent', state.turn, { ...entry, reply: entry.fallback, status, reason, attempt: 1 });
}

export function partyChatUpdate(state, entry, patch) {
    const { telling, visit, person, number } = entry;
    return event('party-chat.updated', state.turn, { telling, visit, person, number, patch });
}
