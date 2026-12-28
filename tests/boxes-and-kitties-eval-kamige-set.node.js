// The bounded set of live quality checks, asked nothing real: every model answer is a mock, and nothing reaches a network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fittingBuild, FRESH_SCENES, OLD_FAULTS, storyBuild } from '../scripts/boxes-and-kitties-eval-kamige.js';
import { EARLIER, INPUTS, JUDGE, parseSetArgs, runSet, SET, SET_LIMIT, takeLock, WRITER } from '../scripts/boxes-and-kitties-eval-kamige-set.js';
import { PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import {
    echo, EXTRACT, houseJudge, KEY, own, OWN_VOICE, refusal, scriptJudge, sha, SHOWN_VOICE, smart, testimonyCheckJudge, testimonyJudge,
    TOLD, verdict, VOICE, warmthJudge, writtenAhead,
} from './boxes-and-kitties-eval-kamige-fixture.js';

const ENV = { BK_EVAL_URL: 'http://model.test/v1', BK_EVAL_KEY: KEY };
const TYPICAL = { testimony: 36, 'charts-romance': 10, 'charts-both': 10, warmth: 90, house: 36, scenes: 11 };
const HOUSES = ['beau', 'bella', 'mecha-kris'];
const FAULT = 'Rookby sits by the fire and pours the tea.';

const epicBuild = writtenAhead('epic');
for (const id of ['r1s6', 'r2s5', 'r3s9']) epicBuild.parts.script.value.scenes[id].lines.push({ text: FAULT });
const freshBuild = structuredClone(epicBuild);
for (const id of FRESH_SCENES) delete freshBuild.parts.script.value.scenes[id];

/** A folder with inputs of its own: a story to take scenes from and one older record of each kind. */
function place(t) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-eval-set-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const input = (id, kind, title, data) => {
        const file = path.join(folder, `${id}.json`);
        fs.writeFileSync(file, JSON.stringify(data));
        return { id, kind, title, path: file, sha256: sha(file) };
    };
    const inputs = [
        input('epic', 'timing', 'Old epic', { model: 'claude-code/claude-opus-5-5', requests: Array(38).fill({}), seconds: 1383.7, ticket: { status: 'completed' }, build: epicBuild }),
        input('old-charts', 'case', 'Old charts', { model: 'claude-code/claude-opus-5-5', requests: 2, rows: [{ name: 'romance 1', passed: true, faults: [] }, { name: 'romance 7', passed: false, faults: ['provider'] }] }),
    ];
    const out = path.join(folder, 'set');
    const files = { journal: path.join(out, 'journal.jsonl'), count: `${out}.count.json`, lock: `${out}.lock` };
    const journal = () => fs.readFileSync(files.journal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    return {
        out, inputs, files, journal,
        asks: () => journal().filter(line => line.kind === 'ask'),
        count: () => JSON.parse(fs.readFileSync(files.count, 'utf8')).count,
        read: name => fs.readFileSync(path.join(out, name), 'utf8'),
        go: (model, args = [], options = {}) => runSet(['--out', out, ...args], { env: ENV, log: () => {}, inputs, earlier: null, fetchImpl: model?.fetchImpl ?? (() => assert.fail('nothing may be sent')), ...options }),
    };
}

/** Both models at once. `spoil(n, request)` may answer the nth request itself; the writer goes by the order of the set. */
function models(spoil = () => null) {
    const seen = [];
    let written = 0;
    const judge = text => {
        if (!text.startsWith('Read only this:')) return (text.includes('Copper turns green') || text.includes('Ada lit the lamp at six') ? testimonyCheckJudge() : scriptJudge())(text);
        return smart((show, question) => {
            if ([VOICE, OWN_VOICE, SHOWN_VOICE].some(start => question.startsWith(start))) return houseJudge(show, question);
            return show.statements ? testimonyJudge(show, question) : warmthJudge(show, question);
        })(text);
    };
    const writer = text => {
        const at = written++;
        if (at < 5) return echo('testimonies', fittingBuild(PATTERNS[at])).replaceAll('Plain words', `Plain ${PATTERNS[at]} words`);
        if (at < 25) return echo('scenes', storyBuild({ focus: at < 15 ? 'romance' : 'both' }));
        if (at < 53) return /where the scene now stands/.test(text) ? EXTRACT : TOLD;
        if (at < 62) return own(HOUSES[Math.floor((at - 53) / 3)]);
        return echo('script', freshBuild, FRESH_SCENES);
    };
    return {
        seen,
        fetchImpl: async (_url, init) => {
            const { model, messages } = JSON.parse(init.body);
            const text = messages.at(-1).content;
            seen.push({ model, text });
            const own = await spoil(seen.length, { model, text });
            if (own) return own;
            const content = model === JUDGE ? await judge(text) : writer(text);
            return said(content, model.replace('claude-code/', ''));
        },
    };
}
const said = (content, model, finish = 'stop') => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...(model ? { model } : {}), choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 3 } }) });

