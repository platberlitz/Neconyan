const DEFAULTS = { heart: 'Heart', trust: 'Trust', dread: 'Dread' };
const MAX = 12;
const NEG = /^(?:no|nope|nah|never|not|none|nothing|neither|don'?t|do not|keep|leave|remain|stay|unchanged|same)\b|\b(?:no changes?|unchanged|keep (?:them|it|the (?:meters?|tracks?)|heart|trust|dread)|leave (?:them|it)|as they are|as it is|not now|defaults? (?:are|is) fine)\b/iu;
const LEAD = /^(?:(?:yes|yeah|yep|yup|sure|okay|ok|please|absolutely|definitely|certainly|of course|alright|and|but|so)\b[\s,;:!-]*)+/iu;
const NAME_WORD = /\b(?:renam\w*|relabel\w*|call\w*|name\w*)\b/iu;
const CHANGE = /\b(?:chang\w*|replace\w*|swap\w*|switch\w*)\b/iu;
const ACTION = /\b(?:renam\w*|relabel\w*|call\w*|chang\w*|replace\w*|swap\w*|switch\w*)\b/iu;
const TRACK = /\b(?:meters?|tracks?)\b/iu;
const CONN = '(?:->|=>|→|:|=|\\b(?:to|into|as|becomes?|should be|will be|called|named|be)\\b)';
const RESERVED = /\b(?:to|into|from|and|as|be|becomes?|called|named|rename|relabel|change|replace|switch|meter|meters|track|tracks)\b/iu;

const esc = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = value => {
    const name = String(value ?? '').trim().replace(/^[\u0022'“”‘’]+|[\u0022'“”‘’]+$/gu, '').replace(/[.,;:!?]+$/u, '').trim();
    if (!name || name.length > MAX || /[\r\n\t]/u.test(name) || RESERVED.test(name)) return null;
    if (!/^[\p{L}\p{M}\p{N}_'’\- ]+$/u.test(name)) return null;
    if (/^(?:yes|yeah|yep|yup|sure|okay|ok|please|no|nope|nah|never|none|nothing|neither)$/iu.test(name)) return null;
    return name;
};
const split = value => value.split(/\s*(?:,|;|\/|&|\band\b)\s*/iu).map(part => part.trim()).filter(Boolean);
const aliasesOf = meter => [...new Set([meter.name, DEFAULTS[meter.id], meter.id].map(value => String(value ?? '').trim().toLowerCase()).filter(Boolean))];
const aliasAlt = meters => [...new Set(meters.flatMap(aliasesOf))].sort((a, b) => b.length - a.length).map(esc).join('|');
const hasAlias = (text, alias) => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(alias)}(?![\\p{L}\\p{N}_])`, 'iu').test(text);

function mentionedMeters(text, meters) {
    return meters
        .map((meter, index) => ({ index, aliases: aliasesOf(meter) }))
        .filter(meter => meter.aliases.some(alias => hasAlias(text, alias)))
        .sort((a, b) => {
            const at = meter => Math.min(...meter.aliases.map(alias => {
                const match = text.match(new RegExp(`(?<![\\p{L}\\p{N}_])${esc(alias)}(?![\\p{L}\\p{N}_])`, 'iu'));
                return match ? match.index : Infinity;
            }));
            return at(a) - at(b);
        });
}

function isMeterQuestion(question, meters) {
    const text = `${question?.plain ?? ''}\n${question?.voiced ?? ''}`;
    if (!text.trim()) return false;
    const tracks = TRACK.test(text);
    if (!tracks && !mentionedMeters(text, meters).length) return false;
    return tracks ? NAME_WORD.test(text) || CHANGE.test(text) : ACTION.test(text);
}

function parseSourceList(text, meters) {
    const alt = aliasAlt(meters);
    if (!alt) return null;
    const match = text.match(new RegExp(`^((?:(?:${alt}))(?:(?:\\s*(?:,|;|\\/|&|\\band\\b)\\s*)?(?:${alt}))*)\\s*${CONN}\\s+(.+)$`, 'iu'));
    if (!match) return null;
    const found = [...match[1].matchAll(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alt})(?![\\p{L}\\p{N}_])`, 'giu'))].map(hit => {
        const key = hit[0].toLowerCase();
        const hits = meters.filter(meter => aliasesOf(meter).includes(key));
        return hits.length === 1 ? hits[0] : null;
    });
    const targets = split(match[2].replace(/[.!?]+$/u, '').trim()).map(clean);
    if (!found.length || found.some(item => !item || targets.length !== found.length) || targets.some(item => !item)) return null;
    if (new Set(found).size !== found.length) return null;
    const names = Array(meters.length).fill(null);
    found.forEach((meter, index) => { names[meters.indexOf(meter)] = targets[index]; });
    return { names };
}

