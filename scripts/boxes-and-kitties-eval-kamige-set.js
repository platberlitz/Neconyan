#!/usr/bin/env node
// The remaining live quality checks for kamige (plan 4.6) as one bounded set. One command runs it or goes on with it,
// one case at a time, and every request counts towards one total that is on disk before the request leaves.
//
//   node scripts/boxes-and-kitties-eval-kamige-set.js --dry-run      what it would send; sends nothing
//   node scripts/boxes-and-kitties-eval-kamige-set.js --prepare      makes the folder and its count, once; sends nothing
//   BK_EVAL_URL=... BK_EVAL_KEY=... node scripts/boxes-and-kitties-eval-kamige-set.js      runs it, or goes on with it
//
// --extra beside any of these means the small run after the set, in a folder of its own: ten Romance charts and nine
// house replies to read, which count on from everything the runs before it sent.
//
// What it holds to, besides what scripts/boxes-and-kitties-eval-kamige.js holds every case to:
// - The journal and the count file must agree. When either is missing or cannot be read, nothing is sent.
// - A saved answer is used again and never asked for again. A request without a usable answer is never sent again on
//   its own: --resend N sends it once more and counts it again, --miss N keeps it as a miss. An empty or broken-off
//   answer is a miss already, and only a control may be sent again after one.
// - One model writes, another judges, and an answer that names neither or the wrong one stops the run.
// - Older results are listed apart and never join the new pass rates.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { budgetOf, CASES, fittingBuild, OLD_FAULTS, READ_ONLY, recorderFor, reportOf, STOP_WORDS, summaryLines, wholeHearing } from './boxes-and-kitties-eval-kamige.js';

export const WRITER = 'claude-code/claude-opus-5-6';
export const JUDGE = 'claude-code/claude-sonnet-5-6';
/** The most requests the whole set may ever send, over every case, stop and new start. */
export const SET_LIMIT = 227;
const LIVE = '/tmp/opencode/kit/live';
/** The run before this one. It is only read, and what it sent counts towards the same limit. */
export const EARLIER = Object.freeze({
    out: path.join(LIVE, 'quality-set'), requests: 2, sha256: '72a25d800fa046d888973b7f79ad68f44ce1ae02ed9f9c2c3df3a72871739786',
    about: 'It stopped in testimony, before any sample: the judge missed the control \'agreement\' (\'I lit the lamp at six.\' beside \'Ada lit the lamp at six.\'), answered no where yes was expected and gave no reason. The question did not say who was speaking. The game\'s own check and this control now both do.',
});
const EPIC = 'epic';

/** In the order they run. `least` is what a case sends when every sample is written and each hearing has one false statement. */
export const SET = Object.freeze([
    { id: 'testimony', title: 'Testimony, all five patterns', least: 36, typical: 36, options: { case: 'testimony', evidence: 'fitting' } },
    { id: 'charts-romance', title: 'Scene charts, Romance', least: 10, typical: 10, options: { case: 'charts', focus: 'romance' } },
    { id: 'charts-both', title: 'Scene charts, Both', least: 10, typical: 10, options: { case: 'charts', focus: 'both' } },
    { id: 'warmth', title: 'Warmth, all 14 stages', least: 90, typical: 90, options: { case: 'warmth' } },
    { id: 'house', title: 'House voices, all three', least: 36, typical: 36, options: { case: 'house' } },
    { id: 'scenes', title: 'Two fresh scenes and four old faults', least: 11, typical: 11, options: { case: 'scenes', from: EPIC } },
]);

const old = (id, file, kind, title, sha256) => ({ id, path: path.join(LIVE, file), kind, title, sha256 });
/** What the set reads. Each is checked against its fingerprint first, so a changed or missing one stops everything. */
export const INPUTS = Object.freeze([
    old(EPIC, 'epic-both-ahead.json', 'timing', 'Epic, Both, written ahead (also the source of the scenes checked again here)', '9e1f4ec20b2bbf775682e7ff0d541e809562f14e8c9fbdf767dde351c6f6533c'),
    old('old-script', 'case-script-epic.json', 'case', 'Scenes of that epic', '6ad4d75702b4d7ce120a9731357739a43d8189e171c53022727c4aaabed76621'),
    old('old-charts', 'case-charts.json', 'case', 'Scene charts: Mystery, Romance and Both', '220a74d69ea43069563bd309eeb7f5d2849f44849ccf72f65d65fdb5a38b81f9'),
    old('old-press', 'case-press.json', 'case', 'Press', '6e740ee2ec4b29e2881765382384cf5164af67260a2a2ed071a7a67666cb6aa6'),
    old('old-testimony-a', 'case-testimony-a.json', 'case', 'Testimony, first run', '6680a1203b36e80119a05c997203e2ca4c97f61f2984689e18723ede6217a134'),
    old('old-testimony', 'case-testimony.json', 'case', 'Testimony, second run', 'e6e91c3f2bbf88995f18c398e38686cc9692831d91487c4eab24cf9b32789db6'),
    old('old-typed-a', 'typed-case-testimony-a.json', 'case', 'Typed answers, first run', 'eaf81718d7012a1c7bd8ee31deef5b678c2340eb40d3cab5f0924ba5b3e5831e'),
    old('old-typed', 'typed-case-testimony.json', 'case', 'Typed answers, second run', 'f5eed55e276b7ffa6e8f78576f7fd2008a396bf5e339d6bd7c8c7a25f6acbee3'),
    old('old-short-1', 'first-short-both-ahead.json', 'timing', 'Short, Both, written ahead, first run', 'e2be62a67f54b3e78bd6eae60a6e72d5a49e67450260d0dac03254daaa155ba0'),
    old('old-short-2', 'second-short-both-ahead.json', 'timing', 'Short, Both, written ahead, second run', '73b0d4b33518647bc15eb22044b85cdfb5b25779fdaaa09b43c7f71ea60a6118'),
    old('old-short-3', 'short-both-ahead.json', 'timing', 'Short, Both, written ahead, third run', 'c3fff93a72e65f5f91407d45b2459c5d522bb1f34f284d1a6a3f4b97617f8ea0'),
]);

