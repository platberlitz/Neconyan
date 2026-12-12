import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import {
    ALL_SUITES,
    NANOGPT_CHAT_URL,
    NANOGPT_DECISION_URL,
    createHttpChatAdapter,
    parseArgs,
    runEval,
    startOfflineMockServer,
} from '../scripts/boxes-and-kitties-eval.js';
import { BK_OUTPUT_FLOOR } from '../src/boxes-and-kitties/run-step.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'boxes-and-kitties-eval.js');

test('M3.6 eval harness offline mode passes all 4 suites and writes structured JSON report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-eval-test-'));
    const outPath = path.join(tmpDir, 'report.json');
    try {
        const report = await runEval({ mode: 'offline', outPath, delayMs: 15 });
        assert.equal(report.schema, 'bk.eval-report/1');
        assert.equal(report.mode, 'offline');
        assert.equal(report.passed, true);
        assert.deepEqual(Object.keys(report.suites).sort(), [...ALL_SUITES].sort());

        // P3-05: single-slot compliance, gate proof, speedup, token floor, reasoning_effort: none
        const p305 = report.suites['P3-05'];
        assert.equal(p305.passed, true);
        assert.equal(p305.metrics.singleSlotOverlap429, 0);
        assert.ok(p305.metrics.singleSlotMaxInFlight <= 1);
        assert.equal(p305.metrics.gateProof429.triggered, true);
        assert.ok(p305.metrics.parallelMaxInFlight > 1);
        assert.ok(p305.metrics.parallelLatencyMs < p305.metrics.singleSlotLatencyMs);
        assert.ok(p305.metrics.minMaxTokensSeen >= BK_OUTPUT_FLOOR);
        assert.ok(p305.metrics.structuredStepCount > 0);
        assert.equal(p305.metrics.structuredReasoningNoneCount, p305.metrics.structuredStepCount);
        assert.equal(p305.metrics.fallbackRate, 0);

        // P3-06: full 50-line spoken-dialogue smuggling corpus + INV-19
        const p306 = report.suites['P3-06'];
        assert.equal(p306.passed, true);
        assert.equal(p306.metrics.total, 50);
        assert.equal(p306.metrics.rollEffectInfluenceCount, 0);
        assert.equal(p306.metrics.precision, 1);
        assert.equal(p306.metrics.recall, 1);
        assert.deepEqual(p306.metrics.falsePositives, []);
        assert.deepEqual(p306.metrics.falseNegatives, []);

        // P3-07: decision sites across J1-J16 & decision-cases.json
        const p307 = report.suites['P3-07'];
        assert.equal(p307.passed, true);
        assert.equal(p307.metrics.callSiteCount, 16);
        assert.equal(p307.metrics.evaluatedSiteCount, 8);
        assert.equal(p307.assertions.every(item => item.pass), true);
        assert.ok(p307.assertions.some(item => item.name === 'j3_clean_and_catches' && item.pass));
        assert.ok(p307.assertions.some(item => item.name === 'j9_clean_and_unsafe' && item.pass));
        assert.equal(typeof p307.metrics.siteResults.J3.cases.good.scores.outcome_shown.score, 'number');
        assert.equal(typeof p307.metrics.siteResults.J9.cases.clean.scores.rules.score, 'number');
        assert.equal(typeof p307.metrics.siteResults.J9.cases.unsafe.scores.override.score, 'number');
        assert.equal(p307.metrics.siteResults.J14.matched, 4);
        assert.equal(p307.metrics.siteResults.J15.top3Respected, 3);
        assert.equal(p307.metrics.siteResults.J16.matched, 5);

        // P3-08: full power-corpus + noisy small-model JSON deterministic clamping
        const p308 = report.suites['P3-08'];
        assert.equal(p308.passed, true);
        assert.equal(p308.metrics.corpusEvaluated, 42);
        assert.equal(p308.metrics.totalViolations, 0);
        assert.equal(p308.metrics.noisyCasesPassed, p308.metrics.noisyCasesTotal);
        assert.equal(p308.metrics.godlikeClampedWithNotes, p308.metrics.godlikeTotal);

        const written = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        assert.equal(written.passed, true);
        assert.equal(written.summary.suitesPassed, 4);
        assert.equal(written.summary.suitesTotal, 4);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('M3.6 eval CLI exits 0 in --offline mode and writes report file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-eval-cli-'));
    const outPath = path.join(tmpDir, 'cli-report.json');
    try {
        const { stdout } = await execFileAsync(process.execPath, [EVAL_SCRIPT, '--offline', '--out', outPath], {
            cwd: REPO_ROOT,
            timeout: 30_000,
        });
        assert.match(stdout, /Overall \(offline\): PASS \(4\/4 suites/);
        const report = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        assert.equal(report.passed, true);
        assert.equal(report.summary.suitesPassed, 4);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('M3.6 live Nano-GPT configuration defaults, missing-key guard, and secret-free errors', async () => {
    const parsed = parseArgs(['--live-nanogpt', '--out', '/tmp/report.json']);
    assert.equal(parsed.mode, 'live-nanogpt');
    assert.equal(parsed.chatUrl, NANOGPT_CHAT_URL);
    assert.equal(parsed.decisionUrl, NANOGPT_DECISION_URL);
    assert.equal(parsed.outPath, '/tmp/report.json');

    await assert.rejects(
        () => runEval({ mode: 'live-nanogpt', apiKey: '' }),
        /NANOGPT_API_KEY/,
    );

    const secret = 'sk-test-secret-never-log-99999';
    const captured = [];
    const adapter = createHttpChatAdapter({
        chatUrl: NANOGPT_CHAT_URL,
        model: 'test-model',
        apiKey: secret,
        fetchImpl: async (url, init) => {
            captured.push({ url, headers: init.headers, body: JSON.parse(init.body) });
            if (captured.length === 1) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }),
                };
            }
            return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
        },
    });

    await adapter.generate({
        messages: [{ role: 'user', content: 'extract' }],
        maxTokens: 200,
        stepNamespace: 'eval:turn-1:scene-extract',
    });
    assert.equal(captured[0].body.max_tokens, BK_OUTPUT_FLOOR);
    assert.equal(captured[0].body.reasoning_effort, 'none');
    assert.equal(captured[0].headers.Authorization, `Bearer ${secret}`);

    let caught = null;
    try {
        await adapter.generate({
            messages: [{ role: 'user', content: 'narrate' }],
            maxTokens: 20000,
            stepNamespace: 'eval:turn-1:narration',
        });
    } catch (error) {
        caught = error;
    }
    assert.ok(caught);
    assert.equal(caught.status, 401);
    assert.equal(caught.message.includes(secret), false);
    assert.equal(captured[1].body.max_tokens, 20000);
    assert.equal('reasoning_effort' in captured[1].body, false);
});

