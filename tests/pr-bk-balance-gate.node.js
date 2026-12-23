import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
    BALANCE_EXACT_PATHS,
    BALANCE_PATH_PREFIXES,
    BALANCE_TEST_FILES,
    decideBkBalanceRun,
    formatGateSummary,
    isBalanceAffectingPath,
} from '../scripts/pr-bk-balance-gate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'pr-bk-balance-gate.js');

function withTempDir(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-balance-gate-'));
    try {
        return fn(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('isBalanceAffectingPath rejects unrelated paths and sibling prefixes', () => {
    const unrelated = [
        '',
        null,
        undefined,
        'src/endpoints/chats.js',
        'public/scripts/boxes-and-kitties/views/table.js',
        'docs/mewmory.md',
        'src/boxes-and-kitties-extra/x.js',
        'public/scripts/boxes-and-kitties/shared-ui/x.js',
        'tests/boxes-and-kitties-puzzle-solver.node.js',
        '.github/workflows/pr-checks.yml',
    ];
    for (const candidate of unrelated) {
        assert.equal(isBalanceAffectingPath(candidate), false, `expected false for ${String(candidate)}`);
    }
});

test('isBalanceAffectingPath and decideBkBalanceRun match every prefix and exact path', () => {
    for (const prefix of BALANCE_PATH_PREFIXES) {
        const posixPath = `${prefix}nested/sample.js`;
        const winPath = `.\\${posixPath.replaceAll('/', '\\')}`;
        assert.equal(isBalanceAffectingPath(posixPath), true);
        assert.equal(isBalanceAffectingPath(winPath), true);

        const decision = decideBkBalanceRun({ changedPaths: [winPath, posixPath] });
        assert.deepEqual(decision, {
            run: true,
            reason: 'matched-paths',
            matchedPaths: [posixPath],
            files: [...BALANCE_TEST_FILES],
        });
    }

    for (const exactPath of BALANCE_EXACT_PATHS) {
        const winVariant = `./${exactPath}`.replaceAll('/', '\\');
        assert.equal(isBalanceAffectingPath(exactPath), true);
        assert.equal(isBalanceAffectingPath(winVariant), true);

        const decision = decideBkBalanceRun({ changedPaths: [winVariant] });
        assert.equal(decision.run, true);
        assert.equal(decision.reason, 'matched-paths');
        assert.deepEqual(decision.matchedPaths, [exactPath]);
    }

    const utf8Path = 'default/content/boxes-and-kitties/café pack/genre.json';
    const utf8Decision = decideBkBalanceRun({ changedPaths: [`./${utf8Path}`, 'README.md', utf8Path] });
    assert.deepEqual(utf8Decision, {
        run: true,
        reason: 'matched-paths',
        matchedPaths: [utf8Path],
        files: [...BALANCE_TEST_FILES],
    });
});

test('decideBkBalanceRun skips unrelated or empty paths and fails safe when diff is unavailable', () => {
    assert.deepEqual(decideBkBalanceRun({ changedPaths: [] }), {
        run: false,
        reason: 'no-matching-paths',
        matchedPaths: [],
        files: [...BALANCE_TEST_FILES],
    });

    assert.deepEqual(decideBkBalanceRun({
        changedPaths: ['src/endpoints/chats.js', 'public/scripts/boxes-and-kitties/views/table.js'],
    }), {
        run: false,
        reason: 'no-matching-paths',
        matchedPaths: [],
        files: [...BALANCE_TEST_FILES],
    });

    assert.deepEqual(decideBkBalanceRun({
        changedPaths: ['README.md'],
        diffAvailable: false,
    }), {
        run: true,
        reason: 'diff-unavailable',
        matchedPaths: [],
        files: [...BALANCE_TEST_FILES],
    });
});

test('formatGateSummary renders skip, matched-paths truncation, and fail-safe without em dashes', () => {
    const skipped = formatGateSummary(decideBkBalanceRun({ changedPaths: ['README.md'] }));
    assert.match(skipped, /^## Boxes & Kitties balance simulations/m);
    assert.match(skipped, /npm run test:bk-balance/);
    assert.equal(skipped.includes('\u2014'), false);

    const manyPaths = Array.from({ length: 23 }, (_, i) => `src/boxes-and-kitties/file-${String(i).padStart(2, '0')}.js`);
    const matched = formatGateSummary(decideBkBalanceRun({ changedPaths: manyPaths }));
    assert.match(matched, /23 balance-affecting/);
    assert.match(matched, /- \.\.\. and 3 more/);
    for (const file of BALANCE_TEST_FILES) {
        assert.equal(matched.includes(file), true);
    }
    assert.equal(matched.includes('\u2014'), false);

    const failSafe = formatGateSummary(decideBkBalanceRun({ diffAvailable: false }));
    assert.match(failSafe, /HEAD\^1/);
    for (const file of BALANCE_TEST_FILES) {
        assert.equal(failSafe.includes(file), true);
    }
    assert.equal(failSafe.includes('\u2014'), false);
});

test('CLI handles unrelated NUL paths, empty file, matching UTF-8 paths, malformed inputs, and missing file', () => {
    withTempDir((dir) => {
        const runCli = (args, initialOutput = '') => {
            const outputPath = path.join(dir, 'github_output.txt');
            const summaryPath = path.join(dir, 'github_summary.md');
            fs.writeFileSync(outputPath, initialOutput, 'utf8');
            fs.writeFileSync(summaryPath, '', 'utf8');
            const stdout = execFileSync(process.execPath, [GATE_SCRIPT, ...args], {
                encoding: 'utf8',
                env: {
                    ...process.env,
                    GITHUB_OUTPUT: outputPath,
                    GITHUB_STEP_SUMMARY: summaryPath,
                },
            });
            return {
                stdout,
                output: fs.readFileSync(outputPath, 'utf8'),
                summary: fs.readFileSync(summaryPath, 'utf8'),
            };
        };

        const unrelatedFile = path.join(dir, 'unrelated.z');
        fs.writeFileSync(unrelatedFile, 'src/endpoints/chats.js\0docs/mewmory.md\0', 'utf8');
        const unrelatedRes = runCli([unrelatedFile], 'existing_key=keep_me\n');
        assert.equal(unrelatedRes.output, 'existing_key=keep_me\nrun_balance=false\n');
        assert.match(unrelatedRes.summary, /skipped/);
        assert.match(unrelatedRes.summary, /npm run test:bk-balance/);

        const emptyFile = path.join(dir, 'empty.z');
        fs.writeFileSync(emptyFile, '', 'utf8');
        const emptyRes = runCli([emptyFile]);
        assert.equal(emptyRes.output, 'run_balance=false\n');
        assert.match(emptyRes.summary, /skipped/);

        const matchedFile = path.join(dir, 'matched.z');
        fs.writeFileSync(matchedFile, 'README.md\0default/content/boxes-and-kitties/cat café/pack.json\0', 'utf8');
        const matchedRes = runCli([matchedFile]);
        assert.equal(matchedRes.output, 'run_balance=true\n');
        assert.match(matchedRes.summary, /1 balance-affecting/);
        assert.match(matchedRes.summary, /cat café\/pack\.json/);

        const newlineFile = path.join(dir, 'newline.txt');
        fs.writeFileSync(newlineFile, 'README.md\nsrc/boxes-and-kitties/genres.js\n', 'utf8');
        const newlineRes = runCli([newlineFile]);
        assert.equal(newlineRes.output, 'run_balance=true\n');
        assert.match(newlineRes.summary, /HEAD\^1/);

        const truncatedFile = path.join(dir, 'truncated.z');
        fs.writeFileSync(truncatedFile, 'README.md\0src/endpoints/chats.js', 'utf8');
        const truncatedRes = runCli([truncatedFile]);
        assert.equal(truncatedRes.output, 'run_balance=true\n');
        assert.match(truncatedRes.summary, /HEAD\^1/);

        const flagRes = runCli(['--diff-unavailable']);
        assert.equal(flagRes.output, 'run_balance=true\n');
        assert.match(flagRes.summary, /HEAD\^1/);

        const missingRes = runCli([path.join(dir, 'does-not-exist.z')]);
        assert.equal(missingRes.output, 'run_balance=true\n');
        assert.match(missingRes.summary, /HEAD\^1/);
    });
});

test('repository drift guards: paths exist, test files avoid .node.js, package script and workflow match', () => {
    for (const rel of [...BALANCE_TEST_FILES, ...BALANCE_EXACT_PATHS, ...BALANCE_PATH_PREFIXES]) {
        assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), true, `missing on disk: ${rel}`);
    }

    for (const file of BALANCE_TEST_FILES) {
        assert.equal(file.endsWith('.node.js'), false, `balance test must not end with .node.js: ${file}`);
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(
        pkg.scripts['test:bk-balance'],
        'node --test --test-concurrency=1 tests/boxes-and-kitties-balance.sim.js tests/boxes-and-kitties-battle-balance.sim.js tests/boxes-and-kitties-kamige-balance.sim.js',
    );

    const workflow = YAML.parse(fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-checks.yml'), 'utf8'));
    const serverTestsJob = workflow.jobs['run-server-tests'];
    assert.equal(serverTestsJob.strategy?.['fail-fast'], false);
    assert.deepEqual(serverTestsJob.strategy?.matrix?.shard, [1, 2, 3, 4]);
    const steps = serverTestsJob.steps;

    const checkout = steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
    assert.ok(checkout, 'missing checkout step in run-server-tests');
    assert.equal(checkout.with['fetch-depth'], 2);
    assert.equal(checkout.with['persist-credentials'], false);
    assert.equal(checkout.with.ref, undefined);
    assert.equal(checkout.with.repository, undefined);

    const gateIdx = steps.findIndex(step => step.id === 'bk-balance-gate');
    const serverTestsIdx = steps.findIndex(step => step.name === 'Run server tests');
    const balanceSimsIdx = steps.findIndex(step => step.name === 'Run Boxes & Kitties balance simulations');

    assert.ok(gateIdx >= 0, 'missing bk-balance-gate step');
    assert.ok(serverTestsIdx > gateIdx, 'Run server tests must come after bk-balance-gate');
    assert.ok(balanceSimsIdx > serverTestsIdx, 'Run Boxes & Kitties balance simulations must come after Run server tests');

    const gateStep = steps[gateIdx];
    assert.equal(gateStep.if, 'matrix.shard == 1');
    assert.equal(gateStep.shell, 'bash');
    assert.match(gateStep.run, /rev-parse --verify -q HEAD\^1/);
    assert.match(gateStep.run, /diff --name-only --no-renames -z HEAD\^1 HEAD --/);
    assert.match(gateStep.run, /scripts\/pr-bk-balance-gate\.js/);
    assert.match(gateStep.run, /--diff-unavailable/);

    const serverTestsStep = steps[serverTestsIdx];
    assert.equal(serverTestsStep.if, undefined);
    assert.equal(serverTestsStep.run.trim(), 'node scripts/pr-server-test-shards.js run --shard ${{ matrix.shard }} --total 4 --concurrency 2');

    const balanceSimsStep = steps[balanceSimsIdx];
    assert.equal(balanceSimsStep.if, 'matrix.shard == 1 && steps.bk-balance-gate.outputs.run_balance == \'true\'');
    assert.equal(balanceSimsStep.run.trim(), 'npm run test:bk-balance');
});