/** The set that is finished, for whatever runs after it. */
export const SECOND = Object.freeze({
    out: path.join(LIVE, 'quality-set-2'), requests: 157, sha256: '28b9b110443a38e171f8e0e2658eba8fe456805a66b763a2eb4f6fe5ad242735',
    about: 'The whole set. Its results stand in its own results.md.',
});
/** One small run after the set: the Romance charts with the new wording for goals, and the house replies nobody has written yet. */
export const EXTRA = Object.freeze([
    { id: 'charts-romance', title: 'Scene charts, Romance, once more', least: 10, typical: 10, options: { case: 'charts', focus: 'romance' } },
    { id: 'house', title: 'House voices, nine replies to read', least: 9, typical: 9, options: { case: 'house', read: true } },
]);
/** What it stands beside: the first results of the same two cases. */
export const EXTRA_INPUTS = Object.freeze([
    { id: 'first-charts', path: path.join(LIVE, 'quality-set-2/case-charts-romance.json'), sha256: 'bae4facbd57ef67baad9600e2b5ee2304ba6f61af854aa34924b549587ca0ded' },
    { id: 'first-house', path: path.join(LIVE, 'quality-set-2/case-house.json'), sha256: 'f199915e507150cffe59baf1f67856496faf8d198d6e1c835ebf5b71d9f743ca' },
]);

const sha = text => createHash('sha256').update(text).digest('hex');
/** A request is the same one only when its step, its part and every word sent are. */
const markOf = (step, role, messages) => sha(JSON.stringify([step, role, messages]));
const unsent = (stop, message) => Object.assign(new Error(message), { stop, unsent: true });
const sampleMiss = message => Object.assign(new Error(message), { sampleOnly: true });
const caseOptions = (entry, paths) => ({ provider: 'claude-code', model: WRITER, judge: JUDGE, times: 10, evidence: 'windows', scenes: '', ...entry.options, ...(entry.options.from ? { from: paths[entry.options.from] } : {}) });

function readInputs(inputs) {
    const wrong = [];
    for (const input of inputs) {
        try {
            if (sha(fs.readFileSync(input.path)) !== input.sha256) wrong.push(`${input.path} is not the file this set was planned with`);
        } catch {
            wrong.push(`${input.path} is missing or cannot be read`);
        }
    }
    if (wrong.length) throw new Error(`Nothing was sent. ${wrong.join('; ')}. Do not make a new one: say which it is.`);
    return Object.fromEntries(inputs.map(input => [input.id, input.path]));
}

function syncFolder(folder) {
    const handle = fs.openSync(folder, 'r');
    try {
        fs.fsyncSync(handle);
    } finally {
        fs.closeSync(handle);
    }
}

/** Puts a file in place whole, or leaves the one before it. */
function replaceFile(file, text) {
    const next = `${file}.${process.pid}.tmp`;
    const handle = fs.openSync(next, 'w', 0o600);
    try {
        fs.writeFileSync(handle, text);
        fs.fsyncSync(handle);
    } finally {
        fs.closeSync(handle);
    }
    fs.renameSync(next, file);
    syncFolder(path.dirname(file));
}

/** How much the runs before this one sent. When that cannot be known for certain, nothing more is sent. */
const readEarlier = earlier => runsIn(earlier).reduce((total, run, at) => total + readRun(run, ORDINALS[at] ?? 'last'), 0);

