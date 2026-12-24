import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { clearChatRecoveryState, createCharacterChatTarget, createGroupChatTarget, parseChatJsonl, runChatRecoveryBestEffort } from '../chat-recovery.js';
import { withChatFileLocks } from '../chat-file-lock.js';
import { normalizeStoryStudioLocator, storyStudioSidecarPath } from '../endpoints/story-studio.js';
import { normaliseRoleplayLocator, ROLEPLAY_METADATA_KEY } from '../generation/roleplay-source.js';
import { chatMemoryExists, chatMemoryFiles, normalizeLocator, readSavedMemory, refileChatMemory, removeChatMemoryFiles } from '../mewmory/store.js';
import { commitSingleChatWriteLocked, forgetRoleplayReceiptLocked } from '../roleplay-lifecycle.js';
import { createRoleplayDirectory, roleplayAvatarOwner, roleplayError, roleplayLease, roleplayPathKey } from '../roleplay-store.js';
import { rebindRoleplayScratchpadsLocked } from '../scratchpad/store.js';
import { tryWriteFileSync } from '../util.js';
import { freeRestoreName } from './names.js';
import { assertOriginalsUnchangedLocked, fileMatches, itemPathOf, originalPath, payloadIntact, payloadPath, saveRestorePlanLocked, sourceChanged } from './store.js';

const EXTENSION = '.jsonl';
const MEMORY_ROLES = { 'memory-archive': 'archive', 'memory-guard': 'guard' };
/** Refusals about the contents of one file. It can still go back as the plain file it was. */
export const CONTENT_REFUSALS = new Set(['ROLEPLAY_INVALID', 'ROLEPLAY_SOURCE_DAMAGED', 'ROLEPLAY_STORE_FULL', 'ROLEPLAY_MEMORY_CHANGED', 'ROLEPLAY_MEMORY_FULL']);

export const plainFile = filename => {
    const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
    return stat?.isFile() ? stat : null;
};
export const fileOf = (item, relative) => item.manifest.files.find(file => file.path === relative);
export const filesOf = (item, ...roles) => item.manifest.files.filter(file => roles.includes(file.role));
const sameLocator = (left, right) => left.group === right.group && left.chat === right.chat && left.avatar === right.avatar && Boolean(left.standalone) === Boolean(right.standalone);

const isStrictChild = (parent, target) => path.dirname(path.resolve(target)) === path.resolve(parent);

/** The chat routes allow names that Mewmory refuses, such as one with a pipe in it, so Mewmory is not asked for the path. */
export function chatFile(directories, { group, chat, avatar }) {
    const folder = group ? path.join(directories.groupChats) : path.join(directories.chats, roleplayAvatarOwner(avatar));
    const filename = path.join(folder, chat + EXTENSION);
    if (!isStrictChild(folder, filename) || (!group && !isStrictChild(directories.chats, folder))) {
        throw roleplayError('LITTERBOX_INVALID', 'That is not the name of a saved chat.', 400);
    }
    return filename;
}

/** Null for a name Mewmory refuses or reads as another chat: nothing is saved there for this one. */
function memoryOf(directories, locator) {
    try { return normalizeLocator(locator).chat === locator.chat ? chatMemoryFiles(directories, locator) : null; } catch { return null; }
}
const hasMemory = (directories, locator) => Boolean(memoryOf(directories, locator)) && chatMemoryExists(directories, locator);

/** What the store knows about a chat. Its key is made from the store's own spelling, in which a group chat has no avatar. */
function slotOf(state, locator) {
    let known;
    try { known = normaliseRoleplayLocator(locator); } catch { return undefined; }
    return state.paths[roleplayPathKey(state, 'chat', known)];
}

function sidecarPath(directories, locator) {
    try { return storyStudioSidecarPath(directories, normalizeStoryStudioLocator(locator)); } catch { return null; }
}

/** The files that belong to these chats and are there now. Links are left alone, as a delete leaves what they point to. */
export function chatEntries(directories, state, locators) {
    const entries = new Map();
    const add = (filename, role, locator, extra = {}) => {
        const stat = filename && plainFile(filename);
        if (stat) entries.set(filename, { filename, role, extra: { locator, modified: stat.mtimeMs, ...extra } });
    };
    for (const { group = false, chat, avatar = null } of locators) {
        const locator = { group: Boolean(group), chat, avatar: group ? null : avatar };
        const instanceId = slotOf(state, locator)?.instanceId;
        const memory = memoryOf(directories, locator);
        add(chatFile(directories, locator), 'chat', locator, instanceId ? { instanceId } : {});
        add(memory?.archive, 'memory-archive', locator);
        add(memory?.guard, 'memory-guard', locator);
        add(sidecarPath(directories, locator), 'story-sidecar', locator);
    }
    return [...entries.values()];
}

