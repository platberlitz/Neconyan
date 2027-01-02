import { describeServerWrite } from '../../public/scripts/chat-server-writes.js';
import { serverWritesBetween } from '../roleplay-server-writes.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';
import { isUtf8 } from 'node:buffer';
import { isDeepStrictEqual, TextDecoder, types } from 'node:util';

import express from 'express';
import sanitize from 'sanitize-filename';
import _ from 'lodash';

import { acquireChatFileLock, withChatFileLocks } from '../chat-file-lock.js';
import { PATCH_BASE_ERROR, canonicalText, chatContentHash, chatPatchIndex, chatPatchMismatch, composePatchedChat, parseBaseMessages, parseChatHeaderBytes, patchedBytesMatch, rememberChatPatchIndex } from '../chat-patch.js';
import { digestKeptFingerprints } from '../../public/scripts/chat-patch-fingerprint.js';
import { cachedFilePath, createFileSummaryCache, createLimiter, fileStatIdentity, sameFileStatIdentity } from '../file-summary-cache.js';
import { collectRecentChatFiles, selectRecentChatFiles } from '../chat-library-inventory.js';
import { createChatSearchMatcher, foldSearchText } from '../chat-search-matcher.js';
import validateAvatarUrlMiddleware from '../middleware/validateFileName.js';
import { renameChatFile } from '../chat-rename.js';
import { captureBranchMemory, chatMemoryExists, removeChatMemory, renameChatMemory } from '../mewmory/store.js';
import { assertStoryCastFits } from '../story-studio/cast-limits.js';
import { checkStoryStudioMove, deleteStoryStudioSidecar, moveStoryStudioSidecar } from './story-studio.js';
import { disposalOf, operationKeyOf, receiptOfOperation, sendLitterboxError, withMove } from '../litterbox/disposal.js';
import { beginChatDeleteLocked, captureChat, finishChatDeleteLocked, LITTERBOX_KIND_HOOKS } from '../litterbox/kinds.js';
import { applyOverflowHiding, prepareAutomaticHiding, prepareMessageHidingPolicy } from '../mewmory/hiding.js';
import { confirmRoleplayAccount, inspectRoleplayFile, inspectRoleplayFileStat, readRoleplayFile, readRoleplayWriteJournal, roleplayAvatarOwner, roleplayError, roleplayFilePhysical, roleplayHash, roleplayLease, roleplayPathKey,
    sameRoleplayFile, sameRoleplayFileStat, saveRoleplayAccount, withExistingRoleplayAccount, withRoleplayAccount, withUntrackedRoleplayFiles } from '../roleplay-store.js';
import { registerMemoryReclaimer } from '../memory-pressure.js';
import { createUtf8Validator, invalidUtf8Error } from '../utf8-validation.js';
import { normaliseRoleplayLocator, readRoleplayChatLocked, roleplayChatPath, ROLEPLAY_METADATA_KEY } from '../generation/roleplay-source.js';
import { cleanupRoleplayReceiptsLocked, commitRoleplayLifecycleLocked, commitSingleChatImport, forgetRoleplayReceiptLocked, commitSingleChatWriteLocked, repairSingleChatWriteLocked, roleplayTrackedInstance, settleRoleplayPendingLocked } from '../roleplay-lifecycle.js';
import {
    chatJsonlEqualsRecords,
    clearChatRecoveryState,
    createCharacterChatTarget,
    createGroupChatTarget,
    detachChatHeader,
    getChatRecoveryPaths,
    isRecognizedChatHeader,
    loadActiveChatWithRecovery,
    markChatDeleted,
    normalizeChatRecoveryTarget,
    parseChatJsonl,
    readChatJsonlStrict,
    removeLatestChatSnapshotIfMatches,
    rekeyChatRecoveryState,
    runChatRecoveryBestEffort,
    seedLatestChatSnapshot,
    writeLatestChatSnapshot,
} from '../chat-recovery.js';
import {
    getConfigValue,
    tryParse,
    generateTimestamp,
    formatBytes,
    color,
    recoverFileWriteSync,
    tryWriteFileSync,
    tryDeleteFile,
    isPathUnderParent,
    uuidv4,
    decodeFileWriteRecovery,
} from '../util.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const isBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxBackupsPerName = Number(getConfigValue('backups.common.numberOfBackups', 50, 'number'));
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const throttleInterval = Number(getConfigValue('backups.chat.throttleInterval', 10_000, 'number'));
const checkIntegrity = !!getConfigValue('backups.chat.checkIntegrity', true, 'boolean');
const isBackupLoggingEnabled = !!getConfigValue('backups.chat.logging', false, 'boolean');

export const CHAT_BACKUPS_PREFIX = 'chat_';
const CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX = 'chat_forced_overwrite_';
const CHAT_PRE_WRITE_BACKUPS_PREFIX = 'chat_pre_write_';
const PRE_WRITE_BACKUP_RING_SIZE = 3;

/**
 * Trims regular chat backups only. `CHAT_BACKUPS_PREFIX` is a prefix of the pre-write and
 * forced-overwrite prefixes, so a plain prefix sweep would also rotate away those recovery layers.
 * @param {string} directory The user's backup directory.
 * @param {number} limit Maximum number of regular chat backups to keep.
 */
export function removeOldRegularChatBackups(directory, limit) {
    trimBackups(listRegularChatBackups(directory), limit);
}

function listRegularChatBackups(directory) {
    const reservedPrefixes = [CHAT_PRE_WRITE_BACKUPS_PREFIX, CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX];
    return listBackups(directory, file => file.startsWith(CHAT_BACKUPS_PREFIX) && !reservedPrefixes.some(reserved => file.startsWith(reserved)));
}

function logBackupEvent(action, details = {}) {
    if (!isBackupLoggingEnabled) {
        return;
    }

    const fields = Object.entries(details)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(' ');
    console.info(color.cyan(`[Backup] ${action}${fields ? ` ${fields}` : ''}`));
}

function getSerializedBackupSizeDetails(data) {
    const sizeBytes = Buffer.isBuffer(data) ? data.byteLength : Buffer.byteLength(String(data ?? ''), 'utf8');
    return {
        bytes: sizeBytes,
        size: formatBytes(sizeBytes),
    };
}

function getChatBackupType(backupPrefix) {
    if (backupPrefix === CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX) {
        return 'forced-overwrite';
    }

    if (backupPrefix === CHAT_PRE_WRITE_BACKUPS_PREFIX) {
        return 'pre-write';
    }

    return 'regular';
}

// Only the first line changes when a chat is normalised for backup comparison (the integrity slug
// leaves its metadata), so the rest is compared where it is instead of splitting and re-joining it.
function normalizeFirstLineForBackupComparison(firstLine) {
    if (!firstLine) {
        return firstLine;
    }

    try {
        const header = JSON.parse(firstLine);
        if (!isPlainObject(header?.chat_metadata)) {
            return firstLine;
        }

        const chatMetadata = { ...header.chat_metadata };
        delete chatMetadata.integrity;
        return JSON.stringify({ ...header, chat_metadata: chatMetadata });
    } catch {
        return firstLine;
    }
}

function splitSerializedChatForBackupComparison(data) {
    const serialized = String(data ?? '');
    const newline = serialized.indexOf('\n');
    const firstLine = newline === -1 ? serialized : serialized.slice(0, newline);
    const rest = newline === -1 ? '' : serialized.slice(newline);

    return { firstLine: normalizeFirstLineForBackupComparison(firstLine), rest };
}

function isSameSerializedChatForBackup(left, right) {
    const leftParts = splitSerializedChatForBackupComparison(left);
    const rightParts = splitSerializedChatForBackupComparison(right);
    return leftParts.firstLine === rightParts.firstLine && leftParts.rest === rightParts.rest;
}

function firstNonBlankChatLine(bytes) {
    for (let start = 0; start <= bytes.length;) {
        const end = bytes.indexOf(0x0a, start);
        const line = bytes.toString('utf8', start, end === -1 ? bytes.length : end);
        if (line.trim() || end === -1) {
            return line.trim() ? line : undefined;
        }
        start = end + 1;
    }
    return undefined;
}

function getSerializedChatIntegrity(serializedChat) {
    const headerLine = Buffer.isBuffer(serializedChat) ? firstNonBlankChatLine(serializedChat) : String(serializedChat ?? '').split('\n').find(line => line.trim());
    if (!headerLine) {
        return '';
    }

    try {
        const integrity = JSON.parse(headerLine.replace(/^\uFEFF/, ''))?.chat_metadata?.integrity;
        return typeof integrity === 'string' && integrity ? integrity : '';
    } catch {
        return '';
    }
}

function normalizeChatMessageExtraForComparison(extra) {
    if (!isPlainObject(extra)) {
        return extra;
    }

    const normalized = JSON.parse(JSON.stringify(extra));
    if (Object.hasOwn(normalized, 'file')) {
        normalized.files = Array.isArray(normalized.files) ? normalized.files : [];
        if (normalized.file) {
            normalized.files.push(normalized.file);
        }
        delete normalized.file;
    }
    if (Array.isArray(normalized.image_swipes)) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        for (const imageUrl of normalized.image_swipes) {
            if (typeof imageUrl === 'string' && imageUrl) {
                normalized.media_display = 'gallery';
                normalized.media.push({ type: 'image', url: imageUrl });
            }
        }
        delete normalized.image_swipes;
    }
    if (Object.hasOwn(normalized, 'image')) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        const imageUrl = normalized.image;
        if (typeof imageUrl === 'string' && imageUrl) {
            normalized.media.push({ type: 'image', url: imageUrl });
        }
        if (normalized.media_display === 'gallery') {
            const selectedIndex = normalized.media.findIndex(media => media.url === imageUrl);
            if (selectedIndex > -1) {
                normalized.media_index = selectedIndex;
            }
        }
        normalized.media = normalized.media.filter((media, index, allMedia) => index === allMedia.findIndex(other => other.url === media.url));
        delete normalized.image;
    }
    if (Object.hasOwn(normalized, 'video')) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        if (typeof normalized.video === 'string' && normalized.video) {
            normalized.media.push({ type: 'video', url: normalized.video });
        }
        delete normalized.video;
    }
    return normalized;
}

function normalizeChatMessageForComparison(message, chatMetadata, messageCount) {
    // Reparse JSONL data so retained and synthesized nested values share one realm for strict comparison.
    const normalized = JSON.parse(JSON.stringify(message));
    normalized.extra = normalizeChatMessageExtraForComparison(normalized.extra);
    if (normalized.is_user || normalized.extra?.isSmallSys) {
        return normalized;
    }

    if (!Array.isArray(normalized.swipes)) {
        normalized.swipes = [normalized.mes ?? ''];
    }
    if (typeof normalized.swipe_id !== 'number') {
        normalized.swipe_id = 0;
    }
    const createSwipeInfo = () => {
        const info = { extra: {} };
        for (const key of ['send_date', 'gen_started', 'gen_finished']) {
            if (normalized[key] !== undefined) {
                info[key] = normalized[key];
            }
        }
        return info;
    };
    if (!Array.isArray(normalized.swipe_info)) {
        normalized.swipe_info = normalized.swipes.map(createSwipeInfo);
    }
    for (let index = 0; index < normalized.swipes.length; index++) {
        if (typeof normalized.swipes[index] !== 'string') {
            normalized.swipes[index] = '';
        }
        if (!isPlainObject(normalized.swipe_info[index])) {
            normalized.swipe_info[index] = createSwipeInfo();
        }
    }

    const activeSwipe = normalized.swipe_id;
    if (typeof normalized.swipes[activeSwipe] === 'string' && isPlainObject(normalized.swipe_info[activeSwipe])) {
        if (chatMetadata.tainted || messageCount > 1) {
            normalized.swipes[activeSwipe] = normalized.mes;
        }
        const swipeInfo = normalized.swipe_info[activeSwipe];
        for (const key of ['send_date', 'gen_started', 'gen_finished']) {
            if (normalized[key] === undefined) {
                delete swipeInfo[key];
            } else {
                swipeInfo[key] = normalized[key];
            }
        }
        if (normalized.extra === undefined) {
            delete swipeInfo.extra;
        } else {
            swipeInfo.extra = JSON.parse(JSON.stringify(normalized.extra));
        }
    }
    return normalized;
}

// A parsed chat ready to compare: the header is normalised here and each message is normalised
// only when it is compared, so two whole normalised copies of a chat never exist together.
function getChatSaveComparisonSide(data, options = {}) {
    const parsedChat = Array.isArray(data)
        ? { status: isValidChatSavePayload(data) ? 'ok' : 'invalid', records: data }
        : parseChatJsonl(String(data ?? ''));
    if (parsedChat.status !== 'ok') {
        return null;
    }

    const [header, ...messages] = parsedChat.records;
    return { ...getChatSaveComparisonHeader(header, options), messages };
}

// What is compared of a header: its metadata less the integrity slug, and less what is derived and rebuilt on load.
function getChatSaveComparisonHeader(header, { ignoreDerivedMetadata = true, ignoreRoleplayMarker = false } = {}) {
    const chatMetadata = { ...header.chat_metadata };
    delete chatMetadata.integrity;
    if (ignoreRoleplayMarker) delete chatMetadata.neconyan_roleplay;
    if (ignoreDerivedMetadata) {
        delete chatMetadata.chat_id_hash;
        if (isPlainObject(chatMetadata.variables) && Object.keys(chatMetadata.variables).length === 0) {
            delete chatMetadata.variables;
        }
    }

    // Neconyan: chat loads retain chat_metadata but discard and recreate the outer header envelope.
    return { header: { chat_metadata: chatMetadata }, chatMetadata };
}

function getComparableChatMessage(side, index) {
    return normalizeChatMessageForComparison(side.messages[index], side.chatMetadata, side.messages.length);
}

function isSameChatSaveContent(left, right, options = {}) {
    const leftSide = getChatSaveComparisonSide(left, options);
    const rightSide = getChatSaveComparisonSide(right, options);
    // Both sides have the same header and message count here, so a message is normalised the same way on
    // each side: two messages that are already identical need no normalising to be found identical.
    return leftSide !== null && rightSide !== null
        && isDeepStrictEqual(leftSide.header, rightSide.header)
        && leftSide.messages.length === rightSide.messages.length
        && leftSide.messages.every((message, index) => isDeepStrictEqual(message, rightSide.messages[index])
            || isDeepStrictEqual(getComparableChatMessage(leftSide, index), getComparableChatMessage(rightSide, index)));
}

// Neconyan: true when the incoming save keeps the existing metadata and every message unchanged
// and in order, so it can only append without rolling back another client's metadata changes.
function isChatSaveExtension(newSerializedChat, existingSerializedChat, options = {}) {
    const incoming = getChatSaveComparisonSide(newSerializedChat, options);
    const existing = getChatSaveComparisonSide(existingSerializedChat, options);
    return incoming !== null && existing !== null
        && isDeepStrictEqual(incoming.header, existing.header)
        && incoming.messages.length >= existing.messages.length
        && existing.messages.every((_, index) => isDeepStrictEqual(getComparableChatMessage(incoming, index), getComparableChatMessage(existing, index)));
}

// A copy's name ends in its time and, since copies got one, a unique id. Matching the whole ending keeps the copies
// of 'Nova 2' out of the ones that belong to 'Nova'.
const BACKUP_NAME_ENDING = /^\d{8}-\d{6}(?:_[0-9a-f-]+)?\.jsonl$/i;

function isBackupNamed(fileName, prefix) {
    return fileName.startsWith(prefix) && BACKUP_NAME_ENDING.test(fileName.slice(prefix.length));
}

function getLatestBackupFilePath(directory, prefix) {
    // Stat once per candidate: sorting must not re-stat the same file O(log n) times,
    // and the name tie-break for equal mtimes is preserved.
    const backupFiles = fs.readdirSync(directory)
        .filter(fileName => isBackupNamed(fileName, prefix))
        .flatMap(fileName => {
            const filePath = path.join(directory, fileName);
            const stats = fs.statSync(filePath, { throwIfNoEntry: false });
            return stats ? [{ fileName, filePath, mtimeMs: stats.mtimeMs }] : [];
        })
        .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.fileName.localeCompare(a.fileName));

    return backupFiles[0]?.filePath ?? null;
}

// The same answer as isSameSerializedChatForBackup on the backup read as text, streamed in small
// chunks so a large backup neither loads a whole-file Buffer nor builds a second UTF-8 Buffer for
// the chat. A file that is not valid UTF-8 falls back to reading as text exactly as it used to be.
function isDuplicateOfBackupFile(backupFile, data) {
    if (!fs.existsSync(backupFile)) {
        return false;
    }

    const isBufferData = Buffer.isBuffer(data);
    let dataFirstLine = '';
    let dataRestText = '';
    let dataRestBytes = null;
    if (isBufferData) {
        const newlineByteIndex = data.indexOf(0x0a);
        const rawFirstLine = newlineByteIndex === -1
            ? data.toString('utf8')
            : data.subarray(0, newlineByteIndex).toString('utf8');
        dataFirstLine = splitSerializedChatForBackupComparison(rawFirstLine).firstLine;
        dataRestBytes = newlineByteIndex === -1 ? Buffer.alloc(0) : data.subarray(newlineByteIndex);
    } else {
        const dataParts = splitSerializedChatForBackupComparison(data);
        dataFirstLine = dataParts.firstLine;
        dataRestText = dataParts.rest;
    }

    const chunk = Buffer.allocUnsafe(64 * 1024);
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let firstLine = '';
    let sawNewline = false;
    let sawAnyBytes = false;
    let restCursor = 0;
    let fd = null;

    const verifyTrailingUtf8 = () => {
        const probe = Buffer.allocUnsafe(4);
        const probeBytes = fs.readSync(fd, probe, 0, probe.length, null);
        if (probeBytes > 0) {
            decoder.decode(probe.subarray(0, probeBytes), { stream: true });
        } else {
            decoder.decode();
        }
    };

    const consumeRestBytes = (slice) => {
        if (!slice.length) {
            return true;
        }
        if (restCursor + slice.length > dataRestBytes.length) {
            verifyTrailingUtf8();
            return false;
        }
        if (!slice.equals(dataRestBytes.subarray(restCursor, restCursor + slice.length))) {
            verifyTrailingUtf8();
            return false;
        }
        restCursor += slice.length;
        return true;
    };

    const consumeText = (text) => {
        if (!text) {
            return true;
        }
        if (!sawNewline) {
            const newlineIndex = text.indexOf('\n');
            if (newlineIndex === -1) {
                firstLine += text;
                return true;
            }
            firstLine += text.slice(0, newlineIndex);
            sawNewline = true;
            if (splitSerializedChatForBackupComparison(firstLine).firstLine !== dataFirstLine) {
                return false;
            }
            const remainder = text.slice(newlineIndex);
            if (!dataRestText.startsWith(remainder, restCursor)) {
                return false;
            }
            restCursor += remainder.length;
            return true;
        }
        if (!dataRestText.startsWith(text, restCursor)) {
            return false;
        }
        restCursor += text.length;
        return true;
    };

    try {
        fd = fs.openSync(backupFile, 'r');
        while (true) {
            const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (bytesRead === 0) {
                break;
            }
            sawAnyBytes = true;
            const slice = chunk.subarray(0, bytesRead);
            if (isBufferData) {
                if (!sawNewline) {
                    const newlineByteIndex = slice.indexOf(0x0a);
                    if (newlineByteIndex === -1) {
                        firstLine += decoder.decode(slice, { stream: true });
                        continue;
                    }
                    firstLine += decoder.decode(slice.subarray(0, newlineByteIndex), { stream: false });
                    sawNewline = true;
                    if (splitSerializedChatForBackupComparison(firstLine).firstLine !== dataFirstLine) {
                        return false;
                    }
                    const restSlice = slice.subarray(newlineByteIndex);
                    decoder.decode(restSlice, { stream: true });
                    if (!consumeRestBytes(restSlice)) {
                        return false;
                    }
                } else {
                    decoder.decode(slice, { stream: true });
                    if (!consumeRestBytes(slice)) {
                        return false;
                    }
                }
            } else {
                const decoded = decoder.decode(slice, { stream: true });
                if (!consumeText(decoded)) {
                    return false;
                }
            }
        }
        if (!sawAnyBytes) {
            return false;
        }
        const tail = decoder.decode();
        if (isBufferData) {
            if (!sawNewline) {
                firstLine += tail;
            }
        } else if (!consumeText(tail)) {
            return false;
        }
    } catch (error) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch { /* ignore */ }
            fd = null;
        }
        if (error instanceof TypeError) {
            try {
                const bytes = fs.readFileSync(backupFile);
                if (!bytes?.length) {
                    return false;
                }
                const expectedText = isBufferData ? data.toString('utf8') : data;
                return isSameSerializedChatForBackup(bytes.toString('utf8'), expectedText);
            } catch (readError) {
                console.error(`Error reading ${backupFile}: ${readError.message}`);
                return false;
            }
        }
        console.error(`Error reading ${backupFile}: ${error.message}`);
        return false;
    } finally {
        if (fd !== null) {
            fs.closeSync(fd);
        }
    }

    if (!sawNewline) {
        const restEmpty = isBufferData ? dataRestBytes.length === 0 : dataRestText === '';
        return restEmpty && splitSerializedChatForBackupComparison(firstLine).firstLine === dataFirstLine;
    }
    return isBufferData ? restCursor === dataRestBytes.length : restCursor === dataRestText.length;
}

