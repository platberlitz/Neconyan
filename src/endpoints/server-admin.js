import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import v8 from 'node:v8';
import { spawn } from 'node:child_process';

import express from 'express';
import yaml from 'yaml';
import { sync as commandExistsSync } from 'command-exists';
import { simpleGit } from 'simple-git';

import { APP_NAME, formatRuntimeLabel, isBunRuntime, isNativeTermuxEnvironment } from '../runtime.js';
import {
    getBranchDisplayNames,
    createRemoteRefresh,
    getRemoteBranchesFromSummary,
    getStatusDisplayBranch,
    NON_GIT_REPOSITORY_MESSAGE,
    isRuntimeBranch,
    isGitRepository,
    resolveRemoteBranchName,
} from '../server-admin-git.js';
import { getServerLogSnapshot } from '../server-log-buffer.js';
import { getCrashReports, getCrashReportStatus } from '../crash-diagnostics.js';
import { getLatestZipReleaseStatus, stageZipReleaseUpdate } from '../server-admin-zip-update.js';
import { getLatestAndroidReleaseStatus, getLatestIosReleaseStatus } from '../server-admin-android-update.js';
import {
    discardStagedServerPluginRelease,
    getServerPluginUpdateCapabilities,
    stageServerPluginRelease,
} from '../server-plugin-manager.js';
import {
    cancelServerPluginUpdateHandoff,
    isServerPluginUpdateSupervised,
    prepareServerPluginUpdateHandoff,
} from '../server-plugin-update-ipc.js';
import { serverDirectory } from '../server-directory.js';
import { requireAdminMiddleware } from '../users.js';
import { getConfigValue, getVersion, isPathUnderParent, tryWriteFileSync } from '../util.js';
import { getThumbnailDimensions, getThumbnailMobileDimensions, setThumbnailDimensions, setThumbnailMobileDimensions } from './image-metadata.js';
import { getThumbnailMobileRuntimeSettings, getThumbnailRuntimeSettings, setThumbnailMobileRuntimeSettings, setThumbnailRuntimeSettings } from './thumbnails.js';
import { requestGracefulExit } from '../shutdown.js';
import { getServerBootId } from '../server-boot-marker.js';
import { validateAndroidConfigEdit, validateIOSConfigEdit } from '../android-config-policy.js';
import { uiText } from '../../public/scripts/ui-text.js';
import {
    EXTERNAL_HEAP_OVERRIDE_ENV,
    hasExternalHeapFlag,
    LAUNCHER_ENV as RESTART_LAUNCHER_ENV,
    parseMaxOldSpaceSizeMb,
    RESTART_EXIT_CODE,
    SERVER_PLUGIN_PREPARE_LEASE_MS,
    SERVER_PLUGIN_UPDATE_EXIT_CODE,
    SUPERVISOR_RELOAD_EXIT_CODE,
    SUPERVISED_ENV as RESTART_SUPERVISED_ENV,
} from '../server-supervisor.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const GIT_OPTIONS = Object.freeze({
    timeout: { block: 10 * 60 * 1000 },
    // Keep update-time git from detaching background maintenance: under
    // released Bun builds on Windows a detached child inherits the listen
    // socket handle and keeps the port bound across the restart (#710,
    // oven-sh/bun#36936).
    config: ['gc.auto=0', 'maintenance.auto=false'],
});
const RESTART_RESPONSE_DELAY_MS = 200;
let zipUpdatePending = false;
const refreshRepositoryRemote = createRemoteRefresh();
let androidManagedConfig = null;
const CHAT_COMPLETION_CONFIG_DEFAULTS = Object.freeze({
    claude: Object.freeze({
        enableSystemPromptCache: false,
        cachingAtDepth: -1,
        extendedTTL: false,
        enableAdaptiveThinking: true,
    }),
    gemini: Object.freeze({
        apiVersion: 'v1beta',
        thoughtSignatures: true,
        enableSystemPromptCache: false,
    }),
});
const THUMBNAIL_CONFIG_DEFAULTS = Object.freeze({
    enabled: true,
    format: 'png',
    quality: 100,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([864, 1280]),
        persona: Object.freeze([864, 1280]),
    }),
});
const NECONYAN_RECOMMENDED_THUMBNAILS = Object.freeze({
    enabled: true,
    format: 'png',
    quality: 100,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([864, 1280]),
        persona: Object.freeze([864, 1280]),
    }),
});
const THUMBNAIL_MOBILE_CONFIG_DEFAULTS = Object.freeze({
    enabled: true,
    format: 'jpg',
    quality: 82,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([320, 480]),
        persona: Object.freeze([320, 480]),
    }),
});
const NECONYAN_RECOMMENDED_THUMBNAILS_MOBILE = Object.freeze({
    enabled: true,
    format: 'jpg',
    quality: 82,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([320, 480]),
        persona: Object.freeze([320, 480]),
    }),
});

export const router = express.Router();

function getConfigFilePath() {
    const configPath = globalThis.COMMAND_LINE_ARGS?.configPath;
    return path.resolve(configPath || path.join(serverDirectory, 'config.yaml'));
}

function getAndroidManagedConfig() {
    if (process.env.NECONYAN_ANDROID_APP !== '1') return null;
    // Resolve on an actual save, so importing startup helpers needs no launcher
    // globals. util's config was cached at startup, before any edited YAML was
    // saved. Keep that authority even when a save omits the managed fields.
    androidManagedConfig ??= Object.freeze({
        dataRoot: globalThis.DATA_ROOT,
        port: globalThis.COMMAND_LINE_ARGS.port,
        basicAuthUser: Object.freeze({
            username: getConfigValue('basicAuthUser.username'),
            password: getConfigValue('basicAuthUser.password'),
        }),
    });
    return androidManagedConfig;
}

function getIOSManagedConfig() {
    return {
        dataRoot: globalThis.DATA_ROOT,
        port: globalThis.COMMAND_LINE_ARGS.port,
        basicAuthUser: { username: getConfigValue('basicAuthUser.username'), password: getConfigValue('basicAuthUser.password') },
    };
}

function createHttpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function toTrimmedString(value) {
    return String(value ?? '').trim();
}

function normalizeInteger(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return fallback;
    }

    return Math.min(max, Math.max(min, Math.trunc(numericValue)));
}

function normalizeThumbnailDimensionsPair(value, fallback) {
    const plainValue = typeof value?.toJSON === 'function' ? value.toJSON() : value;
    const source = Array.isArray(plainValue) ? plainValue : fallback;
    return [
        normalizeInteger(source?.[0], { min: 1, max: 4096, fallback: fallback[0] }),
        normalizeInteger(source?.[1], { min: 1, max: 4096, fallback: fallback[1] }),
    ];
}

function normalizeThumbnailSettingsInput(settings = {}, { mobile = false } = {}) {
    const defaults = mobile ? THUMBNAIL_MOBILE_CONFIG_DEFAULTS : THUMBNAIL_CONFIG_DEFAULTS;
    const format = String(settings?.format ?? defaults.format).toLowerCase().trim() === 'png' ? 'png' : 'jpg';
    return {
        enabled: Boolean(settings?.enabled ?? defaults.enabled),
        format,
        quality: normalizeInteger(settings?.quality, { min: 1, max: 100, fallback: defaults.quality }),
        dimensions: {
            bg: normalizeThumbnailDimensionsPair(settings?.dimensions?.bg, defaults.dimensions.bg),
            avatar: normalizeThumbnailDimensionsPair(settings?.dimensions?.avatar, defaults.dimensions.avatar),
            persona: normalizeThumbnailDimensionsPair(settings?.dimensions?.persona, defaults.dimensions.persona),
        },
    };
}

