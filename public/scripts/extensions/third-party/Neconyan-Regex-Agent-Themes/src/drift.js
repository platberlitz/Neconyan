/**
 * Classifies what happened to a script since this extension last wrote it.
 *
 * This is the safety layer around the one thing that will definitely happen in normal use:
 * In-Chat Agents' version pill and "Update All" button rebuild an agent from its template
 * (in-chat-agents/index.js:1288), discarding `regexScripts` entirely. The recovery rule is
 * deliberately narrow: re-apply only when the current text is byte-identical to something
 * we recognise as stock, never when it might be a hand edit.
 *
 * Pure functions only, so the whole table is unit-testable without a DOM.
 */

import { getStock } from './stock.js';

export const STATUS = Object.freeze({
    PRISTINE: 'pristine',
    OUTDATED: 'outdated',
    STOCK: 'stock',
    FOREIGN: 'foreign',
    MISSING: 'missing',
    UPSTREAM_CHANGED: 'upstream-changed',
});

/**
 * The shipped patterns as they were before the [LEDGER] tag became [TALLY].
 *
 * Copies of these Agents installed earlier still carry them. The current patterns only add
 * a tag alternative that captures nothing, so an exact former copy can move to the current
 * stock safely. Anything that differs by even one character is somebody's own edit.
 */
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

/** Statuses that may be rewritten without asking. */
export const AUTO_APPLY = Object.freeze([STATUS.STOCK, STATUS.OUTDATED]);

function hasOwnershipMarker(value, spec) {
    if (typeof value !== 'string' || !spec?.archetype) {
        return false;
    }
    return /\bdata-rat="[a-z0-9-]{2,48}@\d+"/.test(value)
        && value.includes(`data-rat-arch="${spec.archetype}"`);
}

/**
 * @param {object} params
 * @param {object|null} params.script The agent's current script, or null if absent.
 * @param {object} params.spec Its spec.
 * @param {string|null} params.expected What the current theme and options would produce.
 * @param {string|null} [params.expectedFindRegex] For cleanup scripts, the pattern the
 *   current theme would produce. Cleanup scripts carry no markup, so their `replaceString`
 *   is always empty and comparing it would report every themed agent as unthemed.
 * @param {object} [params.appliedEntry] What we recorded when we last wrote it.
 * @returns {string} A STATUS value.
 */
export function classifyScript({ script: saved, spec, expected, expectedFindRegex, appliedEntry }) {
    if (!saved) {
        return STATUS.MISSING;
    }

    const script = withCurrentStock(spec.templateId, saved);

    const stock = getStock(spec.templateId, spec.scriptId);

    // A pattern that faces model output must match the shipped one, or the capture groups
    // this spec maps may have been renumbered upstream.
    if (stock && !spec.regenerateFindRegex && script.findRegex !== stock.findRegex) {
        return STATUS.UPSTREAM_CHANGED;
    }

    // A cleanup script's pattern matches our own generated markup, so the pattern is the
    // only part of it that carries a theme. Without a matching record an unfamiliar
    // pattern may be a hand edit and must not be rewritten automatically.
    if (spec.regenerateFindRegex) {
        if (expectedFindRegex && script.findRegex === expectedFindRegex) {
            return STATUS.PRISTINE;
        }
        if (stock && script.findRegex === stock.findRegex) {
            return STATUS.STOCK;
        }
        if (appliedEntry?.findRegex === script.findRegex) {
            return STATUS.OUTDATED;
        }
        return STATUS.FOREIGN;
    }

    const current = script.replaceString ?? '';

    if (expected !== null && current === expected) {
        // The markup is current, but a former pattern still has to be replaced.
        return script === saved ? STATUS.PRISTINE : STATUS.OUTDATED;
    }

    if (stock && current === stock.replaceString) {
        return STATUS.STOCK;
    }

    // We wrote this before, under a different theme, engine version or option set.
    if (appliedEntry?.applied && appliedEntry.applied === current) {
        return STATUS.OUTDATED;
    }

    if (appliedEntry?.generated?.includes(current)) {
        return STATUS.OUTDATED;
    }

    // The renderer embeds both its engine marker and archetype on generated roots. This
    // recovers ownership after settings loss without treating unrelated empty or shared
    // stock replacements as safe.
    if (hasOwnershipMarker(current, spec)) {
        return STATUS.OUTDATED;
    }

    return STATUS.FOREIGN;
}

/**
 * Rolls per-script statuses into one verdict for an agent, worst-first, so the UI can show
 * a single badge per row.
 */
export function summarizeStatuses(statuses) {
    const order = [
        STATUS.UPSTREAM_CHANGED,
        STATUS.FOREIGN,
        STATUS.MISSING,
        STATUS.OUTDATED,
        STATUS.STOCK,
        STATUS.PRISTINE,
    ];
    for (const status of order) {
        if (statuses.includes(status)) {
            return status;
        }
    }
    return STATUS.PRISTINE;
}

export function isAutoApplicable(status) {
    return AUTO_APPLY.includes(status);
}
