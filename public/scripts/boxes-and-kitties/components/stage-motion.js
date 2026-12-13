/**
 * Boxes & Kitties V5 stage and battle animations.
 * Driven strictly by public/scripts/ui-motion.js (never raw element.animate).
 * Coalesces rapid updates, deduplicates cues, establishes baseline on initial/history/save paint,
 * and honours surface.motion='off', Lite performance, hidden document, and reduced motion.
 */
import { finishUiMotion, prefersReducedUiMotion, revealUi, setUiVisibility } from '../../ui-motion.js';

const TIMING = Object.freeze({
    speakerEnterMs: 180,
    expressionFadeMs: 150,
    backdropCrossfadeMs: 200,
    cueNudgeMs: 150,
    battleRecoilMs: 160,
    battleGuardMs: 140,
    battleStatusMs: 180,
});

function resolveRoot(root) {
    if (root && typeof root === 'object') return root;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        return document.getElementById('bk-root');
    }
    return null;
}

export function isStageMotionEnabled(root) {
    if (typeof document === 'undefined') return false;
    if (document.hidden || document.visibilityState === 'hidden') return false;
    if (prefersReducedUiMotion()) return false;
    if (document.body?.classList?.contains('reduced-motion')) return false;
    const host = resolveRoot(root);
    if (!host) return false;
    if (host.dataset?.bkMotion === 'off') return false;
    if (host.dataset?.bkPerf === 'lite') return false;
    return true;
}

function actorFingerprint(actor) {
    if (!actor?.portraitUrl) return null;
    return {
        id: String(actor.id || actor.role || 'actor'),
        url: String(actor.portraitUrl),
        expression: String(actor.expression || ''),
    };
}

function findInnerFigure(slot) {
    if (!slot || typeof slot.querySelector !== 'function') return null;
    return slot.querySelector('.bk-actor-sprite, .bk-actor-portrait') || slot.firstElementChild || null;
}

function clearCueState(node) {
    if (!node?.dataset) return;
    delete node.dataset.bkMotionCue;
}

export function createTableStageMotion(root) {
    let initialized = false;
    let lastCampaignId = '';
    let lastBackdropUrl = '';
    let lastPrimary = null;
    let lastSecondary = null;
    let lastCueKey = '';
    let backdropToken = 0;
    let prevBackdropEl = null;
    const trackedNodes = new Set();

    function track(node) {
        if (node) trackedNodes.add(node);
        return node;
    }

    function removePrevBackdrop() {
        if (!prevBackdropEl) return;
        finishUiMotion(prevBackdropEl);
        prevBackdropEl.remove?.();
        prevBackdropEl = null;
    }

    function stopAll() {
        backdropToken += 1;
        removePrevBackdrop();
        for (const node of trackedNodes) {
            finishUiMotion(node);
            clearCueState(node);
        }
    }

    function syncSlot(slot, prevFp, nextFp, animate) {
        const inner = track(findInnerFigure(slot));
        if (!inner) return;
        if (!nextFp) {
            finishUiMotion(inner);
            return;
        }
        if (!animate) {
            finishUiMotion(inner);
            return;
        }
        if (!prevFp || prevFp.id !== nextFp.id) {
            // Animate inner figure only: never touch outer .bk-actor-slot translate.
            finishUiMotion(inner);
            revealUi(inner, { distance: 6, duration: TIMING.speakerEnterMs });
            return;
        }
        if (prevFp.url !== nextFp.url || prevFp.expression !== nextFp.expression) {
            finishUiMotion(inner);
            revealUi(inner, { distance: 0, duration: TIMING.expressionFadeMs });
        }
    }

    function syncBackdrop(plateEl, bgEl, nextUrl, animate) {
        if (!bgEl) return;
        track(bgEl);
        const url = String(nextUrl || '');
        if (url === lastBackdropUrl) return;
        const previousUrl = lastBackdropUrl;
        lastBackdropUrl = url;
        backdropToken += 1;
        const token = backdropToken;
        removePrevBackdrop();
        if (!url || !animate || !previousUrl || !plateEl) {
            finishUiMotion(bgEl);
            return;
        }
        const prev = document.createElement('img');
        prev.className = 'bk-stage-bg bk-stage-bg-prev';
        prev.alt = '';
        prev.decoding = 'async';
        prev.draggable = false;
        prev.src = previousUrl;
        if (bgEl.style?.objectPosition) prev.style.objectPosition = bgEl.style.objectPosition;
        plateEl.insertBefore(prev, bgEl);
        prevBackdropEl = prev;

        const finishCrossfade = () => {
            if (token !== backdropToken) return;
            if (!isStageMotionEnabled(root)) {
                removePrevBackdrop();
                finishUiMotion(bgEl);
                return;
            }
            finishUiMotion(bgEl);
            revealUi(bgEl, { distance: 0, duration: TIMING.backdropCrossfadeMs });
            setUiVisibility(prev, false, (el, open) => {
                if (!open) el.remove?.();
            }, { distance: 0, animate: true });
            if (prevBackdropEl === prev) prevBackdropEl = null;
        };

        if (typeof bgEl.decode === 'function') {
            bgEl.decode().then(finishCrossfade, finishCrossfade);
        } else {
            finishCrossfade();
        }
    }

    function syncCue(cueEl, cueKey, animate) {
        const key = String(cueKey || '');
        if (!cueEl || !key) return;
        if (key === lastCueKey) return;
        lastCueKey = key;
        track(cueEl);
        if (!animate) {
            finishUiMotion(cueEl);
            return;
        }
        finishUiMotion(cueEl);
        revealUi(cueEl, { distance: 4, duration: TIMING.cueNudgeMs });
    }

    function update(snapshot = {}) {
        const campaignId = String(snapshot.campaignId || '');
        const baselineOnly = !initialized
            || Boolean(snapshot.isInitial)
            || Boolean(snapshot.isHistory)
            || Boolean(snapshot.isReplay)
            || (campaignId && lastCampaignId && campaignId !== lastCampaignId);
        const animate = !baselineOnly && isStageMotionEnabled(root);

        if (baselineOnly) {
            stopAll();
        }

        const nextPrimary = actorFingerprint(snapshot.primaryActor);
        const nextSecondary = actorFingerprint(snapshot.secondaryActor);
        syncBackdrop(snapshot.stagePlate, snapshot.stageBg, snapshot.backdropUrl, animate);
        syncSlot(snapshot.primarySlot, lastPrimary, nextPrimary, animate);
        syncSlot(snapshot.secondarySlot, lastSecondary, nextSecondary, animate);
        syncCue(snapshot.cueEl, snapshot.cueKey, animate);

        initialized = true;
        lastCampaignId = campaignId || lastCampaignId;
        lastPrimary = nextPrimary;
        lastSecondary = nextSecondary;
    }

    return Object.freeze({
        update,
        stop: stopAll,
        destroy() {
            stopAll();
            trackedNodes.clear();
            initialized = false;
            lastCampaignId = '';
            lastBackdropUrl = '';
            lastPrimary = null;
            lastSecondary = null;
            lastCueKey = '';
        },
    });
}

