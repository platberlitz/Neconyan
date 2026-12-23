import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SHARD_TOTAL = 4;
export const DEFAULT_CONCURRENCY = 2;
export const DEFAULT_FILE_WEIGHT = 2;
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TESTS_DIRECTORY = path.join(REPO_ROOT, 'tests');

// Advisory runtime weights (roughly seconds) for known heavyweight suites.
// Missing or renamed keys are silently ignored so future test edits never break CI.
export const ADVISORY_WEIGHTS = Object.freeze({
    'notebooks-editor-bundle.node.js': 45,
    'data-root-server.node.js': 40,
    'data-root-owner.node.js': 35,
    'data-identity-transaction.node.js': 30,
    'termux-handoff.node.js': 25,
    'interface-locale-catalogue.node.js': 25,
    'mewmory.node.js': 25,
    'locale-scoped-keys.node.js': 20,
    'locale-scoped-pipeline.node.js': 20,
    'boxes-and-kitties-puzzle-solver.node.js': 20,
    'scratchpad.node.js': 20,
    'roleplay-world-info.node.js': 18,
    'crash-diagnostics.node.js': 18,
    'security-files-fixes.node.js': 18,
    'boxes-and-kitties-battle.node.js': 15,
    'generation-profiles.node.js': 14,
    'quick-image-gen.node.js': 14,
    'roleplay-workflow.node.js': 14,
    'server-admin-zip-update.node.js': 14,
    'launcher-home-fallback.node.js': 12,
    'host-check-upgrade.node.js': 12,
    'ios-bootstrap.node.js': 12,
    'server-out-of-memory.node.js': 12,
    'android-native-start.node.js': 10,
    'android-native-thread.node.js': 10,
    'android-data-rescue.node.js': 10,
    'android-tombstone.node.js': 10,
    'android-apk-update.node.js': 10,
});

const GLOB_META_NAME_RE = /[*?[\]{}\\]/;
const GLOB_META_PATH_RE = /[*?[\]{}]/;

function isRegularFile(fullPath) {
    try {
        return fs.statSync(fullPath).isFile();
    } catch {
        return false;
    }
}

function isSameDirectory(a, b) {
    return path.relative(path.resolve(a), path.resolve(b)) === '';
}

function hasGlobMetacharacters(filePath) {
    return GLOB_META_PATH_RE.test(filePath) || (process.platform !== 'win32' && filePath.includes('\\'));
}

export function compareCodePoints(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
}

export function discoverServerTestFiles(testsDir = TESTS_DIRECTORY) {
    const entries = fs.readdirSync(testsDir, { withFileTypes: true });
    const files = [];

    for (const entry of entries) {
        if (entry.name.startsWith('.') || !entry.name.endsWith('.node.js')) {
            continue;
        }
        const isFile = entry.isFile()
            || (entry.isSymbolicLink() && isRegularFile(path.join(testsDir, entry.name)));
        if (!isFile) {
            continue;
        }
        if (GLOB_META_NAME_RE.test(entry.name)) {
            throw new Error(`Server test filename contains glob metacharacters that Node --test may skip: ${entry.name}`);
        }
        files.push(entry.name);
    }

    return files.sort(compareCodePoints);
}

export function weightForServerTestFile(
    filePath,
    weights = ADVISORY_WEIGHTS,
    defaultWeight = DEFAULT_FILE_WEIGHT,
) {
    const basename = path.posix.basename(String(filePath).replaceAll('\\', '/'));
    if (weights && Object.hasOwn(weights, basename)) {
        const candidate = weights[basename];
        if (Number.isFinite(candidate) && candidate > 0) {
            return candidate;
        }
    }
    return defaultWeight;
}

