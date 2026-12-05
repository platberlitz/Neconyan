/**
 * Scene beats: short notes for what happens next. Pure functions over
 *
 *   chat_metadata.story_mode.beats = [
 *     { id, anchor, text, length, status: 'pending' | 'written' | 'archived', written }
 *   ]
 *
 * `anchor` is the message index the beat sits under, `written` the index of
 * the passage that fulfilled it. The beat text is a direction, never prose:
 * it is fed to sbstory_direction at depth 0 and no user bubble is created.
 */
import { buildDirection } from './core.js';

export const BEAT_STATUSES = Object.freeze(['pending', 'written', 'archived']);

/** Target lengths; `preset` leaves the length to the account's usual length hint. */
export const BEAT_LENGTHS = Object.freeze({
    short: { id: 'short', name: '~80w', words: 80 },
    medium: { id: 'medium', name: '~160w', words: 160 },
    long: { id: 'long', name: '~300w', words: 300 },
    preset: { id: 'preset', name: 'Preset', words: 0 },
});

export const DEFAULT_BEAT_LENGTH = 'medium';
const TEXT_MAX = 600;
let idCounter = 0;

/** Unique without the Web Crypto unique-id helper, which is missing on insecure origins. */
export function newBeatId() {
    idCounter = (idCounter + 1) % 1296;
    const stamp = Date.now().toString(36);
    const nonce = Math.floor(Math.random() * 1679616).toString(36).padStart(4, '0');
    return `beat-${stamp}${idCounter.toString(36).padStart(2, '0')}${nonce}`;
}

function cleanText(text) {
    return String(text ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, TEXT_MAX);
}

/** Drops malformed beats and keeps document order (anchor, then position). Always returns a new array. */
/** Adds text to a beat draft on its own line, keeping within the beat's length limit. */
export function mergeBeatText(current, addition) {
    const before = String(current ?? '').replace(/\r\n?/gu, '\n').trim();
    const extra = cleanText(addition);
    if (!extra || before.includes(extra)) return before.slice(0, TEXT_MAX);
    return (before ? `${before}\n${extra}` : extra).slice(0, TEXT_MAX);
}

export function normalizeBeats(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    const beats = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const text = cleanText(item.text);
        const anchor = Number.isInteger(item.anchor) && item.anchor >= 0 ? item.anchor : null;
        if (!text || anchor === null) {
            continue;
        }
        const id = typeof item.id === 'string' && item.id && !seen.has(item.id) ? item.id : newBeatId();
        seen.add(id);
        beats.push({
            id,
            anchor,
            text,
            length: Object.hasOwn(BEAT_LENGTHS, item.length) ? item.length : DEFAULT_BEAT_LENGTH,
            status: BEAT_STATUSES.includes(item.status) ? item.status : 'pending',
            written: Number.isInteger(item.written) && item.written >= 0 ? item.written : null,
        });
    }
    return beats;
}

export function addBeat(beats, { text, anchor, length = DEFAULT_BEAT_LENGTH, status = 'pending', written = null, id = null }) {
    const clean = cleanText(text);
    if (!clean || !Number.isInteger(anchor) || anchor < 0) {
        return normalizeBeats(beats);
    }
    return normalizeBeats([...normalizeBeats(beats), {
        id: typeof id === 'string' && id ? id : newBeatId(),
        anchor,
        text: clean,
        length,
        status,
        written,
    }]);
}

export function updateBeat(beats, id, patch) {
    const next = normalizeBeats(beats);
    const index = next.findIndex((beat) => beat.id === id);
    if (index < 0) {
        return next;
    }
    const merged = { ...next[index], ...patch, id };
    merged.text = cleanText(merged.text);
    return merged.text ? normalizeBeats(next.map((beat, at) => (at === index ? merged : beat))) : next.filter((beat) => beat.id !== id);
}

export function setBeatStatus(beats, id, status, { written } = {}) {
    return updateBeat(beats, id, { status, written: status === 'written' ? (written ?? null) : null });
}

export function removeBeat(beats, id) {
    return normalizeBeats(beats).filter((beat) => beat.id !== id);
}

export function getBeat(beats, id) {
    return normalizeBeats(beats).find((beat) => beat.id === id) ?? null;
}

/** The newest pending beat under a message, which a plain Continue picks up. */
export function pendingBeatAt(beats, anchor) {
    const pending = normalizeBeats(beats).filter((beat) => beat.status === 'pending' && beat.anchor === anchor);
    return pending[pending.length - 1] ?? null;
}

export function beatsAt(beats, anchor) {
    return normalizeBeats(beats).filter((beat) => beat.anchor === anchor);
}

/** Marks every pending beat under `anchor` written by the passage at `index`. */
export function markWritten(beats, { id = null, anchor = null, index }) {
    return normalizeBeats(beats).map((beat) => (
        beat.status === 'pending' && (beat.id === id || (id === null && beat.anchor === anchor))
            ? { ...beat, status: 'written', written: Number.isInteger(index) && index >= 0 ? index : null }
            : beat
    ));
}

/** Re-opens a written or archived beat so it can be run again. */
export function reopenBeat(beats, id, { anchor } = {}) {
    const next = normalizeBeats(beats);
    return next.map((beat) => (
        beat.id === id
            ? { ...beat, status: 'pending', written: null, anchor: Number.isInteger(anchor) ? anchor : beat.anchor }
            : beat
    ));
}

export function isBeatLength(value) {
    return Object.hasOwn(BEAT_LENGTHS, value);
}

/**
 * The direction a beat becomes. It rides the normal continuation prompt as a
 * one-passage direction (depth 0), with the target length spelled out.
 */
export function beatDirection(beat) {
    const text = cleanText(beat?.text);
    if (!text) {
        return '';
    }
    const length = BEAT_LENGTHS[beat.length] ?? BEAT_LENGTHS[DEFAULT_BEAT_LENGTH];
    const words = beat.status === 'pending' && length.words > 0 ? ` Write about ${length.words} words in this passage.` : '';
    return `${buildDirection(text + words)}`;
}

/** Short label for a collapsed beat pill: the opening words, one line. */
export function beatSummary(text, max = 64) {
    const clean = cleanText(text).replace(/\s+/gu, ' ');
    if (clean.length <= max) {
        return clean;
    }
    const cut = clean.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return `${cut.slice(0, space > max * 0.6 ? space : max).trimEnd()}\u2026`;
}