function findDuplicateOfLatestBackup(directory, backupPrefix, data) {
    const latestBackupFile = getLatestBackupFilePath(directory, backupPrefix);
    return latestBackupFile && isDuplicateOfBackupFile(latestBackupFile, data) ? latestBackupFile : null;
}

/**
 * Removes the oldest copies beyond a limit. The copies in `keep` belong to the save being made and are never the ones
 * removed, whatever their dates say: after the system clock was set back, a new copy can look like the oldest.
 */
function trimBackups(files, limit, keep = []) {
    const kept = limit >= 1 ? keep : [];
    const removable = files.filter(file => !kept.includes(file.filePath)).sort((left, right) => left.mtimeMs - right.mtimeMs);
    let excess = files.length - limit;
    while (excess > 0 && removable.length) {
        fs.unlinkSync(removable.shift().filePath);
        excess--;
    }
}

function listBackups(directory, matches) {
    // Stat once per candidate: sorting must not re-stat the same file O(log n) times.
    return fs.readdirSync(directory).filter(matches).flatMap(fileName => {
        const filePath = path.join(directory, fileName);
        const stats = fs.statSync(filePath, { throwIfNoEntry: false });
        return stats ? [{ filePath, mtimeMs: stats.mtimeMs }] : [];
    });
}

/** Trims the copies of one name, then all copies of that kind. */
function trimChatBackups(directory, backupPrefix, name, nameLimit, keep) {
    trimBackups(listBackups(directory, file => isBackupNamed(file, `${backupPrefix}${name}_`)), nameLimit, keep);
    if (isNaN(maxTotalChatBackups) || maxTotalChatBackups < 0) {
        return;
    }
    trimBackups(backupPrefix === CHAT_BACKUPS_PREFIX ? listRegularChatBackups(directory)
        : listBackups(directory, file => file.startsWith(backupPrefix)), maxTotalChatBackups, keep);
}

/** Writes a copy and reads it back, so that no older copy is ever removed in favour of an incomplete one. */
function writeVerifiedBackup(backupFile, data) {
    tryWriteFileSync(backupFile, data);
    const expectedBytes = Buffer.isBuffer(data) ? data.byteLength : Buffer.byteLength(data, 'utf8');
    if (fs.statSync(backupFile).size === expectedBytes && isDuplicateOfBackupFile(backupFile, data)) {
        return;
    }
    tryDeleteFile(backupFile);
    throw new Error(`The backup ${path.basename(backupFile)} was not written completely.`);
}

/** Whether the limits leave room for the replaced text and the new one as regular copies of this name. */
function canKeepReplacedChatAsRegular(name) {
    // Regular copies of a character called 'pre write ...' cannot be told from another one's pre-write copies.
    return !(maxBackupsPerName < 2) && !(maxTotalChatBackups >= 0 && maxTotalChatBackups < 2)
        && ![CHAT_PRE_WRITE_BACKUPS_PREFIX, CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX].some(prefix => `${CHAT_BACKUPS_PREFIX}${name}_`.startsWith(prefix));
}

function getChatBackupName(name) {
    const normalized = sanitize(name).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    // ponytail: 160 ASCII bytes leave room for the longest prefix, timestamp, UUID and the writer's 11-byte temporary suffix.
    return normalized.length <= 160 ? normalized : `${normalized.slice(0, 95)}_${crypto.createHash('sha256').update(normalized).digest('hex')}`;
}

/**
 * Saves a chat to the backups directory.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string} data The serialized chat to save.
 * @param {string} backupPrefix The file prefix. Typically CHAT_BACKUPS_PREFIX.
 * @param {string} handle User handle for diagnostic logging.
 * @param {object} [options]
 * @param {boolean} [options.required] The save must not go on without this copy, so a failure is thrown.
 * @param {boolean} [options.fresh] Write a new copy even when the latest one holds the same chat.
 * @param {string[]} [options.keep] Other copies this save relies on, which trimming must leave.
 * @returns {string|null} The copy that now holds this chat, or null when there is none.
 */
function backupChat(directory, name, data, backupPrefix = CHAT_BACKUPS_PREFIX, handle = '', { required = false, keep = [], fresh = false } = {}) {
    const originalName = name;
    const backupType = getChatBackupType(backupPrefix);
    try {
        if (!isBackupEnabled) {
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'disabled' });
            return null;
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'missing-directory' });
            if (required) throw new Error('The backup folder is missing.');
            return null;
        }
        name = getChatBackupName(name);
        const prefix = `${backupPrefix}${name}_`;
        const sizeDetails = getSerializedBackupSizeDetails(data);

        const duplicate = backupPrefix === CHAT_BACKUPS_PREFIX && !fresh ? findDuplicateOfLatestBackup(directory, prefix, data) : null;
        if (duplicate) {
            logBackupEvent('chat-backup-skipped', {
                type: backupType,
                handle,
                chat: originalName,
                sanitizedName: name,
                reason: 'duplicate',
                ...sizeDetails,
            });
            return duplicate;
        }

        const backupFile = path.join(directory, `${prefix}${generateTimestamp()}_${uuidv4()}.jsonl`);

        writeVerifiedBackup(backupFile, data);
        logBackupEvent('chat-backup-written', {
            type: backupType,
            handle,
            chat: originalName,
            sanitizedName: name,
            file: path.basename(backupFile),
            ...sizeDetails,
        });
        trimChatBackups(directory, backupPrefix, name, maxBackupsPerName, [...keep, backupFile]);
        return backupFile;
    } catch (err) {
        console.error(`Could not backup chat for ${name}`, err);
        if (required) throw err;
        return null;
    }
}

function backupChatPreWrite(directory, name, data, handle = '') {
    const originalName = name;
    try {
        if (!isBackupEnabled) {
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'disabled' });
            return;
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'missing-directory' });
        }
        name = getChatBackupName(name);
        const sizeDetails = getSerializedBackupSizeDetails(data);

        if (findDuplicateOfLatestBackup(directory, `${CHAT_PRE_WRITE_BACKUPS_PREFIX}${name}_`, data)) {
            logBackupEvent('chat-backup-skipped', {
                type: 'pre-write',
                handle,
                chat: originalName,
                sanitizedName: name,
                reason: 'duplicate',
                ...sizeDetails,
            });
            return;
        }

        const backupFile = path.join(directory, `${CHAT_PRE_WRITE_BACKUPS_PREFIX}${name}_${generateTimestamp()}_${uuidv4()}.jsonl`);

        writeVerifiedBackup(backupFile, data);
        logBackupEvent('chat-backup-written', {
            type: 'pre-write',
            handle,
            chat: originalName,
            sanitizedName: name,
            file: path.basename(backupFile),
            ...sizeDetails,
        });
        trimChatBackups(directory, CHAT_PRE_WRITE_BACKUPS_PREFIX, name, PRE_WRITE_BACKUP_RING_SIZE, [backupFile]);
    } catch (err) {
        console.error(`Could not create pre-write chat backup for ${name}`, err);
        throw err;
    }
}

// How far the regular copies of each chat file are, as far as this process knows. Keyed by the file itself: copies are
// named after the character, so the folder alone cannot tell which of a character's chats one belongs to.
// Each note also carries the identity of its chat and counts for no other one, because a name can be freed and taken
// again. Anything unknown, as after a restart, means that a copy is made.
const regularBackupStates = new Map();
const REGULAR_BACKUP_STATES_LIMIT = 500;
// A longer throttleInterval spaces unprotected saves only: the three pre-write copies cannot cover a longer burst.
const REGULAR_BACKUP_SPACING_LIMIT = 10_000;
const regularBackupSpacing = Math.min(throttleInterval, REGULAR_BACKUP_SPACING_LIMIT);

function setRegularBackupState(filePath, state) {
    const key = path.resolve(filePath);
    regularBackupStates.delete(key);
    regularBackupStates.set(key, state);
    if (regularBackupStates.size > REGULAR_BACKUP_STATES_LIMIT) {
        regularBackupStates.delete(regularBackupStates.keys().next().value);
    }
}

function getRegularBackupState(filePath, instanceId) {
    const state = regularBackupStates.get(path.resolve(filePath));
    return instanceId && state?.instanceId === instanceId ? state : undefined;
}

// Both clocks must agree: one can be set by hand, the other can stand still while the computer sleeps.
function isWithinBackupSpacing(wallTime, steadyTime) {
    const wallAge = Date.now() - wallTime;
    return wallAge >= 0 && wallAge < regularBackupSpacing && performance.now() - steadyTime < regularBackupSpacing;
}

function rememberRegularBackup(filePath, instanceId, backupFile) {
    if (backupFile) {
        setRegularBackupState(filePath, { instanceId, backupFile, writtenAt: performance.now() });
    }
}

/** The saved chat moved on without a regular copy. `replacing` means that it did so without gaining a message. */
function rememberMissingRegularBackup(filePath, instanceId, replacing) {
    const { backupFile, writtenAt } = getRegularBackupState(filePath, instanceId) ?? {};
    setRegularBackupState(filePath, { instanceId, backupFile, writtenAt, behind: true, ...(replacing ? { replacedAt: { wall: Date.now(), steady: performance.now() } } : {}) });
}

function hasRecentRegularBackup(filePath, instanceId) {
    const state = getRegularBackupState(filePath, instanceId);
    const stats = state?.backupFile && fs.statSync(state.backupFile, { throwIfNoEntry: false });
    return Boolean(stats) && isWithinBackupSpacing(stats.mtimeMs, state.writtenAt);
}

/**
 * Makes sure a copy holds the text a protected save is about to replace, or throws. The text from before a burst of
 * edits becomes a regular copy, because the few pre-write copies of a character are soon used up; only the steps
 * within a burst go there.
 * @returns {string|null} The regular copy the save relies on, or null when a pre-write copy holds the text.
 */
function keepReplacedChat(filePath, instanceId, directory, name, data, handle) {
    const backupName = getChatBackupName(name);
    if (isBackupEnabled && canKeepReplacedChatAsRegular(backupName) && fs.existsSync(directory)) {
        const state = getRegularBackupState(filePath, instanceId);
        const candidates = new Set([state?.backupFile, getLatestBackupFilePath(directory, `${CHAT_BACKUPS_PREFIX}${backupName}_`)]);
        const { bytes } = getSerializedBackupSizeDetails(data);
        for (const candidate of candidates) {
            // The whole copy is read and compared, so a cut-off or damaged one never counts. One of another length
            // cannot be this text, and need not be read to find out.
            if (candidate && fs.statSync(candidate, { throwIfNoEntry: false })?.size === bytes && isDuplicateOfBackupFile(candidate, data)) {
                logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: name, reason: 'held-by-regular', file: path.basename(candidate) });
                try {
                    // It now has to last as long as a copy written by this save would, so it must not stay among the
                    // oldest, which the next save in any other chat removes.
                    // The new date must not make it look like one written just now.
                    if (state && !hasRecentRegularBackup(filePath, instanceId)) state.writtenAt = -Infinity;
                    const now = new Date();
                    fs.utimesSync(candidate, now, now);
                    return candidate;
                } catch (error) {
                    console.warn(`Could not renew the backup ${path.basename(candidate)}; writing another one.`, error);
                    const backupFile = backupChat(directory, name, data, CHAT_BACKUPS_PREFIX, handle, { required: true, fresh: true });
                    rememberRegularBackup(filePath, instanceId, backupFile);
                    return backupFile;
                }
            }
        }
        const withinBurst = state?.replacedAt && isWithinBackupSpacing(state.replacedAt.wall, state.replacedAt.steady);
        if (!withinBurst || !hasRecentRegularBackup(filePath, instanceId)) {
            const backupFile = backupChat(directory, name, data, CHAT_BACKUPS_PREFIX, handle, { required: true });
            rememberRegularBackup(filePath, instanceId, backupFile);
            return backupFile;
        }
    }
    backupChatPreWrite(directory, name, data, handle);
    return null;
}

function getChatInstanceId(bytes) {
    try {
        return JSON.parse(firstNonBlankChatLine(bytes).toString('utf8'))?.chat_metadata?.neconyan_roleplay?.instanceId ?? null;
    } catch {
        return null;
    }
}

// What the first line of each copy says. A copy never changes, so its first line is read once.
const backupHeads = new Map();
const BACKUP_HEADS_LIMIT = 2000;

