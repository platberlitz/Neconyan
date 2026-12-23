// Where a Game Master's Voice Sheet comes from (plan 3.13), so play and the
// Campaign Builder read it one way: the sheet a campaign froze at Begin, or a
// pack's own sheet, clamped. Mecha-Kris's voice follows his Home card as Kris
// writes it, so it is always read live from his current house pack. Nothing
// on disk changes.

import { housePackFor } from './content/gm-packs.js';
import { clampVoiceSheet } from './prompts/voice.js';

export const LIVE_HOUSE_VOICES = Object.freeze(new Set(['mecha-kris']));

/**
 * The Voice Sheet a Game Master speaks with, clamped.
 * @param {{id?: string|null, kind?: string|null, voiceSheet?: object|null}} gm a frozen GM or a pack
 */
export function gmVoiceSheet({ id = null, kind = null, voiceSheet = null } = {}) {
    const live = (kind === 'bundled' || kind === 'house') && LIVE_HOUSE_VOICES.has(id) ? housePackFor(id)?.voiceSheet : null;
    return clampVoiceSheet(live ?? voiceSheet);
}
