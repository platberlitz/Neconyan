import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import express from 'express';
import sanitize from 'sanitize-filename';

import { PUBLIC_DIRECTORIES } from '../constants.js';
import { getConfigValue, isValidUrl } from '../util.js';
// Namespace import: test mocks of this module may provide only createGitClient.
import * as gitClient from '../git/client.js';
import { getNativeExtension, getNativeExtensionAliases, getNativeExtensionIds, isNativeExtension } from '../neconyan-native-extensions.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const gitBackend = getConfigValue('git.backend', 'auto');
const execFileAsync = promisify(execFile);
const CORE_EXTENSIONS = new Set([
    'translate',
    'connection-manager',
    'regex',
    'attachments',
    'caption',
    'gallery',
    'quick-reply',
    'assets',
    'token-counter',
    'vectors',
    'in-chat-agents',
    'neconyan-debugger',
    // Neconyan: ship Chats Archive as a built-in core extension.
    'neconyan-chats-archive',
    'css-snippets',
]);
const MANUAL_SYNC_EXTENSIONS = new Map([
    ['quick-image-gen', {
        script: path.resolve('scripts/sync-quick-image-gen.sh'),
        repo: 'https://github.com/platberlitz/sillytavern-image-gen',
    }],
]);

/**
 * @type {Partial<import('simple-git').SimpleGitOptions>}
 */
const OPTIONS = Object.freeze({ timeout: { block: 5 * 60 * 1000 } });

function assertSafeExtensionTree(directoryPath, extensionRoot = directoryPath) {
    const resolvedRoot = fs.realpathSync(extensionRoot);
    for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
        if (directoryPath === extensionRoot && entry.name === '.git') {
            continue;
        }

        const entryPath = path.join(directoryPath, entry.name);
        const stat = fs.lstatSync(entryPath);
        if (stat.isSymbolicLink()) {
            throw new Error(`Extension cannot contain symbolic links: ${path.relative(extensionRoot, entryPath)}`);
        }
        const resolvedEntry = fs.realpathSync(entryPath);
        const relativeToRoot = path.relative(resolvedRoot, resolvedEntry);
        if (relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot)) {
            throw new Error(`Extension entry escapes extension root: ${path.relative(extensionRoot, entryPath)}`);
        }
        if (stat.isDirectory()) {
            assertSafeExtensionTree(entryPath, extensionRoot);
        } else if (!stat.isFile()) {
            throw new Error(`Extension contains unsupported file type: ${path.relative(extensionRoot, entryPath)}`);
        }
    }
}

function isValidGitRefName(branch) {
    return typeof branch === 'string'
        && branch.length > 0
        && branch.length <= 255
        && branch === branch.trim()
        && !branch.startsWith('-')
        && !branch.startsWith('/')
        && !branch.endsWith('/')
        && !branch.endsWith('.lock')
        && !branch.includes('..')
        && !branch.includes('@{')
        && !branch.includes('\\')
        && !/[\x00-\x20\x7f~^:?*[]/.test(branch)
        && branch.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.startsWith('-'));
}

function isAccessibleDirectory(directoryPath) {
    try {
        return fs.statSync(directoryPath).isDirectory();
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'ELOOP') {
            console.warn(`Skipping inaccessible or broken extension directory at ${directoryPath}: ${error.message}`);
            return false;
        }
        return false;
    }
}