/** The story ids are read from the copies, so they describe exactly what the item holds. */
export function savedStories(item) {
    const stories = [];
    for (const file of filesOf(item, 'memory-archive', 'memory-guard')) {
        let story = stories.find(entry => sameLocator(entry.locator, file.locator));
        if (!story) stories.push(story = { locator: file.locator, storyId: null, branchId: null, guardStoryId: null });
        const guard = file.role === 'memory-guard';
        const saved = readSavedMemory(payloadPath(item, file.path), guard);
        if (guard) story.guardStoryId = saved?.storyId ?? null;
        else Object.assign(story, { storyId: saved?.storyId ?? null, branchId: saved?.branchId ?? null });
    }
    return { stories };
}

/** The last look before a delete: a file that appeared since the copy is refused like one that changed. */
export function assertNothingMissedLocked(lease, item, entries) {
    const copied = new Set(item.manifest.files.map(file => file.path));
    if (entries.some(({ filename }) => !copied.has(itemPathOf(item.directories, filename)))) throw sourceChanged();
    assertOriginalsUnchangedLocked(lease, item);
}

/** Removes what a chat delete leaves behind, as long as it is still exactly what was copied. */
export function removeCopiedExtras(item) {
    for (const file of item.manifest.files) {
        if (file.role === 'card' || file.role === 'chat') continue;
        const live = originalPath(item, file.path);
        if (!fileMatches(live, file)) continue;
        if (MEMORY_ROLES[file.role]) withChatFileLocks([chatMemoryFiles(item.directories, file.locator).archive], () => fs.rmSync(live, { force: true }));
        else fs.rmSync(live, { force: true });
    }
}

export function writeNew(root, target, bytes) {
    createRoleplayDirectory(path.dirname(target), path.resolve(root));
    tryWriteFileSync(target, bytes, { mode: 0o600 }, { expectedFileAbsent: true, durable: true });
}

export function keepTime(filename, modified) {
    if (!Number.isFinite(modified)) return;
    try { fs.utimesSync(filename, new Date(), new Date(modified)); } catch (error) {
        console.warn('Litterbox: could not put back the time of a restored file.', error);
    }
}

/** A delete that was cut short can leave a note that the chat was deleted. */
function clearDeletedMark(directories, { group, chat, avatar }) {
    const shared = { backupDirectory: directories.backups, filename: chat + EXTENSION };
    runChatRecoveryBestEffort(() => clearChatRecoveryState(group
        ? createGroupChatTarget({ ...shared, groupChatsDirectory: directories.groupChats })
        : createCharacterChatTarget({ ...shared, chatsDirectory: directories.chats, owner: roleplayAvatarOwner(avatar) })),
    'Litterbox: could not clear the recovery state of a chat that was put back.');
}

/** Puts back, byte for byte, every copied file that is missing. For a delete that was cut short. */
export function putBackMissing(item) {
    for (const file of item.manifest.files) {
        const target = originalPath(item, file.path);
        if (fs.lstatSync(target, { throwIfNoEntry: false }) || !payloadIntact(item, file)) continue;
        writeNew(item.directories.root, target, fs.readFileSync(payloadPath(item, file.path)));
        keepTime(target, file.modified);
        if (file.role === 'chat') clearDeletedMark(item.directories, file.locator);
    }
}

function readRecords(bytes) {
    const parsed = parseChatJsonl(bytes);
    return parsed.status === 'ok' ? parsed.records : null;
}

/** The mark the account store writes into a chat belongs to the deleted copy, not to the restored one. */
function withoutMark(records) {
    const [first, ...rest] = records;
    if (!first?.chat_metadata || typeof first.chat_metadata !== 'object') return records;
    const metadata = { ...first.chat_metadata };
    delete metadata[ROLEPLAY_METADATA_KEY];
    delete metadata.integrity;
    return [{ ...first, chat_metadata: metadata }, ...rest];
}

const comparable = records => {
    const [first, ...rest] = withoutMark(records);
    return [{ ...first, chat_metadata: first?.chat_metadata ?? {} }, ...rest];
};