function readRun(earlier, which) {
    const files = filesOf(earlier.out);
    let journal;
    let count;
    try {
        journal = fs.readFileSync(files.journal, 'utf8');
        ({ count } = JSON.parse(fs.readFileSync(files.count, 'utf8')));
    } catch {
        throw new Error(`Nothing was sent. The journal or the count of the ${which} run (${earlier.out}) is missing or cannot be read.`);
    }
    if (sha(journal) !== earlier.sha256 || count !== earlier.requests || journal.split('\n').filter(line => line && JSON.parse(line).kind === 'ask').length !== count) throw new Error(`Nothing was sent. The ${which} run (${earlier.out}) is no longer as it was left, so what it spent cannot be known.`);
    return count;
}
const ORDINALS = ['first', 'second'];
const runsIn = earlier => (earlier ? [earlier].flat() : []);
const markFor = ({ requests, sha256 }) => ({ requests, sha256 });
const earlierMark = earlier => (Array.isArray(earlier) ? earlier.map(markFor) : earlier ? markFor(earlier) : null);

const filesOf = out => ({ journal: path.join(out, 'journal.jsonl'), count: `${out}.count.json`, lock: `${out}.lock` });

/** One run at a time: two would each believe the other's requests were never sent. */
export function takeLock(file) {
    const take = () => {
        const handle = fs.openSync(file, 'wx', 0o600);
        try {
            fs.writeFileSync(handle, `${process.pid}\n`);
        } finally {
            fs.closeSync(handle);
        }
    };
    try {
        take();
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(fs.readFileSync(file, 'utf8').trim());
        if (!Number.isInteger(pid) || pid < 1) throw new Error(`Nothing was sent. ${file} cannot be read, so whether another run is going cannot be known.`);
        let alive = true;
        try {
            process.kill(pid, 0);
        } catch (gone) {
            alive = gone.code !== 'ESRCH';
        }
        if (alive) throw new Error(`Nothing was sent. Another run of this set is going (process ${pid}).`);
        // Only one start may replace an old lock, and only the very lock it looked at.
        const taking = `${file}.taking`;
        try {
            fs.closeSync(fs.openSync(taking, 'wx', 0o600));
        } catch (busy) {
            if (busy.code !== 'EEXIST') throw busy;
            throw new Error(`Nothing was sent. ${file} is being taken over by another start. When no run is going, remove ${taking} by hand.`);
        }
        try {
            if (fs.readFileSync(file, 'utf8').trim() !== String(pid)) throw new Error('Nothing was sent. Another start of this set was quicker.');
            replaceFile(file, `${process.pid}\n`);
        } finally {
            fs.rmSync(taking, { force: true });
        }
    }
    return () => fs.rmSync(file, { force: true });
}

/** Makes the folder, its journal and its count. Only this ever starts a count, so a lost one is never taken for zero. */
export function prepareSet(out, inputs, earlier = null, set = SET) {
    const files = filesOf(out);
    for (const file of [out, files.count]) if (fs.existsSync(file)) throw new Error(`${file} exists already, so nothing was made. A set is prepared once.`);
    fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
    fs.mkdirSync(out, { mode: 0o700 });
    const head = { kind: 'set', writer: WRITER, judge: JUDGE, limit: SET_LIMIT, ...(earlier ? { earlier: earlierMark(earlier) } : {}), cases: set.map(entry => entry.id), inputs: inputs.map(({ id, sha256 }) => ({ id, sha256 })) };
    replaceFile(files.journal, `${JSON.stringify(head)}\n`);
    replaceFile(files.count, `${JSON.stringify({ count: 0 })}\n`);
}

/**
 * The journal of a set and its count, read and checked together. Every request is written to both before it leaves,
 * the journal first: a count that is one behind can only mean that the run ended between the two.
 */
