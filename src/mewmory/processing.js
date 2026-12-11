import { randomUUID } from 'node:crypto';
import {
    currentRecords, eligibilityLookups, eligibleRecords, fail, findQuote, hash, id, list, object, POLICY_VERSION,
    recordRevisionIn,
    putRecord, recordEligible, recordRevision, refKey, sourceAt, sourceEligible, sourceFingerprint, sourceRead, sourceReadScope,
    strings, uniqueRefs, validateRecord, validateRefs,
} from './core.js';
import { extractionContract, EXTRACTION_REPAIR_CONTRACT, PAWSPECTIVE_CONTRACT } from './contracts.js';
import { acceptedNpcClaim, eventSpeechAttribution, groundNpcProposal, pendingNpcClaim } from './extraction-claims.js';
import { commitmentOpening, commitmentResolution, eventSuggestsClosure, pendingCommitment, selectCommitments } from './extraction-commitments.js';
import { callJsonRole, readConfig, resolvedRoleIdentity, ROLE_LABELS, roleVersion } from './models.js';
import { loadCurrentState, loadCurrentStateSync } from './sources.js';
import { mutateState, statePath } from './store.js';
import { beginServerWork } from '../android-wake.js';
import { createReviewBatch, getLegacyReview, lookupReview, removeReviewItems, reviewMemorySources, reviewPolicy, reviewVersions } from './pending-review.js';
import { overDailyLimit } from './spend.js';
import { batchState, memberHeard, memoryAudience, memoryFloor, memoryHorizon, sameAudience, sourceAudience } from './viewers.js';

/** Lets a test look at the working state as a model request goes out, and at the state a batch hands back. */
export const testHooks = { beforeModelRequest: null, afterBatch: null };

// startProcessing owns production admission, but processBatch is exported for tests and
// future callers. This separate map joins another direct call to processBatch, so two
// direct callers cannot pay for the same extraction twice or race its memory write. The
// beginServerWork reference below likewise covers direct calls, not only the worker.
const running = new Map();
const objectiveKinds = ['entity', 'state', 'event', 'relationship', 'knowledge', 'commitment'];
export const processingVersion = (config, identities = null) => hash([POLICY_VERSION,
    roleVersion(config, 'extractor'), roleVersion(config, 'pawspective'),
    ...(identities ? [identities.extractor ?? null, identities.pawspective ?? null] : [])]);

// A fresh preservation review uses the selected focus and instructions. Keep them
// apart from the published reading marks. An old checkpoint can preserve a message
// without attesting to the settings of a deliberate reread.
const checkpointContentPolicy = config => hash([config.extractionFocus || 'balanced', config.extractionInstructions || '']);
const currentRead = (state, marks, key, version, checkpointContent) => marks[key] === version
    && (!checkpointContent || state.checkpointContent?.[key] === checkpointContent);

// What a batch read: the chat up to its newest message plus the cards and lorebook entries it was
// given. Editing an entry or file it never saw no longer throws away a finished, paid-for result.
function readFingerprint(state, sourceCount, contextIds) {
    const context = state.contextSources.filter(ref => contextIds.has(ref.id));
    return hash([state.storyId, state.branchId, state.enabled, state.lastDisableId || '', state.excludedSources,
        sourceReadScope(state, [...state.timeline.slice(0, sourceCount), ...context])]);
}

// The commit replaces these wholesale, so any change to them still has to discard the batch.
const memoryFingerprint = state => hash([state.enabled, state.activeNpcIds, state.sceneNpcIds, state.castHistory, state.records, state.audit, state.overrides]);

/** True when a batch was discarded only because its chat text changed (an agent or the user rewrote a message), so it can run again straight away. */
export const isStaleSourceError = error => error?.staleSource === true;

/**
 * Messages a memory update still has to read. unreadOnly leaves out messages that were read under
 * older settings or before a card, lorebook entry or correction changed: automatic updates use it,
 * so only an explicit re-read pays to read those again.
 */
export function pendingSources(state, config, { checkpoint = false, through = Infinity, unreadOnly = false } = {}) {
    const policy = processingVersion(config);
    const coverage = checkpoint ? state.checkpoints : state.coverage;
    const content = checkpoint ? checkpointContentPolicy(config) : null;
    return state.timeline.filter(ref => sourceEligible(state, ref, through)
        && (unreadOnly ? !sourceRead(coverage, ref) : !currentRead(state, coverage, refKey(ref), policy, content)));
}

/**
 * What the inspection shows from one pass over the timeline: messages not yet read, messages without a
 * preservation checkpoint, and messages that count as read but under an older policy. The same marks
 * pendingSources applies, without walking and checking every message three times.
 */
export function pendingCounts(state, config, { followCheckpoints = false } = {}) {
    const policy = processingVersion(config);
    const marks = followCheckpoints ? state.checkpoints : state.coverage;
    const content = followCheckpoints ? checkpointContentPolicy(config) : null;
    let unread = 0;
    let checkpointUnread = 0;
    let pending = 0;
    for (const ref of state.timeline) {
        if (!sourceEligible(state, ref)) continue;
        if (!sourceRead(state.coverage, ref)) unread++;
        if (!sourceRead(state.checkpoints, ref)) checkpointUnread++;
        if (!currentRead(state, marks, refKey(ref), policy, content)) pending++;
    }
    return { unread, checkpointUnread, rereadPending: pending - (followCheckpoints ? checkpointUnread : unread) };
}

export function addUsage(state, entries) {
    state.usage ??= {};
    for (const entry of entries) {
        const total = state.usage[entry.role] ??= { requests: 0, input: 0, output: 0, milliseconds: 0 };
        total.requests++;
        for (const key of ['input', 'output', 'milliseconds']) total[key] += entry[key] || 0;
    }
}

function seedCharacters(state) {
    for (const ref of state.contextSources) {
        const source = state.sources[ref.id];
        const revision = sourceAt(state, ref);
        if (source.type !== 'character' || !sourceEligible(state, ref)) continue;
        if (state.records.some(record => record.kind === 'entity' && record.entityId === revision.entityId && recordEligible(state, record))) continue;
        const record = validateRecord(state, {
            id: 'entity:' + revision.entityId, kind: 'entity', entityId: revision.entityId,
            name: revision.speaker, text: revision.speaker,
            isCharacter: revision.entityId !== 'player',
            refs: [ref], subjectIds: [revision.entityId],
        }, { asOf: -1, origin: 'character_card' });
        putRecord(state, record, { automatic: true });
    }
}

function knowledgeForTime(state, id, asOf) {
    return eligibleRecords(state, { asOf }).filter(record => record.kind === 'knowledge'
        && (record.id === id || record.restoredFrom?.id === id))
        .sort((a, b) => b.asOf - a.asOf || b.createdAt - a.createdAt)[0];
}

const matchTerms = text => String(text).toLocaleLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) || [];

/** Splits the scene into words once; scoring every lorebook entry and memory against it re-split the scene each time. */
function matchScorer(query) {
    const terms = new Set(matchTerms(query));
    return text => matchTerms(text).reduce((sum, term) => sum + Number(terms.has(term)), 0);
}

