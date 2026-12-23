import path from 'node:path';
import { normalizePlan, normalizeScanSettings } from '../../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/sources.js';
import { currentChatMessages } from '../../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/scan-input.js';
import { GENERATION_TRIGGERS } from '../../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/constants.js';
import { MAX_SCAN_DEPTH } from '../../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/simulator/matching.js';
import { captureSavedTokenizer as captureTokenizer, savedTokenCounter as labTokenCounter } from '../generation/saved-token-counter.js';
import { activeRoleplayAuthorNote, isWorldInfoAuthorNoteActive } from '../generation/roleplay-prompt.js';
import { captureScopedAuthorsNotes, findCharacterNoteEntry, getPersonaNoteEntry } from '../../public/scripts/authors-note-profiles.js';
import { roleplayHash } from '../roleplay-store.js';
import { captureLabBook } from './books.js';
import { captureLabChat, readLabSettings } from './sources.js';
import { computeLab } from './compute.js';
import { labError } from './store.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

export { labTokenCounter };

/** Character and persona Author's Notes as the chat would use them, for Labs previews of solo chats. */
export function labScopedAuthorsNotes(note, avatar, personaAvatar) {
    return captureScopedAuthorsNotes(findCharacterNoteEntry(note?.chara, avatar), getPersonaNoteEntry(note?.persona, personaAvatar), personaAvatar);
}

const MACRO_MESSAGE_FIELDS = ['name', 'mes', 'is_user', 'is_system', 'send_date', 'swipe_id'];

/** Chat macros only read these message fields, so swipe text stays out of the Labs plan. */
function macroChatSnapshot(macros) {
    const chat = (macros.extra?.chat ?? []).map(message => ({
        ...Object.fromEntries(MACRO_MESSAGE_FIELDS.filter(key => message[key] !== undefined).map(key => [key, message[key]])),
        ...(Array.isArray(message.swipes) ? { swipes: message.swipes.map(() => '') } : {}) }));
    return { ...macros, extra: { ...macros.extra, chat } };
}

