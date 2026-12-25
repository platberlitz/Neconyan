import {
    characters,
    chat_metadata,
    getChatGeneration,
    getCurrentChatId,
    getOneCharacter,
    getRequestHeaders,
    loadRoleplayChat,
    saveMetadata,
    saveRoleplayChatRequest,
    saveSettings,
    this_chid,
} from '../script.js';
import { selected_group } from './group-chats.js';
import * as i18n from './i18n.js';
import { formatInterfaceSlots, formatLocaleSlots } from './localization-format.js';
import { clearLorebookNotice } from './lorebook-links.js';
import { litterboxRequest } from './litterbox/api.js';
import {
    linkPointsAt,
    planCardLinkRewrites,
    planPersonaLorebookRewrites,
    rewriteCharLore,
    rewriteChatLorebook,
    rewriteConversationOverrides,
    runLorebookLinkSteps,
} from './lorebook-link-rewrite.js';
import { setPersonaDescription, updatePersonaLorebookActions, user_avatar } from './personas.js';
import { power_user } from './power-user.js';
import { beginRoleplaySave, finishRoleplaySave } from './roleplay-save-chain.js';
import { getStandaloneChatId } from './standalone-chat-source.js';
import { getCurrentUserHandle } from './user.js';
import { escapeHtml, uuidv4 } from './utils.js';
import { getCardEntryExclusionStore, selected_world_info, updateCardEntryExclusions, world_info } from './world-info.js';
import { getCardEntryExclusions, removeBookFromExclusions, renameBookInExclusions, setCardEntryExclusions } from './world-info-card-exclusions.js';

const { t, translate } = i18n;
const METADATA_KEY = 'world_info';
const storyLabel = title => formatLocaleSlots(translate('the story ${0}', 'scoped.lorebook_links.story'), title);

/** The chat that is open, as the chat list names it, so the sweep of closed chats leaves it to the page. */
function isOpenChat(item) {
    const chatId = getCurrentChatId();
    if (chatId === undefined || chatId === null || String(item.file_id) !== String(chatId)) return false;
    if (item.group) return Boolean(selected_group) && String(item.group) === String(selected_group);
    return this_chid !== undefined && characters[this_chid]?.avatar === item.avatar;
}

/** Blank stories are not in the chat list, so they are read and changed through their own routes. */
const isOpenStory = id => getStandaloneChatId() === id;

async function rewriteOpenChat(from, to) {
    const { changed, value } = rewriteChatLorebook(chat_metadata, from, to);
    if (!changed) return 0;
    const previous = chat_metadata[METADATA_KEY];
    const generation = getChatGeneration();
    if (value === null) {
        delete chat_metadata[METADATA_KEY];
        $('.chat_lorebook_button').removeClass('world_set');
    } else {
        chat_metadata[METADATA_KEY] = value;
    }
    const restore = () => {
        if (generation !== getChatGeneration()) return;
        chat_metadata[METADATA_KEY] = previous;
        $('.chat_lorebook_button').toggleClass('world_set', Boolean(previous));
    };
    try {
        if (await saveMetadata() === false) {
            restore();
            throw new Error(t`The chat could not be saved.`);
        }
    } catch (error) {
        restore();
        throw error;
    }
    return 1;
}

async function linkOpenChat(name) {
    chat_metadata[METADATA_KEY] = name;
    $('.chat_lorebook_button').addClass('world_set');
    if (await saveMetadata() === false) throw new Error(t`The chat could not be saved.`);
}

async function rewriteExtraBooks(from, to) {
    const previous = world_info.charLore;
    const { charLore, cards } = rewriteCharLore(previous, from, to);
    if (!cards.length) return 0;
    Object.assign(world_info, { charLore });
    try {
        if (!await saveSettings(0, { returnResult: true })) {
            throw new Error(t`Settings could not be saved.`);
        }
    } catch (error) {
        if (world_info.charLore === charLore) Object.assign(world_info, { charLore: previous });
        throw error;
    }
    return cards.length;
}