function truncateOutput(value, maxLength = 6000) {
    const text = String(value ?? '').trim();
    if (text.length <= maxLength) {
        return text;
    }

    return `${text.slice(0, maxLength - 1).trimEnd()}\n…`;
}

function readConfigDocument() {
    const configPath = getConfigFilePath();

    if (!fs.existsSync(configPath)) {
        throw createHttpError(404, formatLocaleSlots(uiText('Config file not found at ${0}'), configPath));
    }

    const stat = fs.statSync(configPath);
    const content = fs.readFileSync(configPath, 'utf8');
    const document = yaml.parseDocument(content, { prettyErrors: true });

    if (document.errors.length > 0) {
        if (process.env.NECONYAN_ANDROID_APP === '1') throw createHttpError(400, uiText('The Android configuration contains invalid YAML. Correct its syntax before saving.'));
        throw createHttpError(400, document.errors.map(error => error.message).join('\n\n'));
    }

    return {
        configPath,
        stat,
        content,
        document,
    };
}

function ensureExpectedConfigMtime(stat, expectedLastModifiedMs) {
    if (Number.isFinite(expectedLastModifiedMs) && Math.trunc(stat.mtimeMs) !== Math.trunc(expectedLastModifiedMs)) {
        throw createHttpError(409, uiText('config.yaml changed on disk. Reload it before saving again.'));
    }
}

function writeConfigDocument(configPath, document) {
    const nextContent = document.toString();
    const serializedContent = nextContent.endsWith('\n') ? nextContent : `${nextContent}\n`;
    tryWriteFileSync(configPath, serializedContent);
    return fs.statSync(configPath);
}

function getChatCompletionConfigState(document) {
    const claudeNode = document.getIn(['claude']) ?? {};
    const geminiNode = document.getIn(['gemini']) ?? {};

    const cachingAtDepth = Number.parseInt(String(claudeNode?.cachingAtDepth ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth), 10);

    return {
        claude: {
            enableSystemPromptCache: Boolean(claudeNode?.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableSystemPromptCache),
            cachingAtDepth: Number.isFinite(cachingAtDepth) ? cachingAtDepth : CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth,
            extendedTTL: Boolean(claudeNode?.extendedTTL ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.extendedTTL),
            enableAdaptiveThinking: Boolean(claudeNode?.enableAdaptiveThinking ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableAdaptiveThinking),
        },
        gemini: {
            apiVersion: toTrimmedString(geminiNode?.apiVersion || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion) || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
            thoughtSignatures: Boolean(geminiNode?.thoughtSignatures ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.thoughtSignatures),
            enableSystemPromptCache: Boolean(geminiNode?.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.enableSystemPromptCache),
        },
    };
}

function getThumbnailConfigState(document) {
    const getConfig = (pathParts, fallback) => document.getIn(pathParts) ?? fallback;
    return normalizeThumbnailSettingsInput({
        enabled: getConfig(['thumbnails', 'enabled'], THUMBNAIL_CONFIG_DEFAULTS.enabled),
        format: getConfig(['thumbnails', 'format'], THUMBNAIL_CONFIG_DEFAULTS.format),
        quality: getConfig(['thumbnails', 'quality'], THUMBNAIL_CONFIG_DEFAULTS.quality),
        dimensions: {
            bg: getConfig(['thumbnails', 'dimensions', 'bg'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.bg),
            avatar: getConfig(['thumbnails', 'dimensions', 'avatar'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.avatar),
            persona: getConfig(['thumbnails', 'dimensions', 'persona'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.persona),
        },
    });
}

function getThumbnailMobileConfigState(document) {
    const getConfig = (pathParts, fallback) => document.getIn(pathParts) ?? fallback;
    return normalizeThumbnailSettingsInput({
        enabled: getConfig(['thumbnails', 'mobile', 'enabled'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.enabled),
        format: getConfig(['thumbnails', 'mobile', 'format'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.format),
        quality: getConfig(['thumbnails', 'mobile', 'quality'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.quality),
        dimensions: {
            bg: getConfig(['thumbnails', 'mobile', 'dimensions', 'bg'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.bg),
            avatar: getConfig(['thumbnails', 'mobile', 'dimensions', 'avatar'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.avatar),
            persona: getConfig(['thumbnails', 'mobile', 'dimensions', 'persona'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.persona),
        },
    }, { mobile: true });
}

function applyThumbnailConfigState(document, settings, mobileSettings) {
    document.setIn(['thumbnails', 'enabled'], settings.enabled);
    document.setIn(['thumbnails', 'format'], settings.format);
    document.setIn(['thumbnails', 'quality'], settings.quality);
    document.setIn(['thumbnails', 'dimensions', 'bg'], settings.dimensions.bg);
    document.setIn(['thumbnails', 'dimensions', 'avatar'], settings.dimensions.avatar);
    document.setIn(['thumbnails', 'dimensions', 'persona'], settings.dimensions.persona);

    document.setIn(['thumbnails', 'mobile', 'enabled'], mobileSettings.enabled);
    document.setIn(['thumbnails', 'mobile', 'format'], mobileSettings.format);
    document.setIn(['thumbnails', 'mobile', 'quality'], mobileSettings.quality);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'bg'], mobileSettings.dimensions.bg);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'avatar'], mobileSettings.dimensions.avatar);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'persona'], mobileSettings.dimensions.persona);
}

function applyThumbnailRuntimeConfig(settings, mobileSettings) {
    setThumbnailRuntimeSettings(settings);
    setThumbnailDimensions(settings.dimensions);
    setThumbnailMobileRuntimeSettings(mobileSettings);
    setThumbnailMobileDimensions(mobileSettings.dimensions);
}

function countFilesRecursively(directory) {
    if (!fs.existsSync(directory)) {
        return 0;
    }

    let count = 0;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            count += countFilesRecursively(entryPath);
        } else if (entry.isFile()) {
            count++;
        }
    }
    return count;
}

function clearDirectoryContents(directory) {
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
        return;
    }

    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        fs.rmSync(path.join(directory, entry.name), { recursive: true, force: true });
    }
}

function clearThumbnailCacheForUser(directories) {
    const userRoot = path.resolve(directories.root);
    const thumbnailRoot = path.resolve(directories.thumbnails);
    const thumbnailSubdirectories = [
        directories.thumbnailsBg,
        directories.thumbnailsAvatar,
        directories.thumbnailsPersona,
        directories.thumbnailsBgMobile,
        directories.thumbnailsAvatarMobile,
        directories.thumbnailsPersonaMobile,
    ]
        .map(directory => path.resolve(directory));

    if (thumbnailRoot === userRoot || !isPathUnderParent(userRoot, thumbnailRoot)) {
        throw createHttpError(400, 'Thumbnail directory is outside the active user data folder.');
    }

    for (const directory of thumbnailSubdirectories) {
        if (directory === thumbnailRoot || !isPathUnderParent(thumbnailRoot, directory)) {
            throw createHttpError(400, 'Thumbnail subdirectory is outside the thumbnail cache folder.');
        }
    }

    const filesDeleted = countFilesRecursively(thumbnailRoot);
    clearDirectoryContents(thumbnailRoot);

    for (const directory of thumbnailSubdirectories) {
        fs.mkdirSync(directory, { recursive: true });
    }

    return {
        directory: thumbnailRoot,
        filesDeleted,
    };
}

