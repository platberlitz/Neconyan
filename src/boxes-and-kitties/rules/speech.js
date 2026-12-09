import { SPEECH_MAX_CHARS } from './constants.js';
import { PlayError } from './play-error.js';

const MARKUP = /[<>{}[\]`]/;

export function checkSay(say) {
    if (say === undefined || say === null) {
        return { spoken: null, speechGuard: null };
    }
    if (typeof say !== 'string') {
        throw new PlayError(400, 'bad_say', 'Speech must be text.');
    }
    const spoken = say.replace(/\s+/g, ' ').trim();
    if (!spoken) {
        return { spoken: null, speechGuard: null };
    }
    if ([...spoken].length > SPEECH_MAX_CHARS) {
        throw new PlayError(400, 'say_too_long', `Speech is limited to ${SPEECH_MAX_CHARS} characters.`);
    }
    if (MARKUP.test(spoken)) {
        throw new PlayError(400, 'say_markup', 'Speech cannot contain brackets or markup.');
    }
    return { spoken, speechGuard: { status: 'code-only', flags: [] } };
}