const EXTRACTION_LORE_LIMIT = 10;
const EXTRACTION_RELATED_LIMIT = 24;
const READ_CARD_CHARS = 1500;
const BRIEF_ENTITY_CHARS = 200;
const EXISTING_FIELDS = ['id', 'kind', 'version', 'entityId', 'ownerId', 'subjectIds', 'status', 'text', 'name', 'aliases',
    'isCharacter', 'appearance', 'speech', 'evidenceStatus', 'method', 'triggerTerms', 'significance', 'excluded'];

/** What the extractor needs to read or update a saved record; sources, provenance and bookkeeping stay on disk. */
function existingRecord(record) {
    return Object.fromEntries(EXISTING_FIELDS.filter(key => record[key] !== undefined && record[key] !== '').map(key => [key, record[key]]));
}

function clipText(value, limit) {
    const text = String(value || '');
    return text.length > limit ? text.slice(0, limit).trimEnd() + '…' : text;
}

/** One copy of each message: tracker notes are already labelled inside text, so storyText and trackerOutputs would repeat them. */
function extractionSource(ref, type, revision) {
    return {
        id: ref.id, revision: ref.revision, type, speaker: revision.speaker,
        ...(type === 'chat' ? { isPlayer: revision.isPlayer === true, sequence: revision.sequence } : {}),
        ...(revision.entityId ? { entityId: revision.entityId } : {}),
        text: revision.text,
        ...(revision.attachments?.length ? { attachments: revision.attachments } : {}),
    };
}

const mentionPattern = name => new RegExp('(^|[^\\p{L}\\p{N}_])' + name.toLocaleLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}\\p{N}_])', 'u');

/**
 * Sends only what this batch can use. Entities the batch names, the player, the current cast and card
 * characters come in full with their current state; everyone else is listed briefly so their IDs stay
 * stable. A card already read into memory is shortened, because its whole text was sent with every batch.
 */
export function extractionInput(state, refs, asOf, checkpoint) {
    const scene = refs.map(ref => extractionSource(ref, 'chat', sourceAt(state, ref)));
    const sceneText = scene.map(source => source.speaker + '\n' + source.text).join('\n');
    const lowered = sceneText.toLocaleLowerCase();
    const matchScore = matchScorer(sceneText);
    // In a group chat the model sees only memories every listener of this batch could read.
    const view = batchState(state, sourceAudience(state, refs[0]), sourceAt(state, refs[0])?.sequence) || state;
    const records = eligibleRecords(view, { asOf }).filter(record => objectiveKinds.includes(record.kind));
    const entities = currentRecords(records.filter(record => record.kind === 'entity'), record => record.entityId);
    const readEntities = new Set(entities.filter(record => record.origin !== 'character_card').map(record => record.entityId));
    const context = state.contextSources.filter(ref => sourceEligible(state, ref))
        .map(ref => ({ ref, type: state.sources[ref.id].type, revision: sourceAt(state, ref) }));
    const cards = context.filter(item => item.type === 'character').map(({ ref, type, revision }) => {
        const source = extractionSource(ref, type, revision);
        return readEntities.has(revision.entityId) && source.text.length > READ_CARD_CHARS
            ? { ...source, text: clipText(source.text, READ_CARD_CHARS), shortened: true } : source;
    });
    const lore = context.filter(item => item.type === 'lore')
        .map(item => ({ item, score: matchScore(item.revision.text) }))
        .filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, EXTRACTION_LORE_LIMIT)
        .map(({ item }) => extractionSource(item.ref, item.type, item.revision));
    const inScene = new Set(['player', ...(state.sceneNpcIds || []), ...cards.map(card => card.entityId).filter(Boolean)]);
    for (const entity of entities) {
        const names = [entity.name, ...(entity.aliases || [])].filter(name => typeof name === 'string' && name.trim().length > 1);
        if (names.some(name => mentionPattern(name.trim()).test(lowered))) inScene.add(entity.entityId);
    }
    const reference = entities.map(record => inScene.has(record.entityId) ? existingRecord(record) : {
        id: record.id, kind: 'entity', version: record.version, entityId: record.entityId, name: record.name,
        ...(record.aliases?.length ? { aliases: record.aliases } : {}), isCharacter: record.isCharacter,
        text: clipText(record.text, BRIEF_ENTITY_CHARS), brief: true,
    });
    const states = currentRecords(records.filter(record => record.kind === 'state' && inScene.has(record.entityId)), record => record.entityId)
        .map(existingRecord);
    const commitments = selectCommitments(records, scene);
    const checked = new Set(commitments.map(record => record.id));
    const relevant = records.filter(record => !['entity', 'state'].includes(record.kind) && !checked.has(record.id))
        .map(record => ({ record, score: matchScore(record.text) }))
        .sort((a, b) => b.score - a.score || b.record.asOf - a.record.asOf).slice(0, EXTRACTION_RELATED_LIMIT - commitments.length)
        .map(item => existingRecord(item.record));
    return {
        policy: POLICY_VERSION, mode: checkpoint ? 'preservation_checkpoint' : 'live_update', asOf,
        sources: [...scene, ...cards, ...lore], existing: [...reference, ...states, ...commitments.map(existingRecord), ...relevant],
        commitmentChecks: commitments.map(({ id, version, commitmentProof }) => ({ id, version,
            ...(commitmentProof ? { action: commitmentProof.actionQuote, target: commitmentProof.targetQuote } : {}) })),
        authorOverrides: view.records.filter(record => record.authorOverride && record.asOf <= asOf)
            .map(record => objectiveKinds.includes(record.kind) && recordEligible(view, record, { asOf }) ? existingRecord(record)
                : { id: record.id, kind: record.kind, excluded: record.excluded, status: record.status }),
    };
}

/** Model-proposed importance stands only on a cited chat message from this batch; otherwise it quietly becomes low. */
function settleSignificance(state, proposed, refs) {
    const evidenceRefs = (Array.isArray(proposed.evidenceRefs) ? proposed.evidenceRefs : [])
        .filter(ref => ref && typeof ref === 'object' && refs.has(refKey(ref)) && state.sources[ref.id]?.type === 'chat');
    if (!['medium', 'high'].includes(proposed.significance) || !evidenceRefs.length) return { significance: 'low', evidenceRefs: [] };
    return { significance: proposed.significance, evidenceRefs };
}

/** Small models often slip on IDs; spaces become dashes and other characters are dropped, with a hash so names stay distinct. */
function cleanId(value) {
    if (typeof value !== 'string') return value;
    const dashed = value.trim().replace(/\s+/g, '-');
    if (/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(dashed)) return dashed;
    const kept = dashed.replace(/[^a-zA-Z0-9_.:-]/g, '').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 140);
    return (kept ? kept + '-' : 'id-') + hash(value).slice(0, 8);
}

const cleanIds = value => Array.isArray(value) ? value.map(cleanId) : [];