function normalizeChatCompletionConfigInput(settings) {
    const cachingAtDepth = Number.parseInt(String(settings?.claude?.cachingAtDepth ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth), 10);

    return {
        claude: {
            enableSystemPromptCache: Boolean(settings?.claude?.enableSystemPromptCache),
            cachingAtDepth: Number.isFinite(cachingAtDepth) ? cachingAtDepth : CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth,
            extendedTTL: Boolean(settings?.claude?.extendedTTL),
            enableAdaptiveThinking: Boolean(settings?.claude?.enableAdaptiveThinking ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableAdaptiveThinking),
        },
        gemini: {
            apiVersion: toTrimmedString(settings?.gemini?.apiVersion || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion) || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
            thoughtSignatures: Boolean(settings?.gemini?.thoughtSignatures ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.thoughtSignatures),
            enableSystemPromptCache: Boolean(settings?.gemini?.enableSystemPromptCache),
        },
    };
}

function applyChatCompletionConfigState(document, settings) {
    document.setIn(['claude', 'enableSystemPromptCache'], settings.claude.enableSystemPromptCache);
    document.setIn(['claude', 'cachingAtDepth'], settings.claude.cachingAtDepth);
    document.setIn(['claude', 'extendedTTL'], settings.claude.extendedTTL);
    document.setIn(['claude', 'enableAdaptiveThinking'], settings.claude.enableAdaptiveThinking);
    document.setIn(['gemini', 'apiVersion'], settings.gemini.apiVersion);
    document.setIn(['gemini', 'thoughtSignatures'], settings.gemini.thoughtSignatures);
    document.setIn(['gemini', 'enableSystemPromptCache'], settings.gemini.enableSystemPromptCache);
}

function getZipUpdatePayload(stagedUpdate) {
    const payload = {
        parentPid: process.pid,
        supervisorPid: process.env[RESTART_SUPERVISED_ENV] === '1' ? process.ppid : null,
        installDir: serverDirectory,
        stagingRoot: stagedUpdate.stagingRoot,
        releaseRoot: stagedUpdate.releaseRoot,
        version: stagedUpdate.version,
        assetName: stagedUpdate.assetName,
        preservePaths: [getConfigFilePath(), globalThis.DATA_ROOT].filter(value => typeof value === 'string' && value),
        command: [process.argv[0], ...process.argv.slice(1)],
        // Clear inherited supervision markers so the helper's replacement
        // process starts a fresh supervisor after the old process tree exits.
        envPatch: {
            NECONYAN_SKIP_BROWSER_AUTO_LAUNCH: '1',
            [RESTART_SUPERVISED_ENV]: '',
            [RESTART_LAUNCHER_ENV]: '',
        },
        visibleRelaunch: process.platform === 'win32',
    };

    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function getServerPluginUpdatePayload(stagedUpdate) {
    return {
        transactionId: stagedUpdate.transactionId,
        pluginsRoot: stagedUpdate.pluginsRoot,
        directoryName: stagedUpdate.directoryName,
        stagingRoot: stagedUpdate.stagingRoot,
        releaseRoot: stagedUpdate.releaseRoot,
        pluginPath: stagedUpdate.pluginPath,
        lockPath: stagedUpdate.lockPath,
        journalPath: stagedUpdate.journalPath,
        targetVersion: stagedUpdate.targetVersion,
        tag: stagedUpdate.tag,
        commit: stagedUpdate.commit,
        preservePaths: stagedUpdate.preservePaths,
        expectedPluginId: stagedUpdate.expectedPluginId,
        releaseDigest: stagedUpdate.releaseDigest,
    };
}

function isManagedRestart() {
    return process.env[RESTART_LAUNCHER_ENV] === '1'
        || process.env[RESTART_SUPERVISED_ENV] === '1';
}

function appHost() {
    if (process.env.NECONYAN_IOS_APP === '1') return 'ios';
    if (process.env.NECONYAN_ANDROID_APP === '1') return 'android';
    return '';
}

/** The iPhone app runs Node inside the app process, so exiting to restart would close the whole app. */
function canRestartItself() {
    return appHost() !== 'ios';
}

const IOS_RESTART_MESSAGE = uiText('The iPhone app cannot restart its own server. Close Neconyan from the app switcher and open it again to apply changes.');

function rejectInAppRestart(response) {
    if (canRestartItself()) return false;
    response.status(409).json({ error: IOS_RESTART_MESSAGE, code: 'restart_unavailable' });
    return true;
}

export function isHeapSupervisorManaged({ env = process.env, send = process.send } = {}) {
    return env[RESTART_SUPERVISED_ENV] === '1'
        && typeof send === 'function'
        && (env[EXTERNAL_HEAP_OVERRIDE_ENV] === '0' || env[EXTERNAL_HEAP_OVERRIDE_ENV] === '1');
}

export function isExternalHeapOverrideActive({ env = process.env, execArgv = process.execArgv, send = process.send } = {}) {
    if (env[EXTERNAL_HEAP_OVERRIDE_ENV] === '1') {
        return true;
    }
    if (isHeapSupervisorManaged({ env, send }) && env[EXTERNAL_HEAP_OVERRIDE_ENV] === '0') {
        return false;
    }
    if (isServerPluginUpdateSupervised({ env, send })) {
        return hasExternalHeapFlag({ execArgv: [], env });
    }
    return hasExternalHeapFlag({ execArgv, env });
}

function getMemoryPresetsMb(totalMemoryMb) {
    const presets = [1536, 2048, 3072, 4096];
    if (Number.isFinite(totalMemoryMb) && totalMemoryMb >= 8192) {
        presets.push(6144);
    }
    if (Number.isFinite(totalMemoryMb) && totalMemoryMb >= 12288) {
        presets.push(8192);
    }
    return presets;
}

function normalizeMemoryCapInput(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '' || rawValue === 'auto') {
        return null;
    }
    const parsed = typeof rawValue === 'number'
        ? rawValue
        : typeof rawValue === 'string' && rawValue.trim() !== ''
            ? Number(rawValue.trim())
            : Number.NaN;
    if (parseMaxOldSpaceSizeMb(parsed) === null) {
        throw createHttpError(400, uiText('Enter a whole number between 512 and 65536 MB, or choose Auto.'));
    }
    return parsed;
}

function applyServerMemoryConfigState(document, nextCap) {
    const performanceNode = document.get('performance', true);
    if (!yaml.isMap(performanceNode)) {
        document.set('performance', document.createNode({ maxOldSpaceSizeMb: nextCap }));
    } else {
        document.setIn(['performance', 'maxOldSpaceSizeMb'], nextCap);
    }
}

