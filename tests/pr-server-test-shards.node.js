import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
    ADVISORY_WEIGHTS,
    DEFAULT_CONCURRENCY,
    DEFAULT_FILE_WEIGHT,
    DEFAULT_SHARD_TOTAL,
    compareCodePoints,
    discoverServerTestFiles,
    formatShardSummary,
    planServerTestShards,
    selectServerTestShard,
    weightForServerTestFile,
} from '../scripts/pr-server-test-shards.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARD_SCRIPT = path.join(REPO_ROOT, 'scripts', 'pr-server-test-shards.js');

function withTempDir(fn, prefix = 'pr-server-test-shards-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return fn(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function runCli(args, env = {}) {
    const childEnv = { ...process.env, ...env };
    delete childEnv.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, [SHARD_SCRIPT, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        windowsHide: true,
        env: childEnv,
    });
}

test('live tests/*.node.js partition is complete, disjoint, balanced, and deterministic', () => {
    const live = discoverServerTestFiles();
    assert.ok(live.length > 0);
    assert.deepEqual(live, [...live].sort(compareCodePoints));

    const plan = planServerTestShards({ files: live, total: DEFAULT_SHARD_TOTAL });
    assert.equal(plan.total, 4);
    assert.equal(plan.totalFiles, live.length);

    const seen = [];
    for (let shard = 1; shard <= 4; shard++) {
        const selected = selectServerTestShard(plan, shard);
        assert.equal(selected.shard, shard);
        assert.ok(selected.files.length > 0, `shard ${shard} must be non-empty`);
        seen.push(...selected.files);
    }

    assert.equal(seen.length, live.length);
    assert.equal(new Set(seen).size, live.length);
    assert.deepEqual([...seen].sort(compareCodePoints), live);

    const weights = plan.shards.map(s => s.weight);
    assert.ok(
        Math.max(...weights) - Math.min(...weights) <= DEFAULT_FILE_WEIGHT,
        `expected balanced weights within ${DEFAULT_FILE_WEIGHT}, got ${weights.join('/')}`,
    );

    const reversed = [...live].reverse();
    const rotated = [...live.slice(17), ...live.slice(0, 17)];
    assert.deepEqual(planServerTestShards({ files: reversed, total: 4 }), plan);
    assert.deepEqual(planServerTestShards({ files: rotated, total: 4 }), plan);
});

test('LPT spreads heavyweight files across shards and schedules them first within each shard', () => {
    const heavy = ['h1.node.js', 'h2.node.js', 'h3.node.js', 'h4.node.js'];
    const light = Array.from({ length: 20 }, (_, i) => `light-${String(i).padStart(2, '0')}.node.js`);
    const weights = Object.fromEntries(heavy.map(name => [name, 30]));

    const plan = planServerTestShards({ files: [...light, ...heavy], total: 4, weights });
    for (let i = 0; i < 4; i++) {
        assert.equal(plan.shards[i].files[0], heavy[i], `shard ${i + 1} should start with ${heavy[i]}`);
        assert.equal(plan.shards[i].files.length, 6);
        assert.equal(plan.shards[i].weight, 30 + 5 * DEFAULT_FILE_WEIGHT);
    }
});

test('removed or renamed advisory keys are ignored and unknown files use DEFAULT_FILE_WEIGHT', () => {
    const weights = {
        ...ADVISORY_WEIGHTS,
        'nonexistent-deleted-suite.node.js': 999,
        'renamed-suite.node.js': 500,
    };
    const files = [
        'alpha-unknown.node.js',
        'beta-unknown.node.js',
        'gamma-unknown.node.js',
        'delta-unknown.node.js',
    ];

    for (const file of files) {
        assert.equal(weightForServerTestFile(file, weights), DEFAULT_FILE_WEIGHT);
    }

    const plan = planServerTestShards({ files, total: 4, weights });
    assert.equal(plan.totalFiles, 4);
    assert.equal(plan.totalWeight, 4 * DEFAULT_FILE_WEIGHT);
    assert.deepEqual(
        plan.shards.flatMap(s => s.files).sort(compareCodePoints),
        [...files].sort(compareCodePoints),
    );
});

