import fs from 'node:fs';
import path from 'node:path';
import { read as readCard } from '../character-card-parser.js';
import { createEntityDateAdded, ensureEntityDateAdded, removeEntityDateAdded } from '../entity-date-added.js';
import { getEntityLastChat, removeEntityLastChat, setEntityLastChat } from '../entity-last-chat.js';
import { chatPath, listCharacterMemory, removeSourceMemory } from '../mewmory/store.js';
import { commitRoleplayLifecycleLocked } from '../roleplay-lifecycle.js';
import { roleplayAvatarOwner, roleplayError, roleplayLease, roleplayPathKey, withRoleplayAccount } from '../roleplay-store.js';
import { sharedScratchpadFiles } from '../scratchpad/shared-sessions.js';
import { assertNothingMissedLocked, chatEntries, CONTENT_REFUSALS, filesOf, keepTime, placeFile, plainFile, planChatSteps, putBackMissing, removeCopiedExtras, restoredChatName, runChatStepLocked, savedStories, writeNew } from './chat-files.js';
import { captureItem } from './disposal.js';
import { commitItemLocked, fileMatches, originalPath, payloadIntact, payloadPath, readAllItems } from './store.js';

const cardOf = item => filesOf(item, 'card')[0];
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function characterName(directories, avatar) {
    try {
        const card = JSON.parse(readCard(fs.readFileSync(path.join(directories.characters, avatar))));
        const name = card?.data?.name || card?.name;
        if (typeof name === 'string' && name.trim()) return name.trim();
    } catch { /* A card nobody can read still has its file name. */ }
    return roleplayAvatarOwner(avatar);
}

function filesBelow(directory) {
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) return filesBelow(filename);
        return entry.isFile() ? [filename] : [];
    });
}

/** Everything a delete of this character removes from the account folder. */
function characterEntries(directories, state, avatar, deleteChats, strays = []) {
    const entry = (filename, role) => {
        const stat = plainFile(filename);
        return stat ? [{ filename, role, extra: { modified: stat.mtimeMs } }] : [];
    };
    const scratchpad = sharedScratchpadFiles(directories.root, { kind: 'character', id: avatar });
    const entries = [
        ...entry(path.join(directories.characters, avatar), 'card'),
        ...entry(scratchpad.sessions, 'scratchpad-sessions'),
        ...entry(scratchpad.selection, 'scratchpad-selection'),
    ];
    if (!deleteChats) return entries;
    const folder = path.join(directories.chats, roleplayAvatarOwner(avatar));
    const files = filesBelow(folder);
    const locators = files.filter(filename => path.dirname(filename) === folder && path.extname(filename) === '.jsonl')
        .map(filename => ({ group: false, chat: path.parse(filename).name, avatar }))
        .filter(locator => files.includes(chatPath(directories, locator)));
    const chats = chatEntries(directories, state, [...locators, ...strays]);
    const listed = new Set(chats.map(({ filename }) => filename));
    return [...entries, ...chats, ...files.filter(filename => !listed.has(filename)).flatMap(filename => entry(filename, 'leftover'))];
}

/** What the browser forgets about a deleted character. It writes these back itself after a restore. */
function characterSettings(directories, avatar) {
    let settings;
    try { settings = JSON.parse(fs.readFileSync(path.join(directories.root, 'settings.json'), 'utf8')); } catch (error) {
        if (error?.code !== 'ENOENT') console.warn('Litterbox: the settings could not be read, so tags and similar links are not kept.', error);
        return {};
    }
    const own = (record, key) => isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
    const stored = settings?.accountStorage;
    const keys = [`AlertWI_${avatar}`, `AlertRegex_${avatar}`, `mediaWarningShown:${avatar}`, ...own(stored, 'assistant') === avatar ? ['assistant', 'neconyanAssistantVariant'] : []];
    const accountStorage = Object.fromEntries(keys.map(key => [key, own(stored, key)]).filter(([, value]) => value !== undefined));
    const cards = settings?.world_info_settings?.world_info?.cardEntryExclusions?.cards;
    const extensions = settings?.extension_settings;
    const linked = {
        tags: own(settings?.tag_map, avatar),
        accountStorage: Object.keys(accountStorage).length ? accountStorage : undefined,
        entryExclusions: Array.isArray(cards) ? cards.find(card => card?.avatar === avatar)?.entries : undefined,
        quickReplies: own(extensions?.quickReplyV2?.characterConfigs, avatar),
        galleryFolder: own(extensions?.gallery?.folders, avatar),
        attachments: own(extensions?.character_attachments, avatar),
    };
    return Object.fromEntries(Object.entries(linked).filter(([, value]) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length)));
}

/** Copies a character before its delete. Nothing is removed here. */
export async function captureCharacter({ base, avatar, deleteChats, batch }) {
    const { directories } = base;
    const entries = withRoleplayAccount(base, null, lease => characterEntries(directories, roleplayLease(lease).state, avatar, deleteChats,
        deleteChats ? listCharacterMemory(directories, avatar) : []));
    const stat = fs.lstatSync(path.join(directories.characters, avatar));
    const fallback = [stat.ctimeMs, stat.birthtimeMs, stat.mtimeMs].find(time => Number.isFinite(time) && time > 0) ?? Date.now();
    return captureItem({
        directories, kind: 'character', label: characterName(directories, avatar), batch, entries,
        origin: {
            avatar, deleteChats,
            dateAdded: ensureEntityDateAdded(directories.root, 'characters', avatar, fallback),
            lastChat: getEntityLastChat(directories.root, avatar) ?? null,
        },
        describe: item => ({
            linked: characterSettings(directories, avatar), mewmory: savedStories(item),
            counts: { chats: filesOf(item, 'chat').length }, timeMachine: { kind: 'character', target: avatar },
        }),
    });
}