export function captureWorldInfoLab(base, account, input, kind, captured = {}) {
    if (kind === 'world-info.batch') {
        const target = captureLabBook(base, account, input.book);
        if (input.expectedBook && roleplayHash(input.expectedBook) !== roleplayHash(target.book)) throw labError(uiText('The lorebook changed. Reload it before creating a preview.'));
        const options = Object.fromEntries(['operation', 'find', 'replacement', 'filter', 'field', 'value']
            .filter(key => input[key] !== undefined).map(key => [key, input[key]]));
        return { target, options };
    }
    const stored = captured.settings ?? readLabSettings(base);
    const saved = { ...stored, ...stored.world_info_settings }, power = saved.power_user ?? {}, extensions = saved.extension_settings ?? {};
    let attachedBooks = [];
    if (input.books !== undefined) {
        if (!Array.isArray(input.books) || input.books.length > 100 || input.books.some(item => typeof item !== 'string' || !item.trim())) {
            throw labError(uiText('Choose valid saved lorebook names.'), 400);
        }
        attachedBooks = [...new Set(input.books)];
    }
    if (input.includeActiveBooks !== undefined && typeof input.includeActiveBooks !== 'boolean') {
        throw labError(uiText('Choose valid lorebook scan options.'), 400);
    }
    const includeActiveBooks = input.includeActiveBooks === true;
    const ignoreGroupLocator = input.mode === 'text' && attachedBooks.length > 0 && !includeActiveBooks && Boolean(input.locator?.group);
    const chat = captured.chat ?? (input.locator && !ignoreGroupLocator ? captureLabChat(base, account, input.locator) : null);
    if (chat?.locator.group) throw labError(uiText('Choose a character chat before scanning its active lorebooks.'), 400);
    if (input.mode !== 'text' && !chat && kind !== 'world-info.replay') throw labError(uiText('Select a saved chat or paste text for the scan.'), 400);
    const card = chat?.macros.character ?? {}, metadata = chat?.records[0].chat_metadata ?? {};
    const avatar = chat?.locator.avatar ?? '';
    const persona = chat?.persona ?? { description: power.persona_description ?? '', position: power.persona_description_position ?? 0,
        lorebook: power.persona_description_lorebook ?? '' };
    const personaBook = persona.lorebook;
    const selection = saved.world_info ?? {};
    const global = selection.globalSelect ?? [];
    const chatBook = metadata.world_info;
    const characterBooks = [card.extensions?.world, ...(selection.charLore?.find(item => item.name === path.parse(avatar).name)?.extraBooks ?? [])].filter(Boolean);
    const activePlan = {
        chat: chatBook && !global.includes(chatBook) ? [chatBook] : [],
        persona: personaBook && personaBook !== chatBook && !global.includes(personaBook) ? [personaBook] : [],
        character: characterBooks.filter(name => name !== chatBook && name !== personaBook && !global.includes(name)),
        global,
    };
    const explicitBooks = new Set(
        input.book ? [input.book]
            : input.sourcePlan ? normalizePlan(input.sourcePlan).all
                : attachedBooks,
    );
    const requestedPlan = normalizePlan(
        input.book ? { global: [input.book] }
            : input.sourcePlan ?? (
                attachedBooks.length > 0 && includeActiveBooks
                    ? { chat: activePlan.chat, persona: activePlan.persona, character: activePlan.character, global: [...activePlan.global, ...attachedBooks] }
                    : attachedBooks.length > 0
                        ? { global: attachedBooks }
                        : activePlan
            ),
    );
    if (!requestedPlan.all.length && !captured.allowEmpty) throw labError(uiText('Select at least one saved lorebook before running this Lab.'), 400);
    const books = {};
    const missingImplicitBooks = new Set();
    for (const name of requestedPlan.all) {
        const allowMissing = !explicitBooks.has(name);
        const capturedBook = captureLabBook(base, account, name, { allowMissing });
        if (!capturedBook) {
            missingImplicitBooks.add(name);
            console.warn(`[Labs] Skipping missing active lorebook: ${name}`);
            continue;
        }
        books[name] = capturedBook;
    }
    const sourcePlan = missingImplicitBooks.size
        ? normalizePlan({
            chat: requestedPlan.chat.filter(name => !missingImplicitBooks.has(name)),
            persona: requestedPlan.persona.filter(name => !missingImplicitBooks.has(name)),
            character: requestedPlan.character.filter(name => !missingImplicitBooks.has(name)),
            global: requestedPlan.global.filter(name => !missingImplicitBooks.has(name)),
        })
        : requestedPlan;
    if (!sourcePlan.all.length && !captured.allowEmpty) throw labError('Select at least one saved lorebook before running this Lab.', 400);
    const settings = normalizeScanSettings(input.settings ?? { ...saved, ...saved.world_info_settings });
    const trigger = input.trigger ?? 'normal';
    if (!GENERATION_TRIGGERS.includes(trigger)) throw labError('The lorebook scan trigger is invalid.', 400);
    const macros = chat?.macros ? macroChatSnapshot(chat.macros)
        : { names: { user: saved.username || 'User', char: '' }, character: {}, variables: {}, extra: { chat: [], chatMetadata: {} } };
    const history = input.messages ?? (input.mode === 'text' && !(kind === 'world-info.health' && chat) ? [String(input.text ?? '').trim()].filter(Boolean)
        : currentChatMessages({ chat: chat.records.slice(1), name1: macros.names.user, name2: macros.names.char }, settings.includeNames, trigger));
    // Scans never read past MAX_SCAN_DEPTH, so long chats keep only the newest messages in the plan.
    const messages = kind === 'world-info.health' || !Array.isArray(history) ? history : history.slice(0, MAX_SCAN_DEPTH);
    const note = extensions.note ?? {}, depthPrompt = card.extensions?.depth_prompt?.prompt ?? '';
    const authorNote = { prompt: metadata.note_prompt ?? note.default ?? '', interval: metadata.note_interval ?? note.defaultInterval ?? 1,
        userMessages: chat?.records.slice(1).filter(item => item.is_user).length ?? 0,
        ...labScopedAuthorsNotes(note, avatar, persona.evidence?.avatar ?? saved.user_avatar ?? '') };
    let notePrompt = activeRoleplayAuthorNote(authorNote);
    if (persona.description && persona.position === 2) notePrompt = `${persona.description}\n${notePrompt}`;
    if (persona.description && persona.position === 3) notePrompt = `${notePrompt}\n${persona.description}`;
    const injections = input.injections ?? (input.mode === 'text' ? [] : [
        ...(note.allowWIScan && depthPrompt ? [depthPrompt] : []),
        ...(note.allowWIScan && isWorldInfoAuthorNoteActive(authorNote) ? [notePrompt] : []),
        ...(persona.position === 4 && persona.description ? [persona.description] : []),
    ]);
    const regex = extensions.disabledExtensions?.includes('regex') ? [] : [...(extensions.regex ?? []),
        ...(extensions.character_allowed_regex?.includes(avatar) ? card.extensions?.regex_scripts ?? [] : [])];
    const contextLimit = saved.main_api === 'openai' ? saved.oai_settings?.openai_max_context : saved.max_context;
    const responseLimit = saved.main_api === 'openai' ? saved.oai_settings?.openai_max_tokens : saved.amount_gen;
    const maxContext = Number(input.maxContext ?? (Number(contextLimit || 4096) - Number(responseLimit || 0)));
    if (!Number.isSafeInteger(maxContext) || maxContext < 1 || maxContext > 2000000) throw labError('The scan context limit is invalid.', 400);
    if (![messages, injections].every(list => Array.isArray(list) && list.every(value => typeof value === 'string'))) throw labError('The scan text is invalid.', 400);
    return { books, sourcePlan, settings, messages, chatLength: history.length, injections, macros, regex, maxContext, trigger,
        mode: input.mode === 'text' ? 'text' : 'chat', seed: Number(input.seed ?? 1) >>> 0,
        macroEngine: power.experimental_macro_engine ? 'experimental' : 'legacy', macroSnapshot: input.macroSnapshot ?? {},
        timedEffects: input.timedEffects ?? null, forcedRefs: input.forcedRefs ?? [],
        character: input.character ?? { filename: path.parse(avatar).name, tags: saved.tag_map?.[avatar] ?? [], tagsAvailable: true },
        globalScanData: input.globalScanData ?? { personaDescription: card.persona ?? '', characterDescription: card.description ?? '',
            characterPersonality: card.personality ?? '', characterDepthPrompt: depthPrompt, scenario: card.scenario ?? '', creatorNotes: card.creator_notes ?? '', trigger },
        tokenizer: captured.tokenizer ?? captureTokenizer(base, saved), warnings: [
            uiText('This scan reads saved chat and lorebooks. Reply-time attachments, transformations and extension hooks can change an actual reply.'),
            ...[...missingImplicitBooks].map(name => formatLocaleSlots(uiText('Skipped missing active lorebook: ${0}.'), name)),
            ...(Object.values(books).some(target => Object.values(target.book.entries).some(entry => entry.vectorized))
                || extensions.vectors?.enabled_world_info && extensions.vectors?.enabled_for_all ? [uiText('Vector matching is not included in this scan.')] : []),
        ] };
}

export async function runWorldInfoLab(context, plan, kind) {
    await context.progress({ stage: 'Checking saved lorebooks', completed: 0, total: 1 });
    const tokenCount = kind === 'world-info.batch' ? undefined : await labTokenCounter(context, plan.tokenizer);
    return computeLab(kind, plan, context.signal, { tokenCount });
}