function getServerMemoryState(document) {
    const supported = !isBunRuntime() && !appHost();
    const configuredMb = parseMaxOldSpaceSizeMb(document.getIn(['performance', 'maxOldSpaceSizeMb']));
    const rawTotalMemoryMb = Math.round(os.totalmem() / 1048576);
    const totalMemoryMb = Number.isFinite(rawTotalMemoryMb) && rawTotalMemoryMb > 0 ? rawTotalMemoryMb : null;
    let heapLimitMb = null;
    if (supported) {
        try {
            // V8's heap_size_limit equals --max-old-space-size plus V8's young-generation allowance (~48-192 MB).
            const rawHeapLimitMb = Math.round(v8.getHeapStatistics().heap_size_limit / 1048576);
            if (Number.isFinite(rawHeapLimitMb) && rawHeapLimitMb > 0) {
                heapLimitMb = rawHeapLimitMb;
            }
        } catch {
            heapLimitMb = null;
        }
    }
    return {
        supported,
        configuredMb,
        heapLimitMb,
        totalMemoryMb,
        presetsMb: getMemoryPresetsMb(totalMemoryMb),
        supervised: isHeapSupervisorManaged(),
        externalOverride: isExternalHeapOverrideActive(),
        canRestart: canRestartItself(),
        host: appHost(),
    };
}

function scheduleRestart(response, { reloadSupervisor = false } = {}) {
    // Either a launcher script (Start.bat/start.sh) or the server.js
    // supervisor watches for the restart exit code. Direct launches are
    // supervised since server.js became self-supervising, so exiting with the
    // restart code is sufficient on every platform.
    if (!isManagedRestart()) {
        console.warn(`No launcher or supervisor detected; the process will exit with code ${RESTART_EXIT_CODE} and must be restarted by its service manager.`);
    }

    response.once('finish', () => {
        setTimeout(() => {
            const canReloadSupervisor = process.env[RESTART_LAUNCHER_ENV] === '1';
            const exitCode = reloadSupervisor && canReloadSupervisor ? SUPERVISOR_RELOAD_EXIT_CODE : RESTART_EXIT_CODE;
            if (reloadSupervisor && !canReloadSupervisor) {
                console.info('Restarting the server with the updated code now. The lightweight supervisor process keeps its current code until the next full stop/start; launching through Start.bat or start.sh lets updates reload it automatically.');
            }
            console.info(`Restart requested; exiting with code ${exitCode} for relaunch.`);
            requestGracefulExit(exitCode);
        }, RESTART_RESPONSE_DELAY_MS);
    });
}

async function scheduleZipUpdate(response, stagedUpdate) {
    const helperScriptPath = path.join(serverDirectory, 'src', 'zip-update-helper.js');
    const helper = spawn(process.argv[0], [helperScriptPath, getZipUpdatePayload(stagedUpdate)], {
        cwd: serverDirectory,
        detached: true,
        stdio: process.platform === 'win32' ? ['ignore', 'inherit', 'inherit', 'ipc'] : ['ignore', 'ignore', 'ignore', 'ipc'],
        env: process.env,
        windowsHide: false,
    });

    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('The ZIP update helper did not become ready.')), 15000);
        const finish = error => {
            clearTimeout(timer);
            helper.removeListener('error', finish);
            helper.removeListener('exit', onExit);
            helper.removeListener('message', onMessage);
            if (error) { helper.kill(); reject(error); } else resolve();
        };
        const onExit = () => finish(new Error('The ZIP update helper stopped before it was ready.'));
        const onMessage = message => { if (message?.type === 'zip-update-ready') finish(); };
        helper.once('error', finish);
        helper.once('exit', onExit);
        helper.on('message', onMessage);
    });
    helper.disconnect();
    helper.unref();

    response.once('finish', () => {
        setTimeout(() => {
            console.info('ZIP update staged; initiating graceful shutdown so the helper can replace files safely.');
            requestGracefulExit(0);
        }, RESTART_RESPONSE_DELAY_MS);
    });
}

export async function scheduleServerPluginUpdate(response, stagedUpdate, {
    prepareHandoff = prepareServerPluginUpdateHandoff,
    cancelHandoff = cancelServerPluginUpdateHandoff,
    discardStaged = discardStagedServerPluginRelease,
    requestExit = requestGracefulExit,
    restartDelayMs = RESTART_RESPONSE_DELAY_MS,
} = {}) {
    const payload = getServerPluginUpdatePayload(stagedUpdate);
    const discardAfterLease = () => {
        const timer = setTimeout(() => {
            try {
                discardStaged(stagedUpdate);
            } catch (error) {
                console.error('Failed to clean up an unacknowledged server plugin update.', error);
            }
        }, SERVER_PLUGIN_PREPARE_LEASE_MS + 1000);
        timer.unref?.();
    };

    try {
        await prepareHandoff(payload);
    } catch (error) {
        try {
            await cancelHandoff(payload);
        } catch (cancelError) {
            console.error('Failed to resolve an unacknowledged server plugin update handoff.', cancelError);
            discardAfterLease();
        }
        error.serverPluginHandoffManaged = true;
        throw error;
    }
    let completed = false;
    let cancelled = false;

    const cancel = async () => {
        if (completed || cancelled) {
            return;
        }
        cancelled = true;
        try {
            await cancelHandoff(payload);
        } catch (error) {
            console.error('Failed to cancel server plugin update handoff.', error);
            discardAfterLease();
        }
    };

    if (response.destroyed) {
        await cancel();
        const error = new Error('Client disconnected before the server plugin update was accepted.');
        error.serverPluginHandoffManaged = true;
        throw error;
    }

    response.once('finish', () => {
        completed = true;
        setTimeout(() => {
            console.info(`Server plugin ${stagedUpdate.directoryName} update staged; shutting down for safe replacement.`);
            requestExit(SERVER_PLUGIN_UPDATE_EXIT_CODE);
        }, restartDelayMs);
    });
    response.once('close', () => void cancel());
    return cancel;
}

async function restoreAutoStash(git, { reason = 'after update failure' } = {}) {
    try {
        await git.stash(['pop']);
        console.info(`Auto-stashed changes restored ${reason}.`);
        return null;
    } catch (error) {
        console.warn(`Auto-stashed changes could not be restored ${reason}: ${error.message}. Your changes remain in git stash.`);
        return formatLocaleSlots(uiText('Auto-stashed changes could not be restored: ${0}. Your changes remain in git stash.'), error.message);
    }
}

async function runCommand(command, args, options = {}) {
    return await new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: serverDirectory,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            ...options,
        });

        let stdout = '';
        let stderr = '';

        child.stdout?.on('data', chunk => {
            stdout += String(chunk);
        });

        child.stderr?.on('data', chunk => {
            stderr += String(chunk);
        });

        child.once('error', reject);
        child.once('close', code => {
            if (code === 0) {
                resolve({ stdout, stderr });
                return;
            }

            const output = truncateOutput(stderr || stdout || `Command failed with exit code ${code}.`);
            const error = new Error(output);
            error.code = code;
            error.stdout = stdout;
            error.stderr = stderr;
            reject(error);
        });
    });
}

