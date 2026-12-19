// Narrates one resolved battle round from its saved block (spec 14.13). One
// model request per round, 60 to 120 words in the typed line format. The
// Layer A checks of 14.13.3 run in code: every MUST SHOW item is depicted,
// casualties stay silent and stay down, and no number contradicts the block.
// A second failure falls back to the template, which never drops a casualty.

import { sentencesOf } from '../prompts/battle-block.js';
import { EXPRESSION_GUIDANCE } from '../prompts/narration-format.js';
import { repairHintFor, verifyNarration } from '../verify.js';
import { narrativeModule, stripOverreachingPlayerLines } from './narrative.js';

const FORMAT = [
    'Write every line with a tag:',
    '@narrate: or @narrate (expression): story text in the second person (never quote the player character speaking inside @narrate:)',
    '@say speakerId (expression): a short line from a fighter who is still standing, by the @say id in the roster (or @say pc for the player character when permitted below)',
    '@aside: or @aside (expression): one short remark in your own Game Master voice, at most one',
    '@aside speakerId (expression): an optional quick muttered aside from a standing fighter (at most one)',
    EXPRESSION_GUIDANCE,
    'Include 1 to 2 short in-character spoken lines (@say speakerId (expression): ...) from standing fighters or foes (brief banter, warnings, taunts, or rejoinders) using only standing @say ids from the roster.',
    'Example:',
    '@narrate (grim): Your blade finds the gap under the Warden\'s arm and its guard folds.',
    '@say m-bren (grim): "Now! While it\'s open!"',
    '@aside m-bren (worried): If that strap snaps we lose the high ground.',
    '@narrate (smug): The Warden reels back towards the gate, armour hanging loose.',
].join('\n');

const REVIVING = /\b(?:rises?|rising|rose|gets? (?:back )?up|got (?:back )?up|stands? (?:back )?up|stood (?:back )?up|back on (?:\w+ )?feet|climbs? (?:back )?to (?:\w+ )?feet|staggers? (?:back )?up|comes? back|came back|revives?|revived|wakes?|woke|recovers?|shrugs? it off|unharmed|unhurt)\b/i;
// Group words that sweep the fallen back up without naming anyone.
const GROUP_REVIVAL = /\b(?:the (?:fallen|dead|downed|wounded|beaten)|every(?:one|body)|all of (?:you|us|them)|the whole (?:party|lot))\b/i;

// Keyword families for the MUST SHOW items the rules write (rules/battle.js).
const SHOW_KINDS = [
    { item: /\bis dead\b|\bdies\b/i, words: /\b(?:dead|dies|died|dying|killed|slain|lifeless|still|last breath|gone|lost)\b/i },
    { item: /\bdown and dying\b/i, words: /\b(?:dying|bleed\w*|down|falls?|fell|collaps\w*|crumpl\w*)\b/i },
    { item: /\bgoes down\b|\bis down\b|\bis beaten\b|\bout of this one\b/i, words: /\b(?:down|falls?|fell|fallen|collaps\w*|crumpl\w*|drops?|dropped|sprawl\w*|slump\w*|knocked|beaten|out cold|out of)\b/i },
    { item: /\bsecond wind\b/i, words: /\b(?:second wind|breath|rall\w*|steadies|steadied|stays? up|on (?:\w+ )?feet|digs? in|keeps? going|holds? on)\b/i },
    { item: /\bnerve breaks\b|\bflees\b/i, words: /\b(?:fle\w*|runs?|ran|bolts?|bolted|scatter\w*|retreat\w*|escape\w*|breaks?|broke|gone)\b/i },
    { item: /\byield\b/i, words: /\b(?:yield\w*|surrender\w*|gives? up|gave up|throws? down|threw down|lays? down|laid down|mercy|quarter)\b/i },
    { item: /\bstabilised\b/i, words: /\b(?:stabilis\w*|steadied|bound|bandag\w*|breathing|holds? on|pressure|wound)\b/i },
    { item: /\bheavy blow is cancelled\b/i, words: /\b(?:cancel\w*|stopped|checked|broken|blocked|never lands|falter\w*|cut short)\b/i },
    { item: /\barrives\b/i, words: /\b(?:arriv\w*|appears?|joins?|steps? in|emerg\w*|bursts?|another|more)\b/i },
    { item: /\bobjective is done\b/i, words: /\b(?:done|finished|complete\w*|achiev\w*|secured|made it)\b/i, noName: true },
    { item: /\bfight escalates\b/i, words: /\b(?:escalat\w*|fiercer|harder|wilder|worse|desperate|frenz\w*|intensif\w*|grows?|surg\w*)\b/i, noName: true },
];

