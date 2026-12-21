import { checkSpeech } from '../../../public/scripts/boxes-and-kitties/shared/speech.js';
import { PlayError } from './play-error.js';

const GUARD_STATUSES = new Set(['checked', 'flagged', 'unchecked']);

/** A J13 verdict for exactly this cleaned line, or null. */
function verdictFor(spoken, verdict) {
    if (!verdict || verdict.spoken !== spoken || !GUARD_STATUSES.has(verdict.status)) return null;
    return { status: verdict.status, flags: Array.isArray(verdict.flags) ? [...verdict.flags] : [] };
}

// The same pure format guard the browser runs. A line that passes it is
// 'code-only' unless the decision guard (J13) answered for this very line.
// J13 only labels the line; it never refuses it and never reaches a roll.
export function checkSay(say, verdict = null) {
    if (say === undefined || say === null) {
        return { spoken: null, speechGuard: null };
    }
    if (typeof say !== 'string') {
        throw new PlayError(400, 'bad_say', 'Speech must be text.');
    }
    const result = checkSpeech(say);
    if (!result.ok) {
        throw new PlayError(400, result.code, result.reason, { reason: result.reason, stop: result.stop });
    }
    if (!result.spoken) {
        return { spoken: null, speechGuard: null };
    }
    return { spoken: result.spoken, speechGuard: verdictFor(result.spoken, verdict) ?? { status: 'code-only', flags: [] } };
}