/** Points model-cited sources at this batch's current revisions, whatever revision or format the model wrote. */
function batchRefs(value, batch) {
    return uniqueRefs((Array.isArray(value) ? value : [value])
        .map(ref => batch.get(typeof ref === 'string' ? ref.split('@')[0] : ref?.id)).filter(Boolean));
}

/** Repairs the slips cheap models make, so one wrong detail does not sink an otherwise good reply. */
function tidyProposal(state, proposed, batch, usableRecords) {
    const tidy = { ...proposed, id: cleanId(proposed.id), subjectIds: cleanIds(proposed.subjectIds) };
    for (const key of ['entityId', 'ownerId']) if (key in tidy) tidy[key] = cleanId(tidy[key]);
    if (tidy.kind === 'entity' && typeof tidy.name !== 'string' && Array.isArray(tidy.claims)) {
        tidy.name = tidy.claims.find(claim => claim?.field === 'name' && typeof claim.value === 'string')?.value;
    }
    if (tidy.kind === 'entity' && tidy.entityId === undefined && typeof tidy.id === 'string') {
        const key = tidy.id.startsWith('entity:') ? tidy.id.slice('entity:'.length) : tidy.id;
        if (key.startsWith('npc:') && key.length > 4) tidy.entityId = key;
        else if (tidy.id.startsWith('entity:') && /^[a-z0-9][a-z0-9_.-]*$/iu.test(key)) tidy.entityId = 'npc:' + key.toLocaleLowerCase();
        else if (typeof tidy.name === 'string') {
            const name = tidy.name.trim().normalize('NFKC').toLocaleLowerCase();
            if (name) tidy.entityId = cleanId('npc:' + name);
        }
        tidy.inferredEntityId = true;
    }
    if (tidy.kind === 'entity' && typeof tidy.entityId === 'string' && tidy.entityId.startsWith('npc:') && tidy.isCharacter === undefined) tidy.isCharacter = true;
    tidy.refs = batchRefs(proposed.refs, batch);
    tidy.claimRefs = Array.isArray(proposed.refs) ? proposed.refs : proposed.refs ? [proposed.refs] : [];
    tidy.evidenceRefs = batchRefs(proposed.evidenceRefs || [], batch);
    const proposedDependencies = Array.isArray(proposed.dependencies) ? proposed.dependencies : [];
    tidy.dependencies = proposedDependencies
        .map(dependency => usableRecords().find(record => record.id === (typeof dependency === 'string' ? dependency : dependency?.id)))
        .filter(Boolean).map(record => ({ id: record.id, version: record.version }));
    if (tidy.kind === 'knowledge' && typeof tidy.evidenceText === 'string') {
        // The first source that holds the quote decides; the later ones are not searched.
        let found = null;
        for (const ref of [...tidy.refs, ...batch.values()]) {
            const quote = findQuote(sourceAt(state, ref)?.text || '', tidy.evidenceText);
            if (quote) { found = { ref, quote }; break; }
        }
        if (found) {
            tidy.evidenceText = found.quote;
            tidy.refs = uniqueRefs([...tidy.refs, found.ref]);
        }
    }
    return tidy;
}

function claimSources(state, input) {
    return new Map(input.sources.filter(source => sourceEligible(state, source, input.asOf)).map(source => [source.id, {
        ...sourceAt(state, source), ...source, text: source.text ?? sourceAt(state, source).text,
    }]));
}

function subjectNames(proposal, previous, shown, sources, proposedRecords = []) {
    const named = [...shown.filter(record => record.kind === 'entity').map(record => [record.entityId, [record.name, ...(record.aliases || [])]]),
        ...[...sources.values()].filter(source => source.entityId).map(source => [source.entityId, [source.speaker]])];
    const relevant = named.filter(([entityId]) => entityId === proposal.entityId).flatMap(([, names]) => names).filter(Boolean);
    const trusted = [previous?.name, ...(previous?.aliases || []), ...relevant].filter(Boolean);
    const names = [...new Set(trusted.length ? trusted : [proposal.name, proposal.entityId?.split(':').at(-1)].filter(Boolean))];
    const others = [...named, ...proposedRecords.filter(record => record.kind === 'entity').map(record => [record.entityId, [record.name]])];
    const otherNames = [...new Set(others.filter(([entityId]) => entityId !== proposal.entityId).flatMap(([, names]) => names)
        .filter(name => name && !names.some(own => own.toLocaleLowerCase() === name.toLocaleLowerCase())))];
    return { names, otherNames };
}

export function targetedRepairInput(input, groups) {
    const entityIds = new Set(groups.flatMap(({ proposal }) => [proposal.entityId, proposal.ownerId, ...(proposal.subjectIds || [])]).filter(Boolean));
    const names = [...groups.map(({ proposal }) => proposal.name), ...[...entityIds].map(entityId => entityId.split(':').at(-1))]
        .filter(name => typeof name === 'string' && name.length > 1).map(mentionPattern);
    const sources = input.sources.filter(source => source.type === 'chat' || entityIds.has(source.entityId)
        || names.some(pattern => pattern.test(String(source.text || '').toLocaleLowerCase())))
        .map(({ attachments, ...source }) => source);
    return {
        policy: input.policy, mode: 'targeted_repair', asOf: input.asOf, sources,
        pendingClaims: groups.filter(group => group.kind === 'npc_claim').map(group => group.proposal),
        commitmentChecks: groups.filter(group => group.kind === 'commitment_decision').map(group => group.proposal),
    };
}

export function applyTargetedRepair(state, output, input, groups) {
    if (!Array.isArray(output?.records)) return groups;
    const npcGroups = groups.filter(group => group.kind === 'npc_claim');
    const attempted = new Map();
    const targets = new Map();
    for (const group of npcGroups) {
        const { claim, ...proposal } = group.proposal;
        const record = output.records.find(record => record?.id === group.recordId && record.kind === proposal.kind);
        if (!Array.isArray(record?.claims)) continue;
        const cited = record.claims.find(item => item?.field === claim.field && item.value === claim.value
            && (item.replaces || '') === (claim.replaces || '') && typeof item.quote === 'string' && item.quote.length);
        if (!cited) continue;
        const target = targets.get(group.recordId) || { ...proposal, claims: [] };
        target.claims.push({ ...claim, quote: cited.quote, ref: cited.ref });
        targets.set(group.recordId, target);
        attempted.set(group.key, group);
    }
    const commitmentChecks = groups.filter(group => group.kind === 'commitment_decision').map(group => group.proposal);
    applyExtraction(state, {
        records: [...targets.values()], commitmentDecisions: output.commitmentDecisions,
        activeNpcIds: [...targets.values()].filter(record => record.active).map(record => record.entityId),
    }, { ...input, commitmentChecks, mode: 'targeted_repair', repairSources: targetedRepairInput(input, groups).sources });
    return groups.filter(group => {
        const record = state.records.find(record => record.id === group.recordId);
        if (group.kind === 'commitment_decision') return record?.status !== 'resolved' || record.version !== group.proposal.version + 1;
        return !attempted.has(group.key) || !acceptedNpcClaim(record?.entityId === group.proposal.entityId
            && record.kind === group.proposal.kind ? record : null, group.proposal.claim);
    });
}

