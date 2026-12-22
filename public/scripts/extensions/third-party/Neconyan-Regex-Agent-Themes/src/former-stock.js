/**
 * The shipped patterns as they were before the [LEDGER] tag became [TALLY].
 *
 * Copies of these Agents installed earlier still carry them. The current patterns only add
 * a tag alternative that captures nothing, so an exact former copy can move to the current
 * stock safely. Anything that differs by even one character is somebody's own edit.
 */

import { getStock } from './stock.js';

const FORMER_PATTERNS = Object.freeze({
    'e1a1f5ca-9f2b-418d-a13c-d259b746507a': String.raw`/\[LEDGER\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\][ \t]*\r?\n?[ \t]*(?:context:[ \t]*)?((?:(?!\[\/|\[[A-Z])[^\n\r])*)(?:\s*\[\/LEDGER\])?/g`,
    '2499f4e2-2e16-4b5b-b00f-d1a19879cd33': String.raw`/\[DOORS\]\s*((?:(?!\[\/?(?:DRIFT|MOTIF|OMEN|THIN|THREAD|HOUR|EFFECT|AFFLICT|LEDGER|RUMOR|CERT|ELSEWHERE|DOORS|WINDS|ALMANAC|TURNING|CENSUS|UNSCHEDULED|THOUGHT|VOICE|BECOMING)\b)[\s\S])*)(?:\s*\[\/DOORS\])?/g`,
    '2499f4e2-2e16-4b5b-b00f-d1a19879cd33-fate': String.raw`/\[DOORS\]\s*((?:(?!\[\/?(?:DRIFT|MOTIF|OMEN|THIN|THREAD|HOUR|EFFECT|AFFLICT|LEDGER|RUMOR|CERT|ELSEWHERE|DOORS|WINDS|ALMANAC|TURNING|CENSUS|UNSCHEDULED|THOUGHT|VOICE|BECOMING)\b)[\s\S])*)(?:\s*\[\/DOORS\])?/g`,
    '2d65af99-f6f0-4a30-a956-0a2866e4e753': String.raw`/\[ALMANAC\]\s*((?:(?!\[\/?(?:DRIFT|MOTIF|OMEN|THIN|THREAD|HOUR|EFFECT|AFFLICT|LEDGER|RUMOR|CERT|ELSEWHERE|DOORS|WINDS|ALMANAC|TURNING|CENSUS|UNSCHEDULED|THOUGHT|VOICE|BECOMING)\b)[\s\S])*)(?:\s*\[\/ALMANAC\])?/g`,
    'bef7746f-e03f-46a5-acd9-8e49a6697ac7': String.raw`/\[TURNING\]\s*((?:(?!\[\/?(?:DRIFT|MOTIF|OMEN|THIN|THREAD|HOUR|EFFECT|AFFLICT|LEDGER|RUMOR|CERT|ELSEWHERE|DOORS|WINDS|ALMANAC|TURNING|CENSUS|UNSCHEDULED|THOUGHT|VOICE|BECOMING)\b)[\s\S])*)(?:\s*\[\/TURNING\])?/g`,
});

function formerReplaceString(stock) {
    return stock.replaceString.replaceAll('tally-phase', 'ledger-phase').replaceAll('tally-ink', 'ledger-ink');
}

/** Returns an exact former stock copy with the current stock text, and any other script as it is. */
export function withCurrentStock(templateId, script) {
    const stock = getStock(templateId, script?.id);
    if (!stock || script.findRegex !== FORMER_PATTERNS[script.id]) {
        return script;
    }
    const replaceString = script.replaceString === formerReplaceString(stock) ? stock.replaceString : script.replaceString;
    return { ...script, findRegex: stock.findRegex, replaceString };
}