function sameChat(filename, bytes) {
    const live = fs.readFileSync(filename);
    if (live.equals(bytes)) return true;
    const [left, right] = [readRecords(live), readRecords(bytes)];
    return Boolean(left && right && isDeepStrictEqual(comparable(left), comparable(right)));
}

function freeChatName(directories, state, locator, reserved, accept = () => true) {
    return freeRestoreName(path.dirname(chatFile(directories, locator)), locator.chat, EXTENSION, chat => {
        const candidate = { ...locator, chat };
        return !reserved.has(chat.toLowerCase()) && !hasMemory(directories, candidate) && !slotOf(state, candidate)?.instanceId && accept(candidate);
    });
}

/** The names the chats of an item come back under, and the steps that put them back with what belongs to them. */
export function planChatSteps(lease, item) {
    const { state } = roleplayLease(lease);
    const { directories } = item;
    const reserved = new Set();
    const chats = filesOf(item, 'chat').map(file => {
        const live = chatFile(directories, file.locator);
        // A restore that was refused half-way may have put this chat back already.
        const adopted = Boolean(plainFile(live) && payloadIntact(item, file) && sameChat(live, fs.readFileSync(payloadPath(item, file.path))));
        const chat = adopted ? file.locator.chat : freeChatName(directories, state, file.locator, reserved);
        reserved.add(chat.toLowerCase());
        return { role: 'chat', files: [file.path], chat, ...(adopted ? { adopted } : {}) };
    });
    const memories = [];
    for (const file of filesOf(item, 'memory-archive', 'memory-guard')) {
        const step = memories.find(entry => sameLocator(fileOf(item, entry.files[0]).locator, file.locator));
        if (step) step.files.push(file.path);
        else memories.push({ role: 'memory', files: [file.path] });
    }
    // Every chat comes first: a branch copies its parent's memory when it is made, and that copy is replaced afterwards.
    return [...chats, ...memories, ...filesOf(item, 'story-sidecar').map(file => ({ role: 'story-sidecar', files: [file.path] }))];
}

const chatStepOf = (item, locator) => item.manifest.restore.steps.find(step => step.role === 'chat' && sameLocator(fileOf(item, step.files[0]).locator, locator));

/** The name a chat of this item has now. */
export const restoredChatName = (item, locator) => chatStepOf(item, locator)?.chat ?? locator.chat;

function renameStep(lease, item, step, state, accept) {
    const reserved = new Set(item.manifest.restore.steps.filter(entry => entry.role === 'chat' && entry !== step).map(entry => entry.chat.toLowerCase()));
    const { locator } = fileOf(item, step.files[0]);
    step.chat = freeChatName(item.directories, state, { ...locator, chat: step.chat }, reserved, accept);
    delete step.adopted;
    saveRestorePlanLocked(lease, item);
    return { ...locator, chat: step.chat };
}

function createChat(lease, item, step, locator, bytes, context) {
    const { state } = roleplayLease(lease);
    const target = chatFile(item.directories, locator);
    const records = readRecords(bytes);
    if (records) {
        try {
            commitSingleChatWriteLocked(lease, {
                operationKey: step.operationKey, mode: 'create', sourceKind: 'storage', destination: locator,
                expectedVacancy: slotOf(state, locator)?.generation ?? 0, records: withoutMark(records), force: true, allowShrink: true, backup: { deferBackup: true },
            }, context.host);
            return locator;
        } catch (error) {
            if (!CONTENT_REFUSALS.has(error?.code) || error.roleplayWritePending || plainFile(target)) throw error;
        }
    }
    // The store refuses plain files where it knows of a deleted chat, so such a name cannot be used again.
    const untouched = candidate => !slotOf(roleplayLease(lease).state, candidate);
    const place = untouched(locator) ? locator : renameStep(lease, item, step, state, untouched);
    writeNew(item.directories.root, chatFile(item.directories, place), bytes);
    return place;
}

function memoryHashes(directories, locator) {
    const { archive, guard } = chatMemoryFiles(directories, locator);
    const hash = filename => plainFile(filename) ? crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex') : null;
    return { archive: hash(archive), guard: hash(guard) };
}