function extractionProvenance(state, input, chatSources, audience, memories) {
    if (!state.locator?.group) return input.provenance;
    // Group memories remember who heard the lines they came from, so only those members recall them.
    const sequences = chatSources.map(source => source.sequence);
    const horizon = memoryHorizon(state, [input.asOf, ...sequences], memories);
    const floor = memoryFloor(state, sequences, memories);
    return { ...input.provenance, audience: audience ? structuredClone(audience) : null,
        ...(horizon !== null ? { horizon } : {}), ...(floor !== null ? { floor } : {}) };
}

function applyCommitmentDecisions(state, output, input, context) {
    const { view, sources, chatSources, audience, shown, events, unresolved } = context;
    const decisions = Array.isArray(output.commitmentDecisions) ? output.commitmentDecisions.slice(0, 30) : [];
    for (const check of input.commitmentChecks || []) {
        const previous = state.records.find(record => record.id === check.id);
        if (!previous || previous.kind !== 'commitment' || previous.version !== check.version || previous.authorOverride
            || !['active', 'uncertain'].includes(previous.status)
            || !view.records.some(record => record.id === previous.id && record.version === previous.version && recordEligible(view, record, { asOf: input.asOf }))) continue;
        const matches = decisions.filter(decision => decision?.id === check.id);
        const decision = matches.length === 1 && matches[0].version === check.version ? matches[0] : null;
        if (decision?.outcome === 'open' && input.mode !== 'targeted_repair'
            && !events.some(event => eventSuggestsClosure(event, previous, sources, shown))) continue;
        const resolution = commitmentResolution(decision, previous, sources, shown);
        if (!resolution) {
            const reason = decision?.outcome === 'open'
                ? 'A related event may complete this promise. Its outcome still needs review.' : decision
                    ? 'The cited source did not establish the outcome of this promise.' : 'The update left out a valid decision for this open promise.';
            unresolved.push(pendingCommitment(previous, reason));
            continue;
        }
        const { id, revision, sequence } = resolution.source;
        const refs = uniqueRefs([...previous.refs, { id, revision }]);
        let record;
        try {
            record = validateRecord(state, { ...previous, status: 'resolved', text: previous.text + '\n' + resolution.text, refs },
                { asOf: input.asOf, origin: 'objective_extractor' });
        } catch (error) {
            if (![400, 409].includes(error.status)) throw error;
            unresolved.push(pendingCommitment(previous, error.message));
            continue;
        }
        record.asOf = sequence;
        record.pinned = previous.pinned;
        record.provenance = extractionProvenance(state, input, chatSources, audience, [...shown, previous, ...record.dependencies]);
        record.inputRefs = uniqueRefs([...(previous.inputRefs || []), ...chatSources.map(({ id, revision }) => ({ id, revision }))]);
        putRecord(state, record, { automatic: true });
    }
}

function modelOutput(name, action) {
    try {
        return action();
    } catch (error) {
        if (error.status && error.status !== 400) throw error;
        fail('The ' + ROLE_LABELS[name] + ' model sent back something Mewmory could not save: ' + error.message
            + ' Nothing from these messages was kept. Try again, or choose a different model for ' + ROLE_LABELS[name] + ' in Mewmory settings.', 502);
    }
}

