import { formatLocaleSlots } from '../../../localization-format.js';
import { uiText } from '../../../ui-text.js';

const EMPTY_RESULT = 'lorebook has nothing durable this turn.';
const FALLBACK_BOOK_NAME = 'Lorebook Scout';
const TITLE_PATTERN = /^\s*\*\*(?!keys\s*:?[ \t]*\*\*)(.+?)\*\*\s*$/i;
const KEYS_PATTERN = /^\s*(?:\*\*Keys:\*\*|\*\*Keys\*\*:|Keys:)\s*(.*?)\s*$/i;

let writeChain = Promise.resolve();

function formatLorebookAddedToast(created, bookName, duplicates) {
    if (duplicates <= 0) {
        return created === 1
            ? `Added ${created} lorebook entry to "${bookName}".`
            : `Added ${created} lorebook entries to "${bookName}".`;
    }
    if (duplicates === 1) {
        return created === 1
            ? `Added ${created} lorebook entry to "${bookName}". Skipped ${duplicates} duplicate.`
            : `Added ${created} lorebook entries to "${bookName}". Skipped ${duplicates} duplicate.`;
    }
    return created === 1
        ? `Added ${created} lorebook entry to "${bookName}". Skipped ${duplicates} duplicates.`
        : `Added ${created} lorebook entries to "${bookName}". Skipped ${duplicates} duplicates.`;
}

export function isLorebookAgent(agent) {
    return Array.isArray(agent?.tags)
        && agent.tags.some(tag => String(tag ?? '').trim().toLowerCase() === 'lorebook');
}

export function parseLorebookEntries(value) {
    const text = String(value ?? '').replaceAll(/\r\n?/g, '\n').trim();
    if (!text || text.toLowerCase() === EMPTY_RESULT) {
        return [];
    }

    const entries = [];
    let current = null;

    const finishEntry = () => {
        if (!current) {
            return;
        }

        if (!current.keys) {
            throw new Error('Lorebook Keys line is missing.');
        }

        const content = current.body.join('\n').trim();
        if (!content) {
            throw new Error('Lorebook entry body is missing.');
        }

        entries.push({
            title: current.title,
            keys: current.keys,
            content,
        });
    };

    for (const line of text.split('\n')) {
        const titleMatch = line.match(TITLE_PATTERN);
        if (titleMatch) {
            finishEntry();
            const title = titleMatch[1].trim().replace(/:\s*$/, '');
            if (!title) {
                throw new Error('Lorebook entry title is missing.');
            }
            current = { title, keys: null, body: [] };
            continue;
        }

        if (!current) {
            if (line.trim()) {
                throw new Error('Lorebook entry title is missing.');
            }
            continue;
        }

        const keysMatch = line.match(KEYS_PATTERN);
        if (keysMatch) {
            if (current.keys || current.body.some(value => value.trim())) {
                throw new Error('Lorebook Keys line is misplaced.');
            }

            const keys = [...new Set(keysMatch[1].split(',').map(key => key.trim()).filter(Boolean))];
            if (keys.length < 2) {
                throw new Error('Lorebook Keys line must contain at least 2 keys.');
            }
            current.keys = keys.slice(0, 5);
            continue;
        }

        current.body.push(line);
    }

    finishEntry();
    if (entries.length === 0) {
        throw new Error('No lorebook entries found.');
    }
    return entries;
}

