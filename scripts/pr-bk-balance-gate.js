import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineCode } from './release-e2e-summary.js';

export const BALANCE_TEST_FILES = Object.freeze([
    'tests/boxes-and-kitties-balance.sim.js',
    'tests/boxes-and-kitties-battle-balance.sim.js',
    'tests/boxes-and-kitties-kamige-balance.sim.js',
]);

export const BALANCE_PATH_PREFIXES = Object.freeze([
    'src/boxes-and-kitties/',
    'default/content/boxes-and-kitties/',
    'public/scripts/boxes-and-kitties/shared/',
]);

export const BALANCE_EXACT_PATHS = Object.freeze([
    'public/scripts/extensions/in-chat-agents/companion/dice.js',
    'public/scripts/extensions/quick-image-gen/lib/styles.js',
    'tests/boxes-and-kitties-play-harness.js',
    'tests/boxes-and-kitties-balance.sim.js',
    'tests/boxes-and-kitties-balance-worker.js',
    'tests/boxes-and-kitties-battle-balance.sim.js',
    'tests/boxes-and-kitties-battle-balance-worker.js',
    'tests/boxes-and-kitties-kamige-balance.sim.js',
    'tests/boxes-and-kitties-kamige-fixture.js',
    'scripts/pr-bk-balance-gate.js',
]);

const MATCHED_PATH_DISPLAY_LIMIT = 20;

function normalisePath(filePath) {
    return String(filePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
}

export function isBalanceAffectingPath(filePath) {
    const norm = normalisePath(filePath);
    if (!norm) return false;
    return BALANCE_EXACT_PATHS.includes(norm)
        || BALANCE_PATH_PREFIXES.some(prefix => norm.startsWith(prefix));
}

export function decideBkBalanceRun({ changedPaths = [], diffAvailable = true } = {}) {
    if (!diffAvailable) {
        return {
            run: true,
            reason: 'diff-unavailable',
            matchedPaths: [],
            files: [...BALANCE_TEST_FILES],
        };
    }

    const normalised = [...new Set(changedPaths.map(normalisePath).filter(Boolean))].sort();
    const matchedPaths = normalised.filter(isBalanceAffectingPath);

    if (matchedPaths.length > 0) {
        return {
            run: true,
            reason: 'matched-paths',
            matchedPaths,
            files: [...BALANCE_TEST_FILES],
        };
    }

    return {
        run: false,
        reason: 'no-matching-paths',
        matchedPaths: [],
        files: [...BALANCE_TEST_FILES],
    };
}

export function formatGateSummary(decision) {
    const heading = '## Boxes & Kitties balance simulations';
    const fileBullets = decision.files.map(file => `- ${inlineCode(file)}`);

    if (decision.reason === 'diff-unavailable') {
        return [
            heading,
            '',
            'Simulations will run as a fail-safe because the PR diff against `HEAD^1` could not be verified.',
            '',
            ...fileBullets,
            '',
        ].join('\n');
    }

    if (decision.reason === 'matched-paths') {
        const displayed = decision.matchedPaths.slice(0, MATCHED_PATH_DISPLAY_LIMIT);
        const remaining = decision.matchedPaths.length - displayed.length;
        const lines = [
            heading,
            '',
            `Simulations will run because the PR touches ${decision.matchedPaths.length} balance-affecting file(s):`,
            '',
            ...displayed.map(file => `- ${inlineCode(file)}`),
        ];
        if (remaining > 0) {
            lines.push(`- ... and ${remaining} more`);
        }
        lines.push('', 'Simulations queued:', '', ...fileBullets, '');
        return lines.join('\n');
    }

    return [
        heading,
        '',
        'Simulations were skipped because no Boxes & Kitties balance-affecting files changed. Run `npm run test:bk-balance` to execute them manually.',
        '',
    ].join('\n');
}

function resolveDecisionFromCli(arg) {
    if (!arg || arg === '--diff-unavailable') {
        return decideBkBalanceRun({ diffAvailable: false });
    }

    try {
        const raw = fs.readFileSync(arg, 'utf8');
        if (raw.length === 0) {
            return decideBkBalanceRun({ changedPaths: [], diffAvailable: true });
        }
        // Valid non-empty `git diff -z` output always terminates every path with NUL.
        if (!raw.endsWith('\0')) {
            return decideBkBalanceRun({ diffAvailable: false });
        }
        return decideBkBalanceRun({ changedPaths: raw.split('\0'), diffAvailable: true });
    } catch {
        return decideBkBalanceRun({ diffAvailable: false });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const decision = resolveDecisionFromCli(process.argv[2]);
    const markdown = formatGateSummary(decision);
    if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `run_balance=${decision.run}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
    }
    console.log(markdown);
}
