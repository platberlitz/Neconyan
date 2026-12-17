// Neconyan: keyword-activation policy for Pawthfinder. When the user opts in,
// entries in books Pawthfinder can read no longer activate through World Info
// keyword matching; constant, sticky and decorated entries keep their native
// behaviour, and keyword activation falls back whenever the response's own
// retrieval did not succeed. The runner records the retrieval outcome per
// response via setPathfinderRetrievalState(); everything else is re-checked
// against live settings on every call. The entries a successful retrieval selected are also
// reported to the World Info scan, so natural activation spends its slots on other lore.

import { setKeywordActivationPolicy, setRetrievedEntryPolicy } from '../../../world-info-policy.js';
import { worldInfoEntryIdentityKey } from '../../../world-info-eligibility.js';
import { isPathfinderSubmoduleEnabled } from '../agent-store.js';
import { getSettings } from './tree-store.js';
import { getReadableBooks } from './pathfinder-tool-bridge.js';

let retrievalState = null;

export function setPathfinderRetrievalState(state) {
    if (!state || state.retrievalSucceeded !== true) {
        retrievalState = null;
        return;
    }
    const selectedKeys = new Set((Array.isArray(state.selectedEntries) ? state.selectedEntries : [])
        .map(entry => worldInfoEntryIdentityKey(entry?.bookName, entry?.uid)).filter(Boolean));
    retrievalState = { ...state, selectedKeys };
}

/**
 * Whether this response's own Pawthfinder retrieval already selected the entry.
 * @param {object} entry Prepared World Info entry (with `world`).
 */
export function isPathfinderRetrievedEntry(entry) {
    if (!retrievalState?.selectedKeys?.size || !isPathfinderSubmoduleEnabled()) return false;
    return retrievalState.selectedKeys.has(worldInfoEntryIdentityKey(entry?.world, entry?.uid));
}

export function shouldSuppressWorldInfoKeywords(entry) {
    if (!retrievalState) return false;
    if (!isPathfinderSubmoduleEnabled()) return false;
    const s = getSettings();
    if (s.suppressKeywordActivation !== true) return false;
    if (!(s.sidecarEnabled || s.pipelineEnabled)) return false;
    const world = entry?.world;
    return Boolean(world) && getReadableBooks().includes(world);
}

export function installPathfinderKeywordPolicy() {
    setKeywordActivationPolicy(shouldSuppressWorldInfoKeywords);
    setRetrievedEntryPolicy(isPathfinderRetrievedEntry);
}

export function uninstallPathfinderKeywordPolicy() {
    setKeywordActivationPolicy(null);
    setRetrievedEntryPolicy(null);
    retrievalState = null;
}
