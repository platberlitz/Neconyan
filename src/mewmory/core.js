import { createHash, randomUUID } from 'node:crypto';
import { getActiveCompanionResults, isEmptyOutputSentinel } from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const POLICY_VERSION = 'mewmory-2';
export const RECORD_KINDS = ['entity', 'state', 'event', 'relationship', 'knowledge', 'commitment', 'interview', 'overview'];
export const ROLE_NAMES = ['extractor', 'pawspective', 'embedding', 'selector', 'fallback'];
export const SOURCE_TYPES = ['chat', 'character', 'lore', 'memory', 'file'];
export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const refKey = ref => ref.id + '@' + ref.revision;
export const uniqueRefs = refs => [...new Map(refs.map(ref => [refKey(ref), ref])).values()];

export function fail(message, status = 400) {
    throw Object.assign(new Error(message), { status });
}

export function object(value, label = 'Value') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(label + ' is in the wrong format.');
    return value;
}

export function text(value, label, max = 32000, optional = false) {
    if (optional && (value === undefined || value === '')) return '';
    if (typeof value !== 'string' || !value.trim() || value.length > max) fail(formatLocaleSlots(uiText('${0} is empty or too long.'), label));
    return value.trim();
}

/** Folds case, spacing, dash styles and quote or emphasis marks so a copied quote still matches its message. */
function looseText(value) {
    const source = String(value);
    const chars = [];
    const map = [];
    for (let index = 0; index < source.length; index++) {
        for (let char of source[index].normalize('NFKC').toLocaleLowerCase()) {
            if (/\s/u.test(char)) {
                if (chars.length && chars.at(-1) !== ' ') {
                    chars.push(' ');
                    map.push(index);
                }
                continue;
            }
            if (/[*_~`"'\u2018\u2019\u201c\u201d\u00ab\u00bb\u201e]/u.test(char)) continue;
            if (/[\u2010-\u2015\u2212]/u.test(char)) char = '-';
            chars.push(char);
            map.push(index);
        }
    }
    return { text: chars.join(''), map };
}

/** Returns the exact passage of sourceText that quote copies, allowing '...' gaps, or '' when it is not there. */
export function findQuote(sourceText, quote) {
    const source = looseText(sourceText);
    const parts = looseText(quote).text.split('...')
        .map(part => part.replace(/^[\s.,;:!?-]+|[\s.,;:!?-]+$/gu, '')).filter(Boolean);
    if (parts.join('').length < 3) return '';
    let start = -1;
    let end = 0;
    for (const part of parts) {
        const found = source.text.indexOf(part, end);
        if (found < 0) return '';
        if (start < 0) start = found;
        end = found + part.length;
    }
    return String(sourceText).slice(source.map[start], source.map[end - 1] + 1);
}

export function list(value, label, max = 100) {
    if (!Array.isArray(value) || value.length > max) fail(label + ' is not a list, or has too many items.');
    return value;
}

export function id(value, label = 'ID') {
    const result = text(value, label, 160);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(result)) fail(label + ' may only use letters, numbers, and the symbols _ . : -');
    return result;
}

export function strings(value = [], label = 'IDs', max = 32) {
    return [...new Set(list(value, label, max).map(item => id(item, label)))];
}

export function newState(locator) {
    const branchId = randomUUID();
    return {
        format: 1, revision: 0, storyId: branchId, branchId, sourceNamespace: branchId, locator, parent: null,
        enabled: false, activeNpcIds: null, sceneNpcIds: null, castHistory: [],
        sources: {}, timeline: [], inheritedTimeline: [], contextSources: [], records: [], overrides: [],
        coverage: {}, checkpoints: {}, jobs: [], audit: [], recalls: [],
        index: { version: '', vectors: {}, pending: true },
        excludedSources: [], updatedAt: Date.now(),
    };
}

export function sourceAt(state, ref) {
    const source = Object.hasOwn(state.sources, ref?.id) ? state.sources[ref.id] : null;
    return source?.revisions.find(revision => revision.revision === ref.revision);
}

/** The mark a whole-chat change leaves on a message that was already read into memory. */
export const READ_EARLIER = 'read-earlier';

/** True once a message has been read into memory, under the current settings or earlier ones. */
export const sourceRead = (marks, ref) => Object.hasOwn(marks || {}, refKey(ref));

/**
 * A card, lorebook entry, correction, exclusion or model change used to erase every
 * mark, so automatic updates re-read the whole chat at full price. The marks stay
 * instead, flagged as read earlier: the memories still count, and only an explicit
 * re-read replaces them. Marks for messages no longer in the chat are dropped.
 */
export function retireCoverage(state, retire = () => true) {
    const current = new Set(state.timeline.map(refKey));
    for (const marks of [state.coverage, state.checkpoints]) {
        for (const key of Object.keys(marks)) {
            if (!current.has(key)) delete marks[key];
            else if (retire(marks[key])) marks[key] = READ_EARLIER;
        }
    }
    for (const key of Object.keys(state.checkpointContent || {})) {
        if (!state.checkpoints[key] || state.checkpoints[key] === READ_EARLIER) delete state.checkpointContent[key];
    }
}

/** Messages read in the same batch as records that are going away lose their memories too, so they are read again. */
export function forgetReaders(records, state) {
    for (const key of new Set(records.flatMap(record => record.inputRefs || []).map(refKey))) {
        delete state.coverage[key];
        delete state.checkpoints[key];
        if (state.checkpointContent) delete state.checkpointContent[key];
    }
}

/** Records built on the given one, directly or through other records. */
export function dependantRecords(state, recordId) {
    const ids = new Set([recordId]);
    const found = [];
    for (let grew = true; grew;) {
        grew = false;
        for (const record of state.records) {
            if (ids.has(record.id) || !(record.dependencies || []).some(dependency => ids.has(dependency.id))) continue;
            ids.add(record.id);
            found.push(record);
            grew = true;
        }
    }
    return found;
}

export function sourceEligible(state, ref, asOf = Infinity) {
    const source = state.sources[ref?.id];
    const revision = source && sourceAt(state, ref);
    return Boolean(source?.active && source.current === ref.revision && revision?.enabled
        && !state.excludedSources.includes(ref.id)
        && (source.type !== 'file' || !revision.meta?.parentRef || (state.sources[revision.meta.parentRef.id]?.type === 'chat'
            && sourceEligible(state, revision.meta.parentRef, asOf)))
        && (source.type !== 'chat' || revision.sequence <= asOf));
}

/** A group source's listeners may change without producing a new text revision. */
export function groupMemoryScope(state) {
    if (!state.locator.group) return null;
    return [state.groupStart || 0, state.groupMemoryRules || {},
        state.groupMemoryMembers || state.contextSources.map(ref => sourceAt(state, ref)?.meta?.avatar).filter(Boolean).sort()];
}

export function sourceReadScope(state, refs) {
    return hash([state.branchId, state.storyId, groupMemoryScope(state), refs.map(ref => [
        ref, sourceEligible(state, ref), sourceAt(state, ref)?.hash, state.sources[ref.id]?.audience,
    ])]);
}

export function pendingReviewHolds(state) {
    return new Set((state.reviewBatches || []).flatMap(batch => batch.refs).map(refKey));
}

export function finishReviewItems(state, items, status, recordIds = []) {
    if (!items.length) return;
    const at = Date.now();
    state.reviewOutcomes = [...(state.reviewOutcomes || []), ...items.map(item => ({
        id: item.id, status, at, count: 1, ...(recordIds.length ? { recordIds } : {}),
    }))].slice(-40);
}

export function recordReviewScope(record) {
    if (!record) return null;
    const { version, status, excluded, asOf, provenance, dependencies, refs, evidenceRefs, inputRefs } = record;
    return hash([version, status, excluded, asOf, provenance?.audience, provenance?.horizon, provenance?.floor,
        dependencies, refs, evidenceRefs, inputRefs]);
}

/** Drop the proposal together with its hold as soon as its evidence or record scope changes. */
export function prunePendingReviews(state, policy) {
    if (!state.reviewBatches?.length) return;
    const records = new Map(state.records.map(record => [record.id, record]));
    state.reviewBatches = state.reviewBatches.filter(batch => {
        const valid = state.enabled && batch.lastDisableId === state.lastDisableId
            && (!policy || batch.policy === policy)
            && batch.scope === sourceReadScope(state, batch.scopeRefs)
            && batch.versions.every(({ id, scope }) => recordReviewScope(records.get(id)) === scope);
        if (!valid) finishReviewItems(state, batch.items, 'source_changed');
        return valid;
    });
}

function recordContent(record) {
    const content = { ...record };
    for (const key of ['version', 'createdAt', 'provenance', 'inputRefs', 'origin', 'authorOverride', 'pinned', 'excluded',
        'status', 'significance', 'evidenceRefs', 'restoredOrigin']) delete content[key];
    return hash(content);
}

/** Counts the lookup tables built, so a test can show a caller does not rebuild them per record. */
export const eligibilityStats = { builds: 0 };

/**
 * Tables over a state's records and audit, built on first use, for a caller that asks about many records of a
 * state it does not edit meanwhile (eligibleRecords, inspection, assembling a reply's context): scanning the
 * records and the audit for each of a few hundred records made listing them take seconds. A caller that asks about
 * one record at a time passes nothing and scans, which is the cheaper way to ask once.
 */
export function eligibilityLookups(state) {
    let built;
    return () => {
        if (built) return built;
        eligibilityStats.builds++;
        const byId = new Map();
        const entities = new Map();
        const audit = new Map();
        const add = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);
        for (const record of state.records) {
            if (!byId.has(record.id)) byId.set(record.id, record);
            if (record.kind === 'entity') add(entities, record.entityId, record);
        }
        for (const entry of state.audit) add(audit, entry.recordId, entry);
        return built = { byId, entities, audit };
    };
}

/** A development preserves history; a correction invalidates the superseded interpretation. */
export function recordRevision(state, id, version) {
    const current = state.records.find(record => record.id === id);
    if (!current || current.version === version) return current;
    if (current.excluded || ['invalidated', 'deleted'].includes(current.status)) return null;
    const changes = state.audit.filter(entry => entry.recordId === id && entry.afterVersion > version);
    const previous = changes.find(entry => entry.before?.version === version)?.before;
    if (!previous) return null;
    return recordContent(previous) === recordContent(current) || changes.every(entry => entry.historical)
        ? previous : null;
}

export function recordEligible(state, record, { asOf = Infinity, includeExcluded = false } = {}, seen = new Set()) {
    if (!record || record.storyId !== state.storyId || record.branchId !== state.branchId
        || record.asOf > asOf || ['invalidated', 'deleted'].includes(record.status)
        || (!includeExcluded && record.excluded) || seen.has(record.id + '@' + record.version)) return false;
    if (!record.refs.length || ![...record.refs, ...(record.evidenceRefs || [])]
        .every(ref => sourceEligible(state, ref, asOf))) return false;
    // A curator may inspect a whole batch; character knowledge is bounded by the cited evidence.
    if (!(record.inputRefs || []).every(ref => sourceEligible(state, ref))) return false;
    const next = new Set(seen).add(record.id + '@' + record.version);
    if (['knowledge', 'interview', 'overview'].includes(record.kind)) {
        const owners = state.records.filter(owner => owner.kind === 'entity' && owner.entityId === record.ownerId)
            .flatMap(owner => owner.asOf <= asOf ? [owner] : state.audit
                .filter(entry => entry.recordId === owner.id && entry.before?.asOf <= asOf)
                .map(entry => recordRevision(state, owner.id, entry.before.version)));
        const owner = currentRecords(owners.filter(owner => recordEligible(state, owner, { asOf }, next)), owner => owner.entityId)[0];
        if (record.ownerId === 'player' || !owner?.isCharacter) return false;
    }
    return (record.dependencies || []).every(dependency => {
        const parent = recordRevision(state, dependency.id, dependency.version);
        return recordEligible(state, parent, { asOf, includeExcluded }, next);
    });
}

/** recordRevision answered from the tables of eligibilityLookups. */
export function recordRevisionIn(state, lookups, id, version) {
    const current = lookups().byId.get(id);
    if (!current || current.version === version) return current;
    if (current.excluded || ['invalidated', 'deleted'].includes(current.status)) return null;
    const changes = (lookups().audit.get(id) ?? []).filter(entry => entry.afterVersion > version);
    const previous = changes.find(entry => entry.before?.version === version)?.before;
    if (!previous) return null;
    return recordContent(previous) === recordContent(current) || changes.every(entry => entry.historical)
        ? previous : null;
}

/** recordEligible answered from the tables of eligibilityLookups; the rules are the same lines as above. */
export function recordEligibleIn(state, lookups, record, { asOf = Infinity, includeExcluded = false } = {}, seen = new Set()) {
    if (!record || record.storyId !== state.storyId || record.branchId !== state.branchId
        || record.asOf > asOf || ['invalidated', 'deleted'].includes(record.status)
        || (!includeExcluded && record.excluded) || seen.has(record.id + '@' + record.version)) return false;
    if (!record.refs.length || ![...record.refs, ...(record.evidenceRefs || [])]
        .every(ref => sourceEligible(state, ref, asOf))) return false;
    if (!(record.inputRefs || []).every(ref => sourceEligible(state, ref))) return false;
    const next = new Set(seen).add(record.id + '@' + record.version);
    if (['knowledge', 'interview', 'overview'].includes(record.kind)) {
        const owners = (lookups().entities.get(record.ownerId) ?? [])
            .flatMap(owner => owner.asOf <= asOf ? [owner] : (lookups().audit.get(owner.id) ?? [])
                .filter(entry => entry.before?.asOf <= asOf)
                .map(entry => recordRevisionIn(state, lookups, owner.id, entry.before.version)));
        const owner = currentRecords(owners.filter(owner => recordEligibleIn(state, lookups, owner, { asOf }, next)), owner => owner.entityId)[0];
        if (record.ownerId === 'player' || !owner?.isCharacter) return false;
    }
    return (record.dependencies || []).every(dependency => recordEligibleIn(state, lookups,
        recordRevisionIn(state, lookups, dependency.id, dependency.version), { asOf, includeExcluded }, next));
}

export function eligibleRecords(state, options) {
    const lookups = eligibilityLookups(state);
    return state.records.flatMap(record => {
        if (recordEligibleIn(state, lookups, record, options)) return [record];
        if (!Number.isFinite(options?.asOf) || record.asOf <= options.asOf) return [];
        const historical = (lookups().audit.get(record.id) ?? []).filter(entry => entry.before?.asOf <= options.asOf)
            .map(entry => recordRevisionIn(state, lookups, record.id, entry.before.version))
            .filter(candidate => recordEligibleIn(state, lookups, candidate, options))
            .sort((a, b) => b.asOf - a.asOf || b.version - a.version);
        return historical.slice(0, 1);
    });
}

export function currentRecords(records, key) {
    const current = new Map();
    for (const record of records) {
        const name = key(record);
        const previous = current.get(name);
        if (!previous || record.asOf > previous.asOf || (record.asOf === previous.asOf && record.createdAt >= previous.createdAt)) {
            current.set(name, record);
        }
    }
    return [...current.values()];
}

function appendSource(state, sourceId, type, value) {
    const source = state.sources[sourceId] ??= { id: sourceId, type, current: 0, active: true, revisions: [] };
    const fingerprint = hash(value);
    const previous = source.revisions.at(-1);
    if (previous?.hash !== fingerprint || !source.active) {
        source.current++;
        source.revisions.push({ ...value, revision: source.current, hash: fingerprint });
        state.index.pending = true;
    }
    source.active = true;
    return { id: sourceId, revision: source.current };
}

/** Read completed tracker notes from the accepted alternative, independently of display/history settings. */
function trackerSource(message, previous, trackerAgentIds) {
    const known = new Set([...(previous?.revisions || []).flatMap(revision =>
        (revision.trackerOutputs || []).map(output => output.agentId)), ...trackerAgentIds]);
    const trackerOutputs = Object.entries(getActiveCompanionResults(message))
        .filter(([agentId, result]) => result?.status === 'done' && typeof result.content === 'string'
            && result.content.trim() && !isEmptyOutputSentinel(result.content)
            && (result.agentCategory ? result.agentCategory === 'tracker' : known.has(agentId)))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([agentId, result]) => ({ agentId, name: String(result.agentName || agentId), text: result.content.trim() }));
    if (!trackerOutputs.length) return {};
    const storyText = String(message.mes ?? '');
    return { storyText, trackerOutputs, text: [storyText, ...trackerOutputs.map(output =>
        '[Tracker output: ' + output.name + '; supplementary state, not dialogue]\n' + output.text)].join('\n\n') };
}

/**
 * Reconcile only accepted, persisted messages and their completed trackers. Rejected alternatives never enter.
 * `groupStart` is the chat index of a group chat's memory starting point (0 for none); left out, the saved one stays.
 */
export function syncSources(state, messages, context = [], { trackerAgentIds = [], groupStart, groupMemoryRules, groupMemoryMembers } = {}) {
    const previousTimeline = state.timeline;
    const previousGroup = groupMemoryScope(state);
    let audienceChanged = false;
    const extractionContext = refs => refs.filter(ref => state.sources[ref.id]?.type !== 'file').map(refKey).join(',');
    const previousContext = extractionContext(state.contextSources);
    const occurrences = new Map();
    const inherited = state.inheritedTimeline || [];
    const previousLocal = previousTimeline.slice(inherited.length);
    {
        const previousGroups = new Map();
        for (const ref of previousLocal) {
            if (state.sources[ref.id]?.messageId) continue;
            const identity = state.sources[ref.id]?.identity ?? 'legacy';
            const group = previousGroups.get(identity) || [];
            group.push(ref);
            previousGroups.set(identity, group);
        }
        const currentCounts = new Map();
        for (const message of messages) {
            for (const identity of new Set([message.send_date, ...(message.swipe_info || []).map(swipe => swipe?.send_date)]
                .map(date => String(date ?? 'undated')))) {
                currentCounts.set(identity, (currentCounts.get(identity) || 0) + 1);
            }
        }
        for (const [identity, refs] of previousGroups) {
            if ((refs.length > 1 || ['undated', 'legacy'].includes(identity)) && refs.length > (currentCounts.get(identity) || 0)) {
                // Duplicate/missing dates cannot identify which occurrence was removed. Rebuild the affected group.
                purgeSources(state, refs.map(ref => ref.id));
            }
        }
    }
    const identities = new Map(Object.values(state.sources).filter(source => source.messageId).map(source => [source.messageId, source.id]));
    const assigned = new Set();
    const local = messages.map((message, index) => {
        const sequence = inherited.length + index;
        const identity = String(message.send_date ?? 'position:' + index);
        const occurrence = occurrences.get(identity) || 0;
        occurrences.set(identity, occurrence + 1);
        let sourceId = identities.get(message.mewmory_id);
        if (!sourceId && message.mewmory_id) {
            const dates = new Set([message.send_date, ...(message.swipe_info || []).map(swipe => swipe?.send_date)]
                .map(date => String(date ?? 'undated')));
            // Migrate accepted legacy sources in place so existing corrections keep their references.
            sourceId = previousLocal.find(ref => !assigned.has(ref.id) && !state.sources[ref.id]?.messageId
                && state.sources[ref.id]?.active && dates.has(state.sources[ref.id]?.identity))?.id;
        }
        sourceId ||= 'chat:' + hash([message.mewmory_id || identity, occurrence, ...(inherited.length ? [state.sourceNamespace] : [])]).slice(0, 32);
        if (assigned.has(sourceId)) fail(uiText('Some messages in this chat share the same ID, so Mewmory cannot tell them apart. Reload the page and save the chat, then try again.'), 409);
        assigned.add(sourceId);
        const prior = state.sources[sourceId];
        const audience = message.extra?.group_scene;
        if (state.locator.group && prior?.active && (prior.audience || audience)
            && hash(prior.audience || null) !== hash(audience || null)) audienceChanged = true;
        const attachments = (message.extra?.media || []).map(item => item.title).filter(item => typeof item === 'string');
        const ref = appendSource(state, sourceId, 'chat', {
            text: String(message.mes ?? ''), speaker: String(message.name ?? ''),
            isPlayer: Boolean(message.is_user), sequence,
            // Messages hidden only to fit the context size stay readable, so their memories survive.
            enabled: (!message.is_system || message.extra?.mewmoryKeepHidden === true) && !message.extra?.mewmoryExclude,
            // Selection identity matters even if two swipes happen to contain the same words.
            acceptedAlternative: Number.isInteger(message.swipe_id) ? message.swipe_id : 0,
            attachments, storyTime: null,
            ...trackerSource(message, state.sources[sourceId], trackerAgentIds),
        });
        state.sources[sourceId].identity = String(message.send_date ?? 'undated');
        if (message.mewmory_id) state.sources[sourceId].messageId = message.mewmory_id;
        // Who heard a group line sits beside its revisions, so changing it never re-reads the message.
        if (audience && typeof audience === 'object') state.sources[sourceId].audience = structuredClone(audience);
        else delete state.sources[sourceId].audience;
        return ref;
    });
    const timeline = [...inherited, ...local];
    // Lines before the starting point, inherited ones included, are out of every member's memory.
    if (Number.isSafeInteger(groupStart) && groupStart > 0) state.groupStart = inherited.length + groupStart;
    else if (groupStart !== undefined) delete state.groupStart;
    if (state.locator.group && groupMemoryRules !== undefined) state.groupMemoryRules = groupMemoryRules;
    if (state.locator.group && groupMemoryMembers !== undefined) state.groupMemoryMembers = groupMemoryMembers;
    const remaining = new Set(timeline.map(ref => ref.id));
    const deleted = previousTimeline.filter(ref => !remaining.has(ref.id)).map(ref => ref.id);
    if (deleted.length) purgeSources(state, deleted);
    state.timeline = timeline;
    const contextSources = context.filter(source => source.type !== 'file' || !Number.isInteger(source.meta?.messageIndex)
        || source.meta.parentRef || local[source.meta.messageIndex]).map(source => appendSource(state, source.id, source.type, {
        text: source.text, speaker: source.name, sequence: -1, enabled: source.enabled !== false,
        entityId: source.entityId || '', meta: { ...source.meta,
            ...(source.type === 'file' && Number.isInteger(source.meta?.messageIndex)
                ? { parentRef: source.meta.parentRef || local[source.meta.messageIndex] } : {}) },
    }));
    const activeContext = new Set(contextSources.map(ref => ref.id));
    for (const sourceId of state.contextSources.map(ref => ref.id)) {
        if (!activeContext.has(sourceId) && state.sources[sourceId]) state.sources[sourceId].active = false;
    }
    state.contextSources = contextSources;
    // Keep the earlier-read guarantees for hiding and automatic updates. An explicit
    // checkpoint cannot treat a review run for other listeners as current preservation.
    if (state.locator.group && (audienceChanged || hash(previousGroup) !== hash(groupMemoryScope(state)))) {
        for (const key of Object.keys(state.checkpoints)) state.checkpoints[key] = READ_EARLIER;
        delete state.checkpointContent;
    }
    const changedAt = timeline.findIndex((ref, index) => previousTimeline[index] && refKey(ref) !== refKey(previousTimeline[index]));
    if (previousContext !== extractionContext(contextSources)) {
        retireCoverage(state);
    } else if (changedAt >= 0) {
        const changedIds = new Set(timeline.filter((ref, index) => previousTimeline[index]
            && refKey(ref) !== refKey(previousTimeline[index])).map(ref => ref.id));
        const affectedInputs = state.records.filter(record => record.inputRefs?.some(ref => changedIds.has(ref.id)))
            .flatMap(record => record.inputRefs).map(ref => sourceAt(state, ref)?.sequence).filter(sequence => sequence >= 0);
        const restartAt = Math.min(changedAt, ...affectedInputs);
        for (const ref of [...previousTimeline.slice(restartAt), ...timeline.slice(restartAt)]) {
            const key = refKey(ref);
            delete state.coverage[key];
            delete state.checkpoints[key];
            if (state.checkpointContent) delete state.checkpointContent[key];
        }
    }
    prunePendingReviews(state);
    return state;
}

/** Deleting a message purges its copies, dependent prose, undo copies, and search vectors. */
export function purgeSources(state, sourceIds) {
    const removedSources = new Set(sourceIds);
    for (const source of Object.values(state.sources)) {
        if (source.type === 'file' && source.revisions.some(revision => removedSources.has(revision.meta?.parentRef?.id))) removedSources.add(source.id);
    }
    const removedVersions = new Set();
    const revisions = [...state.records, ...state.audit.map(entry => entry.before).filter(Boolean)];
    let changed = true;
    while (changed) {
        changed = false;
        for (const record of revisions) {
            const key = record.id + '@' + record.version;
            if (removedVersions.has(key)) continue;
            if ([...record.refs, ...(record.inputRefs || []), ...(record.evidenceRefs || [])].some(ref => removedSources.has(ref.id))
                || record.dependencies.some(ref => removedVersions.has(ref.id + '@' + ref.version))) {
                removedVersions.add(key);
                changed = true;
            }
        }
    }
    const removedRecords = new Set(state.records.filter(record => removedVersions.has(record.id + '@' + record.version)).map(record => record.id));
    for (const sourceId of removedSources) {
        const source = state.sources[sourceId];
        if (source) state.sources[sourceId] = { id: sourceId, type: source.type, current: source.current,
            messageId: source.messageId, active: false, revisions: [] };
    }
    state.timeline = state.timeline.filter(ref => !removedSources.has(ref.id));
    state.inheritedTimeline = (state.inheritedTimeline || []).filter(ref => !removedSources.has(ref.id));
    state.contextSources = state.contextSources.filter(ref => !removedSources.has(ref.id));
    state.excludedSources = state.excludedSources.filter(id => !removedSources.has(id));
    state.records = state.records.filter(record => !removedRecords.has(record.id));
    for (const outcome of state.reviewOutcomes || []) {
        if (outcome.recordIds) outcome.recordIds = outcome.recordIds.filter(id => !removedRecords.has(id));
    }
    state.audit = state.audit.filter(entry => !removedRecords.has(entry.recordId)
        && (!entry.before || !removedVersions.has(entry.before.id + '@' + entry.before.version)));
    state.overrides = state.overrides.filter(entry => !removedRecords.has(entry.id));
    state.castHistory = (state.castHistory || []).filter(entry => entry.refs.every(ref => !removedSources.has(ref.id)));
    state.sceneNpcIds = null;
    state.recalls = [];
    state.preview = null;
    // Keep paid vectors for surviving documents. Record search text can also contain a
    // name or alias taken from an entity record, even without an evidence link to it.
    const snapshots = [state.index, state.index.build].filter(snapshot => snapshot?.vectors);
    if (snapshots.length) {
        const removedNames = new Set(revisions.filter(record => record.kind === 'entity'
            && removedVersions.has(record.id + '@' + record.version)).map(record => record.entityId));
        const recordIds = new Set(state.records.filter(record => !removedNames.has(record.ownerId || record.entityId)
            && !record.subjectIds.some(id => removedNames.has(id))).map(record => record.id));
        const passageRefs = new Set([...state.timeline, ...state.contextSources].map(refKey));
        for (const snapshot of snapshots) {
            snapshot.vectors = Object.fromEntries(Object.entries(snapshot.vectors).filter(([id]) =>
                recordIds.has(id) || (id.startsWith('source:') && passageRefs.has(id.slice('source:'.length, id.lastIndexOf(':'))))));
        }
    }
    state.index.pending = true;
    forgetReaders(revisions.filter(record => removedVersions.has(record.id + '@' + record.version)), state);
    retireCoverage(state);
    prunePendingReviews(state);
}

export function sourceFingerprint(state) {
    const value = [state.storyId, state.branchId,
        [...state.timeline, ...state.contextSources].map(ref => [ref, sourceAt(state, ref)?.hash]), state.excludedSources];
    const audiences = state.timeline.flatMap(ref => state.sources[ref.id]?.audience ? [[ref.id, state.sources[ref.id].audience]] : []);
    const scene = [...audiences.length ? [audiences] : [], ...state.locator.group ? [groupMemoryScope(state)] : []];
    return hash(scene.length ? [...value, ...scene] : value);
}

export function forkState(parent, locator, through, messages) {
    through = Math.max(through, (parent.inheritedTimeline?.length || 0) - 1);
    const state = structuredClone(parent);
    state.branchId = randomUUID();
    state.locator = locator;
    state.parent = { branchId: parent.branchId, locator: parent.locator, through };
    state.revision = 0;
    const projected = eligibleRecords(parent, { asOf: through, includeExcluded: true });
    state.records = [...new Map([...state.records.filter(record => record.asOf <= through), ...projected]
        .map(record => [record.id, record])).values()];
    state.timeline = state.timeline.filter(ref => sourceAt(state, ref)?.sequence <= through);
    state.contextSources = state.contextSources.filter(ref => {
        const source = state.sources[ref.id];
        const parentRef = sourceAt(state, ref)?.meta?.parentRef;
        return source.type !== 'file' || !parentRef || sourceAt(parent, parentRef)?.sequence <= through;
    });
    const visible = new Set([...state.timeline, ...state.contextSources].map(ref => ref.id));
    state.sources = Object.fromEntries(Object.entries(state.sources).filter(([key]) => visible.has(key)));
    state.records = state.records.map(record => ({ ...record, branchId: state.branchId }));
    copyRecordHistory(state);
    for (const record of [...state.records, ...state.audit.map(entry => entry.before).filter(Boolean)]) {
        // Curator input outside the copied prefix is not evidence for the character's earlier view.
        if (record.inputRefs) record.inputRefs = record.inputRefs.filter(ref => visible.has(ref.id));
    }
    state.recalls = [];
    state.preview = null;
    state.jobs = [];
    delete state.reviewBatches;
    delete state.reviewOutcomes;
    delete state.scratchpadCreations;
    state.processing = null;
    // The parent's unfinished message restoration belongs to the parent's chat.
    // The child chat rows are the branch save's own snapshot; this memory-state
    // fork must not rewrite their visibility flags.
    state.visibilityRestore = null;
    state.coverage = {};
    state.checkpoints = {};
    delete state.checkpointContent;
    state.activeNpcIds = null;
    state.sceneNpcIds = null;
    state.castHistory = (state.castHistory || []).filter(entry => entry.asOf <= through);
    state.index = { version: '', vectors: {}, pending: true };
    // The child owns its copied history. Later edits and future records in the parent cannot enter.
    syncSources(state, messages, knownContext(state));
    return state;
}

/** The cards, lorebook entries and files a state already knows, in the form syncSources takes them. */
export function knownContext(state) {
    return state.contextSources.map(ref => ({
        id: ref.id, type: state.sources[ref.id].type, name: sourceAt(state, ref).speaker, ...sourceAt(state, ref),
    }));
}

export function continueState(parent, locator, messages) {
    const state = structuredClone(parent);
    state.locator = locator;
    state.branchId = randomUUID();
    state.sourceNamespace = state.branchId;
    state.parent = { branchId: parent.branchId, locator: parent.locator, through: parent.timeline.length - 1, continuation: true };
    state.inheritedTimeline = structuredClone(parent.timeline);
    // The new chat's own scene sets its starting point on the next sync.
    delete state.groupStart;
    state.records = state.records.map(record => ({ ...record, branchId: state.branchId }));
    copyRecordHistory(state);
    state.recalls = [];
    state.preview = null;
    state.jobs = [];
    delete state.reviewBatches;
    delete state.reviewOutcomes;
    state.processing = null;
    // The parent's unfinished message restoration belongs to the parent's chat.
    delete state.scratchpadCreations;
    state.visibilityRestore = null;
    state.activeNpcIds = null;
    state.revision = 0;
    return syncSources(state, messages, knownContext(state));
}

function copyRecordHistory(state) {
    const records = new Map(state.records.map(record => [record.id, record]));
    state.audit = state.audit.filter(entry => records.has(entry.recordId) && entry.afterVersion <= records.get(entry.recordId).version)
        .map(entry => ({ ...entry, before: entry.before ? { ...entry.before, branchId: state.branchId } : null }));
    state.overrides = state.overrides.filter(entry => records.has(entry.id));
}

export function validateRefs(state, refs, { asOf = Infinity, allowedRefs = null } = {}) {
    const result = uniqueRefs(list(refs, 'Source references', 100).map(ref => {
        object(ref, 'Source reference');
        const normalized = { id: id(ref.id), revision: ref.revision };
        if (!Number.isSafeInteger(ref.revision) || ref.revision < 1 || !sourceEligible(state, normalized, asOf)
            || (allowedRefs && !allowedRefs.has(refKey(normalized)))) fail(uiText('A message or lore entry this memory is based on was edited, deleted, or switched off, so it can no longer be used. Reload Mewmory and try again.'), 409);
        return normalized;
    }));
    if (!result.length) fail(uiText('A memory must be based on at least one chat message or lore entry. Tick one under the sources it is based on.'));
    return result;
}

export function recordSignature(record) {
    // ponytail: match saved claim content; stable record IDs protect paraphrased retries.
    return hash([record.kind, record.ownerId, record.entityId, [...record.subjectIds].sort(), record.refs.map(refKey).sort(),
        (record.text || '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim(), record.interview, record.appearance, record.speech]);
}

function correctionSignatures(state, recordId) {
    return [...state.records.filter(record => record.id === recordId), ...state.audit
        .filter(entry => entry.recordId === recordId && entry.action === 'corrected' && entry.before).map(entry => entry.before)].map(recordSignature);
}

export function validateRecord(state, input, { asOf, origin = 'author', allowedRefs = null, allowedDependencies = null, restoreProof = false } = {}) {
    object(input, 'Memory');
    if (!RECORD_KINDS.includes(input.kind)) fail(uiText('Choose a memory type from the list.'));
    const previousRecord = state.records.find(record => record.id === input.id);
    if (previousRecord && previousRecord.kind !== input.kind) fail(uiText('An existing memory cannot be switched to a different type. Make a new memory instead.'));
    const record = {
        id: id(input.id), kind: input.kind, storyId: state.storyId, branchId: state.branchId,
        version: 1, createdAt: Date.now(), asOf: asOf ?? Math.max(0, state.timeline.length - 1),
        origin, authorOverride: origin === 'author', status: input.status || 'active',
        ownerId: input.ownerId ? id(input.ownerId) : '',
        subjectIds: strings(input.subjectIds),
        text: text(input.text, 'Memory text', 32000, input.kind === 'interview'),
        refs: validateRefs(state, input.refs, { asOf, allowedRefs }),
        dependencies: list(input.dependencies || [], 'Dependencies', 100).map(dependency => {
            object(dependency, 'Dependency');
            const parent = recordRevision(state, dependency.id, dependency.version);
            if (!recordEligible(state, parent, { asOf })
                || (allowedDependencies && !allowedDependencies.has(dependency.id))) fail(uiText('A memory this one builds on was changed, rejected, or switched off. Reload Mewmory and try again.'), 409);
            return { id: parent.id, version: parent.version };
        }),
        significance: input.significance || 'low',
        evidenceRefs: input.evidenceRefs?.length ? validateRefs(state, input.evidenceRefs, { asOf, allowedRefs }) : [],
        pinned: origin === 'author' && input.pinned === true,
        excluded: origin === 'author' && input.excluded === true,
    };
    record.subjectNames = Object.fromEntries(record.subjectIds.filter(subject => input.subjectNames?.[subject])
        .map(subject => [subject, text(input.subjectNames[subject], uiText('Subject name'), 200)]));
    if (!['active', 'background', 'resolved', 'uncertain', 'invalidated'].includes(record.status)) fail(uiText('Choose a status from the list.'));
    if (!['low', 'medium', 'high'].includes(record.significance)) fail(uiText('Choose low, medium, or high importance.'));
    if (record.significance !== 'low' && !record.evidenceRefs.some(ref => state.sources[ref.id]?.type === 'chat')) {
        fail(uiText('Medium or high importance needs at least one chat message that shows why it matters. Tick a chat message under the sources it is based on, or set importance to low.'));
    }
    if (['interview', 'overview', 'knowledge'].includes(record.kind)) {
        const owner = state.records.find(item => item.kind === 'entity' && item.entityId === record.ownerId
            && item.isCharacter && recordEligible(state, item, { asOf }));
        if (!owner || record.ownerId === 'player') fail(uiText('Pawspective and \'what a character knows\' memories must belong to a character played by the AI, not to you.'));
        if (!record.subjectIds.length) fail(uiText('Choose who or what this memory is about.'));
    }
    if (['entity', 'state'].includes(record.kind)) {
        record.entityId = id(input.entityId, 'Entity ID');
    }
    if (record.kind === 'entity') {
        record.name = text(input.name, 'Name', 200);
        record.aliases = list(input.aliases || [], 'Aliases', 20).map(value => text(value, uiText('Alias'), 200));
        record.isCharacter = input.isCharacter === true && record.entityId !== 'player';
        record.appearance = text(input.appearance, 'Appearance', 12000, true);
        record.speech = text(input.speech, 'Speech notes', 12000, true);
    }
    if (['event', 'relationship'].includes(record.kind)) {
        record.evidenceStatus = input.evidenceStatus || 'uncertain';
        if (!['established', 'reported', 'disputed', 'uncertain'].includes(record.evidenceStatus)) fail(uiText('Choose how certain this is from the list.'));
    }
    if (record.kind === 'knowledge') {
        record.method = input.method;
        if (!['witnessed', 'told', 'read', 'inferred', 'author'].includes(record.method)) fail(uiText('Choose how the character found this out: saw it, was told, read it, worked it out, or author note.'));
        const quote = text(input.evidenceText, uiText('Knowledge evidence'), 4000);
        record.evidenceText = record.refs.map(ref => findQuote(sourceAt(state, ref).text, quote)).find(Boolean);
        if (!record.evidenceText) {
            fail(uiText('The quote showing how the character learned this must be copied word for word from one of the chosen messages or lore entries.'));
        }
    }
    if (record.kind === 'commitment') {
        record.triggerTerms = list(input.triggerTerms || [], 'Commitment cues', 12).map(value => text(value, uiText('Cue'), 160));
        const previousProof = previousRecord?.commitmentProof;
        const proof = origin === 'author' && !restoreProof
            ? (previousRecord?.ownerId === record.ownerId && previousRecord?.text === record.text ? previousProof : null)
            : input.commitmentProof;
        if (proof?.ref && proof.ownerId === record.ownerId && record.refs.some(ref => refKey(ref) === refKey(proof.ref))) {
            const quote = typeof proof.quote === 'string' && proof.quote.length <= 2000 ? proof.quote : '';
            const sourceText = sourceAt(state, proof.ref)?.text;
            // The extractor's working copy may have removed old source text it did not have to send again.
            const sourceMatches = typeof sourceText === 'string' ? sourceText.includes(quote) : previousProof && hash(proof) === hash(previousProof);
            const fields = ['actorQuote', 'actionQuote', 'targetQuote', 'stakeQuote'];
            if (quote.trim() && sourceMatches
                && fields.every(field => typeof proof[field] === 'string' && proof[field].trim() && proof[field].length <= 160 && quote.includes(proof[field]))) {
                record.commitmentProof = { ref: { id: proof.ref.id, revision: proof.ref.revision }, quote, ownerId: record.ownerId,
                    ...Object.fromEntries(fields.map(field => [field, proof[field]])) };
            }
        }
    }
    if (record.kind === 'interview') {
        record.interview = list(input.interview, 'Interview', 8).map(turn => {
            object(turn, 'Interview turn');
            return { question: text(turn.question, 'Question', 2000), answer: text(turn.answer, 'Answer', 8000) };
        });
        if (!record.interview.length) fail(uiText('The Pawspective interview has no questions and answers.'));
        record.searchDescription = text(input.searchDescription, uiText('Search description'), 1500);
        record.previousId = input.previousId ? id(input.previousId) : '';
        record.changeExplanation = text(input.changeExplanation, uiText('Change explanation'), 4000, true);
        record.isInWorldEvent = false;
        if (record.previousId && !state.records.some(item => item.id === record.previousId && item.kind === 'interview'
            && item.ownerId === record.ownerId && item.subjectIds.some(subject => record.subjectIds.includes(subject))
            && recordEligible(state, item, { asOf }))) fail(uiText('The earlier Pawspective interview this one replaces was changed or removed. Reload Mewmory and try again.'));
    }
    if (origin !== 'author' && !['interview', 'overview'].includes(record.kind)
        && record.dependencies.some(dependency => ['interview', 'overview'].includes(state.records.find(item => item.id === dependency.id)?.kind))) {
        fail(uiText('A fact cannot be based only on a character\'s own opinion from a Pawspective interview. Base it on a chat message or lore entry instead.'));
    }
    return record;
}

export function putRecord(state, record, { automatic = false, force = false } = {}) {
    const previous = state.records.find(item => item.id === record.id);
    if (automatic && previous?.asOf > record.asOf && recordEligible(state, previous)) return previous;
    if (automatic && previous?.authorOverride) return previous;
    const signature = recordSignature(record);
    const override = automatic && state.overrides.find(override => (override.signatures || correctionSignatures(state, override.id)).includes(signature));
    if (override) return state.records.find(record => record.id === override.id);
    if (!force && previous && hash({ ...previous, version: 0, createdAt: 0, provenance: null, inputRefs: null })
        === hash({ ...record, version: 0, createdAt: 0, provenance: null, inputRefs: null })) {
        Object.assign(previous, { inputRefs: record.inputRefs, provenance: record.provenance });
        return previous;
    }
    record.version = (previous?.version || 0) + 1;
    state.audit.push({ id: hash([record.id, record.version, Date.now()]), recordId: record.id,
        before: previous ? structuredClone(previous) : null, afterVersion: record.version,
        historical: Boolean(previous && (recordContent(previous) === recordContent(record)
            || (automatic && record.asOf > previous.asOf && record.refs.some(ref => sourceAt(state, ref)?.sequence > previous.asOf)))),
        action: automatic ? 'generated' : 'corrected', at: Date.now() });
    state.records = state.records.filter(item => item.id !== record.id);
    state.records.push(record);
    if (record.authorOverride) {
        const signatures = [...new Set([...(state.overrides.find(override => override.id === record.id)?.signatures || []), ...correctionSignatures(state, record.id)])];
        state.overrides = state.overrides.filter(override => override.id !== record.id);
        state.overrides.push({ id: record.id, signatures });
        retireCoverage(state);
        // Memories built on the corrected one no longer count, so the messages behind them
        // are read again on the next update rather than waiting for a whole-chat re-read.
        // Interviews and their overviews are not read from a batch, so their own messages stand in.
        if (previous && recordContent(previous) !== recordContent(record)) {
            forgetReaders(dependantRecords(state, record.id).map(item => ({ inputRefs: item.inputRefs || item.refs })), state);
        }
    }
    state.index.pending = true;
    state.recalls = [];
    return record;
}

export function undoRecord(state, recordId) {
    const record = state.records.find(item => item.id === recordId);
    const last = state.audit.findLast(item => item.recordId === recordId && item.afterVersion === record?.version);
    const targetVersion = last?.action === 'undo' ? last.restoredFromVersion : record?.version;
    const entry = state.audit.findLast(item => item.recordId === recordId && item.afterVersion === targetVersion && item.action !== 'undo');
    if (!entry) fail(uiText('There is no earlier version of this memory to go back to.'));
    if (entry.before && !recordEligible(state, entry.before, { includeExcluded: true })) {
        fail(uiText('The earlier version cannot be restored because a message it was based on has since been edited, rejected, or left out of memory.'), 409);
    }
    if (entry.before) putRecord(state, { ...entry.before, authorOverride: true, origin: 'author', createdAt: Date.now() }, { force: true });
    else putRecord(state, { ...record, status: 'invalidated', authorOverride: true, origin: 'author' }, { force: true });
    state.audit.at(-1).action = 'undo';
    state.audit.at(-1).restoredFromVersion = entry.before?.version ?? 0;
}