/** A wrong detail from the model is left out and noted in skipped; only a reply Mewmory cannot read at all fails the batch. */
export function applyExtraction(state, output, input, skipped = [], interviewSkipped = skipped, unresolved = []) {
    object(output, 'Extraction');
    const refs = new Set(input.sources.map(refKey));
    const batch = new Map(input.sources.map(source => [source.id, { id: source.id, revision: source.revision }]));
    const sources = claimSources(state, input.repairSources ? { ...input, sources: input.repairSources } : input);
    const chatSources = input.sources.filter(source => source.type === 'chat');
    const audience = chatSources.length ? sourceAudience(state, chatSources[0]) : null;
    const view = batchState(state, audience, chatSources[0]?.sequence) || state;
    // Everything the model saw for this batch, so a member caught up on all of it may read what it wrote.
    const shown = [...input.existing || [], ...input.authorOverrides || []];
    // Nothing is saved until every proposal is tidied, so one list of usable memories serves them all.
    let usable;
    const usableRecords = () => usable ??= eligibleRecords(view, { asOf: input.asOf }).filter(record => objectiveKinds.includes(record.kind));
    const records = list(output.records, 'Extracted records', Infinity).slice(0, 80)
        .filter(proposed => proposed && typeof proposed === 'object').map(proposed => tidyProposal(state, proposed, batch, usableRecords));
    const order = { entity: 0, state: 1, event: 2, relationship: 3, knowledge: 4, commitment: 5 };
    const seen = new Set();
    const events = [];
    const activeRequested = new Set(cleanIds(output.activeNpcIds).flatMap(id => typeof id === 'string' && id.startsWith('entity:') ? [id, id.slice('entity:'.length)] : [id]));
    for (const proposed of records.slice().sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))) try {
        if (!objectiveKinds.includes(proposed.kind) || seen.has(proposed.id)) fail('The reply listed a memory of an unknown type, or the same memory twice.');
        seen.add(proposed.id);
        let candidate = { ...proposed, ...settleSignificance(state, proposed, refs) };
        const allowedRefs = new Set(refs);
        let inherited;
        if (candidate.kind === 'entity' || candidate.kind === 'state') {
            const actual = state.records.find(record => record.id === candidate.id);
            if (actual?.authorOverride || (actual && actual.asOf > input.asOf)) continue;
            if (actual && actual.entityId !== candidate.entityId) fail('The reply assigned an existing memory to a different character.');
            if (candidate.kind === 'entity' && candidate.inferredEntityId && state.records.some(record => record.kind === 'entity'
                && record.id !== candidate.id && (record.entityId === candidate.entityId
                    || (typeof candidate.name === 'string' && record.name?.toLocaleLowerCase() === candidate.name.toLocaleLowerCase())))) fail('The proposed NPC identity already belongs to another memory.');
            const previous = view.records.find(record => record.id === candidate.id && recordEligible(view, record, { asOf: input.asOf }));
            if (state.locator?.group && actual && previous?.version !== actual.version) continue;
            inherited = previous;
            const active = activeRequested.has(proposed.entityId);
            const grounded = groundNpcProposal(candidate, previous, sources, {
                ...subjectNames(proposed, previous, shown, sources, records),
            });
            for (const claim of grounded.unresolved) unresolved.push(pendingNpcClaim(proposed, claim, active));
            if (!grounded.candidate) continue;
            candidate = grounded.candidate;
            for (const ref of [...(previous?.refs || []), ...(previous?.evidenceRefs || [])]) allowedRefs.add(refKey(ref));
        }
        if (candidate.kind === 'knowledge' && !memberHeard(state, audience, cleanId(candidate.ownerId))) {
            fail('A character cannot know a line they did not hear, so that memory was left out.');
        }
        if (candidate.kind === 'event' && !eventSpeechAttribution(candidate, sources, [...shown, ...records])) {
            fail('The cited passage did not establish who spoke the line quoted in this event.');
        }
        if (candidate.kind === 'commitment') {
            // Ordinary extraction cannot replace an existing commitment or bypass the selected version's outcome check.
            if (state.records.some(record => record.id === candidate.id)) continue;
            const opening = commitmentOpening(candidate, sources, shown);
            if (!opening) continue;
            candidate.text = opening.text ?? candidate.text;
            candidate.refs = [{ id: opening.source.id, revision: opening.source.revision }];
            candidate.commitmentProof = opening.proof;
            candidate.evidenceRefs = candidate.evidenceRefs.filter(ref => refKey(ref) === refKey(opening.source));
            if (!candidate.evidenceRefs.length) candidate.significance = 'low';
        }
        const record = validateRecord(state, candidate, { asOf: input.asOf, origin: 'objective_extractor', allowedRefs });
        record.asOf = Math.max(-1, ...record.refs.map(ref => sourceAt(state, ref).sequence),
            ...record.dependencies.map(dependency => recordRevision(state, dependency.id, dependency.version).asOf));
        record.provenance = extractionProvenance(state, input, chatSources, audience, [...shown, ...record.dependencies, ...(inherited ? [inherited] : [])]);
        record.inputRefs = uniqueRefs([...(inherited?.inputRefs || []), ...chatSources.map(({ id, revision }) => ({ id, revision }))]);
        const saved = putRecord(state, record, { automatic: true });
        if (record.kind === 'event' && saved?.id === record.id && saved.text === record.text) events.push(saved);
    } catch (error) {
        if (![400, 409].includes(error.status)) throw error;
        skipped.push(error.message);
    }
    applyCommitmentDecisions(state, output, input, { view, sources, chatSources, audience, shown, events, unresolved });
    const active = [...activeRequested].filter(entityId => state.records.some(record => record.kind === 'entity'
        && record.entityId === entityId && record.isCharacter && recordEligible(state, record, { asOf: input.asOf })));
    const previousCast = state.castHistory?.at(-1);
    const castRefs = input.sources.map(({ id, revision }) => ({ id, revision }));
    const mayRepairCast = input.repairCastCurrent !== false && previousCast?.asOf === input.asOf
        && hash(previousCast.refs) === hash(castRefs) && active.length;
    if (input.mode !== 'targeted_repair' || mayRepairCast) {
        const ids = input.mode === 'targeted_repair' ? [...new Set([...previousCast.ids, ...active])] : active;
        state.castHistory = [...(state.castHistory || []).filter(entry => entry.asOf !== input.asOf), {
            asOf: input.asOf, ids, refs: castRefs,
        }].sort((a, b) => a.asOf - b.asOf);
        state.sceneNpcIds = state.castHistory.at(-1).ids;
    }
    return (Array.isArray(output.interviews) ? output.interviews : []).slice(0, 4).flatMap(request => {
        try {
            object(request, 'Interview request');
            const tidy = { ...request, refs: batchRefs(request.refs, batch), evidenceRefs: batchRefs(request.evidenceRefs || [], batch) };
            return [{
                ownerId: id(cleanId(request.ownerId)), subjectIds: strings(cleanIds(request.subjectIds)),
                knowledgeIds: strings(cleanIds(request.knowledgeIds), 'Knowledge IDs', 24),
                refs: validateRefs(state, tidy.refs, { asOf: input.asOf, allowedRefs: refs }),
                ...settleSignificance(state, tidy, refs), reason: String(request.reason || '').slice(0, 2000),
            }];
        } catch (error) {
            if (![400, 409].includes(error.status)) throw error;
            interviewSkipped.push(error.message);
            return [];
        }
    });
}

/** Only acquired knowledge enters an interview, never an omniscient scene or a whole lore entry. */
export function interviewInput(state, request, asOf) {
    const eligible = eligibleRecords(state, { asOf });
    const owner = eligible.find(record => record.kind === 'entity' && record.entityId === request.ownerId && record.isCharacter);
    if (!owner || request.ownerId === 'player' || !request.subjectIds.length) fail('A Pawspective interview was requested for someone who is not a known AI character, or without saying who it is about.');
    const knowledge = request.knowledgeIds.map(key => knowledgeForTime(state, key, asOf))
        .map(record => record?.ownerId === request.ownerId ? record : null);
    if (!knowledge.length || knowledge.some(record => !record)) fail('A Pawspective interview can only use things this character actually learned in the story, and none were given.');
    const history = eligible.filter(record => record.kind === 'interview' && record.ownerId === request.ownerId
        && record.subjectIds.some(subject => request.subjectIds.includes(subject)))
        .sort((a, b) => b.asOf - a.asOf || b.createdAt - a.createdAt).slice(0, 3).reverse();
    const overviews = currentRecords(eligible.filter(record => record.kind === 'overview' && record.ownerId === request.ownerId
        && record.subjectIds.some(subject => request.subjectIds.includes(subject))), record => record.subjectIds.join(':'));
    return {
        policy: POLICY_VERSION, asOf,
        owner: { id: owner.entityId, recordId: owner.id, version: owner.version, name: owner.name, appearance: owner.appearance, speech: owner.speech },
        subjectIds: request.subjectIds,
        knownFacts: knowledge.map(record => ({ id: record.id, text: record.text, method: record.method, refs: record.refs })),
        priorInterviews: history.map(record => ({ id: record.id, version: record.version, asOf: record.asOf, interview: record.interview, changeExplanation: record.changeExplanation })),
        currentOverviews: overviews.map(record => ({ id: record.id, version: record.version, subjectIds: record.subjectIds, text: record.text })),
    };
}

export function interviewEvidenceKey(state, request, asOf = Infinity) {
    return hash([request.ownerId, request.subjectIds, request.refs,
        request.knowledgeIds.map(id => {
            const record = knowledgeForTime(state, id, asOf);
            return record && [record.id, record.text, record.refs];
        })]);
}

