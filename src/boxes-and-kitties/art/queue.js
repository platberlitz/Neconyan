import { drawnSince } from './moments.js';
import { randomUUID } from 'node:crypto';
import { campaignArt, isSlotCoveredByArtPacks, resolveArtDataRoot } from './packs.js';
import { hasRealActorArt } from './match.js';
import { ownLook } from '../genres.js';
import { isHouseGmIdentity } from '../content/gm-wardrobe.js';
import { resolvePartyCastLink } from '../party-cast-link.js';
import { normaliseExpression } from '../prompts/narration-format.js';
import { canonicalNpcName } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';
import {
    BK_AUTO_ART_MAX,
    commitCampaignQigAsset,
    expressionPackBase,
    getQigStatus,
    hasGmReferenceBytes,
    normaliseAutoArtSettings,
    prepareCampaignQigRequest,
    readCampaignPersonaPortraitBytes,
    runCampaignQigProvider,
    validatePersonaExpressionPack,
} from './qig.js';
import {
    copyLibraryFaceToCampaign,
    libraryKey,
    personaNoteOutfit,
    readLibrary,
    resolvePersonaSprites,
} from './library.js';
import {
    assignCampaignAssetSlot,
    listCampaignAssets,
    readAssetManifest,
    readCampaignAssetById,
    resolveCampaignOrArchiveDir,
} from './store.js';
import { loadCampaign, readPersona, readWorld } from '../store/campaign-store.js';
import { readCampaignCast } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { failureDetail } from '../llm-dispatch.js';
import { applyWrittenPrompt, forgetFailedAnswer } from './prompt-writer.js';
import { revisionTick, slotKey, writtenSince } from './revisions.js';

export const BK_AUTO_SPRITE_PER_TURN_MAX = 3;
const MAX_RECENT_JOBS = 32;
const SUPERSEDED = 'A newer picture replaced this face first, so this drawing was discarded.';
const COVERED_BY_PACK = 'Downloaded or bundled art already covers this slot, so this automatic drawing was skipped.';
const PENDING = new Set(['queued', 'running', 'saving']);
const BASE_MISSING = 'The base picture did not finish, so this expression was not drawn. Retry to draw the base first.';

function isBundledHouseGm(gm) {
    return Boolean(gm && (gm.bundled || gm.kind === 'bundled' || gm.kind === 'house' || isHouseGmIdentity(gm)));
}

function hasDedicatedGmSprite(gm, expr) {
    const url = gm?.sprites?.[expr];
    if (typeof url !== 'string' || !url.trim()) return false;
    if (isBundledHouseGm(gm)) return true;
    return /\/sprites\/[a-z-]+\.png(?:[?#].*)?$/i.test(url.trim());
}

function autoSpriteTurnKey(state) {
    const turn = Number.isInteger(state?.turn) ? state.turn : 0;
    if (state?.epilogue?.lines?.length || state?.ending?.lines?.length) return `ending:${turn}`;
    const talk = state?.adventure?.talk ?? (state?.dialogue?.active ? state.dialogue : null);
    if (talk && talk.npc) {
        return `talk:${turn}:${talk.npc}:${talk.log?.length ?? 0}:${talk.reply?.expression || ''}`;
    }
    if (state?.battle) {
        return `battle:${turn}:${state.battle.round ?? 0}:${state.battle.lastLines?.length ?? state.battle.log?.length ?? 0}`;
    }
    const turns = Array.isArray(state?.turns) ? state.turns : [];
    const lastTurn = turns[turns.length - 1] ?? state?.lastTurn ?? null;
    if (lastTurn?.lines?.length) return `story:${lastTurn.n ?? turn}:turn`;
    return `story:${turn}:${state?.opening ? 'open' : 'pre'}`;
}

function latestNarrationLines(state) {
    if (state?.epilogue?.lines?.length) return state.epilogue.lines;
    if (state?.ending?.lines?.length) return state.ending.lines;
    const talk = state?.adventure?.talk ?? (state?.dialogue?.active ? state.dialogue : null);
    if (talk && talk.npc) {
        const last = talk.log?.[talk.log.length - 1];
        const expr = talk.reply?.expression || last?.expression || '';
        return [{ tag: 'say', speaker: talk.npc, expression: expr || 'neutral' }];
    }
    if (state?.battle) {
        if (Array.isArray(state.battle.lastLines) && state.battle.lastLines.length) {
            return state.battle.lastLines;
        }
        const log = Array.isArray(state.battle.log) ? state.battle.log : [];
        const tail = log.slice(-2);
        const lines = [];
        for (const entry of tail) {
            if (Array.isArray(entry?.lines) && entry.lines.length) lines.push(...entry.lines);
        }
        if (lines.length) return lines;
    }
    const turns = Array.isArray(state?.turns) ? state.turns : [];
    const lastTurn = turns[turns.length - 1] ?? state?.lastTurn ?? null;
    if (lastTurn?.lines?.length) return lastTurn.lines;
    if (state?.opening?.lines?.length) return state.opening.lines;
    return [];
}

function expressionOfSlot(slot) {
    const str = String(slot || '');
    if (str.startsWith('pc:') || str.startsWith('gm:')) return str.slice(3) || 'neutral';
    const parts = str.split(':');
    return parts.length >= 3 ? parts[2] : 'neutral';
}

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
        moment: entry.prepared?.moment?.key ?? null,
        assigned: Boolean(entry.assigned),
        deferred: Boolean(entry.deferred),
        error: entry.error ?? null,
        note: entry.note ?? null,
        createdAt: entry.createdAt,
        startedAt: entry.startedAt ?? null,
        finishedAt: entry.finishedAt ?? null,
    };
}

