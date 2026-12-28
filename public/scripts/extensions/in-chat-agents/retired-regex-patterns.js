import { getStringHash } from '../../macro-primitives.js';

/**
 * Bundled find patterns that a later release replaced, keyed by the bundled script id.
 * A saved script still holding one of these exactly was never edited, so it can take the
 * new pattern. Its replacement is left alone because a theme may have restyled it.
 */
const RETIRED_FIND_PATTERNS = Object.freeze([
    // Miracle Certificate before the citation in the header became optional.
    Object.freeze({
        scriptId: 'fb09f6d3-e5bf-4aec-8166-07f3f33aaeaa',
        findRegex: String.raw`/\[CERT\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\][ \t]*\r?\n?[ \t]*(?:stamp:[ \t]*)?((?:(?!\[\/|\[[A-Z])[^\n\r])*)(?:\s*\[\/CERT\])?/g`,
    }),
    // The patterns below refused indented lines and blank lines that hold spaces.
    // Replace Major NPC.
    Object.freeze({
        scriptId: '4cdb1a49-f071-4768-911d-063a35b5bbc5',
        findRegex: String.raw`/\[NPC:MAJOR\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:\r?\n)+a:[ \t]*([^\n\r]*)(?:\r?\n)+p:[ \t]*([^\n\r]*)(?:\r?\n)+h:[ \t]*([^\n\r]*)(?:\r?\n)+r:[ \t]*([^\n\r]*)(?:\s*\[\/NPC\])?/g`,
    }),
    // Replace Support NPC.
    Object.freeze({
        scriptId: '3e450d46-14f2-4318-8803-ca3a96d7cb28',
        findRegex: String.raw`/\[NPC:SUPPORT\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:(?:\r?\n)+a:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+p:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+h:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+r:[ \t]*([^\n\r]*))?(?:\s*\[\/NPC\])?/g`,
    }),
    // Replace Minor NPC.
    Object.freeze({
        scriptId: '5df8a270-4f37-4d92-8000-28a2a0f29dc4',
        findRegex: String.raw`/\[NPC:MINOR\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:\r?\n)+a:[ \t]*([^\n\r]*)(?:\r?\n)+p:[ \t]*([^\n\r]*)(?:\s*\[\/NPC\])?/g`,
    }),
    // Replace NPC Upgrade.
    Object.freeze({
        scriptId: '4db3f379-1f43-4c1b-b93a-50f1a36ff17a',
        findRegex: String.raw`/\[NPC:UP\|([^\r\n|]+)\|([^\r\n\]]+)\][ \t]*(?:\r?\n)*b:[ \t]*([^\r\n\[]*)(?:\r?\n)+a:[ \t]*([^\r\n\[]*)(?:\r?\n)+p:[ \t]*([^\r\n\[]*)(?:\r?\n)+h:[ \t]*([^\r\n\[]*)(?:(?:\r?\n)+r:[ \t]*([^\r\n\[]*))?(?:(?:\r?\n)*\[\/NPC\])?(?=\r?\n|$)/g`,
    }),
    // Replace CYOA Choices.
    Object.freeze({
        scriptId: '1a3158de-fb03-4471-9718-2022bd6b5f44',
        findRegex: String.raw`/\[CHOICES\][ \t]*(?:\r?\n)*[ \t]*(\d+)[.)][ \t]*([^\r\n]*)(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:(?:\r?\n)+[ \t]*(\d+)[.)][ \t]*([^\r\n]*))?(?:\s*\[\/CHOICES\])?/g`,
    }),
    // Trim Choices.
    Object.freeze({
        scriptId: '1c892238-de70-40bf-8394-97dd68d8eaff',
        findRegex: String.raw`/\[CHOICES\]\s*\d+\.[ \t]*[^\n\r]*(?:(?:\r?\n)+\d+\.[ \t]*[^\n\r]*)*(?:\s*\[\/CHOICES\])?/g`,
    }),
    // Replace Directions.
    Object.freeze({
        scriptId: 'd6535a9b-df85-4b55-a0e2-3314afa0952f',
        findRegex: String.raw`/\[DIRECTIONS\]\s*(A\.[ \t]*[^\n\r]*)(?:(?:\r?\n)+(B\.[ \t]*[^\n\r]*))?(?:(?:\r?\n)+(C\.[ \t]*[^\n\r]*))?(?:(?:\r?\n)+(D\.[ \t]*[^\n\r]*))?(?:\s*\[\/DIRECTIONS\])?/g`,
    }),
    // Trim Directions.
    Object.freeze({
        scriptId: 'e1877fab-669e-467e-9495-43dd90a77295',
        findRegex: String.raw`/\[DIRECTIONS\]\s*A\.[ \t]*[^\n\r]*(?:(?:\r?\n)+[B-D]\.[ \t]*[^\n\r]*)*(?:\s*\[\/DIRECTIONS\])?/g`,
    }),
    // Replace Parallel Tracker.
    Object.freeze({
        scriptId: 'e820b7d0-c517-49d9-abe6-fe8cd2e19d8a',
        findRegex: String.raw`/\[PARALLEL\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*-[ \t]*([^:\n\r]+):[ \t]*([^\n\r]*)(?:(?:\r?\n)+-[ \t]*([^:\n\r]+):[ \t]*([^\n\r]*))?(?:(?:\r?\n)+-[ \t]*([^:\n\r]+):[ \t]*([^\n\r]*))?(?:\s*\[\/PARALLEL\])?/g`,
    }),
    // Replace Parallel Tracker (Extended).
    Object.freeze({
        scriptId: '3f6b2c8e-9a41-4d7e-b5c2-7e18d0a4f9b3',
        findRegex: String.raw`/\[OFFSCREEN\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*(?!\[\/OFFSCREEN\])(?:[-#*>]+[ \t]*)?(?:[Ss]cene[ \t]*\d+[ \t]*[:.)\-–—][ \t*]*)?([^\n\r]+?)[ \t*]*(?:\r?\n)+[ \t]*(?!\[\/OFFSCREEN\])([^\n\r]+)(?:(?:\r?\n)+[ \t]*(?!\[\/OFFSCREEN\])(?:[-#*>]+[ \t]*)?(?:[Ss]cene[ \t]*\d+[ \t]*[:.)\-–—][ \t*]*)?([^\n\r]+?)[ \t*]*(?:\r?\n)+[ \t]*(?!\[\/OFFSCREEN\])([^\n\r]+))?(?:(?:\r?\n)+[ \t]*(?!\[\/OFFSCREEN\])(?:[-#*>]+[ \t]*)?(?:[Ss]cene[ \t]*\d+[ \t]*[:.)\-–—][ \t*]*)?([^\n\r]+?)[ \t*]*(?:\r?\n)+[ \t]*(?!\[\/OFFSCREEN\])([^\n\r]+))?(?:\s*\[\/OFFSCREEN\])?/g`,
    }),
    // Replace Relationship Bond.
    Object.freeze({
        scriptId: 'c81e4b95-2d7a-4a60-8f3c-7b9e0d6a4c22',
        findRegex: String.raw`/\[METER\|(?=([^\]\n\r|]))([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*route:[ \t]*([^\n\r]*)(?:\r?\n)+path:[ \t]*([^\n\r>→›»]*?)[ \t]*(?:>|→|›|»)[ \t]*([^\n\r>→›»]*?)[ \t]*(?:>|→|›|»)[ \t]*([^\n\r]*)(?:\r?\n)+heart:[ \t]*([^\n\r]*)(?:\r?\n)+trust:[ \t]*([^\n\r]*)(?:\r?\n)+want:[ \t]*([^\n\r]*)(?:\r?\n)+guard:[ \t]*([^\n\r]*)(?:\r?\n)+likes:[ \t]*([^\n\r]*)(?:\r?\n)+dislikes:[ \t]*([^\n\r]*)(?:\r?\n)+tell:[ \t]*([^\n\r]*)(?:\r?\n)+unsaid:[ \t]*([^\n\r]*)(?:\r?\n)+memory:[ \t]*([^\n\r]*)(?:\r?\n)+date:[ \t]*([^\n\r]*)(?:\r?\n)+turn:[ \t]*([^\n\r]*)(?:\r?\n)+next:[ \t]*([^\n\r]*)(?:\s*\[\/METER\])?/gi`,
    }),
    // Liminal: Trim Doors.
    Object.freeze({
        scriptId: 'a5768625-fb47-4997-a554-e9d12e44f542',
        findRegex: String.raw`/\[DOORS\]\s*\d+\.[ \t]*[^\n\r]*(?:(?:\r?\n)+\d+\.[ \t]*[^\n\r]*)*(?:\s*\[\/DOORS\])?/g`,
    }),
    // Liminal: Four Winds.
    Object.freeze({
        scriptId: '4385577e-0178-4bf6-8b8c-5bc3abc5c39e',
        findRegex: String.raw`/\[WINDS\]\s*(A\.[ \t]*[^\n\r]*)(?:(?:\r?\n)+(B\.[ \t]*[^\n\r]*))?(?:(?:\r?\n)+(C\.[ \t]*[^\n\r]*))?(?:(?:\r?\n)+(D\.[ \t]*[^\n\r]*))?(?:\s*\[\/WINDS\])?/g`,
    }),
    // Liminal: Trim Winds.
    Object.freeze({
        scriptId: '55ef1440-f695-419f-9d8a-a5f3349eb9b2',
        findRegex: String.raw`/\[WINDS\]\s*A\.[ \t]*[^\n\r]*(?:(?:\r?\n)+[B-D]\.[ \t]*[^\n\r]*)*(?:\s*\[\/WINDS\])?/g`,
    }),
    // Liminal: Census Resident.
    Object.freeze({
        scriptId: 'd4e7dd7e-8197-4ca3-90dd-a7708963ff1b',
        findRegex: String.raw`/\[CENSUS:RESIDENT\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:\r?\n)+a:[ \t]*([^\n\r]*)(?:\r?\n)+s:[ \t]*([^\n\r]*)(?:\r?\n)+p:[ \t]*([^\n\r]*)(?:\r?\n)+h:[ \t]*([^\n\r]*)(?:\r?\n)+r:[ \t]*([^\n\r]*)(?:\s*\[\/CENSUS\])?/g`,
    }),
    // Liminal: Census Lodger.
    Object.freeze({
        scriptId: '84839535-8869-4d50-9276-4e564a5e7f59',
        findRegex: String.raw`/\[CENSUS:LODGER\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:(?:\r?\n)+a:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+s:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+p:[ \t]*([^\n\r]*))?(?:(?:\r?\n)+r:[ \t]*([^\n\r]*))?(?:\s*\[\/CENSUS\])?/g`,
    }),
    // Liminal: Census Passerby.
    Object.freeze({
        scriptId: 'fc31e907-e677-4003-80cc-c6960d9fe08e',
        findRegex: String.raw`/\[CENSUS:PASSERBY\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:\r?\n)+a:[ \t]*([^\n\r]*)(?:\r?\n)+p:[ \t]*([^\n\r]*)(?:\s*\[\/CENSUS\])?/g`,
    }),
    // Liminal: Census Promotion.
    Object.freeze({
        scriptId: 'b780606f-07d0-4646-b917-581a45ef6fac',
        findRegex: String.raw`/\[CENSUS:PROMOTED\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*b:[ \t]*([^\n\r]*)(?:\r?\n)+a:[ \t]*([^\n\r]*)(?:\r?\n)+s:[ \t]*([^\n\r]*)(?:\r?\n)+p:[ \t]*([^\n\r]*)(?:\s*\[\/CENSUS\])?/g`,
    }),
    // Replace Quest Log.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        findRegex: String.raw`/\[QUEST\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*((?:(?!\[\/?(?:REP|SECRET|STATUS|EVENT|QUEST|SCENE|ACH|ITEM|TIME|METER|NPC|CHOICES|WORLD|PARALLEL|DIRECTIONS|USER_STATS|LEVEL_UP)\b)[\s\S])*?(?=\s*\[\/QUEST\])|[^\r\n\[]*)(?:\s*\[\/QUEST\])?/g`,
    }),
    // Replace Quest Log, before its card listed the objectives one by one.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        findRegex: String.raw`/\[QUEST\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*((?:(?!\[\/?(?:REP|SECRET|STATUS|EVENT|QUEST|SCENE|ACH|ITEM|TIME|METER|NPC|CHOICES|WORLD|PARALLEL|DIRECTIONS|USER_STATS|LEVEL_UP)\b)[\s\S])*?(?=\s*\[\/QUEST\])|(?:\s*(?:goal|done|left|outcome)[ \t]*:[^\r\n\[]*)*(?:\s*[a-z]{1,7}(?![\s\S]))?)(?:\s*\[\/QUEST\])?/g`,
    }),
    // Replace Quest Log, before it read more than eight objectives of a list one by one.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        findRegex: String.raw`/\[QUEST\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\]\s*((?:[Gg]oal[ \t]*:[ \t]*([^\r\n\[]*)(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S]))))?(?:\s*[Dd]one[ \t]*:[ \t]*(?:[Nn]one\.?(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))|(?=[^\s\[])([^;\s\[][^;\r\n\[]*)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^\r\n\[]+))?(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))|(?=\s*(?:(?:[Ll]eft|[Oo]utcome)[ \t]*:|\[\/QUEST\]|(?![\s\S])))))?(?:\s*[Ll]eft[ \t]*:[ \t]*(?:[Nn]one\.?(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))|(?=[^\s\[])([^;\s\[][^;\r\n\[]*)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^;\s\[][^;\r\n\[]*)?)?(?:;[ \t]*([^\r\n\[]+))?(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))|(?=\s*(?:(?:[Oo]utcome)[ \t]*:|\[\/QUEST\]|(?![\s\S])))))?(?:\s*[Oo]utcome[ \t]*:[ \t]*(?:[Pp]ending\.?(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))|([^\r\n\[]*)(?=[ \t]*(?:[\r\n]|\[\/QUEST\]|(?![\s\S])))))?(?:\s*((?=\S)(?:(?!\[\/?(?:REP|SECRET|STATUS|EVENT|QUEST|SCENE|ACH|ITEM|TIME|METER|NPC|CHOICES|WORLD|PARALLEL|DIRECTIONS|USER_STATS|LEVEL_UP)\b)[\s\S])+?(?=\s*\[\/QUEST\])|(?:\s*(?:goal|done|left|outcome)[ \t]*:[^\r\n\[]*)+))?(?:\s*[a-z]{1,7}(?![\s\S]))?)(?:\s*\[\/QUEST\])?/g`,
    }),
]);

