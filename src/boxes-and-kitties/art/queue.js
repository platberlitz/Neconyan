import { randomUUID } from 'node:crypto';
import { campaignArt } from './packs.js';
import { ownLook } from '../genres.js';
import {
    BK_AUTO_ART_MAX,
    commitCampaignQigAsset,
    expressionPackBase,
    getQigStatus,
    normaliseAutoArtSettings,
    prepareCampaignQigRequest,
    runCampaignQigProvider,
    validatePersonaExpressionPack,
} from './qig.js';
import {
    assignCampaignAssetSlot,
    listCampaignAssets,
    readAssetManifest,
    readCampaignAssetById,
    resolveCampaignOrArchiveDir,
} from './store.js';
import { loadCampaign, readPersona, readWorld } from '../store/campaign-store.js';
import { StoreError } from '../store/paths.js';
import { failureDetail } from '../llm-dispatch.js';
import { revisionTick, slotKey, writtenSince } from './revisions.js';

const MAX_RECENT_JOBS = 32;
const SUPERSEDED = 'A newer picture replaced this face first, so this drawing was discarded.';
const PENDING = new Set(['queued', 'running', 'saving']);
const BASE_MISSING = 'The base picture did not finish, so this expression was not drawn. Retry to draw the base first.';

/** Slot a face lands in: `pc:<face>`, `gm:<face>`, or `<base>` / `<base>:<face>` for characters. */
export function packFaceSlot(base, face) {
    if (base === 'pc' || base === 'gm') return `${base}:${face}`;
    return face === 'neutral' ? base : `${base}:${face}`;
}

function campaignKey(root, campaignId) {
    return `${root}::${campaignId}`;
}

function safePublicJob(entry) {
    return {
        jobId: entry.jobId,
        groupId: entry.groupId ?? null,
        expression: entry.expression ?? null,
        campaignId: entry.campaignId,
        kind: entry.kind,
        slot: entry.slot,
        label: entry.label,
        auto: Boolean(entry.auto),
        status: entry.status,
        paused: Boolean(entry.paused),
        assetId: entry.assetId ?? null,
        assigned: Boolean(entry.assigned),
        deferred: Boolean(entry.deferred),
        error: entry.error ?? null,
        createdAt: entry.createdAt,
        startedAt: entry.startedAt ?? null,
        finishedAt: entry.finishedAt ?? null,
    };
}

function countSavedAutoAssets(root, campaignId) {
    try {
        const listed = listCampaignAssets(root, campaignId);
        const items = Array.isArray(listed?.assets) ? listed.assets : [];
        return items.filter(item => item.auto).length;
    } catch {
        return 0;
    }
}

function hasSavedAutoPersonaSprite(root, campaignId, pcName = '') {
    try {
        const listed = listCampaignAssets(root, campaignId);
        const items = Array.isArray(listed?.assets) ? listed.assets : [];
        const slots = listed?.slots && typeof listed.slots === 'object' ? listed.slots : {};
        if (slots['pc:neutral']?.assetId) return true;
        const cleanPc = String(pcName || '').trim().toLowerCase();
        return items.some(item => {
            if (!item.auto || item.kind !== 'sprite') return false;
            const label = String(item.label || '').toLowerCase();
            return cleanPc ? (label.includes(cleanPc) && label.includes('(neutral)')) : false;
        });
    } catch {
        return false;
    }
}

/**
 * Checks whether the current scene backdrop is already satisfied by either an
 * explicit campaign assignment or an installed non-placeholder art pack.
 */
export function hasMatchedBackdrop(root, campaignId, world, state, campaign, { dataRoot = null } = {}) {
    const slots = state?.assets && typeof state.assets === 'object' ? state.assets : {};
    const locId = state?.scene?.location || '';
    if (slots.scene?.assetId) return true;
    if (locId && slots[`location:${locId}`]?.assetId) return true;
    const useArtPacks = state?.table?.useArtPacks !== false;
    if (!useArtPacks) return false;
    const resolved = campaignArt(campaign, state, { dataRoot, useArtPacks });
    return Boolean(resolved?.sceneBgInstalled);
}

/**
 * Finds the first active character/companion in the current scene that has no
 * assigned campaign sprite and no matching installed pack portrait.
 */