export function applyInterview(state, request, output, input, jobId) {
    object(output, 'Pawspective');
    if (output.changed === 'false' || output.changed === 'true') output = { ...output, changed: output.changed === 'true' };
    if (output.changed === undefined && Array.isArray(output.interview)) output = { ...output, changed: true };
    if (output.changed === false) {
        if (Array.isArray(output.interview) && output.interview.length) fail('The reply said nothing changed but still included new interview content.');
        return;
    }
    if (output.changed !== true) {
        fail('The reply was not a Pawspective interview in the expected format.');
    }
    const knowledge = request.knowledgeIds.map(key => knowledgeForTime(state, key, input.asOf));
    const evidenceKey = interviewEvidenceKey(state, request, input.asOf);
    const snapshotId = 'interview:' + hash([jobId, evidenceKey, input.asOf]).slice(0, 32);
    const dependencies = [
        ...knowledge.map(record => ({ id: record.id, version: record.version })),
        { id: input.owner.recordId, version: input.owner.version },
        ...input.priorInterviews.map(record => ({ id: record.id, version: record.version })),
        ...input.currentOverviews.map(record => ({ id: record.id, version: record.version })),
    ].filter(record => record.id !== snapshotId);
    const refs = uniqueRefs([...request.refs, ...knowledge.flatMap(record => record.refs)]);
    const record = validateRecord(state, {
        id: snapshotId,
        kind: 'interview', ownerId: request.ownerId, subjectIds: request.subjectIds,
        refs, dependencies, interview: output.interview, searchDescription: output.searchDescription,
        previousId: input.priorInterviews.at(-1)?.id || '', changeExplanation: output.changeExplanation,
        significance: request.significance, evidenceRefs: request.evidenceRefs,
    }, { asOf: input.asOf, origin: 'generated_interview' });
    // Interviews come only from the owner's saved memories, so in a group they go to whoever may read all of those.
    const horizon = state.locator?.group ? memoryHorizon(state, [input.asOf], dependencies) : null;
    const floor = state.locator?.group ? memoryFloor(state, [], dependencies) : null;
    const provenance = state.locator?.group ? { ...input.provenance, audience: memoryAudience(state, dependencies),
        ...(horizon !== null ? { horizon } : {}), ...(floor !== null ? { floor } : {}) } : input.provenance;
    record.provenance = provenance;
    record.evidenceKey = evidenceKey;
    const saved = putRecord(state, record, { automatic: true });
    if (saved.authorOverride) return;
    if (!recordEligible(state, saved, { asOf: input.asOf })) fail('The new Pawspective interview could not be saved because something it relies on changed. These messages will be tried again.', 409);
    const overviews = list(output.overviews, 'Subject overviews', request.subjectIds.length);
    if (overviews.length !== request.subjectIds.length
        || new Set(overviews.map(item => object(item, 'Subject overview').subjectId)).size !== request.subjectIds.length) {
        fail('The reply must include one short summary for each person or thing the interview is about.');
    }
    for (const overview of overviews) {
        if (!request.subjectIds.includes(overview.subjectId)) fail('The reply summarised someone or something the interview was not about.');
        const current = validateRecord(state, {
            id: 'overview:' + hash([record.id, overview.subjectId]).slice(0, 32),
            kind: 'overview', ownerId: request.ownerId, subjectIds: [overview.subjectId],
            text: overview.text, status: overview.status, refs,
            dependencies: [{ id: saved.id, version: saved.version }],
            significance: request.significance, evidenceRefs: request.evidenceRefs,
        }, { asOf: input.asOf, origin: 'generated_overview' });
        current.provenance = structuredClone(provenance);
        putRecord(state, current, { automatic: true });
    }
}

function indexMetadata(index) {
    const descriptors = Object.getOwnPropertyDescriptors(index);
    delete descriptors.vectors;
    return Object.defineProperties({}, descriptors);
}

/** Keep the admitted evidence while releasing its untouched vector graphs before model requests. */
function processingWorkingState(state) {
    const index = indexMetadata(state.index);
    if (state.index.build) index.build = indexMetadata(state.index.build);
    return { ...state, index };
}

/**
 * Applying a reply only needs the wording of the sources this batch sent (quotes are checked against it);
 * every other source is read for its flags, sequence and hash. Dropping the rest of the chat's text lets
 * it go while the model request is out, which can take minutes.
 */
function dropUnsentText(state, sentIds) {
    state.sources = Object.fromEntries(Object.entries(state.sources).map(([id, source]) => [id, sentIds.has(id) ? source
        : { ...source, revisions: source.revisions.map(({ text, storyText, trackerOutputs, ...kept }) => kept) }]));
}