function openJournal(out, limit, earlier, set) {
    const files = filesOf(out);
    const stop = why => new Error(`Nothing was sent. ${why}`);
    const readCount = () => {
        let count;
        try {
            ({ count } = JSON.parse(fs.readFileSync(files.count, 'utf8')));
        } catch {
            throw stop(`The count file ${files.count} is missing or cannot be read, so how much was spent cannot be known.`);
        }
        if (!Number.isInteger(count) || count < 0) throw stop(`The count file ${files.count} holds no count.`);
        return count;
    };
    let lines;
    try {
        const text = fs.readFileSync(files.journal, 'utf8');
        if (!text.endsWith('\n')) throw new Error('cut off');
        lines = text.slice(0, -1).split('\n').map(line => JSON.parse(line));
    } catch {
        throw stop(`The journal ${files.journal} is missing, cut off or cannot be read. A set is prepared once with --prepare; a journal that broke has to be looked at first.`);
    }
    const [head, ...rest] = lines;
    if (head?.kind !== 'set' || head.writer !== WRITER || head.judge !== JUDGE || head.limit !== SET_LIMIT) throw stop('The journal belongs to another set of models or another limit.');
    if (JSON.stringify(head.earlier ?? null) !== JSON.stringify(earlierMark(earlier))) throw stop('The journal belongs to another set, which counted from somewhere else.');
    if (JSON.stringify(head.cases) !== JSON.stringify(set.map(entry => entry.id))) throw stop('The journal belongs to another set, with other cases.');
    const before = readEarlier(earlier);
    const asks = [];
    const ends = [];
    const settle = line => {
        const ask = asks[line.n - 1];
        if (line.kind === 'ask') {
            if (line.n !== asks.length + 1) throw stop('The numbers in the journal do not follow each other.');
            asks.push({ ...line });
        } else if (['answer', 'failed'].includes(line.kind)) {
            if (!ask || ask.answer || ask.failed) throw stop('The journal holds an answer that belongs to no request.');
            ask[line.kind] = line;
        } else if (['resend', 'miss'].includes(line.kind)) {
            if (!ask || ask.decision) throw stop('The journal holds a decision that belongs to no request.');
            ask.decision = line.kind;
        } else if (['end', 'stop', 'leave'].includes(line.kind)) {
            ends.push(line);
        } else {
            throw stop('The journal holds a line this runner does not know.');
        }
    };
    rest.forEach(settle);
    const counted = readCount();
    const last = asks.at(-1);
    if (counted !== asks.length) {
        // Written down but not yet counted, and nothing after it: counted now, as if it had been sent.
        if (counted !== asks.length - 1 || last.answer || last.failed || rest.at(-1)?.kind !== 'ask') throw stop(`The count file says ${counted} and the journal holds ${asks.length} requests.`);
        replaceFile(files.count, `${JSON.stringify({ count: asks.length })}\n`);
    }
    const append = line => {
        const handle = fs.openSync(files.journal, 'a', 0o600);
        try {
            fs.writeFileSync(handle, `${JSON.stringify(line)}\n`);
            fs.fsyncSync(handle);
        } finally {
            fs.closeSync(handle);
        }
        settle(line);
    };
    return {
        asks, append,
        get count() { return asks.length; },
        latest: (id, at) => asks.findLast(ask => ask.case === id && ask.at === at),
        lastEnd: id => ends.findLast(end => end.case === id),
        /** Counts a request on disk before it is sent. Whatever goes wrong here, it is not sent. */
        spend(line) {
            if (readCount() !== asks.length) throw stop('The count file no longer agrees with the journal.');
            readEarlier(earlier);
            if (before + asks.length >= limit) throw unsent('budget', `The whole set may send ${limit} requests and has sent ${before + asks.length}, so it stops here.`);
            const n = asks.length + 1;
            append({ kind: 'ask', n, ...line });
            replaceFile(files.count, `${JSON.stringify({ count: n })}\n`);
            return n;
        },
    };
}

/** Whether a request still waits for somebody to say what becomes of it. */
const openAsk = ask => Boolean(ask) && !ask.answer && !ask.failed?.sampleOnly && !ask.decision;
/** A control whose answer was empty or broke off before its yes or no. An answer that can be read is never asked for again. */
const silentControl = ask => Boolean(ask?.control && ask.failed?.sampleOnly) && !ask.failed.verdictSeen && !ask.decision;
const howTo = ask => `Request ${ask.n} (${ask.case}, ${ask.step}) has no usable answer: ${ask.failed?.message ?? 'the run ended before it came'} It is not sent again on its own. --resend ${ask.n} sends it once more and counts it again; --miss ${ask.n} keeps it as a miss.`;

/** Stands around every sending of one case: gives back what is saved, counts what is new and keeps what comes back. */
function keeperFor(entry, journal, { left }) {
    let at = -1;
    return send => async request => {
        at += 1;
        const { stepNamespace: step = '', role = 'writer', control = false, messages } = request;
        const hash = markOf(step, role, messages);
        const saved = journal.latest(entry.id, at);
        if (saved) {
            if (saved.hash !== hash) throw unsent('changed', `Request ${saved.n} is no longer the one that was sent (${step}), so its saved answer cannot be used.`);
            if (saved.answer) {
                const { text, finish, usage, answered } = saved.answer;
                return { text, finish, usage, model: saved.model, answered };
            }
            if (saved.failed?.sampleOnly && saved.decision !== 'resend') throw sampleMiss(saved.failed.message);
            if (saved.decision === 'miss') throw sampleMiss('This request got no usable answer and was kept as a miss.');
            if (openAsk(saved)) throw left ? unsent('left', 'The case was left here.') : unsent('unanswered', howTo(saved));
        }
        if (left) throw unsent('left', 'The case was left here.');
        let n;
        try {
            n = journal.spend({ case: entry.id, at, step, role, ...(control ? { control } : {}), model: role === 'judge' ? JUDGE : WRITER, hash, messages });
        } catch (error) {
            throw error.stop ? error : unsent('count', error.message);
        }
        const started = performance.now();
        const seconds = () => Math.round((performance.now() - started) / 100) / 10;
        let line;
        let outcome;
        try {
            outcome = await send(request);
            const { text, finish, usage, answered } = outcome;
            line = { kind: 'answer', n, text, finish, usage, answered, seconds: seconds() };
        } catch (error) {
            // Counted all the same: what left the machine may have been charged.
            outcome = Object.assign(error, { unsent: false });
            line = { kind: 'failed', n, message: error.message, ...(error.sampleOnly ? { sampleOnly: true, ...(error.verdictSeen ? { verdictSeen: true } : {}) } : { stop: error.stop ?? 'malformed' }), ...(error.answered !== undefined ? { answered: error.answered } : {}), seconds: seconds() };
        }
        try {
            journal.append(line);
        } catch {
            throw Object.assign(new Error(`The answer to request ${n} could not be saved, so the set stops here.`), { stop: 'count' });
        }
        if (outcome instanceof Error) throw outcome;
        return outcome;
    };
}

