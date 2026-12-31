import { finishUiMotion, prefersReducedUiMotion, revealUi, setUiVisibility } from '../../ui-motion.js';

const TIMING = Object.freeze({
    speakerEnterMs: 380,
    speakerFocusMs: 260,
    expressionFadeMs: 180,
    backdropCrossfadeMs: 320,
    lineRiseMs: 260,
    choicesFreshMs: 520,
    battleCueMs: 720,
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

export const choicesKeyOf = (id, s) => (s?.phase === 'awaiting-choice' && Number.isFinite(s.choices?.set) ? [id, s.turn, s.battle?.round, s.choices.set].join(':') : '');

function findInnerFigure(slot) {
    if (!slot || typeof slot.querySelector !== 'function') return null;
    return slot.querySelector('.bk-actor-sprite, .bk-actor-portrait') || slot.firstElementChild || null;
}

export function createTableStageMotion(root) {
    let initialized = false;
    let lastCampaignId = '';
    let lastBackdropUrl = '';
    let lastPrimary = null;
    let lastSecondary = null;
    let lastCueKey = '';
    let lastChoicesKey = '';
    let lastFocus = { primary: '', secondary: '' };
    let freshTimer = null;
    let backdropToken = 0;
    let prevBackdropEl = null;
    let cueNode = null;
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
        for (const node of [...trackedNodes, cueNode]) {
            if (node) finishUiMotion(node);
        }
    }

    function syncSlot(slot, prevFp, nextFp, animate, prevStagedIds, gainedFocus) {
        const inner = track(findInnerFigure(slot));
        if (!inner) return;
        if (!nextFp || !animate) {
            finishUiMotion(inner);
            return;
        }
        if (!prevFp || prevFp.id !== nextFp.id) {
            finishUiMotion(inner);
            const moved = prevStagedIds?.has(nextFp.id);
            revealUi(inner, moved
                ? { distance: 10, duration: TIMING.speakerFocusMs, transform: true, fromOpacity: 1 }
                : { distance: 24, duration: TIMING.speakerEnterMs, transform: true });
        } else if (prevFp.expression !== nextFp.expression || prevFp.url !== nextFp.url) {
            finishUiMotion(inner);
            revealUi(inner, { distance: 0, duration: TIMING.expressionFadeMs, fromOpacity: 0.85 });
        } else if (gainedFocus) {
            finishUiMotion(inner);
            revealUi(inner, { distance: 10, duration: TIMING.speakerFocusMs, transform: true, fromOpacity: 1 });
        }
    }

    function syncChoices(choicesEl, choicesKey, animate) {
        const key = String(choicesKey || '');
        if (!choicesEl?.dataset || !key || key === lastChoicesKey) return;
        lastChoicesKey = key;
        if (freshTimer) clearTimeout(freshTimer);
        freshTimer = null;
        if (!animate) { delete choicesEl.dataset.bkFresh; return; }
        choicesEl.dataset.bkFresh = 'true';
        freshTimer = setTimeout(() => { freshTimer = null; delete choicesEl.dataset.bkFresh; }, TIMING.choicesFreshMs);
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
        if (cueNode) finishUiMotion(cueNode);
        cueNode = cueEl;
        finishUiMotion(cueEl);
        if (animate) revealUi(cueEl, { distance: 12, duration: TIMING.lineRiseMs });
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

        const prevStagedIds = new Set([lastPrimary?.id, lastSecondary?.id].filter(Boolean));
        const nextPrimary = actorFingerprint(snapshot.primaryActor);
        const nextSecondary = actorFingerprint(snapshot.secondaryActor);
        syncBackdrop(snapshot.stagePlate, snapshot.stageBg, snapshot.backdropUrl, animate);
        const focusOf = slot => slot?.dataset?.bkFocus || '';
        syncSlot(snapshot.primarySlot, lastPrimary, nextPrimary, animate, prevStagedIds, focusOf(snapshot.primarySlot) === 'speaking' && lastFocus.primary !== 'speaking');
        syncSlot(snapshot.secondarySlot, lastSecondary, nextSecondary, animate, prevStagedIds, focusOf(snapshot.secondarySlot) === 'speaking' && lastFocus.secondary !== 'speaking');
        lastFocus = { primary: focusOf(snapshot.primarySlot), secondary: focusOf(snapshot.secondarySlot) };
        syncCue(snapshot.cueEl, snapshot.cueKey, animate);
        syncChoices(snapshot.choicesEl, choicesKeyOf(campaignId, snapshot.choicesState), animate);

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
            cueNode = null;
            initialized = false;
            lastCampaignId = '';
            lastBackdropUrl = '';
            lastPrimary = null;
            lastSecondary = null;
            lastCueKey = '';
            lastChoicesKey = '';
            lastFocus = { primary: '', secondary: '' };
            if (freshTimer) clearTimeout(freshTimer);
            freshTimer = null;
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

function findActorNode(stageEl, actorId) {
    if (!stageEl || typeof stageEl.querySelectorAll !== 'function') return null;
    for (const node of stageEl.querySelectorAll('.bk-actor')) {
        if (node.dataset?.actorId === actorId) return node;
    }
    return null;
}

function cueFor(prevSnap, nextSnap, serverCue) {
    if (serverCue === 'hit' || serverCue === 'guard' || serverCue === 'heal') return serverCue;
    if (nextSnap.hp < prevSnap.hp) return 'hit';
    if (nextSnap.hp > prevSnap.hp) return 'heal';
    if (nextSnap.guard > prevSnap.guard) return 'guard';
    if (hasNewStatus(prevSnap.statuses, nextSnap.statuses)) return 'status';
    return '';
}

function addHitNumber(node, cue, amount) {
    if (!(amount > 0) || (cue !== 'hit' && cue !== 'heal')) return;
    const medallion = node.querySelector?.('.bk-medallion');
    if (!medallion || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    const num = document.createElement('span');
    num.className = 'bk-hit-num';
    num.setAttribute?.('aria-hidden', 'true');
    num.dataset.bkCue = cue;
    num.textContent = `${cue === 'hit' ? '-' : '+'}${amount}`;
    medallion.appendChild(num);
}

export function createBattleMotion(root) {
    let initialized = false;
    let lastBattleId = '';
    let lastRound = -1;
    let lastCueKey = '';
    let cueTimer = null;
    const snapshots = new Map();
    const cuedNodes = new Set();

    function stopAll() {
        if (cueTimer) clearTimeout(cueTimer);
        cueTimer = null;
        for (const node of cuedNodes) {
            if (node?.dataset) delete node.dataset.bkCue;
            for (const num of node?.querySelectorAll?.('.bk-hit-num') || []) num.remove?.();
        }
        cuedNodes.clear();
    }

    function update({ stage, battle, isInitial = false } = {}) {
        if (!battle || !Array.isArray(battle.actors)) {
            stopAll();
            initialized = false;
            lastBattleId = '';
            lastRound = -1;
            lastCueKey = '';
            snapshots.clear();
            return;
        }
        const battleId = String(battle.encounterId || battle.name || 'battle');
        const round = Number(battle.round) || 0;
        const baselineOnly = !initialized || isInitial || battleId !== lastBattleId || round < lastRound;
        const cueKey = `${battleId}:${round}:${battle.result || ''}`;
        const freshRound = cueKey !== lastCueKey;
        const animate = !baselineOnly && freshRound && isStageMotionEnabled(root);

        if (baselineOnly) {
            stopAll();
            snapshots.clear();
        }

        const serverCues = battle.cues && typeof battle.cues === 'object' ? battle.cues : {};
        const nextSnapshots = new Map();
        const cues = [];
        for (const actor of battle.actors) {
            const id = String(actor?.id || '');
            if (!id) continue;
            const nextSnap = actorBattleSnapshot(actor);
            nextSnapshots.set(id, nextSnap);
            const prevSnap = snapshots.get(id);
            if (!animate || !prevSnap) continue;
            const cue = cueFor(prevSnap, nextSnap, serverCues[id]);
            if (cue) cues.push({ id, cue, amount: Math.abs(nextSnap.hp - prevSnap.hp) });
        }
        if (animate && cues.length) {
            stopAll();
            for (const { id, cue, amount } of cues) {
                const node = findActorNode(stage, id);
                if (!node?.dataset) continue;
                node.dataset.bkCue = cue;
                addHitNumber(node, cue, amount);
                cuedNodes.add(node);
            }
            if (cuedNodes.size) cueTimer = setTimeout(stopAll, TIMING.battleCueMs);
        }

        if (freshRound || baselineOnly) {
            snapshots.clear();
            for (const [id, snap] of nextSnapshots) snapshots.set(id, snap);
        }
        initialized = true;
        lastBattleId = battleId;
        lastRound = round;
        lastCueKey = cueKey;
    }

    return Object.freeze({
        update,
        stop: stopAll,
        destroy() {
            stopAll();
            snapshots.clear();
            initialized = false;
            lastBattleId = '';
            lastRound = -1;
            lastCueKey = '';
        },
    });
}