function getInstallCommand() {
    const bunLockPath = path.join(serverDirectory, 'bun.lock');
    const packageLockPath = path.join(serverDirectory, 'package-lock.json');
    const preferNodeInstall = isNativeTermuxEnvironment() && !isBunRuntime();

    if (!preferNodeInstall && (isBunRuntime() || fs.existsSync(bunLockPath)) && commandExistsSync('bun')) {
        return {
            command: 'bun',
            args: ['install'],
        };
    }

    if (fs.existsSync(packageLockPath) && commandExistsSync('npm')) {
        return {
            command: 'npm',
            args: ['ci', '--no-audit', '--no-fund', '--omit=dev'],
        };
    }

    return null;
}

async function getRepositoryStatus({ refresh = false, autoStash = getConfigValue('autoStashBeforePull', false, 'boolean') } = {}) {
    const status = {
        supported: false,
        isRepo: false,
        branch: '',
        trackingBranch: '',
        currentCommit: '',
        remoteCommit: '',
        displayBranch: '',
        ahead: 0,
        behind: 0,
        hasLocalChanges: false,
        autoStash,
        changedFiles: [],
        changedFilesCount: 0,
        canUpdate: false,
        message: '',
    };

    if (!commandExistsSync('git')) {
        status.message = uiText('Git is not available in this environment.');
        return status;
    }

    status.supported = true;

    const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
    const isRepo = await isGitRepository(git);

    if (!isRepo) {
        status.message = NON_GIT_REPOSITORY_MESSAGE;
        return status;
    }

    status.isRepo = true;
    status.branch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
    status.currentCommit = toTrimmedString(await git.revparse(['--short', 'HEAD']).catch(() => ''));

    const gitStatus = await git.status();
    status.hasLocalChanges = !gitStatus.isClean();
    status.changedFilesCount = gitStatus.files.length;
    status.changedFiles = gitStatus.files.map(file => ({
        path: file.path,
        index: file.index,
        workingDir: file.working_dir,
    }));

    const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
    status.trackingBranch = trackingBranch;
    status.displayBranch = getStatusDisplayBranch(status.branch, trackingBranch);

    if (!trackingBranch) {
        status.message = uiText('This branch is not tracking an upstream remote.');
        return status;
    }

    await refreshRepositoryRemote(git, { force: refresh });

    const [aheadRaw = '0', behindRaw = '0'] = (await git.raw(['rev-list', '--left-right', '--count', `HEAD...${trackingBranch}`]))
        .trim()
        .split(/\s+/);

    status.ahead = Number(aheadRaw) || 0;
    status.behind = Number(behindRaw) || 0;
    status.remoteCommit = toTrimmedString(await git.revparse(['--short', trackingBranch]).catch(() => ''));
    status.canUpdate = status.behind > 0 && status.ahead === 0 && (!status.hasLocalChanges || autoStash);

    if (status.behind > 0 && status.ahead > 0) {
        status.message = uiText('This branch has diverged from upstream and needs manual Git resolution.');
    } else if (status.hasLocalChanges && !autoStash) {
        status.message = uiText('Local changes are present, so auto-update is blocked to protect your work.');
    } else if (status.hasLocalChanges && autoStash) {
        status.message = formatLocaleSlots(status.behind === 1
            ? uiText('Local changes will be auto-stashed before updating. ${0} upstream commit available.')
            : uiText('Local changes will be auto-stashed before updating. ${0} upstream commits available.'), status.behind);
    } else if (status.behind > 0) {
        status.message = formatLocaleSlots(status.behind === 1
            ? uiText('${0} upstream commit available.') : uiText('${0} upstream commits available.'), status.behind);
    } else if (status.ahead > 0) {
        status.message = uiText('This branch is ahead of upstream, likely because of local bundle patches.');
    } else {
        status.message = 'Already up to date.';
    }

    return status;
}

router.post('/status', requireAdminMiddleware, async (request, response) => {
    try {
        const forceRefresh = request.body?.forceRefresh === true;
        const version = await getVersion();
        const autoStash = typeof request.body?.autoStash === 'boolean' ? request.body.autoStash : undefined;
        const repository = await getRepositoryStatus({ refresh: forceRefresh, autoStash });
        const androidRelease = await getLatestAndroidReleaseStatus(version.pkgVersion, { force: forceRefresh });
        const iosRelease = await getLatestIosReleaseStatus(version.pkgVersion, { force: forceRefresh });
        const release = repository.isRepo || androidRelease || iosRelease
            ? null : await getLatestZipReleaseStatus(version.pkgVersion, { force: forceRefresh });
        const userRoot = request.user?.directories?.root;
        response.json({
            runtime: formatRuntimeLabel(),
            configPath: getConfigFilePath(),
            installPath: path.resolve(serverDirectory),
            dataPath: userRoot ? path.resolve(userRoot) : '',
            version,
            repository,
            release,
            androidRelease,
            iosRelease,
            host: appHost(),
            canRestart: canRestartItself(),
        });
    } catch (error) {
        console.error('Failed to get server admin status.', error);
        response.status(500).json({ error: error.message || uiText('Could not load the server status.') });
    }
});

router.post('/config/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, content } = readConfigDocument();

        response.json({
            path: configPath,
            content,
            lastModifiedMs: stat.mtimeMs,
        });
    } catch (error) {
        console.error('Failed to read config.yaml.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not read config.yaml.') });
    }
});

router.post('/config/save', requireAdminMiddleware, async (request, response) => {
    try {
        const content = String(request.body?.content ?? '');
        const restart = Boolean(request.body?.restart) && canRestartItself();
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);

        if (!content.trim()) {
            return response.status(400).json({ error: uiText('The config file cannot be saved empty.') });
        }

        const { configPath, stat } = readConfigDocument();
        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);

        const parsed = yaml.parseDocument(content, { prettyErrors: true });
        if (parsed.errors.length > 0) {
            return response.status(400).json({
                error: process.env.NECONYAN_ANDROID_APP === '1' ? uiText('The Android configuration contains invalid YAML. Correct its syntax before saving.') : parsed.errors.map(error => error.message).join('\n\n'),
            });
        }

        const managedConfig = getAndroidManagedConfig();
        if (managedConfig) {
            validateAndroidConfigEdit(parsed.toJS(), managedConfig);
        } else if (process.env.NECONYAN_IOS_APP === '1') {
            // The launcher owns these fields; other settings stay editable on iPhone.
            const edited = parsed.toJS();
            if (['dataRoot', 'port', 'ssl', 'basicAuthUser'].some(key => edited?.[key] !== undefined)) validateIOSConfigEdit(edited, getIOSManagedConfig());
        }

        const nextContent = content.endsWith('\n') ? content : `${content}\n`;
        tryWriteFileSync(configPath, nextContent);
        const nextStat = fs.statSync(configPath);

        if (restart) {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                restarting: true,
                path: configPath,
                lastModifiedMs: nextStat.mtimeMs,
                message: uiText('Config saved. Restarting Neconyan now.'),
            });
        }

        return response.json({
            ok: true,
            restarting: false,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            message: canRestartItself() ? uiText('Config saved. Restart the server to apply changes.') : uiText('Config saved. Close Neconyan from the app switcher and open it again to apply changes.'),
        });
    } catch (error) {
        console.error('Failed to save config.yaml.', error);
        response.status(error.status || 500).json({ error: error.message || 'Could not save config.yaml.' });
    }
});