const bullet = (lines, empty = 'none') => (lines.length ? lines.map(line => `- ${line}`).join('\n') : `- ${empty}`);
const missOf = row => `**${row.name}**: ${row.faults?.length ? row.faults.map(fault => (typeof fault === 'string' ? fault : JSON.stringify(fault))).join('; ') : row.typed !== undefined ? `typed ${JSON.stringify(row.typed)}, meant ${row.statement ?? 'nothing'}, found ${row.found ?? 'nothing'}` : 'no reason was kept'}`;

/** The hearings as a person reads them. They are not trusted until somebody has. */
export function hearingsText(report) {
    const parts = ['# The hearings of this set', 'WAITING TO BE READ: no hearing here counts as checked until a person has read it. This file is written anew on every run, so keep notes somewhere else.'];
    for (const row of report?.rows ?? []) {
        const build = fittingBuild(row.name);
        if (row.facts) build.parts.facts.value = row.facts;
        parts.push(`## ${row.name}: ${row.passed ? 'passed' : row.unjudged ? 'not fully judged' : 'MISSED'} by the judge`);
        for (const hearing of row.hearings ?? []) {
            const whole = wholeHearing(build, hearing);
            const broken = new Set((hearing.contradictions ?? []).map(entry => entry.statement));
            parts.push(`Speaker: ${whole['who speaks']}\n\nPattern: ${whole['the pattern the false statement follows']}`);
            parts.push(hearing.statements.map((statement, at) => `${at + 1}. ${broken.has(statement.id) ? '**[FALSE]** ' : ''}${statement.text}`).join('\n'));
            for (const entry of whole['statements marked false']) parts.push(bullet([`False: ${entry.statement}`, `Evidence: ${[entry.evidence.fact, entry.evidence.item].filter(Boolean).join(' / ') || 'NONE'}`, `Reveals: ${entry['what it reveals']}`]));
            parts.push(`Hints:\n\n${bullet(whole.hints)}`);
        }
        if (!row.hearings?.length) parts.push('No hearing was written.');
        parts.push(`Judge:\n\n${bullet((row.judgements ?? []).map(({ question, expect, verdict, why, quote }) => `${question} (expected ${expect}): ${verdict === 'unjudged' ? 'no usable answer' : verdict === 'fail' ? 'yes' : 'no'}. ${why ?? ''}${quote ? ` ['${quote}']` : ''}`))}`);
        if (row.faults?.length) parts.push(`Held against it:\n\n${bullet([missOf(row)])}`);
    }
    return `${parts.join('\n\n')}\n`;
}

/** The older results, by file. Their model wrote and judged its own work, so they only stand beside the new ones. */
function olderText(inputs) {
    const parts = ['## Older results, kept apart', 'From an earlier model that also judged its own work. None of this is counted above. A request that was never answered is listed as a miss, as it was recorded.'];
    for (const input of inputs) {
        const record = JSON.parse(fs.readFileSync(input.path, 'utf8'));
        const from = `${input.path}, sha256 ${input.sha256}, ${record.model}`;
        if (input.kind === 'timing') {
            const { status = 'unknown', reason } = record.ticket ?? {};
            parts.push(`### ${input.title}\n\n${record.seconds} s, ${record.requests?.length ?? 'unknown'} requests, writing ${status}${reason ? ` (${reason})` : ''}\n\n${from}`);
            continue;
        }
        const rows = record.rows.filter(row => row.kind !== 'control');
        const misses = record.rows.filter(row => !row.passed);
        parts.push(`### ${input.title}\n\n${rows.filter(row => row.passed).length} of ${rows.length}, ${record.requests} requests\n\nMisses:\n\n${bullet(misses.map(missOf))}\n\n${from}`);
    }
    return parts.join('\n\n');
}

