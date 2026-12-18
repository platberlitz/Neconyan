import fs from 'node:fs';

import { CHAIN_DOMAIN } from '../rules/constants.js';
import { canonicalJson, sha256Hex } from '../rules/canonical.js';
import { crashPoint, SimulatedCrash } from './crash-points.js';
import { EVENT_SCHEMA, isEventType } from './event-types.js';
import { StoreError } from './paths.js';

export function genesisHash(campaignId) {
    return sha256Hex(`${CHAIN_DOMAIN}|${campaignId}`);
}

export function eventHash(prev, { seq, turn, type, at, data }) {
    return sha256Hex(`${prev}\n${canonicalJson({ seq, turn, type, at, data })}`);
}

/**
 * Builds the chained lines for one batch. Every event in a batch carries the
 * revision the batch moves the campaign to; the batch closes with a
 * `batch.end` marker so a torn tail can be told apart from a whole batch.
 */
export function buildBatch({ head, events, at = new Date().toISOString() }) {
    if (!Array.isArray(events) || events.length === 0) {
        throw new StoreError(500, 'empty_batch', 'A batch needs at least one event.');
    }
    const seq = head.seq + 1;
    let prev = head.hash;
    const records = [];
    const all = [...events, { type: 'batch.end', turn: events[events.length - 1].turn, data: { count: events.length } }];
    for (const event of all) {
        if (!isEventType(event.type)) {
            throw new StoreError(500, 'unknown_event', `Unknown event type ${event.type}.`);
        }
        const body = {
            seq,
            turn: Number.isInteger(event.turn) ? event.turn : 0,
            type: event.type,
            at,
            data: event.data ?? {},
        };
        const hash = eventHash(prev, body);
        records.push({ schema: EVENT_SCHEMA, ...body, prev, hash });
        prev = hash;
    }
    return { seq, hash: prev, records };
}

export function appendBatch(file, batch) {
    const bytes = Buffer.from(batch.records.map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8');
    crashPoint('append:before');
    const fd = fs.openSync(file, 'a', 0o644);
    let start = null;
    try {
        start = fs.fstatSync(fd).size;
        if (crashPoint.isArmed('append:torn')) {
            const cut = Math.max(1, Math.floor(bytes.length / 2));
            fs.writeSync(fd, bytes.subarray(0, cut));
            fs.fsyncSync(fd);
            crashPoint('append:torn');
        }
        writeAll(fd, bytes);
        fs.fsyncSync(fd);
    } catch (error) {
        if (start !== null && !(error instanceof SimulatedCrash)) {
            try {
                fs.ftruncateSync(fd, start);
                fs.fsyncSync(fd);
            } catch {
                // The torn tail stays behind the last batch.end and is dropped on the next read.
            }
        }
        throw error;
    } finally {
        fs.closeSync(fd);
    }
    crashPoint('append:after');
    return batch;
}

function writeAll(fd, bytes) {
    let offset = 0;
    while (offset < bytes.length) {
        const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
        if (!Number.isInteger(written) || written <= 0) {
            throw new StoreError(500, 'short_write', 'The campaign could not be saved completely.');
        }
        offset += written;
    }
}

/**
 * Reads and verifies the whole log. Lines after the last complete batch are
 * a torn write and are reported, never applied. A hash that does not match
 * inside the complete part is tampering.
 */
export function readLog(file, campaignId, { tolerateTamper = false } = {}) {
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error?.code !== 'ENOENT') {
            throw error;
        }
    }
    const result = {
        events: [],
        head: { seq: 0, hash: genesisHash(campaignId) },
        eventCount: 0,
        committedBytes: 0,
        tornBytes: 0,
        tampered: null,
    };
    let offset = 0;
    let prev = result.head.hash;
    let pending = [];
    let pendingSeq = null;
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const isLast = index === lines.length - 1;
        const lineBytes = Buffer.byteLength(line) + (isLast ? 0 : 1);
        if (!line) {
            offset += lineBytes;
            continue;
        }
        let record;
        try {
            record = JSON.parse(line);
        } catch {
            record = null;
        }
        const complete = !isLast;
        const problem = describeProblem(record, prev, pendingSeq, result.head.seq);
        if (problem) {
            if (!complete || !lines.slice(index).some(rest => rest.includes('"batch.end"'))) {
                break;
            }
            result.tampered = { at: offset, line: index + 1, problem };
            if (!tolerateTamper) {
                throw new StoreError(500, 'chain_broken', 'This campaign has been altered outside Neconyan.', { tampered: result.tampered });
            }
            break;
        }
        pending.push(record);
        pendingSeq = record.seq;
        prev = record.hash;
        offset += lineBytes;
        if (record.type === 'batch.end' && complete) {
            if (record.data?.count !== pending.length - 1) {
                result.tampered = { at: offset, line: index + 1, problem: 'batch_count' };
                if (!tolerateTamper) {
                    throw new StoreError(500, 'chain_broken', 'This campaign has been altered outside Neconyan.', { tampered: result.tampered });
                }
                break;
            }
            result.events.push(...pending);
            result.head = { seq: record.seq, hash: record.hash };
            result.eventCount = result.events.length;
            result.committedBytes = offset;
            pending = [];
            pendingSeq = null;
        }
    }
    result.tornBytes = Buffer.byteLength(text) - result.committedBytes;
    return result;
}