router.post('/config/chat-completions/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, document } = readConfigDocument();

        response.json({
            path: configPath,
            lastModifiedMs: stat.mtimeMs,
            settings: getChatCompletionConfigState(document),
        });
    } catch (error) {
        console.error('Failed to read chat completions config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not read the chat completion settings.') });
    }
});

router.post('/config/chat-completions/save', requireAdminMiddleware, async (request, response) => {
    try {
        const restart = Boolean(request.body?.restart) && canRestartItself();
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);
        const normalizedSettings = normalizeChatCompletionConfigInput(request.body?.settings);
        const { configPath, stat, document } = readConfigDocument();

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyChatCompletionConfigState(document, normalizedSettings);

        const nextStat = writeConfigDocument(configPath, document);
        const nextSettings = getChatCompletionConfigState(document);

        if (restart) {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                restarting: true,
                path: configPath,
                lastModifiedMs: nextStat.mtimeMs,
                settings: nextSettings,
                message: uiText('Chat completion server config saved. Restarting Neconyan now.'),
            });
        }

        return response.json({
            ok: true,
            restarting: false,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            settings: nextSettings,
            message: canRestartItself()
                ? uiText('Chat completion server config saved. Restart the server to apply changes.')
                : uiText('Chat completion server config saved. Close Neconyan from the app switcher and open it again to apply changes.'),
        });
    } catch (error) {
        console.error('Failed to save chat completions config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not save the chat completion settings.') });
    }
});

router.post('/config/thumbnail-settings/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, document } = readConfigDocument();
        const settings = getThumbnailConfigState(document);
        const mobileSettings = getThumbnailMobileConfigState(document);

        applyThumbnailRuntimeConfig(settings, mobileSettings);

        response.json({
            path: configPath,
            lastModifiedMs: stat.mtimeMs,
            settings,
            mobileSettings,
            runtime: {
                ...getThumbnailRuntimeSettings(),
                dimensions: getThumbnailDimensions(),
            },
            mobileRuntime: {
                ...getThumbnailMobileRuntimeSettings(),
                dimensions: getThumbnailMobileDimensions(),
            },
            recommended: NECONYAN_RECOMMENDED_THUMBNAILS,
            recommendedMobile: NECONYAN_RECOMMENDED_THUMBNAILS_MOBILE,
        });
    } catch (error) {
        console.error('Failed to read thumbnail config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not read the thumbnail settings.') });
    }
});

router.post('/config/thumbnail-settings/save', requireAdminMiddleware, async (request, response) => {
    try {
        const clearCache = Boolean(request.body?.clearCache);
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);
        const normalizedSettings = normalizeThumbnailSettingsInput(request.body?.settings);
        const normalizedMobileSettings = normalizeThumbnailSettingsInput(request.body?.mobileSettings, { mobile: true });
        const { configPath, stat, document } = readConfigDocument();

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyThumbnailConfigState(document, normalizedSettings, normalizedMobileSettings);

        const nextStat = writeConfigDocument(configPath, document);
        applyThumbnailRuntimeConfig(normalizedSettings, normalizedMobileSettings);

        let clearResult = null;
        if (clearCache) {
            clearResult = clearThumbnailCacheForUser(request.user.directories);
        }

        response.json({
            ok: true,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            settings: normalizedSettings,
            mobileSettings: normalizedMobileSettings,
            cleared: clearResult,
            message: clearResult
                ? formatLocaleSlots(clearResult.filesDeleted === 1
                    ? uiText('Thumbnail settings saved and ${0} cached file cleared.')
                    : uiText('Thumbnail settings saved and ${0} cached files cleared.'), clearResult.filesDeleted)
                : uiText('Thumbnail settings saved. New thumbnails will use these values.'),
        });
    } catch (error) {
        console.error('Failed to save thumbnail config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not save the thumbnail settings.') });
    }
});

router.post('/config/memory/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, document } = readConfigDocument();

        response.json({
            path: configPath,
            lastModifiedMs: stat.mtimeMs,
            ...getServerMemoryState(document),
        });
    } catch (error) {
        console.error('Failed to read server memory config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not read server memory settings.') });
    }
});

router.post('/config/memory/save', requireAdminMiddleware, async (request, response) => {
    try {
        if (isBunRuntime() || Boolean(appHost())) {
            return response.status(400).json({ error: uiText('Server memory configuration is only supported on standalone Node.js installs.') });
        }

        const nextCap = normalizeMemoryCapInput(request.body?.maxOldSpaceSizeMb);
        const restart = Boolean(request.body?.restart) && canRestartItself();
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);
        const { configPath, stat, document } = readConfigDocument();

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyServerMemoryConfigState(document, nextCap);

        const nextStat = writeConfigDocument(configPath, document);
        const memoryState = getServerMemoryState(document);

        if (restart) {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                restarting: true,
                serverBootId: getServerBootId(),
                path: configPath,
                lastModifiedMs: nextStat.mtimeMs,
                maxOldSpaceSizeMb: nextCap,
                ...memoryState,
                message: uiText('Server memory limit saved. Restarting Neconyan now.'),
            });
        }

        return response.json({
            ok: true,
            restarting: false,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            maxOldSpaceSizeMb: nextCap,
            ...memoryState,
            message: uiText('Server memory limit saved. Restart the server to apply changes.'),
        });
    } catch (error) {
        console.error('Failed to save server memory config settings.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not save server memory settings.') });
    }
});

router.post('/thumbnails/clear-cache', requireAdminMiddleware, async (request, response) => {
    try {
        const result = clearThumbnailCacheForUser(request.user.directories);
        response.json({
            ok: true,
            cleared: result,
            message: formatLocaleSlots(result.filesDeleted === 1
                ? uiText('Cleared ${0} cached thumbnail file.') : uiText('Cleared ${0} cached thumbnail files.'), result.filesDeleted),
        });
    } catch (error) {
        console.error('Failed to clear thumbnail cache.', error);
        response.status(error.status || 500).json({ error: error.message || uiText('Could not clear the thumbnail cache.') });
    }
});

router.post('/crash-reports/status', requireAdminMiddleware, (_request, response) => {
    response.set('Cache-Control', 'no-store');
    return response.json(getCrashReportStatus());
});

router.post('/crash-reports', requireAdminMiddleware, (request, response) => {
    response.set('Cache-Control', 'no-store');
    return response.json({ reports: getCrashReports() });
});

router.post('/logs', requireAdminMiddleware, async (request, response) => {
    try {
        const limit = normalizeInteger(request.body?.limit, { min: 50, max: 600, fallback: 250 });
        const afterId = normalizeInteger(request.body?.afterId, { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });

        response.json(getServerLogSnapshot({ limit, afterId }));
    } catch (error) {
        console.error('Failed to read server console logs.', error);
        response.status(500).json({ error: error.message || uiText('Could not read the server log.') });
    }
});

router.get('/server-plugins/capabilities', requireAdminMiddleware, (_request, response) => {
    const capabilities = getServerPluginUpdateCapabilities();
    const serverPluginsEnabled = getConfigValue('enableServerPlugins', false, 'boolean');

    response.json({
        ...capabilities,
        available: capabilities.available && serverPluginsEnabled,
        serverPluginsEnabled,
        serverBootId: getServerBootId(),
    });
});