async function runBatch(directories, locator, options, call) {
    const config = readConfig(directories);
    const roleKeys = Object.fromEntries(['extractor', 'pawspective']
        .map(name => [name, roleVersion(config, name)]));
    const identities = Object.fromEntries(['extractor', 'pawspective']
        .map(name => [name, resolvedRoleIdentity(config, name)]));
    let state = await loadCurrentState(directories, locator);
    if (!state.enabled) return state;
    const lastDisableId = state.lastDisableId;
    const refs = sameAudience(state, pendingSources(state, config, options).slice(0, config.batchMessages));
    if (!refs.length) return state;
    const asOf = Math.max(...refs.map(ref => sourceAt(state, ref).sequence));
    const snapshot = sourceFingerprint(state);
    const policy = processingVersion(config);
    const checkpointContent = options.checkpoint ? checkpointContentPolicy(config) : null;
    const jobId = hash([policy, snapshot, refs, Boolean(options.checkpoint), ...(checkpointContent ? [checkpointContent] : [])]);
    state = mutateState(directories, locator, current => {
        seedCharacters(current);
        current.jobs = current.jobs.filter(job => job.id !== jobId).slice(-39);
        current.jobs.push({ id: jobId, status: 'processing', checkpoint: Boolean(options.checkpoint),
            from: sourceAt(current, refs[0]).sequence, through: asOf, startedAt: Date.now(), policy });
    }, state.revision);
    state = processingWorkingState(state);
    // Loading and saving a large story is synchronous; let waiting page requests run before building the request.
    await new Promise(resolve => setImmediate(resolve));
    // Extraction reads only up to its newest message, so later replies (and agents rewriting them) cannot make it stale.
    const sourceCount = Math.min(state.timeline.length, asOf + 1);
    const snapshotMemory = memoryFingerprint(state);
    let contextIds = new Set(state.contextSources.map(ref => ref.id));
    let snapshotRead = readFingerprint(state, sourceCount, contextIds);
    const auditLength = state.audit.length;
    const usage = [];
    const skipped = [];
    const unresolved = [];
    const admittedReviewPolicy = reviewPolicy(config);
    const pawspectiveEnabled = config.roles.pawspective.enabled;
    const assertAdmission = (current, currentConfig) => {
        options.signal?.throwIfAborted();
        if (!current.enabled || current.lastDisableId !== lastDisableId
            || ['pending', 'failed'].includes(current.visibilityRestore?.status)) fail('Mewmory was switched off while memories were updating.', 409);
        // Profile identities can change without changing processingVersion.
        const identityChanged = Object.entries(identities).some(([name, identity]) => {
            const live = resolvedRoleIdentity(currentConfig, name);
            return identity && live && identity !== live;
        });
        const samePolicy = processingVersion(currentConfig) === policy && reviewPolicy(currentConfig) === admittedReviewPolicy;
        const sameMemory = memoryFingerprint(current) === snapshotMemory;
        if (!samePolicy || !sameMemory || identityChanged || readFingerprint(current, sourceCount, contextIds) !== snapshotRead) {
            const error = new Error('The chat, Mewmory settings, or a memory you edited changed while this was running, so this result was discarded. It will be tried again.');
            error.status = 409;
            error.staleSource = !identityChanged && samePolicy && sameMemory;
            throw error;
        }
    };
    const beforeDispatch = () => assertAdmission(loadCurrentStateSync(directories, locator), readConfig(directories));
    try {
        const input = extractionInput(state, refs, asOf, options.checkpoint);
        contextIds = new Set(input.sources.filter(source => source.type !== 'chat').map(source => source.id));
        snapshotRead = readFingerprint(state, sourceCount, contextIds);
        input.provenance = { policy: POLICY_VERSION, jobId, role: 'extractor', model: config.roles.extractor.model, modelRevision: config.roles.extractor.modelRevision };
        const dataTypes = [...new Set([...input.sources.map(source => source.type), ...(input.existing.length || input.authorOverrides.length ? ['memory'] : [])])];
        dropUnsentText(state, new Set(input.sources.map(source => source.id)));
        beforeDispatch();
        testHooks.beforeModelRequest?.(state);
        const extraction = await call(directories, config, 'extractor', extractionContract(config), input,
            { dataTypes, signal: options.signal, beforeDispatch });
        usage.push(extraction.usage);
        const requestAsOf = request => Math.max(-1, ...request.refs.map(ref => sourceAt(state, ref).sequence));
        // A suggestion from a switched-off interview role is ignored, not reported as a skipped
        // interview: the author did not ask this work to run, so nothing failed. Record errors
        // from the extractor itself still reach the job's skipped count.
        const requests = modelOutput('extractor', () => applyExtraction(state, extraction.value, input, skipped,
            pawspectiveEnabled ? skipped : [], unresolved)).sort((a, b) => requestAsOf(a) - requestAsOf(b));
        // Pawspective is optional: an extractor may suggest interviews, but a disabled
        // role must not turn that suggestion into a failed batch and lose the facts.
        if (pawspectiveEnabled) for (const request of requests) {
            const interviewAsOf = requestAsOf(request);
            let interview;
            try {
                interview = interviewInput(state, request, interviewAsOf);
            } catch (error) {
                if (error.status !== 400) throw error;
                skipped.push(error.message);
                continue;
            }
            const evidenceKey = interviewEvidenceKey(state, request, interviewAsOf);
            if (state.records.some(record => record.kind === 'interview' && record.evidenceKey === evidenceKey && recordEligible(state, record, { asOf: interviewAsOf }))) continue;
            interview.provenance = { policy: POLICY_VERSION, jobId, role: 'pawspective',
                model: config.roles.pawspective.model, modelRevision: config.roles.pawspective.modelRevision };
            beforeDispatch();
            const generated = await call(directories, config, 'pawspective', PAWSPECTIVE_CONTRACT, interview,
                { dataTypes: ['memory'], signal: options.signal, beforeDispatch });
            usage.push(generated.usage);
            const records = state.records;
            const interviewAudit = state.audit.length;
            try {
                applyInterview(state, request, generated.value, interview, jobId);
            } catch (error) {
                if (error.status !== 400) throw error;
                // A half-written interview must not stay behind without its overviews.
                state.records = records;
                state.audit.length = interviewAudit;
                skipped.push(error.message);
            }
        }
        loadCurrentStateSync(directories, locator);
        if (options.signal?.aborted) fail('Mewmory request cancelled.', 499);
        return mutateState(directories, locator, current => {
            const currentConfig = readConfig(directories);
            assertAdmission(current, currentConfig);
            // Keep appended sources, concurrent recall, indexing and usage; this batch owns only its memory changes.
            current.records = state.records;
            current.audit = state.audit;
            if (current.timeline.length === state.timeline.length) {
                if (current.timeline.length === sourceCount) current.sceneNpcIds = state.sceneNpcIds;
                current.castHistory = state.castHistory;
            }
            current.index.pending ||= state.audit.length > auditLength;
            // Remember the connection that actually wrote this batch, so a later profile change
            // clears these marks even though it leaves processingVersion alone. Identities are kept
            // per semantic role version, so switching away and back does not forget the old one.
            const roleIdentities = { ...(current.roleIdentities || {}) };
            let identitiesChanged = false;
            for (const [name, identity] of Object.entries(identities)) {
                if (!identity) continue;
                const stored = roleIdentities[name];
                const book = typeof stored === 'string' ? { [roleKeys[name]]: stored } : { ...(stored || {}) };
                if (book[roleKeys[name]] !== identity) {
                    book[roleKeys[name]] = identity;
                    roleIdentities[name] = book;
                    identitiesChanged = true;
                }
            }
            if (identitiesChanged) current.roleIdentities = roleIdentities;
            const previousPolicy = current.rolePolicies?.[policy];
            current.rolePolicies = {
                ...(current.rolePolicies || {}),
                [policy]: Object.fromEntries(['extractor', 'pawspective'].map(name => {
                    const saved = previousPolicy?.[name];
                    // A profile that was already broken when the batch started must not replace a
                    // known identity for this policy. Reuse it only when the role version matches.
                    const identity = identities[name]
                        ?? (saved?.key === roleKeys[name] ? saved.identity : null);
                    return [name, { key: roleKeys[name], identity }];
                })),
            };
            for (const ref of refs) {
                const key = refKey(ref);
                current.coverage[key] = policy;
                if (checkpointContent) {
                    current.checkpoints[key] = policy;
                    (current.checkpointContent ??= {})[key] = checkpointContent;
                }
            }
            Object.assign(current.jobs.find(job => job.id === jobId), { status: 'complete', finishedAt: Date.now(), usage,
                reviewLedger: true, skipped: skipped.length, skippedReasons: [...new Set(skipped)].slice(0, 3) });
            if (unresolved.length && refs.every(ref => sourceAt(current, ref).sequence >= (current.groupStart || 0))) {
                createReviewBatch(current, unresolved, {
                    jobId, refs, input, memoryRefs: reviewMemorySources(state, input), policy: admittedReviewPolicy,
                    automatic: currentConfig.autoUpdate && !overDailyLimit(directories, currentConfig),
                });
            }
            addUsage(current, usage);
        });
    } catch (error) {
        mutateState(directories, locator, current => {
            const job = current.jobs.find(item => item.id === jobId);
            if (!job || current.branchId !== state.branchId) return;
            Object.assign(job, isStaleSourceError(error)
                ? { status: 'superseded', finishedAt: Date.now(), usage }
                : { status: 'failed', error: error.message, finishedAt: Date.now(), usage });
            addUsage(current, usage);
        }, undefined, { existingOnly: true });
        throw error;
    }
}

export async function processBatch(directories, locator, options = {}, call = callJsonRole) {
    const key = statePath(directories, locator);
    if (running.has(key)) {
        await running.get(key);
        return loadCurrentState(directories, locator);
    }
    const job = runBatch(directories, locator, options, call);
    running.set(key, job);
    const endWork = beginServerWork();
    try {
        const result = await job;
        if (result.reviewBatches?.length) {
            const { restorePendingReviewVisibility } = await import('./visibility.js');
            try {
                restorePendingReviewVisibility(directories, locator, result);
            } catch (error) {
                // The completed memory batch stays committed. Visibility is retried by the worker.
                console.warn('[Mewmory] Could not show sources held for review:', error.message);
            }
        }
        testHooks.afterBatch?.(result);
        return result;
    } finally {
        running.delete(key);
        endWork();
    }
}

