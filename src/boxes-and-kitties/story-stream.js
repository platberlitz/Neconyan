// Live story streaming parser and per-campaign cursor-based SSE hub.
// Strips thinking/reasoning tags, raw JSON, markdown fences, partial tag headers,
// and silenced/disallowed speakers before any chunk can reach the browser.

import { EventEmitter } from 'node:events';
import { newSpeakerOf, normaliseExpression, resolveSpeaker } from './prompts/narration-format.js';
import { parseStagePropLine } from './stage-prop-html.js';
import { DESIGN_LINE_RE, parsePropDesignLine } from './prop-design.js';

const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const OPEN_THINK = /<(?:think|thinking|reasoning)>[\s\S]*$/i;
const PARTIAL_OPEN_TAG = /<\/?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?|r(?:e(?:a(?:s(?:o(?:n(?:i(?:n(?:g)?)?)?)?)?)?)?)?|g(?:m(?:_[a-z_]*)?)?|[a-z_]{1,20})?$/i;
const REASONING_LEAD = /^\s*(?:(?:reasoning|thought|thinking|analysis|plan)\s*:|(?:okay|ok|alright|so|hmm)[,.]?\s+(?:the user|let me|i need|i should|i will|i'll|we need|first)\b)/i;
const TAG_LINE = /^\s*@([a-z][a-z-]*)\b\s*([^:\n]*?)\s*:\s?(.*)$/i;
const SAY_HEAD = /^([a-z0-9][a-z0-9 ._'-]{0,47}?)(?:\s*\(\s*([a-z][a-z -]{0,28})\s*\))?$/i;
const REVERSED_HEAD = /^\(\s*([a-z][a-z -]{0,28})\s*\)\s+([a-z0-9][a-z0-9 ._'-]{0,47}?)$/i;
const EXPR_HEAD = /^(?:(?:pc|player)\s*)?(?:\(\s*([a-z][a-z -]{0,28})\s*\))?$/i;
const EXPR_ONLY_HEAD = /^\(\s*([a-z][a-z -]{0,28})\s*\)$/i;
const RAW_STRUCTURED_START = /^\s*(?:\{|\[|```|<[a-z_][\w-]*[\s>])/i;
const SAFE_INLINE_XML = /<\/?[a-z_][\w-]*[^>]*>/gi;

const MAX_REPLAY_EVENTS = 128;
const DEFAULT_DELTA_COALESCE_MS = 75;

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

function mapToPlainObject(mapOrObj) {
    if (!mapOrObj) return {};
    if (Array.isArray(mapOrObj)) {
        const out = {};
        for (const key of mapOrObj) out[key] = { alive: true };
        return out;
    }
    if (mapOrObj instanceof Set) {
        const out = {};
        for (const key of mapOrObj) out[key] = { alive: true };
        return out;
    }
    if (mapOrObj instanceof Map) {
        const out = {};
        for (const [k, v] of mapOrObj.entries()) out[k] = v;
        return out;
    }
    return mapOrObj;
}

function parseLiveHead(head) {
    const trimmed = String(head ?? '').replace(/[ \t]+/g, ' ').trim();
    if (!trimmed) return { rawSpeaker: '', rawExpr: '' };
    const reversed = trimmed.match(REVERSED_HEAD);
    if (reversed) return { rawSpeaker: reversed[2].trim(), rawExpr: reversed[1].trim() };
    const exprOnly = trimmed.match(EXPR_ONLY_HEAD);
    if (exprOnly) return { rawSpeaker: '', rawExpr: exprOnly[1].trim() };
    const standard = trimmed.match(SAY_HEAD);
    if (standard) return { rawSpeaker: standard[1].trim(), rawExpr: (standard[2] ?? '').trim() };
    return { rawSpeaker: trimmed, rawExpr: '' };
}

function resolveExpression(rawExpr, fallback = 'neutral') {
    return normaliseExpression(rawExpr, fallback);
}

function resolveLiveSpeakerMeta(head, tag, { speakers = {}, names = {}, aliases = {}, silenced = [], writeForPlayer = false, newSpeakers = false } = {}) {
    const { rawSpeaker, rawExpr } = parseLiveHead(head);
    const expression = resolveExpression(rawExpr);
    if (tag === 'aside' && !rawSpeaker) {
        const gmExpr = rawExpr ? resolveExpression(rawExpr, '') : '';
        return { tag: 'aside', speaker: '', speakerName: '', expression: gmExpr };
    }
    const speakersObj = mapToPlainObject(speakers);
    const namesObj = mapToPlainObject(names);
    const aliasesObj = mapToPlainObject(aliases);
    const speaker = resolveSpeaker(rawSpeaker, {
        speakers: speakersObj,
        aliases: aliasesObj,
        names: namesObj,
    });
    if (!speaker) {
        if (tag === 'aside') {
            return { tag: 'narrate', speaker: '', speakerName: '', expression: '' };
        }
        return null;
    }
    if (tag === 'aside' && (speaker === 'gm' || speaker === 'narrator') && !lookupMap(speakersObj, speaker)) {
        const gmExpr = rawExpr ? resolveExpression(rawExpr, '') : '';
        return { tag: 'aside', speaker: '', speakerName: '', expression: gmExpr };
    }
    if (speaker === 'pc' || speaker === 'player') {
        if (!writeForPlayer) return null;
        return {
            tag: tag === 'aside' ? 'aside' : 'player',
            speaker: 'pc',
            speakerName: lookupMap(names, 'pc') || lookupMap(names, 'player') || 'You',
            expression,
        };
    }
    if (hasMember(silenced, speaker)) return null;
    const known = lookupMap(speakersObj, speaker) ?? null;
    const newcomer = !known && newSpeakers && tag !== 'aside' ? newSpeakerOf(rawSpeaker) : null;
    if (newcomer) return { tag: 'say', speaker: newcomer.id, speakerName: newcomer.name, expression };
    if (!known) {
        if (tag === 'aside') {
            return { tag: 'narrate', speaker: '', speakerName: '', expression: '' };
        }
        return null;
    }
    if (known.alive === false) return null;
    return {
        tag: tag === 'aside' ? 'aside' : 'say',
        speaker,
        speakerName: lookupMap(names, speaker) || known?.name || speaker,
        expression,
    };
}

/**
 * Parses safe live beats from a sanitised cumulative prefix.
 * Returns { beats, prop } where beats includes an in-flight beat as soon as its
 * tag header completes (before the first body character arrives).
 */
function extractLiveBeats(sanitised, opts, pieceIndex, startBeatIndex, { flushFinal = false } = {}) {
    if (!sanitised) return { beats: [], prop: null };
    const rawLines = sanitised.split('\n');
    const beats = [];
    let activeBeat = null;
    let sawBlank = false;
    let prop = null;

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
        // Hold any incomplete @tag header on the final line until ':' arrives so raw tags never leak.
        if (isLast && !flushFinal && /^\s*@[^:\n]*$/.test(line)) {
            break;
        }
        // Never leak @prop directives into live story prose beats; emit valid @prop once the line settles.
        if (/^\s*@prop\b/i.test(line)) {
            if (activeBeat) {
                activeBeat.done = true;
                activeBeat = null;
            }
            if (!isLast || flushFinal) {
                const parsedProp = parseStagePropLine(line);
                if (parsedProp.ok && parsedProp.prop) {
                    prop = parsedProp.prop;
                }
            }
            continue;
        }
        if (DESIGN_LINE_RE.test(line)) {
            if (activeBeat) {
                activeBeat.done = true;
                activeBeat = null;
            }
            if (prop && (!isLast || flushFinal)) {
                const parsedDesign = parsePropDesignLine(line, prop.blocks.length);
                if (parsedDesign.ok) prop = { ...prop, design: parsedDesign.design };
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
                        done: !isLast || flushFinal,
                    };
                    beats.push(activeBeat);
                }
                continue;
            }
            if (tag === 'narrate') {
                const exprMatch = head ? head.match(EXPR_ONLY_HEAD) : null;
                const narrateExpr = exprMatch?.[1] ? resolveExpression(exprMatch[1], '') : '';
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: 'narrate',
                    speaker: '',
                    speakerName: '',
                    expression: narrateExpr,
                    text: body,
                    done: !isLast || flushFinal,
                };
                beats.push(activeBeat);
                continue;
            }
            if (tag === 'aside') {
                const meta = resolveLiveSpeakerMeta(head, 'aside', opts);
                if (!meta) continue;
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: meta.tag,
                    speaker: meta.speaker,
                    speakerName: meta.speakerName,
                    expression: meta.expression,
                    text: body,
                    done: !isLast || flushFinal,
                };
                beats.push(activeBeat);
                continue;
            }
            if (tag === 'player' || tag === 'pc') {
                if (!opts.writeForPlayer) continue;
                const exprMatch = head.match(EXPR_HEAD);
                const expression = resolveExpression(exprMatch?.[1] ?? '');
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: 'player',
                    speaker: 'pc',
                    speakerName: lookupMap(opts.names, 'pc') || lookupMap(opts.names, 'player') || 'You',
                    expression,
                    text: body,
                    done: !isLast || flushFinal,
                };
                beats.push(activeBeat);
                continue;
            }
            if (tag === 'say') {
                const meta = resolveLiveSpeakerMeta(head, 'say', opts);
                if (!meta) continue;
                activeBeat = {
                    beatIndex: startBeatIndex + beats.length,
                    pieceIndex,
                    tag: meta.tag,
                    speaker: meta.speaker,
                    speakerName: meta.speakerName,
                    expression: meta.expression,
                    text: body,
                    done: !isLast || flushFinal,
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
            activeBeat.done = !isLast || flushFinal;
        } else {
            // Avoid leaking an accidental lone '@' prefix at the end of a chunk.
            if (isLast && !flushFinal && /^\s*@/.test(line)) break;
            activeBeat = {
                beatIndex: startBeatIndex + beats.length,
                pieceIndex,
                tag: 'narrate',
                speaker: '',
                speakerName: '',
                expression: '',
                text: trimmed,
                done: !isLast || flushFinal,
            };
            beats.push(activeBeat);
            sawBlank = false;
        }
    }

    // Keep beats that have prose OR are actively in-flight (header completed, awaiting body).
    const visible = beats.filter(beat => beat.text.length > 0 || !beat.done);
    for (let i = 0; i < visible.length; i += 1) {
        visible[i].beatIndex = startBeatIndex + i;
    }
    return { beats: visible, prop };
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
    deltaIntervalMs = DEFAULT_DELTA_COALESCE_MS,
    speakers = {},
    names = {},
    aliases = {},
    silenced = [],
    writeForPlayer = false,
    newSpeakers = false,
    epilogue = false,
    onEvent = () => {},
} = {}) {
    let emitted = []; // [{ beatIndex, pieceIndex, tag, kind, speaker, speakerName, expression, text, done }]
    let lastSanitised = '';
    let emittedPropKey = '';
    let pendingDelta = null;
    let deltaTimer = null;
    let lastDeltaEmitAt = 0;

    function emit(type, payload) {
        onEvent({ type, jobId, ...payload });
    }

    function clearDeltaTimer() {
        if (deltaTimer) {
            clearTimeout(deltaTimer);
            deltaTimer = null;
        }
    }

    function flushPendingDelta() {
        clearDeltaTimer();
        if (!pendingDelta || !pendingDelta.delta) {
            pendingDelta = null;
            return;
        }
        const { beatIndex, pieceIndex: pIdx, delta, fullText } = pendingDelta;
        pendingDelta = null;
        lastDeltaEmitAt = Date.now();
        emit('story-chunk', {
            beatIndex,
            pieceIndex: pIdx,
            delta,
            text: delta,
            fullText,
        });
    }

    function queueDelta(beat, delta, { immediate = false } = {}) {
        if (!delta) return;
        if (pendingDelta && pendingDelta.beatIndex !== beat.beatIndex) {
            flushPendingDelta();
        }
        if (pendingDelta) {
            pendingDelta.delta += delta;
            pendingDelta.fullText = beat.text;
        } else {
            pendingDelta = {
                beatIndex: beat.beatIndex,
                pieceIndex: beat.pieceIndex,
                delta,
                fullText: beat.text,
            };
        }
        const now = Date.now();
        const elapsed = lastDeltaEmitAt ? now - lastDeltaEmitAt : deltaIntervalMs;
        if (immediate || deltaIntervalMs <= 0 || elapsed >= deltaIntervalMs) {
            flushPendingDelta();
            return;
        }
        if (!deltaTimer) {
            deltaTimer = setTimeout(() => {
                deltaTimer = null;
                flushPendingDelta();
            }, Math.max(1, deltaIntervalMs - elapsed));
            deltaTimer.unref?.();
        }
    }

    function emitProp(prop) {
        if (!prop || typeof prop !== 'object') return;
        const key = JSON.stringify(prop);
        if (key === emittedPropKey) return;
        emittedPropKey = key;
        emit('story-prop', { pieceIndex, prop });
    }

    function reset(reason = 'reset') {
        clearDeltaTimer();
        pendingDelta = null;
        emittedPropKey = '';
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
        const { beats, prop } = extractLiveBeats(
            sanitised,
            { speakers, names, aliases, silenced, writeForPlayer, newSpeakers, epilogue },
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
                flushPendingDelta();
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
                emitted.push({ ...next, kind, done: false });
                if (next.text.length > 0) {
                    queueDelta(emitted[i], next.text, { immediate: true });
                }
                if (next.done) {
                    flushPendingDelta();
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
                    const isFirstText = prev.text.length === 0;
                    const delta = next.text.slice(prev.text.length);
                    prev.text = next.text;
                    queueDelta(prev, delta, { immediate: isFirstText || next.done });
                }
                if (next.done && !prev.done) {
                    flushPendingDelta();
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
        if (prop) emitProp(prop);
    }

    function flush() {
        if (holdLiveProse) return;
        if (lastSanitised) {
            const { prop } = extractLiveBeats(
                lastSanitised,
                { speakers, names, aliases, silenced, writeForPlayer, newSpeakers, epilogue },
                pieceIndex,
                startBeatIndex,
                { flushFinal: true },
            );
            if (prop) emitProp(prop);
        }
        flushPendingDelta();
        for (const beat of emitted) {
            if (!beat.done) {
                beat.done = true;
                emit('beat-end', {
                    beatIndex: beat.beatIndex,
                    pieceIndex: beat.pieceIndex,
                    tag: beat.tag,
                    kind: beat.tag === 'narrate' ? 'narrator' : beat.tag,
                    speaker: beat.speaker,
                    speakerName: beat.speakerName,
                    expression: beat.expression,
                    text: beat.text,
                });
            }
        }
    }

    function adopt(extraBeats = [], extraProp = null) {
        flushPendingDelta();
        if (Array.isArray(extraBeats)) {
            const seen = new Set(emitted.map(b => b.beatIndex));
            for (const raw of extraBeats) {
                if (!raw || seen.has(raw.beatIndex)) continue;
                seen.add(raw.beatIndex);
                emitted.push(cloneBeat(raw));
            }
            emitted.sort((a, b) => a.beatIndex - b.beatIndex);
        }
        if (extraProp && !emittedPropKey) {
            emittedPropKey = JSON.stringify(extraProp);
        }
    }

    /**
     * Emits verified/edited final lines cleanly. When provisional beats were already
     * streamed and differ after Proofreader, Dialogue Humaniser, Trope Guard, or J3
     * repair, emits surgical `beat-replace` events instead of a full `story-reset`
     * so live bubbles update in place without losing reading position.
     */
    function emitFinalBeats(lines, { names: nameMap = names, replace = true, prop = null } = {}) {
        flushPendingDelta();
        const rawList = Array.isArray(lines) ? lines.filter(line => String(line?.text ?? '').trim()) : [];
        const finalList = rawList.map((line, idx) => {
            const text = String(line.text ?? '').trim();
            const speaker = line.speaker || '';
            const speakerName = speaker
                ? (speaker === 'pc'
                    ? (lookupMap(nameMap, 'pc') || lookupMap(nameMap, 'player') || 'You')
                    : (lookupMap(nameMap, speaker) || speaker))
                : '';
            const tag = line.tag || 'narrate';
            return {
                beatIndex: startBeatIndex + idx,
                pieceIndex,
                tag,
                kind: tag === 'narrate' ? 'narrator' : tag,
                speaker,
                speakerName,
                expression: line.expression || '',
                text,
            };
        });

        if (replace && emitted.length > 0) {
            if (finalList.length === 0) {
                reset('verified');
                if (prop) emitProp(prop);
                return;
            }
            const matches = emitted.length === finalList.length && emitted.every((beat, idx) => {
                const fin = finalList[idx];
                return beat.tag === fin.tag
                    && (beat.speaker || '') === (fin.speaker || '')
                    && (beat.expression || '') === (fin.expression || '')
                    && beat.text.trim() === fin.text;
            });
            if (matches) {
                flush();
                if (prop) emitProp(prop);
                return;
            }
            const sharedCount = Math.min(emitted.length, finalList.length);
            for (let i = 0; i < sharedCount; i += 1) {
                const prev = emitted[i];
                const fin = finalList[i];
                const changed = prev.tag !== fin.tag
                    || (prev.speaker || '') !== (fin.speaker || '')
                    || (prev.expression || '') !== (fin.expression || '')
                    || prev.text.trim() !== fin.text;
                if (changed) {
                    const nextBeat = { ...fin, pieceIndex: prev.pieceIndex ?? pieceIndex, done: true };
                    emitted[i] = nextBeat;
                    emit('beat-replace', {
                        ...nextBeat,
                        fullText: nextBeat.text,
                        totalBeats: finalList.length,
                    });
                } else if (!prev.done) {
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
            if (finalList.length > emitted.length) {
                for (let i = emitted.length; i < finalList.length; i += 1) {
                    const fin = finalList[i];
                    emit('beat-start', {
                        beatIndex: fin.beatIndex,
                        pieceIndex: fin.pieceIndex,
                        tag: fin.tag,
                        kind: fin.kind,
                        speaker: fin.speaker,
                        speakerName: fin.speakerName,
                        expression: fin.expression,
                    });
                    emit('story-chunk', {
                        beatIndex: fin.beatIndex,
                        pieceIndex: fin.pieceIndex,
                        delta: fin.text,
                        text: fin.text,
                        fullText: fin.text,
                    });
                    emit('beat-end', { ...fin });
                    emitted.push({ ...fin, done: true });
                }
            } else if (finalList.length < emitted.length) {
                for (let i = emitted.length - 1; i >= finalList.length; i -= 1) {
                    const dropped = emitted[i];
                    emit('beat-replace', {
                        beatIndex: dropped.beatIndex,
                        pieceIndex: dropped.pieceIndex ?? pieceIndex,
                        removed: true,
                        totalBeats: finalList.length,
                    });
                }
                emitted.length = finalList.length;
            }
            if (prop) emitProp(prop);
            return;
        }

        for (const fin of finalList) {
            emit('beat-start', {
                beatIndex: fin.beatIndex,
                pieceIndex: fin.pieceIndex,
                tag: fin.tag,
                kind: fin.kind,
                speaker: fin.speaker,
                speakerName: fin.speakerName,
                expression: fin.expression,
            });
            emit('story-chunk', {
                beatIndex: fin.beatIndex,
                pieceIndex: fin.pieceIndex,
                delta: fin.text,
                text: fin.text,
                fullText: fin.text,
            });
            emit('beat-end', { ...fin });
            emitted.push({ ...fin, done: true });
        }
        if (prop) emitProp(prop);
    }

    return Object.freeze({
        push,
        flush,
        reset,
        adopt,
        emitProp,
        emitFinalBeats,
        getEmitted: () => emitted.map(cloneBeat),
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
                prop: null,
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
        if ((type === 'story-chunk' || type === 'beat-delta') && channel.story) {
            const beat = channel.story.beats.find(b => b.beatIndex === payload.beatIndex);
            if (beat) {
                if (typeof payload.fullText === 'string') {
                    beat.text = payload.fullText;
                } else {
                    beat.text += String(payload.delta ?? payload.text ?? '');
                }
            }
            return;
        }
        if (type === 'beat-replace' && channel.story) {
            const idx = channel.story.beats.findIndex(b => b.beatIndex === payload.beatIndex);
            if (payload.removed) {
                if (idx >= 0) channel.story.beats.splice(idx, 1);
                if (Number.isInteger(payload.totalBeats) && payload.totalBeats >= 0) {
                    channel.story.beats = channel.story.beats.slice(0, payload.totalBeats);
                }
                return;
            }
            const nextText = typeof payload.fullText === 'string'
                ? payload.fullText
                : String(payload.text ?? '');
            const entry = {
                beatIndex: payload.beatIndex,
                pieceIndex: payload.pieceIndex ?? 0,
                tag: payload.tag || 'narrate',
                kind: payload.kind || (payload.tag === 'narrate' || !payload.tag ? 'narrator' : payload.tag),
                speaker: payload.speaker || '',
                speakerName: payload.speakerName || '',
                expression: payload.expression || '',
                text: nextText,
                done: true,
            };
            if (idx >= 0) channel.story.beats[idx] = entry;
            else channel.story.beats.push(entry);
            if (Number.isInteger(payload.totalBeats) && payload.totalBeats >= 0 && channel.story.beats.length > payload.totalBeats) {
                channel.story.beats = channel.story.beats.slice(0, payload.totalBeats);
            }
            return;
        }
        if (type === 'story-prop' && channel.story) {
            channel.story.prop = payload?.prop ?? null;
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
            channel.story.prop = null;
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
            // A state frame supersedes the story frames before it: the caller
            // sends the current state and live snapshot instead of replaying.
            boundary: frames.some(frame => frame.event === 'state'),
            cursor: channel.cursor,
            frames,
            events: frames,
        };
    }

    function clearCampaign(accountRoot, id) {
        channels.delete(keyFor(accountRoot, id));
    }

    // Drops the live story but keeps the cursor and replay, so open streams
    // still receive the frames that follow (a removal, or play resuming).
    function clearStory(accountRoot, id) {
        const channel = channels.get(keyFor(accountRoot, id));
        if (channel) channel.story = null;
    }

    function size() {
        return channels.size;
    }

    return Object.freeze({ publish, subscribe, getSnapshot, replaySince, clearCampaign, clearStory, size });
}