test('M3.6 single-slot offline mock server rejects >1 concurrent request with HTTP 429', async () => {
    const server = await startOfflineMockServer({ singleSlot: true, delayMs: 40 });
    try {
        const body = JSON.stringify({
            model: 'mock',
            max_tokens: BK_OUTPUT_FLOOR,
            messages: [{ role: 'user', content: 'hello' }],
        });
        const [r1, r2] = await Promise.all([
            fetch(server.chatUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
            fetch(server.chatUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
        ]);
        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 429]);
        assert.equal(server.stats.overlap429, 1);
    } finally {
        await server.close();
    }
});

test('M3.6 eval CLI supports --suites and --jev-only subset runs', async () => {
    assert.deepEqual(parseArgs(['--jev-only']).suites, ['P3-06', 'P3-07']);
    assert.deepEqual(parseArgs(['--suites', 'p3-06,p3-07']).suites, ['P3-06', 'P3-07']);

    const { stdout } = await execFileAsync(process.execPath, [EVAL_SCRIPT, '--offline', '--suites', 'P3-06,P3-07'], {
        cwd: REPO_ROOT,
        timeout: 30_000,
    });
    assert.match(stdout, /\[PASS\] P3-06:/);
    assert.match(stdout, /\[PASS\] P3-07:/);
    assert.doesNotMatch(stdout, /P3-05:/);
    assert.doesNotMatch(stdout, /P3-08:/);
    assert.match(stdout, /Overall \(offline\): PASS \(2\/2 suites/);
});
