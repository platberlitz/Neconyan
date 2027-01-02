// Words a Mewmory failure from the server in the reader's language. The server's text and the saved text stay English.
import { getCurrentLocale, localizeMessage, translate } from '../i18n.js';
import { formatInterfaceCount } from '../localization-format.js';
import { shownError } from '../shown-error.js';

const ROLES = ['Facts and events', 'Pawspective interviews', 'Embeddings', 'Recall selector', 'Recall fallback'];
// models.js puts these sentences behind the first failure.
const NOTES = / (?=The fallback connection also failed\.|All \d+ fallback connections also failed\.|Your fallback connection could not be used: |These fallback connections could not be used: )/;
const SAVE_REASON = /could not save: (.+?) Nothing from these messages was kept\./s;
const SETTING = /^(.+?) (?:must be (?:between|text of at most) |is empty or too long\.$)/;
const PAUSE = /(?<=pausing requests to it for |Mewmory will wait )(\d+) (second|minute)s?/;
// Chats keep the reason an unclear detail was saved with, so older ones still hold the earlier wording.
const REWORDED = new Map([
    ['The cited passage did not establish this detail for the proposed character.', 'The message it read does not clearly say this about that character.'],
    ['A related event may complete this promise. Its outcome still needs review.', 'A later event may have settled this promise. Mewmory is not sure yet.'],
    ['The cited source did not establish the outcome of this promise.', 'The message it read does not clearly say how this promise ended.'],
    ['The update left out a valid decision for this open promise.', 'The last update did not say whether this promise is still open.'],
]);

function sentence(text) {
    text = REWORDED.get(text) ?? text;
    const role = ROLES.find(name => text.startsWith(`${name}: `));
    if (role) return `${translate(role)}: ${sentence(text.slice(role.length + 2))}`;
    let shown = shownError(text);
    if (shown === text) return text;
    const swap = (from, to) => { shown = shown.replaceAll(from, () => to); };
    const reason = text.match(SAVE_REASON)?.[1];
    if (reason) swap(reason, sentence(reason));
    const setting = text.match(SETTING)?.[1];
    if (setting && !ROLES.includes(setting)) swap(setting, translate(setting));
    const pause = text.match(PAUSE);
    if (pause) swap(pause[0], formatInterfaceCount(pause[2] === 'second' ? 'mewmory_pause_seconds' : 'mewmory_pause_minutes', Number(pause[1]), { translate, getCurrentLocale }));
    for (const name of ROLES) if (text.includes(name)) swap(name, translate(name));
    return shown;
}

/** @param {unknown} message A failure as the server sent or saved it. */
export function mewmoryReason(message) {
    // Behind the first sentence stand names of saved connections; they stay as written.
    return String(message ?? '').split(NOTES).map((part, index) => index ? localizeMessage(part) : sentence(part)).join(' ');
}