/** The chat identity in a chat file and where its messages begin, from the first line alone. Null when it cannot be read. */
function readChatHead(filePath) {
    let fd = null;
    try {
        fd = fs.openSync(filePath, 'r');
        const chunk = Buffer.allocUnsafe(64 * 1024);
        let bytes = Buffer.alloc(0);
        let end = -1;
        for (let length; end === -1 && (length = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
            bytes = Buffer.concat([bytes, chunk.subarray(0, length)]);
            end = bytes.indexOf(0x0a);
        }
        const line = end === -1 ? bytes : bytes.subarray(0, end);
        return { instanceId: getChatInstanceId(line), line, messageBytes: fs.fstatSync(fd).size - line.byteLength };
    } catch {
        return null;
    } finally {
        if (fd !== null) fs.closeSync(fd);
    }
}

function readBackupHead(backupFile) {
    const known = backupHeads.get(backupFile);
    if (known) return known;
    const head = readChatHead(backupFile);
    if (!head) return null;
    const { instanceId, messageBytes } = head;
    backupHeads.set(backupFile, { instanceId, messageBytes });
    if (backupHeads.size > BACKUP_HEADS_LIMIT) backupHeads.delete(backupHeads.keys().next().value);
    return { instanceId, messageBytes };
}

/** Whether a copy holds all of this chat. What a rename or a storage write adds to the first line makes no difference. */
function holdsSameChat(backupFile, bytes) {
    try {
        const copy = fs.readFileSync(backupFile);
        const [copyEnd, end] = [copy.indexOf(0x0a), bytes.indexOf(0x0a)];
        if (copyEnd === -1 || end === -1 || !copy.subarray(copyEnd).equals(bytes.subarray(end))) {
            return copy.equals(bytes);
        }
        const [copyHeader, header] = [copy.subarray(0, copyEnd), bytes.subarray(0, end)]
            .map(line => getChatSaveComparisonHeader(JSON.parse(line.toString('utf8')), { ignoreRoleplayMarker: true }).header);
        return isDeepStrictEqual(copyHeader, header);
    } catch {
        return false;
    }
}

/**
 * Keeps the current text of a chat that is about to be deleted, renamed or moved, if its last save went without a
 * regular copy. A chat that has its copy, or had it until newer ones took its place, uses up none of the limited places.
 *
 * Nothing is remembered after a restart, and a rename or a storage write gives the file a new date. But every copy
 * carries the identity of its chat: when a chat still has copies and none of them holds its text, the text has no copy.
 */
export function backupUncopiedChat(base, locator) {
    if (!isBackupEnabled) {
        return;
    }
    try {
        const filePath = roleplayChatPath(base, locator);
        const stats = fs.statSync(filePath, { throwIfNoEntry: false });
        const directory = base.directories.backups;
        if (!stats || !fs.existsSync(directory)) {
            return;
        }
        const name = locator.group ? locator.chat : roleplayAvatarOwner(locator.avatar);
        const prefix = `${CHAT_BACKUPS_PREFIX}${getChatBackupName(name)}_`;
        const head = readChatHead(filePath);
        let behind = Boolean(getRegularBackupState(filePath, head?.instanceId)?.behind);
        const copies = listRegularChatBackups(directory);
        for (const { filePath: copy, mtimeMs } of copies) {
            const copyHead = readBackupHead(copy);
            if (copyHead?.instanceId) {
                behind ||= copyHead.instanceId === head?.instanceId;
                continue;
            }
            // The copy from before a chat's first protected save carries no identity yet, and one that cannot be read
            // shows none. Their name is shared by all chats of a character, so only the dates can link them to this one:
            // a second more than the spacing itself, for file systems that round their dates.
            behind ||= isBackupNamed(path.basename(copy), prefix) && mtimeMs <= stats.mtimeMs
                && mtimeMs > stats.mtimeMs - REGULAR_BACKUP_SPACING_LIMIT - 1000;
        }
        if (behind) {
            const file = readRoleplayFile(filePath, 64 * 1024 * 1024);
            // Only a copy whose messages have the same length can hold this text, so the others are not read. Its identity
            // does not matter here: a chat restored from the Litterbox gets a new one.
            const held = file && copies.some(({ filePath: copy }) => readBackupHead(copy)?.messageBytes === head?.messageBytes && holdsSameChat(copy, file.bytes));
            if (file && !held) backupChat(directory, name, file.bytes, CHAT_BACKUPS_PREFIX, base.owner);
        }
    } catch (error) {
        console.warn('Failed to back up a chat before it is deleted or moved; continuing.', error);
    }
}

function countSerializedChatLines(serializedChat) {
    if (!serializedChat) {
        return 0;
    }

    return String(serializedChat).split('\n').filter(line => line.trim()).length;
}

/**
 * Classifies a save that would replace an existing chat with substantially less content.
 * A chat payload carries one metadata header, so a length below two rows has no messages at all.
 * @param {Array} newData Incoming chat array.
 * @param {string} existingSerializedChat Current serialized chat on disk.
 * @returns {''|'emptied'|'shrink'} Reason the save is destructive, or an empty string.
 */
function getDestructiveChatSaveReason(newData, existingSerializedChat, existingLines = countSerializedChatLines(existingSerializedChat)) {
    if (existingLines < 2 || !Array.isArray(newData)) {
        return '';
    }

    return getDestructiveChatSaveReasonForCounts(newData.length, existingLines);
}

function isSuspiciousChatShrink(newRows, existingLines) {
    if (existingLines <= 5) {
        return false;
    }

    return newRows < existingLines * 0.5;
}

/** The same rule from counts alone: rows to be written, header included, and the non-blank rows already saved. */
function getDestructiveChatSaveReasonForCounts(newRows, existingLines) {
    if (existingLines < 2) {
        return '';
    }

    if (newRows < 2) {
        return 'emptied';
    }

    return isSuspiciousChatShrink(newRows, existingLines) ? 'shrink' : '';
}

/**
 * @type {Map<string, import('lodash').DebouncedFunc<typeof backupChat>>}
 */
const backupFunctions = new Map();

// Neconyan: track active deferred save sequences (e.g. multi-step in-chat agent runs).
// A deferred run captures one pre-write snapshot of the pre-run on-disk state before the first
// intermediate mutation, and suppresses redundant pre-write churn during subsequent in-flight passes (#373).
const deferredPreWriteBackupSequences = new Map();

function normalizeDeferredBackupPath(filePath) {
    return path.resolve(filePath);
}

function hasDeferredSequenceId(deferSequenceId) {
    return deferSequenceId !== undefined && deferSequenceId !== null && String(deferSequenceId).trim().length > 0;
}

export function clearActiveDeferredChatPreWrites() {
    deferredPreWriteBackupSequences.clear();
}

function getDeferredPreWriteBackupDecision({
    filePath,
    deferBackup,
    deferSequenceId,
}) {
    const normalizedPath = normalizeDeferredBackupPath(filePath);
    const hasSequence = hasDeferredSequenceId(deferSequenceId);
    const activeSequence = deferredPreWriteBackupSequences.get(normalizedPath);

    // No token means this is an unrelated ordinary save. It must always retain
    // normal pre-write backup behavior and clear any stale abandoned sequence.
    if (!hasSequence) {
        return {
            normalizedPath,
            shouldCreateBackup: true,
            closeSequence: false,
            clearActiveSequenceAfterSuccess: Boolean(activeSequence),
        };
    }

    if (deferBackup === true) {
        if (activeSequence === deferSequenceId) {
            return {
                normalizedPath,
                shouldCreateBackup: false,
                closeSequence: false,
            };
        }

        // First save of this sequence: preserve the pre-turn baseline.
        return {
            normalizedPath,
            shouldCreateBackup: true,
            beginSequence: true,
            closeSequence: false,
        };
    }

    // Closing save. Only the matching sequence may skip the redundant backup.
    if (activeSequence === deferSequenceId) {
        return {
            normalizedPath,
            shouldCreateBackup: false,
            closeSequence: true,
        };
    }

    // A closing save with no matching active sequence is an ordinary save.
    return {
        normalizedPath,
        shouldCreateBackup: true,
        closeSequence: false,
    };
}

function commitDeferredPreWriteBackupDecision(decision, deferSequenceId) {
    if (decision.beginSequence) {
        deferredPreWriteBackupSequences.set(
            decision.normalizedPath,
            deferSequenceId,
        );
    }

    if (decision.closeSequence || decision.clearActiveSequenceAfterSuccess) {
        deferredPreWriteBackupSequences.delete(decision.normalizedPath);
    }
}

function clearDeferredPreWriteBackupSequence(filePath) {
    deferredPreWriteBackupSequences.delete(
        normalizeDeferredBackupPath(filePath),
    );
}

/**
 * Gets a backup function for a user.
 * @param {string} handle User handle
 * @returns {typeof backupChat} Backup function
 */
function getBackupFunction(handle) {
    if (!backupFunctions.has(handle)) {
        backupFunctions.set(handle, _.throttle(backupChat, throttleInterval, { leading: true, trailing: true }));
    }
    return backupFunctions.get(handle) || (() => { });
}

/**
 * Gets a preview message from a chat message string.
 * @param {string} [lastMessage] - The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (!lastMessage) {
        return '';
    }

    return lastMessage.length > strlen
        ? '...' + lastMessage.substring(lastMessage.length - strlen)
        : lastMessage;
}

process.on('exit', () => {
    for (const func of backupFunctions.values()) {
        func.flush();
    }
});

/**
 * Imports a chat from Ooba's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string} Chat data
 */
function importOobaChat(userName, characterName, jsonData, timestamp) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const arr of jsonData.data_visible) {
        if (arr[0]) {
            const userMessage = {
                name: userName,
                is_user: true,
                send_date: new Date(timestamp).toISOString(),
                mes: arr[0],
                extra: {},
            };
            chat.push(userMessage);
        }
        if (arr[1]) {
            const charMessage = {
                name: characterName,
                is_user: false,
                send_date: new Date(timestamp).toISOString(),
                mes: arr[1],
                extra: {},
            };
            chat.push(charMessage);
        }
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from Agnai's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Chat data
 * @returns {string} Chat data
 */
function importAgnaiChat(userName, characterName, jsonData, timestamp) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.messages) {
        const isUser = !!message.userId;
        chat.push({
            name: isUser ? userName : characterName,
            is_user: isUser,
            send_date: new Date(timestamp).toISOString(),
            mes: message.msg,
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from CAI Tools format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string[]} Converted data
 */
function importCAIChat(userName, characterName, jsonData, timestamp) {
    /**
     * Converts the chat data to suitable format.
     * @param {object} history Imported chat data
     * @returns {object[]} Converted chat data
     */
    function convert(history) {
        const starter = {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        };

        const historyData = history.msgs.map((msg) => ({
            name: msg.src.is_human ? userName : characterName,
            is_user: msg.src.is_human,
            send_date: new Date(timestamp).toISOString(),
            mes: msg.text,
            extra: {},
        }));

        return [starter, ...historyData];
    }

    return (jsonData.histories.histories ?? []).map(history => convert(history).map(obj => JSON.stringify(obj)).join('\n'));
}

/**
 * Imports a chat from Kobold Lite format.
 * @param {string} _userName User name
 * @param {string} _characterName Character name
 * @param {object} data JSON data
 * @returns {string} Chat data
 */
function importKoboldLiteChat(_userName, _characterName, data, timestamp) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';

    /** @type {function(string): object} */
    function processKoboldMessage(msg) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date(timestamp).toISOString(),
            extra: {},
        };
    }

    // Create the header
    const userName = String(data.savedsettings.chatname);
    const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];
    const header = {
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    };
    // Format messages
    const formattedMessages = data.actions.map(processKoboldMessage);
    // Add prompt if available
    if (data.prompt) {
        formattedMessages.unshift(processKoboldMessage(data.prompt));
    }
    // Combine header and messages
    const chatData = [header, ...formattedMessages];
    return chatData.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Flattens `msg` and `swipes` data from Chub Chat format.
 * Only changes enough to make it compatible with the standard chat serialization format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {string[]} lines serialised JSONL data
 * @returns {string} Converted data
 */
function flattenChubChat(userName, characterName, lines) {
    function flattenSwipe(swipe) {
        return typeof swipe?.message === 'string' ? swipe.message : swipe;
    }

    function convert(line) {
        const lineData = tryParse(line);
        if (!lineData) return line;

        if (typeof lineData.mes?.message === 'string') {
            lineData.mes = lineData.mes.message;
        }

        if (lineData?.swipes && Array.isArray(lineData.swipes)) {
            lineData.swipes = lineData.swipes.map(swipe => flattenSwipe(swipe));
        }

        return JSON.stringify(lineData);
    }

    return (lines ?? []).map(convert).join('\n');
}

/**
 * Imports a chat from RisuAI format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Imported chat data
 * @returns {string} Chat data
 */
function importRisuChat(userName, characterName, jsonData, timestamp) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.data.message) {
        const isUser = message.role === 'user';
        chat.push({
            name: message.name ?? (isUser ? userName : characterName),
            is_user: isUser,
            send_date: new Date(Number(message.time ?? timestamp)).toISOString(),
            mes: message.data ?? '',
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/** Convert one uploaded file completely before any import destination is published. */
export function convertImportedChatFile(bytes, { format, userName, characterName, timestamp }) {
    if (!Buffer.isBuffer(bytes) || !Number.isSafeInteger(timestamp) || timestamp < 0) throw new InvalidChatDataError('Invalid chat import.');
    let data;
    try { data = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new InvalidChatDataError('Invalid chat text encoding.'); }
    if (format === 'instance-batch') {
        let files;
        try { files = JSON.parse(data); } catch { throw new InvalidChatDataError('Invalid imported chat selection.'); }
        if (!Array.isArray(files) || !files.length || files.length > 64
            || files.some(file => !file || !['json', 'jsonl'].includes(file.format) || typeof file.content !== 'string')) {
            throw new InvalidChatDataError('Choose between 1 and 64 JSON or JSONL chat files.');
        }
        return files.flatMap(file => convertImportedChatFile(Buffer.from(file.content), { format: file.format, userName, characterName, timestamp }));
    }
    if (format === 'jsonl') {
        const first = data.split('\n').find(line => line.trim());
        let header;
        try { header = JSON.parse(first); } catch { throw new InvalidChatDataError('Invalid chat JSONL header.'); }
        if (!isRecognizedChatHeader(header)) throw new InvalidChatDataError('Invalid chat JSONL header.');
        return [flattenChubChat(userName, characterName, data.split('\n'))];
    }
    if (format !== 'json') throw new InvalidChatDataError('Unsupported chat import format.');
    let json;
    try { json = JSON.parse(data); } catch { throw new InvalidChatDataError('Invalid chat JSON.'); }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new InvalidChatDataError('Invalid chat JSON.');
    const converter = json.savedsettings !== undefined ? importKoboldLiteChat
        : json.histories !== undefined ? importCAIChat
            : Array.isArray(json.data_visible) ? importOobaChat
                : Array.isArray(json.messages) ? importAgnaiChat
                    : json.type === 'risuChat' ? importRisuChat : null;
    if (!converter) throw new InvalidChatDataError('Unsupported chat JSON format.');
    let converted;
    try { converted = converter(userName, characterName, json, timestamp); } catch { throw new InvalidChatDataError('Invalid chat JSON data.'); }
    return Array.isArray(converted) ? converted : [converted];
}

function assertNativeChatPath(filePath) {
    let stats;
    try {
        stats = fs.lstatSync(filePath, { bigint: true });
    } catch (error) {
        if (error?.code === 'ENOENT') throw Object.assign(new IntegrityMismatchError('Native chat source is missing.'), { code: 'ESTALE' });
        throw error;
    }
    if (!stats.isFile() || stats.nlink !== 1n || fs.realpathSync(filePath) !== path.resolve(filePath)) {
        throw Object.assign(new Error(`Chat path is unsafe for native mutation: ${filePath}`), { code: 'EINVAL' });
    }
}

// A caller that only needs the file's identity and hash passes keepData: false. A strict read still
// refuses invalid UTF-8, checked in slices so the whole text is never built.
function decodeChatFileSnapshot(data, { strict, keepData }) {
    if (keepData === true) {
        return strict ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) : data.toString('utf8');
    }
    // Valid UTF-8 is what the strict decoder accepts; invalid bytes are refused in its own words.
    if (strict && !isUtf8(data)) throw invalidUtf8Error();
    // keepData 'bytes' hands back the bytes themselves, checked as strictly, for a caller that never needs the text.
    return keepData === 'bytes' ? data : null;
}

/**
 * Reads the file once, refusing it if it changes meanwhile. Missing files return null; with `expectedHash`, so do
 * other bytes, before their encoding is judged, so a changed file is told as changed and not as invalid text.
 */
function readChatFileSnapshot(filePath, { strict = false, maxBytes = Number.MAX_SAFE_INTEGER, keepData = true, expectedHash = null } = {}) {
    let initialPathStats;
    try {
        initialPathStats = fs.lstatSync(filePath, { bigint: true });
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
    if (!initialPathStats.isFile() && !initialPathStats.isSymbolicLink()) {
        throw Object.assign(new Error(`Chat path is not a regular file: ${filePath}`), { code: 'EINVAL' });
    }
    if (strict) assertNativeChatPath(filePath);

    const fileDescriptor = fs.openSync(filePath, strict
        ? fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
        : 'r');
    try {
        const initialDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        if (!initialDescriptorStats.isFile() || initialDescriptorStats.size > BigInt(maxBytes)) {
            throw Object.assign(new Error(`Chat file cannot be read safely: ${filePath}`), { code: 'EINVAL' });
        }
        const expectedSize = Number(initialDescriptorStats.size);
        let data = null;
        let offset = 0;
        let hash = '';
        let decoded = null;
        let validator = null;
        let hasher = null;

        if (keepData) {
            // Every byte is read below, or the read is refused as changed; nothing needs clearing first.
            data = Buffer.allocUnsafe(expectedSize);
            while (offset < expectedSize) {
                const bytesRead = fs.readSync(fileDescriptor, data, offset, expectedSize - offset, offset);
                if (bytesRead === 0) break;
                offset += bytesRead;
            }
        } else {
            const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, expectedSize)));
            hasher = crypto.createHash('sha256');
            validator = strict ? createUtf8Validator() : null;
            while (offset < expectedSize) {
                const bytesRead = fs.readSync(fileDescriptor, chunk, 0, Math.min(chunk.length, expectedSize - offset), offset);
                if (bytesRead === 0) break;
                const slice = chunk.subarray(0, bytesRead);
                hasher.update(slice);
                validator?.update(slice);
                offset += bytesRead;
            }
        }

        const finalDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        const finalPathStats = fs.lstatSync(filePath, { bigint: true });
        const pathChanged = finalPathStats.dev !== initialPathStats.dev || finalPathStats.ino !== initialPathStats.ino;
        const descriptorChanged = finalDescriptorStats.dev !== initialDescriptorStats.dev
            || finalDescriptorStats.ino !== initialDescriptorStats.ino
            || finalDescriptorStats.size !== initialDescriptorStats.size
            || finalDescriptorStats.mtimeNs !== initialDescriptorStats.mtimeNs
            || finalDescriptorStats.ctimeNs !== initialDescriptorStats.ctimeNs;
        const regularPathChangedTarget = initialPathStats.isFile()
            && (initialDescriptorStats.dev !== initialPathStats.dev || initialDescriptorStats.ino !== initialPathStats.ino);
        if (pathChanged || descriptorChanged || regularPathChangedTarget || offset !== expectedSize
            || (strict && finalDescriptorStats.nlink !== 1n)) {
            throw Object.assign(new Error(`Chat file changed while it was being read: ${filePath}`), { code: 'ESTALE' });
        }

        hash = keepData ? crypto.createHash('sha256').update(data).digest('hex') : hasher.digest('hex');
        if (expectedHash !== null && hash !== expectedHash) return null;
        if (keepData) {
            decoded = decodeChatFileSnapshot(data, { strict, keepData });
        } else if (validator && !validator.end()) {
            throw invalidUtf8Error();
        }

        return {
            data: decoded,
            hash,
            pathStats: initialPathStats,
            descriptorStats: initialDescriptorStats,
        };
    } finally {
        fs.closeSync(fileDescriptor);
    }
}

function assertChatFileSnapshotCurrent(filePath, expectedSnapshot, options) {
    const currentSnapshot = readChatFileSnapshot(filePath, { ...options, keepData: false });
    if (!currentSnapshot
        || currentSnapshot.pathStats.dev !== expectedSnapshot.pathStats.dev
        || currentSnapshot.pathStats.ino !== expectedSnapshot.pathStats.ino
        || currentSnapshot.hash !== expectedSnapshot.hash) {
        throw Object.assign(new Error(`Chat file changed after it was checked: ${filePath}`), { code: 'ESTALE' });
    }
}

function repairRejectedChatRecoverySnapshot(recoveryTarget, rejectedSnapshotData) {
    runChatRecoveryBestEffort(() => {
        const refreshedSnapshot = seedLatestChatSnapshot(recoveryTarget);
        if (!refreshedSnapshot.seeded) {
            removeLatestChatSnapshotIfMatches(recoveryTarget, rejectedSnapshotData);
        }
    }, 'Failed to reconcile chat recovery after a rejected save.');
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {number} [token_estimate] - The approximate number of tokens in the chat
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {boolean} [match] - Whether the chat matches the search criteria
 */

// Chat selectors refresh on every message event. A summary is reused while the
// file's change-detection identity matches, so keep plain listing snapshots and
// bound both the cache and the number of files parsed at once. This is not a
// byte hash: a writer that restored every identity field could defeat it.
const CHAT_INFO_CACHE_MAX_BYTES = 32 * 1024 * 1024;
// Entry cap sits far above the byte budget for realistic summaries, so a large
// library evicts on bytes (32 MiB), not on a 4096-entry ceiling.
const CHAT_INFO_CACHE_MAX_ENTRIES = 32768;
const CHAT_INFO_PARSE_CONCURRENCY = 8;
const chatInfoCache = createFileSummaryCache({ maxBytes: CHAT_INFO_CACHE_MAX_BYTES, maxEntries: CHAT_INFO_CACHE_MAX_ENTRIES });
registerMemoryReclaimer(() => {
    chatInfoCache.clear();
});
const chatInfoParseLimit = createLimiter(CHAT_INFO_PARSE_CONCURRENCY);

/** @type {Map<string, Promise<{kind: 'empty' | 'valid' | 'corrupt', parsed?: object}>>} */
const chatInfoInFlight = new Map();

function chatInfoCacheKey(pathToFile, withMetadata, previewLimit) {
    // The option tuple is part of the key: a plain listing must never answer a
    // metadata or preview request.
    return `${cachedFilePath(pathToFile)}\0${withMetadata ? 'metadata' : 'plain'}\0${previewLimit}`;
}

function chatInfoInFlightKey(cacheKey, identity) {
    return `${cacheKey}\0${identity.dev}\0${identity.ino}\0${identity.size}\0${identity.mtimeMs}\0${identity.ctimeMs}`;
}

/**
 * Parses one chat file into the fields a listing needs. Matcher results are
 * deliberately computed by the caller and never stored: they depend on both the
 * query and the whole message history, not on the file identity alone.
 * @param {string} pathToFile
 * @param {import('node:fs').Stats} stats Stat of the bytes being read
 * @param {boolean} withMetadata
 * @param {number} previewLimit
 * @param {ChatMatchFunction|null} matcher
 * @returns {Promise<{kind: 'empty' | 'valid' | 'corrupt', parsed?: object}>}
 */
async function parseChatSummary(pathToFile, stats, withMetadata, previewLimit, matcher) {
    const hasMatcher = (typeof matcher === 'function');
    const fileStream = fs.createReadStream(pathToFile);
    const fileClosed = new Promise(resolve => fileStream.once('close', resolve));
    const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity,
    });

    return await new Promise((res, rej) => {
        let lastLine;
        let itemCounter = 0;
        let hasAnyMatch = false;
        let matchBuffer = [];
        let messageCharacters = 0;
        const previewMessages = [];
        const metadata = {};

        fileStream.once('error', rej);
        rl.once('error', rej);

        rl.on('line', (line) => {
            const isMessageLine = itemCounter > 0;
            let jsonData = null;

            if (withMetadata && !isMessageLine) {
                jsonData = tryParse(line);
                if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                    metadata.chat_metadata = jsonData.chat_metadata;
                }
            }

            if (isMessageLine) {
                jsonData = tryParse(line);
                if (jsonData) {
                    messageCharacters += String(jsonData.mes ?? '').length;

                    // Skip matching if any match was already found
                    if (hasMatcher && !hasAnyMatch) {
                        matchBuffer.push(jsonData.mes || '');
                        if (matcher(matchBuffer)) {
                            hasAnyMatch = true;
                            matchBuffer = [];
                        }
                    }

                    if (previewLimit > 0) {
                        previewMessages.push(jsonData);
                        if (previewMessages.length > previewLimit) {
                            previewMessages.shift();
                        }
                    }
                }
            }
            itemCounter++;
            lastLine = line;
        });
        rl.on('close', () => {
            rl.close();

            if (!lastLine) {
                res({ kind: 'empty' });
                return;
            }

            const jsonData = tryParse(lastLine);
            if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                const parsed = {
                    chat_items: (itemCounter - 1),
                    // Neconyan: expose a cheap chat length indicator for chat selectors.
                    token_estimate: Math.round(messageCharacters / 4),
                    mes: jsonData.mes || '[The message is empty]',
                    last_mes: jsonData.send_date || new Date(Math.round(stats.mtimeMs)).toISOString(),
                    match: hasMatcher ? hasAnyMatch : true,
                    ...metadata,
                };
                if (previewLimit > 0) {
                    parsed.preview_messages = previewMessages;
                }
                res({ kind: 'valid', parsed });
            } else {
                res({ kind: 'corrupt' });
            }
        });
    }).finally(async () => {
        // readline finishes before the file descriptor necessarily closes.
        // Keep the parse slot occupied through close, including read errors.
        rl.close();
        fileStream.destroy();
        await fileClosed;
    });
}

