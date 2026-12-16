import { randomUUID } from 'node:crypto';
import { campaignArt } from './packs.js';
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
} from './store.js';
import { loadCampaign, readPersona, readWorld } from '../store/campaign-store.js';
import { StoreError } from '../store/paths.js';
import { failureDetail } from '../llm-dispatch.js';

const MAX_RECENT_JOBS = 32;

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
        const activeList = getQueue(key).filter(item => item.status === 'queued' || item.status === 'running');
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
        const activeCount = live.filter(item => item.status === 'running').length;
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
        groups.set(groupId, { root, directories, campaignId, payload, qigRunner, settingsOverride, autoLimit });

        const planned = await withCampaignLock(root, campaignId, () => {
            if (isFenced?.(root, campaignId)) {
                throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            }
            const preparedList = faces.map(expr => ({ expr, prepared: prepareFace(expr) }));

            const list = getQueue(key);
            const created = [];
            const allEntries = [];
            for (const { expr, prepared } of preparedList) {
                const existing = list.find(
                    item => (item.status === 'queued' || item.status === 'running')
                        && item.slot === prepared.slot
                        && item.kind === prepared.kind,
                );
                if (existing) {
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
                    paused: paused.has(groupId),
                    prepared,
                    // Faces after the base are re-prepared at run time so they can use the fresh base as reference.
                    reprepare: expr !== 'neutral' && payload.chainReference
                        ? () => {
                            const baseSlot = packFaceSlot(base, 'neutral');
                            const assetId = groups.get(groupId)?.baseAssetId
                                || loadCampaign(root, campaignId).state?.assets?.[baseSlot]?.assetId;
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

    function ensureDraining(key) {
        if (draining.has(key)) return draining.get(key);
        const promise = (async () => {
            try {
                while (true) {
                    const list = getQueue(key);
                    const next = list.find(item => item.status === 'queued' && !paused.has(item.groupId));
                    if (!next) break;
                    await runSingleJob(key, next);
                    const idx = list.indexOf(next);
                    if (idx >= 0) list.splice(idx, 1);
                }
            } finally {
                draining.delete(key);
                const list = queues.get(key);
                if (list && list.length === 0) queues.delete(key);
            }
        })();
        draining.set(key, promise);
        return promise;
    }

    async function runSingleJob(key, entry) {
        const { root, campaignId, directories, controller } = entry;
        if (controller.signal.aborted || isFenced?.(root, campaignId)) {
            entry.status = 'cancelled';
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
            return;
        }

        entry.status = 'running';
        entry.startedAt = new Date().toISOString();
        recordRecent(key, entry);
        emitProgress(root, campaignId, entry, entry.autoLimit);

        let encoded;
        let prepared = entry.prepared;
        try {
            if (entry.reprepare) {
                prepared = await withCampaignLock(root, campaignId, () => entry.reprepare()) || prepared;
                entry.prepared = prepared;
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
            entry.status = cancelled ? 'cancelled' : 'failed';
            entry.error = cancelled ? null : (failureDetail(err) || 'Quick Image Gen could not create that picture.');
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
            return;
        }

        if (controller.signal.aborted || isFenced?.(root, campaignId)) {
            entry.status = 'cancelled';
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
            return;
        }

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
                });
            });

            if (committed.cancelled) {
                entry.status = 'cancelled';
                entry.finishedAt = new Date().toISOString();
                recordRecent(key, entry);
                emitProgress(root, campaignId, entry, entry.autoLimit);
                return;
            }

            if (committed.deferredAssignment) {
                let pendingDefs = deferred.get(key);
                if (!pendingDefs) {
                    pendingDefs = [];
                    deferred.set(key, pendingDefs);
                }
                pendingDefs.push(committed.deferredAssignment);
                entry.deferred = true;
            }

            entry.status = 'done';
            entry.assetId = committed.asset?.id ?? null;
            entry.slot = committed.slot ?? entry.slot;
            entry.assigned = Boolean(committed.assigned);
            entry.finishedAt = new Date().toISOString();
            if (entry.expression === 'neutral' && groups.has(entry.groupId)) groups.get(entry.groupId).baseAssetId = entry.assetId;
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
            if (committed.assigned) {
                await onStateChanged?.(root, campaignId);
            }
            try {
                await onCommitted?.(root, campaignId, {
                    prepared,
                    committed,
                    encoded,
                    applyOutfit: entry.applyOutfit,
                    expression: entry.expression,
                    library: groups.get(entry.groupId)?.payload?.library ?? null,
                });
            } catch (hookErr) {
                console.warn('[boxes-and-kitties] art commit follow-up failed:', hookErr?.message || hookErr);
            }
        } catch (err) {
            const closedCampaign = err?.code === 'campaign_sealed'
                || err?.code === 'campaign_not_found'
                || err?.code === 'campaign_removed'
                || err?.code === 'campaign_fenced';
            entry.status = closedCampaign ? 'cancelled' : 'failed';
            entry.error = closedCampaign ? null : String(err?.message || 'Could not save generated artwork.');
            entry.finishedAt = new Date().toISOString();
            recordRecent(key, entry);
            emitProgress(root, campaignId, entry, entry.autoLimit);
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
                        genre: loaded.campaign?.frozen?.genre || '',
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
            const faces = [...new Set(failed.map(item => item.expression).filter(Boolean))];
            if (!group || !faces.length) return { groupId, queued: false, total: 0, jobs: [] };
            recent.set(key, (recent.get(key) || []).filter(item => !(item.groupId === groupId && item.status === 'failed')));
            return enqueueExpressionPack({ ...group, expressions: faces, groupId });
        }
        throw new StoreError(400, 'bad_action', 'Choose pause, resume, cancel or retry.');
    }

    async function idle() {
        while (draining.size > 0) {
            await Promise.allSettled([...draining.values()]);
        }
    }

    return Object.freeze({
        enqueue,
        enqueueExpressionPack,
        controlGroup,
        listJobs,
        cancelJob,
        cancelCampaignJobs,
        flushDeferredAssignments,
        flushDeferredAssignmentsSync,
        maybeQueueMissingAutoArt,
        autoStats,
        idle,
    });
}