router.post('/server-plugins/apply-release', requireAdminMiddleware, async (request, response) => {
    if (rejectInAppRestart(response)) return;
    let stagedUpdate = null;
    let cancelHandoff = null;

    try {
        if (!getConfigValue('enableServerPlugins', false, 'boolean')) {
            return response.status(409).json({
                error: 'Server plugins are disabled in config.yaml.',
                code: 'server_plugins_disabled',
            });
        }

        const capabilities = getServerPluginUpdateCapabilities();
        if (!capabilities.available) {
            return response.status(503).json({
                error: capabilities.safeRestart
                    ? 'Git and npm are required for automatic server plugin updates.'
                    : 'This Neconyan process is not managed by the built-in supervisor.',
                code: capabilities.safeRestart ? 'tooling_unavailable' : 'safe_restart_unavailable',
            });
        }

        stagedUpdate = await stageServerPluginRelease({
            pluginsRoot: path.join(serverDirectory, 'plugins'),
            directoryName: request.body?.directoryName,
            targetVersion: request.body?.targetVersion,
        });

        if (stagedUpdate.action === 'unchanged') {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                action: 'restart',
                restarting: true,
                currentVersion: stagedUpdate.currentVersion,
                targetVersion: stagedUpdate.targetVersion,
                serverBootId: getServerBootId(),
                message: `Server plugin v${stagedUpdate.targetVersion} is installed. Restarting Neconyan to activate it.`,
            });
        }

        cancelHandoff = await scheduleServerPluginUpdate(response, stagedUpdate);

        return response.status(202).json({
            ok: true,
            action: 'updated',
            restarting: true,
            currentVersion: stagedUpdate.currentVersion,
            targetVersion: stagedUpdate.targetVersion,
            tag: stagedUpdate.tag,
            commit: stagedUpdate.commit,
            serverBootId: getServerBootId(),
            message: `Server plugin ${stagedUpdate.tag} staged. Restarting Neconyan to replace it safely.`,
        });
    } catch (error) {
        if (cancelHandoff) {
            await cancelHandoff();
        } else if (!error.serverPluginHandoffManaged) {
            discardStagedServerPluginRelease(stagedUpdate);
        }
        console.error('Failed to apply server plugin release.', error);
        return response.status(error.status || 500).json({
            error: error.message || 'Could not install the server plugin update.',
            code: error.code || 'server_plugin_update_failed',
        });
    }
});

router.post('/restart', requireAdminMiddleware, async (_request, response) => {
    if (rejectInAppRestart(response)) return;
    try {
        scheduleRestart(response);
        response.status(202).json({
            ok: true,
            restarting: true,
            serverBootId: getServerBootId(),
            message: formatLocaleSlots(uiText('${0} is restarting.'), APP_NAME),
        });
    } catch (error) {
        console.error('Failed to restart server.', error);
        response.status(500).json({ error: error.message || uiText('Could not restart the server. Try again in a moment.') });
    }
});

router.post('/zip-update', requireAdminMiddleware, async (_request, response) => {
    if (process.env.NECONYAN_ANDROID_APP === '1' || process.env.NECONYAN_IOS_APP === '1') {
        return response.status(400).json({ error: uiText('Update the installed phone app instead of replacing its bundled server files.') });
    }
    if (zipUpdatePending) return response.status(409).json({ error: uiText('A ZIP update is already being prepared.') });
    zipUpdatePending = true;
    let stagedUpdate = null;
    let handedOff = false;

    try {
        const version = await getVersion();
        const repository = await getRepositoryStatus();

        if (repository.isRepo) {
            return response.status(400).json({ error: uiText('This copy of Neconyan was set up with Git (a tool that tracks code changes), so update it through Git.'), repository });
        }

        const release = await getLatestZipReleaseStatus(version.pkgVersion, { force: true });

        if (!release.supported) {
            return response.status(400).json({
                error: release.message || uiText('ZIP updates are unavailable for this installation.'),
                version,
                repository,
                release,
            });
        }

        if (!release.checked) {
            return response.status(502).json({ error: release.message || uiText('Could not check GitHub for new releases. Try again later.'), release });
        }

        if (!release.canUpdate) {
            return response.json({
                updated: false,
                restarting: false,
                message: release.message || 'Already up to date.',
                version,
                repository,
                release,
            });
        }

        stagedUpdate = await stageZipReleaseUpdate(release);
        await scheduleZipUpdate(response, stagedUpdate);
        handedOff = true;

        response.status(202).json({
            updated: true,
            restarting: true,
            message: formatLocaleSlots(uiText('ZIP release v${0} downloaded. Restarting Neconyan to replace app files safely.'), release.latestVersion),
            version,
            repository,
            release: {
                ...release,
                staged: true,
            },
        });

        stagedUpdate = null;
    } catch (error) {
        if (stagedUpdate?.stagingRoot) {
            fs.rmSync(stagedUpdate.stagingRoot, { recursive: true, force: true });
        }
        console.error('Failed to start ZIP update.', error);
        response.status(500).json({ error: error.message || uiText('Could not start the ZIP update.') });
    } finally {
        if (!handedOff) zipUpdatePending = false;
    }
});