function restoreChat(lease, item, step, context) {
    const { directories } = item;
    const file = fileOf(item, step.files[0]);
    if (!payloadIntact(item, file)) return { kept: true, report: [{ code: 'file-damaged', role: 'chat', name: file.locator.chat }] };
    const bytes = fs.readFileSync(payloadPath(item, file.path));
    let locator = { ...file.locator, chat: step.chat };
    if (plainFile(chatFile(directories, locator)) && !sameChat(chatFile(directories, locator), bytes)) {
        locator = renameStep(lease, item, step, roleplayLease(lease).state);
    }
    if (!plainFile(chatFile(directories, locator))) locator = createChat(lease, item, step, locator, bytes, context);
    forgetRoleplayReceiptLocked(lease, 'chat-write', step.operationKey);
    keepTime(chatFile(directories, locator), file.modified);
    const instanceId = slotOf(roleplayLease(lease).state, locator)?.instanceId;
    if (file.instanceId && instanceId && file.instanceId !== instanceId) {
        try { rebindRoleplayScratchpadsLocked(lease, file.instanceId, instanceId, { group: locator.group }); } catch (error) {
            console.warn('Litterbox: the Scratchpad sessions of a restored chat could not be linked again.', error);
        }
    }
    return {
        ...(!step.adopted && hasMemory(directories, locator) ? { fork: memoryHashes(directories, locator) } : {}),
        ...(locator.chat === file.locator.chat ? {} : { report: [{ code: 'chat-renamed', from: file.locator.chat, to: locator.chat }] }),
    };
}

function restoreMemory(item, step) {
    const { directories } = item;
    const files = step.files.map(relative => fileOf(item, relative));
    const intact = files.filter(file => payloadIntact(item, file));
    const { locator } = files[0];
    const target = { ...locator, chat: restoredChatName(item, locator) };
    const live = chatMemoryFiles(directories, target);
    const fork = chatStepOf(item, locator)?.result?.fork ?? {};
    const damaged = { code: 'file-damaged', role: 'memory', name: target.chat };
    const newer = { kept: true, report: [{ code: 'memory-newer', name: target.chat }] };
    if (!intact.length) return { kept: true, report: [damaged] };
    const hashes = memoryHashes(directories, target);
    const isFork = kind => fork[kind] && hashes[kind] === fork[kind];

    if (target.chat !== locator.chat) {
        const archive = intact.find(file => file.role === 'memory-archive');
        const saved = archive && readSavedMemory(payloadPath(item, archive.path));
        if (!saved) return { kept: true, report: [damaged] };
        if (hashes.archive && !isFork('archive')) {
            const present = readSavedMemory(live.archive);
            return present?.storyId === saved.storyId && present.branchId === saved.branchId ? undefined : newer;
        }
        if (hashes.archive || hashes.guard) removeChatMemoryFiles(directories, target);
        refileChatMemory(directories, saved, target);
        return undefined;
    }

    const copies = Object.fromEntries(intact.map(file => [MEMORY_ROLES[file.role], file]));
    const replaceable = ['archive', 'guard'].every(kind => !hashes[kind] || isFork(kind) || hashes[kind] === copies[kind]?.sha256);
    if (!replaceable) return newer;
    withChatFileLocks([live.archive], () => {
        // The guard goes first, the order in which the memory itself is saved.
        for (const kind of ['guard', 'archive']) {
            if (hashes[kind] && hashes[kind] === copies[kind]?.sha256) continue;
            if (hashes[kind]) fs.rmSync(live[kind], { force: true });
            if (copies[kind]) writeNew(directories.root, live[kind], fs.readFileSync(payloadPath(item, copies[kind].path)));
        }
    });
    return intact.length === files.length ? undefined : { kept: true, report: [damaged] };
}

/** Puts one plain file back where nothing newer stands. */
export function placeFile(item, step, target, report) {
    const file = fileOf(item, step.files[0]);
    if (fileMatches(target, file)) return undefined;
    if (!payloadIntact(item, file)) return { kept: true, report: [{ code: 'file-damaged', role: file.role }] };
    if (fs.lstatSync(target, { throwIfNoEntry: false })) return { kept: true, report: [report ?? { code: 'file-newer', role: file.role }] };
    writeNew(item.directories.root, target, fs.readFileSync(payloadPath(item, file.path)));
    keepTime(target, file.modified);
    return undefined;
}

export function runChatStepLocked(lease, item, step, context) {
    if (step.role === 'chat') return restoreChat(lease, item, step, context);
    if (step.role === 'memory') return restoreMemory(item, step);
    const { locator } = fileOf(item, step.files[0]);
    return placeFile(item, step, sidecarPath(item.directories, { ...locator, chat: restoredChatName(item, locator) }));
}
