import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args, options = {}) {
    return execFileSync('git', ['-c', `safe.directory=${REPO_ROOT}`, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        ...options,
    });
}

function hasCommit(commit) {
    try {
        git(['cat-file', '-e', `${commit}^{commit}`]);
        return true;
    } catch {
        return false;
    }
}

/**
 * Reads a file as it was at an older commit. Release browser jobs check out a
 * single commit (depth 1), so a missing commit is fetched on its own first.
 * @param {string} commit Full 40-character commit id.
 * @param {string} filePath Repository-relative path.
 * @returns {string}
 */
export function readSourceAtCommit(commit, filePath) {
    if (!/^[0-9a-f]{40}$/.test(commit)) {
        throw new Error(`readSourceAtCommit needs a full commit id, got ${commit}`);
    }
    if (!hasCommit(commit)) {
        git(['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', commit], { timeout: 120000 });
    }
    return git(['show', `${commit}:${filePath}`]);
}