function reviewInput(state, batch) {
    const lookups = eligibilityLookups(state);
    const source = ref => {
        const value = extractionSource(ref, state.sources[ref.id].type, sourceAt(state, ref));
        return ref.length === undefined ? value : { ...value, text: clipText(value.text, ref.length), shortened: true };
    };
    const records = shown => shown.flatMap(({ id, version }) => {
        const record = Number.isInteger(version) && recordRevisionIn(state, lookups, id, version);
        return record ? [record] : [];
    });
    return {
        policy: POLICY_VERSION, mode: 'live_update', asOf: batch.asOf, provenance: batch.provenance,
        sources: batch.sourceRefs.map(source),
        existing: records(batch.shown), authorOverrides: records(batch.overrides),
        commitmentChecks: batch.commitmentChecks || [],
        repairCastCurrent: refKey(state.timeline.at(-1)) === refKey(batch.refs.at(-1)),
    };
}

function admitLegacyReview(state, config, id, reviewedRefs) {
    const legacy = getLegacyReview(state, config, id, reviewedRefs);
    if (!legacy) return null;
    const refs = legacy.sourceRefs;
    const asOf = sourceAt(state, refs.at(-1)).sequence;
    const input = extractionInput(state, refs, asOf, false);
    input.provenance = { policy: POLICY_VERSION, jobId: id, role: 'extractor',
        model: config.roles.extractor.model, modelRevision: config.roles.extractor.modelRevision };
    createReviewBatch(state, [{ id, key: id, kind: 'legacy', reason: 'Earlier update needs a source review.' }], {
        jobId: id, refs, input, memoryRefs: reviewMemorySources(state, input), policy: reviewPolicy(config), automatic: false,
    });
    return lookupReview(state, id);
}

/** Durable admission happens before any remote work and spends the automatic opportunity. */
export function admitReviewAttempt(directories, locator, state, config, { id, automatic, reviewedRefs }) {
    const attemptId = randomUUID();
    let itemIds;
    const saved = mutateState(directories, locator, current => {
        const batch = automatic ? current.reviewBatches?.find(batch => batch.id === id && batch.automatic)
            : lookupReview(current, id) || admitLegacyReview(current, config, id, reviewedRefs);
        if (!batch) {
            if (!automatic) fail('That memory no longer needs review. Reload Mewmory.', 409);
            return;
        }
        const items = automatic ? batch.items : batch.items.filter(item => item.id === id);
        itemIds = items.map(item => item.id);
        for (const item of items) item.attempts = (item.attempts || 0) + 1;
        batch.automatic = false;
        batch.attempt = { id: attemptId, itemIds, startedAt: Date.now() };
    }, state.revision, { existingOnly: true });
    return itemIds ? { state: saved, attemptId, itemIds } : null;
}

/** Repair applies only to the work still open under this attempt at commit time. */
export async function runReviewAttempt(directories, locator, { attemptId, signal, automatic, stillFollowing }, call = callJsonRole) {
    let state;
    let usage;
    const getBatch = current => current?.reviewBatches?.find(batch => batch.attempt?.id === attemptId);
    try {
        signal.throwIfAborted();
        state = loadCurrentStateSync(directories, locator);
        const batch = getBatch(state);
        if (!batch) return;
        const config = readConfig(directories);
        if (!config.roles.extractor.enabled || (automatic && (!config.autoUpdate || !stillFollowing())) || overDailyLimit(directories, config)) return;
        const items = batch.items.filter(item => batch.attempt.itemIds.includes(item.id));
        const legacy = items[0]?.kind === 'legacy';
        const input = reviewInput(state, batch);
        const payload = legacy ? input : targetedRepairInput(input, items);
        const dataTypes = [...new Set([...payload.sources.map(source => source.type),
            ...(!legacy || input.existing.length || input.authorOverrides.length ? ['memory'] : [])])];
        let dispatched = false;
        const beforeDispatch = () => {
            signal.throwIfAborted();
            const live = getBatch(loadCurrentStateSync(directories, locator));
            const liveConfig = readConfig(directories);
            if (dispatched || !live || live.policy !== reviewPolicy(liveConfig)
                || items.some(item => !live.items.some(open => open.id === item.id))
                || (automatic && (!liveConfig.autoUpdate || !stillFollowing())) || overDailyLimit(directories, liveConfig)) {
                fail('Those memories changed or this repair is no longer available. Review them again before retrying.', 409);
            }
            dispatched = true;
        };
        const model = await call(directories, config, 'extractor', legacy ? extractionContract(config) : EXTRACTION_REPAIR_CONTRACT,
            payload, { dataTypes, signal, beforeDispatch, useFallbacks: false });
        usage = model.usage;
        signal.throwIfAborted();
        loadCurrentStateSync(directories, locator);
        mutateState(directories, locator, current => {
            const live = getBatch(current);
            if (!live || current.branchId !== state.branchId || live.policy !== reviewPolicy(readConfig(directories))) return;
            const open = live.items.filter(item => live.attempt.itemIds.includes(item.id));
            const currentInput = { ...input, repairCastCurrent: input.repairCastCurrent
                && refKey(current.timeline.at(-1)) === refKey(live.refs.at(-1)) };
            const before = current.audit.length;
            if (legacy) {
                const unresolved = [];
                const sceneNpcIds = current.sceneNpcIds;
                const castHistory = current.castHistory;
                modelOutput('extractor', () => applyExtraction(current, model.value, currentInput, [], [], unresolved));
                current.sceneNpcIds = sceneNpcIds;
                current.castHistory = castHistory;
                const job = current.jobs.find(job => 'legacy:' + job.id === live.id);
                if (job) job.reviewed = true;
                const recordIds = [...new Set(current.audit.slice(before).map(entry => entry.recordId))];
                removeReviewItems(current, live, open, 'saved', recordIds);
                createReviewBatch(current, unresolved, { jobId: attemptId, refs: live.refs, input: currentInput,
                    memoryRefs: reviewMemorySources(state, input), policy: live.policy, automatic: false });
            } else {
                const remaining = new Set(applyTargetedRepair(current, model.value, currentInput, open).map(item => item.id));
                for (const item of open.filter(item => !remaining.has(item.id))) {
                    removeReviewItems(current, live, [item], 'saved', [item.recordId]);
                }
                live.versions = reviewVersions(current, live.versions.map(record => record.id));
            }
            delete live.attempt;
            if (usage) addUsage(current, [usage]);
            usage = null;
        }, undefined, { existingOnly: true });
    } catch (error) {
        if (!signal.aborted && !error.status) console.warn('[Mewmory] Memory review could not finish:', error.message);
    } finally {
        if (state) mutateState(directories, locator, current => {
            if (current.branchId !== state.branchId) return;
            const batch = getBatch(current);
            if (batch) delete batch.attempt;
            if (usage) addUsage(current, [usage]);
        }, undefined, { existingOnly: true });
    }
}
