import { hash, refKey, uniqueRefs } from './core.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fields = { entity: ['name', 'text', 'aliases', 'appearance', 'speech'], state: ['text'] };
const grammaticalWords = new Set(('a an and are as at be been being by for from had has have her here him his i in is it its of on or our she so than that the their them then there they this to was we were who with you your').split(' '));
const capitalisedNonNames = new Set(('A After Also An As At Before But For From He Her Here His I In It Later Meanwhile My Next On Once One She Since So That The Their Then There They This Though To Today Tomorrow Unless Until We When While With You').split(' '));
const canonical = value => value.normalize('NFKC').toLocaleLowerCase().replace(/[’‘]/g, '\'');
const words = value => canonical(value).match(/[\p{L}\p{N}]+/gu) || [];
const stem = word => word.length > 4 ? word.replace(/(?:ing|ed|s)$/u, '') : word;
export const claimTerms = value => words(value).filter(word => !grammaticalWords.has(word)).map(stem);
const normal = value => words(value).join(' ');
const suppliedText = value => typeof value === 'string' ? value.trim().slice(0, 4000) : '';
const textParts = value => suppliedText(value).split(/(?<=[.!?])\s+|\s*;\s*|\n+|,?\s+\b(?:who|which)\s+|,?\s+and\s+(?=(?:s?he|they|has|wears|carries|is|was|\p{L}{3,}ed)\b)/u)
    .map(part => part.trim()).filter(Boolean);
const currentParts = value => (value || '').split(/(?<=[.!?])\s+|\s*;\s*|\n+/u).map(part => part.trim()).filter(Boolean);
const uncertainty = /\b(?:allegedly|apparently|appears? to|believes?|claims? to|may|maybe|might|perhaps|possibly|reportedly|rumou?r|seems? to|supposedly|suspects?)\b/iu;
const separatePossessor = /^\s*s\s+(?:(?:elder|younger|older|little|twin|half)\s+)?(?:aunt|brother|cat|child|colleague|cousin|daughter|dog|father|friend|grandmother|grandfather|horse|husband|mate|mother|partner|sibling|sister|son|uncle|wife)\b/u;

export function namedIn(text, name) {
    return Boolean(name && (' ' + normal(text) + ' ').includes(' ' + normal(name) + ' '));
}

function nameOffset(text, name) {
    return (' ' + normal(text) + ' ').indexOf(' ' + normal(name) + ' ');
}

function selectedRef(ref, sources) {
    const sourceId = typeof ref === 'string' ? ref.split('@')[0] : ref?.id;
    const source = sources.get(sourceId);
    if (!source) return null;
    const revision = typeof ref === 'string' ? ref.split('@')[1] : ref.revision;
    return revision === undefined || String(revision) === String(source.revision) ? source : null;
}

/** The excerpt must be contiguous and unique among the passages it could cite. */
export function exactPassage(sources, { ref, quote }) {
    if (typeof quote !== 'string' || quote.trim().length < 3 || quote.length > 2000) return null;
    const bound = ref === undefined || ref === null ? [...sources.values()] : [selectedRef(ref, sources)].filter(Boolean);
    const match = bound.flatMap(source => {
        const start = source.text.indexOf(quote);
        if (start < 0 || source.text.indexOf(quote, start + quote.length) >= 0) return [];
        const preceding = source.text[start - 1];
        const following = source.text[start + quote.length];
        if ((/[\p{L}\p{N}]/u.test(quote[0]) && preceding && /[\p{L}\p{N}]/u.test(preceding))
            || (/[\p{L}\p{N}]/u.test(quote.at(-1)) && following && /[\p{L}\p{N}]/u.test(following))) return [];
        return [{ source, text: quote, start }];
    });
    return match.length === 1 ? match[0] : null;
}

const partsAt = text => [...text.matchAll(/[^.!?;\n]+[.!?]?/gu)].map(match => ({
    text: match[0].trim(), start: match.index + match[0].length - match[0].trimStart().length,
}));

