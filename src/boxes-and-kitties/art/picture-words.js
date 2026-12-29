// Image models paint the words they are given, so a finished picture prompt
// never carries a place name, scene title or story title, and always carries
// the rule against lettering. The player's own cues are never changed here.

export const LETTERING_LINE = 'Paint no lettering of any kind: no signs with readable text, no titles, no captions, no writing, no speech bubbles and no watermarks.';
export const LETTERING_NEGATIVE = 'text, lettering, readable signs, title, caption, writing, watermark, signature, logo, speech bubble';

const PLACE_NOUNS = new Set(`abbey academy airport alley apartment arcade archive arena attic bakery balcony bar barn barracks bathhouse bay beach bedroom
bridge cabin cafe camp canal canteen castle cathedral cave cavern caves cellar cemetery chamber chapel church city classroom cliff cliffs clinic coast
corridor cottage court courthouse courtyard cove crossroads crypt deck den desert dock docks dojo dormitory factory farm ferry field fields forest forge
fort fortress garage garden gardens gate glade graveyard greenhouse grove hall hallway hangar harbour harbor hill hills hospital hotel house hut inn
island jetty jungle keep kitchen laboratory lagoon lake lane library lighthouse lobby lodge manor mansion market marsh meadow mill mine mines monastery
mountain museum observatory office orchard outpost palace park pass path pavilion pier plaza pond port prison pub quarry quay restaurant ridge river road
roof rooftop room ruin ruins school shed ship shop shore shrine square stable stables stage station stairwell steps street studio swamp tavern teahouse
temple terrace theatre theater tomb tower town track train tunnel tunnels vault valley village vineyard warehouse waterfall well wharf woods workshop yard`.split(/\s+/));

const PLACE_TAGS = new Set(['outdoors', 'indoors', 'light']);
const TAG_WORDS = Object.freeze({ outdoors: 'outdoors', indoors: 'indoors', light: 'lamplight', water: 'by the water', caves: 'cave' });
// A location label can also describe an ordinary feature, such as a low harbour wall.
const PLACE_PHRASES = new Set(['tram stop', 'first tram stop', 'last tram stop', 'harbour wall', 'harbor wall']);

const flat = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const bareName = value => flat(value).replace(/^(?:the|an?)\s+/i, '');
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, '[\'’]').replace(/[\s_-]+/g, '[\\s_-]+');
const namePattern = core => `(?<![\\p{L}\\p{N}])((?:the|an?)\\s+)?(${escaped(core)})(?![\\p{L}\\p{N}])`;
const article = noun => (/^[aeiou]/.test(noun) ? 'an' : 'a');

/** The plain kind of place a name stands for: 'The Lamplit Tally Hall' is a hall. */
export function placeNoun(name, tags = []) {
    const words = flat(name).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    return words.findLast(word => PLACE_NOUNS.has(word))
        || (Array.isArray(tags) ? tags : []).find(tag => PLACE_NOUNS.has(tag))
        || 'place';
}

/** What can be seen of a place from its record, without its name: 'a hall, indoors'. */
export function visiblePlace(name, tags = []) {
    const noun = placeNoun(name, tags);
    const seen = (Array.isArray(tags) ? tags : [])
        .filter(tag => tag !== noun && (PLACE_TAGS.has(tag) || PLACE_NOUNS.has(tag) || TAG_WORDS[tag]))
        .map(tag => TAG_WORDS[tag] ?? tag);
    return [`${article(noun)} ${noun}`, ...new Set(seen)].slice(0, 4).join(', ');
}

/**
 * Replaces names while keeping ordinary lower-case words supported by the description.
 * @param {string} text
 * @param {{places?: Array<{name: string, tags?: string[]}>, titles?: string[]}} names
 * @param {string} source Descriptive text, excluding title fields.
 */
export function withoutTitles(text, { places = [], titles = [] } = {}, source = '') {
    const rules = [];
    for (const title of titles) rules.push({ core: bareName(title), to: 'this scene', place: false });
    for (const place of places) rules.push({ core: bareName(place?.name), to: placeNoun(place?.name, place?.tags), place: true });
    let result = String(text ?? '');
    for (const rule of rules.filter(entry => entry.core.length > 1).sort((a, b) => b.core.length - a.core.length)) {
        const single = !/[\s_-]/.test(rule.core);
        const lower = rule.core.toLowerCase();
        const generic = rule.place && single && PLACE_NOUNS.has(lower);
        const genericPhrase = rule.place && PLACE_PHRASES.has(lower);
        const ordinary = !rule.place && single && new RegExp(namePattern(lower), 'u').test(source);
        const pattern = new RegExp(namePattern(rule.core), 'giu');
        result = result.replace(pattern, (match, lead, word) => {
            const asName = word === rule.core || word === word.toUpperCase();
            if (generic) return asName ? `${lead ?? ''}${word.toLowerCase()}` : match;
            if (genericPhrase && flat(word) === lower) return match;
            if (ordinary && word === lower) return match;
            return rule.place ? `the ${rule.to}` : rule.to;
        });
    }
    return result;
}

const QUOTED = '["“”]([^"“”]{1,200})["“”]';
const LETTERED = new RegExp(`[,;]?\\s*\\b(?:(?:that|which)\\s+)?(?:reads?|reading|says?|saying|label(?:l)?ed|titled|captioned|entitled|inscribed|lettered|marked|spelling(?:\\s+out)?|with\\s+the\\s+(?:words?|text|title|caption|name|letters))\\s*:?\\s*(?:${QUOTED}|(?<!\\p{L})['‘]([^'‘’]{1,120})['’](?!\\p{L}))`, 'giu');
const UNQUOTED_LETTERING = /(\b(?:sign(?:board)?|banner|plaque|poster|billboard|label|caption|notice|inscription|lettering|text|words))\s+(?:(?:that|which)\s+)?(?:reads?|reading|says?|saying|labeled|labelled|titled|inscribed|spelling)\s*:?\s+[^,;.!?\n]+/giu;

/** Takes 'a sign reading "Open"' back to 'a sign', and drops quote marks that invite painted words. */
export function withoutLettering(text) {
    return flat(String(text ?? '').replace(LETTERED, '').replace(UNQUOTED_LETTERING, '$1').replace(/["“”]/g, ''));
}

export function visiblePictureWords(text, names, source = text) {
    const visible = withoutLettering(text);
    return withoutTitles(visible, names, source === text ? visible : withoutLettering(source));
}

/** A story sentence without the words spoken in it, which a picture cannot show. */
export function withoutSpeech(text) {
    const source = flat(text);
    const silent = flat(source.replace(new RegExp(QUOTED, 'gu'), ' ')).replace(/\s+([,.;:!?])/g, '$1');
    return (silent.match(/\p{L}+/gu) ?? []).length >= 4 ? silent : source.replace(/["“”]/g, '');
}