/**
 * A cached summary is stored only when the file still has the change-detection
 * identity that was statted before the read. A normal write during the read
 * changes an identity field, so it is not cached; this is not a byte hash.
 * @param {string} cacheKey
 * @param {string} pathToFile
 * @param {import('node:fs').Stats} stats
 * @param {boolean} withMetadata
 * @param {number} previewLimit
 * @returns {Promise<{kind: 'empty' | 'valid' | 'corrupt', parsed?: object}>}
 */
async function loadChatSummary(cacheKey, pathToFile, stats, withMetadata, previewLimit) {
    const identity = fileStatIdentity(stats);
    const inFlightKey = chatInfoInFlightKey(cacheKey, identity);
    let pending = chatInfoInFlight.get(inFlightKey);
    if (!pending) {
        pending = chatInfoParseLimit(async () => {
            const outcome = await parseChatSummary(pathToFile, stats, withMetadata, previewLimit, null);
            try {
                const after = await fs.promises.stat(pathToFile);
                if (sameFileStatIdentity(identity, after)) {
                    chatInfoCache.set(cacheKey, identity, outcome);
                }
            } catch {
                // The read result is still valid for this caller; a file removed
                // during the read is simply not cached.
            }
            return outcome;
        }).finally(() => {
            if (chatInfoInFlight.get(inFlightKey) === pending) {
                chatInfoInFlight.delete(inFlightKey);
            }
        });
        chatInfoInFlight.set(inFlightKey, pending);
    }
    return pending;
}

/**
 * Reads the information from a chat file.
 * @param {string} pathToFile - Path to the chat file
 * @param {object} additionalData - Additional data to include in the result
 * @param {boolean} withMetadata - Whether to read chat metadata
 * @param {ChatMatchFunction|null} matcher - Optional function to match messages
 * @returns {Promise<ChatInfo>}
 *
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null, previewMessageLimit = 0) {
    try {
        const parsedPath = path.parse(pathToFile);
        const stats = await fs.promises.stat(pathToFile);
        const hasMatcher = (typeof matcher === 'function');
        const previewLimit = Math.max(0, Number(previewMessageLimit) || 0);

        const chatData = {
            match: false,
            file_id: parsedPath.name,
            file_name: parsedPath.base,
            file_size: formatBytes(stats.size),
            chat_items: 0,
            token_estimate: 0,
            mes: '[The chat is empty]',
            last_mes: stats.mtimeMs,
            // Caller labels are applied per request and never change parsing, so
            // they are deliberately not part of the cache key.
            ...additionalData,
        };

        if (stats.size === 0) {
            return chatData;
        }

        const cacheKey = chatInfoCacheKey(pathToFile, withMetadata, previewLimit);
        let outcome;
        let privateSnapshot = false;
        if (!hasMatcher) {
            outcome = chatInfoCache.get(cacheKey, fileStatIdentity(stats));
            // The cache returns a private copy, so a caller may mutate it.
            privateSnapshot = Boolean(outcome);
        }
        if (!outcome) {
            outcome = hasMatcher
                ? await chatInfoParseLimit(() => parseChatSummary(pathToFile, stats, withMetadata, previewLimit, matcher))
                : await loadChatSummary(cacheKey, pathToFile, stats, withMetadata, previewLimit);
        }

        if (outcome.kind === 'corrupt') {
            console.warn('Found an invalid or corrupted chat file:', pathToFile);
            return {};
        }
        if (outcome.kind === 'valid') {
            // A coalesced miss shares one parsed outcome between concurrent
            // callers; every caller needs its own nested metadata and previews.
            Object.assign(chatData, privateSnapshot ? outcome.parsed : structuredClone(outcome.parsed));
        }
        return chatData;
    } catch (error) {
        console.error('Failed to read chat info:', pathToFile, error);
        return {};
    }
}

export async function getListableGroupChatInfo(chatFilePath, id, withMetadata = false) {
    const chatInfo = await getChatInfo(chatFilePath, {}, withMetadata);
    const fileName = String(chatInfo?.file_name ?? '').trim();

    if (fileName) {
        return chatInfo;
    }

    const fallbackFileName = sanitize(`${id}.jsonl`);
    const fallbackFileId = path.parse(fallbackFileName).name;
    const normalizedChatInfo = chatInfo && typeof chatInfo === 'object' ? chatInfo : {};

    // Neconyan: keep corrupted group chats visible so chat selectors do not enter empty-list retry storms.
    return {
        ...normalizedChatInfo,
        file_id: String(normalizedChatInfo.file_id ?? '').trim() || fallbackFileId,
        file_name: fallbackFileName,
    };
}

export const router = express.Router();

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error
class IntegrityMismatchError extends Error {
    constructor(...params) {
        // Pass remaining arguments (including vendor specific ones) to parent constructor
        super(...params);
        // Maintains proper stack trace for where our error was thrown (non-standard)
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, IntegrityMismatchError);
        }
        this.date = new Date();
    }
}

export class InvalidChatDataError extends Error {
    constructor(...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, InvalidChatDataError);
        }
        this.date = new Date();
    }
}

// Neconyan: a save that would destroy an existing chat is rejected unless the client forces it.
class DestructiveChatSaveError extends Error {
    constructor(reason, ...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, DestructiveChatSaveError);
        }
        this.reason = reason;
        this.date = new Date();
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidChatSavePayload(chatData) {
    return Array.isArray(chatData)
        && chatData.length > 0
        && isPlainObject(chatData[0])
        && isPlainObject(chatData[0].chat_metadata)
        && chatData.every(isPlainObject);
}

function createChatRecoveryTarget(request, isGroup, fileName) {
    if (isGroup) {
        return createGroupChatTarget({
            groupChatsDirectory: request.user.directories.groupChats,
            backupDirectory: request.user.directories.backups,
            filename: fileName,
            maxRecoveryStates: maxTotalChatBackups,
        });
    }

    return createCharacterChatTarget({
        chatsDirectory: request.user.directories.chats,
        backupDirectory: request.user.directories.backups,
        owner: roleplayAvatarOwner(String(request.body.avatar_url)),
        filename: fileName,
        maxRecoveryStates: maxTotalChatBackups,
    });
}

const ROLEPLAY_CHAT_MAX_BYTES = 64 * 1024 * 1024;
const ROLEPLAY_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function roleplayRequest(request, group, saving = false) {
    const base = { owner: request.user.profile.handle, directories: request.user.directories };
    if (request.get('X-Neconyan-Account') && request.get('X-Neconyan-Account') !== base.owner) {
        throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The selected account changed. Reload before continuing.');
    }
    const body = request.body;
    const name = group && Number.isSafeInteger(body?.id) ? String(body.id) : group ? body?.id : body?.file_name;
    const locator = normaliseRoleplayLocator(group ? { group: true, chat: name } : { group: false, chat: name, avatar: body?.avatar_url });
    if (locator.chat + '.jsonl' !== sanitize(locator.chat + '.jsonl')) throw roleplayError('ROLEPLAY_INVALID', 'The chat filename is too long.', 400);
    const block = body?.roleplay;
    const invalid = () => roleplayError('ROLEPLAY_REQUIRED', 'Reload the chat before saving; its account and source versions are required.', 400);
    if (saving || block !== undefined) {
        if (!isPlainObject(block) || Object.keys(block).some(key => !['account', 'operationKey', 'source', 'vacancy', 'catchUp'].includes(key))
            || !isPlainObject(block.account) || Object.keys(block.account).some(key => !['accountId', 'dataEpoch'].includes(key))
            || typeof block.account.accountId !== 'string' || !ROLEPLAY_UUID.test(block.account.accountId)
            || !Number.isSafeInteger(block.account.dataEpoch) || block.account.dataEpoch < 1) throw invalid();
    }
    if (saving) {
        // 'job:' keys belong to server job completions; a client save must not satisfy one.
        if (typeof block.operationKey !== 'string' || !block.operationKey || block.operationKey.length > 256 || block.operationKey.startsWith('job:')
            || Object.hasOwn(block, 'source') === Object.hasOwn(block, 'vacancy')) throw invalid();
        if (Object.hasOwn(block, 'source')) {
            if (!isPlainObject(block.source) || Object.keys(block.source).some(key => !['instanceId', 'revision', 'rawHash'].includes(key))
                || typeof block.source.instanceId !== 'string' || !ROLEPLAY_UUID.test(block.source.instanceId)
                || !Number.isSafeInteger(block.source.revision) || block.source.revision < 1
                || typeof block.source.rawHash !== 'string' || !/^[a-f0-9]{64}$/.test(block.source.rawHash)) throw invalid();
        } else if (!Number.isSafeInteger(block.vacancy) || block.vacancy < 0) throw invalid();
        if (['force', 'allowShrink', 'deferBackup'].some(key => body[key] !== undefined && typeof body[key] !== 'boolean')
            || (body.mewmoryHidePolicy !== undefined && (!isPlainObject(body.mewmoryHidePolicy)
                || Object.keys(body.mewmoryHidePolicy).some(key => !['type', 'lastDisableId'].includes(key))
                || !['manual', 'automatic'].includes(body.mewmoryHidePolicy.type)
                || typeof body.mewmoryHidePolicy.lastDisableId !== 'string' || body.mewmoryHidePolicy.lastDisableId.length > 256))
            || (body.deferSequenceId !== undefined && (typeof body.deferSequenceId !== 'string' || body.deferSequenceId.length > 256))) throw invalid();
    }
    return { base, locator, block, account: block?.account ?? null };
}

function wireChatSource({ instanceId, revision, rawHash }) {
    return { instanceId, revision, rawHash };
}

function setRoleplayResponseEvidence(response, evidence) {
    // HTTP headers are ASCII; JSON escapes preserve the exact Unicode locator without a second encoding.
    const header = JSON.stringify(evidence).replace(/[^\x20-\x7E]/g, value => '\\u' + value.charCodeAt(0).toString(16).padStart(4, '0'));
    response.set('X-Neconyan-Roleplay', header);
}

function assertUnmarkedLegacyChat(bytes) {
    // A broken later message must not hide ownership in the first non-empty header.
    const parsed = parseChatJsonl(bytes.toString('utf8').trimStart().split('\n', 1)[0]);
    if (parsed.records?.[0]?.chat_metadata?.[ROLEPLAY_METADATA_KEY]) {
        throw roleplayError('ROLEPLAY_FOREIGN_SOURCE', 'Import this native chat as a new copy; its marker cannot establish ownership.');
    }
}

function assertLegacyPhysicalIdentity(state, physical) {
    if (Object.values(state.resources).some(({ head }) => head.physical.dev === physical.dev && head.physical.ino === physical.ino
        && (physical.birthtimeNs === null || head.physical.birthtimeNs === physical.birthtimeNs))) {
        throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'This file already has a protected identity at another location.');
    }
}

function assertUntrackedLegacyEvidence(state, file, journal) {
    if (file) {
        assertUnmarkedLegacyChat(file.bytes);
        assertLegacyPhysicalIdentity(state, file.physical);
    }
    if (journal) {
        assertLegacyPhysicalIdentity(state, journal.physical);
        const record = decodeFileWriteRecovery(journal.bytes, ROLEPLAY_CHAT_MAX_BYTES);
        if (!record) throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'The earlier chat write needs explicit recovery.');
        assertLegacyPhysicalIdentity(state, { dev: record.dev, ino: record.ino, birthtimeNs: record.birthtime });
        assertUnmarkedLegacyChat(Buffer.from(JSON.parse(journal.bytes.toString('utf8')).originalData, 'base64'));
    }
}

function loadLegacyChatForEnrolment(lease, target) {
    const { state } = roleplayLease(lease);
    const active = readRoleplayFile(target.activePath, ROLEPLAY_CHAT_MAX_BYTES, { allowMissingParent: true });
    const journal = readRoleplayWriteJournal(target.activePath, { allowMissingParent: true });
    assertUntrackedLegacyEvidence(state, active, journal);
    if (isBackupEnabled) {
        const inspection = runChatRecoveryBestEffort(
            () => {
                const { latestPath } = getChatRecoveryPaths(target);
                return { file: readRoleplayFile(latestPath, ROLEPLAY_CHAT_MAX_BYTES, { allowMissingParent: true }),
                    journal: readRoleplayWriteJournal(latestPath, { allowMissingParent: true }) };
            },
            'Failed to inspect chat recovery state; continuing without sidecar recovery.',
        );
        if (!inspection.ok) return readChatJsonlStrict(target.activePath);
        assertUntrackedLegacyEvidence(state, inspection.value.file, inspection.value.journal);
    }
    // Only untracked legacy content may use legacy recovery. Protected content never reaches it.
    return isBackupEnabled ? loadActiveChatWithRecovery(target) : readChatJsonlStrict(target.activePath);
}

function loadProtectedChat(request, group) {
    const { base, locator, account } = roleplayRequest(request, group);
    return withRoleplayAccount(base, account, (lease, currentAccount) => {
        confirmRoleplayAccount(lease);
        const { state } = roleplayLease(lease);
        // Work a crash left unfinished is finished here, as startup would, instead of refusing every read until a restart.
        settleRoleplayPendingLocked(lease, roleplayNativeHost);
        if (state.pending) throw roleplayError('ROLEPLAY_RECOVERY_REQUIRED', 'An earlier chat write must settle first.');
        cleanupRoleplayReceiptsLocked(lease);
        const target = createChatRecoveryTarget(request, group, locator.chat + '.jsonl');
        const slot = state.paths[roleplayPathKey(state, 'chat', locator)];
        if (!slot) {
            const legacy = loadLegacyChatForEnrolment(lease, target);
            if (legacy.status !== 'ok' && legacy.status !== 'missing') throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', 'The chat needs recovery.', 422);
        }
        // Presence and path safety only. readRoleplayChatLocked re-reads and
        // verifies the exact bytes, so this probe must not read the file.
        const file = inspectRoleplayFileStat(target.activePath, ROLEPLAY_CHAT_MAX_BYTES, { allowMissingParent: true });
        if (!file && !slot?.instanceId && request.body.allow_create === true) {
            return { records: [], evidence: { account: currentAccount, locator, vacancy: slot?.generation ?? 0 } };
        }
        if (!file) throw roleplayError('ROLEPLAY_SOURCE_MISSING', 'The saved chat does not exist.', 404);
        let saved;
        try { saved = readRoleplayChatLocked(lease, locator); } catch (error) {
            if (error.code !== 'ROLEPLAY_SOURCE_DAMAGED' || !slot?.instanceId || !isBackupEnabled) throw error;
            const inspection = runChatRecoveryBestEffort(
                () => readRoleplayFile(getChatRecoveryPaths(target).latestPath, ROLEPLAY_CHAT_MAX_BYTES, { allowMissingParent: true }),
                'Failed to inspect the exact recorded chat snapshot; retaining the damaged chat.',
            );
            const snapshot = inspection.ok ? inspection.value : null;
            if (!snapshot || snapshot.rawHash !== state.resources[slot.instanceId].head.rawHash) throw error;
            repairSingleChatWriteLocked(lease, { locator, snapshotBytes: snapshot.bytes }, roleplayNativeHost);
            saved = readRoleplayChatLocked(lease, locator);
        }
        if (saved.changed) saveRoleplayAccount(lease);
        return { records: saved.records, evidence: { account: currentAccount, locator, source: wireChatSource(saved) } };
    });
}

async function saveProtectedChat(request, group, patched = false) {
    const { base, locator, block, account } = roleplayRequest(request, group, true);
    if (patched) {
        // A patch continues an exact saved version. Creating a chat, hiding messages and overwriting after a conflict are whole saves.
        if (!block.source) throw chatPatchMismatch('create');
        if (request.body.force === true || request.body.mewmoryHidePolicy !== undefined) throw chatPatchMismatch('unsupported');
        assertChatPatchShape(request.body.patch);
    }
    const hideRequested = request.body.mewmoryHidePolicy;
    // Tokenizer resolution may load asynchronously. Its guard is checked again
    // within the protected first admission; retries use the staged native write.
    const tokenPolicy = hideRequested ? await prepareAutomaticHiding(base.directories, locator, {
        manual: hideRequested.type === 'manual', expectedLastDisableId: hideRequested.lastDisableId,
    }) : null;
    return withRoleplayAccount(base, account, (lease, currentAccount) => {
        const { state } = roleplayLease(lease);
        try {
            if (state.pending) {
                // Another write a crash left unfinished is finished first, as startup would; this save's own retry finishes itself.
                confirmRoleplayAccount(lease);
                settleRoleplayPendingLocked(lease, roleplayNativeHost, { operationKey: block.operationKey });
            }
            const host = hideRequested ? { ...roleplayBrowserHost, prepare(records, options) {
                let proposed = records;
                try {
                    const messagePolicy = prepareMessageHidingPolicy(base.directories, locator, {
                        manual: hideRequested.type === 'manual', lastDisableId: hideRequested.lastDisableId,
                    });
                    const policy = messagePolicy || (tokenPolicy?.mode !== 'messages' ? tokenPolicy : null);
                    if (policy) proposed = applyOverflowHiding(records, policy, locator).records;
                } catch (error) {
                    console.warn('[Mewmory] Could not prepare automatic hiding:', error.message);
                }
                return roleplayBrowserHost.prepare(proposed, options);
            } } : roleplayBrowserHost;
            const result = commitSingleChatWriteLocked(lease, {
                operationKey: block.operationKey, sourceKind: 'storage', mode: block.source ? 'update' : 'create',
                ...(block.source ? { source: { kind: 'storage', ...currentAccount, ...block.source, locator, dependencies: [] } }
                    : { destination: locator, expectedVacancy: block.vacancy }),
                ...(patched ? { patch: request.body.patch } : { records: request.body.chat }),
                force: request.body.force === true, allowShrink: request.body.allowShrink === true,
                ...(hideRequested ? { mewmoryHidePolicy: hideRequested } : {}),
                backup: { deferBackup: request.body.deferBackup === true,
                    ...(request.body.deferSequenceId !== undefined ? { deferSequenceId: request.body.deferSequenceId } : {}) },
            }, host);
            logRoleplayCatchUp(request, currentAccount.accountId, result);
            return { ok: true, integrity: result.integrity,
                roleplay: { account: currentAccount, operationKey: block.operationKey, changed: result.changed, source: wireChatSource(result) } };
        } catch (error) {
            // A failed lease is never reused. This reference only classifies the response to an admitted write.
            if (state.pending?.operationKeyHash === roleplayHash([state.accountId, 'chat-write', block.operationKey])
                && error.code !== 'ROLEPLAY_INTENT_CONFLICT' && error.code !== PATCH_BASE_ERROR) error.roleplayWritePending = true;
            if (Object.hasOwn(error, 'current')) error.roleplay = { account: currentAccount,
                ...(error.current?.instanceId ? { source: error.current } : error.current ?? { source: null }) };
            // Only Neconyan's own writes separate the page from the file: say what they were, so it can carry them.
            if (error.current?.instanceId && block.source) error.serverWrites = serverWritesBetween(currentAccount.accountId, block.source, error.current);
            throw error;
        }
    });
}

function roleplayErrorReply(error) {
    const code = error.code;
    const uncertain = error.roleplayWritePending || error.chatCommitted || error.chatWriteUncertain;
    if (!uncertain && (code === 'ROLEPLAY_STORE_FULL' || code === 'ROLEPLAY_MEMORY_FULL')) return [507, { error: 'roleplay_store_full', code }];
    if (uncertain || code === 'ELOCKED'
        || code === 'ROLEPLAY_RECOVERY_REQUIRED' || code?.startsWith('ROLEPLAY_STORE_') || code === 'ROLEPLAY_ACCOUNT_UNAVAILABLE') {
        return [503, { error: 'roleplay_recovery_required', code: code || 'ROLEPLAY_WRITE_UNCERTAIN' }];
    }
    if (code === PATCH_BASE_ERROR) return [409, { error: 'patch_base_mismatch', reason: error.reason }];
    if (code === 'STORY_STUDIO_TARGET_EXISTS') return [409, { error: 'target_exists', code }];
    if (code === 'STORY_CAST_TOO_LARGE') return [413, { error: 'story_cast_too_large', code, message: error.message }];
    if (code === 'STORY_STUDIO_DAMAGED') return [422, { error: 'studio_damaged', code }];
    if (code === 'ROLEPLAY_ACCOUNT_CHANGED') return [409, { error: 'account_changed', code }];
    if (code === 'ROLEPLAY_SOURCE_MISSING') return [404, { error: 'missing', code }];
    if (code === 'ROLEPLAY_SOURCE_DAMAGED') return [422, { error: 'corrupt', code }];
    if (code === 'ROLEPLAY_SOURCE_CHANGED' && error.roleplay) return [400, { error: 'integrity', code, roleplay: error.roleplay, ...(error.serverWrites ? { serverWrites: error.serverWrites } : {}) }];
    if (code === 'ROLEPLAY_INVALID' || code === 'ROLEPLAY_REQUIRED') return [400, { error: code.toLowerCase(), code }];
    if (error instanceof DestructiveChatSaveError) return [409, { error: 'destructive', reason: error.reason }];
    if (error instanceof InvalidChatDataError) return [400, { error: error.message }];
    if (code?.startsWith('ROLEPLAY_')) return [409, { error: code.slice(9).toLowerCase(), code }];
    console.error('Protected chat request failed:', error);
    // A damaged Scratchpad file refuses a chat move before anything is written. Its message names no path, so the browser may show it.
    if (code === 'SCRATCHPAD_DAMAGED') return [422, { error: 'scratchpad_damaged', code, message: error.message }];
    return [503, { error: 'roleplay_recovery_required', code: 'ROLEPLAY_IO_ERROR' }];
}

const loggedText = value => typeof value === 'string' && value ? value.slice(0, 200) : undefined;

/**
 * What the server log needs to find a refused chat request: the route, account, chat and save version, and why.
 * Never the chat's messages.
 */