/** Card exclusions name entries by lorebook, so they follow a rename and go with a delete. They are not links, so they are not counted. */
async function rewriteCardExclusions(from, to) {
    await updateCardEntryExclusions(store => (to === null ? removeBookFromExclusions(store, from) : renameBookInExclusions(store, from, to)));
    return 0;
}

function showPersonaLorebook(activeChanged) {
    if (activeChanged) setPersonaDescription();
    $('#persona_lore_button').toggleClass('world_set', Boolean(power_user.persona_description_lorebook));
    updatePersonaLorebookActions();
}

/** Every persona's lorebook, active or not, saved at once; on a failed save the old names come back. */
async function rewritePersonaLinks(from, to) {
    const descriptions = power_user.persona_descriptions ?? {};
    const plan = planPersonaLorebookRewrites({ active: power_user.persona_description_lorebook, descriptions, avatar: user_avatar }, from, to);
    if (!plan) return 0;
    const previousActive = power_user.persona_description_lorebook;
    const activeAvatar = user_avatar;
    const previous = new Map(plan.avatars.map(avatar => [avatar, descriptions[avatar].lorebook]));
    for (const avatar of plan.avatars) descriptions[avatar].lorebook = plan.lorebook;
    if (plan.active) power_user.persona_description_lorebook = plan.lorebook;
    try {
        if (!await saveSettings(0, { returnResult: true })) {
            throw new Error(t`Settings could not be saved.`);
        }
    } catch (error) {
        for (const [avatar, lorebook] of previous) {
            const descriptor = power_user.persona_descriptions?.[avatar];
            if (descriptor?.lorebook === plan.lorebook) descriptor.lorebook = lorebook;
        }
        if (plan.active && user_avatar === activeAvatar && power_user.persona_description_lorebook === plan.lorebook) {
            power_user.persona_description_lorebook = previousActive;
        }
        showPersonaLorebook(plan.active);
        throw error;
    }
    showPersonaLorebook(plan.active);
    return plan.personas;
}

async function rewriteCard({ avatar, update }) {
    const response = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ avatar, data: update }),
    });
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body?.message || t`The server answered ${response.status}.`);
    }
    await getOneCharacter(avatar);
    return 1;
}

async function listChats() {
    const response = await fetch('/api/chats/recent', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ metadata: true }),
    });
    if (!response.ok) throw new Error(t`The server answered ${response.status}.`);
    const list = await response.json();
    if (!Array.isArray(list)) throw new Error(t`The chat list was not readable.`);
    return list;
}

/** Edits one chat that is not open: reads it with its save authority, changes only the header's link and saves it back. */
function rewriteClosedChat(item, from, to) {
    return linkClosedChat(item, header => rewriteChatLorebook(header, from, to));
}

async function linkClosedChat(item, plan) {
    const chat = String(item.file_id);
    const locator = item.group ? { group: true, chat } : { group: false, avatar: item.avatar, chat };
    const { records, evidence } = await loadRoleplayChat(locator);
    const header = records[0]?.chat_metadata;
    const { changed, value } = plan(header);
    if (!changed) return 0;
    if (value === null) delete header[METADATA_KEY];
    else header[METADATA_KEY] = value;
    const token = beginRoleplaySave(locator, { operationKey: uuidv4(), evidence });
    try {
        const payload = item.group
            ? { id: chat, chat: records }
            : { ch_name: characters.find(card => card?.avatar === item.avatar)?.name ?? item.avatar, file_name: chat, chat: records, avatar_url: item.avatar };
        const saved = await saveRoleplayChatRequest(token, payload);
        if (!saved.ok) throw new Error(t`The server refused the save.`);
    } finally {
        await finishRoleplaySave(token);
    }
    return 1;
}