function normalizeTitle(value) {
    return String(value ?? '').normalize().trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

function getCurrentCharacters(context) {
    const characters = Array.isArray(context.characters) ? context.characters : [];
    const hasGroup = context.groupId !== null
        && context.groupId !== undefined
        && String(context.groupId).trim() !== '';
    if (hasGroup) {
        const group = context.groups?.find(group => String(group?.id ?? '') === String(context.groupId));
        const members = new Set(Array.isArray(group?.members) ? group.members : []);
        return characters.filter(character => members.has(character?.avatar));
    }

    const characterId = Number(context.characterId);
    return Number.isInteger(characterId) && characters[characterId] ? [characters[characterId]] : [];
}

async function offerFallbackLorebookAttachment(context, requestedName, bookName, attachToChat, notifier, isCurrent) {
    // The host may commit the fallback book under a different name; the offer keys off the requested title.
    if (!isCurrent() || normalizeTitle(requestedName) !== normalizeTitle(FALLBACK_BOOK_NAME)) {
        return;
    }

    const charLore = Array.isArray(context.worldInfoSettings?.charLore) ? context.worldInfoSettings.charLore : [];
    const missingCharacters = getCurrentCharacters(context).filter(character => {
        const fileName = String(character?.avatar ?? '').replace(/\.[^/.]+$/, '');
        const extraBooks = charLore.find(entry => entry?.name === fileName)?.extraBooks;
        return !Array.isArray(extraBooks)
            || !extraBooks.some(name => normalizeTitle(name) === normalizeTitle(bookName));
    });
    if (missingCharacters.length === 0 && !attachToChat) {
        return;
    }

    const canAttachToChat = !attachToChat
        || ((typeof context.updateChatMetadata === 'function' || context.chatMetadata)
            && typeof context.saveMetadata === 'function');
    const canAttachToCharacters = missingCharacters.length === 0
        || typeof context.charUpdateAddAuxWorld === 'function';
    if (typeof context.callGenericPopup !== 'function'
        || !context.POPUP_TYPE
        || !canAttachToChat
        || !canAttachToCharacters) {
        console.warn('[In-Chat Agents] Auxiliary lorebook confirmation is unavailable.');
        return;
    }

    const originalBook = context.chatMetadata?.world_info;
    const labels = missingCharacters.map(character => character.name || character.avatar).join(', ');
    const translate = text => context.translate?.(text) ?? text;
    const question = formatLocaleSlots(!labels
        ? translate('Attach \'${0}\' to this chat?')
        : attachToChat
            ? translate('Attach \'${0}\' to this chat and these characters: ${1}? Character attachments also apply in their other chats.')
            : translate('Attach \'${0}\' to these characters: ${1}? Character attachments also apply in their other chats.'), bookName, labels);
    const confirmed = await context.callGenericPopup(
        question.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        context.POPUP_TYPE.CONFIRM,
    );
    if (confirmed !== (context.POPUP_RESULT?.AFFIRMATIVE ?? 1)
        || !isCurrent() || context.chatMetadata?.world_info !== originalBook) {
        return;
    }

    if (attachToChat) {
        const attachmentMetadata = context.chatMetadata;
        const previousBook = attachmentMetadata?.world_info;
        if (typeof context.updateChatMetadata === 'function') {
            context.updateChatMetadata({ world_info: bookName });
        } else {
            context.chatMetadata.world_info = bookName;
        }
        // saveMetadata resolves false (or throws) when the chat could not be saved; the entries are already
        // committed to the book, so only the attachment is rolled back and reported.
        let saved = false;
        try {
            saved = (await context.saveMetadata()) !== false;
        } catch (error) {
            console.error('[In-Chat Agents] Could not save the lorebook attachment.', error);
        }
        if (!saved) {
            if (isCurrent() && typeof context.updateChatMetadata === 'function') {
                context.updateChatMetadata({ world_info: previousBook });
            } else if (attachmentMetadata?.world_info === bookName) {
                attachmentMetadata.world_info = previousBook;
            }
            notifier?.warning?.(`Entries were saved to "${bookName}", but attaching it to the chat failed. Attach it from the lorebook panel.`);
            return;
        }
    }

    for (const character of missingCharacters) {
        if (!isCurrent()) return;
        await context.charUpdateAddAuxWorld(character.avatar, bookName);
    }
}

async function getTargetBook(context) {
    const attachedBook = String(context.chatMetadata?.world_info ?? '').trim();
    if (attachedBook) {
        return { bookName: attachedBook, attachToChat: false };
    }

    const findFallback = () => context.getWorldInfoNames?.()
        ?.find(name => normalizeTitle(name) === normalizeTitle(FALLBACK_BOOK_NAME));
    let bookName = findFallback();
    if (!bookName) {
        if (typeof context.createNewWorldInfo !== 'function') {
            throw new Error('Lorebook creation is unavailable.');
        }

        const created = await context.createNewWorldInfo(FALLBACK_BOOK_NAME);
        bookName = findFallback() ?? (created ? FALLBACK_BOOK_NAME : '');
        if (!bookName) {
            throw new Error('Could not create the fallback lorebook.');
        }
    }

    return { bookName, attachToChat: true };
}

async function sendLorebookEntries(content, context, notifier, isCurrent) {
    let entries;
    try {
        entries = parseLorebookEntries(content);
    } catch (error) {
        console.warn('[In-Chat Agents] Could not parse lorebook companion result.', error);
        notifier?.warning?.('Could not read lorebook entries. Use a bold title, a Keys line with 2-5 comma-separated trigger keywords, and a body for each entry.');
        return null;
    }

    if (entries.length === 0) {
        notifier?.info?.('No durable lorebook entries to send.');
        return { bookName: null, created: 0, duplicates: 0 };
    }

    try {
        if (!context?.loadWorldInfo || !context?.createWorldInfoEntry || !context?.saveWorldInfo) {
            throw new Error('Lorebook APIs are unavailable.');
        }

        if (!isCurrent()) return null;
        const target = await getTargetBook(context);
        if (!isCurrent()) return null;
        const { attachToChat } = target;
        let { bookName } = target;
        const loadedData = await context.loadWorldInfo(bookName);
        if (!isCurrent()) return null;
        // The host returns a private copy with a tracked load baseline. Keep that identity
        // so a concurrent native edit can be merged rather than replaced by an old book.
        const bookData = loadedData;
        if (!bookData?.entries || typeof bookData.entries !== 'object') {
            throw new Error(formatLocaleSlots(uiText('Lorebook "${0}" could not be loaded.'), bookName));
        }

        const knownTitles = new Set(Object.values(bookData.entries)
            .map(entry => normalizeTitle(entry?.comment))
            .filter(Boolean));
        let duplicates = 0;
        let created = 0;

        for (const draft of entries) {
            const normalizedTitle = normalizeTitle(draft.title);
            if (knownTitles.has(normalizedTitle)) {
                duplicates++;
                continue;
            }

            const entry = context.createWorldInfoEntry(bookName, bookData);
            if (!entry || entry.uid === undefined) {
                throw new Error(formatLocaleSlots(uiText('Could not create an entry in "${0}".'), bookName));
            }

            entry.comment = draft.title;
            entry.key = draft.keys;
            entry.content = draft.content;
            entry.selective = false;
            entry.constant = false;
            entry.disable = false;
            if (bookData.originalData && Array.isArray(bookData.originalData.entries)) {
                if (typeof context.syncWIOriginalDataEntry !== 'function') {
                    throw new Error('Imported lorebook synchronization is unavailable.');
                }
                context.syncWIOriginalDataEntry(bookData, entry.uid);
            }
            knownTitles.add(normalizedTitle);
            created++;
        }

        let committedName = bookName;
        if (created > 0) {
            // Immediate saves resolve to the committed name, or null when the host discarded the write.
            const savedName = await context.saveWorldInfo(bookName, bookData, true, { conditional: true });
            if (typeof savedName !== 'string' || !savedName.trim()) {
                throw new Error(formatLocaleSlots(uiText('The host discarded the save of "${0}".'), bookName));
            }
            committedName = savedName;
        }

        await offerFallbackLorebookAttachment(context, bookName, committedName, attachToChat, notifier, isCurrent);
        bookName = committedName;
        if (created > 0) {
            notifier?.success?.(formatLorebookAddedToast(created, bookName, duplicates));
        } else {
            notifier?.info?.(duplicates === 1
                ? `No new entries added to "${bookName}"; ${duplicates} already exists.`
                : `No new entries added to "${bookName}"; ${duplicates} already exist.`);
        }

        return { bookName, created, duplicates };
    } catch (error) {
        console.error('[In-Chat Agents] Could not send companion result to lorebook.', error);
        notifier?.error?.('Could not send entries to the lorebook.');
        return null;
    }
}

export function sendCompanionResultToLorebook(content, context = globalThis.SillyTavern?.getContext?.(), notifier = globalThis.toastr) {
    const getContext = globalThis.SillyTavern?.getContext ?? (() => context);
    const origin = {
        chatId: context?.getCurrentChatId?.() ?? context?.chatId,
        metadata: context?.chatMetadata,
        characterId: context?.characterId,
        groupId: context?.groupId,
    };
    const isCurrent = () => {
        const current = getContext();
        return current?.chatMetadata === origin.metadata
            && (current?.getCurrentChatId?.() ?? current?.chatId) === origin.chatId
            && current?.characterId === origin.characterId && current?.groupId === origin.groupId;
    };
    const run = writeChain.then(() => sendLorebookEntries(content, context, notifier, isCurrent));
    writeChain = run.then(() => undefined, () => undefined);
    return run;
}