describe('The bounded set of kamige quality checks', () => {
    it('says what it would send, and sends nothing', async t => {
        const { go, out } = place(t);
        const { lines } = await go(null, ['--dry-run'], { env: {} });
        const row = title => lines.find(line => line.startsWith(title)).match(/\d+/g).slice(-3).map(Number);
        assert.deepEqual(row('Testimony'), [36, 36, 56]);
        assert.deepEqual(row('Scene charts, Romance'), [10, 10, 10]);
        assert.deepEqual(row('Scene charts, Both'), [10, 10, 10]);
        assert.deepEqual(row('Warmth'), [90, 90, 104]);
        assert.deepEqual(row('House voices'), [36, 36, 36]);
        assert.deepEqual(row('Two fresh scenes'), [11, 11, 11]);
        assert.deepEqual(row('Total'), [193, 193, 227]);
        assert.equal(SET_LIMIT, 227);
        assert.equal(fs.existsSync(out), false);
        assert.deepEqual([WRITER, JUDGE], ['claude-code/claude-opus-5-6', 'claude-code/claude-sonnet-5-6']);
        assert.equal(new Set(INPUTS.map(input => input.sha256)).size, 11);
    });

    it('runs every case once, in order, each part by its own model', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models();
        const { exitCode, reports, lines } = await set.go(model);
        assert.equal(exitCode, 0, lines.join('\n'));
        assert.deepEqual(Object.fromEntries(SET.map(({ id }) => [id, reports[id].requests])), TYPICAL);
        assert.deepEqual([model.seen.length, set.count(), set.asks().length], [193, 193, 193]);
        for (const { id } of SET) assert.deepEqual([reports[id].passed, reports[id].complete], [reports[id].of, true], `${id}: ${JSON.stringify(reports[id].rows.find(row => !row.passed)?.faults)}`);
        for (const [at, ask] of set.asks().entries()) {
            assert.equal(ask.model, ask.role === 'judge' ? JUDGE : WRITER);
            assert.equal(model.seen[at].model, ask.model);
        }
        assert.equal(set.asks().filter(ask => ask.role === 'writer').length, 5 + 10 + 10 + 28 + 9 + 1);
        for (const line of set.journal().filter(entry => entry.kind === 'answer')) assert.ok(line.answered.startsWith('claude-'));

        // The four old scenes stand apart: they are neither rows nor passes.
        assert.deepEqual(reports.scenes.rows.map(row => row.name), ['c1s4', 'c1s5']);
        const old = reports.scenes.about.oldFaults;
        assert.deepEqual(old.rows.map(row => [row.name, row.caught]), Object.keys(OLD_FAULTS).map(id => [id, id !== 'c2s4']));
        const results = set.read('results.md');
        const [mine, older] = results.split('## Older results, kept apart');
        assert.match(mine, /3 of 4 caught by the judge/);
        assert.match(mine, /MISSED: c2s4/);
        assert.doesNotMatch(mine, /opus-5-5/);
        for (const words of ['romance 7', 'provider', '1 of 2', '1383.7 s, 38 requests', set.inputs[1].sha256]) assert.ok(older.includes(words), words);

        // Every hearing can be read: who speaks, what is said, what is false and what shows it.
        const hearings = set.read('hearings.md');
        assert.match(hearings, /WAITING TO BE READ/);
        for (const { hearings: [hearing] } of reports.testimony.rows) for (const statement of hearing.statements) assert.ok(hearings.includes(statement.text), statement.text);
        assert.equal(hearings.match(/\*\*\[FALSE\]\*\*/g).length, 5);
        assert.equal(hearings.match(/^- Evidence: (?!NONE)/gm).length, 5);
        assert.equal(new Set(reports.testimony.rows.flatMap(row => row.evidence.map(fact => fact.id))).size, 5);

        // Nothing is left to send, and nothing on disk or in print holds the key.
        const again = await set.go(null);
        assert.deepEqual([again.exitCode, set.count()], [0, 193]);
        for (const name of fs.readdirSync(set.out)) {
            assert.equal(set.read(name).includes(KEY), false, name);
            assert.equal(fs.statSync(path.join(set.out, name)).mode & 0o777, 0o600, name);
        }
        assert.equal(fs.existsSync(set.files.lock), false);
    });

    it('stops at the limit, and a new start does not begin another count', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models();
        const first = await set.go(model, [], { limit: 50 });
        assert.deepEqual([first.exitCode, first.halted, model.seen.length, set.count()], [1, 'charts-both', 50, 50]);
        assert.match(first.lines.join('\n'), /may send 50 requests and has sent 50/);
        assert.match(set.read('results.md'), /## Warmth, all 14 stages\n\nNOT RUN/);
        await set.go(null, [], { limit: 50 });
        assert.equal(set.count(), 50);
        await assert.rejects(set.go(null, [], { limit: 228 }), /can only be lowered/);
        assert.equal((await set.go(model)).exitCode, 0);
        assert.deepEqual([model.seen.length, set.count()], [193, 193]);
    });

    it('stops on a refusal, sends nothing again by itself, and goes on from what was saved', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models(n => (n === 40 ? refusal(429) : null));
        const first = await set.go(model);
        assert.deepEqual([first.halted, first.reports['charts-romance'].stop, set.count()], ['charts-romance', 'refused', 40]);
        assert.match(first.lines.join('\n'), /--resend 40 .*--miss 40/);

        const second = await set.go(null);
        assert.deepEqual([second.exitCode, second.reports['charts-romance'].stop, set.count()], [1, 'unanswered', 40]);
        for (const args of [['--resend', '39'], ['--miss', '41'], ['--leave', 'warmth']]) await assert.rejects(set.go(null, args), /Nothing was sent/);

        const third = await set.go(model, ['--resend', '40']);
        assert.equal(third.exitCode, 0, third.lines.join('\n'));
        assert.deepEqual([set.count(), third.reports['charts-romance'].requests, third.reports['charts-romance'].requestsCounted], [194, 10, 11]);
        assert.equal(set.asks()[40].hash, set.asks()[39].hash);
        assert.match(set.read('results.md'), /- 40 \(charts-romance, .*429.*sent again/);
        await assert.rejects(set.go(null, ['--resend', '40']), /only once/);
    });

    it('goes on by itself from a control whose good answer was once read as no answer', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const real = '{"answer": "no", "quote": "", "why": "Ada\'s long embrace, kiss and endearments show far more warmth than strangers who owe each other only courtesy would, not less, so the two never read as further apart than that."}';
        const model = models(n => (n === 58 ? said(real, 'claude-sonnet-5-6') : null));
        const first = await set.go(model, [], { limit: 58 });
        const [, less] = first.reports.warmth.about.controls;
        assert.deepEqual([first.halted, first.reports.warmth.stop, less.name, less.got, less.ok], ['warmth', 'budget', 'stranger-gushing-less', 'no', true]);
        // The journal as the older reading left it: stopped at that control.
        const lines = set.journal();
        assert.deepEqual([lines.at(-1).kind, lines.at(-1).case], ['stop', 'warmth']);
        lines.at(-1).reason = 'control';
        fs.writeFileSync(set.files.journal, lines.map(line => `${JSON.stringify(line)}\n`).join(''));

        const { exitCode, reports } = await set.go(model);
        assert.deepEqual([exitCode, model.seen.length, set.count()], [0, 193, 193]);
        assert.deepEqual(reports.warmth.controls, { passed: 6, of: 6 });
        assert.equal(set.journal().some(line => ['leave', 'resend', 'miss'].includes(line.kind)), false);
    });

    it('keeps a request without an answer as a miss when told to', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models(n => (n === 40 ? said('{}', 'claude-sonnet-5-6') : null));
        const first = await set.go(model);
        assert.equal(first.reports['charts-romance'].stop, 'identity');
        assert.match(first.lines.join('\n'), /claude-opus-5-6 was asked and "claude-sonnet-5-6" answered/);
        const second = await set.go(model, ['--miss', '40'], { limit: 60 });
        const { rows, passed, of } = second.reports['charts-romance'];
        assert.deepEqual([rows.length, passed, of], [10, 9, 10]);
        assert.equal(set.count(), 60);
        assert.match(set.read('results.md'), /asked claude-code\/claude-opus-5-6, answered claude-sonnet-5-6: 1/);
    });

    for (const [name, spoil, stop] of [
        ['an answer that names no model', () => said('{}', null), 'identity'],
        ['the writer in place of the judge', () => said(verdict(false), 'claude-opus-5-6'), 'identity'],
        ['a lost connection', () => { throw new TypeError('fetch failed'); }, 'uncertain'],
        ['an answer that is not whole JSON', () => ({ ok: true, status: 200, text: async () => '{"model":' }), 'malformed'],
    ]) {
        it(`stops at ${name}, which stays counted`, async t => {
            const set = place(t);
            await set.go(null, ['--prepare']);
            const model = models(spoil);
            const { reports, exitCode } = await set.go(model);
            assert.deepEqual([exitCode, reports.testimony.stop, model.seen.length, set.count()], [1, stop, 1, 1]);
            await set.go(null);
            assert.equal(set.count(), 1);
        });
    }

    it('leaves a case whose judge missed a control only when told to, and says so', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models(n => (n === 1 ? said('{"answers":{"q1":{"answer":"yes","why":"\\"I never lit the lamp that night.\\" agrees.","suggestion":""}}}', 'claude-sonnet-5-6') : null));
        const first = await set.go(model);
        assert.deepEqual([first.halted, first.reports.testimony.stop], ['testimony', 'control']);
        const sent = model.seen.length;
        await set.go(null);
        // The writer mock goes by order, so it is moved past the five hearings that were never asked for.
        const next = models();
        for (let at = 0; at < 5; at++) await next.fetchImpl('', { body: JSON.stringify({ model: WRITER, messages: [{ content: '' }] }) });
        const left = await set.go(next, ['--leave', 'testimony']);
        assert.deepEqual([left.exitCode, left.halted, left.reports.testimony.complete], [1, null, false]);
        assert.equal(set.count(), sent + 157);
        assert.match(set.read('results.md'), /all five patterns\n\nNOT MEASURED IN FULL/);
        assert.equal(left.reports.scenes.complete, true);
    });

    it('sends nothing when the count or the journal is missing, unreadable or at odds', async t => {
        const set = place(t);
        await assert.rejects(set.go(null), /does not exist/);
        await set.go(null, ['--prepare']);
        await assert.rejects(set.go(null, ['--prepare']), /prepared once/);
        await set.go(models(), [], { limit: 3 });
        const [journal, count] = [set.files.journal, set.files.count].map(file => fs.readFileSync(file, 'utf8'));
        const spoiled = async (file, text, words) => {
            if (text === null) fs.rmSync(file);
            else fs.writeFileSync(file, text);
            await assert.rejects(set.go(null), words);
            fs.writeFileSync(set.files.journal, journal);
            fs.writeFileSync(set.files.count, count);
        };
        await spoiled(set.files.count, null, /count file .* is missing/);
        await spoiled(set.files.count, 'three', /cannot be read/);
        await spoiled(set.files.count, '{"count":-1}', /holds no count/);
        await spoiled(set.files.count, '{"count":0}', /says 0 and the journal holds 3/);
        await spoiled(set.files.count, '{"count":4}', /says 4 and the journal holds 3/);
        await spoiled(set.files.journal, null, /journal .* is missing/);
        await spoiled(set.files.journal, journal.slice(0, -20), /cut off/);
        await spoiled(set.files.journal, journal.split('\n').toSpliced(1, 2).join('\n'), /do not follow|belongs to no request/);
        fs.writeFileSync(set.files.lock, `${process.pid}\n`);
        await assert.rejects(set.go(null), /Another run of this set is going/);
        fs.writeFileSync(set.files.lock, '');
        await assert.rejects(set.go(null), /cannot be known/);
        fs.rmSync(set.files.lock);
        await set.go(null, [], { limit: 3 });
        fs.renameSync(set.out, `${set.out}-lost`);
        await assert.rejects(set.go(null), /does not exist/);
        await assert.rejects(set.go(null, ['--prepare']), /exists already/);
        assert.equal(fs.readFileSync(set.files.count, 'utf8'), count);
    });

    it('stops when the count goes while it runs, and counts a request it was cut off in', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models(n => { if (n === 3) fs.rmSync(set.files.count); return null; });
        const first = await set.go(model);
        assert.deepEqual([first.reports.testimony.stop, model.seen.length], ['count', 3]);
        fs.writeFileSync(set.files.count, '{"count":3}');

        // The run ended after it wrote the request down and before it counted it.
        const { hash, messages, ...rest } = set.asks()[2];
        fs.appendFileSync(set.files.journal, `${JSON.stringify({ ...rest, hash, messages, n: 4, at: 3 })}\n`);
        fs.writeFileSync(set.files.lock, '4194304\n');
        const second = await set.go(null);
        assert.equal(set.count(), 4);
        assert.equal(second.exitCode, 1);
        assert.equal(second.reports.testimony.stop, 'changed');
    });

    it('sends nothing when an input changed or a name of the other provider is about', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        await assert.rejects(set.go(null, [], { env: { ...ENV, BK_EVAL_GOOGLE_CARD: '/nowhere' } }), /unset/);
        await assert.rejects(set.go(null, [], { env: {} }), /Set BK_EVAL_URL and BK_EVAL_KEY/);
        fs.appendFileSync(set.inputs[1].path, ' ');
        await assert.rejects(set.go(null), /is not the file this set was planned with/);
        fs.rmSync(set.inputs[1].path);
        await assert.rejects(set.go(null), /missing or cannot be read/);
        assert.equal(set.count(), 0);
    });

    for (const status of [307, 308]) {
        it(`counts what really arrives: a ${status} answer is not followed`, async t => {
            const set = place(t);
            await set.go(null, ['--prepare']);
            let arrived = 0;
            const server = http.createServer((request, response) => {
                arrived += 1;
                request.resume();
                response.writeHead(status, { Location: `/v1/again/${arrived}` }).end();
            }).listen(0, '127.0.0.1');
            t.after(() => server.close());
            await once(server, 'listening');
            const options = { fetchImpl: fetch, env: { ...ENV, BK_EVAL_URL: `http://127.0.0.1:${server.address().port}/v1` } };
            const first = await set.go(null, [], options);
            assert.deepEqual([arrived, set.count(), first.exitCode, first.reports.testimony.stop], [1, 1, 1, 'uncertain']);
            const second = await set.go(null, [], options);
            assert.deepEqual([arrived, set.count(), second.reports.testimony.stop], [1, 1, 'unanswered']);
        });
    }

    it('never lets the judge see that a question is a control, or what its answer should be', async t => {
        const set = place(t);
        await set.go(null, ['--prepare']);
        const model = models();
        const { reports } = await set.go(model);
        const names = SET.flatMap(({ id }) => (reports[id].about?.controls ?? []).map(control => control.name));
        assert.equal(names.length, 11 + 6 + 9 + 5);
        assert.ok(names.includes('absent-action'), 'our own records keep the readable names');
        const steps = set.asks().map(ask => ask.step);
        const prompts = set.asks().filter(ask => ask.role === 'judge').map(ask => ({ step: ask.step, text: ask.messages.map(message => message.content).join('\n') }));
        assert.equal(prompts.length, 193 - 63);
        for (const { step, text } of prompts) {
            const told = [/control/i, /probe/i, /\beval\b/i, /\bidle\b/i, /expected/i].filter(word => word.test(text)).map(String);
            told.push(...[...names, ...steps].filter(name => text.includes(name)));
            for (const [, id] of text.matchAll(/"sceneId":\s*"([^"]*)"/g)) if (!/^[cr]\d+s\d+$/.test(id)) told.push(id);
            assert.deepEqual(told, [], step);
        }
        assert.ok(prompts.filter(({ step, text }) => step.includes('control') && text.includes('"sceneId"')).length === 5);
        // What was sent is what was kept: nothing else of ours goes along.
        assert.deepEqual(model.seen.map(({ text }) => text), set.asks().map(ask => ask.messages.at(-1).content));
    });

    for (const [name, at, content, finish] of [
        ['an empty', 1, '', 'stop'],
        ['a cut-off', 3, '{"answer', 'length'],
        ['a cut-off', 9, '{"answers":{"q1":{', 'length'],
    ]) {
        it(`may ask a control again after ${name} answer (request ${at}), only when told to, and counts it`, async t => {
            const set = place(t);
            await set.go(null, ['--prepare']);
            const model = models(n => (n === at ? said(content, 'claude-sonnet-5-6', finish) : null));
            const first = await set.go(model);
            assert.deepEqual([first.halted, first.reports.testimony.stop, set.count()], ['testimony', 'control', at]);
            assert.match(first.lines.join('\n'), new RegExp(`--resend ${at} `));
            await set.go(null);
            await assert.rejects(set.go(null, ['--miss', String(at)]), /Nothing was sent/);
            assert.equal(set.count(), at);
            // At the limit it stays unsent, however it was decided.
            const full = await set.go(null, ['--resend', String(at)], { limit: at });
            assert.deepEqual([full.reports.testimony.stop, set.count()], ['budget', at]);
            const next = await set.go(model);
            assert.deepEqual([next.exitCode, next.reports.testimony.controls.passed, set.count(), model.seen.length], [0, 11, 194, 194]);
            assert.equal(set.asks()[at].hash, set.asks()[at - 1].hash);
            await assert.rejects(set.go(null, ['--resend', String(at)]), /Nothing was sent/);
        });
    }

    for (const [name, at, content, finish] of [
        ['a readable wrong answer', 1, '{"answers":{"q1":{"answer":"yes","why":"\\"I never lit the lamp that night.\\" agrees.","suggestion":""}}}', 'stop'],
        ['a wrong answer that broke off after its yes or no', 1, '{"answers":{"q1":{"answer":"yes","why":"It', 'length'],
        ['a cut-off answer about a sample', 10, '{"answer', 'length'],
    ]) {
        it(`never asks the judge again after ${name}`, async t => {
            const set = place(t);
            await set.go(null, ['--prepare']);
            const first = await set.go(models(n => (n === at ? said(content, 'claude-sonnet-5-6', finish) : null)), [], { limit: 12 });
            assert.doesNotMatch(first.lines.join('\n'), new RegExp(`--resend ${at} `));
            const before = set.journal();
            await assert.rejects(set.go(null, ['--resend', String(at)]), /Nothing was sent/);
            assert.deepEqual(set.journal(), before);
        });
    }

    it('lets only one of several new starts take over an old lock', async t => {
        const { out } = place(t);
        const rounds = 20;
        for (let n = 0; n < rounds; n++) fs.writeFileSync(`${out}-${n}.lock`, '4194304\n');
        const start = Date.now() + 4000;
        const code = `
            import { takeLock } from ${JSON.stringify(new URL('../scripts/boxes-and-kitties-eval-kamige-set.js', import.meta.url).href)};
            const won = [];
            for (let n = 0; n < ${rounds}; n++) {
                while (Date.now() < ${start} + n * 40);
                try { takeLock(${JSON.stringify(out)} + '-' + n + '.lock'); won.push(n); } catch {}
            }
            console.log(JSON.stringify(won));
            // Alive until every other start has tried, as a real run would be.
            while (Date.now() < ${start} + ${rounds} * 40 + 500);
        `;
        const run = promisify(execFile);
        const wins = await Promise.all(Array.from({ length: 3 }, () => run(process.execPath, ['--input-type=module', '-e', code])));
        assert.deepEqual(wins.flatMap(({ stdout }) => JSON.parse(stdout)).sort((a, b) => a - b), Array.from({ length: rounds }, (_, n) => n));

        // A takeover that was cut off is not guessed about.
        const lock = `${out}.lock`;
        fs.writeFileSync(lock, '4194304\n');
        fs.writeFileSync(`${lock}.taking`, '');
        assert.throws(() => takeLock(lock), /Nothing was sent.*being taken over/);
        fs.rmSync(`${lock}.taking`);
        takeLock(lock)();
        assert.equal(fs.existsSync(lock) || fs.existsSync(`${lock}.taking`), false);
    });

    describe('after an earlier run', () => {
        /** A first run that stopped after two requests, kept as it was. */
        const first = set => {
            const out = `${set.out}-first`;
            fs.mkdirSync(out);
            const lines = [{ kind: 'set' }, ...[1, 2].flatMap(n => [{ kind: 'ask', n }, { kind: 'answer', n }]), { kind: 'stop' }];
            fs.writeFileSync(path.join(out, 'journal.jsonl'), `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
            fs.writeFileSync(`${out}.count.json`, '{"count":2}\n');
            return { out, requests: 2, sha256: sha(path.join(out, 'journal.jsonl')), about: 'It stopped at the control agreement.' };
        };

        it('is the run of today: a folder of its own, and the first two requests counted', () => {
            assert.deepEqual([EARLIER.out, EARLIER.requests], ['/tmp/opencode/kit/live/quality-set', 2]);
            assert.equal(parseSetArgs([]).out, '/tmp/opencode/kit/live/quality-set-2');
        });

        it('counts what that run sent towards the same limit, and says so', async t => {
            const set = place(t);
            const earlier = first(set);
            const before = [path.join(earlier.out, 'journal.jsonl'), `${earlier.out}.count.json`].map(sha);
            const { lines: dry } = await set.go(null, ['--dry-run'], { earlier });
            assert.match(dry.join('\n'), /sent 2 already, so 225 are left/);
            assert.match(dry.join('\n'), /maximum does not fit/);
            await set.go(null, ['--prepare'], { earlier });
            const model = models();
            const short = await set.go(model, [], { earlier, limit: 50 });
            assert.deepEqual([model.seen.length, set.count(), short.halted], [48, 48, 'charts-both']);
            assert.match(short.lines.join('\n'), /50 of 50 requests used/);
            const whole = await set.go(model, [], { earlier });
            assert.deepEqual([whole.exitCode, model.seen.length, set.count()], [0, 193, 193]);
            const results = set.read('results.md');
            assert.match(results, /195 of 227 requests used: 2 by the first run and 193 here/);
            assert.match(results, /## The first run\n\nIt stopped at the control agreement\./);
            assert.ok(results.includes(earlier.out));
            assert.deepEqual([path.join(earlier.out, 'journal.jsonl'), `${earlier.out}.count.json`].map(sha), before, 'the first run is history');
        });

        /** The small run after two others, with the first results it stands beside. */
        const extraOf = t => {
            const set = place(t);
            const folder = path.dirname(set.out);
            const runs = [first(set)];
            const second = { out: path.join(folder, 'second'), requests: 157, about: 'The whole set.' };
            fs.mkdirSync(second.out);
            const journal = path.join(second.out, 'journal.jsonl');
            fs.writeFileSync(journal, `${[{ kind: 'set' }, ...Array.from({ length: 157 }, (_, n) => ({ kind: 'ask', n: n + 1 }))].map(line => JSON.stringify(line)).join('\n')}\n`);
            fs.writeFileSync(`${second.out}.count.json`, '{"count":157}');
            runs.push({ ...second, sha256: sha(journal) });
            const inputs = Object.entries({
                'first-charts': { passed: 7, of: 10, rows: [] },
                'first-house': { rows: [], about: { controls: [{ name: 'beau-other-voice', expected: 'no', got: 'no', ok: true }, { name: 'beau-own-voice', expected: 'yes', got: 'no', why: 'It sounds too calm for him.', ok: false }] } },
            }).map(([id, data]) => {
                const file = path.join(folder, `${id}.json`);
                fs.writeFileSync(file, JSON.stringify(data));
                return { id, path: file, sha256: sha(file) };
            });
            const seen = [];
            const fetchImpl = async (_url, init) => {
                const { model, messages } = JSON.parse(init.body);
                assert.equal(model, WRITER, 'the judge is asked nothing');
                seen.push(messages);
                const n = seen.length;
                return said(n <= 10 ? echo('scenes', storyBuild({ focus: 'romance' })) : own(HOUSES[Math.floor((n - 11) / 3)]), 'claude-opus-5-6');
            };
            const run = (args = [], options = {}) => set.go({ fetchImpl }, ['--extra', ...args], { inputs, earlier: runs, ...options });
            return { ...set, run, runs, seen, history: () => runs.flatMap(({ out }) => [path.join(out, 'journal.jsonl'), `${out}.count.json`].map(sha)) };
        };

        it('runs the ten charts and nine replies after both runs, asks no judge, and uses saved answers again', async t => {
            const extra = extraOf(t);
            const before = extra.history();
            const { lines: dry } = await extra.run(['--dry-run']);
            assert.match(dry.join('\n'), /Total +19 +19 +19\n.*sent 159 already, so 68 are left/);
            await extra.run(['--prepare']);
            const whole = await extra.run();
            assert.deepEqual([whole.exitCode, extra.seen.length, extra.count()], [0, 19, 19], whole.lines.join('\n'));
            assert.ok(extra.asks().every(ask => ask.role === 'writer'));
            assert.match(whole.lines.join('\n'), /178 of 227 requests used, 159 of them by the runs before/);
            assert.deepEqual([whole.reports.house.verdict, whole.reports.house.controls.of, whole.reports['charts-romance'].about.byFocus.romance.verdict], ['read, not judged', 0, 'pass']);
            const results = extra.read('results.md');
            for (const words of ['178 of 227 requests used: 159 before this run and 19 here', 'First result, before the change: 7 of 10', 'This run, after it: 10 of 10, reaches the mark', '## House voices: read, not judged', 'beau-own-voice: expected yes, got no. It sounds too calm for him.', '9 of 9 keep to them.']) assert.ok(results.includes(words), words);
            for (const { name, raw, reply, line } of whole.reports.house.rows) {
                assert.ok(raw && reply && line, name);
                for (const text of [line, ...raw.split('\n'), ...reply.split('\n')]) assert.ok(results.includes(text), `${name}: ${text}`);
            }
            // The words the model is sent are the ones the set would have sent.
            assert.ok(JSON.stringify(extra.seen[0]).includes('about 170 characters, never more than 200'));
            const again = await extra.run();
            assert.deepEqual([again.exitCode, extra.seen.length, extra.count()], [0, 19, 19], 'nothing is asked for twice');
            assert.deepEqual(extra.history(), before, 'both earlier runs are history');
        });

        it('goes on after a stop, and marks a reply only by the fixed rules', async t => {
            const extra = extraOf(t);
            await extra.run(['--prepare']);
            const lost = await extra.run([], { fetchImpl: async () => { throw new Error('gone'); } });
            assert.deepEqual([lost.exitCode, extra.count(), lost.halted], [1, 1, 'charts-romance']);
            const waiting = await extra.run();
            assert.deepEqual([waiting.exitCode, extra.seen.length], [1, 0], 'nothing is sent again on its own');
            const plain = await extra.run(['--resend', '1'], { fetchImpl: async (_url, init) => said(JSON.stringify(init.body).includes('goal') ? echo('scenes', storyBuild({ focus: 'romance' })) : 'The chair is kept.', 'claude-opus-5-6') });
            assert.equal(extra.count(), 20);
            const broken = plain.reports.house.rows.filter(row => !row.passed).map(row => row.name);
            assert.deepEqual(broken.filter(name => name.startsWith('beau')).length, 3);
            assert.ok(broken.every(name => name.startsWith('beau')), broken.join());
        });

        it('refuses to start when the whole of it does not fit any more', async t => {
            const extra = extraOf(t);
            await extra.run(['--prepare']);
            await assert.rejects(extra.run([], { limit: 177 }), /Nothing was sent\. 159 requests are used and this run could bring them to 178, above the limit of 177/);
            assert.deepEqual([extra.seen.length, extra.count()], [0, 0]);
            await assert.rejects(extra.go(null, [], { earlier: extra.runs }), /another set, with other cases/);
            fs.writeFileSync(`${extra.runs[1].out}.count.json`, '{"count":158}');
            await assert.rejects(extra.run(), /The second run .* no longer as it was left/);
            assert.equal(extra.seen.length, 0);
        });

        it('sends nothing when that run cannot be counted or its folder is asked for again', async t => {
            const set = place(t);
            const earlier = first(set);
            await set.go(null, ['--prepare'], { earlier });
            await assert.rejects(set.go(null, [], { earlier: null }), /another set/);
            await assert.rejects(set.go(null, ['--out', earlier.out], { earlier }), /another set/);
            const [journal, count] = [path.join(earlier.out, 'journal.jsonl'), `${earlier.out}.count.json`];
            for (const [file, text] of [[count, '{"count":3}'], [count, 'two'], [count, null], [journal, '{"kind":"set"}\n'], [journal, null]]) {
                const kept = fs.readFileSync(file);
                if (text === null) fs.rmSync(file);
                else fs.writeFileSync(file, text);
                await assert.rejects(set.go(null, [], { earlier }), /Nothing was sent.*first run/);
                fs.writeFileSync(file, kept);
            }
            assert.equal(set.count(), 0);
        });
    });
});