export function planServerTestShards({
    files,
    total = DEFAULT_SHARD_TOTAL,
    weights = ADVISORY_WEIGHTS,
    defaultWeight = DEFAULT_FILE_WEIGHT,
} = {}) {
    if (!Number.isInteger(total) || total < 1) {
        throw new RangeError(`total must be a positive integer (got ${String(total)}).`);
    }
    if (!Number.isFinite(defaultWeight) || defaultWeight <= 0) {
        throw new RangeError(`defaultWeight must be a positive finite number (got ${String(defaultWeight)}).`);
    }
    if (!Array.isArray(files)) {
        throw new TypeError('files must be an array of non-empty strings.');
    }

    const uniqueFiles = [];
    const seen = new Set();
    for (const file of files) {
        if (typeof file !== 'string' || file.length === 0) {
            throw new TypeError('Every entry in files must be a non-empty string.');
        }
        if (!seen.has(file)) {
            seen.add(file);
            uniqueFiles.push(file);
        }
    }

    const weighted = uniqueFiles
        .map(file => ({
            file,
            weight: weightForServerTestFile(file, weights, defaultWeight),
        }))
        .sort((a, b) => (b.weight - a.weight) || compareCodePoints(a.file, b.file));

    const shards = Array.from({ length: total }, (_, index) => ({
        shard: index + 1,
        weight: 0,
        files: [],
    }));

    for (const item of weighted) {
        let target = shards[0];
        for (let i = 1; i < shards.length; i++) {
            const candidate = shards[i];
            if (
                candidate.weight < target.weight
                || (candidate.weight === target.weight && candidate.files.length < target.files.length)
                || (candidate.weight === target.weight && candidate.files.length === target.files.length && candidate.shard < target.shard)
            ) {
                target = candidate;
            }
        }
        target.files.push(item.file);
        target.weight += item.weight;
    }

    const totalWeight = shards.reduce((sum, shard) => sum + shard.weight, 0);
    return {
        total,
        totalFiles: uniqueFiles.length,
        totalWeight,
        shards,
    };
}

export function selectServerTestShard(plan, shard) {
    if (!plan || !Array.isArray(plan.shards) || !Number.isInteger(plan.total)) {
        throw new TypeError('plan must be a shard plan object.');
    }
    if (!Number.isInteger(shard) || shard < 1 || shard > plan.total) {
        throw new RangeError(`shard must be an integer between 1 and ${plan.total} (got ${String(shard)}).`);
    }
    return plan.shards[shard - 1];
}

export function formatShardSummary({
    shard,
    total,
    fileCount,
    totalFiles,
    shardWeight,
    totalWeight,
    concurrency,
}) {
    return [
        `## Server tests (shard ${shard}/${total})`,
        '',
        `Running ${fileCount} of ${totalFiles} \`tests/*.node.js\` files with \`--test-concurrency=${concurrency}\` (estimated weight ${shardWeight} of ${totalWeight}).`,
        '',
    ].join('\n');
}

