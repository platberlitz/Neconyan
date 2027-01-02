import { beforeEach, expect, jest, test } from '@jest/globals';
import { localizeString } from '../public/scripts/ui-localization.js';

const german = {
    'Facts and events': 'Fakten und Ereignisse',
    'Embeddings': 'Einbettungen',
    'Recall selector': 'Erinnerungsauswahl',
    'Maximum response length, tokens': 'Maximale Antwortlänge, Token',
    'OpenAI-compatible endpoint': 'OpenAI-kompatibler Endpunkt',
    'Prefill': 'Vorgabetext',
    'Knowledge evidence': 'Beleg für das Wissen',
    'The server could not be reached.': 'Der Server war nicht erreichbar.',
    'Request timeout, seconds must be between 1 and 300.': 'Zeitlimit für Anfragen, Sekunden muss zwischen 1 und 300 liegen.',
    '${0} must be between ${1} and ${2}.': '${0} muss zwischen ${1} und ${2} liegen.',
    '${0} is empty or too long.': '${0} ist leer oder zu lang.',
    '${0} must be text of at most ${1} characters.': '${0} darf höchstens ${1} Zeichen lang sein.',
    'The model service for ${0} is busy or rate limited, so Mewmory is pausing requests to it for ${1} instead of retrying straight away.': 'Der Modelldienst für ${0} ist überlastet, deshalb pausiert Mewmory Anfragen dorthin für ${1}, statt es sofort erneut zu versuchen.',
    'The model for ${0} returned error code ${1} (${2}). Mewmory will wait ${3} before sending it another request.': 'Das Modell für ${0} meldete den Fehlercode ${1} (${2}). Mewmory wartet ${3}, bevor es eine weitere Anfrage sendet.',
    'The model for ${0} returned error code ${1}. Check its model connection in Mewmory settings and try again.': 'Das Modell für ${0} meldete den Fehlercode ${1}. Prüfe seine Modellverbindung in den Mewmory-Einstellungen und versuche es erneut.',
    'All ${0} fallback connections also failed.': 'Alle ${0} Ersatzverbindungen sind ebenfalls fehlgeschlagen.',
    'The fallback connection also failed.': 'Die Ersatzverbindung ist ebenfalls fehlgeschlagen.',
    'Your fallback connection could not be used: ${0}.': 'Deine Ersatzverbindung konnte nicht genutzt werden: ${0}.',
    'The ${0} model sent back something Mewmory could not save: ${1} Nothing from these messages was kept. Try again, or choose a different model for ${2} in Mewmory settings.': 'Das Modell für ${0} hat etwas geschickt, das Mewmory nicht speichern konnte: ${1} Aus diesen Nachrichten wurde nichts behalten. Versuche es erneut oder wähle in den Mewmory-Einstellungen ein anderes Modell für ${2}.',
    'The reply assigned an existing memory to a different character.': 'Die Antwort hat eine vorhandene Erinnerung einer anderen Figur zugeordnet.',
    '${0} needs ${1} tokens for this request and reserves ${2} for the reply, but its Mewmory context limit is ${3}. In Mewmory settings, set ${4} > Model context size, tokens to the limit your model service supports, or reduce Maximum messages per memory request.': '${0} braucht ${1} Token für diese Anfrage und reserviert ${2} für die Antwort, aber das Mewmory-Kontextlimit ist ${3}. Setze in den Mewmory-Einstellungen ${4} > Kontextgröße des Modells, Token auf das Limit deines Modelldienstes oder verringere Höchstzahl der Nachrichten pro Erinnerungsanfrage.',
    'scoped.count.mewmory_pause_seconds_other': '${0} Sekunden',
    'scoped.count.mewmory_pause_minutes_other': '${0} Minuten',
};

let locale;
let dictionary;
const translate = (text, key = null) => dictionary[key || text] ?? text;

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => locale,
    localizeMessage: text => localizeString(text, dictionary),
    t: strings => translate(strings.join('')),
    translate,
}));

const { mewmoryReason } = await import('../public/scripts/mewmory/shown-reason.js');

