import { checkSpeech } from '../../../public/scripts/boxes-and-kitties/shared/speech.js';
import { PlayError } from './play-error.js';

// The same pure format guard the browser runs. The decision guard (J13) arrives
// in M3.3; until then every line that passes the format guard is 'code-only'.
export function checkSay(say) {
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
    return { spoken: result.spoken, speechGuard: { status: 'code-only', flags: [] } };
}