const SHOW_NAME = /^(.+?)(?:'s\b| spends\b| goes\b| is\b| offers\b| flees\b| dies\b| arrives\b)/;

function escape(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Ways the narration may name an actor: the full name, the name without its number, its longer words. */
export function nameForms(name, pcName = '') {
    const full = String(name ?? '').trim();
    if (!full) return [];
    if (pcName && full === pcName) return [full, 'you', 'your'];
    const base = full.replace(/\s+\d+$/, '');
    const words = base.split(/\s+/).filter(word => word.length >= 4);
    return [...new Set([full, base, ...words])];
}

function mentions(text, forms) {
    return forms.some(form => new RegExp(`\\b${escape(form)}\\b`, 'i').test(text));
}

/**
 * True when the narration shows one MUST SHOW item: the actor's name and a
 * word for what happened, in the same narration.
 */
export function depicts(text, item, pcName = '') {
    const kind = SHOW_KINDS.find(entry => entry.item.test(item));
    const named = item.match(SHOW_NAME)?.[1]?.trim() ?? '';
    const nameOk = kind?.noName || !named || mentions(text, nameForms(named, pcName));
    if (!nameOk) return false;
    if (!kind) return true;
    return sentencesOf(text).some(sentence => kind.words.test(sentence) && (kind.noName || !named || mentions(sentence, nameForms(named, pcName))));
}

/** Names of actors who are dead or down, to keep them silent and down. */
function casualtyNames(ctx) {
    return (ctx.casualties ?? []).map(entry => entry.name).filter(Boolean);
}

/**
 * True when a sentence brings a dead or downed actor back to their feet. A
 * short form shared with a fighter still standing ('Wrecker' for 'Wrecker 1'
 * beside 'Wrecker 2') does not count, so only the casualty's own name does.
 */
export function revives(text, names, pcName = '', standing = []) {
    const shared = new Set(standing.flatMap(name => nameForms(name, pcName)).map(form => form.toLowerCase()));
    const formsOf = name => nameForms(name, pcName).filter(form => form !== 'your' && !shared.has(form.toLowerCase()));
    return sentencesOf(text).some(sentence => REVIVING.test(sentence)
        && (names.some(name => mentions(sentence, formsOf(name))) || (names.length > 0 && GROUP_REVIVAL.test(sentence))));
}

/** Drops sentences holding a number the block does not hold. */
export function dropForeignNumbers(text, numbers) {
    let dropped = false;
    const kept = (String(text).match(/[^.!?…]+[.!?…]*["'\u2019\u201D)]*\s*/g) ?? [String(text)]).filter(sentence => {
        const found = sentence.match(/\d+/g) ?? [];
        const foreign = found.some(number => !numbers.has(number));
        if (foreign) dropped = true;
        return !foreign;
    });
    return { text: kept.join('').replace(/\s+/g, ' ').trim(), dropped };
}

/** Counts @say lines given to a casualty before the parser removes them. */
export function casualtySayCount(text, silencedIds) {
    if (!silencedIds.length) return 0;
    let count = 0;
    for (const line of String(text ?? '').split('\n')) {
        const match = line.match(/^\s*@say\s+([a-z0-9][a-z0-9-]*)/i);
        if (match && silencedIds.includes(match[1].toLowerCase())) count += 1;
    }
    return count;
}

function task(ctx, policy) {
    const lines = [
        'Narrate this battle round from the battle_round_outcome block: every action in its ORDER, then every MUST SHOW item, plainly.',
        'Include 1 to 2 short in-character spoken lines (@say speakerId (expression): ...) from standing fighters or foes when it fits the exchange (brief banter, warnings, taunts, or rejoinders). Only standing fighters in the roster may speak.',
        'One or two short paragraphs, 60 to 120 words. Use names, not numbers. Stop when the round is over.',
        'A fighter marked DOWNED or DEAD in the roster says nothing and does not get up. Nobody comes back.',
        FORMAT,
        ctx?.writeForPlayer && policy?.personaMode !== 'full' ? '@say pc (expression): an optional short line for the player character while standing (at most two, colour only)' : '',
    ].filter(Boolean);
    if (ctx.callout) lines.splice(1, 0, 'A <gm_callout> is active: call out the player\'s impossible or rule-breaking battle stunt directly in-character, refuse it, and depict every consequence and enemy action in <battle_round_outcome>.');
    if (ctx.death) lines.splice(1, 0, 'The player character dies in this round. Show it plainly; nobody comes to save them.');
    else if (ctx.critical) lines.splice(1, 0, 'The player character\'s action is a critical failure. Make it hurt on the page.');
    return lines.join('\n');
}

const HINTS = Object.freeze({
    'must-show-missing': 'Show every MUST SHOW item by name, plainly: who goes down, who dies, who flees.',
    'casualty-spoke': 'A fighter who is down or dead says nothing. Remove every line they say.',
    'casualty-revived': 'A fighter who is down or dead stays down. Nobody gets up, comes back or shrugs it off this round.',
});

const base = narrativeModule({ id: 'battle-narration', maxTokens: 220, task });

const battleNarrationModule = Object.freeze({
    ...base,
    parse(text, ctx = {}) {
        const silencedIds = ctx.casualtySpeakers ?? [];
        const parsed = base.parse(text, ctx);
        const spoke = casualtySayCount(text, silencedIds);
        const numbers = ctx.block?.numbers ?? new Set();
        let foreign = false;
        const lines = parsed.lines
            .map(line => {
                const result = dropForeignNumbers(line.text, numbers);
                if (result.dropped) foreign = true;
                return { ...line, text: result.text };
            })
            .filter(line => line.text);
        const flags = [...parsed.flags];
        if (foreign) flags.push('battle-number');
        if (spoke > 0) flags.push('casualty-say');
        return {
            ...parsed,
            lines,
            flags: [...new Set(flags)],
            ok: lines.some(line => line.tag === 'narrate'),
            chars: lines.reduce((sum, line) => sum + line.text.length, 0),
            casualtySays: spoke,
        };
    },
    validate(parsed, ctx = {}) {
        let current = parsed;
        let result = verifyNarration(current, ctx);
        const extraAdvisories = [];
        if (!result.ok && result.errors.length === 1 && result.errors[0] === 'persona-overreach') {
            const stripped = stripOverreachingPlayerLines(current, ctx);
            if (stripped) {
                const recheck = verifyNarration(stripped, ctx);
                if (recheck.ok) {
                    current = stripped;
                    result = recheck;
                    extraAdvisories.push('persona-overreach-stripped');
                }
            }
        }
        const errors = [...result.errors];
        const advisories = [...result.advisories, ...extraAdvisories];
        const text = (current?.lines ?? []).map(line => line.text).join('\n');
        const pcName = ctx.persona?.name ?? '';
        const missing = (ctx.block?.mustShow ?? []).filter(item => !depicts(text, item, pcName));
        if (missing.length) errors.push('must-show-missing');
        if ((current?.casualtySays ?? 0) >= 2) errors.push('casualty-spoke');
        else if (current?.casualtySays) advisories.push('casualty-say');
        if (revives(text, casualtyNames(ctx), pcName, ctx.standingNames ?? [])) errors.push('casualty-revived');
        if (current?.flags?.includes('battle-number')) advisories.push('battle-number');
        return { ok: errors.length === 0, value: current, errors: [...new Set(errors)], advisories: [...new Set(advisories)], missing };
    },
    repairHint(errors) {
        const extra = (errors ?? []).map(code => HINTS[code]).filter(Boolean);
        const hint = repairHintFor(errors);
        if (!extra.length) return hint;
        const lines = hint.split('\n');
        lines.splice(lines.length - 1, 0, ...extra.map(line => `- ${line}`));
        return lines.join('\n');
    },
});

export default battleNarrationModule;
