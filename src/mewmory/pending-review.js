import { fail, finishReviewItems, hash, POLICY_VERSION, recordReviewScope, refKey, sourceAt, sourceEligible, sourceReadScope, uniqueRefs } from './core.js';
import { EXTRACTION_REPAIR_CONTRACT } from './contracts.js';
import { resolvedRoleIdentity, roleVersion } from './models.js';
import { sameAudience } from './viewers.js';
import { uiText } from '../../public/scripts/ui-text.js';

const repairContractVersion = hash(EXTRACTION_REPAIR_CONTRACT);

export function reviewPolicy(config) {
    const role = config.roles.extractor;
    return hash([POLICY_VERSION, repairContractVersion, config.extractionFocus, config.extractionInstructions,
        roleVersion(config, 'extractor'), resolvedRoleIdentity(config, 'extractor'),
        config.localOnly, role.allowRemote, role.allowedData, config.fallbackProfileIds]);
}

/** Dependencies can contribute private material even when the proposed citation is public. */
export function reviewMemorySources(state, input) {
    const queue = [...input.existing, ...input.authorOverrides].filter(item => Number.isInteger(item.version));
    const seen = new Set();
    const refs = [];
    let legacyThrough = -1;
    const available = new Map(state.audit.filter(entry => entry.before).map(entry => [entry.before.id + '@' + entry.before.version, entry.before]));
    for (const record of state.records) available.set(record.id + '@' + record.version, record);
    for (const { id, version } of queue) {
        const key = id + '@' + version;
        if (seen.has(key)) continue;
        seen.add(key);
        const record = available.get(key);
        if (!record) continue;
        refs.push(...record.refs, ...(record.inputRefs || []), ...(record.evidenceRefs || []));
        queue.push(...(record.dependencies || []));
        if (state.locator.group && !Object.hasOwn(record.provenance || {}, 'audience')) {
            legacyThrough = Math.max(legacyThrough, record.asOf);
        }
    }
    return uniqueRefs([...refs, ...state.timeline.slice(0, legacyThrough + 1)]);
}

export function reviewVersions(state, ids) {
    const records = new Map(state.records.map(record => [record.id, record]));
    return [...new Set(ids.filter(Boolean))].map(id => ({ id, scope: recordReviewScope(records.get(id)) }));
}

export function createReviewBatch(state, unresolved, { jobId, refs, input, memoryRefs, policy, automatic }) {
    if (!unresolved.length) return;
    const sourceRefs = input.sources.map(({ id, revision, shortened, text }) => ({
        id, revision, ...(shortened ? { length: text.length - 1 } : {}),
    }));
    const scopeRefs = uniqueRefs([...sourceRefs, ...memoryRefs]);
    const scope = sourceReadScope(state, scopeRefs);
    const passageScope = sourceReadScope(state, refs);
    const existing = [...(state.reviewBatches || []).flatMap(batch => batch.items.map(item => item.id)),
        ...(state.reviewOutcomes || []).filter(item => item.status === 'dismissed').map(item => item.id)];
    const ids = new Set(existing);
    const items = unresolved.flatMap(group => {
        // The two update modes may find the same unresolved claim. That claim keeps its
        // first attempt and hold, even if the checkpoint gathered additional background lore.
        const id = group.id || 'review:' + hash([passageScope, policy, group.key]).slice(0, 32);
        if (ids.has(id)) return [];
        ids.add(id);
        return [{ ...group, id }];
    });
    if (!items.length) return;
    const versions = reviewVersions(state, [...input.existing, ...input.authorOverrides, ...items]
        .map(item => item.recordId || item.id));
    state.reviewBatches ??= [];
    state.reviewBatches.push({
        id: jobId, refs, sourceRefs, scopeRefs, scope, versions, policy, lastDisableId: state.lastDisableId,
        asOf: input.asOf, provenance: input.provenance, items, automatic,
        shown: input.existing.map(({ id, version }) => ({ id, version })),
        overrides: input.authorOverrides.map(({ id, version }) => ({ id, version })),
        ...(items[0].kind === 'legacy' ? { commitmentChecks: input.commitmentChecks || [] } : {}),
    });
}

export function lookupReview(state, id) {
    return state.reviewBatches?.find(batch => batch.items.some(item => item.id === id));
}

export function removeReviewItems(state, batch, items, status, recordIds) {
    const ids = new Set(items.map(item => item.id));
    batch.items = batch.items.filter(item => !ids.has(item.id));
    if (!batch.items.length) state.reviewBatches = state.reviewBatches.filter(entry => entry !== batch);
    finishReviewItems(state, items, status, recordIds);
}

const LEGACY_REVIEW_LIMIT = 24;

function legacyReviews(state, config) {
    return (state.jobs || []).slice().reverse().flatMap(job => {
        if (job.status !== 'complete' || job.reviewLog || job.reviewLedger || job.reviewed || !job.skipped
            || !job.skippedReasons?.some(reason => /(?:source reference|citat|missing refs?|no (?:eligible )?sources?|based on at least one|must be copied word for word)/i.test(reason))
            || !Number.isSafeInteger(job.from) || !Number.isSafeInteger(job.through) || job.from < 0 || job.through < job.from) return [];
        if (lookupReview(state, 'legacy:' + job.id)) return [];
        const refs = state.timeline.slice(job.from, job.through + 1)
            .filter(ref => sourceEligible(state, ref) && sourceAt(state, ref).sequence >= (state.groupStart || 0));
        const sourceRefs = sameAudience(state, refs.slice(0, Math.min(config.batchMessages || LEGACY_REVIEW_LIMIT, LEGACY_REVIEW_LIMIT)));
        return sourceRefs.length ? [{
            id: 'legacy:' + job.id,
            skipped: job.skipped,
            fromMessage: sourceAt(state, sourceRefs[0]).sequence + 1,
            toMessage: sourceAt(state, sourceRefs.at(-1)).sequence + 1,
            sourceRefs,
        }] : [];
    });
}

export function reviewInspection(state, config) {
    const pendingReviews = (state.reviewBatches || []).flatMap(batch => batch.items.map(item => ({
        id: item.id, kind: item.kind, reason: item.reason, sourceRefs: batch.refs,
        status: batch.attempt?.itemIds.includes(item.id) ? 'running' : 'pending', attempts: item.attempts || 0,
    })));
    return {
        pendingReview: pendingReviews.length, pendingReviews, reviewOutcomes: (state.reviewOutcomes || []).slice().reverse(),
        legacyReviews: legacyReviews(state, config),
    };
}

export function getLegacyReview(state, config, id, reviewedRefs) {
    const item = legacyReviews(state, config).find(item => item.id === id);
    if (!item) return null;
    if (!Array.isArray(reviewedRefs) || reviewedRefs.length !== item.sourceRefs.length
        || reviewedRefs.some((ref, index) => !ref || refKey(ref) !== refKey(item.sourceRefs[index]))) {
        fail(uiText('Those messages have changed. Review the current sources and try again.'), 409);
    }
    return item;
}
