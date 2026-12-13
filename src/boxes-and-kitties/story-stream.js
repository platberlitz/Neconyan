// Live story streaming parser and per-campaign cursor-based SSE hub.
// Strips thinking/reasoning tags, raw JSON, markdown fences, partial tag headers,
// and silenced/disallowed speakers before any chunk can reach the browser.

import { EventEmitter } from 'node:events';
import { EXPRESSIONS } from './prompts/narration-format.js';

const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const PARTIAL_OPEN_TAG = /<\/?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?|r(?:e(?:a(?:s(?:o(?:n(?:i(?:n(?:g)?)?)?)?)?)?)?)?|g(?:m(?:_[a-z_]*)?)?|[a-z_]{1,20})?$/i;
const REASONING_LEAD = /^\s*(?:(?:reasoning|thought|thinking|analysis|plan)\s*:|(?:okay|ok|alright|so|hmm)[,.]?\s+(?:the user|let me|i need|i should|i will|i'll|we need|first)\b)/i;
const TAG_LINE = /^\s*@([a-z][a-z-]*)\b\s*([^:\n]*?)\s*:\s?(.*)$/i;
const SAY_HEAD = /^([a-z0-9][a-z0-9 _'-]{0,47}?)(?:\s*\(\s*([a-z]+)\s*\))?$/i;
const EXPR_HEAD = /^(?:(?:pc|player)\s*)?(?:\(\s*([a-z]+)\s*\))?$/i;
const RAW_STRUCTURED_START = /^\s*(?:\{|\[|```|<[a-z_][\w-]*[\s>])/i;
const SAFE_INLINE_XML = /<\/?[a-z_][\w-]*[^>]*>/gi;

const MAX_REPLAY_EVENTS = 128;

function normaliseNewlines(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n');
}

/**
 * Strips completed and in-flight thinking/reasoning blocks and holds back any
 * incomplete trailing `<...` tag so raw XML or reasoning never leaks live.
 */
export function sanitiseStreamingPrefix(rawText) {
    let value = normaliseNewlines(rawText);
    // Remove complete thinking blocks first.
    value = value.replace(THINK_BLOCK, '');
    // Hold everything from an unclosed thinking block onward.
    value = value.replace(OPEN_THINK, '');
    // Strip stray closing thinking tags.
    value = value.replace(/<\/(?:think|thinking|reasoning)>/gi, '');
    // Hold back a trailing partial `<...` tag fragment at the end of the stream.
    const lastLt = value.lastIndexOf('<');
    if (lastLt !== -1) {
        const tail = value.slice(lastLt);
        if (!tail.includes('>') && PARTIAL_OPEN_TAG.test(tail)) {
            value = value.slice(0, lastLt);
        }
    }
    // Strip any stray complete XML-like wrapper tags (e.g. <narration>, <gm_callout>).
    value = value.replace(SAFE_INLINE_XML, '');
    // Drop leading visible reasoning paragraphs when no @tag has appeared yet.
    const lines = value.split('\n');
    while (lines.length && (REASONING_LEAD.test(lines[0]) || !lines[0].trim()) && !/^\s*@/.test(lines[0])) {
        if (!lines[0].trim()) {
            lines.shift();
            continue;
        }
        // Only drop if newline has ended the reasoning line or it is clearly a reasoning opener.
        if (lines.length > 1 || REASONING_LEAD.test(lines[0])) {
            lines.shift();
        } else {
            break;
        }
    }
    const cleaned = lines.join('\n');
    // If the visible output starts like raw JSON, a code fence, or XML, hold it all.
    if (RAW_STRUCTURED_START.test(cleaned)) return '';
    return cleaned;
}

function lookupMap(mapOrObj, key) {
    if (!mapOrObj) return undefined;
    if (mapOrObj instanceof Map) return mapOrObj.get(key);
    return Object.hasOwn(mapOrObj, key) ? mapOrObj[key] : undefined;
}

function hasMember(setOrArr, value) {
    if (!setOrArr) return false;
    if (setOrArr instanceof Set) return setOrArr.has(value);
    if (Array.isArray(setOrArr)) return setOrArr.includes(value);
    return Object.hasOwn(setOrArr, value) && Boolean(setOrArr[value]);
}

function resolveSayMeta(head, { speakers = {}, names = {}, aliases = {}, silenced = [], writeForPlayer = false } = {}) {
    const say = String(head ?? '').trim().match(SAY_HEAD);
    const named = say ? say[1].replace(/[ \t]+/g, ' ').trim().toLowerCase() : '';
    const slugged = named.replace(/\s+/g, '-');
    const aliasHit = lookupMap(aliases, named) || lookupMap(aliases, slugged);
    const speaker = aliasHit || named;
    if (!speaker) return null;
    if (speaker === 'pc' || speaker === 'player') {
        if (!writeForPlayer) return null;
        const expression = say?.[2] && EXPRESSIONS.includes(say[2].toLowerCase()) ? say[2].toLowerCase() : 'neutral';
        return { tag: 'player', speaker: 'pc', speakerName: lookupMap(names, 'pc') || lookupMap(names, 'player') || 'You', expression };
    }
    if (hasMember(silenced, speaker)) return null;
    const known = speakers instanceof Set
        ? (speakers.has(speaker) ? { alive: true } : null)
        : (lookupMap(speakers, speaker) ?? null);
    if (!known || known.alive === false) return null;
    const expression = say?.[2] && EXPRESSIONS.includes(say[2].toLowerCase()) ? say[2].toLowerCase() : 'neutral';
    return { tag: 'say', speaker, speakerName: lookupMap(names, speaker) || speaker, expression };
}

/**
 * Parses safe live beats from a sanitised cumulative prefix.
 * Returns { beats, completeCount } where beats is the list of safe visible beats
 * and completeCount is the number of beats closed by a newline.
 */
function extractLiveBeats(sanitised, opts, pieceIndex, startBeatIndex) {
    if (!sanitised) return { beats: [], completeCount: 0 };
    const rawLines = sanitised.split('\n');
    const beats = [];
    let activeBeat = null;
    let sawBlank = false;

    for (let i = 0; i < rawLines.length; i += 1) {
        const isLast = i === rawLines.length - 1;
        const line = rawLines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            if (activeBeat) {
                activeBeat.done = true;
                activeBeat = null;
            }
            sawBlank = true;
            continue;
        }
        // Hold a partial @tag header on the final line until ':' arrives so raw tags never leak.
        if (isLast && /^\s*@[a-z0-9_ ()-]*$/i.test(line) && !line.includes(':')) {
            break;
        }
        // Never leak @prop directives into live story prose beats.
        if (/^\s*@prop\b/i.test(line)) {
            if (activeBeat) {
                activeBeat.done = true;
                activeBeat = null;
            }
            continue;
        }
        const match = line.match(TAG_LINE);
        if (match) {
            if (activeBeat) {
                activeBeat.done = true;
                activeBeat = null;
            }
            sawBlank = false;
            const tag = match[1].toLowerCase();
            const head = match[2].trim();
            const body = match[3].replace(/^\s+/, '');
            if (tag === 'epitaph') {
                if (opts.epilogue) {
                    activeBeat = {
                        beatIndex: startBeatIndex + beats.length,
                        pieceIndex,
                        tag: 'epitaph',
                        speaker: '',
                        speakerName: '',
                        expression: '',
                        text: body,
                        done: !isLast,
                    };
                    beats.push(activeBeat);
                }
                continue;
            }
            if (tag === 'narrate' || tag === 'aside') {
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag,
                    speaker: '',
                    speakerName: '',
                    expression: '',
                    text: body,
                    done: !isLast,
                };
                beats.push(activeBeat);
                continue;
            }
            if (tag === 'player' || tag === 'pc') {
                if (!opts.writeForPlayer) continue;
                const exprMatch = head.match(EXPR_HEAD);
                const rawExpr = exprMatch?.[1]?.toLowerCase() ?? '';
                const expression = rawExpr && EXPRESSIONS.includes(rawExpr) ? rawExpr : 'neutral';
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: 'player',
                    speaker: 'pc',
                    speakerName: lookupMap(opts.names, 'pc') || lookupMap(opts.names, 'player') || 'You',
                    expression,
                    text: body,
                    done: !isLast,
                };
                beats.push(activeBeat);
                continue;
            }
            if (tag === 'say') {
                const meta = resolveSayMeta(head, opts);
                if (!meta) continue;
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: meta.tag,
                    speaker: meta.speaker,
                    speakerName: meta.speakerName,
                    expression: meta.expression,
                    text: body,
                    done: !isLast,
                };
                beats.push(activeBeat);
                continue;
            }
            // Unknown tag: hold/ignore rather than leaking raw markup.
            continue;
        }

        // Untagged continuation or prefill line (narrativeModule prefills '@narrate:').
        if (activeBeat && !sawBlank) {
            activeBeat.text = activeBeat.text ? `${activeBeat.text} ${trimmed}` : trimmed;
            activeBeat.done = !isLast;
        } else {
            // Avoid leaking an accidental lone '@' prefix at the end of a chunk.
            if (isLast && /^\s*@/.test(line)) break;
            activeBeat = {
                beatIndex: startBeatIndex + beats.length,
                pieceIndex,
                tag: 'narrate',
                speaker: '',
                speakerName: '',
                expression: '',
                text: trimmed,
                done: !isLast,
            };
            beats.push(activeBeat);
            sawBlank = false;
        }
    }

    // Filter out empty beats that haven't received prose text yet.
    const visible = beats.filter(beat => beat.text.length > 0);
    // Re-index cleanly from startBeatIndex.
    for (let i = 0; i < visible.length; i += 1) {
        visible[i].beatIndex = startBeatIndex + i;
    }
    return { beats: visible };
}

/**
 * Creates a streaming beat emitter for one narration or piece call.
 * Accepts cumulative text updates from provider `onStream({ text })`.
 */
export function createStoryStreamParser({
    jobId = '',
    pieceIndex = 0,
    startBeatIndex = 0,
    holdLiveProse = false,
    speakers = {},
    names = {},
    aliases = {},
    silenced = [],
    writeForPlayer = false,
    epilogue = false,
    onEvent = () => {},
} = {}) {
    let emitted = []; // [{ beatIndex, tag, speaker, speakerName, expression, text, done }]
    let lastSanitised = '';

    function emit(type, payload) {
        onEvent({ type, jobId, ...payload });
    }

    function reset(reason = 'reset') {
        if (emitted.length > 0) {
            emit('story-reset', { reason, pieceIndex });
        }
        emitted = [];
        lastSanitised = '';
    }

    function push(cumulativeText) {
        if (holdLiveProse) return;
        const sanitised = sanitiseStreamingPrefix(cumulativeText);
        if (!sanitised) return;
        // Detect provider prefix retraction/rewrite (non-monotonic cumulative update).
        if (lastSanitised && !sanitised.startsWith(lastSanitised)) {
            reset('retract');
        }
        lastSanitised = sanitised;
        const { beats } = extractLiveBeats(
            sanitised,
            { speakers, names, aliases, silenced, writeForPlayer, epilogue },
            pieceIndex,
            startBeatIndex,
        );
        // Verify existing emitted beats still match prefix; retract if speaker/tag shifted.
        for (let i = 0; i < emitted.length; i += 1) {
            const prev = emitted[i];
            const next = beats[i];
            if (!next || next.tag !== prev.tag || next.speaker !== prev.speaker || !next.text.startsWith(prev.text)) {
                reset('retract');
                break;
            }
        }
        for (let i = 0; i < beats.length; i += 1) {
            const next = beats[i];
            if (i >= emitted.length) {
                const kind = next.tag === 'narrate' ? 'narrator' : next.tag;
                emit('beat-start', {
                    beatIndex: next.beatIndex,
                    pieceIndex: next.pieceIndex,
                    tag: next.tag,
                    kind,
                    speaker: next.speaker,
                    speakerName: next.speakerName,
                    expression: next.expression,
                });
                emit('story-chunk', {
                    beatIndex: next.beatIndex,
                    pieceIndex: next.pieceIndex,
                    delta: next.text,
                    text: next.text,
                });
                emitted.push({ ...next, done: false });
                if (next.done) {
                    emitted[i].done = true;
                    emit('beat-end', {
                        beatIndex: next.beatIndex,
                        pieceIndex: next.pieceIndex,
                        tag: next.tag,
                        kind,
                        speaker: next.speaker,
                        speakerName: next.speakerName,
                        expression: next.expression,
                        text: next.text,
                    });
                }
            } else {
                const prev = emitted[i];
                if (next.text.length > prev.text.length) {
                    const delta = next.text.slice(prev.text.length);
                    prev.text = next.text;
                    emit('story-chunk', {
                        beatIndex: prev.beatIndex,
                        pieceIndex: prev.pieceIndex,
                        delta,
                        text: delta,
                    });
                }
                if (next.done && !prev.done) {
                    prev.done = true;
                    emit('beat-end', {
                        beatIndex: prev.beatIndex,
                        pieceIndex: prev.pieceIndex,
                        tag: prev.tag,
                        kind: prev.tag === 'narrate' ? 'narrator' : prev.tag,
                        speaker: prev.speaker,
                        speakerName: prev.speakerName,
                        expression: prev.expression,
                        text: prev.text,
                    });
                }
            }
        }
    }

    function flush() {
        if (holdLiveProse) return;
        for (const beat of emitted) {
            if (!beat.done) {
                beat.done = true;
                emit('beat-end', {
                    beatIndex: beat.beatIndex,
                    pieceIndex: beat.pieceIndex,
                    tag: beat.tag,
                    speaker: beat.speaker,
                    speakerName: beat.speakerName,
                    expression: beat.expression,
                    text: beat.text,
                });
            }
        }
    }

    /**
     * Emits verified/edited final lines cleanly. If provisional beats were already
     * emitted and differ from the final lines, emits `story-reset` first so the
     * client swaps cleanly without duplicate text.
     */
    function emitFinalBeats(lines, { names: nameMap = names, replace = true } = {}) {
        const list = Array.isArray(lines) ? lines.filter(line => String(line?.text ?? '').trim()) : [];
        if (replace && emitted.length > 0) {
            const matches = emitted.length === list.length && emitted.every((beat, idx) => {
                const line = list[idx];
                return beat.tag === line.tag
                    && (beat.speaker || '') === (line.speaker || '')
                    && beat.text.trim() === String(line.text ?? '').trim();
            });
            if (matches) {
                flush();
                return;
            }
            reset('verified');
        }
        let cursor = startBeatIndex;
        for (const line of list) {
            const text = String(line.text ?? '').trim();
            if (!text) continue;
            const speaker = line.speaker || '';
            const speakerName = speaker
                ? (speaker === 'pc'
                    ? (lookupMap(nameMap, 'pc') || lookupMap(nameMap, 'player') || 'You')
                    : (lookupMap(nameMap, speaker) || speaker))
                : '';
            const tag = line.tag || 'narrate';
            const meta = {
                beatIndex: cursor,
                pieceIndex,
                tag,
                kind: tag === 'narrate' ? 'narrator' : tag,
                speaker,
                speakerName,
                expression: line.expression || '',
            };
            emit('beat-start', meta);
            emit('story-chunk', { beatIndex: cursor, pieceIndex, delta: text, text });
            emit('beat-end', { ...meta, text });
            emitted.push({ ...meta, text, done: true });
            cursor += 1;
        }
    }

    return Object.freeze({
        push,
        flush,
        reset,
        emitFinalBeats,
        emittedCount: () => emitted.length,
        nextBeatIndex: () => startBeatIndex + emitted.length,
    });
}

function cloneBeat(beat) {
    return {
        beatIndex: beat.beatIndex,
        pieceIndex: beat.pieceIndex ?? 0,
        tag: beat.tag,
        speaker: beat.speaker || '',
        speakerName: beat.speakerName || '',
        expression: beat.expression || '',
        text: beat.text || '',
        done: Boolean(beat.done),
    };
}

/**
 * Per-campaign cursor-based SSE event hub with bounded replay ring and
 * active story snapshot hydration for late-joining/reconnecting clients.
 */
export function createCampaignStreamHub({ maxReplay = MAX_REPLAY_EVENTS } = {}) {
    const bus = new EventEmitter();
    bus.setMaxListeners(0);
    const channels = new Map();

    function keyFor(accountRoot, id) {
        return `${accountRoot}::${id}`;
    }

    function ensureChannel(accountRoot, id) {
        const key = keyFor(accountRoot, id);
        let channel = channels.get(key);
        if (!channel) {
            channel = { cursor: 0, ring: [], story: null };
            channels.set(key, channel);
        }
        return { key, channel };
    }

    function applyToSnapshot(channel, type, payload) {
        if (type === 'story-start') {
            channel.story = {
                jobId: payload?.jobId || '',
                seq: Number(payload?.seq ?? 0),
                kind: payload?.kind || 'turn',
                mode: payload?.mode === 'live' || payload?.provisional ? 'live' : 'checked',
                provisional: Boolean(payload?.provisional),
                holdingForReview: Boolean(payload?.holdingForReview ?? payload?.holdLiveProse),
                pieceCount: Number(payload?.pieceCount ?? 1),
                rulingSummary: String(payload?.rulingSummary || ''),
                active: true,
                beats: [],
                progress: null,
            };
            return;
        }
        if (type === 'progress') {
            if (channel.story) {
                channel.story.progress = payload?.progress ? { ...payload.progress } : null;
            }
            return;
        }
        if (type === 'beat-start' && channel.story) {
            const idx = channel.story.beats.findIndex(b => b.beatIndex === payload.beatIndex);
            const entry = {
                beatIndex: payload.beatIndex,
                pieceIndex: payload.pieceIndex ?? 0,
                tag: payload.tag || 'narrate',
                kind: payload.kind || (payload.tag === 'narrate' || !payload.tag ? 'narrator' : payload.tag),
                speaker: payload.speaker || '',
                speakerName: payload.speakerName || '',
                expression: payload.expression || '',
                text: '',
                done: false,
            };
            if (idx >= 0) channel.story.beats[idx] = entry;
            else channel.story.beats.push(entry);
            return;
        }
        if (type === 'story-chunk' && channel.story) {
            const beat = channel.story.beats.find(b => b.beatIndex === payload.beatIndex);
            if (beat) beat.text += String(payload.delta ?? payload.text ?? '');
            return;
        }
        if (type === 'beat-end' && channel.story) {
            const beat = channel.story.beats.find(b => b.beatIndex === payload.beatIndex);
            if (beat) {
                beat.done = true;
                if (typeof payload.text === 'string' && payload.text.length >= beat.text.length) {
                    beat.text = payload.text;
                }
            }
            return;
        }
        if (type === 'story-reset' && channel.story) {
            channel.story.beats = [];
            return;
        }
        if (type === 'state') {
            const phase = payload?.view?.state?.phase;
            const status = payload?.view?.state?.status;
            const waiting = status === 'ending'
                || phase === 'narrating'
                || phase === 'rerolling'
                || Boolean(payload?.view?.storyteller?.openingPending);
            if (!waiting) {
                channel.story = null;
            }
            return;
        }
        if (type === 'sealed' || type === 'removed') {
            channel.story = null;
        }
    }

    function publish(accountRoot, id, payload) {
        const { key, channel } = ensureChannel(accountRoot, id);
        const type = payload?.type || 'state';
        channel.cursor += 1;
        const data = { ...payload, type };
        const frame = {
            id: channel.cursor,
            cursor: channel.cursor,
            event: type,
            type,
            data,
        };
        applyToSnapshot(channel, type, data);
        channel.ring.push(frame);
        if (channel.ring.length > maxReplay) {
            channel.ring.splice(0, channel.ring.length - maxReplay);
        }
        bus.emit(key, frame);
        return frame;
    }

    function subscribe(accountRoot, id, listener) {
        const key = keyFor(accountRoot, id);
        bus.on(key, listener);
        return () => bus.off(key, listener);
    }

    function getSnapshot(accountRoot, id) {
        const channel = channels.get(keyFor(accountRoot, id));
        if (!channel) return { cursor: 0, liveStory: null, story: null };
        const liveStory = channel.story
            ? { ...channel.story, beats: channel.story.beats.map(cloneBeat) }
            : null;
        return {
            cursor: channel.cursor,
            liveStory,
            story: liveStory,
        };
    }

    function replaySince(accountRoot, id, afterCursor) {
        const after = Number(afterCursor);
        const channel = channels.get(keyFor(accountRoot, id));
        if (!channel || !Number.isInteger(after) || after <= 0 || after > channel.cursor) {
            return { ok: false, missed: true, truncated: true, cursor: channel?.cursor ?? 0, frames: [], events: [] };
        }
        if (after === channel.cursor) {
            return { ok: true, missed: false, truncated: false, cursor: channel.cursor, frames: [], events: [] };
        }
        const oldest = channel.ring.length ? channel.ring[0].cursor : channel.cursor + 1;
        if (after < oldest - 1) {
            return { ok: false, missed: true, truncated: true, cursor: channel.cursor, frames: [], events: [] };
        }
        const frames = channel.ring.filter(frame => frame.cursor > after);
        return {
            ok: true,
            missed: false,
            truncated: false,
            cursor: channel.cursor,
            frames,
            events: frames,
        };
    }

    function clearCampaign(accountRoot, id) {
        channels.delete(keyFor(accountRoot, id));
    }

    return Object.freeze({ publish, subscribe, getSnapshot, replaySince, clearCampaign });
}