const reasons = [
    ['a busy model with its role and waiting time',
        'The model service for Facts and events is busy or rate limited, so Mewmory is pausing requests to it for 30 seconds instead of retrying straight away.',
        'Der Modelldienst für Fakten und Ereignisse ist überlastet, deshalb pausiert Mewmory Anfragen dorthin für 30 Sekunden, statt es sofort erneut zu versuchen.'],
    ['a failure with its fallbacks, whose connection names stay as written',
        'The model for Facts and events returned error code 429 (Slow down). Mewmory will wait 2 minutes before sending it another request. All 2 fallback connections also failed. Your fallback connection could not be used: Embeddings (gone).',
        'Das Modell für Fakten und Ereignisse meldete den Fehlercode 429 (Slow down). Mewmory wartet 2 Minuten, bevor es eine weitere Anfrage sendet. Alle 2 Ersatzverbindungen sind ebenfalls fehlgeschlagen. Deine Ersatzverbindung konnte nicht genutzt werden: Embeddings (gone).'],
    ['a failure with one failed fallback',
        'The model for Embeddings returned error code 401. Check its model connection in Mewmory settings and try again. The fallback connection also failed.',
        'Das Modell für Einbettungen meldete den Fehlercode 401. Prüfe seine Modellverbindung in den Mewmory-Einstellungen und versuche es erneut. Die Ersatzverbindung ist ebenfalls fehlgeschlagen.'],
    ['a reason inside a frame',
        'The Facts and events model sent back something Mewmory could not save: The reply assigned an existing memory to a different character. Nothing from these messages was kept. Try again, or choose a different model for Facts and events in Mewmory settings.',
        'Das Modell für Fakten und Ereignisse hat etwas geschickt, das Mewmory nicht speichern konnte: Die Antwort hat eine vorhandene Erinnerung einer anderen Figur zugeordnet. Aus diesen Nachrichten wurde nichts behalten. Versuche es erneut oder wähle in den Mewmory-Einstellungen ein anderes Modell für Fakten und Ereignisse.'],
    ['a setting behind its role',
        'Recall selector: Maximum response length, tokens must be between 1 and 64000.',
        'Erinnerungsauswahl: Maximale Antwortlänge, Token muss zwischen 1 und 64000 liegen.'],
    ['an empty setting', 'OpenAI-compatible endpoint is empty or too long.', 'OpenAI-kompatibler Endpunkt ist leer oder zu lang.'],
    ['a long setting', 'Prefill must be text of at most 20,000 characters.', 'Vorgabetext darf höchstens 20,000 Zeichen lang sein.'],
    ['a whole sentence that starts like a setting', 'Request timeout, seconds must be between 1 and 300.', 'Zeitlimit für Anfragen, Sekunden muss zwischen 1 und 300 liegen.'],
    ['a request over the context limit',
        'Facts and events needs 9,000 tokens for this request and reserves 2,000 for the reply, but its Mewmory context limit is 8,192. In Mewmory settings, set Facts and events > Model context size, tokens to the limit your model service supports, or reduce Maximum messages per memory request.',
        'Fakten und Ereignisse braucht 9,000 Token für diese Anfrage und reserviert 2,000 für die Antwort, aber das Mewmory-Kontextlimit ist 8,192. Setze in den Mewmory-Einstellungen Fakten und Ereignisse > Kontextgröße des Modells, Token auf das Limit deines Modelldienstes oder verringere Höchstzahl der Nachrichten pro Erinnerungsanfrage.'],
    ['a sentence without a translation', 'Something nobody planned.', 'Something nobody planned.'],
    ['a browser failure', 'Failed to fetch', 'Der Server war nicht erreichbar.'],
    ['the name of a memory field', 'Knowledge evidence is empty or too long.', 'Beleg für das Wissen ist leer oder zu lang.'],
];

beforeEach(() => {
    locale = 'de-de';
    dictionary = german;
});

test.each(reasons)('%s is worded in the language of the page', (_name, english, expected) => {
    expect(mewmoryReason(english)).toBe(expected);
});

test.each(reasons)('%s stays as it is in English', (_name, english) => {
    locale = 'en';
    dictionary = {};
    expect(mewmoryReason(english)).toBe(english);
});

test.each([
    ['The cited passage did not establish this detail for the proposed character.', 'The message it read does not clearly say this about that character.'],
    ['A related event may complete this promise. Its outcome still needs review.', 'A later event may have settled this promise. Mewmory is not sure yet.'],
    ['The cited source did not establish the outcome of this promise.', 'The message it read does not clearly say how this promise ended.'],
    ['The update left out a valid decision for this open promise.', 'The last update did not say whether this promise is still open.'],
])('a reason saved before the wording changed is shown in the new wording: %s', (saved, shown) => {
    expect(mewmoryReason(saved)).toBe(shown);
    dictionary = { ...german, [shown]: 'Neu' };
    expect(mewmoryReason(saved)).toBe('Neu');
});