function actorBattleSnapshot(actor) {
    const statuses = Array.isArray(actor?.statuses)
        ? actor.statuses.map(item => String(item?.id || item?.label || '')).filter(Boolean).sort()
        : [];
    return {
        hp: Number(actor?.hp) || 0,
        guard: Number(actor?.guard) || 0,
        statuses,
    };
}

function hasNewStatus(prevStatuses, nextStatuses) {
    if (!nextStatuses.length) return false;
    const seen = new Set(prevStatuses);
    return nextStatuses.some(item => !seen.has(item));
}

function findActorMedallion(stageEl, actorId) {
    if (!stageEl || typeof stageEl.querySelectorAll !== 'function') return null;
    for (const node of stageEl.querySelectorAll('.bk-actor')) {
        if (node.dataset?.actorId === actorId) {
            return node.querySelector('.bk-medallion') || null;
        }
    }
    return null;
}

export function createBattleMotion(root) {
    let initialized = false;
    let lastBattleId = '';
    let lastRound = -1;
    const snapshots = new Map();
    const trackedNodes = new Set();

    function stopAll() {
        for (const node of trackedNodes) {
            finishUiMotion(node);
            clearCueState(node);
        }
    }

    function update({ stage, battle, isInitial = false } = {}) {
        if (!battle || !Array.isArray(battle.actors)) {
            stopAll();
            initialized = false;
            lastBattleId = '';
            lastRound = -1;
            snapshots.clear();
            return;
        }
        const battleId = String(battle.encounterId || battle.name || 'battle');
        const round = Number(battle.round) || 0;
        const baselineOnly = !initialized || isInitial || battleId !== lastBattleId || round < lastRound;
        const animate = !baselineOnly && isStageMotionEnabled(root);

        if (baselineOnly) {
            stopAll();
            snapshots.clear();
        }

        const nextSnapshots = new Map();
        for (const actor of battle.actors) {
            const id = String(actor?.id || '');
            if (!id) continue;
            const nextSnap = actorBattleSnapshot(actor);
            nextSnapshots.set(id, nextSnap);
            const prevSnap = snapshots.get(id);
            if (!animate || !prevSnap) continue;
            const medallion = findActorMedallion(stage, id);
            if (!medallion) continue;
            trackedNodes.add(medallion);
            if (nextSnap.hp < prevSnap.hp) {
                medallion.dataset.bkMotionCue = 'hit';
                finishUiMotion(medallion);
                revealUi(medallion, { distance: 6, duration: TIMING.battleRecoilMs });
            } else if (nextSnap.guard > prevSnap.guard) {
                medallion.dataset.bkMotionCue = 'guard';
                finishUiMotion(medallion);
                revealUi(medallion, { distance: 0, duration: TIMING.battleGuardMs });
            } else if (hasNewStatus(prevSnap.statuses, nextSnap.statuses)) {
                medallion.dataset.bkMotionCue = 'status';
                finishUiMotion(medallion);
                revealUi(medallion, { distance: 4, duration: TIMING.battleStatusMs });
            } else {
                clearCueState(medallion);
            }
        }

        snapshots.clear();
        for (const [id, snap] of nextSnapshots) snapshots.set(id, snap);
        initialized = true;
        lastBattleId = battleId;
        lastRound = round;
    }

    return Object.freeze({
        update,
        stop: stopAll,
        destroy() {
            stopAll();
            trackedNodes.clear();
            snapshots.clear();
            initialized = false;
            lastBattleId = '';
            lastRound = -1;
        },
    });
}