function parsePositiveInt(raw, label) {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
        throw new RangeError(`${label} must be a positive integer (got ${JSON.stringify(raw)}).`);
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${label} must be a positive integer (got ${JSON.stringify(raw)}).`);
    }
    return value;
}

function parseCliArgs(argv) {
    const [subcommand, ...rest] = argv;
    if (!subcommand || !['list', 'summary', 'run'].includes(subcommand)) {
        throw new Error('Usage: pr-server-test-shards.js <list|summary|run> [options]');
    }

    const options = {
        subcommand,
        shard: null,
        total: DEFAULT_SHARD_TOTAL,
        concurrency: DEFAULT_CONCURRENCY,
        dir: TESTS_DIRECTORY,
        zero: false,
    };

    const allowShard = subcommand === 'list' || subcommand === 'run';
    const allowConcurrency = subcommand === 'run';
    const allowZero = subcommand === 'list';

    for (let i = 0; i < rest.length; i++) {
        const flag = rest[i];
        if (flag === '--zero') {
            if (!allowZero) {
                throw new Error(`Unknown flag for ${subcommand}: ${flag}`);
            }
            options.zero = true;
            continue;
        }
        if (flag === '--shard') {
            if (!allowShard) {
                throw new Error(`Unknown flag for ${subcommand}: ${flag}`);
            }
            if (i + 1 >= rest.length) {
                throw new Error('Missing value for --shard');
            }
            options.shard = parsePositiveInt(rest[++i], '--shard');
            continue;
        }
        if (flag === '--total') {
            if (i + 1 >= rest.length) {
                throw new Error('Missing value for --total');
            }
            options.total = parsePositiveInt(rest[++i], '--total');
            continue;
        }
        if (flag === '--concurrency') {
            if (!allowConcurrency) {
                throw new Error(`Unknown flag for ${subcommand}: ${flag}`);
            }
            if (i + 1 >= rest.length) {
                throw new Error('Missing value for --concurrency');
            }
            options.concurrency = parsePositiveInt(rest[++i], '--concurrency');
            continue;
        }
        if (flag === '--dir') {
            if (i + 1 >= rest.length || !rest[i + 1]) {
                throw new Error('Missing value for --dir');
            }
            options.dir = rest[++i];
            continue;
        }
        throw new Error(`Unknown argument: ${flag}`);
    }

    if (allowShard && options.shard === null) {
        throw new Error(`--shard is required for ${subcommand}`);
    }

    return options;
}

function resolveTestPaths(dir, basenames) {
    if (isSameDirectory(dir, TESTS_DIRECTORY)) {
        return basenames.map(name => `tests/${name}`);
    }
    const resolvedDir = path.resolve(dir);
    return basenames.map(name => path.join(resolvedDir, name));
}

function runCli(argv) {
    let options;
    try {
        options = parseCliArgs(argv);
    } catch (error) {
        console.error(error.message);
        return 1;
    }

    let discovered;
    let plan;
    try {
        discovered = discoverServerTestFiles(options.dir);
        plan = planServerTestShards({ files: discovered, total: options.total });
    } catch (error) {
        console.error(error.message);
        return 1;
    }

    if (options.subcommand === 'summary') {
        if (plan.totalFiles === 0 || plan.shards.some(shard => shard.files.length === 0)) {
            console.error(
                `Cannot summarise ${plan.totalFiles} server test file(s) across ${plan.total} shards: at least one shard is empty.`,
            );
            return 1;
        }
        console.log(`Server test shards (${plan.totalFiles} files, total weight ${plan.totalWeight}, total shards ${plan.total}):`);
        for (const shard of plan.shards) {
            console.log(`  shard ${shard.shard}/${plan.total}: ${shard.files.length} files, weight ${shard.weight}`);
        }
        return 0;
    }

    let selected;
    try {
        selected = selectServerTestShard(plan, options.shard);
    } catch (error) {
        console.error(error.message);
        return 1;
    }

    if (selected.files.length === 0) {
        console.error(`Shard ${selected.shard}/${plan.total} has no server test files to process (discovered ${plan.totalFiles}).`);
        return 1;
    }

    const resolvedFiles = resolveTestPaths(options.dir, selected.files);

    if (options.subcommand === 'list') {
        if (options.zero) {
            process.stdout.write(`${resolvedFiles.join('\0')}\0`);
        } else {
            process.stdout.write(`${resolvedFiles.join('\n')}\n`);
        }
        return 0;
    }

    for (const filePath of resolvedFiles) {
        if (hasGlobMetacharacters(filePath)) {
            console.error(`Resolved server test path contains glob metacharacters that Node --test may skip: ${filePath}`);
            return 1;
        }
    }

    const markdown = formatShardSummary({
        shard: selected.shard,
        total: plan.total,
        fileCount: selected.files.length,
        totalFiles: plan.totalFiles,
        shardWeight: selected.weight,
        totalWeight: plan.totalWeight,
        concurrency: options.concurrency,
    });
    if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
    }
    console.log(
        `Running server tests shard ${selected.shard}/${plan.total}: ${selected.files.length} of ${plan.totalFiles} files (concurrency ${options.concurrency}, weight ${selected.weight}/${plan.totalWeight}).`,
    );

    const result = spawnSync(
        process.execPath,
        ['--test', `--test-concurrency=${options.concurrency}`, ...resolvedFiles],
        {
            cwd: REPO_ROOT,
            stdio: 'inherit',
            windowsHide: true,
        },
    );

    if (result.error) {
        console.error(result.error.message);
        return 1;
    }
    if (result.signal) {
        console.error(`Server test runner terminated by signal ${result.signal}`);
        return 1;
    }
    return result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = runCli(process.argv.slice(2));
}