async function closedChatSteps(from, to, handledOpenGeneration) {
    const steps = [];
    for (const item of await listChats()) {
        if (!item?.file_id || !(item.avatar || item.group) || !rewriteChatLorebook(item.chat_metadata, from, to).changed) continue;
        // Step 1 already tried the chat that was open when cleanup started; do not retry or report it twice.
        if (isOpenChat(item) && getChatGeneration() === handledOpenGeneration) continue;
        const where = item.group ? t`group chat ${item.file_id}` : t`chat ${item.file_id} of ${characters.find(card => card?.avatar === item.avatar)?.name ?? item.avatar}`;
        steps.push({
            label: where,
            run: () => (isOpenChat(item) ? rewriteOpenChat(from, to) : rewriteClosedChat(item, from, to)),
        });
    }
    return steps;
}

async function storyRequest(action, body = {}) {
    const response = await fetch(`/api/story-studio/manuscripts/${action}`, {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'X-Neconyan-Account': getCurrentUserHandle() },
        body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
        throw Object.assign(new Error(data?.error || t`The server answered ${response.status}.`), { status: response.status });
    }
    return data.story ?? data.stories;
}

const storiesLinking = async name => (await storyRequest('lorebooks')).filter(story => linkPointsAt(story.lorebook, name));

async function closedStorySteps(from, to, handledOpenGeneration) {
    return (await storiesLinking(from))
        .filter(story => !(isOpenStory(story.id) && getChatGeneration() === handledOpenGeneration))
        .map(story => ({
            label: storyLabel(story.title),
            run: async () => {
                if (isOpenStory(story.id)) return rewriteOpenChat(from, to);
                const { changed } = await storyRequest('lorebook', { id: story.id, from: story.lorebook, to: to ?? '' });
                return changed ? 1 : 0;
            },
        }));
}

async function rewriteConversation(from, to) {
    const { refreshConversationStore, flushConversationStore } = await import('./neconyan-conversation/store-sync.js');
    const { getConversationStore } = await import('./neconyan-conversation/context.js');
    const refreshed = await refreshConversationStore();
    if (refreshed?.conflict) throw new Error(t`The Conversation settings changed on another device. Reload the page and try again.`);
    const changed = rewriteConversationOverrides(getConversationStore(), from, to);
    if (!changed.length) return 0;
    if (!await flushConversationStore()) throw new Error(t`The Conversation settings could not be saved.`);
    const select = document.getElementById('sb_conv_lorebook_override');
    if (select instanceof HTMLSelectElement && linkPointsAt(select.value, from)) {
        if (to) {
            if (!Array.from(select.options).some(option => option.value === to)) select.append(new Option(to, to));
            select.value = to;
        } else {
            select.value = '';
        }
        Array.from(select.options).filter(option => option.value === from).forEach(option => option.remove());
    }
    return changed.length;
}

function reportFailures(from, to, failed) {
    const list = failed.map(item => `<li data-i18n-ignore>${escapeHtml(item.label)}: ${escapeHtml(i18n.localizeMessage(item.reason))}</li>`).join('');
    const intro = to === null
        ? t`'${from}' was deleted, but these links to it could not be removed. Everything else was updated.`
        : t`'${from}' was renamed to '${to}', but these links could not be moved. Everything else was updated.`;
    // The missing-lorebook notice covers chats and cards; a skipped Notebook part already says why in its own line.
    const advice = failed.every(item => item.notebook)
        ? ''
        : t`Until they are fixed, the missing-lorebook notice names them when you open them. Try again, or choose another lorebook there.`;
    toastr.error(`${escapeHtml(intro)}<ul class="justifyLeft">${list}</ul>${escapeHtml(advice)}`, t`Lorebook links not fully updated`, {
        timeOut: 0,
        extendedTimeOut: 0,
        tapToDismiss: false,
        closeButton: true,
        escapeHtml: false,
    });
}