function mentions(text, names, otherNames) {
    const own = names.map(name => ({ name, offset: nameOffset(text, name) })).filter(item => item.offset >= 0);
    const candidates = [...text.matchAll(/\b\p{Lu}\p{Ll}{1,}\b/gu)].map(match => match[0]);
    const possibleNames = candidates.filter(name => !capitalisedNonNames.has(name) && !names.some(ownName => namedIn(ownName, name)));
    const others = [...otherNames, ...possibleNames].map(name => nameOffset(text, name)).filter(offset => offset >= 0);
    return { own, others };
}

function attributed(claim, text, source, prior, { entityId, names, otherNames }) {
    const targetNames = claim.field === 'aliases' ? [...names, claim.value] : names;
    const { own, others } = mentions(text, targetNames, otherNames);
    const normalized = ' ' + normal(text) + ' ';
    const anchored = own.filter(item => names.some(name => namedIn(item.name, name))).some(({ name, offset }) => {
        const end = Math.min(...others.filter(other => other > offset), normalized.length);
        const local = normalized.slice(offset + normal(name).length + 1, end);
        // A nearer named character takes over the clause. An intervening pronoun after two names is ambiguous.
        return !separatePossessor.test(local) && supportsWords(claim, local, names)
            && !(others.some(other => other < offset) && /^\s*(?:and |that )?(?:s?he|they|her|his|their)\b/iu.test(local));
    });
    if (anchored) return true;
    if (own.length || others.length) return false;
    // In a quoted first-person passage the speaker may be the only explicit subject.
    if (source.entityId === entityId && source.type === 'character') return true;
    if ((source.entityId === entityId || (source.isPlayer && entityId === 'player') || names.some(name => namedIn(source.speaker || '', name)))
        && /\b(?:I|my|me|mine)\b/u.test(text)) return true;
    if (!/^\s*["“*]*(?:s?he|they|her|his|their)\b/iu.test(text) || !prior) return false;
    const previous = mentions(prior, names, otherNames);
    return previous.own.length > 0 && !previous.others.length;
}

function containsTerms(terms, text) {
    const evidence = new Set(claimTerms(text));
    return terms.every(term => evidence.has(term));
}

function supportsWords(claim, text, names) {
    if (/\b(?:never|not|no longer)\b/iu.test(text) && !/\b(?:never|not|no longer)\b/iu.test(claim.value)) return false;
    if (uncertainty.test(text) && !uncertainty.test(claim.value)) return false;
    const personalTerms = new Set(names.flatMap(claimTerms));
    const terms = claimTerms(claim.value).filter(term => !personalTerms.has(term));
    return terms.length > 0 && containsTerms(terms, text);
}

function supports(claim, passage, subject) {
    const { source, text } = passage;
    if (claim.field === 'name') return namedIn(text, claim.value);
    if (claim.field === 'aliases' && !/\b(?:called|nickname|alias|known as|goes by|call me|call her|call him|call them)\b/iu.test(text)) return false;
    return supportsWords(claim, text, subject.names) && attributed(claim, text, source, passage.prior, subject);
}

const unwrapHandover = text => text.trim().replace(/^["'“”‘’«»‹›*_]+|["'“”‘’«»‹›*_]+$/gu, '').trim();
const dialogueClosers = new Map([['"', '"'], ['\'', '\''], ['“', '”'], ['‘', '’'], ['«', '»'], ['‹', '›']]);

function insideDialogue(text, end) {
    const closing = [];
    for (const mark of text.slice(0, end).matchAll(/["'“”‘’«»‹›]/gu)) {
        const quote = mark[0];
        const afterWord = /[\p{L}\p{M}\p{N}]/u.test(text[mark.index - 1] || '');
        if (/['’]/u.test(quote) && afterWord && /^(?:[\p{L}\p{M}\p{N}]|\s+\p{Ll})/u.test(text.slice(mark.index + 1))) continue;
        if (closing.at(-1) === quote) closing.pop();
        else if (dialogueClosers.has(quote) && (quote !== '\'' || !afterWord)) closing.push(dialogueClosers.get(quote));
    }
    return closing.length > 0;
}

function handoverGiver(text, actor) {
    const escaped = actor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.match(new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '\\s+(?:(?:already|had|has|have|just)\\s+)*(?:give[ns]?|gave|hand(?:s|ed)?)\\s+', 'iu'));
}

function handover(text, actors, witnesses = []) {
    const unwrapped = unwrapHandover(text);
    const sentence = unwrapped.replace(/\.$/u, '');
    if (/[,:;.!?\n]/u.test(sentence) || uncertainty.test(sentence)
        || /\b(?:and|although|but|because|deni(?:es|ed)|different|if|instead of|never|no one|nobody|not|or|other|pretend\p{L}*|then|unless|whereas|while|who|which|wrong)\b|n['’]t\b/iu.test(sentence)) return null;
    for (const actor of actors) {
        const match = handoverGiver(sentence, actor);
        if (!match) continue;
        const prefix = sentence.slice(0, match.index).trim();
        const witness = prefix.match(/^(.+)\s+(?:observ(?:ed|es)|saw|sees|watch(?:ed|es)|witness(?:ed|es))$/iu)?.[1];
        if (prefix && !witnesses.some(name => witness && normal(witness) === normal(name))) continue;
        const tail = sentence.slice(match.index + match[0].length);
        const to = tail.match(/^(.+?)\s+to\s+(\p{Lu}[\p{L}\p{M}'’-]*(?:\s+\p{Lu}[\p{L}\p{M}'’-]*)*)(.*)$/u);
        const direct = tail.match(/^(\p{Lu}[\p{L}\p{M}'’-]*(?:\s+\p{Lu}[\p{L}\p{M}'’-]*)*)\s+(.+)$/u);
        if (!to && !direct) continue;
        const detail = normal(to ? to[1] + to[3] : direct[2]);
        if (detail) return { actor, offset: text.indexOf(unwrapped) + match.index, recipient: normal(to ? to[2] : direct[1]), detail };
    }
    return null;
}

/** Null leaves ordinary claims to the regular grounding rules. A recognised handover must verify as a whole. */
function supportsPlayerHandover(claim, { text, source, start }, subject, kind) {
    if (kind !== 'state' || claim.field !== 'text' || subject.entityId !== 'player' || source.type !== 'chat') return null;
    const names = [...subject.names, ...(source.isPlayer && source.speaker ? [source.speaker] : [])];
    const value = unwrapHandover(claim.value);
    if (!names.some(name => handoverGiver(value, name)?.index === 0)) return null;
    const expected = handover(claim.value, names);
    if (!expected) return false;
    const witnesses = [...subject.otherNames, ...(!source.isPlayer && source.speaker ? [source.speaker] : [])]
        .filter(name => !names.some(actor => normal(actor) === normal(name)));
    const observed = handover(text, [...names, ...(source.isPlayer ? ['I'] : [])], witnesses);
    if (!observed || observed.recipient !== expected.recipient || observed.detail !== expected.detail) return false;
    // The first person in another character’s dialogue does not inherit the role of the posting account.
    return normal(observed.actor) !== 'i' || (source.isPlayer && !insideDialogue(source.text, start + observed.offset));
}

function attributedTrackerText(source, { entityId, names, otherNames }) {
    if (source.entityId !== entityId && !names.some(name => namedIn(source.speaker || '', name))) return [];
    const sections = source.text.matchAll(/(?:^|\n)\[Tracker output: [^\]]+\]\n([\s\S]*?)(?=\n\[Tracker output: |$)/gu);
    const person = /\b(\p{Lu}\p{Ll}+)\s+(?:carries|gets|has|holds|is|keeps|picks|pockets|puts|stands|takes|was|wears)\b/gu;
    const namedOwner = /\b(?:Name|Owner|Subject):\s*(\p{Lu}\p{Ll}+)\b/gu;
    return [...sections].flatMap(match => partsAt(match[1]).map(part => part.text)).filter(part => {
        const explicit = [...part.matchAll(person), ...part.matchAll(namedOwner)].map(([, name]) => name)
            .filter(name => !capitalisedNonNames.has(name));
        return explicit.every(name => names.some(own => namedIn(own, name))) && !otherNames.some(name => namedIn(part, name));
    });
}

function supportsReplacement(claim, evidence, names) {
    if (!claim.replaces) return true;
    if (claim.field === 'name' || claim.field === 'aliases') return namedIn(evidence, claim.replaces);
    const personal = new Set(names.flatMap(claimTerms));
    const oldTerms = claimTerms(claim.replaces).filter(term => !personal.has(term));
    const newTerms = new Set(claimTerms(claim.value).filter(term => !personal.has(term)));
    if (oldTerms.filter(term => newTerms.has(term)).length >= 2) return true;
    if (oldTerms.length && containsTerms(oldTerms, evidence)) return true;
    const isLocation = value => /\b(?:arriv\p{L}* at|is (?:at|in|near|inside|outside)|went to|moved to)\b/iu.test(value);
    return isLocation(claim.replaces) && isLocation(claim.value);
}

function legacyPassages(source) {
    // An explicit quote is already a bounded span. Old outputs cite a whole post, so test one sentence at a time.
    const parts = partsAt(source.text);
    return parts.map((part, index) => ({ ...part, source, prior: parts[index - 1]?.text }));
}

function claimEvidence(claim, sources, subject, kind) {
    if (claim.quote) {
        const passage = exactPassage(sources, claim);
        if (!passage) return null;
        if (!supportsReplacement(claim, passage.text, subject.names)) return null;
        const parts = legacyPassages(passage.source);
        const handover = supportsPlayerHandover(claim, passage, subject, kind);
        if (handover !== null) return handover && parts.some(part => part.text.includes(passage.text)
            && supportsPlayerHandover(claim, part, subject, kind)) ? passage.source : null;
        if (kind === 'state' && attributedTrackerText(passage.source, subject).some(text => text.includes(passage.text))
            && supportsWords(claim, passage.text, subject.names)) return passage.source;
        return parts.some(part => {
            // Use the excerpt for evidence. Use the containing sentence to catch a mistaken speaker or named subject.
            const excerpt = part.text.includes(passage.text) ? passage.text : passage.text.includes(part.text) ? part.text : '';
            if (!excerpt) return false;
            if (claim.field !== 'name' && !attributed(claim, part.text, part.source, part.prior, subject)) return false;
            return supports(claim, { ...passage, text: excerpt, prior: part.prior }, subject);
        }) ? passage.source : null;
    }
    for (const ref of claim.refs || []) {
        const source = selectedRef(ref, sources);
        if (!source) continue;
        const parts = legacyPassages(source);
        if (supportsPlayerHandover(claim, { text: '', source, start: 0 }, subject, kind) !== null) {
            if (parts.some(passage => supportsPlayerHandover(claim, passage, subject, kind))) return source;
            continue;
        }
        if (parts.some(passage => supports(claim, passage, subject))) return source;
        // Legacy tracker summaries can combine an explicitly attributed inventory with the scene's reported location.
        if (kind === 'state' && supportsWords(claim, attributedTrackerText(source, subject).join('\n'), subject.names)) return source;
    }
    return null;
}

function requestedClaims(proposed) {
    const explicit = Array.isArray(proposed.claims) ? proposed.claims.slice(0, 60).flatMap(claim => {
        if (!claim || !fields[proposed.kind].includes(claim.field)) return [];
        const value = suppliedText(claim.value);
        return value ? [{ field: claim.field, value, ref: claim.ref, quote: suppliedText(claim.quote), replaces: suppliedText(claim.replaces) }] : [];
    }) : [];
    return [...explicit, ...fields[proposed.kind].flatMap(field => {
        if (explicit.some(claim => claim.field === field)) return [];
        const value = proposed[field];
        const parts = field === 'aliases' ? (Array.isArray(value) ? value.slice(0, 20).map(suppliedText) : [])
            : field === 'name' ? [suppliedText(value)] : textParts(value);
        return parts.filter(Boolean).map(value => ({ field, value, refs: proposed.claimRefs, quote: suppliedText(proposed.evidenceText) }));
    })];
}

function quotedIntroduction(proposed, claims, sources) {
    if (typeof proposed.name !== 'string') return null;
    const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const initialName = proposed.name.match(/^(\p{Lu}[\p{L}\p{M}'’-]*(?:\s+\p{Lu}[\p{L}\p{M}'’-]*)*)/u)?.[1];
    const idName = proposed.entityId?.split(':').at(-1)?.replaceAll('-', ' ');
    const candidateNames = [...new Set([proposed.name, initialName, idName].filter(name => name && !capitalisedNonNames.has(name)))];
    const presentedName = /\b(?:appelle|appelez|call me|called|identifi\p{L}*|introduc\p{L}*|known as|my name is|name[ds]?|nouvelle|présent\p{L}*|sign\p{L}*)\b/iu;
    let identity = null;
    for (const claim of claims) {
        if (!['name', 'text'].includes(claim.field)) continue;
        const passage = exactPassage(sources, claim);
        const name = passage && candidateNames.map(value => passage.text.match(new RegExp('(?<![\\p{L}\\p{N}])' + escaped(value) + '(?![\\p{L}\\p{N}])', 'iu'))?.[0])
            .find(Boolean);
        if (!name) continue;
        const introduction = new RegExp(escaped(name) + ',\\s+[^.,;!?\\n]+', 'iu');
        const description = passage.text.match(introduction)?.[0];
        if (description) return { source: passage.source, name, text: description };
        if (presentedName.test(passage.text)) return { source: passage.source, name, text: passage.text };
        identity ??= { source: passage.source, name };
    }
    return identity;
}

function sameDescription(left, right) {
    return left && right && claimTerms(left).join(' ') === claimTerms(right).join(' ');
}

function applyClaim(candidate, claim) {
    const { field, value, replaces } = claim;
    const current = candidate[field];
    if (field === 'name') {
        if (current && normal(current) !== normal(replaces || '')) return false;
        candidate.name = value;
        return true;
    }
    const items = field === 'aliases' ? [...(current || [])] : currentParts(current);
    const index = replaces ? items.findIndex(item => normal(item) === normal(replaces)) : -1;
    if (replaces && index < 0) return false;
    if (field !== 'aliases') {
        const capitalised = value[0].toLocaleUpperCase() + value.slice(1);
        const punctuated = /[.!?][”"'’»)]*$/u;
        const sentence = punctuated.test(capitalised) ? capitalised : capitalised + '.';
        if (index >= 0) candidate[field] = current.replace(items[index], () => sentence);
        else candidate[field] = [current && (punctuated.test(current) ? current : current + '.'), sentence].filter(Boolean).join(' ');
        return true;
    }
    if (index < 0) items.push(value);
    else items[index] = value;
    candidate[field] = items;
    return true;
}

export function acceptedNpcClaim(record, { field, value }) {
    const current = record?.[field];
    const values = field === 'name' ? [current] : field === 'aliases' ? (current || []) : currentParts(current);
    return values.some(item => item && normal(item) === normal(value));
}

export function groundNpcProposal(proposed, previous, sources, { names, otherNames }) {
    const candidate = { ...proposed, name: previous?.name, text: previous?.text, aliases: previous?.aliases,
        appearance: previous?.appearance, speech: previous?.speech };
    const accepted = [];
    const unresolved = [];
    const claims = requestedClaims(proposed);
    if (proposed.kind === 'entity' && !candidate.name) {
        const introduction = quotedIntroduction(proposed, claims, sources);
        if (introduction) {
            candidate.name = introduction.name;
            if (introduction.text) applyClaim(candidate, { field: 'text', value: introduction.text });
            accepted.push({ id: introduction.source.id, revision: introduction.source.revision });
        }
    }
    for (const requested of claims) {
        // A model can put the whole introduction in the name field. Keep the attested name and assess the gloss as prose.
        const gloss = requested.field === 'name' && candidate.name && !requested.replaces && normal(requested.value) !== normal(candidate.name)
            && namedIn(requested.value, candidate.name);
        const claim = gloss ? { ...requested, field: 'text' } : requested;
        if (gloss && sameDescription(candidate.text, claim.value)) continue;
        if (acceptedNpcClaim(candidate, claim)) continue;
        const groundedNames = candidate.name && !names.includes(candidate.name) ? [...names, candidate.name] : names;
        const source = claimEvidence(claim, sources, { entityId: proposed.entityId, names: groundedNames, otherNames }, proposed.kind);
        if (source && applyClaim(candidate, claim)) accepted.push({ id: source.id, revision: source.revision });
        else unresolved.push(claim);
    }
    if (proposed.kind === 'entity' && !candidate.name) {
        // An attributed detail still needs an established identity before it can be saved.
        return { candidate: null, unresolved: claims };
    }
    if (proposed.kind === 'entity' && !candidate.text && candidate.name) candidate.text = candidate.name;
    if (!accepted.length) return { candidate: null, unresolved };
    candidate.refs = uniqueRefs([...(previous?.refs || []), ...accepted]);
    candidate.evidenceRefs = uniqueRefs([...(previous?.evidenceRefs || []), ...proposed.evidenceRefs.filter(ref => accepted.some(source => refKey(ref) === refKey(source)))]);
    candidate.significance = candidate.evidenceRefs.length ? (proposed.significance || previous?.significance || 'low') : 'low';
    candidate.subjectIds = previous?.subjectIds ?? proposed.subjectIds;
    candidate.dependencies = uniqueDependencies([...(previous?.dependencies || []), ...proposed.dependencies]);
    candidate.status = previous?.status || candidate.status;
    candidate.isCharacter = previous?.isCharacter ?? proposed.isCharacter;
    return { candidate, unresolved };
}

const uniqueDependencies = dependencies => [...new Map(dependencies.map(item => [item.id + '@' + item.version, item])).values()];

export function pendingNpcClaim(proposed, claim, active) {
    const { id: recordId, entityId, kind, name, isCharacter, subjectIds } = proposed;
    const { field, value, replaces } = claim;
    return {
        kind: 'npc_claim', recordId, key: hash(['npc_claim', recordId, field, normal(value), normal(replaces || '')]),
        proposal: { id: recordId, entityId, kind, name, isCharacter, subjectIds, active, claim: { field, value, replaces } },
        reason: uiText('The cited passage did not establish this detail for the proposed character.'),
    };
}

/** Keep a quoted line attached to its actor, even when the posting character narrates several people. */
export function eventSpeechAttribution(proposed, sources, entities) {
    if (typeof proposed.text !== 'string') return true;
    const names = [...new Set(entities.filter(item => item.kind === 'entity').flatMap(item => [item.name, ...(item.aliases || [])]).filter(Boolean))];
    return [...proposed.text.matchAll(/["“]([^"”]{12,})["”]/gu)].every(quote => {
        const prefix = proposed.text.slice(0, quote.index).split(/(?<=[.!?;])\s+/u).at(-1);
        if (!/\b(?:added|answered|murmured|replied|said|says|spoke|told|whispered)\b/iu.test(prefix)) return true;
        const owner = names.filter(name => namedIn(prefix, name)).sort((a, b) => nameOffset(prefix, b) - nameOffset(prefix, a))[0];
        if (!owner) return true;
        const value = quote[1].replace(/[,.!?]$/u, '');
        const refs = new Set(proposed.refs.map(refKey));
        const alternatives = names.filter(name => name !== owner);
        return [...sources.values()].filter(source => refs.has(refKey(source))).some(source => {
            const passages = legacyPassages(source);
            return passages.some(({ text, prior }) => {
                if (!text.includes(value)) return false;
                const before = text.slice(0, text.indexOf(value));
                const after = text.slice(text.indexOf(value) + value.length);
                const actor = mentions(before + after, [owner], alternatives);
                if (actor.own.length && !actor.others.length) return true;
                if (actor.others.length || !prior) return false;
                const previous = mentions(prior, [owner], alternatives);
                return previous.own.length > 0 && !previous.others.length;
            });
        });
    });
}