/** The last check before the originals go. From here on a failure has to look at what is left. */
export function beginCharacterDeleteLocked(lease, item) {
    const { avatar, deleteChats } = item.manifest.origin;
    assertNothingMissedLocked(lease, item, characterEntries(item.directories, roleplayLease(lease).state, avatar, deleteChats));
    item.deleting = true;
}

function finishDeleteLocked(lease, item) {
    const { avatar } = item.manifest.origin;
    removeCopiedExtras(item);
    removeEntityDateAdded(item.directories.root, 'characters', avatar);
    removeEntityLastChat(item.directories.root, avatar);
}

export function finishCharacterDeleteLocked(lease, item) {
    finishDeleteLocked(lease, item);
    return commitItemLocked(lease, item);
}

function planRestoreLocked(lease, item, options) {
    const { directories, manifest } = item;
    const card = cardOf(item);
    const live = originalPath(item, card.path);
    const present = Boolean(fs.lstatSync(live, { throwIfNoEntry: false }));
    const plan = { name: manifest.label, renamedFrom: null, report: [] };
    // The same card back in its place means an earlier restore got that far.
    if (present && !fileMatches(live, card)) {
        if (options.chatsOnly !== true || !filesOf(item, 'chat').length) {
            throw roleplayError('LITTERBOX_NAME_TAKEN', `Another character already uses the file name of ${manifest.label}.`, 409);
        }
        return { ...plan, partial: true, steps: planChatSteps(lease, item) };
    }
    if (!present && !payloadIntact(item, card)) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', `The kept copy of ${manifest.label} is damaged, so it cannot be restored.`, 409);
    }
    const single = role => filesOf(item, role).map(file => ({ role, files: [file.path] }));
    const { lastChat } = manifest.origin;
    return {
        ...plan,
        steps: [
            { role: 'card', files: [card.path] },
            ...planChatSteps(lease, item),
            ...single('leftover'), ...single('scratchpad-sessions'), ...single('scratchpad-selection'),
            ...lastChat && !getEntityLastChat(directories.root, manifest.origin.avatar) ? [{ role: 'last-chat', files: [] }] : [],
        ],
    };
}

function restoreCard(lease, item) {
    const { avatar, dateAdded } = item.manifest.origin;
    const card = cardOf(item);
    const live = originalPath(item, card.path);
    if (fileMatches(live, card)) return;
    const bytes = fs.readFileSync(payloadPath(item, card.path));
    try {
        commitRoleplayLifecycleLocked(lease, {
            action: 'litterbox-restore', intent: { avatar },
            steps: [{ op: 'create', kind: 'character', locator: { avatar }, bytes }],
            auxiliary: [{ task: 'date-added-create', entity: 'characters', id: avatar, time: dateAdded }],
        });
    } catch (error) {
        const { state } = roleplayLease(lease);
        const known = state.paths[roleplayPathKey(state, 'character', { avatar })];
        if (!CONTENT_REFUSALS.has(error?.code) || error.roleplayWritePending || known || fs.lstatSync(live, { throwIfNoEntry: false })) throw error;
        // A card the store cannot read was deleted as a plain file, and goes back as one.
        createEntityDateAdded(item.directories.root, 'characters', avatar, dateAdded);
        writeNew(item.directories.root, live, bytes);
    }
    keepTime(live, card.modified);
}

function restoreScratchpad(item, step) {
    const newer = { code: 'scratchpad-newer', name: item.manifest.label };
    const { sessions } = sharedScratchpadFiles(item.directories.root, { kind: 'character', id: item.manifest.origin.avatar });
    const copied = filesOf(item, 'scratchpad-sessions')[0];
    // The selection points into the sessions, so it only fits the ones it was kept with.
    if (step.role === 'scratchpad-selection' && plainFile(sessions) && !(copied && fileMatches(sessions, copied))) {
        return { kept: true, report: copied ? [] : [newer] };
    }
    return placeFile(item, step, originalPath(item, step.files[0]), newer);
}

function runRestoreStepLocked(lease, item, step, context) {
    if (step.role === 'card') return restoreCard(lease, item);
    if (step.role.startsWith('scratchpad-')) return restoreScratchpad(item, step);
    if (step.role === 'leftover') return placeFile(item, step, originalPath(item, step.files[0]));
    if (step.role !== 'last-chat') return runChatStepLocked(lease, item, step, context);
    const { avatar, lastChat } = item.manifest.origin;
    const chat = restoredChatName(item, { group: false, chat: lastChat, avatar });
    if (plainFile(chatPath(item.directories, { group: false, chat, avatar })) && !getEntityLastChat(item.directories.root, avatar)) {
        setEntityLastChat(item.directories.root, avatar, chat);
    }
}

export const characterKind = Object.freeze({
    planRestoreLocked,
    runRestoreStepLocked,
    finishDeleteLocked,
    putBackMissingLocked: (lease, item) => putBackMissing(item),
    purgeEffectsLocked(lease, item) {
        const card = cardOf(item);
        // A character with this file name, here or in another item, still owns what was learnt from it.
        if (!card || fs.existsSync(originalPath(item, card.path))) return;
        if (readAllItems(item.directories).items.some(other => other.id !== item.id && cardOf(other)?.path === card.path)) return;
        removeSourceMemory(item.directories, { avatar: item.manifest.origin.avatar, deleteChats: false });
    },
});