/**
 * Why one skipped part of a notebook was left alone. A whole notebook is only skipped when its manifest cannot be
 * read; a damaged part leaves just that part, and the rest of the notebook was still updated.
 * @param {{ part?: string, code?: string }} item
 * @returns {string}
 */
function skippedReason(item) {
    switch (item?.part) {
        case 'bindings': return t`Its lore links could not be updated, so they were left as they are. Everything else in it was updated.`;
        case 'associations': return t`Its related lorebooks and entries could not be updated, so they were left as they are. Everything else in it was updated.`;
        case 'policies': return t`Its context settings could not be updated, so they were left as they are. Everything else in it was updated.`;
    }
    return item?.code === 'NOTEBOOK_SCHEMA_UNSUPPORTED'
        ? t`It was saved by a newer version of Neconyan, so it was left as it is.`
        : t`It could not be read, so it was left as it is.`;
}

/**
 * What the server did to Notebook links while it renamed or deleted the lorebook, in the same shape as the steps here.
 * @param {{ links?: number, skipped?: Array<{ notebookId: string, name?: string|null, part?: string, code?: string }> }|null} report
 * @returns {{ moved: number, failed: Array<{ label: string, reason: string, notebook: true }> }}
 */
function notebookResults(report) {
    const seen = new Set();
    const failed = [];
    for (const item of Array.isArray(report?.skipped) ? report.skipped : []) {
        const key = `${item?.notebookId}\u0000${item?.part}`;
        if (seen.has(key)) continue;
        seen.add(key);
        failed.push({ label: t`Notebook '${item?.name || item?.notebookId}'`, reason: skippedReason(item), notebook: true });
    }
    return { moved: Number(report?.links) || 0, failed };
}

/**
 * Moves every link to a lorebook to its new name, or removes it when the lorebook is deleted: the open chat, the
 * extra lorebooks of cards, the lorebook of every persona, the main lorebook of each card (saved through the card's
 * own route, changing only that link), the chats and blank stories that are not open, and the Conversation 'Lorebook Override' of
 * every thread. Notebook links are moved by the server with the lorebook itself; its report joins this one. A step
 * that fails is reported in one error and the rest still run.
 * @param {string} from Name that was renamed or deleted
 * @param {string|null} [to] New name, or null for a delete
 * @param {{ notebooks?: object|null }} [options] The server's report on Notebook links
 * @returns {Promise<{ moved: number, failed: Array<{ label: string, reason: string }> }>}
 */
export async function rewriteLorebookLinks(from, to = null, { notebooks = null } = {}) {
    const initialChatGeneration = getChatGeneration();
    const steps = [
        { label: t`this chat`, run: () => rewriteOpenChat(from, to) },
        { label: t`extra lorebooks of characters`, run: () => rewriteExtraBooks(from, to) },
        { label: t`excluded entries of characters`, run: () => rewriteCardExclusions(from, to) },
        { label: translate('personas', 'scoped.lorebook_cleanup.personas'), run: () => rewritePersonaLinks(from, to) },
        ...planCardLinkRewrites(characters, from, to).map(plan => ({ label: plan.owner || plan.avatar, run: () => rewriteCard(plan) })),
    ];
    const cardsAndSettings = await runLorebookLinkSteps(steps);
    let chatSteps = [];
    const chatListing = await runLorebookLinkSteps([{ label: t`the list of chats`, run: async () => { chatSteps = await closedChatSteps(from, to, initialChatGeneration); } }]);
    const chats = await runLorebookLinkSteps(chatSteps);
    let storySteps = [];
    const storyListing = await runLorebookLinkSteps([{ label: t`the list of blank stories`, run: async () => { storySteps = await closedStorySteps(from, to, initialChatGeneration); } }]);
    const stories = await runLorebookLinkSteps(storySteps);
    const conversation = await runLorebookLinkSteps([{ label: t`Conversation lorebook overrides`, run: () => rewriteConversation(from, to) }]);
    const results = [cardsAndSettings, chatListing, chats, storyListing, stories, conversation, notebookResults(notebooks)];
    const moved = results.reduce((sum, result) => sum + result.moved, 0);
    const failed = results.flatMap(result => result.failed);
    clearLorebookNotice(link => linkPointsAt(link.name, from));
    if (failed.length) {
        for (const item of failed) console.error('[WI] Could not update a lorebook link', item.label, item.reason);
        reportFailures(from, to, failed);
    } else if (moved) {
        const frame = to === null
            ? translate('Links to the deleted lorebook removed: ${0}.', 'scoped.lorebook_cleanup.removed_links', { fallbackKey: 'Removed ${0} link(s) to the deleted lorebook.' })
            : translate('Links moved: ${0}. Destination: ‘${1}’.', 'scoped.lorebook_cleanup.moved_links', { fallbackKey: 'Moved ${0} link(s) to \'${1}\'.' });
        const message = formatInterfaceSlots(frame, i18n, moved, to);
        toastr.success(message)?.find?.('.toast-message').attr('data-i18n-ignore', '');
    }
    return { moved, failed };
}

