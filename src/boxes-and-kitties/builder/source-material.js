/**
 * What the builder reads of the character card a build was made from. The card
 * is read again each time, never copied into the build, and it is data only.
 */
import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { castGuestIdForAvatar } from '../cast-library.js';
import { StoreError } from '../store/paths.js';
import { NO_OPENING, cardSheet, openingHash, readCardSource, readCardWords } from './card-source.js';

/** Where the card can be now: its own file, or the file that invited person moved to. */
function placesOf(build, people) {
    const { card } = build.setup.source;
    const id = castGuestIdForAvatar(card);
    return [...new Set([card, people.find(person => person.id === id && !person.reason)?.key].filter(Boolean))];
}

/** An edited card is still that card; another character's card under the same file name is not. */
const isSame = (source, { cardHash, name }) => cardHash === source.fingerprint || name === source.name;

function missingError(source) {
    return new StoreError(409, 'source_missing', formatLocaleSlots(uiText('This story is made from the card of ${0}, and that card cannot be read any more. Put it back in your library, or go on without it on the Brief tab.'), source.name));
}

function openingGoneError(source) {
    return new StoreError(409, 'source_opening_gone', formatLocaleSlots(uiText('The opening you chose was changed on the card of ${0}, or taken off it. Choose an opening again on the Brief tab.'), source.name));
}

/** Refuses to start work on an open build whose card, or whose chosen opening, is not there to read. */
export async function assertSourceReadable(build, people, directories) {
    const source = build.setup?.source;
    // A sealed build shows no card and no Brief to mend it on, so it is written from what is left.
    if (!source?.card || build.sealed || !directories) return;
    for (const key of placesOf(build, people)) {
        const words = await readCardWords(directories, key).catch(() => null);
        if (!words || !isSame(source, words)) continue;
        if (source.openingHash && !words.greetings.some(text => openingHash(text) === source.openingHash)) throw openingGoneError(source);
        return;
    }
    throw missingError(source);
}

/** The card as it is now, and why it or its chosen opening is not used. */
export async function readSource(build, people, directories) {
    const source = build.setup.source;
    // A book the player has since taken off the build is not read through the card either.
    const wanted = { embedded: source.embedded, books: source.books.filter(book => build.setup.lore.books.includes(book)) };
    for (const key of placesOf(build, people)) {
        try {
            let error = null;
            const from = await readCardSource(directories, key, { ...wanted, opening: source.opening, hash: source.openingHash })
                .catch(problem => {
                    if (problem?.code !== 'unknown_opening') throw problem;
                    error = openingGoneError(source);
                    return readCardSource(directories, key, { ...wanted, opening: NO_OPENING });
                });
            if (isSame(source, { cardHash: from.fingerprint, name: from.name })) return { from, error };
        } catch {
            // Deleted, unreadable or emptied since.
        }
    }
    return { from: null, error: missingError(source) };
}

/** What the Brief shows of the card: the openings it has now, and what stops it from being read. */
export async function sourceView(build, people, directories) {
    if (!build.setup?.source?.card || build.sealed || !directories) return { state: 'none', message: '', opening: null, openings: [] };
    const { from, error } = await readSource(build, people, directories);
    if (!from) return { state: 'missing', message: error.message, opening: null, openings: [] };
    const sheet = cardSheet(from);
    // An opening for several characters is only offered to a story that already had one.
    const openings = build.setup.source.opening.startsWith('group-') ? [...sheet.openings, ...sheet.groupOpenings] : sheet.openings;
    return { state: error ? 'opening_gone' : 'ready', message: error?.message ?? '', opening: error ? null : from.opening, openings };
}

/** The invited cards of a build made from a card, each read as strictly as that card. `evidence` is everything written on one. */
export function strictCards(cards, directories) {
    return Promise.all(cards.map(async card => {
        try {
            const words = await readCardWords(directories, card.key);
            const join = parts => parts.filter(Boolean).join('\n\n');
            const text = join([words.description, words.personality, words.voice]);
            return {
                ...card,
                text,
                evidence: join([words.description, words.personality, words.voice, words.scenario, ...words.greetings, words.examples]),
                scenario: words.scenario,
                examples: words.examples,
                greetings: words.greetings,
            };
        } catch {
            return card;
        }
    }));
}

/** What the builder reads of that card beside the invited character, whose description it has already. */
export function sourceMaterial(from, role, cards) {
    const chosen = [...from.openings, ...from.groupOpenings].find(item => item.id === from.opening);
    const guests = cards.filter(card => card.key !== from.card);
    return {
        name: from.name,
        cardHash: from.fingerprint,
        description: role === 'world' ? [from.description, from.personality].filter(Boolean).join('\n\n') : '',
        scenario: from.scenario,
        opening: chosen?.text ?? '',
        others: from.openings.filter(item => item !== chosen).map(item => item.text),
        // Nobody is there to talk like that in a story that only uses the card's world.
        examples: cards.some(card => card.key === from.card) ? from.examples : '',
        // Greetings last, so that they are the first to go when there is little room.
        along: [
            ...guests.flatMap(({ name, scenario, examples }) => [
                { name, part: 'scenario', text: scenario },
                { name, part: 'examples', text: examples },
            ]),
            ...guests.flatMap(({ name, greetings = [] }) => greetings.map(text => ({ name, part: 'greeting', text }))),
        ].filter(item => item.text),
    };
}

const WIDE_LETTERS = /[\u0e00-\u0eff\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

/** A careful guess at the tokens in a text: Chinese, Japanese, Korean and Thai letters take about one each. */
function textCost(text) {
    const wide = text.match(WIDE_LETTERS)?.length ?? 0;
    return wide + Math.ceil((text.length - wide) / 4);
}

/**
 * The part of the source card one step carries. What the story starts from always goes in and is counted
 * first; the examples and everything else that is only background share the room that leaves.
 */
export function sourceForBand(source, room) {
    if (!source) return { source: null, dropped: 0 };
    let left = [source.description, source.scenario, source.opening].reduce((rest, text) => rest - textCost(text ?? ''), room);
    let dropped = 0;
    const fits = text => {
        if (!text) return false;
        const cost = textCost(text);
        if (cost > left) {
            dropped += 1;
            return false;
        }
        left -= cost;
        return true;
    };
    const examples = fits(source.examples) ? source.examples : '';
    return { source: { ...source, examples, others: source.others.filter(fits), along: (source.along ?? []).filter(item => fits(item.text)) }, dropped };
}