function countSavedAutoAssets(root, campaignId, { kind = null } = {}) {
    try {
        const listed = listCampaignAssets(root, campaignId);
        const items = Array.isArray(listed?.assets) ? listed.assets : [];
        return items.filter(item => item.auto && (!kind || item.kind === kind)).length;
    } catch {
        return 0;
    }
}

function savedMomentKeys(root, campaignId, since) {
    try {
        const listed = listCampaignAssets(root, campaignId);
        return (Array.isArray(listed?.assets) ? listed.assets : []).filter(item => drawnSince(item, since)).map(item => item.moment.key);
    } catch {
        return [];
    }
}

function activePersonaNoteId(persona) {
    return String(
        persona?.spriteSet?.noteId
        || (persona?.spriteChoice?.mode === 'note' ? persona?.spriteChoice?.noteId : '')
        || '',
    ).trim();
}

function isInheritedDefaultPersonaSlot(persona, ref, expr) {
    const noteId = activePersonaNoteId(persona);
    if (!noteId || persona?.spriteChoice?.mode !== 'note') return false;
    return Boolean(ref?.source === 'library' && persona?.spriteSet?.faces?.[expr]?.sourceVariant === 'default');
}

function buildActorDescriptor({ root, loaded, world, persona, cast, speaker, directories }) {
    const state = loaded?.state ?? {};
    const campaign = loaded?.campaign ?? {};
    const castById = new Map((cast ?? []).map(member => [member.id, member]));
    const cleanSpeaker = String(speaker || '').trim();

    if (!cleanSpeaker || cleanSpeaker === 'gm') {
        const gm = campaign?.frozen?.gm;
        if (!gm || isBundledHouseGm(gm)) return null;
        return {
            base: 'gm',
            altBase: null,
            actorName: gm.displayName || 'Game Master',
            actorRole: 'Game Master',
            portraitRef: hasGmReferenceBytes(root, gm) ? 'gm' : null,
            library: gm.id ? { kind: 'gm', owner: gm.id, outfit: '', name: gm.displayName || 'Game Master' } : null,
            gm,
            isPersona: false,
        };
    }

    if (cleanSpeaker === 'pc') {
        const pcName = String(persona?.name || state?.character?.name || '').trim();
        if (!pcName) return null;
        const noteId = activePersonaNoteId(persona);
        const outfit = noteId && persona?.personaId ? personaNoteOutfit(persona.personaId, noteId) : '';
        const hasPortrait = Boolean(readCampaignPersonaPortraitBytes(loaded, persona, directories)?.length);
        return {
            base: 'pc',
            altBase: null,
            actorName: pcName,
            actorRole: String(persona?.title || state?.character?.archetype || 'Protagonist').trim() || 'Protagonist',
            portraitRef: hasPortrait ? 'persona' : null,
            library: persona?.personaId
                ? { kind: 'persona', owner: persona.personaId, outfit, name: pcName, ...(noteId ? { noteId } : {}) }
                : null,
            isPersona: true,
        };
    }

    const bareId = cleanSpeaker.replace(/^(?:party|cast|enemy):/, '');
    const members = state?.party?.members && typeof state.party.members === 'object' ? state.party.members : {};
    const partyMember = members[bareId] || Object.values(members).find(m => m?.id === bareId || m?.castId === bareId || m?.npcId === bareId);
    if (partyMember) {
        if (partyMember.gm) {
            return buildActorDescriptor({ root, loaded, world, persona, cast, speaker: 'gm', directories });
        }
        if (partyMember.id === 'beau' || partyMember.id === 'bella' || partyMember.id === 'mecha-kris'
            || (world?.sealed?.cast ?? []).some(person => person.houseFace && person.id === partyMember.npcId)) return null;
        const castMember = resolvePartyCastLink(partyMember, cast, { memberId: partyMember.id });
        return {
            base: `party:${partyMember.id}`,
            altBase: castMember ? `cast:${castMember.id}` : null,
            actorName: partyMember.name || partyMember.id,
            actorRole: partyMember.role || 'party companion',
            portraitRef: castMember?.portraitFile ? 'cast' : null,
            library: castMember?.avatar
                ? { kind: 'character', owner: castMember.avatar, outfit: '', name: partyMember.name || partyMember.id }
                : null,
            isPersona: false,
        };
    }

    const castMember = castById.get(bareId);
    if (castMember) {
        return {
            base: `cast:${castMember.id}`,
            altBase: null,
            actorName: castMember.name || castMember.id,
            actorRole: castMember.role || 'story character',
            portraitRef: castMember.portraitFile ? 'cast' : null,
            library: castMember.avatar
                ? { kind: 'character', owner: castMember.avatar, outfit: '', name: castMember.name || castMember.id }
                : null,
            isPersona: false,
        };
    }

    const worldNpc = (world?.sealed?.cast ?? []).find(entry => entry.id === bareId);
    const registerPerson = state?.register?.people?.[bareId];
    if (worldNpc?.houseFace) return null;
    if (worldNpc) {
        return {
            base: `cast:${worldNpc.id}`,
            altBase: null,
            actorName: canonicalNpcName(registerPerson?.name, worldNpc.name, worldNpc.id),
            actorRole: registerPerson?.role || worldNpc.role || 'story character',
            portraitRef: null,
            library: null,
            isPersona: false,
        };
    }
    if (registerPerson) {
        return {
            base: `cast:${registerPerson.id || bareId}`,
            altBase: null,
            actorName: canonicalNpcName(registerPerson.name, bareId),
            actorRole: registerPerson.role || 'story character',
            portraitRef: null,
            library: null,
            isPersona: false,
        };
    }

    const foes = Array.isArray(state?.battle?.foes) ? state.battle.foes : [];
    const foe = foes.find(entry => entry?.id === bareId);
    if (foe) {
        return {
            base: `enemy:${foe.id}`,
            altBase: null,
            actorName: foe.name || foe.id,
            actorRole: foe.role || foe.title || 'foe',
            portraitRef: null,
            library: null,
            isPersona: false,
        };
    }

    return null;
}