/** Links a closed story that links nothing. Answers with the lorebook it links then; a story that is gone has none. */
async function linkClosedStory(id, name) {
    try {
        return (await storyRequest('lorebook', { id, from: '', to: name })).lorebook;
    } catch (error) {
        if (error.status === 404) return '';
        throw error;
    }
}

/** Every link to a lorebook, in a shape that can be written back later. Empty lists are left out. */
async function collectLorebookLinks(name, { global = false } = {}) {
    const { getConversationStore } = await import('./neconyan-conversation/context.js');
    const exclusions = getCardEntryExclusionStore();
    const chats = (await listChats()).filter(item => item?.file_id && (item.avatar || item.group) && rewriteChatLorebook(item.chat_metadata, name, null).changed)
        .map(item => ({ file_id: String(item.file_id), ...(item.group ? { group: String(item.group) } : { avatar: item.avatar }) }));
    const links = {
        cards: planCardLinkRewrites(characters, name, null).map(plan => plan.avatar),
        extraBooks: rewriteCharLore(world_info.charLore, name, null).cards,
        personas: planPersonaLorebookRewrites({ active: '', descriptions: power_user.persona_descriptions ?? {}, avatar: '' }, name, null)?.avatars ?? [],
        exclusions: exclusions.cards.map(({ avatar, entries }) => ({ avatar, entries: entries.filter(entry => entry.book === name) })).filter(card => card.entries.length),
        conversations: rewriteConversationOverrides(structuredClone(getConversationStore()), name, null),
        chats,
        stories: (await storiesLinking(name)).map(({ id, title }) => ({ id, title })),
    };
    return { ...Object.fromEntries(Object.entries(links).filter(([, list]) => list.length)), ...(global ? { global: true } : {}) };
}

/** Keeps the links with the lorebook in the Litterbox, just before they are removed. The delete stands either way. */
export async function rememberLorebookLinks(id, name, options) {
    try {
        const lorebookLinks = await collectLorebookLinks(name, options);
        if (Object.keys(lorebookLinks).length) await litterboxRequest('/annotate', { id, linked: { lorebookLinks } });
    } catch (error) {
        console.error('[WI] The links to a deleted lorebook could not be kept', error);
        toastr.warning(t`The lorebook is in the Litterbox, but its links could not be recorded. After a restore you will need to link it again.`);
    }
}

/**
 * Links a restored lorebook again wherever nothing else took its place. Nothing newer is replaced.
 * @returns {Promise<string[]>} What was left alone because it uses another lorebook now
 */