export function roleplayErrorLogEntry(request, error, status, reply) {
    const body = isPlainObject(request?.body) ? request.body : {};
    const block = isPlainObject(body.roleplay) ? body.roleplay : {};
    const source = isPlainObject(block.source) ? block.source : null;
    const entry = {
        status, error: reply.error, code: loggedText(error?.code) ?? reply.code, reason: loggedText(error?.reason ?? reply.reason),
        route: request ? `${request.method} ${request.originalUrl ?? request.url ?? ''}` : undefined,
        user: loggedText(request?.user?.profile?.handle),
        accountId: loggedText(block.account?.accountId),
        chat: loggedText(Number.isSafeInteger(body.id) ? String(body.id) : body.id ?? body.file_name),
        character: loggedText(body.avatar_url),
        operationKey: loggedText(block.operationKey),
        expected: source ? { instanceId: loggedText(source.instanceId), revision: source.revision } : Number.isSafeInteger(block.vacancy) ? { vacancy: block.vacancy } : undefined,
        writeUncertain: Boolean(error?.roleplayWritePending || error?.chatCommitted || error?.chatWriteUncertain) || undefined,
        // How many of Neconyan's own writes the refusal offered the page to carry.
        offered: Array.isArray(reply.serverWrites) ? reply.serverWrites.length : undefined,
        // Coded refusals carry fixed explanations; anything else is already logged in full above.
        detail: error?.code ? loggedText(error.message) : undefined,
    };
    return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
}

/** The marker of a save sent again after catching up, or null. It is for the log only, so one that is not well formed is ignored. */
function catchUpMarker(block) {
    const marker = isPlainObject(block) ? block.catchUp : null;
    const from = isPlainObject(marker) ? marker.from : null;
    if (!Number.isSafeInteger(marker?.round) || marker.round < 1 || !isPlainObject(from) || !isPlainObject(block.source)
        || typeof from.instanceId !== 'string' || from.instanceId !== block.source.instanceId || !Number.isSafeInteger(from.revision)
        || typeof from.rawHash !== 'string' || !/^[a-f0-9]{64}$/.test(from.rawHash)) return null;
    return { round: marker.round, from: { instanceId: from.instanceId, revision: from.revision, rawHash: from.rawHash } };
}

/**
 * The one log line of a save that caught up with Neconyan's own writes, or null for any other save. An overwrite is
 * never one, even after a catch-up: it replaced what the server wrote. Versions, counts and setting names only: never a
 * message or a setting's value.
 */
function roleplayCatchUpLogLine(request, accountId, saved) {
    const body = isPlainObject(request?.body) ? request.body : {};
    const block = body.roleplay;
    const marker = body.force === true ? null : catchUpMarker(block);
    if (!marker) return null;
    // Taken from the server's own record, which no write has changed since the refusal that offered it.
    const writes = serverWritesBetween(accountId, marker.from, block.source);
    const settings = [...new Set(writes?.flatMap(write => (write.settings ?? []).map(entry => String(entry?.[0]))) ?? [])];
    const fields = {
        at: new Date().toISOString(),
        user: loggedText(request?.user?.profile?.handle),
        chat: loggedText(Number.isSafeInteger(body.id) ? String(body.id) : body.id ?? body.file_name),
        character: loggedText(body.avatar_url),
        instance: marker.from.instanceId, key: loggedText(block.operationKey), round: marker.round,
        from: marker.from.revision, to: block.source.revision, saved: saved?.revision,
        writes: writes?.length ?? 'unknown',
        hiddenState: writes?.reduce((total, write) => total + (write.rows?.length ?? 0), 0),
        added: writes?.reduce((total, write) => total + (write.append?.length ?? 0), 0),
        settings: settings.join(',') || undefined,
    };
    return `Chat save caught up with Neconyan's own writes: ${Object.entries(fields).filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ')}`;
}

function logRoleplayCatchUp(request, accountId, result) {
    try {
        const line = roleplayCatchUpLogLine(request, accountId, wireChatSource(result));
        if (line) console.info(line);
    } catch {
        // The save is already written; its log line never decides it.
    }
}

function sendRoleplayError(response, error) {
    const [status, reply] = roleplayErrorReply(error);
    const entry = roleplayErrorLogEntry(response.req, error, status, reply);
    if (status >= 500) console.error('Protected chat request could not finish:', entry);
    else console.warn('Protected chat request refused:', entry);
    return response.status(status).send(reply);
}

function sendProtectedChatLoad(request, response, group) {
    try {
        const result = loadProtectedChat(request, group);
        setRoleplayResponseEvidence(response, result.evidence);
        return response.set('Cache-Control', 'no-store').send(result.records);
    } catch (error) { return sendRoleplayError(response, error); }
}

async function sendProtectedChatSave(request, response, group, patched = false) {
    try { return response.set('Cache-Control', 'no-store').send(await saveProtectedChat(request, group, patched)); } catch (error) { return sendRoleplayError(response, error); }
}

/**
 * Tries to save the chat data to a file, performing an integrity check if required.
 * @param {Array} chatData The chat array to save.
 * @param {string} filePath Target file path for the data.
 * @param {boolean} skipIntegrityCheck If undefined, the chat's integrity will not be checked.
 * @param {string} handle The users handle, passed to getBackupFunction.
 * @param {string} cardName Passed to backupChat.
 * @param {string} backupDirectory Passed to backupChat.
 * @param {object} [options] Additional save options.
 * @param {boolean} [options.deferBackup] Skip the regular chat backup for this save.
 * @param {object} [options.recoveryTarget] Exact chat recovery target.
 * @param {boolean} [options.allowShrink] The client is deliberately removing messages, so allow a smaller chat.
 * @param {boolean} [options.persistDerivedMetadata] Persist metadata normally ignored during load-only saves.
 */
export async function trySaveChat(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory, options = {}) {
    if (!isValidChatSavePayload(chatData)) {
        throw new InvalidChatDataError('Invalid chat save payload. Expected a non-empty chat array with a metadata header.');
    }

    return withChatFileLocks([filePath], () => {
        const result = trySaveChatLocked(chatData, filePath, skipIntegrityCheck, handle, cardName, backupDirectory, options);
        if (options.mewmory) captureBranchMemory(options.mewmory.directories, options.mewmory.locator,
            { metadata: chatData[0].chat_metadata || {}, messages: chatData.slice(1) });
        return result;
    });
}

/**
 * Mutates an existing server-resolved chat under its save lock. The callback must be
 * synchronous and return JSON records; it must not perform external effects.
 * The exact SHA-256 source hash is mandatory even when legacy integrity checks are disabled.
 * Failed post-save memory capture or lock cleanup carries chatCommitted=true: do not repeat the mutation.
 * A write failure carries chatWriteUncertain=true and the attempted integrity: reconcile recovery
 * and the saved content before deciding whether to repeat any mutation or associated external work.
 * @param {object} options Trusted native write options (never an HTTP request body).
 * @param {string} options.filePath Absolute path of the existing chat.
 * @param {string} options.expectedHash SHA-256 of the captured JSONL bytes.
 * @param {string} options.handle Account handle for backup scheduling.
 * @param {string} options.cardName Name for backups.
 * @param {string} options.backupDirectory Account backup directory.
 * @param {object} [options.recoveryTarget] Exact recovery target for this chat.
 * @param {object} [options.mewmory] Account directories and chat locator for branch capture.
 * @param {boolean} [options.allowShrink] Explicit permission to remove history.
 * @param {boolean} [options.deferBackup] Defer the regular backup.
 * @param {string} [options.deferSequenceId] Existing deferred-backup sequence identity.
 * @param {(records: object[]) => object[]} mutate Native synchronous mutation.
 * @returns {{integrity: string, records: object[]}} Authoritative saved content.
 */
export function mutateChat({ filePath, expectedHash, handle, cardName, backupDirectory,
    recoveryTarget = null, mewmory, allowShrink = false, deferBackup = false, deferSequenceId }, mutate) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)
        || typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash) || typeof mutate !== 'function' || types.isAsyncFunction(mutate)
        || typeof handle !== 'string' || typeof cardName !== 'string'
        || typeof backupDirectory !== 'string' || !path.isAbsolute(backupDirectory)
        || (recoveryTarget && path.resolve(recoveryTarget.activePath) !== path.resolve(filePath))) {
        throw new TypeError('Invalid native chat mutation options or asynchronous callback.');
    }

    assertNativeChatPath(filePath);
    const release = acquireChatFileLock(filePath);
    let result;
    try {
        assertNativeChatPath(filePath);
        recoverFileWriteSync(filePath);
        const snapshot = readChatFileSnapshot(filePath, { strict: true });
        if (!snapshot || snapshot.hash !== expectedHash) {
            throw Object.assign(new IntegrityMismatchError('Native chat source changed or is missing.'), { code: 'ESTALE' });
        }
        const source = parseChatJsonl(snapshot.data);
        if (source.status !== 'ok') throw new InvalidChatDataError('Native chat source is corrupt.');
        const changed = mutate(source.records);
        if (changed && typeof changed.then === 'function') {
            // A rejected promise must not escape after the synchronous contract is refused.
            Promise.resolve(changed).catch(() => {});
            throw new TypeError('Native chat mutation callbacks must be synchronous.');
        }
        if (!isValidChatSavePayload(changed)) throw new InvalidChatDataError('Invalid native chat mutation records.');
        if (!hasOnlyJsonValues(changed)) throw new InvalidChatDataError('Native chat mutation records must contain only JSON values.');
        result = trySaveChatLocked(changed, filePath, false, handle, cardName, backupDirectory,
            { recoveryTarget, allowShrink, deferBackup, deferSequenceId, expectedSnapshot: snapshot });
        try {
            if (mewmory) captureBranchMemory(mewmory.directories, mewmory.locator,
                { metadata: result.records[0].chat_metadata, messages: result.records.slice(1) });
        } catch (cause) {
            throw Object.assign(new Error('Chat was saved, but its branch memory could not be captured.', { cause }),
                { chatCommitted: true, integrity: result.integrity });
        }
    } catch (failure) {
        try {
            release();
        } catch (cause) {
            // Preserve the original rejection or tagged write/memory outcome through cleanup.
            console.warn('Native chat lock cleanup also failed:', cause?.code || cause?.name);
        }
        throw failure;
    }
    try {
        release();
    } catch (cause) {
        throw Object.assign(new Error('Chat was saved, but its lock could not be released.', { cause }),
            { chatCommitted: true, integrity: result.integrity });
    }
    return result;
}

// The text `records.map(row => JSON.stringify(row)).join('\n')` gives. Each row is encoded as it is made,
// so the rows and the joined text are never both held as strings.
function serializeChatRecords(records) {
    const chunks = [];
    for (let index = 0; index < records.length; index++) {
        chunks.push(Buffer.from((index > 0 ? '\n' : '') + (JSON.stringify(records[index]) ?? ''), 'utf8'));
    }
    return Buffer.concat(chunks).toString('utf8');
}

function prepareChatSave(chatData, integrity = uuidv4()) {
    const records = chatData.map((message, index) => index === 0
        ? { ...message, chat_metadata: { ...message.chat_metadata, integrity } }
        : message);
    return { records, serialized: serializeChatRecords(records), integrity };
}

/**
 * Whether the records survive a JSON round trip unchanged. Each record is stringified, parsed and
 * compared on its own, so the chat is never held as one text or as a second copy of itself.
 */
function hasOnlyJsonValues(records) {
    let clean = Object.getPrototypeOf(records) === Array.prototype && Object.keys(records).length === records.length
        && !Object.getOwnPropertySymbols(records).some(symbol => Object.prototype.propertyIsEnumerable.call(records, symbol));
    for (const record of records) {
        // Every record is stringified even after a mismatch, so one that cannot be serialised at all fails as it always has.
        const text = JSON.stringify(record);
        if (clean && (typeof text !== 'string' || !isDeepStrictEqual(JSON.parse(text), record))) clean = false;
    }
    return clean;
}

function assertPreparedChatRecords(records) {
    if (!isValidChatSavePayload(records)) throw new InvalidChatDataError('Invalid prepared chat records.');
    if (!hasOnlyJsonValues(records)) throw new InvalidChatDataError('Prepared chat records must contain only JSON values.');
}

// `takeBeforeRecords` hands over what the coordinator already parsed from these same bytes, once.
function parsePreparedChatSource(beforeBytes, takeBeforeRecords) {
    if (beforeBytes === null) return null;
    const records = takeBeforeRecords?.();
    if (records) return { status: 'ok', data: beforeBytes, records };
    const before = parseChatJsonl(beforeBytes);
    if (before.status !== 'ok') throw new InvalidChatDataError('Invalid prepared chat source.');
    return before;
}

// Reads the source and compares it with `records`. Returns the finished no-op, or the adjusted input for
// a changed write. This frame ends before the new chat is serialised, so the parsed source is collectable by then.
// The messages of `records` are shared with the output and never changed here; only the header is copied.
function planChatWrite(records, beforeBytes, { takeBeforeRecords, displayEquivalentIsNoOp, describe = false }) {
    assertPreparedChatRecords(records);
    const before = parsePreparedChatSource(beforeBytes, takeBeforeRecords);
    if (displayEquivalentIsNoOp && before && isSameChatSaveContent(records, before.records, { ignoreRoleplayMarker: true })) {
        return { prepared: { changed: false, inputRecords: detachChatHeader(before.records), records: before.records,
            serialized: beforeBytes.toString('utf8'), integrity: before.records[0].chat_metadata.integrity ?? '' } };
    }
    // Only a page's own save is held to it: an import or a restored backup keeps what it had.
    if (displayEquivalentIsNoOp) assertStoryCastFits(records[0], () => before?.records[0]);
    const inputRecords = detachChatHeader(records);
    // Incoming metadata never grants native authority, including on imported copies.
    delete inputRecords[0].chat_metadata.neconyan_roleplay;
    delete inputRecords[0].chat_metadata.integrity;
    for (const key of ['neconyan_roleplay', 'integrity']) {
        if (before && Object.hasOwn(before.records[0].chat_metadata, key)) {
            inputRecords[0].chat_metadata[key] = structuredClone(before.records[0].chat_metadata[key]);
        }
    }
    if (before && isDeepStrictEqual(inputRecords, before.records)) {
        return { prepared: { changed: false, inputRecords, records: before.records,
            serialized: Buffer.isBuffer(before.data) ? before.data.toString('utf8') : before.data,
            integrity: before.records[0].chat_metadata.integrity ?? '' } };
    }
    // A source that parsed has exactly one record per non-blank line, which is what the destructive rule counts.
    return { inputRecords, existingLines: before ? before.records.length : null,
        replaces: before ? describeReplacedMessages(before.records, inputRecords) : null,
        serverWrite: describe && before ? describeServerWrite(before.records, inputRecords) : null };
}

/** What a changed save does to the messages it found, for the choice of backups. A patch answers the same questions. */
function describeReplacedMessages(saved, next) {
    const options = { ignoreRoleplayMarker: true };
    return {
        // Every saved message is still there, in its place, under the same chat settings.
        addsOnly: next.length >= saved.length && saved.every((record, index) => index === 0 || isDeepStrictEqual(record, next[index]))
            && isDeepStrictEqual(getChatSaveComparisonHeader(next[0], options).header, getChatSaveComparisonHeader(saved[0], options).header),
        gains: next.length > saved.length,
    };
}

function assertWriteMarker(marker) {
    if (!marker || marker.schema !== 1 || !Number.isSafeInteger(marker.revision) || marker.revision < 1
        || ![marker.instanceId, marker.writeId].every(value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value))) {
        throw new TypeError('A prepared native write needs its server-assigned commit marker.');
    }
}

function finishChatWrite({ inputRecords, existingLines, replaces }, { marker, force, allowShrink }) {
    assertWriteMarker(marker);
    const output = detachChatHeader(inputRecords);
    output[0].chat_metadata.neconyan_roleplay = structuredClone(marker);
    const prepared = { changed: true, inputRecords, replaces, ...prepareChatSave(output) };
    // Publication enforces the same rule; refusing here keeps a destructive write from ever becoming pending.
    const reason = existingLines !== null && getDestructiveChatSaveReason(prepared.records, null, existingLines);
    if (reason && !force && !allowShrink) throw new DestructiveChatSaveError(reason, 'The save would remove existing chat messages.');
    return prepared;
}

/** Prepare once; the private lifecycle coordinator durably stages these exact bytes before publication. */
export function prepareNativeChatWrite(records, { beforeBytes = null, takeBeforeRecords, marker, force = false, allowShrink = false } = {}) {
    // A forced write replaces the chat with another copy of it, so no open page may carry it.
    const plan = planChatWrite(records, beforeBytes, { takeBeforeRecords, displayEquivalentIsNoOp: false, describe: !force });
    return plan.prepared ?? { ...finishChatWrite(plan, { marker, force, allowShrink }), serverWrite: plan.serverWrite };
}