function resultsText({ reports, journal, inputs, limit, earlier }) {
    const asks = journal.asks;
    const parts = ['# Kamige quality set', `Written by ${WRITER}, judged by ${JUDGE}. ${asks.length + (earlier?.requests ?? 0)} of ${limit} requests used${earlier ? `: ${earlier.requests} by the first run and ${asks.length} here` : ''}, requests sent twice and requests without an answer included.`];
    if (earlier) parts.push(`## The first run\n\n${earlier.about}\n\n${earlier.requests} requests, kept in ${earlier.out}. It is not part of any rate below.`);
    for (const entry of SET) {
        const report = reports[entry.id];
        if (!report) {
            parts.push(`## ${entry.title}\n\nNOT RUN`);
            continue;
        }
        const state = report.complete ? `${report.passed} of ${report.of}` : `NOT MEASURED IN FULL (${report.lacks || STOP_WORDS[report.stop] || 'the run stopped'}); ${report.passed} of ${report.of} so far`;
        const lines = [`## ${entry.title}`, `${state}, ${asks.filter(ask => ask.case === entry.id).length} requests, controls ${report.controls.passed} of ${report.controls.of}`, `Misses:\n\n${bullet(report.rows.filter(row => row.kind !== 'control' && !row.passed).map(missOf))}`];
        if (report.controls.missed) lines.push(`Controls missed: ${report.controls.missed.join(', ')}`);
        const again = report.about?.oldFaults;
        if (again) lines.push(`### Four old scenes with a known fault, scored apart\n\n${again.caught} of ${Object.keys(OLD_FAULTS).length} caught by the judge. It counts any fault found in a scene, so read each reason: it may be another fault than the known one.\n\n${bullet(again.rows.map(row => `${row.unjudged ? 'not judged' : row.caught ? 'caught' : 'MISSED'}: ${row.name}, ${row.known}. ${row.judge.length ? JSON.stringify(row.judge) : ''}`))}`);
        parts.push(...lines);
    }
    const lost = asks.filter(ask => !ask.answer);
    parts.push(`## Requests without a usable answer\n\n${bullet(lost.map(ask => `${ask.n} (${ask.case}, ${ask.step}): ${ask.failed?.message ?? 'no answer was saved'}${ask.decision ? ` Decided: ${ask.decision === 'miss' ? 'kept as a miss' : 'sent again'}.` : ''}`))}`);
    const names = new Map();
    for (const ask of asks) {
        const key = `${ask.role}: asked ${ask.model}, answered ${ask.answer?.answered ?? ask.failed?.answered ?? 'nobody named'}`;
        names.set(key, (names.get(key) ?? 0) + 1);
    }
    parts.push(`## Who answered\n\n${bullet([...names].map(([key, times]) => `${key}: ${times}`))}`);
    parts.push(olderText(inputs));
    return `${parts.join('\n\n')}\n`;
}

/** The extra run: its two cases beside their first results, and the replies word for word. */
function extraText({ reports, journal, limit, earlier, paths }) {
    const [charts, house] = [reports['charts-romance'], reports.house];
    const [firstCharts, firstHouse] = ['first-charts', 'first-house'].map(id => JSON.parse(fs.readFileSync(paths[id], 'utf8')));
    const before = runsIn(earlier).reduce((total, run) => total + run.requests, 0);
    const missed = firstHouse.about.controls.filter(control => !control.ok);
    const quoted = text => (text ? text.split('\n').map(line => `> ${line}`).join('\n') : '> (nothing)');
    const parts = [
        '# Kamige quality: one small extra run',
        `Written by ${WRITER}. No judge was asked anything. ${before + journal.count} of ${limit} requests used: ${before} before this run and ${journal.count} here.`,
        '## Scene charts, Romance, first attempts only',
        'The mark is 9 of 10 and did not change. What changed is the wording for scene goals: the game now asks for about 170 characters and still takes 200.',
        bullet([
            `First result, before the change: ${firstCharts.passed} of ${firstCharts.of}`,
            `This run, after it: ${!charts ? 'NOT RUN' : charts.complete ? `${charts.passed} of ${charts.of}, ${charts.passed >= 9 ? 'reaches the mark' : 'below the mark'}` : `NOT MEASURED IN FULL, ${charts.passed} of ${charts.of} so far`}`,
        ]),
        `Misses in this run:\n\n${bullet((charts?.rows ?? []).filter(row => !row.passed).map(missOf))}`,
        `## House voices: ${READ_ONLY}`,
        `The judge never read these replies. In the set before, it missed ${missed.length === 1 ? 'a control' : 'controls'} and the case stopped there:\n\n${bullet(missed.map(control => `${control.name}: expected ${control.expected}, got ${control.got}. ${control.why ?? ''}`))}`,
        `Only two fixed rules were applied: Beau uses kaomojis, Bella and Mecha-Kris never do, in the model's own words and in the words shown. ${!house ? 'NOT RUN' : `${house.passed} of ${house.of} keep to them${house.complete ? '' : ' so far, NOT WRITTEN IN FULL'}.`}`,
    ];
    for (const row of house?.rows ?? []) {
        parts.push(`### ${row.name}: ${row.passed ? 'keeps to the rules' : 'BREAKS A RULE OR IS MISSING'}`, `The player says: ${row.line}`, `The model's own words:\n\n${quoted(row.raw)}`, `Shown to the player:\n\n${quoted(row.reply)}`);
        if (row.faults.length) parts.push(`Held against it:\n\n${bullet([missOf(row)])}`);
    }
    const lost = journal.asks.filter(ask => !ask.answer);
    parts.push(`## Requests without a usable answer\n\n${bullet(lost.map(ask => `${ask.n} (${ask.case}, ${ask.step}): ${ask.failed?.message ?? 'no answer was saved'}`))}`);
    return `${parts.join('\n\n')}\n`;
}