export function findMissingSpriteTarget(root, campaignId, world, state, campaign, { dataRoot = null } = {}) {
    const slots = state?.assets && typeof state.assets === 'object' ? state.assets : {};
    const useArtPacks = state?.table?.useArtPacks !== false;
    const resolved = useArtPacks ? campaignArt(campaign, state, { dataRoot, useArtPacks, world }) : null;
    const actorSprites = resolved?.actorSprites || {};

    // Check active NPCs in the scene first, then party members.
    const cast = world?.sealed?.cast ?? [];
    const presentIds = Array.isArray(state?.scene?.npcsPresent) ? state.scene.npcsPresent : [];
    for (const npcId of presentIds) {
        const slot = `cast:${npcId}`;
        if (slots[slot]?.assetId) continue;
        const npc = cast.find(entry => entry.id === npcId);
        if (!npc) continue;
        if (actorSprites[npcId] || actorSprites[slot]) continue;
        return {
            kind: 'sprite',
            slot,
            label: npc.name || npcId,
            actorName: npc.name || npcId,
            actorRole: npc.role || 'story character',
        };
    }

    const members = state?.party?.members && typeof state.party.members === 'object'
        ? Object.values(state.party.members)
        : [];
    for (const member of members) {
        if (!member?.id) continue;
        if (member.gm) continue;
        const slot = `party:${member.id}`;
        if (slots[slot]?.assetId) continue;
        if (actorSprites[member.id] || actorSprites[slot]) continue;
        if (member.portrait || member.portraitUrl) continue;
        if (member.id === 'beau' || member.id === 'bella' || member.id === 'mecha-kris') continue;
        return {
            kind: 'sprite',
            slot,
            label: member.name || member.id,
            actorName: member.name || member.id,
            actorRole: member.role || 'party companion',
        };
    }

    // Custom GM without built-in bundled sprites or explicit GM sprite assignment.
    const gm = campaign?.frozen?.gm;
    const isBundledGm = gm?.kind === 'bundled' || gm?.kind === 'house';
    if (gm && !isBundledGm && !slots['gm:neutral']?.assetId && !slots['gm:default']?.assetId) {
        return {
            kind: 'sprite',
            slot: 'gm:neutral',
            label: gm.displayName || 'Game Master',
            actorName: gm.displayName || 'Game Master',
            actorRole: 'Game Master',
            expression: 'neutral',
        };
    }

    // At most one auto-QIG Persona neutral sprite per campaign (text traits only, never Persona portrait reference).
    if (!slots['pc:neutral']?.assetId) {
        let persona = null;
        try {
            const loaded = loadCampaign(root, campaignId);
            persona = readPersona(loaded.dir);
        } catch { /* ignore */ }
        const pcName = String(persona?.name || state?.character?.name || '').trim();
        if (pcName && !hasSavedAutoPersonaSprite(root, campaignId, pcName)) {
            return {
                kind: 'sprite',
                slot: 'pc:neutral',
                label: `${pcName} (neutral)`,
                actorName: pcName,
                actorRole: String(persona?.title || state?.character?.archetype || 'Protagonist').trim() || 'Protagonist',
                expression: 'neutral',
                useReference: false,
            };
        }
    }

    return null;
}

/**
 * Per-campaign non-blocking Quick Image Gen job queue.
 * Enforces serial per-campaign execution, the 4-image auto-art cap, short
 * lock windows around provider work, deferred slot assignment during pending
 * turns, and clean cancellation/join on campaign fence or deletion.
 */