/** Preserve the browser's existing display-equivalent no-op and reject policy errors before admission. */
export function prepareBrowserChatWrite(records, { beforeBytes = null, takeBeforeRecords, marker, force = false, allowShrink = false } = {}) {
    const plan = planChatWrite(records, beforeBytes, { takeBeforeRecords, displayEquivalentIsNoOp: true });
    return plan.prepared ?? finishChatWrite(plan, { marker, force, allowShrink });
}

const PATCH_KEYS = ['header', 'messages', 'prefix', 'suffix', 'baseCount', 'count', 'kept'];

/** The shape of a patch request. A patch that is not shaped like one is never guessed at: the page sends the whole chat. */
export function assertChatPatchShape(patch) {
    const count = value => Number.isSafeInteger(value) && value >= 0;
    if (!isPlainObject(patch) || Object.keys(patch).length !== PATCH_KEYS.length || !PATCH_KEYS.every(key => Object.hasOwn(patch, key))
        || !isPlainObject(patch.header) || !Array.isArray(patch.messages) || ![patch.prefix, patch.suffix, patch.baseCount, patch.count].every(count)
        || patch.prefix + patch.suffix > Math.min(patch.baseCount, patch.count) || patch.messages.length !== patch.count - patch.prefix - patch.suffix
        || typeof patch.kept !== 'string' || !/^[a-f0-9]{32}$/.test(patch.kept)) throw chatPatchMismatch('shape');
}

/**
 * A save of the chat the saved file holds, with only the messages between the first `prefix` and the last `suffix`
 * sent. Writes exactly the file, the hashes and the answers `prepareBrowserChatWrite` gives for the whole chat
 * (the same header rules, the same display-equivalent no-op, the same refusals), but reads, parses and hashes only
 * the header and the sent messages: every other line is the saved file's own bytes, whose fingerprints and
 * canonical text the server remembers by the file's hash. A saved file or a claim that is not exactly what the
 * page described is refused before anything is prepared (`chatPatchMismatch`).
 * @param {object} patch The request's patch
 * @param {object} options
 * @param {Buffer} options.beforeBytes Exact bytes of the saved file
 * @param {string} options.beforeRawHash Their SHA-256
 * @param {string} options.beforeContentHash The recorded content hash of those bytes
 */
export function prepareBrowserChatPatch(patch, { beforeBytes = null, beforeRawHash = null, beforeContentHash = null, marker, force = false, allowShrink = false } = {}) {
    assertChatPatchShape(patch);
    if (force) throw chatPatchMismatch('forced');
    // Only the records that came with the patch are checked here; the rest were checked when they were written.
    assertPreparedChatRecords([patch.header, ...patch.messages]);
    if (!Buffer.isBuffer(beforeBytes) || typeof beforeRawHash !== 'string' || typeof beforeContentHash !== 'string') throw chatPatchMismatch('base');
    const base = chatPatchIndex(beforeBytes, beforeRawHash);
    if (!base) throw chatPatchMismatch('format');
    if (base.count !== patch.baseCount) throw chatPatchMismatch('count');
    if (digestKeptFingerprints(base.fingerprints, base.count, patch.prefix, patch.suffix) !== patch.kept) throw chatPatchMismatch('kept');
    const { prefix, suffix, count } = patch;
    const beforeHeader = parseChatHeaderBytes(beforeBytes, base.ends[0]);
    if (!beforeHeader) throw chatPatchMismatch('header');
    assertStoryCastFits(patch.header, () => beforeHeader);
    // The saved messages these ones replace; the kept ones are the same text on both sides.
    const replaced = count === base.count ? parseBaseMessages(beforeBytes, base, prefix, base.count - suffix) : null;
    const noOp = () => ({ changed: false, bytes: beforeBytes, contentHash: beforeContentHash, integrity: beforeHeader.chat_metadata.integrity ?? '',
        recordCount: base.count + 1, header: beforeHeader, inputRecords: detachChatHeader([beforeHeader]),
        patch: { baseCount: base.count, trustedLines: [[1, base.count + 1]], matches: bytes => bytes.equals(beforeBytes), commit() {},
            materializeMessages: () => parseBaseMessages(beforeBytes, base, 0, base.count) } });
    // The display-equivalent no-op of the whole-chat save: the same header and messages once derived data is set aside.
    const options = { ignoreRoleplayMarker: true };
    const incoming = getChatSaveComparisonHeader(patch.header, options);
    const saved = getChatSaveComparisonHeader(beforeHeader, options);
    if (count === base.count && isDeepStrictEqual(incoming.header, saved.header)
        && patch.messages.every((message, index) => isDeepStrictEqual(message, replaced[index])
            || isDeepStrictEqual(normalizeChatMessageForComparison(message, incoming.chatMetadata, count), normalizeChatMessageForComparison(replaced[index], saved.chatMetadata, count)))) return noOp();
    const inputHeader = detachChatHeader([patch.header])[0];
    // Incoming metadata never grants native authority, including on imported copies.
    delete inputHeader.chat_metadata.neconyan_roleplay;
    delete inputHeader.chat_metadata.integrity;
    for (const key of ['neconyan_roleplay', 'integrity']) {
        if (Object.hasOwn(beforeHeader.chat_metadata, key)) inputHeader.chat_metadata[key] = structuredClone(beforeHeader.chat_metadata[key]);
    }
    if (count === base.count && isDeepStrictEqual(inputHeader, beforeHeader)
        && patch.messages.every((message, index) => isDeepStrictEqual(message, replaced[index]))) return noOp();
    assertWriteMarker(marker);
    const output = detachChatHeader([inputHeader])[0];
    output.chat_metadata.neconyan_roleplay = structuredClone(marker);
    const { records: [header], serialized: headerText, integrity } = prepareChatSave([output]);
    // Publication enforces the same rule; refusing here keeps a destructive write from ever becoming pending.
    const reason = getDestructiveChatSaveReasonForCounts(count + 1, base.count + 1);
    if (reason && !force && !allowShrink) throw new DestructiveChatSaveError(reason, 'The save would remove existing chat messages.');
    // A sent message can equal the saved one in all but the order of its fields. Messages that moved count as replaced.
    const keepsSavedMessages = () => prefix === base.count || (count === base.count || (count > base.count && suffix === 0))
        && (replaced ?? parseBaseMessages(beforeBytes, base, prefix, base.count)).every((message, index) => isDeepStrictEqual(message, patch.messages[index]));
    const hashed = { ...header, chat_metadata: { ...header.chat_metadata } };
    delete hashed.chat_metadata.integrity;
    const headerCanonical = canonicalText(hashed);
    const middleCanonical = patch.messages.map(canonicalText);
    if (headerCanonical === null || middleCanonical.includes(null)) throw chatPatchMismatch('hash');
    const middleTexts = patch.messages.map(message => JSON.stringify(message) ?? '');
    const { bytes, index } = composePatchedChat(base, beforeBytes, { prefix, suffix, headerText, middleTexts, middleCanonical });
    return { changed: true, bytes, contentHash: chatContentHash(headerCanonical, index.canonical), integrity, recordCount: count + 1, header, inputRecords: [inputHeader],
        replaces: { addsOnly: keepsSavedMessages() && isDeepStrictEqual(incoming.header, saved.header), gains: count > base.count },
        patch: { baseCount: base.count, trustedLines: [[1, prefix + 1], [count - suffix + 1, count + 1]],
            matches: written => patchedBytesMatch(written, { count, prefix, suffix, header, messages: patch.messages, baseBytes: beforeBytes, base }),
            commit: rawHash => rememberChatPatchIndex(rawHash, index),
            materializeMessages: () => parseChatJsonl(bytes).records.slice(1) } };
}

// Startup reconciliation uses this host too, so lifecycle replays keep recovery sidecars and deferred backups consistent.
/**
 * The host of every chat write Neconyan's server makes itself. Such a write may change a chat behind an open page only
 * in the three ways a page can carry: whether a message is hidden, messages added at the end, and the reply settings.
 * Read the rule in public/scripts/chat-server-writes.js before adding a write that changes anything else.
 */
export const roleplayNativeHost = { prepare: prepareNativeChatWrite, publish: publishNativeChatWrite,
    backups: isBackupEnabled, clearDeferred: clearDeferredPreWriteBackupSequence };
export const roleplayBrowserHost = { prepare: prepareBrowserChatWrite, preparePatch: prepareBrowserChatPatch, publish: publishNativeChatWrite };

// In its own frame: a prepared write may read its text from its bytes on every access, and that text must not
// stay referenced by the publication that only compares it.
function preparedTextMatchesBytes(prepared, bytes) {
    if (Buffer.isBuffer(prepared.bytes)) {
        return prepared.bytes.equals(bytes);
    }
    const text = prepared.serialized;
    return typeof text === 'string' && Buffer.from(text, 'utf8').equals(bytes);
}

function getPreparedChatSizeDetails(prepared, payloadBytesLength = null) {
    if (Number.isInteger(payloadBytesLength) && payloadBytesLength >= 0) {
        return {
            bytes: payloadBytesLength,
            size: formatBytes(payloadBytesLength),
        };
    }
    return getSerializedBackupSizeDetails(prepared.patch ? prepared.bytes : prepared.serialized);
}

// A patched write is checked from its pieces; every other prepared write by its text and its records.
function preparedMatchesBytes(prepared, bytes) {
    return prepared.patch ? prepared.patch.matches(bytes) : preparedTextMatchesBytes(prepared, bytes) && chatJsonlEqualsRecords(bytes, prepared.records);
}

/**
 * Private managed publication: no automatic recovery, memory capture or generation work. `payloadFile` may be the
 * lifecycle's own flushed, hashed read of the payload, used while its path still names that very file unchanged.
 */
export function publishNativeChatWrite({ filePath, before, payloadPath, payloadFile = null, payloadHash, prepared,
    handle, cardName, backupDirectory, recoveryTarget = null, force = false, allowShrink = false, deferBackup = false, deferSequenceId, expectedJournal = null }) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)
        || (payloadPath === null ? !before || prepared?.changed !== false
            : typeof payloadPath !== 'string' || !path.isAbsolute(payloadPath) || filePath === payloadPath)
        || typeof backupDirectory !== 'string' || !path.isAbsolute(backupDirectory)
        || typeof handle !== 'string' || typeof cardName !== 'string' || typeof prepared?.changed !== 'boolean'
        || !isValidChatSavePayload(prepared.inputRecords)
        || !(prepared.patch ? Buffer.isBuffer(prepared.bytes) && isPlainObject(prepared.header) && Number.isSafeInteger(prepared.recordCount) : isValidChatSavePayload(prepared.records))
        || (recoveryTarget && path.resolve(recoveryTarget.activePath) !== path.resolve(filePath))) throw new TypeError('Invalid managed chat publication.');
    if (recoveryTarget) {
        recoveryTarget = normalizeChatRecoveryTarget({ ...recoveryTarget, maxRecoveryStates: maxTotalChatBackups });
        if (path.resolve(recoveryTarget.activePath) !== path.resolve(filePath)) throw new TypeError('Invalid managed recovery target.');
    }
    const limit = 64 * 1024 * 1024;
    // Proven output can finish the existing no-op backup path without its temporary after-image.
    const payloadSource = payloadPath ?? filePath;
    const payload = payloadFile?.rawHash === payloadHash && sameRoleplayFile(payloadSource, payloadFile, limit) ? payloadFile
        : readRoleplayFile(payloadSource, limit, { flush: true });
    // The bytes must be the prepared text and parse to the prepared records. Comparing bytes and
    // checking the records row by row proves the same without a second text or a second parse of the chat.
    if (!payload || payload.rawHash !== payloadHash || !preparedMatchesBytes(prepared, payload.bytes)) throw new InvalidChatDataError('Prepared chat payload changed.');
    const sourceChanged = () => Object.assign(new IntegrityMismatchError('Managed chat source changed.'), { code: 'ESTALE' });
    const recordedIdentity = stat => (before === null ? stat === null : Boolean(stat) && isDeepStrictEqual(roleplayFilePhysical(stat), before.physical));
    // Never let legacy undo recovery precede the protected transaction's own classification.
    const assertJournal = () => {
        try {
            const journal = readRoleplayWriteJournal(filePath);
            if (expectedJournal === null ? journal !== null : !journal || journal.rawHash !== expectedJournal.rawHash
                || !isDeepStrictEqual(journal.physical, expectedJournal.physical)) throw new Error('Recovery journal changed.');
        } catch (cause) { throw new InvalidChatDataError('An earlier chat write needs explicit reconciliation.', { cause }); }
    };
    // The safe path, the recorded identity and the journal. `identityOnly` skips reading the bytes, for a caller
    // whose very next step hashes them anyway; otherwise only the file's hash is compared, so it is read in small pieces.
    const inspect = ({ identityOnly = false } = {}) => {
        if (identityOnly) {
            if (!recordedIdentity(inspectRoleplayFileStat(filePath, limit))) throw sourceChanged();
        } else {
            const file = inspectRoleplayFile(filePath, limit);
            if (before === null ? file !== null : !file || file.rawHash !== before.rawHash || !isDeepStrictEqual(file.physical, before.physical)) throw sourceChanged();
        }
        assertJournal();
    };
    // Includes safe, existing parent validation before the lock helper can create directories. The bytes are
    // checked once the lock is held.
    inspect({ identityOnly: true });
    const release = acquireChatFileLock(filePath);
    let result;
    try {
        // One locked read is both checks: the protected file the transaction recorded, and the strict snapshot
        // the writer compares and backs up. Its path is checked as safe and unchanged before and after the read.
        let snapshot = null;
        if (before === null) {
            inspect();
        } else {
            const stat = inspectRoleplayFileStat(filePath, limit);
            if (!recordedIdentity(stat)) throw sourceChanged();
            snapshot = readChatFileSnapshot(filePath, { strict: true, maxBytes: limit, keepData: prepared.patch ? 'bytes' : true, expectedHash: before.rawHash });
            if (!snapshot || !sameRoleplayFileStat(stat, snapshot.descriptorStats)
                || !sameRoleplayFileStat(inspectRoleplayFileStat(filePath, limit), snapshot.descriptorStats)) throw sourceChanged();
            assertJournal();
        }
        if (prepared.changed === false && (before === null || payload.rawHash !== before.rawHash)) throw new InvalidChatDataError('Invalid managed no-op.');
        result = trySaveChatLocked(prepared.inputRecords, filePath, force, handle, cardName, backupDirectory,
            { recoveryTarget, allowShrink, deferBackup, deferSequenceId, expectedSnapshot: snapshot, lockedSnapshot: snapshot, nativePrepared: prepared,
                payloadBytes: payload.bytes, createOnly: before === null, validateNativeSource: inspect });
        // The written file is flushed and hashed in pieces; its bytes are the payload's, which have that same hash.
        const saved = inspectRoleplayFile(filePath, limit, { flush: true });
        if (!saved || saved.rawHash !== payloadHash || (before && !isDeepStrictEqual(saved.physical, before.physical))) {
            throw new IntegrityMismatchError('Managed chat output changed during publication.');
        }
        result = { ...result, file: { bytes: payload.bytes, rawHash: saved.rawHash, physical: saved.physical } };
    } catch (failure) {
        try { release(); } catch (cause) { console.warn('Managed chat lock cleanup also failed:', cause?.code || cause?.name); }
        throw Object.assign(failure, { chatWriteUncertain: true, integrity: prepared.integrity });
    }
    try { release(); } catch (cause) {
        throw Object.assign(new Error('Managed chat was saved, but its lock could not be released.', { cause }),
            { chatCommitted: true, integrity: prepared.integrity });
    }
    return result;
}