/** The most this run could still send: every request it has no answer for, and every one somebody wants sent again. */
function stillToSend(set, paths, journal) {
    const latest = new Map(journal.asks.map(ask => [`${ask.case}:${ask.at}`, ask]));
    const again = [...latest.values()].filter(ask => ask.decision === 'resend').length;
    return set.reduce((total, entry) => total + budgetOf(caseOptions(entry, paths)), 0) - latest.size + again;
}

export function dryRunLines(paths, limit = SET_LIMIT, sent = 0, set = SET) {
    const rows = set.map(entry => ({ ...entry, most: budgetOf(caseOptions(entry, paths)) }));
    const sum = key => rows.reduce((total, row) => total + row[key], 0);
    const cells = (title, ...numbers) => `${title.padEnd(40)}${numbers.map(number => String(number).padStart(9)).join('')}`;
    return [
        `Writer ${WRITER}, judge ${JUDGE}. Nothing is sent.`,
        cells('Case', 'minimum', 'typical', 'maximum'),
        ...rows.map(row => cells(row.title, row.least, row.typical, row.most)),
        cells('Total', sum('least'), sum('typical'), sum('most')),
        ...(sent ? [`${set === SET ? 'The first run' : 'The runs before'} sent ${sent} already, so ${limit - sent} are left.${sum('most') > limit - sent ? ' The maximum does not fit any more: a set that needs more stops at the limit, unfinished.' : ''}`] : []),
        `The whole set stops at ${limit}, over every case and every new start. The minimum is for samples that all hold up: one that cannot be used is not judged and sends less.`,
    ];
}

export function parseSetArgs(argv) {
    const extra = argv.includes('--extra');
    const set = extra ? EXTRA : SET;
    const options = { out: path.join(LIVE, extra ? 'quality-extra' : 'quality-set-2'), extra, dryRun: false, prepare: false, resend: null, miss: null, leave: '' };
    for (let at = 0; at < argv.length; at += 1) {
        const name = argv[at];
        if (name === '--extra') continue;
        if (name === '--dry-run') options.dryRun = true;
        else if (name === '--prepare') options.prepare = true;
        else if (['--out', '--leave', '--resend', '--miss'].includes(name) && argv[at + 1]) {
            at += 1;
            options[name.slice(2)] = ['--resend', '--miss'].includes(name) ? Number(argv[at]) : argv[at];
        } else throw new Error(`Unknown or empty argument: ${name}`);
    }
    const chosen = [options.dryRun, options.prepare, options.resend !== null, options.miss !== null, Boolean(options.leave)].filter(Boolean);
    if (chosen.length > 1) throw new Error('Choose one of --dry-run, --prepare, --resend, --miss and --leave at a time.');
    for (const n of [options.resend, options.miss]) if (n !== null && (!Number.isInteger(n) || n < 1)) throw new Error('Give the number of the request.');
    if (options.leave && !set.some(entry => entry.id === options.leave)) throw new Error(`Choose one case: ${set.map(entry => entry.id).join(', ')}`);
    options.out = path.resolve(options.out);
    return options;
}

/** Writes down what somebody decided about a request or a case, when there is something to decide. */
function decide(options, journal) {
    const n = options.resend ?? options.miss;
    if (n !== null) {
        const ask = journal.asks[n - 1];
        if (!openAsk(ask) && !(options.resend !== null && silentControl(ask))) throw new Error(`Nothing was sent. Request ${n} does not wait for a decision: only one without a usable answer does, and only once.`);
        journal.append({ kind: options.resend !== null ? 'resend' : 'miss', n });
    }
    if (options.leave) {
        if (journal.lastEnd(options.leave)?.kind !== 'stop') throw new Error(`Nothing was sent. ${options.leave} did not stop, so it cannot be left.`);
        journal.append({ kind: 'leave', case: options.leave });
    }
}