/**
 * Give saved regex scripts the current bundled find pattern when they still hold a retired one.
 * @param {object[]} scripts Saved regex scripts of one agent.
 * @param {(scriptId: string) => object|null|undefined} findBundledScript Looks up the bundled script by id.
 * @returns {object[]|null} Updated copies of the scripts, or null when none changed.
 */
export function updateRetiredFindPatterns(scripts, findBundledScript) {
    if (!Array.isArray(scripts)) {
        return null;
    }

    let changed = false;
    const updated = scripts.map(script => {
        const retired = RETIRED_FIND_PATTERNS.find(entry => entry.findRegex === script?.findRegex);
        const findRegex = retired ? findBundledScript(retired.scriptId)?.findRegex : null;
        if (typeof findRegex !== 'string' || !findRegex || findRegex === script.findRegex) {
            return script;
        }

        changed = true;
        return { ...script, findRegex };
    });

    return changed ? updated : null;
}

/**
 * Fingerprints of bundled replacements that a later release rewrote, keyed by the bundled
 * script id. A saved script whose replacement still matches one exactly was never restyled,
 * so it can take the current markup. `needsPattern` marks markup that reads captures only the
 * current find pattern has: a script with its own pattern keeps its old markup then.
 */
const RETIRED_REPLACEMENTS = Object.freeze([
    // Relationship Bond before its header wrapped the status pill on narrow cards.
    Object.freeze({ scriptId: 'c81e4b95-2d7a-4a60-8f3c-7b9e0d6a4c22', hash: 5463418370444986, length: 8220 }),
    // Relationship Bond before its route steps wrapped between words on narrow cards.
    Object.freeze({ scriptId: 'c81e4b95-2d7a-4a60-8f3c-7b9e0d6a4c22', hash: 7080230718991008, length: 8249 }),
    // Replace Quest Log, before its long words wrapped.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        hash: 6269731484998541,
        length: 715,
        needsPattern: true,
    }),
    // Replace Quest Log, before its card listed the objectives one by one.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        hash: 2793826689397105,
        length: 740,
        needsPattern: true,
    }),
    // Replace Quest Log, before its progress marks wrapped and its states showed in companion notes.
    Object.freeze({
        scriptId: 'cc9799b4-d028-4092-a340-062a62dd4292',
        hash: 3151155644476216,
        length: 7790,
        needsPattern: true,
    }),
]);

/**
 * Give saved regex scripts the current bundled replacement when they still hold a retired one.
 * @param {object[]} scripts Saved regex scripts of one agent.
 * @param {(scriptId: string) => object|null|undefined} findBundledScript Looks up the bundled script by id.
 * @returns {object[]|null} Updated copies of the scripts, or null when none changed.
 */
export function updateRetiredReplacements(scripts, findBundledScript) {
    if (!Array.isArray(scripts)) {
        return null;
    }

    let changed = false;
    const updated = scripts.map(script => {
        const text = script?.replaceString;
        if (typeof text !== 'string') {
            return script;
        }

        const retired = RETIRED_REPLACEMENTS.find(entry => entry.length === text.length
            && entry.hash === getStringHash(text));
        const bundled = retired ? findBundledScript(retired.scriptId) : null;
        const replaceString = bundled?.replaceString;
        if (typeof replaceString !== 'string' || !replaceString || replaceString === text) {
            return script;
        }
        if (retired.needsPattern && script.findRegex !== bundled.findRegex) {
            return script;
        }

        changed = true;
        return { ...script, replaceString };
    });

    return changed ? updated : null;
}
