/**
 * Names the bundled Agent templates used before they were renamed. Saved Agents, kits,
 * chats and settings can still hold them, so readers accept both and writers use the new one.
 */
const RENAMED_TEMPLATE_IDS = new Map([['tpl-the-ledger', 'tpl-the-tally']]);
const FORMER_TRACKER_TAGS = new Map([['TALLY', 'LEDGER']]);
const FORMER_TRACKER_KEYS = new Map([['agent_tally_data', 'agent_ledger_data']]);

/** The current id of a bundled template. Ids that were never renamed come back unchanged. */
export function currentTemplateId(id) {
    return RENAMED_TEMPLATE_IDS.get(id) ?? id;
}

/** Every tag a tracker's saved blocks may use, the current one first. */
export function trackerTagSpellings(tag) {
    const former = FORMER_TRACKER_TAGS.get(String(tag).toUpperCase());
    return former ? [String(tag), former] : [String(tag)];
}

/** The chat metadata key a tracker's value was saved under before the rename, or ''. */
export function formerTrackerKey(key) {
    return FORMER_TRACKER_KEYS.get(key) ?? '';
}