test('discoverServerTestFiles filters dotfiles, non-.node.js files, and directories', () => {
    withTempDir((dir) => {
        fs.writeFileSync(path.join(dir, 'a.node.js'), '', 'utf8');
        fs.writeFileSync(path.join(dir, 'b with spaces.node.js'), '', 'utf8');
        fs.writeFileSync(path.join(dir, '.hidden.node.js'), '', 'utf8');
        fs.writeFileSync(path.join(dir, 'foo.sim.js'), '', 'utf8');
        fs.writeFileSync(path.join(dir, 'bar.test.js'), '', 'utf8');
        fs.mkdirSync(path.join(dir, 'dir.node.js'));

        assert.deepEqual(discoverServerTestFiles(dir), ['a.node.js', 'b with spaces.node.js']);
    });
});

test('discoverServerTestFiles includes valid symlinks and ignores dangling symlinks', () => {
    withTempDir((dir) => {
        const target = path.join(dir, 'real-target.txt');
        fs.writeFileSync(target, 'export {};\n', 'utf8');

        const validLink = path.join(dir, 'valid-link.node.js');
        const danglingLink = path.join(dir, 'dangling-link.node.js');

        try {
            fs.symlinkSync(target, validLink);
            fs.symlinkSync(path.join(dir, 'missing-target.node.js'), danglingLink);
        } catch (error) {
            if (error.code === 'EPERM' || error.code === 'ENOSYS') {
                return;
            }
            throw error;
        }

        assert.deepEqual(discoverServerTestFiles(dir), ['valid-link.node.js']);
    });
});

test('discoverServerTestFiles rejects filenames with glob metacharacters', () => {
    withTempDir((dir) => {
        fs.writeFileSync(path.join(dir, 'ok.node.js'), '', 'utf8');
        fs.writeFileSync(path.join(dir, 'docs-[slug].node.js'), '', 'utf8');

        assert.throws(
            () => discoverServerTestFiles(dir),
            /glob metacharacters/i,
        );
    });
});

test('planServerTestShards and selectServerTestShard validate inputs', () => {
    assert.throws(() => planServerTestShards({ files: ['a.node.js'], total: 0 }), RangeError);
    assert.throws(() => planServerTestShards({ files: ['a.node.js'], total: -2 }), RangeError);
    assert.throws(() => planServerTestShards({ files: ['a.node.js'], total: 1.5 }), RangeError);

    const plan = planServerTestShards({ files: ['a.node.js', 'b.node.js'], total: 2 });
    assert.throws(() => selectServerTestShard(plan, 0), RangeError);
    assert.throws(() => selectServerTestShard(plan, 3), RangeError);
    assert.throws(() => selectServerTestShard(plan, 1.5), RangeError);
});