function collectRequestedSpriteTargets({ root, campaignId, loaded, world, persona, cast, dataRoot = null, directories = null }) {
    const state = loaded?.state ?? {};
    const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);
    const useArtPacks = state?.table?.useArtPacks !== false;
    const precomputedArt = useArtPacks
        ? campaignArt(loaded?.campaign, state, { dataRoot: effectiveDataRoot, useArtPacks: true, world })
        : null;
    const seen = new Set();
    const targets = [];
    const pushTarget = (descriptor, rawExpr) => {
        if (!descriptor) return;
        const expression = normaliseExpression(rawExpr, 'neutral');
        if (descriptor.base === 'gm' && hasDedicatedGmSprite(descriptor.gm, expression)) return;
        const slot = packFaceSlot(descriptor.base, expression);
        if (seen.has(slot)) return;
        // Skip characters and expressions already covered by downloaded art packs
        // or shipped/bundled artwork so automatic QIG never overwrites them.
        if (isSlotCoveredByArtPacks({
            slot,
            campaign: loaded?.campaign,
            state,
            world,
            dataRoot: effectiveDataRoot,
            precomputedArt,
        })) return;
        seen.add(slot);
        targets.push({ descriptor, expression, slot });
    };

    for (const line of latestNarrationLines(state)) {
        if (!line || typeof line !== 'object') continue;
        if (line.tag === 'narrate' || (line.tag === 'aside' && !line.speaker)) {
            const gmDesc = buildActorDescriptor({ root, loaded, world, persona, cast, speaker: 'gm', directories });
            pushTarget(gmDesc, line.expression || 'neutral');
            continue;
        }
        if (line.speaker) {
            const desc = buildActorDescriptor({ root, loaded, world, persona, cast, speaker: line.speaker, directories });
            pushTarget(desc, line.expression || 'neutral');
        }
    }

    const fallback = findMissingSpriteTarget(root, campaignId, world, state, loaded.campaign, { dataRoot: effectiveDataRoot });
    if (fallback?.slot) {
        const speaker = fallback.slot === 'pc:neutral'
            ? 'pc'
            : (fallback.slot === 'gm:neutral' ? 'gm' : fallback.slot);
        const desc = buildActorDescriptor({ root, loaded, world, persona, cast, speaker, directories });
        pushTarget(desc, fallback.expression || 'neutral');
    }

    return targets;
}

function findExistingCampaignFaceId(state, persona, descriptor, expr) {
    const assets = state?.assets && typeof state.assets === 'object' ? state.assets : {};
    const primarySlot = packFaceSlot(descriptor.base, expr);
    const primaryRef = assets[primarySlot];
    const primaryValid = Boolean(primaryRef?.assetId && !(descriptor.isPersona && isInheritedDefaultPersonaSlot(persona, primaryRef, expr)));
    const altRef = descriptor.altBase ? assets[packFaceSlot(descriptor.altBase, expr)] : null;
    if (primaryValid && !primaryRef.auto) return primaryRef.assetId;
    if (altRef?.assetId && !altRef.auto) return altRef.assetId;
    if (primaryValid) return primaryRef.assetId;
    if (altRef?.assetId) return altRef.assetId;
    return null;
}

function findLibrarySetForDescriptor(root, persona, descriptor, expr) {
    if (!descriptor?.library?.owner) return null;
    const sets = readLibrary(root).sets ?? {};
    if (descriptor.isPersona && persona?.personaId) {
        const noteId = activePersonaNoteId(persona);
        if (noteId) {
            const noteSet = sets[libraryKey('persona', persona.personaId, personaNoteOutfit(persona.personaId, noteId))];
            if (noteSet?.faces?.[expr]?.assetId) return noteSet;
            if (persona?.spriteChoice?.mode === 'note') return null;
        }
        const resolved = resolvePersonaSprites(sets, persona.personaId, persona.notes ?? [], persona.spriteChoice);
        if (resolved?.set?.faces?.[expr]?.assetId) return resolved.set;
        return null;
    }
    const set = sets[libraryKey(descriptor.library.kind, descriptor.library.owner, descriptor.library.outfit || '')];
    return set?.faces?.[expr]?.assetId ? set : null;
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
    const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);
    const resolved = campaignArt(campaign, state, { dataRoot: effectiveDataRoot, useArtPacks, world });
    return Boolean(resolved?.sceneBgInstalled);
}

/**
 * Finds the first active character/companion in the current scene that has no
 * assigned campaign sprite and no matching installed pack portrait.
 */