/** Runs the set or goes on with it. Tests pass their own transport, inputs and a lower limit; the limit never goes up. */
export async function runSet(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, log = console.log, limit: asked = SET_LIMIT, ...given } = {}) {
    const options = parseSetArgs(argv);
    const set = options.extra ? EXTRA : SET;
    const { inputs = options.extra ? EXTRA_INPUTS : INPUTS, earlier = options.extra ? [EARLIER, SECOND] : EARLIER } = given;
    if (!Number.isInteger(asked) || asked < 0 || asked > SET_LIMIT) throw new Error(`The limit is ${SET_LIMIT} and can only be lowered.`);
    const paths = readInputs(inputs);
    const sentBefore = readEarlier(earlier);
    if (options.dryRun) {
        const lines = dryRunLines(paths, asked, sentBefore, set);
        lines.forEach(line => log(line));
        return { exitCode: 0, lines, reports: {} };
    }
    if (options.prepare) {
        prepareSet(options.out, inputs, earlier, set);
        log(`${options.out} is ready and its count stands at 0. Nothing was sent.`);
        return { exitCode: 0, lines: [], reports: {} };
    }
    // Asked once before anything is touched, so a run without its address, its key or its folder changes nothing.
    recorderFor(caseOptions(set[0], paths), { env, fetchImpl, budget: 1 });
    if (!fs.existsSync(options.out)) throw new Error(`Nothing was sent. ${options.out} does not exist. A new set is made with --prepare; if this one ran before, its folder is lost and has to be found first.`);
    const release = takeLock(filesOf(options.out).lock);
    try {
        const journal = openJournal(options.out, asked, earlier, set);
        decide(options, journal);
        // The extra run is small enough to be refused whole: it never starts what it could not finish.
        const could = sentBefore + journal.count + stillToSend(set, paths, journal);
        if (options.extra && could > asked) throw new Error(`Nothing was sent. ${sentBefore + journal.count} requests are used and this run could bring them to ${could}, above the limit of ${asked}.`);
        const reports = {};
        const lines = [];
        const say = line => {
            lines.push(line);
            log(line);
        };
        let clean = text => text;
        const save = (name, text) => {
            if (clean(text) !== text) throw new Error(`${name} held the key, so it was not written.`);
            replaceFile(path.join(options.out, name), text);
        };
        let halted = null;
        for (const entry of set) {
            const left = journal.lastEnd(entry.id)?.kind === 'leave';
            const chosen = caseOptions(entry, paths);
            const live = recorderFor(chosen, { env, fetchImpl, budget: budgetOf(chosen), wrap: keeperFor(entry, journal, { left }) });
            clean = live.clean;
            let rows;
            try {
                rows = await CASES[chosen.case](live, chosen);
            } catch (error) {
                throw new Error(live.clean(error.message));
            }
            const mine = journal.asks.filter(ask => ask.case === entry.id);
            live.requests.filter(request => request.sent).forEach((request, at) => {
                const { n, answer, failed } = journal.latest(entry.id, at);
                Object.assign(request, { n, seconds: (answer ?? failed)?.seconds ?? null });
            });
            const seconds = Math.round(mine.reduce((total, { answer, failed }) => total + ((answer ?? failed)?.seconds ?? 0), 0));
            const report = { ...reportOf(chosen, live, rows, { seconds }), id: entry.id, requestsCounted: mine.length };
            reports[entry.id] = report;
            save(`case-${entry.id}.json`, `${JSON.stringify(report, null, 2)}\n`);
            if (entry.id === 'testimony') save('hearings.md', hearingsText(report));
            say(`== ${entry.title}`);
            for (const line of summaryLines(report)) say(live.clean(line));
            const kind = report.stop ? 'stop' : 'end';
            if (!left && journal.lastEnd(entry.id)?.kind !== kind) journal.append({ kind, case: entry.id, ...(report.stop ? { reason: report.stop } : {}) });
            if (!report.stop || left) continue;
            halted = entry.id;
            const waiting = mine.findLast(openAsk);
            const last = live.requests.findLast(request => request.error)?.error;
            say(`STOPPED in ${entry.id}: ${STOP_WORDS[report.stop] ?? report.stop}.${last ? ` ${live.clean(last)}` : ''}`);
            if (waiting) say(howTo(waiting));
            const silent = report.stop === 'control' ? mine.findLast(silentControl) : null;
            if (silent) say(`Request ${silent.n} was a control and got no readable answer. --resend ${silent.n} sends it once more and counts it again.`);
            if (!waiting && ['control', 'judge'].includes(report.stop)) say(`--leave ${entry.id} keeps it as not measured in full and goes on with the next case.`);
            break;
        }
        save('results.md', (options.extra ? extraText : resultsText)({ reports, journal, inputs, limit: asked, earlier, paths }));
        say(`${sentBefore + journal.count} of ${asked} requests used${sentBefore ? `, ${sentBefore} of them by the ${options.extra ? 'runs before' : 'first run'}` : ''}. Results: ${path.join(options.out, 'results.md')}`);
        const complete = !halted && set.every(entry => reports[entry.id]?.complete);
        return { exitCode: complete ? 0 : 1, lines, reports, halted, count: journal.count };
    } finally {
        release();
    }
}

async function main() {
    const { exitCode } = await runSet();
    if (exitCode) process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
