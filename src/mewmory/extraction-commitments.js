import { hash, refKey } from './core.js';
import { claimTerms, exactPassage, namedIn } from './extraction-claims.js';

const OPEN_STATUSES = new Set(['active', 'uncertain']);
const OBLIGATION = /\b(?:agreed|agreement|arranged|bound|deal|duty|entrusted|guaranteed|must|oblig(?:ation|ed)|owe[sd]?|pledge[ds]?|promise[ds]?|shall|swore|sworn|took an oath|undertook|vowed|will|word)\b/iu;
const DEFERRED = /\b(?:after|before|by dawn|deadline|each|every|next|later|morning|night|tomorrow|until|week|whenever)\b/iu;
const LASTING_STAKE = /\b(?:arrangement|contract|debt|each|every|in exchange|installments?|oath|owed|pledged|rent|repay|treaty|wager|whenever)\b/iu;
const ROUTINE = /\b(?:bill|breakfast|café|coffee|dessert|dinner|drink|food|lunch|meal|menu|order(?:ed|ing)?|salad|sandwich|serve[ds]?|soup|soupe|tea|water)\b/iu;
const TRANSFER = /\b(?:deliver(?:s|ed)|gave|gives?|hand(?:s|ed)|pass(?:es|ed)|place[ds]?(?=[^.!?;]{0,120}\bin(?:to)?\s+[^.!?;]{1,45}\bhands\b)|return(?:s|ed)|sent)\b/iu;
const RECEIPT = /\b(?:breaks? the seal|broke the seal|opened|opens?|receiv(?:es|ed))\b/iu;
const MEAL_COMPLETE = /\b(?:ate|eaten|finish(?:ed|es)|paid|pay[\s\S]{0,24}(?:tab|bill)|serve[ds])\b/iu;
const CANCELLED = /\b(?:annul\p{L}*|cancel\p{L}*|call(?:ed|s) (?:it |the\s+\w+\s+)?off|dispens\p{L}*|n['’]a plus besoin|no (?:longer|need to)|release[ds]?|rescinded|withdr(?:aw[ns]?|ew))\b/iu;
const FUTURE = /\b(?:beg(?:an|in|un)|consider(?:s|ed)?|could|compte\s+\p{L}+|if|imagin(?:ed|es)|intends? to|is going to|might|plan(?:s|ned)? to|promise[ds]? to|soon|start(?:s|ed)|trying|va\s+\p{L}+(?:er|ir|re)|will|would)\b/iu;
const NEGATIVE = /\b(?:dément\p{L}*|deni(?:ed|es)|different|disput(?:ed|es)|imagina(?:ry|tion)|jamais|never|nie|nicht|not|nothing|other|pas|still waiting|wrong)\b|n['’]t\b/iu;
const CONTRADICTION = /\b(?:dément\p{L}*|deni(?:ed|es)|did(?:n['’]t| not)|disput(?:ed|es)|has(?:n['’]t| not)|jamais|never|nie|nicht|not yet|pas|still (?:in|waiting)|wrong)\b/iu;
const HANDOFF_ACTION = /\b(?:carry|deliver|give|hand|pass|return|send|take)\b/iu;
const RECIPIENT = /\b(?:to|for)\s+(\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*)/u;
const RECIPIENT_HANDS = /\b(?:in|into)\s+(\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*)['’]s hands\b/u;
const POSSESSION = /([\p{L}-]+)['’]s\s+([^.!?;,]+?)(?=\s+(?:after|at|before|by|for|from|in|later|next|to|tomorrow|until|when)\b|[.!?;,]|$)/gu;
const SPECULATION = /\b(?:claimed without proof|consider(?:s|ed)?|debat(?:es|ed)|envisage\w*|heard a rumour|hypothesi[sz]\w*|if|imagina(?:it|ire)|imagine[ds]?|might|peut-être|perhaps|pretend(?:s|ed)|thought about)\b/iu;
const FIRST_PERSON = /^(?:i|i['’]ll|i['’]ve|j['’]|je|io|ich|eu|yo)$/iu;
const IRREGULAR = new Map(Object.entries({ brought: 'bring', bought: 'buy', built: 'build', came: 'come', did: 'do', drew: 'draw', found: 'find', gave: 'give', got: 'get', made: 'make', paid: 'pay', ran: 'run', sang: 'sing', said: 'say', sent: 'send', sold: 'sell', sung: 'sing', took: 'take', went: 'go', won: 'win', wrote: 'write' }));
const INFLECTION_ENDINGS = ['ing', 'ed', 'en', 'er', 'ir', 're', 'e', 'es', 'ez', 's'];

const ACTION_WORDS = new Set(('agre agreed arrange bring buy cancel carry commit deal deliver do eat fetch fill find finish fix get give go hand keep leave make meet must oblig order owe paid pass pay pick plan pledg promis promise receive release repair repay replac reserv return send serve set show sign swear take tell travel undertook unlock visit vow vowed wait walk will withdr would write').split(' '));
const TIMING_WORDS = new Set(('after before dawn day deadline each every later minute morn next night noon now today tomorrow tonight until week whenever').split(' '));
const WEAK_CUES = new Set(('action appearance back came clear come could far future got just left look made mean new open part place really right s said scene small stood sure turn went wish').split(' '));
const occurred = source => source.type === 'chat' && Number.isFinite(source.sequence);
const orderAnchor = text => ROUTINE.test(text) && /\b(?:asks? for|bought|menu|order(?:s|ed)?|serve[ds]?)\b/iu.test(text) && !LASTING_STAKE.test(text);
const coreTerms = value => claimTerms(value || '').filter(term => !ACTION_WORDS.has(term) && !TIMING_WORDS.has(term) && !WEAK_CUES.has(term));
const cleanTerms = values => new Set(values.flatMap(coreTerms));
const overlapping = (terms, candidates) => [...terms].filter(term => candidates.has(term));

const lexicalWords = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const grammaticalTarget = word => /^(?:a|an|ce|ces|cette|de|der|die|du|la|le|les|that|the|these|this|those)$/u.test(word);

function hasTarget(quote, target) {
    const later = new Set(lexicalWords(quote));
    const expected = lexicalWords(target).filter(word => !grammaticalTarget(word));
    return expected.length && expected.every(word => later.has(word));
}
function actionMatches(opening, completed) {
    const variants = word => [word, ...INFLECTION_ENDINGS.filter(ending => word.endsWith(ending) && word.length > ending.length + 2)
        .map(ending => word.slice(0, -ending.length))];
    const roots = value => lexicalWords(value).map(word => IRREGULAR.get(word) || word).flatMap(variants).flatMap(variants)
        .filter(word => word.length > 2 && !grammaticalTarget(word));
    const observed = new Set(roots(completed));
    return roots(opening).some(word => observed.has(word));
}

function verifiedSpans(quote, evidence, fields) {
    const spans = fields.map(field => {
        const text = evidence?.[field];
        if (typeof text !== 'string' || !text.trim() || text.length > 160) return null;
        return quote.includes(text) ? [field, text] : null;
    });
    if (spans.some(span => !span)) return null;
    return Object.fromEntries(spans);
}

function speakerMatches(source, owners, ownerId) {
    return ownerId === 'player' ? source.isPlayer === true : owners.some(name => namedIn(source.speaker || '', name));
}

function proofActor(quote, spans, source, owners, ownerId) {
    const start = quote.indexOf(spans.actorQuote);
    const action = quote.indexOf(spans.actionQuote, start + spans.actorQuote.length);
    if (action < 0) return false;
    const nearby = quote.slice(start + spans.actorQuote.length, action);
    if (/[.!?;]|\p{Lu}\p{Ll}+/u.test(nearby)) return false;
    return owners.some(name => namedIn(spans.actorQuote, name)) || (FIRST_PERSON.test(spans.actorQuote) && speakerMatches(source, owners, ownerId));
}

function knownNames(record, records) {
    return [...new Set(records.filter(item => item.kind === 'entity' && [record.ownerId, ...record.subjectIds || []].includes(item.entityId))
        .flatMap(item => [item.name, ...item.aliases || []]).filter(Boolean))];
}

function ownerNames(record, records) {
    if (!record.ownerId) return (record.text.match(/^(\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*)\s/u) || []).slice(1)
        .filter(name => !/^(?:A|An|He|I|It|She|The|They|We|You)$/u.test(name));
    return [...new Set([...knownNames({ ...record, subjectIds: [] }, records), record.ownerId.split(':').at(-1)].filter(Boolean))];
}

export function selectCommitments(records, scene) {
    const query = scene.map(source => source.speaker + '\n' + source.text).join('\n');
    const terms = cleanTerms([query]);
    const ranked = records.filter(record => record.kind === 'commitment' && OPEN_STATUSES.has(record.status) && !record.authorOverride)
        .map(record => {
            const cues = cleanTerms(record.triggerTerms || []);
            const action = cleanTerms([record.text]);
            const names = knownNames(record, records);
            const score = overlapping(cues, terms).length * 3 + overlapping(action, terms).length
                + names.filter(name => namedIn(query, name)).length * 2;
            return { record, score };
        }).sort((a, b) => b.score - a.score || b.record.asOf - a.record.asOf);
    const specific = ranked.filter(entry => entry.score > 0).slice(0, 6);
    const recent = ranked.filter(entry => !specific.includes(entry)).sort((a, b) => b.record.asOf - a.record.asOf)
        .slice(0, Math.min(2, 6 - specific.length));
    return [...specific, ...recent].map(({ record }) => record);
}

function evidenceFrom(proposed, sources) {
    if (proposed.opening) return [exactPassage(sources, proposed.opening)].filter(Boolean);
    // A legacy opening may cite a passage with no quote. It still has to carry the undertaking.
    const refs = new Set(proposed.refs.map(refKey));
    return [...sources.values()].filter(source => refs.has(refKey(source)))
        .flatMap(source => clauses(source.text).map(text => ({ source, text })));
}

const clauses = text => text.split(/(?<=[.!?;])\s+|\n+/u).map(value => value.trim()).filter(Boolean);

function containingProse({ source, text, start }) {
    const matches = [...source.text.matchAll(/[^.!?;\n]+[.!?;]?/gu)].filter(match => match.index < start + text.length && match.index + match[0].length > start);
    return matches.length ? source.text.slice(matches[0].index, matches.at(-1).index + matches.at(-1)[0].length).trim() : '';
}

function actingSubject(context, source, owners, ownerId) {
    const preceding = context.trim();
    if (/(?:^|[^\p{L}\p{N}])I(?:['’]ve)?(?:\s+(?:already|have|just))?$/u.test(preceding)
        && speakerMatches(source, owners, ownerId)) return true;
    return owners.some(name => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?:\\s+(?:already|had|has|have|just|then))?$', 'iu').test(preceding);
    });
}

function actorIn(text, source, owners, action, ownerId) {
    return [...text.matchAll(new RegExp(action.source, action.flags + 'g'))]
        .some(occurrence => actingSubject(text.slice(0, occurrence.index), source, owners, ownerId));
}

function transferTarget(text) {
    const recipient = text.match(RECIPIENT_HANDS) || text.match(RECIPIENT);
    if (recipient) return { name: recipient[1], object: text.slice(0, recipient.index).trim() };
    const direct = text.match(/^\s+(\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*)(?=\s+(?:a|an|her|his|my|our|the|their|this|your)\b)/u);
    return direct ? { name: direct[1], object: text.slice(direct[0].length).trim() } : { object: text.trim() };
}

function openingHandoff(quote, actionQuote, stakeQuote) {
    const action = actionQuote.match(HANDOFF_ACTION);
    if (!action) return null;
    const afterAction = quote.slice(quote.indexOf(actionQuote) + action.index + action[0].length);
    const stake = afterAction.indexOf(stakeQuote);
    const recipient = transferTarget(stake >= 0 ? afterAction.slice(0, stake) : afterAction);
    return recipient.name ? recipient : null;
}

export function commitmentOpening(proposed, sources, records) {
    if (!OPEN_STATUSES.has(proposed.status || 'active')) return null;
    const action = typeof proposed.action === 'string' ? proposed.action.trim() : proposed.text;
    if (typeof proposed.text !== 'string' || typeof action !== 'string') return null;
    if (orderAnchor(proposed.text) && !LASTING_STAKE.test(proposed.text)) return null;
    const owners = ownerNames(proposed, records);
    if (proposed.opening?.actorQuote !== undefined || proposed.opening?.stakeQuote !== undefined) {
        const passage = exactPassage(sources, proposed.opening);
        if (!passage || !occurred(passage.source)) return null;
        const spans = verifiedSpans(passage.text, proposed.opening, ['actorQuote', 'actionQuote', 'targetQuote', 'stakeQuote']);
        const sentence = containingProse(passage);
        if (!spans || !sentence || !proofActor(passage.text, spans, passage.source, owners, proposed.ownerId) || !proposed.ownerId
            || NEGATIVE.test(sentence) || SPECULATION.test(sentence) || (ROUTINE.test(sentence) && !LASTING_STAKE.test(sentence) && !DEFERRED.test(sentence))) return null;
        const refs = { id: passage.source.id, revision: passage.source.revision };
        const object = openingHandoff(passage.text, spans.actionQuote, spans.stakeQuote)?.object || spans.targetQuote;
        const faithfulSummary = owners.some(owner => namedIn(proposed.text, owner))
            && hasTarget(proposed.text, object) && actionMatches(spans.actionQuote, proposed.text);
        const text = faithfulSummary ? proposed.text : (FIRST_PERSON.test(spans.actorQuote) ? passage.source.speaker + ': ' : '') + passage.text;
        return { source: passage.source, text, proof: { ref: refs, quote: passage.text, ownerId: proposed.ownerId, ...spans } };
    }
    const actionTerms = claimTerms(action);
    const anchors = coreTerms(action).filter(term => !cleanTerms(owners).has(term));
    const candidate = evidenceFrom(proposed, sources).find(({ source, text }) => {
        if (!occurred(source) || !actorIn(text, source, owners, OBLIGATION, proposed.ownerId)) return false;
        if (!clauses(source.text).some(value => value.includes(text) && !/\b(?:consider(?:s|ed)?|if|imagine[ds]?|might|not|never|perhaps)\b/iu.test(value))) return false;
        if (ROUTINE.test(text) && !LASTING_STAKE.test(text) && !DEFERRED.test(text)) return false;
        if (!DEFERRED.test(text) && !LASTING_STAKE.test(text) && !/\b(?:agreed|guaranteed|must|promise[ds]?|swore|vowed)\b/iu.test(text)) return false;
        const exact = new Set(claimTerms(text));
        return anchors.length > 0 && anchors.every(term => exact.has(term))
            && actionTerms.some(term => ACTION_WORDS.has(term) && exact.has(term));
    });
    return candidate ? { source: candidate.source } : null;
}

function commitmentTarget(record, records) {
    const owners = ownerNames(record, records);
    const proof = record.commitmentProof;
    const sourceText = proof?.quote || record.text;
    const possession = [...sourceText.matchAll(POSSESSION)].filter(([, name]) => !owners.some(owner => namedIn(name, owner)))
        .map(([, name, object]) => ({ name, terms: coreTerms(object) }));
    const opening = proof && openingHandoff(sourceText, proof.actionQuote, proof.stakeQuote);
    const recipient = opening?.name || sourceText.match(RECIPIENT)?.[1];
    // Indexed subjects can include a witness or confidant. Only people tied to the action must be present in its outcome.
    const targetText = proof ? (opening?.object || proof.targetQuote) : sourceText;
    const participants = [...new Set([recipient, ...possession.map(item => item.name),
        ...knownNames(record, records).filter(name => !owners.includes(name) && namedIn(targetText, name))].filter(Boolean))];
    const excluded = cleanTerms([...participants, ...owners]);
    const cueTerms = [...cleanTerms(record.triggerTerms || [])].filter(term => !excluded.has(term));
    const terms = [...cleanTerms([sourceText])].filter(term => !excluded.has(term));
    const genericAction = sourceText.match(/\b(?:agreed|pledged|promised|promises?|swore|vowed)\s+to\s+(\p{L}+)/iu)?.[1];
    const verbs = genericAction ? [genericAction] : claimTerms(sourceText)
        .filter(term => ACTION_WORDS.has(term) && !['agre', 'agreed', 'oblig', 'pledge', 'promis', 'promise', 'will', 'would'].includes(term));
    const genericTerms = new Set(genericAction ? coreTerms(genericAction) : []);
    return { owners, ownerId: record.ownerId, participants, possession, recipient, cueTerms, terms, verbs,
        genericTerms, proof, targetText, courier: /\bcourier\b/iu.test(sourceText),
        handoff: HANDOFF_ACTION.test(sourceText), routine: orderAnchor(sourceText) };
}

function sameTarget(text, target) {
    const words = new Set(claimTerms(text));
    if (!target.participants.every(name => namedIn(text, name))) return false;
    if (!target.possession.every(expected => {
        const mentions = [...text.matchAll(POSSESSION)].filter(([, , object]) => expected.terms.some(term => coreTerms(object).includes(term)));
        if (mentions.length) return mentions.every(([, name, object]) => namedIn(name, expected.name)
            && expected.terms.every(term => coreTerms(object).includes(term)));
        // An addressed item can establish possession, as can a unique identifying description during a handoff.
        return expected.terms.every(term => words.has(term)) && (expected.terms.length > 1
            || /\b(?:addressed to|marked for|with (?:her|his|their) name)\b/iu.test(text));
    })) return false;
    if (target.proof && hasTarget(text, target.targetText)) return true;
    const details = target.terms.filter(term => !target.genericTerms.has(term));
    const detailMatch = details.length && details.every(term => words.has(term));
    const cueMatch = target.cueTerms.length && target.cueTerms.every(term => words.has(term));
    return Boolean(detailMatch || (cueMatch && (target.routine || !target.terms.length)));
}

function showsHandoff(text, source, target) {
    return clauses(text).some(clause => {
        if (!sameTarget(clause, target)) return false;
        const transfers = clause.matchAll(new RegExp(TRANSFER.source, TRANSFER.flags + 'g'));
        for (const transfer of transfers) {
            if (!actingSubject(clause.slice(0, transfer.index), source, target.owners, target.ownerId)) continue;
            const tail = clause.slice(transfer.index + transfer[0].length).split(/[,;]|\b(?:although|but|then|whereas|while)\b/iu, 1)[0];
            const { name, object } = transferTarget(tail);
            if (target.recipient && (!name || !namedIn(name, target.recipient))) continue;
            if (!target.proof || hasTarget(object, target.targetText)) return true;
        }
        const receipt = clause.split(/[,;]|\b(?:although|but|then|whereas|while)\b/iu, 1)[0];
        return sameTarget(receipt, target) && actorIn(receipt, source, target.recipient ? [target.recipient] : target.participants, RECEIPT)
            && (target.owners.some(owner => namedIn(receipt, owner)) || (target.courier && /\bthe courier\b/iu.test(receipt)))
            && /\b(?:from|gave|hand(?:ed|s)|passed)\b/iu.test(receipt);
    });
}

function showsOutcome(text, source, target, outcome) {
    if (!sameTarget(text, target)) return false;
    if (outcome === 'cancelled') {
        return CANCELLED.test(text) && !/\b(?:could|if|might|perhaps|thinking about)\b/iu.test(text)
            && (actorIn(text, source, target.owners, CANCELLED, target.ownerId) || actorIn(text, source, target.participants, CANCELLED));
    }
    if (FUTURE.test(text) || NEGATIVE.test(text) || CANCELLED.test(text)) return false;
    if (target.routine) return MEAL_COMPLETE.test(text);
    if (target.handoff) return showsHandoff(text, source, target);
    return target.verbs.some(verb => lexicalWords(text).some(action => actionMatches(verb, action)
        && actorIn(text, source, target.owners, new RegExp('\\b' + action + '\\b', 'iu'), target.ownerId)));
}

function structuredOutcome(decision, cited, sentence, target) {
    const proof = target.proof;
    const { evidence } = decision;
    const spans = verifiedSpans(cited.text, evidence, ['actorQuote', 'actionQuote', 'targetQuote']);
    if (!spans || SPECULATION.test(sentence) || (decision.outcome === 'fulfilled' && (FUTURE.test(sentence) || NEGATIVE.test(sentence)))) return false;
    if (decision.outcome === 'cancelled') return CANCELLED.test(sentence) && sameTarget(cited.text, target);
    if (target.handoff) return showsOutcome(cited.text, cited.source, target, 'fulfilled')
        && showsOutcome(sentence, cited.source, target, 'fulfilled');
    return clauses(cited.text).filter(clause => clause.includes(spans.actorQuote) && clause.includes(spans.actionQuote)).some(clause => {
        const action = clause.slice(clause.indexOf(spans.actionQuote)).split(/[,;]|\b(?:although|but|then|whereas|while)\b/iu, 1)[0];
        if (!hasTarget(action, target.targetText)) return false;
        const words = spans.actionQuote.match(/[\p{L}\p{M}]+/gu) || [];
        return words.some(word => actionMatches(proof.actionQuote, word)
            && proofActor(clause, { ...spans, actionQuote: word }, cited.source, target.owners, target.ownerId));
    });
}

function opposingSource(sources, target, laterThan, outcome) {
    return [...sources.values()].filter(source => occurred(source) && source.sequence > laterThan)
        .some(source => clauses(source.text).some(text => (sameTarget(text, target) || (target.proof && hasTarget(text, target.targetText))) && (CONTRADICTION.test(text)
            || showsOutcome(text, source, target, outcome === 'fulfilled' ? 'cancelled' : 'fulfilled'))));
}

export function commitmentResolution(decision, record, sources, records) {
    if (!decision || !['fulfilled', 'cancelled'].includes(decision.outcome) || typeof decision.action !== 'string' || !decision.action.trim()) return null;
    const cited = exactPassage(sources, decision.evidence || {});
    if (!cited || !occurred(cited.source) || cited.source.sequence <= record.asOf) return null;
    const target = commitmentTarget(record, records);
    // Check the actual sentence as well as the supplied quotation so an omitted qualification cannot reverse its meaning.
    const sentence = containingProse(cited);
    if (!sentence || opposingSource(sources, target, record.asOf, decision.outcome)) return null;
    const grounded = target.proof && decision.evidence?.actorQuote !== undefined
        ? structuredOutcome(decision, cited, sentence, target)
        : showsOutcome(cited.text, cited.source, target, decision.outcome) && showsOutcome(sentence, cited.source, target, decision.outcome);
    if (!grounded) return null;
    return { source: cited.source, text: (decision.outcome === 'fulfilled' ? 'Fulfilled: ' : 'Cancelled: ') + '“' + cited.text + '”' };
}

export function eventSuggestsClosure(event, record, sources, records) {
    const target = commitmentTarget(record, records);
    if (!sameTarget(event.text, target)) return false;
    return [...sources.values()].filter(source => occurred(source) && source.sequence > record.asOf
        && event.refs.some(ref => refKey(ref) === refKey(source)))
        .some(source => clauses(source.text).some(text => showsOutcome(text, source, target, 'fulfilled')
            || showsOutcome(text, source, target, 'cancelled')));
}

export function pendingCommitment(record, reason) {
    const { id: recordId, version, ownerId, subjectIds, triggerTerms, asOf, commitmentProof } = record;
    return { kind: 'commitment_decision', recordId, key: hash(['commitment_decision', recordId, version]), reason,
        proposal: { id: recordId, version, ownerId, subjectIds, triggerTerms, asOf, text: record.text.slice(0, 1600),
            ...(commitmentProof ? { action: commitmentProof.actionQuote, target: commitmentProof.targetQuote } : {}) } };
}