export async function restoreLorebookLinks(name, links) {
    const taken = [];
    const { getConversationStore } = await import('./neconyan-conversation/context.js');
    const { flushConversationStore, refreshConversationStore } = await import('./neconyan-conversation/store-sync.js');
    const steps = [
        ...(links.cards ?? []).map(avatar => ({ label: avatar, run: () => {
            const card = characters.find(character => character.avatar === avatar);
            const current = card?.data?.extensions?.world;
            if (!card || current === name) return;
            if (current) return void taken.push(card.name);
            return rewriteCard({ avatar, update: { extensions: { world: name } } });
        } })),
        { label: t`extra lorebooks of characters`, run: async () => {
            for (const filename of links.extraBooks ?? []) {
                if (!characters.some(character => character.avatar === `${filename}.png`)) continue;
                const entry = world_info.charLore?.find(item => item.name === filename);
                if (entry) entry.extraBooks = [...new Set([...(entry.extraBooks ?? []), name])];
                else world_info.charLore = [...(world_info.charLore ?? []), { name: filename, extraBooks: [name] }];
            }
        } },
        { label: translate('personas', 'scoped.lorebook_cleanup.personas'), run: () => {
            for (const avatar of links.personas ?? []) {
                const descriptor = power_user.persona_descriptions?.[avatar];
                if (!descriptor || descriptor.lorebook === name) continue;
                if (descriptor.lorebook) {
                    taken.push(power_user.personas?.[avatar] || avatar);
                    continue;
                }
                descriptor.lorebook = name;
                if (avatar === user_avatar) {
                    power_user.persona_description_lorebook = name;
                    showPersonaLorebook(true);
                }
            }
        } },
        { label: t`excluded entries of characters`, run: () => updateCardEntryExclusions(store => (links.exclusions ?? []).reduce((next, { avatar, entries }) => {
            if (!characters.some(character => character.avatar === avatar)) return next;
            return setCardEntryExclusions(next, avatar, [...getCardEntryExclusions(next, avatar).filter(entry => entry.book !== name), ...entries]);
        }, store)) },
        { label: t`Conversation lorebook overrides`, run: async () => {
            if (!links.conversations?.length) return;
            await refreshConversationStore();
            const store = getConversationStore();
            let changed = false;
            for (const key of links.conversations) {
                const settings = store.characters?.[key]?.settings;
                if (!settings || settings.lorebook_override === name) continue;
                if (settings.lorebook_override) taken.push(translate('a Conversation', 'scoped.lorebook_links.conversation'));
                else {
                    settings.lorebook_override = name;
                    changed = true;
                }
            }
            if (changed && !await flushConversationStore()) throw new Error(t`The Conversation settings could not be saved.`);
        } },
        ...(links.chats ?? []).map(item => ({ label: formatLocaleSlots(translate('chat ${0}', 'scoped.lorebook_links.chat'), item.file_id), run: async () => {
            const plan = header => {
                if (header[METADATA_KEY] && header[METADATA_KEY] !== name) taken.push(formatLocaleSlots(translate('the chat ${0}', 'scoped.lorebook_links.the_chat'), item.file_id));
                return { changed: !header[METADATA_KEY], value: name };
            };
            if (!isOpenChat(item)) return linkClosedChat(item, plan);
            if (!plan(chat_metadata).changed) return;
            await linkOpenChat(name);
        } })),
        ...(links.stories ?? []).map(({ id, title }) => ({ label: storyLabel(title), run: async () => {
            const open = isOpenStory(id);
            const current = open ? chat_metadata[METADATA_KEY] : await linkClosedStory(id, name);
            if (current && current !== name) taken.push(storyLabel(title));
            else if (open && !current) await linkOpenChat(name);
        } })),
    ];
    const { failed } = await runLorebookLinkSteps(steps);
    for (const item of failed) console.error('[WI] Could not restore a lorebook link', item.label, item.reason);
    if (links.global) {
        if (!selected_world_info.includes(name)) selected_world_info.push(name);
        // After a reload the settings hold their own copy of the list, and the save that follows reads that copy.
        Object.assign(world_info, { globalSelect: selected_world_info });
    }
    return [...taken, ...failed.map(item => item.label)];
}
