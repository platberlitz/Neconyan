import { reduceAll } from '../store/reducer.js';
import { EVENT_SCHEMA } from '../store/event-types.js';

/**
 * Applies events to a copy of the state without hashing, for previews and simulations.
 * The store replays the same events from the hash-chained log, so both paths agree.
 */
export function applyPreview(state, events, at = null) {
    return reduceAll(events.map(item => ({
        schema: EVENT_SCHEMA,
        seq: state.seq,
        turn: Number.isInteger(item.turn) ? item.turn : 0,
        type: item.type,
        at,
        data: item.data ?? {},
        prev: state.headHash,
        hash: state.headHash,
    })), state);
}

export function event(type, turn, data) {
    return { type, turn, data };
}