async function captureExtensionGitState(git) {
    const commit = (await git.revparse(['HEAD']).catch(() => '')).trim();
    const symbolicBranch = (await git.raw(['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim();
    return {
        commit,
        symbolicBranch,
        restoreTarget: symbolicBranch || commit,
    };
}

async function restoreExtensionGitState(git, state, { createdBranch = '' } = {}) {
    if (state.restoreTarget) {
        await git.checkout([state.restoreTarget]).catch(() => {});
    }
    if (createdBranch && createdBranch !== state.symbolicBranch) {
        await git.deleteLocalBranch(createdBranch, true).catch(() => {});
    }
}

async function popOwnedStash(git, ownedStashSha) {
    if (!ownedStashSha) {
        return false;
    }
    const topStashSha = (await git.revparse(['refs/stash']).catch(() => '')).trim();
    if (!topStashSha || topStashSha !== ownedStashSha) {
        return false;
    }
    await git.stash(['pop']);
    return true;
}

/**
 * This function extracts the extension information from the manifest file.
 * @param {string} extensionPath - The path of the extension folder
 * @returns {Promise<Object>} - Returns the manifest data as an object
 */
async function getManifest(extensionPath) {
    const manifestPath = path.join(extensionPath, 'manifest.json');

    // Check if manifest.json exists and is a regular file inside the extension's resolved root
    const lstat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
    if (!lstat || lstat.isSymbolicLink() || !lstat.isFile()) {
        throw new Error(`Manifest file not found at ${manifestPath}`);
    }
    const realRoot = fs.realpathSync(extensionPath);
    const realManifest = fs.realpathSync(manifestPath);
    const rel = path.relative(realRoot, realManifest);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(`Manifest file escapes extension root at ${manifestPath}`);
    }

    const manifest = JSON.parse(fs.readFileSync(realManifest, 'utf8'));
    return manifest;
}

function getManifestRepoUrl(manifest) {
    const candidate = manifest?.homepage || manifest?.homePage;

    if (typeof candidate !== 'string' || !candidate) {
        return '';
    }

    try {
        const url = new URL(candidate);
        if (!['http:', 'https:'].includes(url.protocol)) {
            return '';
        }

        return url.href;
    } catch {
        return '';
    }
}

function clearDirectoryContents(directoryPath, keep = new Set()) {
    for (const entry of fs.readdirSync(directoryPath)) {
        if (keep.has(entry)) {
            continue;
        }

        fs.rmSync(path.join(directoryPath, entry), { recursive: true, force: true });
    }
}

function copyDirectoryContents(sourcePath, destinationPath) {
    for (const entry of fs.readdirSync(sourcePath)) {
        if (entry === '.git') {
            continue;
        }

        fs.cpSync(path.join(sourcePath, entry), path.join(destinationPath, entry), { recursive: true, force: true });
    }
}

async function getRemoteDefaultBranch(git) {
    try {
        await git.raw(['remote', 'set-head', 'origin', '-a']);
    } catch {
        // Fall through to the branch-list fallback below.
    }

    try {
        const symbolicRef = (await git.raw(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
        if (symbolicRef.startsWith('origin/')) {
            return symbolicRef.replace(/^origin\//, '');
        }
    } catch {
        // Fall through to the branch-list fallback below.
    }

    const remoteBranches = await git.branch(['-r']);
    const preferredBranch = ['main', 'master'].find(branch => remoteBranches.all.includes(`origin/${branch}`));
    if (preferredBranch) {
        return preferredBranch;
    }

    const firstRemoteBranch = remoteBranches.all.find(branch => branch.startsWith('origin/') && branch !== 'origin/HEAD');
    if (!firstRemoteBranch) {
        throw new Error('Could not determine the default remote branch.');
    }

    return firstRemoteBranch.replace(/^origin\//, '');
}

const extensionRepoBootstraps = new Map();
const EXTENSION_REPO_STAGING_PREFIX = '.neconyan-ext-';
const EXISTING_METADATA_ERROR = 'The extension has existing Git metadata that could not be opened.';
const NOT_MANAGED_WITH_GIT = uiText('This extension is not managed with Git.');

/**
 * An error whose message can be shown to the user with the given HTTP status.
 * @param {number} status
 * @param {string} message
 * @param {unknown} [cause]
 */
function publicGitError(status, message, cause) {
    return Object.assign(new Error(message, cause ? { cause } : undefined), { publicStatus: status });
}

/**
 * Checks a freshly cloned extension and reads its manifest. Problems with the repository itself
 * are reported to the user, because trying again cannot fix them.
 * @param {string} extensionPath
 * @returns {Promise<Record<string, any>>}
 */
async function readClonedExtensionManifest(extensionPath) {
    // File system errors carry a code; they are Neconyan's problem, not the repository's.
    try {
        assertSafeExtensionTree(extensionPath);
    } catch (error) {
        if (error?.code) {
            throw error;
        }
        throw publicGitError(422, uiText('The extension contains symbolic links or special files, so it was not installed.'), error);
    }

    let manifest;
    try {
        manifest = await getManifest(extensionPath);
    } catch (error) {
        if (error?.code) {
            throw error;
        }
        if (error instanceof SyntaxError) {
            throw publicGitError(422, uiText('The extension\'s manifest.json is not valid JSON, so it was not installed.'), error);
        }
        throw publicGitError(422, uiText('That repository has no manifest.json in its top folder, so it is not an extension that can be installed.'), error);
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw publicGitError(422, uiText('The extension\'s manifest.json is not a JSON object, so it was not installed.'));
    }
    return manifest;
}

const LOCAL_CLONE_ERROR_CODES = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EMFILE', 'ENFILE', 'ENOENT', 'ENOTDIR', 'EISDIR', 'EEXIST', 'ENAMETOOLONG']);
const LOCAL_CLONE_ERROR_TEXT = /spawn \S+ ENOENT|No space left on device|Disk quota exceeded|Read-only file system|Permission denied/i;

/**
 * Turns a failed extension clone into the reason shown to the user. Problems on the server's
 * side (a missing Git binary, a full disk, a folder it cannot write) keep the original error,
 * which the caller reports as a generic failure.
 * @param {any} cloneError
 * @returns {Error}
 */
export function describeCloneFailure(cloneError) {
    if (LOCAL_CLONE_ERROR_CODES.has(cloneError?.code) || LOCAL_CLONE_ERROR_TEXT.test(String(cloneError?.message ?? ''))) {
        return cloneError;
    }
    if (cloneError?.status === 413) {
        return publicGitError(413, uiText('That repository is too large to install.'), cloneError);
    }
    // The install passes no abort signal, so an aborted download is the built-in Git's time limit.
    if (['TimeoutError', 'AbortError'].includes(cloneError?.name) || /block timeout reached/i.test(String(cloneError?.message ?? ''))) {
        return publicGitError(504, uiText('The download took too long and was stopped. Try again, or check the address if it keeps happening.'), cloneError);
    }
    return publicGitError(502, uiText('Could not download the extension. Check the address, and the branch or tag name if you gave one, then try again.'), cloneError);
}

/**
 * Whether the extension folder has its own real `.git` directory (not a file, a symbolic link
 * or a parent repository found by Git's discovery).
 * @param {string} extensionPath
 * @returns {boolean}
 */
export function hasRealExtensionGitDir(extensionPath) {
    const metadata = fs.lstatSync(path.join(extensionPath, '.git'), { throwIfNoEntry: false });
    return Boolean(metadata && metadata.isDirectory() && !metadata.isSymbolicLink());
}

/**
 * Opens Git for an extension folder with the hardened configuration and environment.
 * @param {string} extensionPath
 * @param {string | null} [resolve] Pinned address entry for network commands
 */
function openExtensionGit(extensionPath, resolve = null) {
    return gitClient.createSafeSimpleGit(extensionPath, { timeout: OPTIONS.timeout, resolve });
}

/**
 * Refuses to continue unless Git sees the extension folder itself as the repository root.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} extensionPath
 */
async function assertExtensionRepoRoot(git, extensionPath) {
    const topLevel = String(await git.revparse(['--show-toplevel'])).trim();
    if (!topLevel || fs.realpathSync(topLevel) !== fs.realpathSync(extensionPath)) {
        throw new Error(`The Git repository for ${extensionPath} is not rooted at the extension folder.`);
    }
}

/**
 * Validates a Git remote address and turns refusals into user-facing errors.
 * @param {string} remoteUrl
 * @param {{ allowPrivate?: boolean }} options
 */
async function validateExtensionRemote(remoteUrl, { allowPrivate = false } = {}) {
    try {
        return await gitClient.validateGitRemote(remoteUrl, { allowPrivate });
    } catch (error) {
        const status = error?.status === 403 ? 403 : 400;
        throw publicGitError(status, error?.message || uiText('That extension address is not allowed.'), error);
    }
}

/**
 * Reads the extension's `origin` address, checks it is an allowed HTTP(S) address and returns a Git
 * instance pinned to the validated address for fetches and pulls.
 * @param {import('simple-git').SimpleGit} git Local Git instance for the extension
 * @param {string} extensionPath
 * @param {{ allowPrivate?: boolean }} options
 */
async function openExtensionRemote(git, extensionPath, { allowPrivate = false } = {}) {
    const remoteUrls = String(await git.raw(['remote', 'get-url', '--all', 'origin']).catch(() => ''))
        .split(/\r?\n/)
        .map(value => value.trim())
        .filter(Boolean);
    if (remoteUrls.length !== 1) {
        throw publicGitError(400, uiText('The extension must have one http:// or https:// Git address.'));
    }

    const target = await validateExtensionRemote(remoteUrls[0], { allowPrivate });
    return {
        git: openExtensionGit(extensionPath, gitClient.getGitCurlResolveEntry(target)),
        remoteUrl: remoteUrls[0],
    };
}

/**
 * Opens an extension repository for local Git commands after checking it has its own `.git`
 * directory and that Git resolves it to the extension folder.
 * @param {string} extensionPath
 */
async function openExtensionRepo(extensionPath) {
    if (!hasRealExtensionGitDir(extensionPath)) {
        throw publicGitError(400, NOT_MANAGED_WITH_GIT);
    }
    const git = openExtensionGit(extensionPath);
    try {
        await assertExtensionRepoRoot(git, extensionPath);
    } catch (error) {
        throw publicGitError(400, NOT_MANAGED_WITH_GIT, error);
    }
    return git;
}

/**
 * Makes sure an extension has its own Git repository, bootstrapping one for global extensions
 * that list their repository in the manifest.
 * @param {string} extensionPath
 * @param {boolean} [isGlobal]
 * @param {{ allowPrivate?: boolean }} [options]
 * @returns {Promise<boolean>} False when the extension is not managed with Git
 */
export async function ensureExtensionRepo(extensionPath, isGlobal = false, { allowPrivate = false } = {}) {
    const key = fs.realpathSync(extensionPath);
    if (extensionRepoBootstraps.has(key)) {
        return extensionRepoBootstraps.get(key);
    }
    const pending = bootstrapExtensionRepo(key, isGlobal, { allowPrivate });
    extensionRepoBootstraps.set(key, pending);
    try {
        return await pending;
    } finally {
        extensionRepoBootstraps.delete(key);
    }
}

async function bootstrapExtensionRepo(extensionPath, isGlobal, { allowPrivate = false } = {}) {
    const metadataPath = path.join(extensionPath, '.git');
    const metadata = fs.lstatSync(metadataPath, { throwIfNoEntry: false });
    if (metadata) {
        // Only a real .git directory inside the extension counts. A .git file or symbolic link
        // could point Git at another repository.
        if (!hasRealExtensionGitDir(extensionPath)) {
            throw publicGitError(400, EXISTING_METADATA_ERROR);
        }
        try {
            await assertExtensionRepoRoot(openExtensionGit(extensionPath), extensionPath);
        } catch (error) {
            throw publicGitError(400, EXISTING_METADATA_ERROR, error);
        }
        return true;
    }

    if (!isGlobal) {
        return false;
    }

    const manifest = await getManifest(extensionPath).catch(() => null);
    const repoUrl = getManifestRepoUrl(manifest);
    if (!repoUrl) {
        return false;
    }

    const target = await validateExtensionRemote(repoUrl, { allowPrivate });

    // Prepare everything beside the extension, on the same volume as the final rename.
    // A failed fetch or a locked file must never alter the installed extension.
    const stagingPath = fs.mkdtempSync(path.join(path.dirname(extensionPath), EXTENSION_REPO_STAGING_PREFIX));
    const stagedGit = gitClient.createSafeSimpleGit(stagingPath, {
        timeout: OPTIONS.timeout,
        resolve: gitClient.getGitCurlResolveEntry(target),
    });

    try {
        await stagedGit.init();
        await stagedGit.addRemote('origin', repoUrl);
        await stagedGit.raw(['fetch', '--depth', '1', 'origin']);

        const defaultBranch = await getRemoteDefaultBranch(stagedGit);
        await stagedGit.checkout(['-B', defaultBranch, `origin/${defaultBranch}`]);

        clearDirectoryContents(stagingPath, new Set(['.git']));
        assertSafeExtensionTree(extensionPath);
        copyDirectoryContents(extensionPath, stagingPath);
        await stagedGit.raw(['config', 'user.name', 'Neconyan']);
        await stagedGit.raw(['config', 'user.email', 'neconyan@local']);
        await stagedGit.add('.');

        const status = await stagedGit.status();
        if (status.files.length > 0) {
            await stagedGit.commit('Neconyan bundled adjustments');
        }

        if (fs.lstatSync(metadataPath, { throwIfNoEntry: false })) {
            throw new Error('The extension Git metadata changed while preparing its repository.');
        }
        fs.renameSync(path.join(stagingPath, '.git'), metadataPath);
        console.info(`Bootstrapped bundled extension repo at ${extensionPath} from ${repoUrl}`);
        return true;
    } catch (error) {
        console.error(`Failed to bootstrap bundled extension repo at ${extensionPath}`, error);
        throw error;
    } finally {
        try {
            fs.rmSync(stagingPath, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
            console.warn(`Could not remove temporary extension repository at ${stagingPath}`, error);
        }
    }
}

export function isBundledThirdPartyExtension(extensionName) {
    return isNativeExtension(extensionName);
}

function getBuiltInExtensionType(extensionName) {
    if (isNativeExtension(extensionName)) {
        return 'native';
    }
    const sanitizedName = sanitize(extensionName);
    return CORE_EXTENSIONS.has(sanitizedName) ? 'core' : 'system';
}

/**
 * What the extension updater says when it refuses an action for an extension that comes with Neconyan: one whole
 * sentence per action, so each can be translated as written (the action is never put into a shared sentence).
 * @type {Readonly<Record<'installed'|'updated'|'managed'|'switched'|'moved'|'deleted', (extensionName: string) => string>>}
 */
const BUNDLED_EXTENSION_REFUSALS = Object.freeze({
    installed: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be installed from the extension updater.'), extensionName),
    updated: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be updated from the extension updater.'), extensionName),
    managed: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be managed from the extension updater.'), extensionName),
    switched: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be switched from the extension updater.'), extensionName),
    moved: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be moved from the extension updater.'), extensionName),
    deleted: extensionName => formatLocaleSlots(uiText('${0} comes with Neconyan, so it cannot be deleted from the extension updater.'), extensionName),
});

/**
 * Refuses an extension updater action for an extension that comes with Neconyan.
 * @param {string} extensionName Sanitised extension folder name from the request
 * @param {import('express').Response} response
 * @param {'installed'|'updated'|'managed'|'switched'|'moved'|'deleted'} action The refused action
 * @returns {boolean} True when the request was refused (a 400 was sent)
 */
export function rejectBundledThirdPartyExtension(extensionName, response, action) {
    if (!isBundledThirdPartyExtension(extensionName)) {
        return false;
    }

    response.status(400).send(BUNDLED_EXTENSION_REFUSALS[action](extensionName));
    return true;
}

/**
 * This function checks if the local repository is up-to-date with the remote repository.
 * @param {import('simple-git').SimpleGit} git - Git instance from openExtensionRemote, pinned to the validated remote
 * @returns {Promise<Object>} - Returns the extension information as an object
 */
async function checkIfRepoIsUpToDate(git) {
    await git.fetch('origin');
    const currentBranch = await git.branch();

    // Fetch remote repository information
    const remotes = await git.getRemotes(true);
    if (remotes.length === 0) {
        return {
            isUpToDate: true,
            remoteUrl: '',
        };
    }

    const trackingBranch = currentBranch.tracking || (currentBranch.current ? `origin/${currentBranch.current}` : '');
    if (!trackingBranch) {
        return {
            isUpToDate: true,
            remoteUrl: remotes[0].refs.fetch,
        };
    }

    // Only treat the repo as outdated when the remote has commits we do not have yet.
    // Bundled extensions can legitimately be ahead of upstream because Neconyan patches them locally.
    const [, behindRaw = '0'] = (await git.raw(['rev-list', '--left-right', '--count', `HEAD...${trackingBranch}`]))
        .trim()
        .split(/\s+/);
    const behindCount = Number(behindRaw);
    const isUpToDate = !Number.isFinite(behindCount) || behindCount === 0;

    return {
        isUpToDate,
        remoteUrl: remotes[0].refs.fetch, // URL of the remote repository
    };
}

export const router = express.Router();

function nativeRuntimePath(nativeExtension) {
    if (nativeExtension.runtimeDirectory) {
        return path.join(PUBLIC_DIRECTORIES.extensions, nativeExtension.runtimeDirectory);
    }

    return path.join(PUBLIC_DIRECTORIES.globalExtensions, nativeExtension.directory);
}

function discoverNativeExtensions() {
    return getNativeExtensionIds()
        .map(id => {
            const nativeExtension = getNativeExtension(id);
            if (!nativeExtension || !fs.existsSync(nativeRuntimePath(nativeExtension))) {
                return null;
            }

            return {
                type: 'native',
                name: nativeExtension.runtimeId ?? `third-party/${nativeExtension.directory}`,
                aliases: getNativeExtensionAliases(id),
            };
        })
        .filter(Boolean);
}

/**
 * Feature flag guard: don't allow calling any of the endpoints if extensions are disabled
 * @type {import('express').RequestHandler}
 */
export const extensionsEnabledFeatureGuard = (_, response, next) => {
    const enabled = !!getConfigValue('extensions.enabled', true, 'boolean');
    if (!enabled) {
        response.sendStatus(404);
        return;
    }
    next();
};

router.use(extensionsEnabledFeatureGuard);

/**
 * HTTP POST handler function to clone a git repository from a provided URL, read the extension manifest,
 * and return extension information and path.
 *
 * @param {Object} request - HTTP Request object, expects a JSON body with a 'url' property.
 * @param {Object} response - HTTP Response object used to respond to the HTTP request.
 *
 * @returns {void}
 */
router.post('/install', async (request, response) => {
    try {
        const { url, global, branch } = request.body;

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to install global extensions.`);
            return response.status(403).send(uiText('You do not have permission to install extensions for all users.'));
        }

        if (!isValidUrl(url)) {
            return response.status(400).send(uiText('Enter the web address of the extension first.'));
        }

        const parsedUrl = new URL(url);
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            return response.status(400).send(uiText('Extension addresses must start with http:// or https://.'));
        }

        const git = gitClient.createGitClient({ backend: gitBackend });
        const allowPrivate = request.user?.profile?.admin === true;

        // make sure the third-party directory exists
        if (!fs.existsSync(path.join(request.user.directories.extensions))) {
            fs.mkdirSync(path.join(request.user.directories.extensions));
        }

        if (!fs.existsSync(PUBLIC_DIRECTORIES.globalExtensions)) {
            fs.mkdirSync(PUBLIC_DIRECTORIES.globalExtensions);
        }

        if (branch !== undefined && branch !== '' && !isValidGitRefName(branch)) {
            return response.status(400).send(uiText('That extension version name is not valid.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionNameSanitized = sanitize(path.basename(parsedUrl.pathname, '.git'));
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Could not work out the extension name from that address. Check that it points to a Git repository.'));
        }

        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'installed')) {
            return;
        }

        try {
            const { validateOutboundTarget } = await import('../safe-http.js');
            await validateOutboundTarget(parsedUrl, { allowPrivate });
        } catch (urlError) {
            const status = urlError?.status === 403 ? 403 : 400;
            return response.status(status).send(urlError.message || uiText('That extension address is not allowed.'));
        }

        const extensionPath = path.join(basePath, extensionNameSanitized);
        const folderName = path.basename(extensionPath);

        // Claiming the folder first stops two installs of the same name from removing each other's copy.
        try {
            await fs.promises.mkdir(extensionPath);
        } catch (claimError) {
            if (claimError?.code === 'EEXIST') {
                return response.status(409).send(uiText('An extension with that name already exists.'));
            }
            throw claimError;
        }

        // The clone validates the address again and connects only to the validated address.
        const cloneOptions = { depth: 1, remotePolicy: { allowPrivate } };
        if (branch) {
            cloneOptions.branch = branch;
        }
        try {
            await git.clone(parsedUrl.href, extensionPath, cloneOptions);
        } catch (cloneError) {
            await fs.promises.rm(extensionPath, { recursive: true, force: true });
            if (cloneError?.status === 403) {
                return response.status(403).send(cloneError.message);
            }
            throw describeCloneFailure(cloneError);
        }
        console.info(`Extension has been cloned to ${extensionPath} from ${parsedUrl.href} at ${branch || '(default)'} branch`);

        try {
            const { version, author, display_name } = await readClonedExtensionManifest(extensionPath);
            return response.send({ version, author, display_name, extensionPath, folderName });
        } catch (manifestError) {
            await fs.promises.rm(extensionPath, { recursive: true, force: true });
            throw manifestError;
        }
    } catch (error) {
        console.error('Importing extension failed', error);
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        return response.status(500).send(uiText('Could not install the extension. Try again in a moment.'));
    }
});

/**
 * Reads where an installed extension came from, and the branch or tag it is on, without a Git program.
 * @param {string} extensionPath
 * @param {boolean} isGlobal
 * @param {{ allowPrivate?: boolean }} options
 * @returns {Promise<{ remoteUrl: string, branch: string }>} An empty branch means the default one
 */
async function readExtensionSource(extensionPath, isGlobal, { allowPrivate = false } = {}) {
    let remoteUrl = '';
    let branch = '';
    if (fs.lstatSync(path.join(extensionPath, '.git'), { throwIfNoEntry: false })) {
        if (!hasRealExtensionGitDir(extensionPath)) {
            throw publicGitError(400, EXISTING_METADATA_ERROR);
        }
        let remoteUrls;
        try {
            const { default: git } = await import('isomorphic-git');
            const repo = { fs, dir: extensionPath };
            remoteUrls = await git.getConfigAll({ ...repo, path: 'remote.origin.url' });
            branch = await git.currentBranch(repo) || '';
            if (!branch) {
                const head = await git.resolveRef({ ...repo, ref: 'HEAD' });
                for (const tag of await git.listTags(repo)) {
                    const { oid } = await git.readCommit({ ...repo, oid: await git.resolveRef({ ...repo, ref: `refs/tags/${tag}` }) });
                    if (oid === head) {
                        branch = tag;
                        break;
                    }
                }
            }
        } catch (error) {
            throw publicGitError(400, EXISTING_METADATA_ERROR, error);
        }
        if (remoteUrls.length !== 1) {
            throw publicGitError(400, uiText('The extension must have one http:// or https:// Git address.'));
        }
        if (!isValidGitRefName(branch)) {
            throw publicGitError(400, uiText('This copy is not on a branch or tag, so the same version cannot be downloaded again.'));
        }
        remoteUrl = remoteUrls[0];
    } else if (isGlobal) {
        remoteUrl = getManifestRepoUrl(await getManifest(extensionPath).catch(() => null));
    }
    if (!remoteUrl) {
        throw publicGitError(400, NOT_MANAGED_WITH_GIT);
    }
    await validateExtensionRemote(remoteUrl, { allowPrivate });
    return { remoteUrl, branch };
}

/**
 * Downloads a fresh copy of an installed extension and swaps it in. The installed copy is only
 * replaced once the new one is complete, so a failure leaves it as it was.
 * @param {string} extensionPath
 * @param {{ remoteUrl: string, branch: string }} source
 * @param {{ allowPrivate?: boolean }} options
 */
async function reinstallExtension(extensionPath, { remoteUrl, branch }, { allowPrivate = false } = {}) {
    // Beside the installed copy, so both renames stay on one volume.
    const stagingPath = fs.mkdtempSync(path.join(path.dirname(extensionPath), EXTENSION_REPO_STAGING_PREFIX));
    const freshPath = path.join(stagingPath, '.download');
    const previousPath = path.join(stagingPath, path.basename(extensionPath));
    let keepStaging = false;
    try {
        try {
            await gitClient.createGitClient({ backend: gitBackend }).clone(remoteUrl, freshPath, { depth: 1, branch, remotePolicy: { allowPrivate } });
        } catch (cloneError) {
            throw describeCloneFailure(cloneError);
        }
        await readClonedExtensionManifest(freshPath);

        fs.renameSync(extensionPath, previousPath);
        try {
            fs.renameSync(freshPath, extensionPath);
        } catch (swapError) {
            try {
                fs.renameSync(previousPath, extensionPath);
            } catch {
                keepStaging = true;
                throw publicGitError(500, formatLocaleSlots(uiText('The new copy could not be put in place, and the old one could not be put back. The old copy is kept on the server in ${0}.'), path.resolve(previousPath)), swapError);
            }
            throw swapError;
        }
        console.info(`Extension has been reinstalled at ${extensionPath}`);
    } finally {
        if (!keepStaging) {
            await fs.promises.rm(stagingPath, { recursive: true, force: true, maxRetries: 3 })
                .catch(error => console.warn(`Could not remove temporary extension files at ${stagingPath}`, error));
        }
    }
}

/**
 * Replaces an installed extension with a fresh copy from its own address. With `check`, only answers
 * what would be downloaded, or why it cannot be, and changes nothing.
 */
router.post('/reinstall', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'installed')) {
            return;
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to reinstall global extensions.`);
            return response.status(403).send(uiText('You do not have permission to install extensions for all users.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);
        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        const allowPrivate = request.user?.profile?.admin === true;
        const source = await readExtensionSource(extensionPath, Boolean(global), { allowPrivate });
        if (request.body.check !== true) {
            await reinstallExtension(extensionPath, source, { allowPrivate });
        }
        return response.send(source);
    } catch (error) {
        console.error('Reinstalling extension failed', error);
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        return response.status(500).send(uiText('Could not install the extension. Try again in a moment.'));
    }
});

/**
 * HTTP POST handler function to pull the latest updates from a git repository
 * based on the extension name provided in the request body. It returns the latest commit hash,
 * the path of the extension, the status of the repository (whether it's up-to-date or not),
 * and the remote URL of the repository.
 *
 * @param {Object} request - HTTP Request object, expects a JSON body with an 'extensionName' property.
 * @param {Object} response - HTTP Response object used to respond to the HTTP request.
 *
 * @returns {void}
 */
router.post('/update', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'updated')) {
            return;
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to update global extensions.`);
            return response.status(403).send(uiText('You do not have permission to update extensions for all users.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        const allowPrivate = request.user?.profile?.admin === true;
        if (!await ensureExtensionRepo(extensionPath, global, { allowPrivate })) {
            return response.status(400).send(NOT_MANAGED_WITH_GIT);
        }

        const localGit = await openExtensionRepo(extensionPath);
        const { git } = await openExtensionRemote(localGit, extensionPath, { allowPrivate });
        const { isUpToDate, remoteUrl } = await checkIfRepoIsUpToDate(git);

        const autoStash = getConfigValue('autoStashBeforePull', false, 'boolean');
        const gitStatus = await git.status();
        let stashed = false;
        let ownedStashSha = '';
        let stashPopWarning = null;

        if (!gitStatus.isClean() && autoStash) {
            try {
                const stashBefore = (await git.revparse(['refs/stash']).catch(() => '')).trim();
                await git.stash(['push', '-m', `Neconyan auto-stash before extension update (${extensionName})`]);
                const stashAfter = (await git.revparse(['refs/stash']).catch(() => '')).trim();
                if (stashAfter && stashAfter !== stashBefore) {
                    stashed = true;
                    ownedStashSha = stashAfter;
                    console.info(`Local changes stashed before updating extension at ${extensionPath}`);
                }
            } catch (stashError) {
                console.warn(`Failed to stash local changes for extension at ${extensionPath}`, stashError);
            }
        }

        const currentBranch = await git.branch();
        const previousCommit = (await git.revparse(['HEAD']).catch(() => '')).trim();
        let pulled = false;
        if (!isUpToDate) {
            try {
                await git.pull('origin', currentBranch.current);
                pulled = true;
                console.info(`Extension has been updated at ${extensionPath}`);
            } catch (pullError) {
                if (stashed && ownedStashSha) {
                    await popOwnedStash(git, ownedStashSha).catch(popError => {
                        console.warn(`Failed to restore stashed changes after failed extension pull at ${extensionPath}`, popError);
                    });
                }
                throw pullError;
            }
        } else {
            console.info(`Extension is up to date at ${extensionPath}`);
        }

        try {
            assertSafeExtensionTree(extensionPath);
        } catch (treeError) {
            let rollbackFailed = false;
            if (pulled && previousCommit) {
                try {
                    await git.raw(['reset', '--keep', previousCommit]);
                } catch (rollbackError) {
                    rollbackFailed = true;
                    console.error(`Failed to roll back unsafe extension update at ${extensionPath}; preserving local edits and stash.`, rollbackError);
                    const combinedError = new Error(`Unsafe extension update rejected, and automatic rollback to ${previousCommit.slice(0, 7)} was refused to preserve local changes: ${rollbackError.message}`);
                    combinedError.cause = { treeError, rollbackError };
                    combinedError.rollbackFailed = true;
                    throw combinedError;
                }
            }
            if (!rollbackFailed && stashed && ownedStashSha) {
                await popOwnedStash(git, ownedStashSha).catch(popError => {
                    console.warn(`Failed to restore stashed changes after rejecting unsafe extension update at ${extensionPath}`, popError);
                });
            }
            throw treeError;
        }

        if (stashed && ownedStashSha) {
            try {
                await popOwnedStash(git, ownedStashSha);
                console.info(`Stashed changes restored for extension at ${extensionPath}`);
            } catch (popError) {
                stashPopWarning = `Extension updated, but local changes could not be restored: ${popError.message}. Changes remain in git stash.`;
                console.warn(stashPopWarning);
            }
        }

        await git.fetch('origin');
        const fullCommitHash = await git.revparse(['HEAD']);
        const shortCommitHash = fullCommitHash.slice(0, 7);

        return response.send({ shortCommitHash, extensionPath, isUpToDate, remoteUrl, stashed, stashPopWarning });
    } catch (error) {
        console.error('Updating extension failed', error);
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        if (error?.rollbackFailed) {
            return response.status(500).send(uiText('Could not safely roll back the rejected extension update without overwriting local changes. Local edits and stashes were preserved.'));
        }
        return response.status(500).send(uiText('Could not update the extension. Try again in a moment.'));
    }
});

router.post('/branches', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'managed')) {
            return;
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to list branches of global extensions.`);
            return response.status(403).send(uiText('You do not have permission to see the versions of extensions for all users.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        const allowPrivate = request.user?.profile?.admin === true;
        if (!await ensureExtensionRepo(extensionPath, global, { allowPrivate })) {
            return response.status(400).send(NOT_MANAGED_WITH_GIT);
        }

        const localGit = await openExtensionRepo(extensionPath);
        const { git } = await openExtensionRemote(localGit, extensionPath, { allowPrivate });
        // Unshallow the repository if it is shallow
        const isShallow = await git.revparse(['--is-shallow-repository']) === 'true';
        if (isShallow) {
            console.info(`Unshallowing the repository at ${extensionPath}`);
            await git.fetch('origin', ['--unshallow']);
        }

        // Fetch all branches
        await git.remote(['set-branches', 'origin', '*']);
        await git.fetch('origin');
        const localBranches = await git.branchLocal();
        const remoteBranches = await git.branch(['-r', '--list', 'origin/*']);
        const result = [
            ...Object.values(localBranches.branches),
            ...Object.values(remoteBranches.branches),
        ].map(b => ({ current: b.current, commit: b.commit, name: b.name, label: b.label }));

        return response.send(result);
    } catch (error) {
        console.error('Getting branches failed', error);
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        return response.status(500).send(uiText('Could not load the extension versions. Try again in a moment.'));
    }
});

router.post('/switch', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, branch, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized || typeof branch !== 'string' || !branch) {
            return response.status(400).send(uiText('Choose an extension and a version first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'switched')) {
            return;
        }
        if (!isValidGitRefName(branch)) {
            return response.status(400).send(uiText('That extension version name is not valid.'));
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to switch branches of global extensions.`);
            return response.status(403).send(uiText('You do not have permission to change the version of extensions for all users.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        const allowPrivate = request.user?.profile?.admin === true;
        if (!await ensureExtensionRepo(extensionPath, global, { allowPrivate })) {
            return response.status(400).send(NOT_MANAGED_WITH_GIT);
        }

        // Switching only uses branches that are already on disk, so no network address is needed.
        const git = await openExtensionRepo(extensionPath);
        const branches = await git.branchLocal();
        const priorState = await captureExtensionGitState(git);

        if (branch.startsWith('origin/')) {
            const localBranch = branch.slice('origin/'.length);
            if (!isValidGitRefName(localBranch)) {
                return response.status(400).send(uiText('That extension version name is not valid.'));
            }
            if (branches.all.includes(localBranch)) {
                console.info(`Branch ${localBranch} already exists locally, checking it out`);
                await git.checkout(localBranch);
                try {
                    assertSafeExtensionTree(extensionPath);
                } catch (treeError) {
                    await restoreExtensionGitState(git, priorState);
                    throw treeError;
                }
                return response.sendStatus(204);
            }

            const remoteBranches = await git.branch(['-r', '--list', 'origin/*']);
            if (!remoteBranches.all.includes(branch)) {
                console.error(`Remote branch ${branch} does not exist`);
                return response.status(404).send(formatLocaleSlots(uiText('That version (${0}) is not on this server.'), branch));
            }

            console.info(`Branch ${localBranch} does not exist locally, creating it from ${branch}`);
            await git.checkoutBranch(localBranch, branch);
            try {
                assertSafeExtensionTree(extensionPath);
            } catch (treeError) {
                await restoreExtensionGitState(git, priorState, { createdBranch: localBranch });
                throw treeError;
            }
            return response.sendStatus(204);
        }

        if (!branches.all.includes(branch)) {
            console.error(`Branch ${branch} does not exist locally`);
            return response.status(404).send(formatLocaleSlots(uiText('That version (${0}) is not on this server.'), branch));
        }

        // Check if the branch is already checked out
        if (priorState.symbolicBranch === branch) {
            console.info(`Branch ${branch} is already checked out`);
            return response.sendStatus(204);
        }

        // Checkout the branch
        await git.checkout(branch);
        try {
            assertSafeExtensionTree(extensionPath);
        } catch (treeError) {
            await restoreExtensionGitState(git, priorState);
            throw treeError;
        }
        console.info(`Checked out branch ${branch} at ${extensionPath}`);

        return response.sendStatus(204);
    } catch (error) {
        console.error('Switching branches failed', error);
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        return response.status(500).send(uiText('Could not change the extension version. Try again in a moment.'));
    }
});

router.post('/move', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, source, destination } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized || !source || !destination) {
            return response.status(400).send(uiText('Choose the extension and both folder locations first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'moved')) {
            return;
        }

        if (!request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to move extensions.`);
            return response.status(403).send(uiText('You do not have permission to move extensions.'));
        }

        const sourceDirectory = source === 'global' ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const destinationDirectory = destination === 'global' ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const sourcePath = path.join(sourceDirectory, extensionNameSanitized);
        const destinationPath = path.join(destinationDirectory, extensionNameSanitized);

        if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
            console.error(`Source directory does not exist at ${sourcePath}`);
            return response.status(404).send(uiText('The extension to move could not be found.'));
        }

        if (fs.existsSync(destinationPath)) {
            console.error(`Destination directory already exists at ${destinationPath}`);
            return response.status(409).send(uiText('Something already exists at the new location. Choose a different place.'));
        }

        if (source === destination) {
            console.error('Source and destination directories are the same');
            return response.status(409).send(uiText('The new location is the same as the current one.'));
        }

        fs.cpSync(sourcePath, destinationPath, { recursive: true, force: true });
        fs.rmSync(sourcePath, { recursive: true, force: true });
        console.info(`Extension has been moved from ${sourcePath} to ${destinationPath}`);

        return response.sendStatus(204);
    } catch (error) {
        console.error('Moving extension failed', error);
        return response.status(500).send(uiText('Could not move the extension. Try again in a moment.'));
    }
});

/**
 * HTTP POST handler function to get the current git commit hash and branch name for a given extension.
 * It checks whether the repository is up-to-date with the remote, and returns the status along with
 * the remote URL of the repository.
 *
 * @param {Object} request - HTTP Request object, expects a JSON body with an 'extensionName' property.
 * @param {Object} response - HTTP Response object used to respond to the HTTP request.
 *
 * @returns {void}
 */
router.post('/version', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }
        if (isBundledThirdPartyExtension(extensionNameSanitized)) {
            return response.send({ currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' });
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to check global extensions.`);
            return response.status(403).send('You do not have permission to check global extensions.');
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        const allowPrivate = request.user?.profile?.admin === true;
        const notManaged = { currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' };
        // The extension list asks every extension for its version, so a folder without its own
        // repository gets the empty answer rather than an error.
        if (!await ensureExtensionRepo(extensionPath, global, { allowPrivate })) {
            return response.send(notManaged);
        }

        let git;
        let currentCommitHash;
        try {
            git = await openExtensionRepo(extensionPath);
            currentCommitHash = await git.revparse(['HEAD']);
        } catch (error) {
            // No commits yet, or Git does not see the folder as its own repository.
            return response.send(notManaged);
        }

        const currentBranch = await git.branch();
        // get only the working branch
        const currentBranchName = currentBranch.current;
        const { git: remoteGit } = await openExtensionRemote(git, extensionPath, { allowPrivate });
        console.debug(extensionNameSanitized, currentBranchName, currentCommitHash);
        const { isUpToDate, remoteUrl } = await checkIfRepoIsUpToDate(remoteGit);

        return response.send({ currentBranchName, currentCommitHash, isUpToDate, remoteUrl });
    } catch (error) {
        if (error?.publicStatus) {
            return response.status(error.publicStatus).send(error.message);
        }
        console.error('Getting extension version failed', error);
        return response.status(500).send('Could not check the extension. Try again in a moment.');
    }
});

router.post('/sync', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const extensionNameSanitized = sanitize(request.body.extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        if (!request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to sync bundled extensions.`);
            return response.status(403).send(uiText('You do not have permission to sync extensions that come with Neconyan.'));
        }

        const syncConfig = MANUAL_SYNC_EXTENSIONS.get(extensionNameSanitized);
        if (!syncConfig) {
            return response.status(400).send(formatLocaleSlots(uiText('${0} cannot be synced by hand.'), extensionNameSanitized));
        }

        const extensionPath = path.join(PUBLIC_DIRECTORIES.extensions, extensionNameSanitized);
        const manifest = await getManifest(extensionPath);
        if (manifest.auto_update !== true) {
            return response.status(400).send(formatLocaleSlots(uiText('${0} is not set up to be synced by hand.'), extensionNameSanitized));
        }

        const repoUrl = getManifestRepoUrl(manifest).replace(/\/$/, '');
        if (repoUrl !== syncConfig.repo) {
            return response.status(400).send(formatLocaleSlots(uiText('${0} can only be synced from ${1}.'), extensionNameSanitized, syncConfig.repo));
        }

        const metadataPath = path.join(os.tmpdir(), `neconyan-${extensionNameSanitized}-${Date.now()}.env`);
        try {
            const { stdout, stderr } = await execFileAsync('bash', [syncConfig.script, '--metadata-file', metadataPath], {
                cwd: process.cwd(),
                timeout: 5 * 60 * 1000,
                maxBuffer: 1024 * 1024,
            });

            const metadata = fs.existsSync(metadataPath) ? fs.readFileSync(metadataPath, 'utf8') : '';
            const version = metadata.match(/^QIG_VERSION=(.*)$/m)?.[1] || '';
            const shortCommitHash = metadata.match(/^QIG_SHORT_COMMIT=(.*)$/m)?.[1] || '';
            return response.send({ stdout, stderr, version, shortCommitHash });
        } finally {
            fs.rmSync(metadataPath, { force: true });
        }
    } catch (error) {
        console.error('Syncing extension failed', error);
        return response.status(500).send(error.stderr || error.message || 'Could not sync the extension. Try again in a moment.');
    }
});

/**
 * HTTP POST handler function to delete a git repository based on the extension name provided in the request body.
 *
 * @param {Object} request - HTTP Request object, expects a JSON body with a 'extensionName' property.
 * @param {Object} response - HTTP Response object used to respond to the HTTP request.
 *
 * @returns {void}
 */
router.post('/delete', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send(uiText('Choose an extension first.'));
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send(uiText('Choose an extension first.'));
        }
        if (rejectBundledThirdPartyExtension(extensionNameSanitized, response, 'deleted')) {
            return;
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to delete global extensions.`);
            return response.status(403).send(uiText('You do not have permission to delete extensions for all users.'));
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionPath = path.join(basePath, extensionNameSanitized);

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(uiText('That extension folder is missing.'));
        }

        await fs.promises.rm(extensionPath, { recursive: true });
        console.info(`Extension has been deleted at ${extensionPath}`);

        return response.send('The extension has been deleted.');
    } catch (error) {
        console.error('Deleting extension failed', error);
        return response.status(500).send(uiText('Could not delete the extension. Try again in a moment.'));
    }
});

/**
 * Discover the extension folders
 * If the folder is called third-party, search for subfolders instead
 */
router.get('/discover', async function (request, response) {
    if (!fs.existsSync(path.join(request.user.directories.extensions))) {
        fs.mkdirSync(path.join(request.user.directories.extensions));
    }

    if (!fs.existsSync(PUBLIC_DIRECTORIES.globalExtensions)) {
        fs.mkdirSync(PUBLIC_DIRECTORIES.globalExtensions);
    }

    // Get all folders in system extensions folder, excluding third-party
    const builtInExtensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.extensions)
        .filter(f => isAccessibleDirectory(path.join(PUBLIC_DIRECTORIES.extensions, f)))
        .filter(f => f !== 'third-party')
        .map(f => ({ type: getBuiltInExtensionType(f), name: f }));

    // Get all folders in local extensions folder
    const userExtensions = fs
        .readdirSync(path.join(request.user.directories.extensions))
        .filter(f => !f.startsWith(EXTENSION_REPO_STAGING_PREFIX))
        .filter(f => isAccessibleDirectory(path.join(request.user.directories.extensions, f)))
        .filter(f => {
            if (!isNativeExtension(f)) {
                return true;
            }

            console.warn(`Shadowing user extension "${f}" with the Neconyan native extension. The user copy remains on disk.`);
            return false;
        })
        .map(f => ({ type: 'local', name: `third-party/${f}` }));

    // Get all folders in global extensions folder
    // In case of a conflict, the extension will be loaded from the user folder
    const globalExtensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.globalExtensions)
        .filter(f => !f.startsWith(EXTENSION_REPO_STAGING_PREFIX))
        .filter(f => isAccessibleDirectory(path.join(PUBLIC_DIRECTORIES.globalExtensions, f)))
        .map(f => ({ type: isNativeExtension(f) ? 'native' : 'global', name: `third-party/${f}` }))
        .filter(f => !userExtensions.some(e => e.name === f.name));

    // Combine all extensions. The catalog also covers core native paths and
    // makes the release ownership explicit when a directory is present.
    const allExtensions = [];
    const seen = new Set();
    for (const extension of [...discoverNativeExtensions(), ...builtInExtensions, ...userExtensions, ...globalExtensions]) {
        const nativeExtension = getNativeExtension(extension.name);
        const key = nativeExtension
            ? String(nativeExtension.runtimeId ?? nativeExtension.directory).toLowerCase()
            : String(extension.name).replace(/^third-party[\\/]/i, '').toLowerCase();
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        allExtensions.push(extension);
    }
    console.debug('Extensions available for', request.user.profile.handle, allExtensions);

    if (request.query?.manifests === '1') {
        await Promise.all(allExtensions.map(async extension => {
            const native = getNativeExtension(extension.name);
            const directory = native ? nativeRuntimePath(native)
                : extension.type === 'local' ? path.join(request.user.directories.extensions, extension.name.replace(/^third-party\//, ''))
                    : path.join(PUBLIC_DIRECTORIES.extensions, extension.name);
            try {
                extension.manifest = await getManifest(directory);
            } catch {
                // Leave malformed/missing manifests to the existing client fallback.
            }
        }));
    }

    return response.send(allExtensions);
});