function parsePairs(text, meters) {
    const alt = aliasAlt(meters);
    if (!alt) return null;
    const hits = [];
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alt})(?![\\p{L}\\p{N}_])\\s*${CONN}\\s+`, 'giu');
    for (const match of text.matchAll(re)) {
        const key = match[0].match(new RegExp(`^(?:${alt})`, 'iu'))?.[0]?.toLowerCase();
        const hitsMeter = meters.filter(meter => aliasesOf(meter).includes(key));
        if (hitsMeter.length !== 1) return null;
        hits.push({ index: match.index, end: match.index + match[0].length, meter: meters.indexOf(hitsMeter[0]) });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => a.index - b.index);
    const names = Array(meters.length).fill(null);
    const used = new Set();
    for (let i = 0; i < hits.length; i += 1) {
        const hit = hits[i];
        if (used.has(hit.meter)) return null;
        const next = hits[i + 1];
        let target = text.slice(hit.end, next ? next.index : text.length).replace(/[.!?]+$/u, '').trim();
        target = target.replace(/[\s,;/-]*(?:\b(?:and|then|but|while|please)\b)?[\s,;/-]*$/iu, '').trim();
        const name = clean(target);
        if (!name) return null;
        used.add(hit.meter);
        names[hit.meter] = name;
    }
    return used.size ? { names } : null;
}

function parseOrdered(text, question, meters) {
    let value = text.replace(/^(?:please\s+)?(?:change|rename|call|name|label|make|set|use|switch|replace|update)\b[^,;:\n]*?\b(?:to|into|as|be)\b\s*/iu, '').trim();
    value = value.replace(LEAD, '').trim();
    const targets = mentionedMeters(`${question?.plain ?? ''}\n${question?.voiced ?? ''}`, meters).map(item => item.index);
    const order = targets.length ? targets : meters.map((_, index) => index);
    const pieces = split(value);
    if (!pieces.length || pieces.length !== order.length) return null;
    const names = Array(meters.length).fill(null);
    for (let i = 0; i < order.length; i += 1) {
        const name = clean(pieces[i]);
        if (!name) return null;
        names[order[i]] = name;
    }
    return { names };
}

export function meterNamesForQuestion(question, meters) {
    if (!question || question.skipped || !Array.isArray(meters) || !meters.length) return null;
    const raw = String(question.answer ?? '').trim();
    if (!raw || !isMeterQuestion(question, meters)) return null;
    const text = raw.replace(LEAD, '').trim();
    if (!text || NEG.test(text) || NEG.test(raw)) return null;
    return parseSourceList(text, meters) ?? parsePairs(text, meters) ?? parseOrdered(text, question, meters);
}

const questionsOf = interview => (interview?.rounds ?? []).flatMap((round, ri) =>
    (round?.questions ?? []).map((question, qi) => ({ key: `${round?.id ?? `r${ri}`}:${question?.id ?? `q${qi}`}`, question })));

export function syncMeterNamesFromInterview(meters, interview, previousInterview = null, { onlyChanged = true } = {}) {
    const current = Array.isArray(meters) ? meters.map(meter => ({ ...meter })) : [];
    if (!current.length) return { meters: current, changed: false };
    const baseline = current.map(meter => ({ ...meter }));
    if (!previousInterview && current.some(meter => DEFAULTS[meter.id] !== undefined && meter.name !== DEFAULTS[meter.id])) {
        return { meters: current, changed: false };
    }
    const previousByKey = new Map(questionsOf(previousInterview).map(entry => [entry.key, entry.question]));
    let changed = false;
    for (const { key, question } of questionsOf(interview)) {
        const previous = previousByKey.get(key);
        if (onlyChanged && previous
            && Boolean(previous.skipped) === Boolean(question?.skipped)
            && String(previous.answer ?? '') === String(question?.answer ?? '')) continue;
        const parsed = meterNamesForQuestion(question, current);
        const prevParsed = previous ? meterNamesForQuestion(previous, baseline) : null;
        current.forEach((meter, index) => {
            const defaultName = DEFAULTS[meter.id] ?? null;
            const prevName = prevParsed?.names?.[index] ?? null;
            const nextName = parsed?.names?.[index] ?? null;
            if (!nextName) {
                if (prevName && defaultName && meter.name === prevName) {
                    meter.name = defaultName;
                    changed = true;
                }
                return;
            }
            if (meter.name === nextName) return;
            const untouchedDefault = (!meter.name || meter.name === defaultName) && !prevName;
            const wasDerived = Boolean(prevName && meter.name === prevName);
            if (untouchedDefault || wasDerived) {
                meter.name = nextName;
                changed = true;
            }
        });
    }
    return { meters: current, changed };
}