export function findMissingSpriteTarget(root, campaignId, world, state, campaign, { dataRoot = null, castMembers = null } = {}) {
    const slots = state?.assets && typeof state.assets === 'object' ? state.assets : {};
    const useArtPacks = state?.table?.useArtPacks !== false;
    const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);
    const resolved = useArtPacks ? campaignArt(campaign, state, { dataRoot: effectiveDataRoot, useArtPacks, world }) : null;
    const actorSprites = resolved?.actorSprites || {};
    let campaignCast = Array.isArray(castMembers) ? castMembers : null;
    if (!campaignCast) {
        try {
            const { dir } = resolveCampaignOrArchiveDir(root, campaignId);
            campaignCast = readCampaignCast(dir)?.members ?? [];
        } catch {
            campaignCast = [];
        }
    }

    // Check active NPCs in the scene first, then party members.
    const cast = world?.sealed?.cast ?? [];
    const presentIds = Array.isArray(state?.scene?.npcsPresent) ? state.scene.npcsPresent : [];
    for (const npcId of presentIds) {
        const slot = `cast:${npcId}`;
        if (slots[slot]?.assetId) continue;
        const npc = cast.find(entry => entry.id === npcId);
        const person = state?.register?.people?.[npcId];
        if (!npc && !person) continue;
        if (npc?.houseFace) continue;
        if (hasRealActorArt(npc) || hasRealActorArt(person)) continue;
        if (actorSprites[npcId] || actorSprites[slot]) continue;
        const name = canonicalNpcName(person?.name, npc?.name, npcId);
        return {
            kind: 'sprite',
            slot,
            label: name,
            actorName: name,
            actorRole: person?.role || npc?.role || 'story character',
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
        if (hasRealActorArt(member)) continue;
        const linkedCast = resolvePartyCastLink(member, campaignCast, { memberId: member.id });
        if (linkedCast) {
            const castSlot = `cast:${linkedCast.id}`;
            if (slots[castSlot]?.assetId) continue;
            if (actorSprites[linkedCast.id] || actorSprites[castSlot]) continue;
            if (hasRealActorArt(linkedCast)) continue;
        }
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
    if (gm && !isBundledHouseGm(gm) && !hasDedicatedGmSprite(gm, 'neutral') && !slots['gm:neutral']?.assetId && !slots['gm:default']?.assetId) {
        return {
            kind: 'sprite',
            slot: 'gm:neutral',
            label: gm.displayName || 'Game Master',
            actorName: gm.displayName || 'Game Master',
            actorRole: 'Game Master',
            expression: 'neutral',
        };
    }

    // Persona neutral fallback if not yet drawn.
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
    getGlobalArtCues,
    askPrompt = null,
} = {}) {
    const queues = new Map();
    const recent = new Map();
    const draining = new Map();
    const deferred = new Map();
    const groups = new Map();
    const paused = new Set();
    const spriteTurnCounts = new Map();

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

    function autoStats(root, campaignId, limit = BK_AUTO_ART_MAX, scope = 'background') {
        const cap = Math.max(1, Math.min(BK_AUTO_ART_MAX, Number.isInteger(limit) ? limit : BK_AUTO_ART_MAX));
        const key = campaignKey(root, campaignId);
        const kind = scope === 'background' ? 'background' : null;
        const active = getQueue(key).filter(item => item.auto && item.budgetScope !== 'sprite' && (!kind || item.kind === kind) && (item.status === 'queued' || item.status === 'running')).length;
        const saved = countSavedAutoAssets(root, campaignId, { kind });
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
        dataRoot = null,
        campaignId,
        payload = {},
        auto = false,
        autoLimit = BK_AUTO_ART_MAX,
        budgetScope = 'all',
        library = null,
        baseEntry = null,
        reprepare = null,
        qigRunner = null,
        settingsOverride = null,
        applyOutfit = false,
        momentLimit = 0,
        momentsSince = '',
    } = {}) {
        const key = campaignKey(root, campaignId);
        if (isFenced?.(root, campaignId)) {
            if (auto) return { skipped: 'fenced', queued: false };
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }

        const cap = Math.max(1, Math.min(BK_AUTO_ART_MAX, Number.isInteger(autoLimit) ? autoLimit : BK_AUTO_ART_MAX));
        const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);

        // Short lock: validate inputs, check cap & duplicate slot, build prompt snapshot.
        const planned = await withCampaignLock(root, campaignId, () => {
            if (isFenced?.(root, campaignId)) {
                if (auto) return { skipped: 'fenced' };
                throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            }
            const budget = autoStats(root, campaignId, cap, budgetScope === 'background' ? 'background' : 'all');
            if (auto && budgetScope !== 'sprite' && budget.autoRemaining <= 0) {
                return { skipped: 'budget_exhausted', budget };
            }
            // Moments keep their own count: one picture per moment, a few per campaign.
            const momentKey = payload.moment?.key ?? null;
            if (momentKey) {
                const queuedMoments = getQueue(key).filter(item => item.prepared?.moment && PENDING.has(item.status));
                const saved = savedMomentKeys(root, campaignId, momentsSince);
                if (saved.includes(momentKey) || queuedMoments.some(item => item.prepared.moment.key === momentKey)) {
                    return { skipped: 'moment_drawn', budget };
                }
                if (saved.length + queuedMoments.length >= Math.max(0, momentLimit)) {
                    return { skipped: 'moment_budget', budget };
                }
            }

            const prepared = prepareCampaignQigRequest({
                root,
                directories,
                campaignId,
                ...payload,
                auto: Boolean(auto),
                settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
                getArtInstructions: () => getArtInstructions?.(root) ?? '',
                getGlobalArtCues: () => getGlobalArtCues?.(root) ?? '',
            });

            if (auto && prepared.autoAssign !== false && prepared.slot) {
                try {
                    const loaded = loadCampaign(root, campaignId);
                    let world = null;
                    try { world = readWorld(loaded.dir); } catch { /* fall back */ }
                    if (isSlotCoveredByArtPacks({
                        slot: prepared.slot,
                        campaign: loaded.campaign,
                        state: loaded.state,
                        world,
                        dataRoot: effectiveDataRoot,
                    })) {
                        return { skipped: 'covered_by_art_pack', budget };
                    }
                } catch { /* let normal error path handle missing campaign */ }
            }

            const existing = getQueue(key).find(
                item => (item.status === 'queued' || item.status === 'running')
                    && item.slot === prepared.slot
                    && item.kind === prepared.kind
                    && (item.prepared?.moment?.key ?? null) === (prepared.moment?.key ?? null),
            );
            if (existing) {
                return { duplicate: existing, budget };
            }

            const entry = {
                jobId: `bkart_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                groupId: null,
                expression: payload.expression ? normaliseExpression(payload.expression, 'neutral') : expressionOfSlot(prepared.slot),
                root,
                directories,
                dataRoot: effectiveDataRoot,
                campaignId,
                kind: prepared.kind,
                slot: prepared.slot,
                label: prepared.label,
                auto: Boolean(auto),
                budgetScope,
                autoLimit: cap,
                status: 'queued',
                tick: revisionTick(),
                prepared,
                base: baseEntry ?? null,
                reprepare: typeof reprepare === 'function' ? reprepare : null,
                library: library ?? null,
                writer: payload.writer ?? {},
                applyOutfit: Boolean(applyOutfit) && prepared.purpose === 'gm-outfit',
                qigRunner: qigRunner ?? getQigRunner?.() ?? null,
                controller: new AbortController(),
                supersededByArtPack: false,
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

    // The exact prompts an expression pack would send, without queuing or charging anything.
    function previewExpressionPack({ root, directories = null, campaignId, payload = {}, expressions = [], settingsOverride = null } = {}) {
        const faces = validatePersonaExpressionPack({ slot: payload.slot, kind: payload.kind, expressions });
        faces.sort((a, b) => Number(b === 'neutral') - Number(a === 'neutral'));
        const base = expressionPackBase(payload.slot);
        return faces.map(expr => ({
            expression: expr,
            prepared: prepareCampaignQigRequest({
                root,
                directories,
                campaignId,
                ...payload,
                slot: packFaceSlot(base, expr),
                expression: expr,
                writerFaces: faces,
                auto: false,
                settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
                getArtInstructions: () => getArtInstructions?.(root) ?? '',
                getGlobalArtCues: () => getGlobalArtCues?.(root) ?? '',
            }),
        }));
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
            writerFaces: faces,
            auto: false,
            settingsOverride: settingsOverride ?? getQigSettingsOverride?.() ?? null,
            getArtInstructions: () => getArtInstructions?.(root) ?? '',
            getGlobalArtCues: () => getGlobalArtCues?.(root) ?? '',
            promptOverride: payload.prompts?.[expr] ?? null,
        });
        // One request writes the words for the whole set, and a retry uses them again.
        payload.writer ??= {};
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
                    writer: payload.writer,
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

    function isAutoSlotCovered(root, campaignId, slot, dataRoot = null) {
        if (!slot) return false;
        try {
            const loaded = loadCampaign(root, campaignId);
            let world = null;
            try { world = readWorld(loaded.dir); } catch { /* fall back */ }
            return isSlotCoveredByArtPacks({
                slot,
                campaign: loaded.campaign,
                state: loaded.state,
                world,
                dataRoot: dataRoot ?? resolveArtDataRoot(root),
            });
        } catch {
            return false;
        }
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
        if (entry.supersededByArtPack) return finish('superseded', COVERED_BY_PACK);
        if (controller.signal.aborted || isFenced?.(root, campaignId)) return finish('cancelled');
        if (entry.prepared.autoAssign !== false && entry.slot && writtenSince(slotKey(root, campaignId, entry.slot), entry.tick)) {
            return finish('superseded', SUPERSEDED);
        }
        if (entry.auto && entry.prepared.autoAssign !== false && isAutoSlotCovered(root, campaignId, entry.slot, entry.dataRoot)) {
            return finish('superseded', COVERED_BY_PACK);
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
            entry.note = await applyWrittenPrompt({
                root,
                prepared,
                ask: askPrompt ? (brief, options) => askPrompt(root, campaignId, brief, options) : null,
                holder: entry.writer,
                signal: controller.signal,
            }) || null;
            encoded = await runCampaignQigProvider({
                prepared,
                directories,
                qigRunner: entry.qigRunner,
                signal: controller.signal,
            });
        } catch (err) {
            if (entry.supersededByArtPack) return finish('superseded', COVERED_BY_PACK);
            const cancelled = controller.signal.aborted
                || err?.code === 'aborted'
                || err?.name === 'AbortError'
                || isFenced?.(root, campaignId);
            return finish(cancelled ? 'cancelled' : 'failed', cancelled ? null : (failureDetail(err) || 'Quick Image Gen could not create that picture.'));
        }

        if (entry.supersededByArtPack) return finish('superseded', COVERED_BY_PACK);
        if (controller.signal.aborted || isFenced?.(root, campaignId)) return finish('cancelled');

        try {
            const committed = await withCampaignLock(root, campaignId, () => {
                if (entry.supersededByArtPack) {
                    return { superseded: true, coveredByArtPack: true };
                }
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
                    dataRoot: entry.dataRoot ?? null,
                });
            });

            if (committed.cancelled) return finish('cancelled');
            if (committed.superseded) return finish('superseded', committed.coveredByArtPack ? COVERED_BY_PACK : SUPERSEDED);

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
            const library = entry.library ?? groups.get(entry.groupId)?.payload?.library ?? null;
            if (onCommitted && (library || entry.applyOutfit)) {
                if (controller.signal.aborted || isFenced?.(root, campaignId)) return finish('cancelled');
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
            if (item.auto && isAutoSlotCovered(root, campaignId, item.slot, item.dataRoot)) continue;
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

    /**
     * Cancels or supersedes queued, running and deferred automatic art jobs
     * whose slots are now covered by downloaded or bundled art. Manual jobs
     * started by the player are left untouched. With `stopTurnedOff`, jobs of a
     * kind whose automatic drawing is now off stop too, covered or not.
     */
    function cancelCoveredAutoJobs(root, campaignId, { dataRoot = null, stopTurnedOff = false } = {}) {
        const key = campaignKey(root, campaignId);
        const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);
        let loaded;
        let world = null;
        try {
            loaded = loadCampaign(root, campaignId);
            try { world = readWorld(loaded.dir); } catch { /* fall back */ }
        } catch {
            return { cancelled: 0 };
        }
        const precomputedArt = loaded.state?.table?.useArtPacks !== false
            ? campaignArt(loaded.campaign, loaded.state, { dataRoot: effectiveDataRoot, useArtPacks: true, world })
            : null;
        const autoArt = loaded.state?.table?.autoArt;
        const turnedOff = slot => stopTurnedOff
            && (/^(scene$|location:)/.test(slot) ? !autoArt?.backgrounds : !autoArt?.sprites);
        const covered = (slot, jobDataRoot) => turnedOff(String(slot ?? '')) || isSlotCoveredByArtPacks({
            slot,
            campaign: loaded.campaign,
            state: loaded.state,
            world,
            dataRoot: jobDataRoot ?? effectiveDataRoot,
            precomputedArt: (!jobDataRoot || jobDataRoot === effectiveDataRoot) ? precomputedArt : null,
        });

        let cancelled = 0;
        const pendingDefs = deferred.get(key);
        if (pendingDefs?.length) {
            const kept = pendingDefs.filter(item => {
                if (!item.auto) return true;
                if (!covered(item.slot, item.dataRoot)) return true;
                cancelled += 1;
                return false;
            });
            if (kept.length === 0) deferred.delete(key);
            else deferred.set(key, kept);
        }

        const list = queues.get(key);
        if (list) {
            for (const entry of [...list]) {
                if (!entry.auto || entry.prepared?.autoAssign === false) continue;
                if (!covered(entry.slot, entry.dataRoot)) continue;
                cancelled += 1;
                entry.supersededByArtPack = true;
                entry.controller.abort();
                if (entry.status === 'queued') {
                    const idx = list.indexOf(entry);
                    if (idx >= 0) list.splice(idx, 1);
                    entry.status = 'superseded';
                    entry.error = COVERED_BY_PACK;
                    entry.finishedAt = new Date().toISOString();
                    recordRecent(key, entry);
                    emitProgress(root, campaignId, entry, entry.autoLimit);
                }
            }
        }
        return { cancelled };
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

    function bumpTurnSprites(key, turnKey) {
        const prefix = `${key}::`;
        for (const existingKey of spriteTurnCounts.keys()) {
            if (existingKey.startsWith(prefix) && existingKey !== turnKey) spriteTurnCounts.delete(existingKey);
        }
        const next = (spriteTurnCounts.get(turnKey) || 0) + 1;
        spriteTurnCounts.set(turnKey, next);
        return next;
    }

    /**
     * Checks the current scene/cast for missing art matches under the
     * campaign's `autoArt` settings and queues non-blocking QIG jobs:
     * backgrounds under the 4-per-campaign cap, and missing requested sprite
     * expressions independently under a per-turn rate limit after checking
     * campaign slots and the account Library.
     */
    async function maybeQueueMissingAutoArt({
        root,
        directories = null,
        dataRoot = null,
        campaignId,
        qigRunner = null,
        settingsOverride = null,
        spriteTurnLimit = BK_AUTO_SPRITE_PER_TURN_MAX,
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

        const effectiveSettings = settingsOverride ?? getQigSettingsOverride?.() ?? null;
        const status = getQigStatus({
            directories,
            settingsOverride: effectiveSettings,
        });

        const results = [];
        const effectiveDataRoot = dataRoot ?? resolveArtDataRoot(root);
        const bgBudget = autoStats(root, campaignId, autoArt.limit);

        if (autoArt.backgrounds && status.available && bgBudget.autoRemaining > 0) {
            if (!hasMatchedBackdrop(root, campaignId, world, loaded.state, loaded.campaign, { dataRoot: effectiveDataRoot })) {
                const locId = loaded.state?.scene?.location || '';
                const locObj = (world?.sealed?.locations ?? []).find(l => l.id === locId);
                const locName = locObj?.name || loaded.state?.scene?.title || 'Scene';
                const slot = locId ? `location:${locId}` : 'scene';
                const res = await enqueue({
                    root,
                    directories,
                    dataRoot: effectiveDataRoot,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    budgetScope: 'background',
                    qigRunner,
                    settingsOverride: effectiveSettings,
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

        if (!autoArt.sprites) return results;

        const key = campaignKey(root, campaignId);
        const turnKey = `${key}::${autoSpriteTurnKey(loaded.state)}`;
        const maxPerTurn = Math.max(1, Number.isInteger(spriteTurnLimit) ? spriteTurnLimit : BK_AUTO_SPRITE_PER_TURN_MAX);
        let remainingThisTurn = Math.max(0, maxPerTurn - (spriteTurnCounts.get(turnKey) || 0));

        let persona = null;
        let cast = [];
        try {
            persona = readPersona(loaded.dir);
            cast = readCampaignCast(loaded.dir)?.members ?? [];
        } catch { /* keep defaults */ }

        const targets = collectRequestedSpriteTargets({
            root,
            campaignId,
            loaded,
            world,
            persona,
            cast,
            dataRoot: effectiveDataRoot,
            directories,
        });

        let copiedAny = false;
        const findPending = slot => getQueue(key).find(
            item => (item.status === 'queued' || item.status === 'running') && item.kind === 'sprite' && item.slot === slot,
        );
        const spritePayload = (descriptor, expr, ref) => ({
            kind: 'sprite',
            slot: packFaceSlot(descriptor.base, expr),
            label: `${descriptor.actorName} (${expr})`,
            actorName: descriptor.actorName,
            actorRole: descriptor.actorRole,
            expression: expr,
            cutout: true,
            autoAssign: true,
            ...(ref || {}),
        });

        for (const { descriptor, expression, slot } of targets) {
            if (isFenced?.(root, campaignId)) break;
            if (findExistingCampaignFaceId(loaded.state, persona, descriptor, expression)) continue;

            // Reuse Account Library face before queuing any QIG generation (zero cost).
            const libSet = findLibrarySetForDescriptor(root, persona, descriptor, expression);
            if (libSet) {
                const copied = await withCampaignLock(root, campaignId, () => {
                    if (isFenced?.(root, campaignId)) return null;
                    return copyLibraryFaceToCampaign(root, campaignId, libSet, expression, descriptor.base, { overwrite: true });
                });
                if (copied?.copied || copied?.assetId) {
                    copiedAny = true;
                    loaded = loadCampaign(root, campaignId);
                    results.push({ queued: false, reusedLibrary: true, slot, expression, assetId: copied.assetId ?? null });
                    continue;
                }
            }

            if (!status.available || remainingThisTurn <= 0) continue;
            if (findPending(slot)) continue;

            if (expression === 'neutral') {
                const ref = descriptor.portraitRef
                    ? { useReference: true, referenceSource: descriptor.portraitRef }
                    : { useReference: false };
                const res = await enqueue({
                    root,
                    directories,
                    dataRoot: effectiveDataRoot,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    budgetScope: 'sprite',
                    library: descriptor.library,
                    qigRunner,
                    settingsOverride: effectiveSettings,
                    payload: spritePayload(descriptor, 'neutral', ref),
                });
                if (res.queued) {
                    bumpTurnSprites(key, turnKey);
                    remainingThisTurn -= 1;
                }
                results.push(res);
                continue;
            }

            // Non-neutral expression: prefer matching neutral reference (campaign -> Library -> chain neutral -> portrait).
            const neutralSlot = packFaceSlot(descriptor.base, 'neutral');
            let neutralAssetId = findExistingCampaignFaceId(loaded.state, persona, descriptor, 'neutral');
            if (!neutralAssetId) {
                const neutralLib = findLibrarySetForDescriptor(root, persona, descriptor, 'neutral');
                if (neutralLib) {
                    const copiedNeutral = await withCampaignLock(root, campaignId, () => {
                        if (isFenced?.(root, campaignId)) return null;
                        return copyLibraryFaceToCampaign(root, campaignId, neutralLib, 'neutral', descriptor.base, { overwrite: true });
                    });
                    if (copiedNeutral?.assetId) {
                        copiedAny = true;
                        loaded = loadCampaign(root, campaignId);
                        neutralAssetId = copiedNeutral.assetId;
                    }
                }
            }

            if (neutralAssetId) {
                const res = await enqueue({
                    root,
                    directories,
                    dataRoot: effectiveDataRoot,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    budgetScope: 'sprite',
                    library: descriptor.library,
                    qigRunner,
                    settingsOverride: effectiveSettings,
                    payload: spritePayload(descriptor, expression, {
                        useReference: true,
                        referenceSource: 'asset',
                        referenceAssetId: neutralAssetId,
                    }),
                });
                if (res.queued) {
                    bumpTurnSprites(key, turnKey);
                    remainingThisTurn -= 1;
                }
                results.push(res);
                continue;
            }

            let baseEntry = findPending(neutralSlot);
            // The base and the face drawn from it share one written prompt.
            const shared = { writer: {}, writerFaces: ['neutral', expression] };
            if (!baseEntry && remainingThisTurn >= 2) {
                const neutralRef = descriptor.portraitRef
                    ? { useReference: true, referenceSource: descriptor.portraitRef }
                    : { useReference: false };
                const baseRes = await enqueue({
                    root,
                    directories,
                    dataRoot: effectiveDataRoot,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    budgetScope: 'sprite',
                    library: descriptor.library,
                    qigRunner,
                    settingsOverride: effectiveSettings,
                    payload: { ...spritePayload(descriptor, 'neutral', neutralRef), ...shared },
                });
                if (baseRes.queued) {
                    bumpTurnSprites(key, turnKey);
                    remainingThisTurn -= 1;
                }
                baseEntry = findPending(neutralSlot) || (baseRes.jobId ? getQueue(key).find(item => item.jobId === baseRes.jobId) : null);
                results.push(baseRes);
            }

            if (baseEntry && remainingThisTurn >= 1) {
                const res = await enqueue({
                    root,
                    directories,
                    dataRoot: effectiveDataRoot,
                    campaignId,
                    auto: true,
                    autoLimit: autoArt.limit,
                    budgetScope: 'sprite',
                    library: descriptor.library,
                    baseEntry,
                    reprepare: () => {
                        const freshLoaded = loadCampaign(root, campaignId);
                        const assetId = baseEntry.assetId || freshLoaded.state?.assets?.[neutralSlot]?.assetId;
                        if (!assetId) return null;
                        return prepareCampaignQigRequest({
                            root,
                            directories,
                            campaignId,
                            ...spritePayload(descriptor, expression, {
                                useReference: true,
                                referenceSource: 'asset',
                                referenceAssetId: assetId,
                            }),
                            writerFaces: shared.writerFaces,
                            auto: true,
                            settingsOverride: effectiveSettings,
                            getArtInstructions: () => getArtInstructions?.(root) ?? '',
                            getGlobalArtCues: () => getGlobalArtCues?.(root) ?? '',
                        });
                    },
                    qigRunner,
                    settingsOverride: effectiveSettings,
                    payload: {
                        ...spritePayload(descriptor, expression, descriptor.portraitRef
                            ? { useReference: true, referenceSource: descriptor.portraitRef }
                            : { useReference: false }),
                        ...shared,
                    },
                });
                if (res.queued) {
                    bumpTurnSprites(key, turnKey);
                    remainingThisTurn -= 1;
                }
                results.push(res);
                continue;
            }

            if (remainingThisTurn >= 1) {
                if (descriptor.portraitRef) {
                    const res = await enqueue({
                        root,
                        directories,
                        dataRoot: effectiveDataRoot,
                        campaignId,
                        auto: true,
                        autoLimit: autoArt.limit,
                        budgetScope: 'sprite',
                        library: descriptor.library,
                        qigRunner,
                        settingsOverride: effectiveSettings,
                        payload: spritePayload(descriptor, expression, {
                            useReference: true,
                            referenceSource: descriptor.portraitRef,
                        }),
                    });
                    if (res.queued) {
                        bumpTurnSprites(key, turnKey);
                        remainingThisTurn -= 1;
                    }
                    results.push(res);
                } else {
                    const res = await enqueue({
                        root,
                        directories,
                        dataRoot: effectiveDataRoot,
                        campaignId,
                        auto: true,
                        autoLimit: autoArt.limit,
                        budgetScope: 'sprite',
                        library: descriptor.library,
                        qigRunner,
                        settingsOverride: effectiveSettings,
                        payload: spritePayload(descriptor, 'neutral', { useReference: false }),
                    });
                    if (res.queued) {
                        bumpTurnSprites(key, turnKey);
                        remainingThisTurn -= 1;
                    }
                    results.push(res);
                }
            }
        }

        if (copiedAny) {
            await onStateChanged?.(root, campaignId);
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
            forgetFailedAnswer(group.payload?.writer);
            return enqueueExpressionPack({ ...group, expressions: faces, groupId });
        }
        throw new StoreError(400, 'bad_action', 'Choose pause, resume, cancel or retry.');
    }

    /** True while a batch is paused, including the face that was already drawing. */
    const isGroupPaused = groupId => paused.has(groupId);

    function cancelAccountJobs(root) {
        if (!root) return { cancelled: 0, settled: [] };
        const prefix = `${root}::`;
        let cancelled = 0;
        const settled = [];
        for (const [key, list] of [...queues.entries()]) {
            if (!key.startsWith(prefix)) continue;
            for (const entry of [...list]) {
                cancelled += 1;
                entry.controller.abort();
                if (entry.status === 'queued') {
                    entry.status = 'cancelled';
                    entry.finishedAt = new Date().toISOString();
                }
            }
            queues.delete(key);
        }
        for (const [key, activeDrain] of draining.entries()) {
            if (key.startsWith(prefix) && activeDrain) settled.push(activeDrain);
        }
        for (const key of [...deferred.keys()]) {
            if (key.startsWith(prefix)) deferred.delete(key);
        }
        for (const key of [...recent.keys()]) {
            if (key.startsWith(prefix)) recent.delete(key);
        }
        for (const [groupId, group] of [...groups.entries()]) {
            if (group.key?.startsWith(prefix)) {
                groups.delete(groupId);
                paused.delete(groupId);
            }
        }
        for (const key of [...spriteTurnCounts.keys()]) {
            if (key.startsWith(prefix)) spriteTurnCounts.delete(key);
        }
        return { cancelled, settled };
    }

    async function idle() {
        while (draining.size > 0) {
            await Promise.allSettled([...draining.values()]);
        }
    }

    return Object.freeze({
        previewExpressionPack,
        enqueue,
        enqueueExpressionPack,
        controlGroup,
        isGroupPaused,
        listJobs,
        cancelJob,
        cancelCoveredAutoJobs,
        cancelCampaignJobs,
        cancelAccountJobs,
        flushDeferredAssignments,
        flushDeferredAssignmentsSync,
        maybeQueueMissingAutoArt,
        autoStats,
        idle,
        retained: () => ({ groups: groups.size, paused: paused.size, draining: draining.size }),
    });
}