test('formatShardSummary formats British-English Markdown without em dashes', () => {
    const summary = formatShardSummary({
        shard: 2,
        total: 4,
        fileCount: 147,
        totalFiles: 587,
        shardWeight: 374,
        totalWeight: 1496,
        concurrency: DEFAULT_CONCURRENCY,
    });

    assert.match(summary, /^## Server tests \(shard 2\/4\)$/m);
    assert.match(summary, /147 of 587/);
    assert.match(summary, /--test-concurrency=2/);
    assert.match(summary, /374 of 1496/);
    assert.equal(summary.includes('\u2014'), false);
});

test('CLI list, summary, and run end-to-end behaviour', () => {
    withTempDir((dir) => {
        const files = [
            'pass-one.node.js',
            'pass two.node.js',
            'pass-three.node.js',
            'pass-four.node.js',
        ];
        for (const name of files) {
            fs.writeFileSync(
                path.join(dir, name),
                'import assert from \'node:assert/strict\';\nimport test from \'node:test\';\ntest(\'ok\', () => { assert.equal(1, 1); });\n',
                'utf8',
            );
        }

        const listed = [];
        for (let shard = 1; shard <= 4; shard++) {
            const out = execFileSync(
                process.execPath,
                [SHARD_SCRIPT, 'list', '--shard', String(shard), '--total', '4', '--dir', dir, '--zero'],
                { encoding: 'utf8', cwd: REPO_ROOT },
            );
            assert.ok(out.endsWith('\0'));
            const parts = out.slice(0, -1).split('\0');
            listed.push(...parts);
        }
        assert.deepEqual(
            listed.sort(compareCodePoints),
            files.map(name => path.join(path.resolve(dir), name)).sort(compareCodePoints),
        );

        const summaryRes = runCli(['summary', '--total', '4', '--dir', dir]);
        assert.equal(summaryRes.status, 0);
        assert.match(summaryRes.stdout, /shard 1\/4:/);
        assert.match(summaryRes.stdout, /shard 4\/4:/);

        const summaryFile = path.join(dir, 'step-summary.md');
        fs.writeFileSync(summaryFile, '# Existing heading\n\n', 'utf8');
        const runRes = runCli(
            ['run', '--shard', '1', '--total', '2', '--concurrency', '2', '--dir', dir],
            { GITHUB_STEP_SUMMARY: summaryFile },
        );
        assert.equal(runRes.status, 0, runRes.stderr);
        assert.match(runRes.stdout, /pass 2/);
        const writtenSummary = fs.readFileSync(summaryFile, 'utf8');
        assert.match(writtenSummary, /^# Existing heading/m);
        assert.match(writtenSummary, /^## Server tests \(shard 1\/2\)$/m);
        assert.match(writtenSummary, /2 of 4/);

        fs.writeFileSync(
            path.join(dir, 'z-failing.node.js'),
            'import assert from \'node:assert/strict\';\nimport test from \'node:test\';\ntest(\'fails\', () => { assert.equal(1, 2); });\n',
            'utf8',
        );
        const failRes = runCli(['run', '--shard', '1', '--total', '1', '--concurrency', '2', '--dir', dir]);
        assert.notEqual(failRes.status, 0);
    });
});

test('CLI rejects empty directories, glob-metacharacter paths, and invalid arguments', () => {
    withTempDir((emptyDir) => {
        const emptySummary = runCli(['summary', '--total', '4', '--dir', emptyDir]);
        assert.notEqual(emptySummary.status, 0);

        const emptyRun = runCli(['run', '--shard', '1', '--total', '4', '--dir', emptyDir]);
        assert.notEqual(emptyRun.status, 0);
    });

    withTempDir((globParent) => {
        const globDir = path.join(globParent, 'dir-[glob]');
        fs.mkdirSync(globDir);
        fs.writeFileSync(
            path.join(globDir, 'sample.node.js'),
            'import test from \'node:test\';\ntest(\'ok\', () => {});\n',
            'utf8',
        );
        const globRun = runCli(['run', '--shard', '1', '--total', '1', '--dir', globDir]);
        assert.notEqual(globRun.status, 0);
        assert.match(globRun.stderr, /glob metacharacters/i);
    });

    for (const badArgs of [
        ['run', '--shard', '0'],
        ['run', '--shard', '5', '--total', '4'],
        ['run', '--shard', '1abc'],
        ['run', '--shard', '1', '--concurrency', '0'],
        ['run'],
        ['unknown-subcommand'],
    ]) {
        const res = runCli(badArgs);
        assert.notEqual(res.status, 0, `expected failure for ${badArgs.join(' ')}`);
    }
});

test('pr-checks.yml run-server-tests matrix matches sharding CLI contract', () => {
    const workflow = YAML.parse(
        fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-checks.yml'), 'utf8'),
    );
    const job = workflow.jobs['run-server-tests'];
    assert.equal(job.name, '✅ Run Server Tests on PR (${{ matrix.shard }}/4)');
    assert.equal(job.strategy?.['fail-fast'], false);
    assert.deepEqual(job.strategy?.matrix?.shard, [1, 2, 3, 4]);

    const setupBun = job.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('oven-sh/setup-bun@'));
    assert.ok(setupBun, 'missing Setup Bun step');
    assert.equal(String(setupBun.with?.['bun-version']), '1.4.3');

    const serverTestsStep = job.steps.find(step => step.name === 'Run server tests');
    assert.ok(serverTestsStep, 'missing Run server tests step');
    assert.equal(
        serverTestsStep.run.trim(),
        'node scripts/pr-server-test-shards.js run --shard ${{ matrix.shard }} --total 4 --concurrency 2',
    );
});
