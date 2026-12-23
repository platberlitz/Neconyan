import { StoryStudioError } from './errors.js';

/** UTF-8 sizes of a story's cast. The browser holds the same numbers in Neconyan-Story-Mode/src/cast-model.js. */
export const CAST_LIMITS = Object.freeze({
    people: 60,
    castBytes: 256 * 1024,
    fieldBytes: 4 * 1024,
    nameBytes: 256,
    aliasBytes: 128,
});

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const bytes = value => typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;
const castOf = header => {
    const story = header?.chat_metadata?.story_mode;
    return isPlainObject(story) && isPlainObject(story.cast) ? story.cast : null;
};

function problemWith(cast, json) {
    if (Buffer.byteLength(json, 'utf8') > CAST_LIMITS.castBytes) return 'This story\'s cast is full. Shorten someone or remove a person, then save again.';
    const people = Array.isArray(cast.people) ? cast.people : [];
    if (people.length > CAST_LIMITS.people) return `A story can hold ${CAST_LIMITS.people} people. Remove someone first.`;
    for (const person of people) {
        if (!isPlainObject(person)) continue;
        for (const [key, value] of Object.entries(person)) {
            if (key === 'aliases') {
                if (Array.isArray(value) && value.some(alias => bytes(alias) > CAST_LIMITS.aliasBytes)) return 'One of the other names is too long. Shorten it, then save again.';
            } else if (bytes(value) > (key === 'name' ? CAST_LIMITS.nameBytes : CAST_LIMITS.fieldBytes)) {
                return key === 'name' ? 'That name is too long. Shorten it, then save again.' : 'One of the fields is too long. Shorten it, then save again.';
            }
        }
    }
    return '';
}

/**
 * Refuses a save whose cast is past a limit, before anything is written. A cast the saved file already holds is let
 * through unchanged, so an imported chat with a large one can still have its prose saved.
 * @param {object} header The first record of the chat being saved
 * @param {() => object | null} readSaved Reads the first record of the saved file, only when it is needed
 */
export function assertStoryCastFits(header, readSaved = () => null) {
    const cast = castOf(header);
    if (!cast) return;
    const json = JSON.stringify(cast);
    const problem = problemWith(cast, json);
    if (!problem || JSON.stringify(castOf(readSaved())) === json) return;
    throw new StoryStudioError(413, 'STORY_CAST_TOO_LARGE', problem);
}