router.post('/update', requireAdminMiddleware, async (request, response) => {
    if (rejectInAppRestart(response)) return;
    let git = null;
    let stashed = false;
    let restorePending = false;
    let stashPopWarning = null;
    try {
        const autoStash = typeof request.body?.autoStash === 'boolean'
            ? request.body.autoStash : getConfigValue('autoStashBeforePull', false, 'boolean');
        const repository = await getRepositoryStatus({ refresh: true, autoStash });

        if (!repository.supported) {
            return response.status(400).json({ error: repository.message || uiText('Git updates are not available on this server.') });
        }

        if (!repository.isRepo) {
            return response.status(400).json({ error: repository.message || NON_GIT_REPOSITORY_MESSAGE });
        }

        if (!repository.trackingBranch) {
            return response.status(409).json({ error: repository.message || uiText('This branch is not linked to a remote copy of the code, so it cannot be updated automatically.'), repository });
        }

        git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });

        if (repository.hasLocalChanges) {
            if (!autoStash) {
                return response.status(409).json({ error: repository.message || uiText('This copy has local changes, so the automatic update was stopped.'), repository });
            }
            try {
                await git.stash(['push', '-u', '-m', 'Neconyan auto-stash before update']);
                stashed = true;
                restorePending = true;
                console.info('Local changes, including untracked files, stashed before update.');
            } catch (stashError) {
                console.error('Failed to stash local changes.', stashError);
                return response.status(500).json({ error: uiText('Could not set aside your local changes. The update was not started.') });
            }
        }

        if (repository.ahead > 0 && repository.behind > 0) {
            if (stashed) {
                restorePending = false;
                stashPopWarning = await restoreAutoStash(git, { reason: 'after diverged-branch update stop' });
            }
            return response.status(409).json({ error: repository.message || uiText('This copy and the remote copy have different changes, so it cannot be updated automatically.'), repository, stashed, stashPopWarning });
        }

        if (repository.behind === 0) {
            if (stashed) {
                restorePending = false;
                stashPopWarning = await restoreAutoStash(git, { reason: 'after no-op update' });
            }
            return response.json({
                updated: false,
                restarting: false,
                stashed,
                stashPopWarning,
                message: formatLocaleSlots(uiText('Already up to date on ${0} tracking ${1}.'), repository.branch || 'current branch', repository.trackingBranch),
                repository,
            });
        }

        await git.fetch();
        await git.raw(['merge', '--ff-only', repository.trackingBranch]);

        if (stashed) {
            restorePending = false;
            stashPopWarning = await restoreAutoStash(git, { reason: 'after update' });
        }

        const installCommand = getInstallCommand();
        let installResult = null;
        let restorePackageLockAfterInstall = false;

        if (installCommand) {
            restorePackageLockAfterInstall = installCommand.command === 'npm'
                && installCommand.args.includes('ci')
                && commandExistsSync('git')
                && fs.existsSync(path.join(serverDirectory, 'package-lock.json'));
            installResult = await runCommand(installCommand.command, installCommand.args);

            if (restorePackageLockAfterInstall) {
                await runCommand('git', ['restore', '--', 'package-lock.json']).catch(() => null);
            }
        }

        const nextRepository = await getRepositoryStatus({ autoStash });
        const nextVersion = await getVersion();

        scheduleRestart(response, { reloadSupervisor: true });

        response.status(202).json({
            updated: true,
            restarting: true,
            stashed,
            stashPopWarning,
            message: stashPopWarning || formatLocaleSlots(uiText('Update applied from ${0}. Restarting Neconyan now.'), repository.trackingBranch),
            version: nextVersion,
            repository: nextRepository,
            install: installResult ? {
                command: [installCommand.command, ...installCommand.args].join(' '),
                stdout: truncateOutput(installResult.stdout),
                stderr: truncateOutput(installResult.stderr),
            } : null,
        });
    } catch (error) {
        console.error('Failed to update Neconyan.', error);
        if (restorePending && git) {
            stashPopWarning = await restoreAutoStash(git, { reason: 'after update failure' });
        }
        response.status(500).json({
            error: error.message || 'Could not update Neconyan.',
            stashed,
            stashPopWarning,
        });
    }
});

router.post('/branches', requireAdminMiddleware, async (_request, response) => {
    try {
        if (!commandExistsSync('git')) {
            return response.status(400).json({ error: uiText('Git (a tool that tracks code changes) is not installed on this server.') });
        }

        const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
        const isRepo = await isGitRepository(git);

        if (!isRepo) {
            return response.status(400).json({ error: NON_GIT_REPOSITORY_MESSAGE });
        }

        // Get current branch
        const currentBranch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
        const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
        const displayBranch = getStatusDisplayBranch(currentBranch, trackingBranch);

        // Get all remote branches
        await git.fetch(['--all', '--prune']);
        const branchSummary = await git.branch(['-r']);
        const branches = getBranchDisplayNames(getRemoteBranchesFromSummary(branchSummary));

        response.json({
            currentBranch,
            displayBranch,
            branches,
        });
    } catch (error) {
        console.error('Failed to list branches.', error);
        response.status(500).json({ error: error.message || uiText('Could not load the branch list.') });
    }
});

router.post('/switch-branch', requireAdminMiddleware, async (request, response) => {
    if (rejectInAppRestart(response)) return;
    try {
        if (typeof request.body?.branch !== 'string') {
            return response.status(400).json({ error: uiText('Choose a branch first.') });
        }
        const branch = request.body.branch.trim();
        const autoStash = Boolean(request.body?.autoStash);

        if (!branch) {
            return response.status(400).json({ error: uiText('Choose a branch first.') });
        }

        if (branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.lock')
            || branch.includes('..') || branch.includes('@{') || branch.includes('\\')
            || /[\x00-\x20\x7f~^:?*[]/.test(branch)
            || branch.split('/').some(part => !part || part.startsWith('.') || part.startsWith('-'))) {
            return response.status(400).json({ error: uiText('That branch name is not valid.') });
        }

        if (!commandExistsSync('git')) {
            return response.status(400).json({ error: uiText('Git (a tool that tracks code changes) is not installed on this server.') });
        }

        const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
        const isRepo = await isGitRepository(git);

        if (!isRepo) {
            return response.status(400).json({ error: NON_GIT_REPOSITORY_MESSAGE });
        }

        // Check for local changes
        const gitStatus = await git.status();
        const hasLocalChanges = !gitStatus.isClean();

        if (hasLocalChanges && !autoStash) {
            return response.status(400).json({
                error: uiText('You have local changes. Turn on auto-stash (sets them aside during the switch), or save or discard them first.'),
                hasLocalChanges: true,
                changedFiles: gitStatus.files.slice(0, 10).map(f => f.path),
            });
        }

        let branchSummary = await git.branch(['-r']);
        let remoteBranches = getRemoteBranchesFromSummary(branchSummary);
        let remoteBranch = resolveRemoteBranchName(remoteBranches, branch);

        if (!remoteBranch) {
            await git.fetch(['--all', '--prune']);
            branchSummary = await git.branch(['-r']);
            remoteBranches = getRemoteBranchesFromSummary(branchSummary);
            remoteBranch = resolveRemoteBranchName(remoteBranches, branch);
        }

        const localBranches = await git.branchLocal();
        const isLocalBranch = localBranches.all.includes(branch);

        if (!remoteBranch && !isLocalBranch) {
            return response.status(404).json({ error: formatLocaleSlots(uiText('Branch "${0}" was not found.'), branch) });
        }

        // Stash if needed
        if (hasLocalChanges && autoStash) {
            await git.stash(['push', '-u', '-m', `Auto-stash before switching to ${branch}`]);
        }

        const currentBranch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));

        if (remoteBranch && isRuntimeBranch(currentBranch)) {
            await git.raw(['checkout', '-B', currentBranch, remoteBranch]);
            await git.raw(['branch', `--set-upstream-to=${remoteBranch}`, currentBranch]);
        } else if (isLocalBranch) {
            await git.checkout(branch);
        } else {
            const targetLocalBranch = branch.startsWith('origin/') ? branch.slice('origin/'.length) : branch;
            if (localBranches.all.includes(targetLocalBranch)) {
                await git.checkout(targetLocalBranch);
            } else {
                await git.checkoutBranch(targetLocalBranch, remoteBranch);
            }
        }

        // Try to pop stash if we stashed
        let stashRestored = false;
        if (hasLocalChanges && autoStash) {
            try {
                await git.stash(['pop']);
                stashRestored = true;
            } catch (stashError) {
                console.warn('Failed to restore stash after branch switch:', stashError);
            }
        }

        // Schedule restart
        scheduleRestart(response, { reloadSupervisor: true });

        response.status(202).json({
            ok: true,
            branch,
            stashed: hasLocalChanges && autoStash,
            stashRestored,
            restarting: true,
            message: formatLocaleSlots(uiText('Switched to branch "${0}". Restarting Neconyan now.'), branch),
        });
    } catch (error) {
        console.error('Failed to switch branch.', error);
        response.status(500).json({ error: error.message || uiText('Could not switch branch.') });
    }
});