function trySaveChatLocked(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory, { deferBackup = false, deferSequenceId = undefined, recoveryTarget = null, allowShrink = false, persistDerivedMetadata = false, expectedSnapshot = null, lockedSnapshot = null, nativePrepared = null, payloadBytes = null, createOnly = false, validateNativeSource = null } = {}) {
    const chatInstanceId = (nativePrepared?.header ?? nativePrepared?.records?.[0])?.chat_metadata?.neconyan_roleplay?.instanceId;
    const doIntegrityCheck = (checkIntegrity && !skipIntegrityCheck);
    const incomingIntegrity = chatData?.[0]?.chat_metadata?.integrity;
    const chatIntegritySlug = doIntegrityCheck && typeof incomingIntegrity === 'string' ? incomingIntegrity : '';

    const prepared = nativePrepared || prepareChatSave(chatData);
    const nextIntegrity = prepared.integrity;
    // A patched write holds its chat as bytes and counts: its saved file and its new one are never parsed or turned into text here.
    const patched = Boolean(nativePrepared?.patch);
    const savedChatData = patched ? null : prepared.records;
    const savedRowCount = patched ? prepared.recordCount : savedChatData.length;
    // A managed write reads its text from its payload bytes when it is first needed, so the text is not held
    // while the existing file is read, compared and backed up.
    let jsonlData = nativePrepared ? null : prepared.serialized;
    const getJsonlData = () => jsonlData ??= patched ? prepared.bytes : prepared.serialized;
    const savedChatSizeDetails = getPreparedChatSizeDetails(prepared, Buffer.isBuffer(payloadBytes) ? payloadBytes.byteLength : null);
    logBackupEvent('chat-save', {
        handle,
        chat: cardName,
        rows: savedRowCount,
        force: Boolean(skipIntegrityCheck),
        deferBackup: Boolean(deferBackup),
        ...savedChatSizeDetails,
    });

    // Neconyan: set when the payload represents the same loaded chat apart from the rotating
    // integrity slug and the discarded outer header envelope. The save then keeps the exact bytes
    // already on disk, so the recovery snapshot and regular backup mirror the authoritative file.
    let unchangedChatData = null;
    let unchangedIntegrity;
    let backupDecision = null;
    let replacedChatBackup = null;
    let preserveFileIdentity = false;
    let replaceFileOnly = false;
    let expectedFileIdentity;
    let expectedFileHash;
    let currentSnapshot = null;
    let currentChatData = null;
    let existingFile = false;

    if (expectedSnapshot) assertNativeChatPath(filePath);
    try {
        if (!nativePrepared) recoverFileWriteSync(filePath);
        existingFile = fs.existsSync(filePath);
        if (createOnly && existingFile) throw Object.assign(new Error('The managed create destination already exists.'), { code: 'ESTALE' });
        if (existingFile) {
            // A managed write hands over the snapshot it has just read and checked as its source under this lock.
            currentSnapshot = lockedSnapshot ?? readChatFileSnapshot(filePath, { strict: Boolean(expectedSnapshot), maxBytes: nativePrepared ? 64 * 1024 * 1024 : Number.MAX_SAFE_INTEGER, keepData: patched ? 'bytes' : true });
        }
    } catch (error) {
        if (error?.code === 'ESTALE') {
            throw new IntegrityMismatchError(`Chat changed while it was being checked: "${filePath}".`, { cause: error });
        }
        if (!skipIntegrityCheck) {
            throw new DestructiveChatSaveError('unreadable', `Refused a chat save for "${cardName}": the existing chat file could not be read, so it cannot be backed up before being replaced.`);
        }
        existingFile = fs.existsSync(filePath);
    }

    // Native mutations never use the legacy append-retry exemption to accept a changed source.
    // Check before backups or recovery snapshots can replace evidence of that source.
    if (expectedSnapshot && (!currentSnapshot || currentSnapshot.hash !== expectedSnapshot.hash
        || currentSnapshot.pathStats.dev !== expectedSnapshot.pathStats.dev
        || currentSnapshot.pathStats.ino !== expectedSnapshot.pathStats.ino
        || currentSnapshot.pathStats.birthtimeNs !== expectedSnapshot.pathStats.birthtimeNs)) {
        throw Object.assign(new IntegrityMismatchError('Native chat source changed during mutation.'), { code: 'ESTALE' });
    }
    if (!lockedSnapshot) validateNativeSource?.();

    if (existingFile) {
        if (currentSnapshot) {
            const activeFileStats = currentSnapshot.pathStats;
            const descriptorMatchesPath = currentSnapshot.descriptorStats.dev === activeFileStats.dev
                && currentSnapshot.descriptorStats.ino === activeFileStats.ino;
            preserveFileIdentity = activeFileStats.isFile() && activeFileStats.nlink === 1n && descriptorMatchesPath;
            replaceFileOnly = !preserveFileIdentity;
            // A native source is the file with this creation time too, as its snapshot was compared.
            expectedFileIdentity = { dev: activeFileStats.dev, ino: activeFileStats.ino, ...(expectedSnapshot ? { birthtimeNs: activeFileStats.birthtimeNs } : {}) };
            expectedFileHash = currentSnapshot.hash;
        } else {
            const activeFileStats = fs.lstatSync(filePath, { bigint: true });
            replaceFileOnly = true;
            expectedFileIdentity = { dev: activeFileStats.dev, ino: activeFileStats.ino };
        }

        // An existing chat that cannot be read can be neither checked nor backed up, so never overwrite it blind.
        if (!currentSnapshot && !skipIntegrityCheck) {
            throw new DestructiveChatSaveError('unreadable', `Refused a chat save for "${cardName}": the existing chat file could not be read, so it cannot be backed up before being replaced.`);
        }

        currentChatData = currentSnapshot?.data ?? null;
        const existingIntegrity = currentChatData === null ? '' : getSerializedChatIntegrity(currentChatData);
        // Count the saved rows once: the destructive check and the backup decision below both need it.
        // A patch was built on exactly these bytes (their hash was checked), whose rows were counted when it was.
        const existingChatLines = currentChatData ? patched ? nativePrepared.patch.baseCount + 1 : countSerializedChatLines(currentChatData) : 0;
        const destructiveReason = currentChatData
            ? patched ? getDestructiveChatSaveReasonForCounts(savedRowCount, existingChatLines) : getDestructiveChatSaveReason(savedChatData, currentChatData, existingChatLines) : '';

        // Neconyan: classify a history-destroying save before the integrity check, so the client is
        // told what is actually wrong with it. A client that lost its slug and a client sending an
        // unloaded chat both fail the slug comparison, but only the second is destructive, and
        // reporting it as a slug mismatch sends the client into a reload loop it cannot resolve:
        // reloading never repopulates the chat it failed to send.
        // Reject before the pre-write ring runs, so a rejected save cannot evict the last good state.
        // Deliberate message deletion sets allowShrink, which is not the same confirmation as an integrity overwrite.
        if (destructiveReason && !skipIntegrityCheck && !allowShrink) {
            throw new DestructiveChatSaveError(destructiveReason, `Refused a destructive chat save for "${cardName}" (${destructiveReason}): incoming payload has ${savedRowCount} JSONL rows, existing file has ${existingChatLines} rows.`);
        }

        // Neconyan: the slug rotates on every save and only reaches the client in the response
        // body, so a dropped response leaves a remote client holding the previous slug forever.
        // Accept that retry when it merely appends to what is on disk, because a superset save
        // cannot lose history; a genuinely divergent save still fails the check.
        // A patch is never taken for a stale append: it is built on exactly the bytes that are there.
        if (doIntegrityCheck && existingIntegrity && existingIntegrity !== chatIntegritySlug
            && (patched || !isChatSaveExtension(getJsonlData(), currentChatData, { ignoreDerivedMetadata: !persistDerivedMetadata }))) {
            throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The expected integrity slug was "${chatIntegritySlug}".`);
        }

        if (currentChatData) {
            // Neconyan: compare parsed records because loading canonicalizes legacy JSONL formatting.
            // Replacing equivalent content through atomic temp-and-rename would swap the file identity
            // for no gain. Legacy chats remain slugless until their first genuine content change.
            backupDecision = getDeferredPreWriteBackupDecision({
                filePath,
                deferBackup,
                deferSequenceId,
            });

            const unchanged = nativePrepared ? !nativePrepared.changed : expectedSnapshot
                ? chatJsonlEqualsRecords(currentChatData, chatData)
                : isSameChatSaveContent(getJsonlData(), currentChatData, { ignoreDerivedMetadata: !persistDerivedMetadata });
            if (unchanged) {
                unchangedChatData = currentChatData;
                unchangedIntegrity = existingIntegrity;
            } else {
                if (skipIntegrityCheck) {
                    // A forced save keeps its own copy of what it replaces; a second one of the same text adds nothing.
                    backupChat(backupDirectory, cardName, currentChatData, CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX, handle, { required: true });
                } else if (backupDecision.shouldCreateBackup && !backupDecision.beginSequence && nativePrepared?.replaces?.addsOnly) {
                    // A deferred run still needs its baseline: the saves that follow it rely on that one copy.
                    logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: cardName, reason: 'adds-only' });
                } else if (backupDecision.shouldCreateBackup && nativePrepared) {
                    replacedChatBackup = keepReplacedChat(filePath, chatInstanceId, backupDirectory, cardName, currentChatData, handle);
                } else if (backupDecision.shouldCreateBackup) {
                    backupChatPreWrite(backupDirectory, cardName, currentChatData, handle);
                } else {
                    logBackupEvent('chat-backup-skipped', {
                        type: 'pre-write',
                        handle,
                        chat: cardName,
                        reason: backupDecision.closeSequence ? 'deferred-closed' : 'deferred-intermediate',
                    });
                }

                if (destructiveReason) {
                    console.warn(`Forced destructive chat save for "${cardName}" (${destructiveReason}): incoming payload has ${savedRowCount} JSONL rows, existing file has ${existingChatLines} rows.`);
                }
            }
        }
    }

    // The previous text has served its checks and backups; only an unchanged save goes on to persist it.
    // Dropping it here keeps it from sitting beside the backup, snapshot and write work below.
    if (unchangedChatData === null) {
        currentChatData = null;
        if (currentSnapshot) currentSnapshot.data = null;
    }

    // Neconyan: the regular backup still runs for an unchanged save. An agent run defers every
    // backup and closes with one non-deferred save, which can land unchanged; skipping it there would
    // leave the whole run without a backup. findDuplicateOfLatestBackup collapses the steady state.
    const persistedChatData = unchangedChatData ?? (Buffer.isBuffer(payloadBytes) ? payloadBytes : getJsonlData());
    let hasRecoverySnapshot = false;

    if (isBackupEnabled && recoveryTarget) {
        // Neconyan: exact snapshots are immediate and are not subject to history backup throttling.
        // Destructive payloads are rejected above, so this cannot mirror a chat-destroying write.
        try {
            // The lines a patch took from the saved file were checked when they were first written; only the new ones are read again.
            const snapshot = patched
                ? writeLatestChatSnapshot(recoveryTarget, persistedChatData, { trustedLines: nativePrepared.patch.trustedLines })
                : writeLatestChatSnapshot(recoveryTarget, persistedChatData);
            hasRecoverySnapshot = snapshot.stored === true;
        } catch (error) {
            // Recovery storage is supplementary and must not prevent the authoritative chat write.
            console.warn('Failed to write the exact chat recovery snapshot; continuing with the active chat save.', error);
        }
    }
    // A managed source check below reads and hashes the file against the same source, so it covers this one.
    if (unchangedChatData !== null && currentSnapshot && !validateNativeSource) {
        try {
            assertChatFileSnapshotCurrent(filePath, currentSnapshot, nativePrepared ? { strict: true, maxBytes: 64 * 1024 * 1024 } : undefined);
        } catch (error) {
            if (!nativePrepared && hasRecoverySnapshot && recoveryTarget) {
                repairRejectedChatRecoverySnapshot(recoveryTarget, persistedChatData);
            }
            throw new IntegrityMismatchError(`Chat changed after it was checked: "${filePath}".`, { cause: error });
        }
    }
    // Backup I/O must not silently invalidate the recorded source or journal handoff. An in-place write first hashes
    // the very file it has opened against expectedFileHash, at this identity, so the identity is all it needs here.
    validateNativeSource?.({ identityOnly: unchangedChatData === null && preserveFileIdentity
        && typeof expectedFileHash === 'string' && expectedFileIdentity?.birthtimeNs !== undefined });
    if (unchangedChatData === null) {
        try {
            tryWriteFileSync(filePath, persistedChatData, 'utf8', {
                preserveFileIdentity,
                expectedFileIdentity,
                expectedFileHash,
                expectedFileAbsent: !existingFile,
                invalidateBeforeWrite: preserveFileIdentity && (hasRecoverySnapshot || Boolean(nativePrepared)),
                replaceFileOnly,
                durable: !existingFile,
                preserveOnCreateError: Boolean(nativePrepared) && !existingFile,
                preserveOnWriteError: Boolean(nativePrepared) && preserveFileIdentity,
                maxFileBytes: nativePrepared ? 64 * 1024 * 1024 : Number.MAX_SAFE_INTEGER,
            });
        } catch (error) {
            let failure = error;
            if (['EMLINK', 'ESTALE'].includes(error?.code)) {
                if (!nativePrepared && hasRecoverySnapshot && recoveryTarget) {
                    repairRejectedChatRecoverySnapshot(recoveryTarget, persistedChatData);
                }
                failure = new IntegrityMismatchError(`Chat changed after it was checked: "${filePath}".`, { cause: error });
            }
            if (expectedSnapshot) Object.assign(failure, { chatWriteUncertain: true, integrity: nextIntegrity });
            throw failure;
        }
        logBackupEvent('chat-save-written', {
            handle,
            chat: cardName,
            mode: preserveFileIdentity ? 'in-place' : replaceFileOnly ? 'replace' : 'atomic',
            ...savedChatSizeDetails,
        });
    } else {
        logBackupEvent('chat-save-skipped', { handle, chat: cardName, reason: 'unchanged', force: Boolean(skipIntegrityCheck), ...savedChatSizeDetails });
    }
    // A no-op cannot open a sequence: it has not captured a pre-write snapshot yet.
    if (backupDecision && (!backupDecision.beginSequence || unchangedChatData === null)) {
        commitDeferredPreWriteBackupDecision(backupDecision, deferSequenceId);
    }
    const noteMissingBackup = () => {
        if (nativePrepared && unchangedChatData === null) {
            rememberMissingRegularBackup(filePath, chatInstanceId, nativePrepared.replaces?.gains === false);
        }
    };
    if (!deferBackup) {
        if (!nativePrepared) {
            getBackupFunction(handle)(backupDirectory, cardName, persistedChatData, CHAT_BACKUPS_PREFIX, handle);
        } else if (existingFile && !skipIntegrityCheck && !hasDeferredSequenceId(deferSequenceId) && hasRecentRegularBackup(filePath, chatInstanceId)) {
            // Protected completion cannot leave its requested backup on a process-local timer, so each save decides
            // by the last copy itself. The chat and its recovery snapshot hold this text, and a later save that
            // replaces any of it first finds or writes a copy.
            logBackupEvent('chat-backup-skipped', { type: 'regular', handle, chat: cardName, reason: 'recent', ...savedChatSizeDetails });
            noteMissingBackup();
        } else {
            const backupFile = backupChat(backupDirectory, cardName, persistedChatData, CHAT_BACKUPS_PREFIX, handle,
                { keep: replacedChatBackup ? [replacedChatBackup] : [] });
            if (backupFile) rememberRegularBackup(filePath, chatInstanceId, backupFile);
            else noteMissingBackup();
        }
    } else {
        logBackupEvent('chat-backup-skipped', { type: 'regular', handle, chat: cardName, reason: 'deferred', ...savedChatSizeDetails });
        noteMissingBackup();
    }
    return { integrity: unchangedIntegrity ?? nextIntegrity,
        // A managed write returns the prepared records: publication has just proved the bytes it
        // persisted (or kept) parse to exactly these, so parsing them again would only copy the chat.
        // A patched one has no whole set of records and its callers only need the file it wrote.
        ...(patched ? {} : nativePrepared ? { records: nativePrepared.records }
            : expectedSnapshot ? { records: parseChatJsonl(persistedChatData).records } : {}) };
}

router.post('/save', validateAvatarUrlMiddleware, (request, response) => sendProtectedChatSave(request, response, false));

// A save that sends only the messages that changed since the version the page last saw or loaded. See prepareBrowserChatPatch.
router.post('/patch', validateAvatarUrlMiddleware, (request, response) => sendProtectedChatSave(request, response, false, true));

router.post('/get', validateAvatarUrlMiddleware, (request, response) => sendProtectedChatLoad(request, response, false));

/**
 * Protected chats are deleted or renamed only through a recorded lifecycle transaction.
 * Returns null when the chat has never been enrolled, so the caller keeps the untracked legacy path.
 */
function protectedChatLifecycle(request, { group, chat, destination = null, chatIdHash = null, move = null }) {
    const base = { owner: request.user.profile.handle, directories: request.user.directories };
    if (request.get('X-Neconyan-Account') && request.get('X-Neconyan-Account') !== base.owner) {
        throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The selected account changed. Reload before continuing.');
    }
    const block = request.body?.roleplay;
    if (block !== undefined && (!isPlainObject(block) || Object.keys(block).some(key => !['account', 'operationKey'].includes(key))
        || (block.operationKey !== undefined && (typeof block.operationKey !== 'string' || !block.operationKey || block.operationKey.length > 200
            || block.operationKey.startsWith('job:')))
        || (block.account !== undefined && (!isPlainObject(block.account) || typeof block.account.accountId !== 'string'
            || !ROLEPLAY_UUID.test(block.account.accountId) || !Number.isSafeInteger(block.account.dataEpoch) || block.account.dataEpoch < 1)))) {
        throw roleplayError('ROLEPLAY_INVALID', 'Invalid chat lifecycle authority.', 400);
    }
    const locator = normaliseRoleplayLocator(group ? { group: true, chat } : { group: false, chat, avatar: request.body.avatar_url });
    const target = destination === null ? null : { ...locator, chat: destination };
    // Callers without a key get a one-shot key whose receipts are dropped once closed; the browser sends a stable key so retries replay.
    const oneShot = block?.operationKey === undefined;
    const operationKey = block?.operationKey ?? crypto.randomUUID();
    return withRoleplayAccount(base, block?.account ?? null, (lease, currentAccount) => {
        confirmRoleplayAccount(lease);
        const { state } = roleplayLease(lease);
        const receipt = state.submissions[roleplayHash([state.accountId, 'lifecycle', operationKey])];
        if (!receipt && !state.paths[roleplayPathKey(state, 'chat', locator)]) return null;
        if (!receipt && target && (state.paths[roleplayPathKey(state, 'chat', target)]?.instanceId
            || fs.existsSync(roleplayChatPath(base, target)) || chatMemoryExists(base.directories, target))) {
            // Refuse a taken name before the identity stamp below changes the source chat.
            throw roleplayError('ROLEPLAY_TARGET_EXISTS', 'A chat with that name already exists.');
        }
        if (!receipt && target) checkStoryStudioMove(base.directories, locator, target);
        if (!receipt) backupUncopiedChat(base, locator);
        if (!receipt && target && Number.isSafeInteger(chatIdHash) && roleplayTrackedInstance(lease, 'chat', locator)) {
            // Legacy renames stamp a stable chat identity first; protected chats record that as its own storage write.
            const saved = readRoleplayChatLocked(lease, locator);
            if (saved.changed) saveRoleplayAccount(lease);
            const metadata = saved.records[0]?.chat_metadata ?? {};
            const mainChat = typeof metadata.main_chat === 'string' && metadata.main_chat.trim().length > 0;
            if (!Number.isSafeInteger(metadata.chat_id_hash) && !mainChat) {
                const records = structuredClone(saved.records);
                records[0].chat_metadata = { ...records[0].chat_metadata, chat_id_hash: chatIdHash };
                commitSingleChatWriteLocked(lease, {
                    operationKey: `${operationKey}:identity`, sourceKind: 'storage', mode: 'update',
                    source: { kind: 'storage', ...currentAccount, instanceId: saved.instanceId, revision: saved.revision,
                        rawHash: saved.rawHash, locator, dependencies: [] },
                    records, force: false, allowShrink: false, backup: { deferBackup: true },
                }, roleplayNativeHost);
                if (oneShot) forgetRoleplayReceiptLocked(lease, 'chat-write', `${operationKey}:identity`);
            }
        }
        // A repeated request deletes nothing, so its copy is not a move.
        const item = receipt ? null : move?.item;
        if (item) beginChatDeleteLocked(lease, item);
        const result = commitRoleplayLifecycleLocked(lease, {
            operationKey,
            action: target ? 'chat-rename' : 'chat-delete',
            intent: { locator, destination: target },
            steps: [target ? { op: 'move', kind: 'chat', locator, destination: target } : { op: 'delete', kind: 'chat', locator }],
            auxiliary: target
                ? [{ task: 'chat-memory-rename', from: locator, to: target }]
                : [{ task: item ? 'studio-remove' : 'chat-memory-remove', locator }, { task: 'chat-recovery-clear', locator }],
        }, { ...roleplayNativeHost, recoveryTarget: value => createChatRecoveryTarget(request, value.group, value.chat + '.jsonl') });
        if (oneShot) forgetRoleplayReceiptLocked(lease, 'lifecycle', operationKey);
        if (item) move.receipt = finishChatDeleteLocked(lease, item);
        const litterbox = move && (move.receipt ?? receiptOfOperation(base.directories, block?.operationKey));
        return { ok: true, roleplay: { account: currentAccount, operationKey, result }, ...(litterbox ? { litterbox } : {}) };
    });
}

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body || !request.body.original_file || !request.body.renamed_file) {
            return response.sendStatus(400);
        }
        try {
            const original = path.parse(sanitize(String(request.body.original_file))).name;
            const renamed = path.parse(sanitize(String(request.body.renamed_file))).name;
            const handled = protectedChatLifecycle(request, { group: Boolean(request.body.is_group), chat: original,
                destination: renamed, chatIdHash: request.body.chat_id_hash });
            if (handled) {
                return response.set('Cache-Control', 'no-store').send({ ...handled, sanitizedFileName: renamed });
            }
        } catch (error) { return sendRoleplayError(response, error); }

        const pathToFolder = request.body.is_group
            ? request.user.directories.groupChats
            : path.join(request.user.directories.chats, String(request.body.avatar_url).replace('.png', ''));
        if (!request.body.is_group && !isPathUnderParent(request.user.directories.chats, pathToFolder)) {
            return response.sendStatus(400);
        }
        const originalFileName = sanitize(request.body.original_file);
        const renamedFileName = sanitize(request.body.renamed_file);
        const pathToOriginalFile = path.join(pathToFolder, originalFileName);
        const pathToRenamedFile = path.join(pathToFolder, renamedFileName);
        const sanitizedFileName = path.parse(pathToRenamedFile).name;
        console.debug('Old chat name', pathToOriginalFile);
        console.debug('New chat name', pathToRenamedFile);

        const untracked = { owner: request.user.profile.handle, directories: request.user.directories };
        const outcome = withUntrackedRoleplayFiles(untracked, [pathToOriginalFile, pathToRenamedFile], () => withChatFileLocks([pathToOriginalFile, pathToRenamedFile], () => {
            if (!fs.existsSync(pathToOriginalFile) || fs.existsSync(pathToRenamedFile)) {
                console.error('Either Source or Destination files are not available');
                return { status: 400, body: { error: true } };
            }

            const memorySource = { chat: path.parse(originalFileName).name, avatar: request.body.avatar_url, group: Boolean(request.body.is_group) };
            const memoryDestination = { ...memorySource, chat: sanitizedFileName };
            checkStoryStudioMove(request.user.directories, memorySource, memoryDestination);
            backupUncopiedChat(untracked, normaliseRoleplayLocator(memorySource));
            const sourceRecoveryTarget = createChatRecoveryTarget(request, request.body.is_group, originalFileName);
            const destinationRecoveryTarget = createChatRecoveryTarget(request, request.body.is_group, renamedFileName);
            const requestedChatIdHash = request.body.chat_id_hash;
            if (Number.isSafeInteger(requestedChatIdHash)) {
                const sourceChat = readChatJsonlStrict(pathToOriginalFile);
                const storedChatIdHash = sourceChat.records?.[0]?.chat_metadata?.chat_id_hash;
                const storedMainChat = sourceChat.records?.[0]?.chat_metadata?.main_chat;
                const hasStableMainChat = typeof storedMainChat === 'string' && storedMainChat.trim().length > 0;
                if (sourceChat.status === 'ok' && !Number.isSafeInteger(storedChatIdHash) && !hasStableMainChat) {
                    sourceChat.records[0] = {
                        ...sourceChat.records[0],
                        chat_metadata: {
                            ...(sourceChat.records[0].chat_metadata || {}),
                            chat_id_hash: requestedChatIdHash,
                        },
                    };
                    trySaveChatLocked(
                        sourceChat.records,
                        pathToOriginalFile,
                        false,
                        request.user.profile.handle,
                        path.parse(originalFileName).name,
                        request.user.directories.backups,
                        { deferBackup: true, recoveryTarget: sourceRecoveryTarget, persistDerivedMetadata: true },
                    );
                }
            }
            if (isBackupEnabled) {
                runChatRecoveryBestEffort(
                    () => seedLatestChatSnapshot(sourceRecoveryTarget),
                    'Failed to prepare chat recovery state; continuing with chat rename.',
                );
            }

            // Neconyan: atomic renames prevent interrupted chat renames from leaving cloned files behind.
            let memoryMoved = false;
            let renameResult;
            try {
                memoryMoved = renameChatMemory(request.user.directories, memorySource, memoryDestination);
                renameResult = renameChatFile(pathToOriginalFile, pathToRenamedFile);
            } catch (error) {
                if (memoryMoved) renameChatMemory(request.user.directories, memoryDestination, memorySource);
                throw error;
            }
            moveStoryStudioSidecar(request.user.directories, memorySource, memoryDestination);
            clearDeferredPreWriteBackupSequence(pathToOriginalFile);
            if (isBackupEnabled) {
                const rekeyResult = runChatRecoveryBestEffort(
                    () => rekeyChatRecoveryState(sourceRecoveryTarget, destinationRecoveryTarget),
                    'Failed to move chat recovery state; continuing with renamed chat.',
                );
                if (!rekeyResult.ok) {
                    runChatRecoveryBestEffort(
                        () => clearChatRecoveryState(sourceRecoveryTarget),
                        'Failed to clear source chat recovery state after rename.',
                    );
                    runChatRecoveryBestEffort(
                        () => clearChatRecoveryState(destinationRecoveryTarget),
                        'Failed to clear destination chat recovery state after rename.',
                    );
                }
            }
            console.info(`Successfully renamed chat file (${renameResult.method}).`);
            return { status: 200, body: { ok: true, sanitizedFileName } };
        }));
        return response.status(outcome.status).send(outcome.body);
    } catch (error) {
        if (error.roleplayWritePending || error.code?.startsWith('ROLEPLAY_')) return sendRoleplayError(response, error);
        console.error('Error renaming chat file:', error);
        return response.status(500).send({ error: true });
    }
});

/** Deletes one chat, or moves it to the Litterbox. `memoryChat` is the name its memory is filed under. */
function deleteChatFile(request, response, { chatFilePath, locator, memoryChat }, move) {
    const base = { owner: request.user.profile.handle, directories: request.user.directories };
    try {
        const handled = protectedChatLifecycle(request, { group: locator.group, chat: locator.chat, move });
        if (handled) {
            return response.set('Cache-Control', 'no-store').send(handled);
        }
    } catch (error) { return sendLitterboxError(response, error) ?? sendRoleplayError(response, error); }
    return withUntrackedRoleplayFiles(base, [chatFilePath], () => {
        const inLock = operation => withExistingRoleplayAccount(base, lease => operation(lease, move.item));
        backupUncopiedChat(base, locator);
        if (move.item) inLock(beginChatDeleteLocked);
        const recoveryTarget = createChatRecoveryTarget(request, locator.group, path.basename(chatFilePath));
        if (isBackupEnabled) {
            runChatRecoveryBestEffort(
                () => markChatDeleted(recoveryTarget),
                'Failed to mark chat recovery state for deletion; continuing with chat deletion.',
            );
        }

        //Return success if the file was deleted.
        let chatFileDeleted = false;
        try {
            chatFileDeleted = tryDeleteFile(chatFilePath);
        } finally {
            // Neconyan: a chat that survived the delete must not keep a tombstone blocking its recovery.
            if (isBackupEnabled && !chatFileDeleted) {
                runChatRecoveryBestEffort(
                    () => seedLatestChatSnapshot(recoveryTarget),
                    'Failed to clear the chat recovery tombstone after a failed deletion.',
                );
            }
        }

        if (!chatFileDeleted) {
            console.error('The chat file was not deleted.');
            return response.sendStatus(400);
        }
        // The Litterbox holds the memory files, and what the chat shared with others stays until the item goes for good.
        if (!move.item) removeChatMemory(base.directories, { ...locator, chat: memoryChat });
        deleteStoryStudioSidecar(base.directories, locator);
        clearDeferredPreWriteBackupSequence(chatFilePath);
        runChatRecoveryBestEffort(
            () => clearChatRecoveryState(recoveryTarget),
            'Failed to clear chat recovery state after deletion.',
        );
        if (move.item) move.receipt = inLock(finishChatDeleteLocked);
        return response.send({ ok: true, ...(move.receipt ? { litterbox: move.receipt } : {}) });
    });
}

async function deleteOrMoveChat(request, response, target) {
    const base = { owner: request.user.profile.handle, directories: request.user.directories };
    try {
        return await withMove(base, LITTERBOX_KIND_HOOKS, { host: roleplayNativeHost }, async () => {
            if (disposalOf(request) !== 'litterbox' || !fs.existsSync(target.chatFilePath)) return null;
            return captureChat({
                base, locator: target.locator, batch: request.body.batch, operationKey: operationKeyOf(request),
                groupId: typeof request.body.group_id === 'string' && request.body.group_id ? request.body.group_id : null,
            });
        }, move => deleteChatFile(request, response, target, move));
    } catch (error) {
        if (response.headersSent) throw error;
        if (sendLitterboxError(response, error)) return;
        if (error.roleplayWritePending || error.code?.startsWith('ROLEPLAY_')) return sendRoleplayError(response, error);
        console.error(error);
        return response.sendStatus(500);
    }
}

router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    if (!path.extname(String(request.body.chatfile))) {
        request.body.chatfile += '.jsonl';
    }

    const dirName = String(request.body.avatar_url).replace('.png', '');
    const chatFileName = sanitize(String(request.body.chatfile));
    const chatFilePath = path.join(request.user.directories.chats, dirName, chatFileName);
    if (!isPathUnderParent(request.user.directories.chats, chatFilePath)) {
        return response.sendStatus(400);
    }
    const chat = path.parse(chatFileName).name;
    return deleteOrMoveChat(request, response, { chatFilePath, locator: { group: false, chat, avatar: request.body.avatar_url }, memoryChat: chat });
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    if (typeof request.body?.file !== 'string' || !request.body.file || (!request.body.avatar_url && request.body.is_group === false)) {
        return response.sendStatus(400);
    }
    const pathToFolder = request.body.is_group
        ? request.user.directories.groupChats
        : path.join(request.user.directories.chats, String(request.body.avatar_url).replace('.png', ''));
    const chatFileName = sanitize(request.body.file);
    if (!chatFileName) {
        return response.sendStatus(400);
    }
    const filename = path.join(pathToFolder, chatFileName);
    if (!isPathUnderParent(request.body.is_group ? request.user.directories.groupChats : request.user.directories.chats, filename)) {
        return response.sendStatus(400);
    }
    let exportfilename = request.body.exportfilename;
    if (!fs.existsSync(filename)) {
        const errorMessage = {
            message: formatLocaleSlots(uiText('Could not find JSONL file to export. Source chat file: ${0}.'), chatFileName),
        };
        console.error(errorMessage.message, filename);
        return response.status(404).json(errorMessage);
    }
    try {
        // Short path for JSONL files
        if (request.body.format === 'jsonl') {
            try {
                const rawFile = fs.readFileSync(filename, 'utf8');
                const successMessage = {
                    message: formatLocaleSlots(uiText('Chat saved to ${0}'), exportfilename),
                    result: rawFile,
                };

                console.info(`Chat exported as ${exportfilename}`);
                return response.status(200).json(successMessage);
            } catch (err) {
                console.error(err);
                const errorMessage = {
                    message: formatLocaleSlots(uiText('Could not read JSONL file to export. Source chat file: ${0}.'), chatFileName),
                };
                console.error(errorMessage.message);
                return response.status(500).json(errorMessage);
            }
        }

        const readStream = fs.createReadStream(filename);
        const rl = readline.createInterface({
            input: readStream,
        });
        let buffer = '';
        try {
            // The stream is consumed through an awaited promise: a damaged line or a
            // failing read must reach this handler as a rejection, not as an exception
            // inside a 'line' callback, which would escape the router and end the process.
            await new Promise((resolve, reject) => {
                rl.on('line', (line) => {
                    if (!line.trim()) return;
                    try {
                        const data = JSON.parse(line);
                        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid chat entry');
                        // Skip non-printable/prompt-hidden messages.
                        if (data.is_system) return;
                        if (data.mes) {
                            const name = data.name;
                            const text = data?.extra?.display_text || data.mes;
                            if (typeof text !== 'string') throw new Error('Invalid chat message');
                            buffer += `${name}: ${text.replace(/\r?\n/g, '\n')}\n\n`;
                        }
                    } catch {
                        reject(new Error(uiText('The chat file contains a damaged line and cannot be exported.')));
                    }
                });
                rl.on('error', reject);
                rl.on('close', resolve);
                readStream.on('error', reject);
            });
            const successMessage = {
                message: formatLocaleSlots(uiText('Chat saved to ${0}'), exportfilename),
                result: buffer,
            };
            console.info(`Chat exported as ${exportfilename}`);
            return response.status(200).json(successMessage);
        } catch (error) {
            console.error('chat export failed.', error);
            return response.status(400).json({ message: error.message || uiText('Could not export the chat file.') });
        } finally {
            rl.close();
            readStream.destroy();
        }
    } catch (err) {
        console.error('chat export failed.', err);
        return response.sendStatus(400);
    }
});

function importProtectedChat(request, response, group) {
    const uploaded = request.file && path.join(request.file.destination, request.file.filename);
    try {
        if (!uploaded) throw roleplayError('ROLEPLAY_INVALID', 'Choose one chat file to import.', 400);
        let block;
        try { block = JSON.parse(request.body?.roleplay ?? 'null'); } catch { throw roleplayError('ROLEPLAY_INVALID', 'Invalid chat import authority.', 400); }
        if (!isPlainObject(block) || typeof block.operationKey !== 'string' || !block.operationKey
            || block.operationKey.length > 256 || !isPlainObject(block.account)
            || typeof block.account.accountId !== 'string' || !ROLEPLAY_UUID.test(block.account.accountId)
            || !Number.isSafeInteger(block.account.dataEpoch) || block.account.dataEpoch < 1) {
            throw roleplayError('ROLEPLAY_REQUIRED', 'Reload before importing; account and import key are required.', 400);
        }
        const owner = request.user.profile.handle;
        if (request.get('X-Neconyan-Account') !== owner) throw roleplayError('ROLEPLAY_ACCOUNT_CHANGED', 'The selected account changed.');
        const source = group ? block.source : undefined;
        const target = group
            ? { group: true, groupId: String(request.body.group_id), source }
            : { group: false, avatar: String(request.body.avatar_url) };
        const result = commitSingleChatImport({ owner, directories: request.user.directories, ...block.account }, {
            operationKey: block.operationKey, bytes: fs.readFileSync(uploaded), originalName: request.file.originalname,
            format: request.body.file_type, userName: request.body.user_name, characterName: request.body.character_name,
            target, importAsNewInstance: block.importAsNewInstance,
        }, roleplayNativeHost, convertImportedChatFile);
        return response.set('Cache-Control', 'no-store').send({ res: true, fileNames: result.names, roleplay: result });
    } catch (error) {
        if (error.roleplayImportUnaccepted === true) response.set('X-Neconyan-Import-Unaccepted', '1');
        return sendRoleplayError(response, error);
    } finally {
        if (uploaded) try { fs.unlinkSync(uploaded); } catch { /* A failed temporary-file cleanup cannot change the receipt. */ }
    }
}

router.post('/group/import', (request, response) => importProtectedChat(request, response, true));
// The protected importer validates the target and owns upload cleanup, including refused requests.
router.post('/import', (request, response) => importProtectedChat(request, response, false));

router.post('/group/get', (request, response) => sendProtectedChatLoad(request, response, true));

router.post('/group/info', async (request, response) => {
    try {
        const { base, locator } = roleplayRequest(request, true);
        try {
            const loaded = loadProtectedChat(request, true);
            setRoleplayResponseEvidence(response, loaded.evidence);
        } catch (error) {
            // Keep damaged chats listable, but never offer source authority for their contents.
            if (error.code !== 'ROLEPLAY_SOURCE_DAMAGED') throw error;
        }
        const chatInfo = await getListableGroupChatInfo(roleplayChatPath(base, locator), locator.chat, request.body.metadata === true);
        response.set('Cache-Control', 'no-store');
        return response.send(chatInfo);
    } catch (error) {
        return sendRoleplayError(response, error);
    }
});

router.post('/group/delete', async (request, response) => {
    if (!request.body || !request.body.id) {
        return response.sendStatus(400);
    }

    const id = String(request.body.id);
    const chatFileName = sanitize(`${id}.jsonl`);
    const chatFilePath = path.join(request.user.directories.groupChats, chatFileName);
    return deleteOrMoveChat(request, response, { chatFilePath, locator: { group: true, chat: path.parse(chatFileName).name, avatar: null }, memoryChat: id });
});

router.post('/group/save', (request, response) => sendProtectedChatSave(request, response, true));

router.post('/group/patch', (request, response) => sendProtectedChatSave(request, response, true, true));

router.post('/search', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { query, avatar_url, group_id } = request.body;

        /** @type {string[]} */
        let chatFiles = [];

        if (group_id) {
            // Find group's chat IDs first
            const groupDir = path.join(request.user.directories.groups);
            const groupFiles = fs.readdirSync(groupDir)
                .filter(file => path.extname(file) === '.json');

            let targetGroup;
            for (const groupFile of groupFiles) {
                try {
                    const groupData = JSON.parse(fs.readFileSync(path.join(groupDir, groupFile), 'utf8'));
                    if (groupData.id === group_id) {
                        targetGroup = groupData;
                        break;
                    }
                } catch (error) {
                    console.warn(groupFile, 'group file is corrupted:', error);
                }
            }

            if (!Array.isArray(targetGroup?.chats)) {
                return response.send([]);
            }

            // Find group chat files for given group ID
            const groupChatsDir = path.join(request.user.directories.groupChats);
            chatFiles = targetGroup.chats
                .filter(chatId => typeof chatId === 'string' && chatId)
                .map(chatId => path.join(groupChatsDir, `${sanitize(chatId)}.jsonl`))
                .filter(fileName => isPathUnderParent(groupChatsDir, fileName) && fs.existsSync(fileName));
        } else {
            // Regular character chat directory
            if (typeof avatar_url !== 'string' || !avatar_url) {
                return response.status(400).send({ error: 'A character or group is required.' });
            }
            const character_name = avatar_url.replace('.png', '');
            const directoryPath = path.join(request.user.directories.chats, character_name);

            if (/^\.*$/.test(character_name) || path.dirname(path.resolve(directoryPath)) !== path.resolve(request.user.directories.chats)) {
                return response.status(400).send({ error: 'Invalid character.' });
            }

            if (!fs.existsSync(directoryPath)) {
                return response.send([]);
            }

            chatFiles = fs.readdirSync(directoryPath)
                .filter(file => path.extname(file) === '.jsonl')
                .map(fileName => path.join(directoryPath, fileName));
        }

        /**
         * @type {SearchChatResult[]}
         * @typedef {object} SearchChatResult
         * @property {string} [file_name] - The name of the chat file
         * @property {string} [file_size] - The size of the chat file in a human-readable format
         * @property {number} [message_count] - The number of messages in the chat
         * @property {number} [token_estimate] - The approximate number of tokens in the chat
         * @property {number|string} [last_mes] - The timestamp of the last message
         * @property {string} [preview_message] - A preview of the last message
         */
        const results = [];

        /** @type {string[]} */
        const fragments = query ? foldSearchText(query).trim().split(/\s+/).filter(Boolean) : [];

        /** @type {ChatMatchFunction} */
        const hasTextMatch = (textArray) => {
            if (fragments.length === 0) {
                return true;
            }
            return fragments.every(fragment => textArray.some(text => foldSearchText(text ?? '').includes(fragment)));
        };

        for (const chatFile of chatFiles) {
            const matcher = query ? createChatSearchMatcher(fragments) : null;
            const chatInfo = await getChatInfo(chatFile, {}, false, matcher);
            const hasMatch = chatInfo.match || hasTextMatch([chatInfo.file_id ?? '']);

            // Skip corrupted or invalid chat files
            if (!chatInfo.file_name) {
                continue;
            }

            // Empty chats without a file name match are skipped when searching with a query
            if (query && chatInfo.chat_items === 0 && !hasMatch) {
                continue;
            }

            // If no search query or a match was found, include the chat in results
            if (!query || hasMatch) {
                results.push({
                    file_name: chatInfo.file_id,
                    file_size: chatInfo.file_size,
                    message_count: chatInfo.chat_items,
                    token_estimate: chatInfo.token_estimate,
                    last_mes: chatInfo.last_mes,
                    preview_message: getPreviewMessage(chatInfo.mes),
                });
            }
        }

        return response.send(results);
    } catch (error) {
        console.error('Chat search error:', error);
        return response.status(500).json({ error: 'Search failed' });
    }
});

router.post('/recent', async function (request, response) {
    try {
        /** @type {import('../../public/scripts/welcome-screen.js').PinnedChat[]} */
        const pinnedChats = Array.isArray(request.body.pinned) ? request.body.pinned : [];
        const allChatFiles = await collectRecentChatFiles(request.user.directories);

        const parsedMax = parseInt(request.body.max ?? Number.MAX_SAFE_INTEGER);
        const max = (Number.isFinite(parsedMax) ? parsedMax : Number.MAX_SAFE_INTEGER) + pinnedChats.length;
        const recentChats = selectRecentChatFiles(allChatFiles, { max, pinnedChats });
        const jsonFilesPromise = recentChats.map((file) => {
            const withMetadata = !!request.body.metadata;
            const previewMessageLimit = Math.max(0, Math.min(20, Number(request.body.previewMessages) || 0));
            return file.groupId
                ? getChatInfo(file.filePath, { group: file.groupId }, withMetadata, null, previewMessageLimit)
                : getChatInfo(file.filePath, { avatar: file.pngFile }, withMetadata, null, previewMessageLimit);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise)).filter(x => x.status === 'fulfilled').map(x => x.value);
        const validFiles = chatData.filter(i => i.file_name);

        return response.send(validFiles);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
