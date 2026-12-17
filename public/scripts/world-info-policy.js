// Neconyan: shared slots for external policies that can veto World Info
// keyword activation per entry. Pawthfinder registers a policy when it is
// initialised and clears it on teardown; natural activation passes its own
// policy per scan. Policies compose: an entry's keywords are suppressed when
// any policy suppresses them, so one never overwrites another. With no policy
// registered, keyword activation behaves exactly as upstream. Kept
// dependency-free so the browser scan, the server scan and the extension can
// all import it without mock churn.

let keywordActivationPolicy = null;
let retrievedEntryPolicy = null;

export function setKeywordActivationPolicy(policy) {
    keywordActivationPolicy = typeof policy === 'function' ? policy : null;
}

export function getKeywordActivationPolicy() {
    return keywordActivationPolicy;
}

/**
 * Combines keyword policies into one. Missing policies are skipped.
 * @param {...(((entry: object) => boolean)|null|undefined)} policies
 * @returns {(entry: object) => boolean}
 */
export function composeKeywordActivationPolicies(...policies) {
    const active = policies.filter(policy => typeof policy === 'function');
    return entry => active.some(policy => policy(entry) === true);
}

/**
 * @param {object} entry
 * @param {((entry: object) => boolean)|null} [scanPolicy] Policy for the current scan only.
 * @returns {boolean}
 */
export function isKeywordActivationSuppressed(entry, scanPolicy = null) {
    return composeKeywordActivationPolicies(keywordActivationPolicy, scanPolicy)(entry);
}

/**
 * Pawthfinder reports which entries its retrieval already brings into this reply, so natural
 * activation spends its slots on something else instead of repeating them.
 * @param {((entry: object) => boolean)|null} policy
 */
export function setRetrievedEntryPolicy(policy) {
    retrievedEntryPolicy = typeof policy === 'function' ? policy : null;
}

/**
 * @param {object} entry
 * @returns {boolean} Whether another retrieval already brings this entry into the reply.
 */
export function isEntryRetrievedElsewhere(entry) {
    return typeof retrievedEntryPolicy === 'function' && retrievedEntryPolicy(entry) === true;
}