function describeProblem(record, prev, pendingSeq, headSeq) {
    if (!record || typeof record !== 'object') {
        return 'unreadable';
    }
    if (record.schema !== EVENT_SCHEMA) {
        return 'schema';
    }
    if (!isEventType(record.type)) {
        return 'type';
    }
    if (record.prev !== prev) {
        return 'prev';
    }
    if (record.hash !== eventHash(prev, record)) {
        return 'hash';
    }
    const expectedSeq = pendingSeq ?? headSeq + 1;
    if (record.seq !== expectedSeq) {
        return 'seq';
    }
    return null;
}

export function truncateTorn(file, log) {
    if (log.tornBytes > 0 && !log.tampered) {
        fs.truncateSync(file, log.committedBytes);
        return true;
    }
    return false;
}

export function verifyChain(records, campaignId) {
    let prev = genesisHash(campaignId);
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        if (record.prev !== prev || record.hash !== eventHash(prev, record)) {
            return { ok: false, at: index };
        }
        prev = record.hash;
    }
    return { ok: true, head: prev };
}

/**
 * Returns true when every committed non-marker event between `fromSeq`
 * (exclusive) and `toSeq` (inclusive) is `table.changed`. Used so saving
 * table preferences mid-turn does not discard an in-flight narration or
 * opening job, while any real gameplay or lifecycle change still fences it.
 */
export function hasOnlyTableChangesSince(file, campaignId, fromSeq, toSeq) {
    if (!Number.isInteger(fromSeq) || !Number.isInteger(toSeq)) return false;
    if (toSeq === fromSeq) return true;
    if (toSeq < fromSeq) return false;
    let log;
    try {
        log = readLog(file, campaignId);
    } catch {
        return false;
    }
    if (log.head.seq < toSeq) return false;
    let sawEvent = false;
    for (const record of log.events) {
        if (record.seq <= fromSeq || record.seq > toSeq) continue;
        if (record.type === 'batch.end') continue;
        sawEvent = true;
        if (record.type !== 'table.changed') return false;
    }
    return sawEvent;
}

// Events an in-flight story job may commit over: table preferences and
// purely visual artwork assignments. Anything else moves the story on.
// A late written reply to the line that ended a talk, and a lead drafted for a
// new act (still hidden), may land while a story is being told.
export const STORY_SAFE_EVENT_TYPES = Object.freeze(['table.changed', 'asset.assigned', 'dialogue.replied', 'puzzle.authored']);

/**
 * What changed between the state a story job read (`fromSeq` with its head
 * `fromHash`) and the fresh state (`toSeq`). `compatible` is true only when
 * the history is the same one the job read and every later event is in
 * `allowed`; `reason` is `stale_input` when the history was replaced or
 * cannot be read, `superseded` when play moved on.
 */
export function describeChangesSince(file, campaignId, { fromSeq, fromHash = null, toSeq, allowed = STORY_SAFE_EVENT_TYPES } = {}) {
    const stale = types => ({ compatible: false, reason: 'stale_input', types });
    if (!Number.isInteger(fromSeq) || !Number.isInteger(toSeq) || toSeq < fromSeq) return stale([]);
    let log;
    try {
        log = readLog(file, campaignId);
    } catch {
        return stale([]);
    }
    if (log.head.seq < toSeq) return stale([]);
    if (fromHash) {
        const base = fromSeq === 0 ? genesisHash(campaignId) : log.events.findLast(record => record.seq === fromSeq)?.hash;
        if (base !== fromHash) return stale([]);
    }
    const types = [];
    let compatible = true;
    for (const record of log.events) {
        if (record.seq <= fromSeq || record.seq > toSeq || record.type === 'batch.end') continue;
        if (!types.includes(record.type)) types.push(record.type);
        if (!allowed.includes(record.type)) compatible = false;
    }
    return compatible ? { compatible: true, reason: null, types } : { compatible: false, reason: 'superseded', types };
}