export function createCampaignArtQueue({
    withCampaignLock,
    isFenced,
    onProgress,
    onStateChanged,
    onCommitted,
    getQigRunner,
    getQigSettingsOverride,
    getArtInstructions,
} = {}) {
    const queues = new Map();
    const recent = new Map();
    const draining = new Map();
    const deferred = new Map();
    const groups = new Map();
    const paused = new Set();

    function getQueue(key) {
        let list = queues.get(key);
        if (!list) {
            list = [];
            queues.set(key, list);
        }
        return list;
    }

    function recordRecent(key, entry) {
        let list = recent.get(key);
        if (!list) {
            list = [];
            recent.set(key, list);
        }
        const idx = list.findIndex(item => item.jobId === entry.jobId);
        const snap = safePublicJob(entry);
        if (idx >= 0) list[idx] = snap;
        else list.unshift(snap);
        if (list.length > MAX_RECENT_JOBS) list.length = MAX_RECENT_JOBS;
    }

    function autoStats(root, campaignId, limit = BK_AUTO_ART_MAX) {
        const cap = Math.max(1, Math.min(BK_AUTO_ART_MAX, Number.isInteger(limit) ? limit : BK_AUTO_ART_MAX));
        const key = campaignKey(root, campaignId);
        const active = getQueue(key).filter(item => item.auto && (item.status === 'queued' || item.status === 'running')).length;
        const saved = countSavedAutoAssets(root, campaignId);
        const used = saved + active;
        return {
            autoUsed: used,
            autoSaved: saved,
            autoInFlight: active,
            autoLimit: cap,
            autoRemaining: Math.max(0, cap - used),
        };
    }

    function emitProgress(root, campaignId, entry, limit = BK_AUTO_ART_MAX) {
        const key = campaignKey(root, campaignId);
        const activeList = getQueue(key).filter(item => PENDING.has(item.status));
        const budget = autoStats(root, campaignId, limit);
        onProgress?.(root, campaignId, {
            ...safePublicJob(entry),
            pendingCount: activeList.length,
            budget,
        });
    }

    function listJobs(root, campaignId, limit = BK_AUTO_ART_MAX) {
        const key = campaignKey(root, campaignId);
        const live = getQueue(key).map(safePublicJob);
        const liveIds = new Set(live.map(item => item.jobId));
        const history = (recent.get(key) || []).filter(item => !liveIds.has(item.jobId));
        const activeCount = live.filter(item => item.status === 'running' || item.status === 'saving').length;
        const queuedCount = live.filter(item => item.status === 'queued').length;
        return {
            jobs: [...live, ...history],
            activeCount,
            queuedCount,
            pendingCount: activeCount + queuedCount,
            ...autoStats(root, campaignId, limit),
        };
    }

    async function enqueue({
        root,
        directories = null,
        campaignId,
        payload = {},
        auto = false,
        autoLimit = BK_AUTO_ART_MAX,
        qigRunner = null,
        settingsOverride = null,
        applyOutfit = false,
    } = {}) {
        const key = campaignKey(root, campaignId);
        if (isFenced?.(root, campaignId)) {
            if (auto) return { skipped: 'fenced', queued: false };
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }

        const cap = Math.max(1, Math.min(BK_AUTO_ART_MAX, Number.isInteger(autoLimit) ? autoLimit : BK_AUTO_ART_MAX));

        // Short lock: validate inputs, check cap & duplicate slot, build prompt snapshot.
        const planned = await withCampaignLock(root, campaignId, () => {
            if (isFenced?.(root, campaignId)) {
                if (auto) return { skipped: 'fenced' };
                throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            }
            const budget = autoStats(root, campaignId, cap);
            if (auto && budget.autoRemaining <= 0) {
                return { skipped: 'budget_exhausted', budget };
            }

            const prepared = prepareCampaignQigRequest({
                root,
                directories,
                campaignId,
                ...payload,
                auto: Boolean(auto),
                settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
                getArtInstructions: () => getArtInstructions?.(root) ?? '',
            });

            const existing = getQueue(key).find(
                item => (item.status === 'queued' || item.status === 'running')
                    && item.slot === prepared.slot
                    && item.kind === prepared.kind,
            );
            if (existing) {
                return { duplicate: existing, budget };
            }

            const entry = {
                jobId: `bkart_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                groupId: null,
                expression: prepared.slot?.startsWith('pc:') ? prepared.slot.slice(3) : null,
                root,
                directories,
                campaignId,
                kind: prepared.kind,
                slot: prepared.slot,
                label: prepared.label,
                auto: Boolean(auto),
                autoLimit: cap,
                status: 'queued',
                tick: revisionTick(),
                prepared,
                applyOutfit: Boolean(applyOutfit) && prepared.purpose === 'gm-outfit',
                qigRunner: qigRunner ?? getQigRunner?.() ?? null,
                controller: new AbortController(),
                assetId: null,
                assigned: false,
                deferred: false,
                error: null,
                createdAt: new Date().toISOString(),
                startedAt: null,
                finishedAt: null,
            };
            getQueue(key).push(entry);
            recordRecent(key, entry);
            return { entry, budget: autoStats(root, campaignId, cap) };
        });

        if (planned.skipped) {
            return { queued: false, skipped: planned.skipped, budget: planned.budget ?? autoStats(root, campaignId, cap) };
        }
        if (planned.duplicate) {
            return {
                queued: false,
                duplicate: true,
                ...safePublicJob(planned.duplicate),
                pendingCount: getQueue(key).filter(item => item.status === 'queued' || item.status === 'running').length,
                budget: planned.budget,
            };
        }

        const { entry } = planned;
        emitProgress(root, campaignId, entry, cap);
        ensureDraining(key);

        return {
            queued: true,
            ...safePublicJob(entry),
            pendingCount: getQueue(key).filter(item => item.status === 'queued' || item.status === 'running').length,
            budget: planned.budget,
        };
    }

    async function enqueueExpressionPack({
        root,
        directories = null,
        campaignId,
        payload = {},
        expressions = [],
        autoLimit = BK_AUTO_ART_MAX,
        qigRunner = null,
        settingsOverride = null,
        groupId: reuseGroupId = null,
    } = {}) {
        const key = campaignKey(root, campaignId);
        if (isFenced?.(root, campaignId)) {
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }

        const faces = validatePersonaExpressionPack({
            slot: payload.slot,
            kind: payload.kind,
            expressions,
        });
        faces.sort((a, b) => Number(b === 'neutral') - Number(a === 'neutral'));
        const base = expressionPackBase(payload.slot);
        const cap = Math.max(1, Math.min(BK_AUTO_ART_MAX, Number.isInteger(autoLimit) ? autoLimit : BK_AUTO_ART_MAX));
        const groupId = typeof reuseGroupId === 'string' && /^bkgrp_[a-f0-9]{12}$/.test(reuseGroupId)
            ? reuseGroupId
            : `bkgrp_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const prepareFace = (expr, extra = {}) => prepareCampaignQigRequest({
            root,
            directories,
            campaignId,
            ...payload,
            ...extra,
            slot: packFaceSlot(base, expr),
            expression: expr,
            auto: false,
            settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
            getArtInstructions: () => getArtInstructions?.(root) ?? '',
        });
        const planned = await withCampaignLock(root, campaignId, () => {
            if (isFenced?.(root, campaignId)) {
                throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            }
            const preparedList = faces.map(expr => ({ expr, prepared: prepareFace(expr) }));
            groups.set(groupId, { key, root, directories, campaignId, payload, qigRunner, settingsOverride, autoLimit });

            const list = getQueue(key);
            const created = [];
            const allEntries = [];
            let baseEntry = null;
            for (const { expr, prepared } of preparedList) {
                const existing = list.find(
                    item => (item.status === 'queued' || item.status === 'running')
                        && item.slot === prepared.slot
                        && item.kind === prepared.kind,
                );
                if (existing) {
                    if (expr === 'neutral') baseEntry = existing;
                    allEntries.push(existing);
                    continue;
                }
                const entry = {
                    jobId: `bkart_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                    groupId,
                    expression: expr,
                    root,
                    directories,
                    campaignId,
                    kind: prepared.kind,
                    slot: prepared.slot,
                    label: prepared.label,
                    auto: false,
                    autoLimit: cap,
                    status: 'queued',
                    tick: revisionTick(),
                    paused: paused.has(groupId),
                    prepared,
                    // An anchored face waits for the base drawn in this batch and never falls back to an unanchored prompt.
                    base: expr !== 'neutral' && payload.chainReference ? baseEntry : null,
                    // Faces after the base are re-prepared at run time so they can use the fresh base as reference.
                    reprepare: expr !== 'neutral' && payload.chainReference
                        ? () => {
                            const baseSlot = packFaceSlot(base, 'neutral');
                            const assetId = baseEntry?.assetId || loadCampaign(root, campaignId).state?.assets?.[baseSlot]?.assetId;
                            return assetId ? prepareFace(expr, { useReference: true, referenceSource: 'asset', referenceAssetId: assetId }) : null;
                        }
                        : null,
                    qigRunner: qigRunner ?? getQigRunner?.() ?? null,
                    controller: new AbortController(),
                    assetId: null,
                    assigned: false,
                    deferred: false,
                    error: null,
                    createdAt: new Date().toISOString(),
                    startedAt: null,
                    finishedAt: null,
                };
                if (expr === 'neutral') baseEntry = entry;
                list.push(entry);
                recordRecent(key, entry);
                created.push(entry);
                allEntries.push(entry);
            }
            return { created, allEntries, budget: autoStats(root, campaignId, cap) };
        });

        for (const entry of planned.created) {
            emitProgress(root, campaignId, entry, cap);
        }
        if (planned.created.length > 0) {
            ensureDraining(key);
        } else {
            pruneGroups(key);
        }
        const jobs = planned.allEntries.map(safePublicJob);
        return {
            queued: planned.created.length > 0,
            groupId,
            jobId: jobs[0]?.jobId ?? null,
            total: jobs.length,
            jobs,
            ...(jobs[0] || {}),
            pendingCount: getQueue(key).filter(item => item.status === 'queued' || item.status === 'running').length,
            budget: planned.budget,
        };
    }

    const waiting = item => item.base && PENDING.has(item.base.status);
    const runnable = key => (queues.get(key) || []).find(item => item.status === 'queued' && !paused.has(item.groupId) && !waiting(item));

    /** Forgets batches no queued, running or retryable job refers to any more. */
    function pruneGroups(key) {
        const live = new Set((queues.get(key) || []).map(item => item.groupId));
        const failed = new Set((recent.get(key) || []).filter(item => item.status === 'failed').map(item => item.groupId));
        for (const [groupId, group] of groups) {
            if (group.key === key && !live.has(groupId) && !failed.has(groupId)) {
                groups.delete(groupId);
                paused.delete(groupId);
            }
        }
    }

    function ensureDraining(key) {
        if (draining.has(key)) return draining.get(key);
        // The body starts after registration, so an empty run never leaves a settled promise behind.
        const promise = Promise.resolve().then(async () => {
            const list = getQueue(key);
            for (let next = runnable(key); next; next = runnable(key)) {
                await runSingleJob(key, next);
                const idx = list.indexOf(next);
                if (idx >= 0) list.splice(idx, 1);
                pruneGroups(key);
            }
        }).finally(() => {
            if (draining.get(key) === promise) draining.delete(key);
            const list = queues.get(key);
            if (list && list.length === 0) queues.delete(key);
            if (runnable(key)) ensureDraining(key);
        });
        draining.set(key, promise);
        return promise;
    }

    async function runSingleJob(key, entry) {
        const { root, campaignId, directories, controller } = entry;
        const finish = (status, error = null) => {
            entry.status = status;
            entry.error = error;
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
        };
        if (controller.signal.aborted || isFenced?.(root, campaignId)) return finish('cancelled');
        if (entry.prepared.autoAssign !== false && entry.slot && writtenSince(slotKey(root, campaignId, entry.slot), entry.tick)) {
            return finish('superseded', SUPERSEDED);
        }
        if (entry.base && !entry.base.assetId && entry.base.status !== 'superseded') return finish('failed', BASE_MISSING);

        entry.status = 'running';
        entry.startedAt = new Date().toISOString();
        recordRecent(key, entry);
        emitProgress(root, campaignId, entry, entry.autoLimit);

        let encoded;
        let prepared = entry.prepared;
        try {
            if (entry.reprepare) {
                const fresh = await withCampaignLock(root, campaignId, () => entry.reprepare());
                if (!fresh) return finish('failed', BASE_MISSING);
                prepared = fresh;
                entry.prepared = fresh;
            }
            encoded = await runCampaignQigProvider({
                prepared,
                directories,
                qigRunner: entry.qigRunner,
                signal: controller.signal,
            });
        } catch (err) {
            const cancelled = controller.signal.aborted
                || err?.code === 'aborted'
                || err?.name === 'AbortError'
                || isFenced?.(root, campaignId);
            return finish(cancelled ? 'cancelled' : 'failed', cancelled ? null : (failureDetail(err) || 'Quick Image Gen could not create that picture.'));
        }

        if (controller.signal.aborted || isFenced?.(root, campaignId)) return finish('cancelled');

        try {
            const committed = await withCampaignLock(root, campaignId, () => {
                if (controller.signal.aborted || isFenced?.(root, campaignId)) {
                    return { cancelled: true };
                }
                return commitCampaignQigAsset({
                    root,
                    campaignId,
                    prepared,
                    encoded,
                    deferAssignIfPending: true,
                    since: entry.tick,
                });
            });

            if (committed.cancelled) return finish('cancelled');
            if (committed.superseded) return finish('superseded', SUPERSEDED);

            if (committed.deferredAssignment) {
                let pendingDefs = deferred.get(key);
                if (!pendingDefs) {
                    pendingDefs = [];
                    deferred.set(key, pendingDefs);
                }
                pendingDefs.push(committed.deferredAssignment);
                entry.deferred = true;
            }

            entry.assetId = committed.asset?.id ?? null;
            entry.slot = committed.slot ?? entry.slot;
            entry.assigned = Boolean(committed.assigned);
            if (committed.assigned) {
                await onStateChanged?.(root, campaignId);
            }
            const library = groups.get(entry.groupId)?.payload?.library ?? null;
            if (onCommitted && (library || entry.applyOutfit)) {
                // The Library copy or outfit is part of the request, so it finishes before 'done'.
                entry.status = 'saving';
                recordRecent(key, entry);
                emitProgress(root, campaignId, entry, entry.autoLimit);
                try {
                    await onCommitted(root, campaignId, { prepared, committed, encoded, applyOutfit: entry.applyOutfit, expression: entry.expression, library, since: entry.tick });
                } catch (hookErr) {
                    return finish('failed', entry.applyOutfit
                        ? 'The outfit was drawn and saved, but it could not be applied. Use saved outfit to apply it.'
                        : `The picture was saved in this campaign, but not in your Library (${failureDetail(hookErr) || 'write failed'}). Retry to save it again.`);
                }
            }
            finish('done');
        } catch (err) {
            const closedCampaign = err?.code === 'campaign_sealed'
                || err?.code === 'campaign_not_found'
                || err?.code === 'campaign_removed'
                || err?.code === 'campaign_fenced';
            finish(closedCampaign ? 'cancelled' : 'failed', closedCampaign ? null : String(err?.message || 'Could not save generated artwork.'));
        }
    }

    function flushDeferredAssignmentsSync(root, campaignId) {
        const key = campaignKey(root, campaignId);
        const list = deferred.get(key);
        if (!list || list.length === 0) return 0;
        deferred.delete(key);
        if (isFenced?.(root, campaignId)) return 0;
        let applied = 0;
        for (const item of list) {
            if (writtenSince(slotKey(root, campaignId, item.slot), item.tick)) continue;
            try {
                assignCampaignAssetSlot(root, campaignId, item);
                applied += 1;
            } catch {
                // Campaign sealed, removed, or asset gone; skip quietly.
            }
        }
        return applied;
    }

    /**
     * Applies any deferred slot assignments that finished while a turn was
     * pending. Call under the campaign lock right after turn commit, or let
     * this helper acquire the lock if `alreadyLocked` is false.
     */
    async function flushDeferredAssignments(root, campaignId, { alreadyLocked = false } = {}) {
        const count = alreadyLocked
            ? flushDeferredAssignmentsSync(root, campaignId)
            : await withCampaignLock(root, campaignId, () => flushDeferredAssignmentsSync(root, campaignId));
        if (count > 0 && !alreadyLocked) {
            await onStateChanged?.(root, campaignId);
        }
        return count;
    }

    function cancelJob(root, campaignId, jobId) {
        const key = campaignKey(root, campaignId);
        const list = getQueue(key);
        if (typeof jobId === 'string' && jobId.startsWith('bkgrp_')) {
            const matches = list.filter(item => item.groupId === jobId);
            if (!matches.length) return { cancelled: false, groupId: jobId, cancelledCount: 0, jobs: [] };
            const cancelledJobs = [];
            for (const entry of matches) {
                entry.controller.abort();
                if (entry.status === 'queued') {
                    const idx = list.indexOf(entry);
                    if (idx >= 0) list.splice(idx, 1);
                    entry.status = 'cancelled';
                    entry.finishedAt = new Date().toISOString();
                    recordRecent(key, entry);
                    emitProgress(root, campaignId, entry, entry.autoLimit);
                }
                cancelledJobs.push(safePublicJob(entry));
            }
            pruneGroups(key);
            return {
                cancelled: true,
                groupId: jobId,
                cancelledCount: cancelledJobs.length,
                jobs: cancelledJobs,
                job: cancelledJobs[0] ?? null,
            };
        }
        const idx = list.findIndex(item => item.jobId === jobId);
        if (idx < 0) return { cancelled: false, job: null };
        const entry = list[idx];
        entry.controller.abort();
        if (entry.status === 'queued') {
            list.splice(idx, 1);
            entry.status = 'cancelled';
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
        }
        return { cancelled: true, job: safePublicJob(entry) };
    }

    async function cancelCampaignJobs(root, campaignId, { waitMs = 4000 } = {}) {
        const key = campaignKey(root, campaignId);
        deferred.delete(key);
        const list = queues.get(key);
        let cancelled = 0;
        if (list) {
            for (const entry of [...list]) {
                cancelled += 1;
                entry.controller.abort();
                if (entry.status === 'queued') {
                    const idx = list.indexOf(entry);
                    if (idx >= 0) list.splice(idx, 1);
                    entry.status = 'cancelled';
                    entry.finishedAt = new Date().toISOString();
                    recordRecent(key, entry);
                    emitProgress(root, campaignId, entry, entry.autoLimit);
                }
            }
        }
        const activeDrain = draining.get(key);
        if (activeDrain) {
            await Promise.race([
                activeDrain.catch(() => {}),
                new Promise(resolve => setTimeout(resolve, waitMs)),
            ]);
        }
        for (const [groupId, group] of groups) {
            if (group.key === key) {
                groups.delete(groupId);
                paused.delete(groupId);
            }
        }
        return { cancelled };
    }

    /**
     * Checks the current scene/cast for missing art matches under the
     * campaign's `autoArt` settings and queues non-blocking QIG jobs up to the
     * hard cap of 4 auto-generated assets per campaign.
     */
    async function maybeQueueMissingAutoArt({
        root,
        directories = null,
        dataRoot = null,
        campaignId,
        qigRunner = null,
        settingsOverride = null,
    } = {}) {
        if (isFenced?.(root, campaignId)) return [];
        let loaded;
        let world;
        try {
            loaded = loadCampaign(root, campaignId);
            world = readWorld(loaded.dir);
        } catch {
            return [];
        }
        if (loaded.state?.status !== 'active') return [];
        const autoArt = normaliseAutoArtSettings(loaded.state?.table?.autoArt);
        if (!autoArt.backgrounds && !autoArt.sprites) return [];

        const status = getQigStatus({
            directories,
            settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
        });
        if (!status.available) return [];

        const budget = autoStats(root, campaignId, autoArt.limit);
        if (budget.autoRemaining <= 0) return [];

        const results = [];

        if (autoArt.backgrounds && budget.autoRemaining > 0) {
            if (!hasMatchedBackdrop(root, campaignId, world, loaded.state, loaded.campaign, { dataRoot })) {
                const locId = loaded.state?.scene?.location || '';
                const locObj = (world?.sealed?.locations ?? []).find(l => l.id === locId);
                const locName = locObj?.name || loaded.state?.scene?.title || 'Scene';
                const slot = locId ? `location:${locId}` : 'scene';
                const res = await enqueue({
                    root,
                    directories,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    qigRunner,
                    settingsOverride,
                    payload: {
                        kind: 'background',
                        slot,
                        label: locName,
                        locationName: locName,
                        sceneTitle: loaded.state?.scene?.title || locName,
                        genre: ownLook(loaded.campaign?.frozen, loaded.state?.table) ? '' : loaded.campaign?.frozen?.genre || '',
                        autoAssign: true,
                    },
                });
                results.push(res);
            }
        }

        const budgetAfterBg = autoStats(root, campaignId, autoArt.limit);
        if (autoArt.sprites && budgetAfterBg.autoRemaining > 0) {
            const spriteTarget = findMissingSpriteTarget(root, campaignId, world, loaded.state, loaded.campaign, { dataRoot });
            if (spriteTarget) {
                const res = await enqueue({
                    root,
                    directories,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    qigRunner,
                    settingsOverride,
                    payload: {
                        ...spriteTarget,
                        cutout: true,
                        autoAssign: true,
                    },
                });
                results.push(res);
            }
        }

        return results;
    }

    /** Pause, resume, cancel or retry the failed faces of one expression pack. */
    async function controlGroup(root, campaignId, groupId, action) {
        const key = campaignKey(root, campaignId);
        const members = getQueue(key).filter(item => item.groupId === groupId);
        if (action === 'cancel') {
            paused.delete(groupId);
            return cancelJob(root, campaignId, groupId);
        }
        if (action === 'pause' || action === 'resume') {
            if (!members.length) return { groupId, paused: false, jobs: [] };
            if (action === 'pause') paused.add(groupId);
            else paused.delete(groupId);
            for (const entry of members) {
                entry.paused = action === 'pause' && entry.status === 'queued';
                recordRecent(key, entry);
                emitProgress(root, campaignId, entry, entry.autoLimit);
            }
            if (action === 'resume') ensureDraining(key);
            return { groupId, paused: action === 'pause' };
        }
        if (action === 'retry') {
            const group = groups.get(groupId);
            const failed = (recent.get(key) || []).filter(item => item.groupId === groupId && item.status === 'failed');
            if (!group || !failed.length) return { groupId, queued: false, total: 0, jobs: [] };
            recent.set(key, (recent.get(key) || []).filter(item => !failed.includes(item)));
            // A face whose picture was saved but whose Library copy failed only repeats that copy.
            const saved = failed.filter(item => item.assetId);
            for (const item of saved) {
                const entry = { ...item, root, directories: group.directories, status: 'saving', error: null };
                recordRecent(key, entry);
                try {
                    const picture = readCampaignAssetById(root, campaignId, item.assetId);
                    if (!picture?.bytes) throw new StoreError(404, 'asset_not_found', 'the saved picture is missing');
                    const meta = readAssetManifest(resolveCampaignOrArchiveDir(root, campaignId).dir).items[item.assetId] || {};
                    await onCommitted?.(root, campaignId, {
                        committed: { asset: { id: item.assetId } },
                        encoded: { bytes: picture.bytes, width: meta.width, height: meta.height, sha256: meta.sha256 },
                        expression: item.expression,
                        library: group.payload?.library ?? null,
                    });
                    entry.status = 'done';
                } catch (error) {
                    entry.status = 'failed';
                    entry.error = `The picture was saved in this campaign, but not in your Library (${failureDetail(error) || 'write failed'}). Retry to save it again.`;
                }
                entry.finishedAt = new Date().toISOString();
                recordRecent(key, entry);
                emitProgress(root, campaignId, entry, entry.autoLimit);
            }
            const faces = [...new Set(failed.filter(item => !item.assetId).map(item => item.expression).filter(Boolean))];
            if (!faces.length) {
                pruneGroups(key);
                return { groupId, queued: false, total: saved.length, jobs: [] };
            }
            return enqueueExpressionPack({ ...group, expressions: faces, groupId });
        }
        throw new StoreError(400, 'bad_action', 'Choose pause, resume, cancel or retry.');
    }

    /** True while a batch is paused, including the face that was already drawing. */
    const isGroupPaused = groupId => paused.has(groupId);

    async function idle() {
        while (draining.size > 0) {
            await Promise.allSettled([...draining.values()]);
        }
    }

    return Object.freeze({
        enqueue,
        enqueueExpressionPack,
        controlGroup,
        isGroupPaused,
        listJobs,
        cancelJob,
        cancelCampaignJobs,
        flushDeferredAssignments,
        flushDeferredAssignmentsSync,
        maybeQueueMissingAutoArt,
        autoStats,
        idle,
        retained: () => ({ groups: groups.size, paused: paused.size, draining: draining.size }),
    });
}
