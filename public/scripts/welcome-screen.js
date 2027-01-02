import { initializeNeconyanHome, NECONYAN_WHISKERS } from './neconyan-home.js';
import { characters, chat, deleteCharacterChatByName, displayVersion, doNewChat, event_types, eventSource, flushCharacterSaveDebounced, getCharacters, getChatGeneration, getCurrentChatId, getRequestHeaders, getSavedMessageExpression, getThumbnailUrlForViewport, is_send_press, newAssistantChat, openCharacterChat, printCharactersDebounced, renameGroupOrCharacterChat, saveSettings, saveSettingsDebounced, selectCharacterById, setActiveCharacter, setActiveGroup, system_avatar, this_chid } from '../script.js';
import { deleteGroupChatByName, getGroupAvatar, groups, is_group_generating, openGroupById, openGroupChat, selected_group } from './group-chats.js';
import { extension_settings } from './extensions.js';
import { getCurrentLocale, t, translate } from './i18n.js';
import { confirmDelete } from './litterbox-policy.js';
import { formatInterfaceCount, formatLocaleSlots } from './localization-format.js';
import { uiText } from './ui-text.js';
import { shownError } from './shown-error.js';
import { getCurrentUserHandle } from './user.js';

import { isIOSWebKitPlatform } from './mobile-send-button.js';
import { power_user } from './power-user.js';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { renderTemplateAsync } from './templates.js';
import { syncNeconyanAssistantTools } from './neconyan-assistant-tools.js';
import { clearHomePersonaChoice } from './scratchpad/home-persona.js';

import { accountStorage } from './util/AccountStorage.js';
import { getAssistantGender, getAssistantTourSrc, setAssistantGender } from './neconyan-assistant-art.js';
import { clamp, escapeHtml, flashHighlight, getSortableDelay, isElementInViewport, sortMoments, timestampToMoment } from './utils.js';
import { revealChat, revealUi } from './ui-motion.js';
import { createForegroundRefreshCoalescer } from './mobile-shell-lifecycle/index.js';
import { applySimpleMode, getSimpleModePreference, isSimpleModeEnabled, setSimpleModeEnabled, SIMPLE_MODE_CLASS, SIMPLE_MODE_EVENT, SIMPLE_MODE_RAIL_LABELS } from './neconyan-simple-mode.js';
import { KAMIGE_MAKER_NAME } from './kamige-name.js';

const assistantAvatarKey = 'assistant';
const assistantVariantKey = 'neconyanAssistantVariant';
const pinnedChatsKey = 'pinnedChats';

const tutorialStatusKey = 'NeconyanTutorialStatus.v1';
const tutorialIndexKey = 'NeconyanTutorialIndex.v1';
const tutorialHiddenKey = 'NeconyanTutorialHidden.v1';
// Only new accounts carry this marker ('ask' until Miso, Taro and Nori are installed).
const assistantSeedKey = 'NeconyanAssistantSeed.v1';
const welcomePanelModeKey = 'WelcomePage_PanelMode';
const assistantsCollapsedKey = 'WelcomePage_AssistantsCollapsed';
const homeCharactersCollapsedKey = 'WelcomePage_HomeCharactersCollapsed';

let activeTutorialPanel = null;
let welcomeRequestId = 0;
let assistantCatalogPromise = null;
let assistantSelectionPending = false;
let assistantSeedPromise = null;
let homeCharacterCatalogPromise = null;
let homeCharacterSelectionPending = false;
let homeCharacterOpenPromise = null;

// Home and the rail can ask for the same recent list during startup. Share only
// the request already in flight; once it completes, the next consumer fetches
// fresh data. No completed browser cache and no time-based expiry.
let recentChatsInFlight = null;

const AGENT_MESSAGE_EXTRA_KEY = 'inChatAgents';
const AGENT_PROMPT_TRANSFORM_HISTORY_KEY = 'inChatAgentTransformHistory';

const WELCOME_TUTORIAL_STEPS = Object.freeze([
    { speaker: 'Miso', image: 'img/neconyan/tour/tour-01-miso-connect.webp?v=20260916-assistants', title: 'First paws: connect a model', body: 'Meowlcome~! Before anything else, you need something, that LLM thing, to connect to Neconyan before you can get to talk. This still feels like magic to me, I get so excited every single time!\nCheck **Connections** to select a provider and paste your key in after deciding on the backend.', hint: 'Take your time finding the key! I once waited forty minutes waiting for the train at the other side, so… hehe. Tell me if it connects, I wanna cheer!', actions: [{ label: 'Open connections', type: 'open-tab', value: 'left:api' }] },
    { speaker: 'Miso', image: 'img/neconyan/tour/tour-02-miso-characters.webp?v=20260916-assistants', title: 'Meet your chat pal', body: 'Now, who are we meeting? This is my favourite part, honestly! Create a character or import one, then choose Open chat, and if a line on the card reads wrong later, Edit card is where you change what is written on it.', hint: 'Taro, Nori and I can draft a card or suggest an edit when your model supports tools, but we ask first and you approve every change; nothing is saved until you say so. I will still be excited about it, but I will wait until you say the magic word yes!', actions: [{ label: 'Open characters', type: 'open-characters-menu' }, { label: 'Try a temporary chat', type: 'open-temporary-chat' }] },
    { speaker: 'Taro', image: 'img/neconyan/tour/tour-03-taro-modes.webp?v=20260916-assistants', title: 'Modes', body: 'Use Home to switch between Roleplay, Conversation, Meower, Meownuscript, Boxes & Kitties and Kamige™ Maker.', hint: 'Switch whenever you like, because your draft survives the move; I expected it to, and then I checked, which is the order I prefer, and the order matters purr me. … Tell me that was funny.', actions: [{ label: 'Use Roleplay', type: 'open-roleplay' }, { label: 'Open Conversation', type: 'open-conversation' }, { label: 'Open Meower', type: 'open-meower' }, { label: 'Open Meownuscript', type: 'open-story' }] },
    { speaker: 'Nori', image: 'img/neconyan/tour/tour-04-nori-lorebooks.webp?v=20260916-assistants', title: 'A purrfect place for every detail', body: 'That side character with the terrible secret deserves an address, so make a lorebook, then add entries with the keywords that should pull them into a scene; folders are how you find them again once the pile grows.', hint: 'Back to library keeps your draft, and deleting a folder drops its books into Unfiled rather than the bin, so the character is out of my paper pile but still in the story. I would claim I invented libraries, but I am lying; the pile was here first.', actions: [{ label: 'Open lorebooks', type: 'open-tab', value: 'characters:world-info' }] },
    { speaker: 'Taro', image: 'img/neconyan/tour/tour-05-taro-agents.webp?v=20260916-assistants', title: 'Give Agents a paw', body: 'Each agent has a job you specify, or pick a built-in one created by our maker. I’m paw-sitive this will improve your roleplaying and writing experience. Check for any agents you might like, transfer the trackers to Companion if you so wish… just make sure to leave me some fish.', hint: '… Okay, I can explain better. They can change your reply or run alongside the generation as extra context. Happy, hmm?', actions: [{ label: 'Open agents', type: 'open-tab', value: 'left:agents' }, { label: 'Model presets', type: 'open-tab', value: 'left:presets' }] },
    { speaker: 'Nori', image: 'img/neconyan/tour/tour-06-nori-extensions.webp?v=20260916-assistants', title: 'Find your extra tools', body: 'Neconyan has its own included tools and extensions. You can see ‘em in the sidebar, no problem. The third-party extensions you install are in Extensions. Wow, who’da thunk?', hint: 'Make sure to check first if any of the bundled tools fit your purpose before scouring around for others. I’m territorial, you know… hehe, kidding!', actions: [{ label: 'Open extensions', type: 'open-tab', value: 'right:extensions' }] },
    { speaker: 'Miso', image: 'img/neconyan/tour/tour-07-miso-home.webp?v=20260916-assistants', title: 'Make yourself at home', body: 'Come in properly and put your cup down!\nCheck the Appearance for ways to, well, you guessed it, change the look of Neconyan. Don’t worry, you can change it any time!\nIf you want the kitty and the ears to stop moving, make sure to check Reduced Motion.', hint: 'What’s your favourite colour? Mine’s orange! Maybe we can match~?', actions: [{ label: 'Open appearance', type: 'open-tab', value: 'right:settings' }] },
    { speaker: 'Taro', image: 'img/neconyan/tour/tour-08-taro-sampling.webp?v=20260916-assistants', title: 'Find it, then fine-tune it', body: 'Change one setting, then look at what happened before you change the next. Search finds a control by name, and Sampling shows which settings your provider and model will actually accept.', hint: 'Turning every slider at once is a poor experiment, however satisfying, because you learn nothing about which one helped. Your saved sampler values stay put when you switch models.', actions: [{ label: 'Search settings', type: 'open-global-search' }, { label: 'Open sampling', type: 'open-tab', value: 'left:sampling' }] },
    { speaker: 'Miso, Taro and Nori', title: 'We’re here to help!', body: 'Got a question about Neconyan or anything else? Ask us in **Scratchpad**. You can replay this tour any time from Home → Home layout.', ending: true, actions: [{ label: 'Ask in Scratchpad', type: 'open-scratchpad' }] },
]);

// Simple Mode is three steps: connect, meet a character, say hello.
const SIMPLE_TUTORIAL_STEPS = Object.freeze([
    { speaker: 'Miso', image: 'img/neconyan/tour/tour-01-miso-connect.webp?v=20260916-assistants', title: 'First paws: connect a model', body: 'Meowlcome~! A character needs an AI model to talk with, so that comes first. Open **Connections**, pick your provider, paste your key, choose a model, then press Connect.', hint: 'No key yet? OpenRouter can sign you in from that page. Press Test Message when you are done and tell me if it worked, I wanna cheer!', actions: [{ label: 'Open connections', type: 'open-tab', value: 'left:api' }] },
    { speaker: 'Miso', image: 'img/neconyan/tour/tour-02-miso-characters.webp?v=20260916-assistants', title: 'Meet your chat pal', body: 'Open **Characters** to see who is home; on a new account Taro, Nori and I are already there. Want somebody new? **Find characters** searches card sites and adds one in a tap.', hint: 'Got a card file or a link from somewhere else? Home → Import a character takes those.', actions: [{ label: 'Open characters', type: 'open-characters-menu' }, { label: 'Find characters', type: 'find-characters' }] },
    { speaker: 'Miso, Taro and Nori', title: 'Say hello!', body: 'Pick a character, press Open chat and send a message. That’s the whole recipe! When a chat gets long, the LLM writes down what happened; **Memory** in the sidebar shows it.\nWant more? **Show all features** in the sidebar brings everything back.\nGot a question about Neconyan or anything else? Ask us in **Scratchpad**.', ending: true, actions: [{ label: 'Ask in Scratchpad', type: 'open-scratchpad' }] },
]);

const SIMPLE_MODE_QUESTION_STEP = Object.freeze({
    speaker: 'Nori',
    image: 'img/neconyan/tour/tour-06-nori-extensions.webp?v=20260916-assistants',
    title: 'Want to keep things simple?',
    body: 'Neconyan has a lot of buttons. Like, a lot. **Simple Mode** keeps the chat, your characters and Persona, Find characters, a short Connections page, Memory, presets, lorebooks, Agents, Notebooks and the Scratchpad, and tucks the rest away.',
    hint: 'Change your mind any time in Settings → Layout.',
});

const ASSISTANT_MEETING_STEP = Object.freeze({
    speaker: 'Miso, Taro and Nori',
    title: 'Who would you like to meet?',
    body: 'Hi~! We are Miso, Taro and Nori, and we live here. Pick how each of us looks, and we will move into your character list so there is always somebody to talk to.',
    hint: 'Changed your mind? Home → Choose an assistant lets you pick again any time.',
});

const ASSISTANT_MEETING_GUIDES = Object.freeze([
    ['miso', WELCOME_TUTORIAL_STEPS[1]],
    ['taro', WELCOME_TUTORIAL_STEPS[2]],
    ['nori', WELCOME_TUTORIAL_STEPS[5]],
]);

function getActiveTutorialSteps() {
    return isSimpleModeEnabled() ? SIMPLE_TUTORIAL_STEPS : WELCOME_TUTORIAL_STEPS;
}

const WELCOME_PANEL_MODES = Object.freeze({
    full: 'full',
    compact: 'compact',
    list: 'list',
});
const NECONYAN_WORKSPACE_MODES = Object.freeze([
    Object.freeze({ id: 'roleplay', label: 'Roleplay', icon: 'fa-masks-theater' }),
    Object.freeze({ id: 'conversation', label: 'Conversation', icon: 'fa-comments' }),
    Object.freeze({ id: 'meower', label: 'Meower', icon: 'fa-paw' }),
    Object.freeze({ id: 'story', label: 'Meownuscript', icon: 'fa-feather-pointed' }),
    Object.freeze({ id: 'boxes-and-kitties', label: 'Boxes & Kitties', icon: 'fa-dice-d20' }),
    Object.freeze({ id: 'kamige-maker', label: KAMIGE_MAKER_NAME, icon: 'fa-book-open-reader' }),
]);
/* The Home mode picker marks these modes 'New'; empty the list once the launch highlight retires. */
const NECONYAN_HOME_NEW_MODES = Object.freeze(['boxes-and-kitties', 'kamige-maker']);
let neconyanHomeModesCount = 0;
const recentChatsSettingsKey = 'recentChatsSettings';

const DEFAULT_MAX_DISPLAYED = 15;
const DEFAULT_COLLAPSED_DISPLAYED = 3;
const HOME_REQUEST_TIMEOUT_MS = 30000;

/**
 * Gets the current recent chats settings from account storage.
 * @returns {{ maxDisplayed: number, collapsedDisplayed: number }}
 */
function getRecentChatsSettings() {
    const value = accountStorage.getItem(recentChatsSettingsKey);
    if (value) {
        try {
            const parsed = JSON.parse(value);
            return {
                maxDisplayed: Math.max(1, parseInt(parsed.maxDisplayed) || DEFAULT_MAX_DISPLAYED),
                collapsedDisplayed: Math.max(1, parseInt(parsed.collapsedDisplayed) || DEFAULT_COLLAPSED_DISPLAYED),
            };
        } catch {
            // Ignore parse errors
        }
    }
    return { maxDisplayed: DEFAULT_MAX_DISPLAYED, collapsedDisplayed: DEFAULT_COLLAPSED_DISPLAYED };
}

/**
 * Saves recent chats settings to account storage.
 * @param {{ maxDisplayed: number, collapsedDisplayed: number }} settings
 */
function saveRecentChatsSettings(settings) {
    accountStorage.setItem(recentChatsSettingsKey, JSON.stringify(settings));
    invalidateRecentChats();
}

/**
 * @typedef {Pick<RecentChat, 'group' | 'avatar' | 'file_name' | 'is_conversation' | 'conversation_branch_id'>} PinnedChat
 */

/**
 * Manages pinned chat storage and operations.
 */
class PinnedChatsManager {
    /** @type {Record<string, PinnedChat> | null} */
    static #cachedState = null;

    /**
     * Initializes the cached state from storage.
     * Should be called once on app init.
     */
    static init() {
        this.#cachedState = this.#loadFromStorage();
    }

    /**
     * Loads state from storage.
     * @returns {Record<string, PinnedChat>}
     */
    static #loadFromStorage() {
        const pinnedState = /** @type {Record<string, PinnedChat>} */ ({});
        const value = accountStorage.getItem(pinnedChatsKey);
        if (value) {
            try {
                Object.assign(pinnedState, JSON.parse(value));
            } catch (error) {
                console.warn('Failed to parse pinned chats from storage.', error);
            }
        }
        return pinnedState;
    }

    /**
     * Generates a key for pinned chat storage.
     * @param {Partial<RecentChat>} recentChat Recent chat data
     * @returns {string} Key for pinned chat storage
     */
    static getKey(recentChat) {
        if (recentChat.is_conversation && recentChat.conversation_branch_id) {
            const ownerKey = recentChat.group ? `group_${recentChat.group}` : `char_${recentChat.avatar || ''}`;
            return `conversation_${ownerKey}_branch_${recentChat.conversation_branch_id}`;
        }
        return `${recentChat.group ? 'group_' + recentChat.group : ''}${recentChat.avatar ? 'char_' + recentChat.avatar : ''}_${recentChat.file_name}`;
    }

    /**
     * Gets the pinned chat state from cache.
     * @returns {Record<string, PinnedChat>}
     */
    static getState() {
        if (this.#cachedState === null) {
            this.#cachedState = this.#loadFromStorage();
        }
        return this.#cachedState;
    }

    /**
     * Saves the pinned chat state to storage and updates cache.
     * @param {Record<string, PinnedChat>} state The state to save
     */
    static #saveState(state) {
        this.#cachedState = state;
        accountStorage.setItem(pinnedChatsKey, JSON.stringify(state));
        invalidateRecentChats();
    }

    /**
     * Checks if a chat is pinned.
     * @param {RecentChat} recentChat Recent chat data
     * @returns {boolean} True if the chat is pinned, false otherwise
     */
    static isPinned(recentChat) {
        const pinKey = this.getKey(recentChat);
        const pinState = this.getState();
        return pinKey in pinState;
    }

    /**
     * Toggles the pinned state of a chat.
     * @param {RecentChat} recentChat Recent chat data
     * @param {boolean} pinned New pinned state
     */
    static toggle(recentChat, pinned) {
        const pinKey = this.getKey(recentChat);
        const pinState = { ...this.getState() };
        if (pinned) {
            pinState[pinKey] = {
                group: recentChat.group,
                avatar: recentChat.avatar,
                file_name: recentChat.file_name,
                is_conversation: recentChat.is_conversation,
                conversation_branch_id: recentChat.conversation_branch_id,
            };
        } else {
            delete pinState[pinKey];
        }
        this.#saveState(pinState);
    }

    /**
     * Removes a deleted chat from pinned storage.
     * @param {{ avatar?: string, group?: string, fileName: string }} chat Chat identity
     */
    static removeDeleted({ avatar = '', group = '', fileName }) {
        const pinState = { ...this.getState() };
        const normalizedFileName = String(fileName).replace(/\.jsonl$/i, '');
        let changed = false;

        for (const [key, pinnedChat] of Object.entries(pinState)) {
            if (pinnedChat.is_conversation) {
                continue;
            }
            const pinnedFileName = String(pinnedChat.file_name || '').replace(/\.jsonl$/i, '');
            const matchesOwner = group
                ? String(pinnedChat.group || '') === String(group)
                : String(pinnedChat.avatar || '') === String(avatar);
            if (pinnedFileName === normalizedFileName && matchesOwner) {
                delete pinState[key];
                changed = true;
            }
        }

        if (changed) {
            this.#saveState(pinState);
        }
    }

    /**
     * Removes one exact chat from pinned storage.
     * @param {RecentChat} recentChat Recent chat data
     */
    static remove(recentChat) {
        const pinKey = this.getKey(recentChat);
        const pinState = { ...this.getState() };
        if (!(pinKey in pinState)) {
            return;
        }
        delete pinState[pinKey];
        this.#saveState(pinState);
    }

    /**
     * Migrates pinned state when a chat is renamed.
     * @param {Partial<RecentChat>} recentChat Recent chat data (with original file_name)
     * @param {string} newFileName New file name after rename
     */
    static rename(recentChat, newFileName) {
        const oldKey = this.getKey(recentChat);
        const pinState = { ...this.getState() };
        if (!(oldKey in pinState)) {
            return;
        }
        const updatedChat = { ...recentChat, file_name: newFileName };
        const newKey = this.getKey(updatedChat);
        pinState[newKey] = {
            ...pinState[oldKey],
            group: recentChat.group,
            avatar: recentChat.avatar,
            file_name: newFileName,
        };
        if (oldKey !== newKey) {
            delete pinState[oldKey];
        }
        this.#saveState(pinState);
    }

    /**
     * Gets all pinned chats.
     * @returns {PinnedChat[]}
     */
    static getAll() {
        const pinState = this.getState();
        return Object.values(pinState).filter(pinnedChat => !pinnedChat.is_conversation);
    }
}

export function getPermanentAssistantAvatar() {
    const avatar = accountStorage.getItem(assistantAvatarKey);
    return characters.some(character => character.avatar === avatar) ? avatar : null;
}

function getPermanentAssistantVariant() {
    const variant = accountStorage.getItem(assistantVariantKey);
    return typeof variant === 'string' && variant ? variant : null;
}

function normalizeAssistantCatalog(payload) {
    if (!Array.isArray(payload?.personalities)) return [];
    return payload.personalities.map(personality => ({
        id: String(personality?.id || ''),
        name: String(personality?.name || ''),
        role: String(personality?.role || ''),
        summary: String(personality?.summary || ''),
        variants: Array.isArray(personality?.variants) ? personality.variants.map(variant => {
            const installed = Array.isArray(variant?.installed)
                ? variant.installed.filter(record => record?.avatar)
                    .sort((left, right) => Number(left.version || 0) - Number(right.version || 0))
                : [];
            const hasCurrentCopy = installed.some(record => Number(record.version) >= Number(variant?.bundledVersion));
            const update = hasCurrentCopy ? null : installed.find(record => record.updateAvailable) || null;
            return {
                id: String(variant?.id || ''),
                gender: String(variant?.gender || 'neutral'),
                pronouns: String(variant?.pronouns || ''),
                portrait: String(variant?.portrait || ''),
                installedAvatar: update?.avatar || '',
                updateAvailable: Boolean(update),
                bundledVersion: Number(variant?.bundledVersion || 0),
            };
        }).filter(variant => variant.id && variant.portrait) : [],
    })).filter(personality => personality.id && personality.name && personality.variants.length);
}

function fetchAssistantCatalog({ retry = false } = {}) {
    if (retry) assistantCatalogPromise = null;
    assistantCatalogPromise ??= fetch('/api/characters/assistants', { headers: getRequestHeaders(), signal: AbortSignal.timeout(HOME_REQUEST_TIMEOUT_MS) })
        .then(response => {
            if (!response.ok) throw new Error(`Assistant catalog request failed: ${response.status}`);
            return response.json();
        })
        .then(normalizeAssistantCatalog)
        .catch(error => {
            console.warn('Neconyan assistant catalog unavailable.', error);
            return null;
        });
    return assistantCatalogPromise;
}

function normalizeHomeCharacterCatalog(payload) {
    if (!Array.isArray(payload?.characters)) return [];
    return payload.characters.map(character => ({
        id: String(character?.id || ''),
        version: String(character?.version || ''),
        name: String(character?.name || ''),
        creator: String(character?.creator || ''),
        tagline: String(character?.tagline || ''),
        summary: String(character?.summary || ''),
        tags: Array.isArray(character?.tags) ? character.tags.map(tag => String(tag || '').trim()).filter(Boolean) : [],
        alternateGreetingCount: Number.isInteger(character?.alternateGreetingCount) ? character.alternateGreetingCount : 0,
        purrksCount: Number.isInteger(character?.purrksCount) ? character.purrksCount : 0,
        lorebookName: String(character?.lorebookName || ''),
        lorebookEntryCount: Number.isInteger(character?.lorebookEntryCount) ? character.lorebookEntryCount : 0,
        portrait: String(character?.portraitUrl || character?.portrait || ''),
        installedAvatar: typeof character?.installedAvatar === 'string'
            ? character.installedAvatar
            : (typeof character?.installed?.avatar === 'string' ? character.installed.avatar : ''),
    })).filter(character => character.id && character.name && character.portrait);
}

function fetchHomeCharacterCatalog({ retry = false } = {}) {
    if (retry) homeCharacterCatalogPromise = null;
    homeCharacterCatalogPromise ??= fetch('/api/characters/home', { headers: getRequestHeaders(), signal: AbortSignal.timeout(HOME_REQUEST_TIMEOUT_MS) })
        .then(response => {
            if (!response.ok) throw new Error(`Home character catalog request failed: ${response.status}`);
            return response.json();
        })
        .then(normalizeHomeCharacterCatalog)
        .catch(error => {
            console.warn('Neconyan home character catalog unavailable.', error);
            return [];
        });
    return homeCharacterCatalogPromise;
}

function isWelcomePanelMode(mode) {
    return Object.values(WELCOME_PANEL_MODES).includes(mode);
}

function getWelcomePanelMode() {
    const storedMode = getWelcomeUiPreference(welcomePanelModeKey) || WELCOME_PANEL_MODES.full;
    return isWelcomePanelMode(storedMode) ? storedMode : WELCOME_PANEL_MODES.full;
}

function getWelcomeUiPreference(key) {
    const accountValue = accountStorage.getItem(key);
    if (accountValue !== null || key === tutorialStatusKey || key === tutorialIndexKey || key === tutorialHiddenKey) {
        return accountValue;
    }

    try {
        const localValue = globalThis.localStorage?.getItem(key) ?? null;

        if (localValue !== null) {
            accountStorage.setItem(key, localValue);
            return localValue;
        }
    } catch {
        // Fall through to the account-backed preference.
    }

    return accountStorage.getItem(key);
}

function setWelcomeUiPreference(key, value) {
    const stringValue = String(value);
    accountStorage.setItem(key, stringValue);
    if (key === tutorialStatusKey || key === tutorialIndexKey || key === tutorialHiddenKey) return;

    try {
        globalThis.localStorage?.setItem(key, stringValue);
    } catch {
        // Ignore storage access failures and keep the account-backed preference.
    }
}

function restoreWelcomeUiPreference(key, value) {
    if (value === null || value === undefined) {
        accountStorage.removeItem(key);
        try {
            globalThis.localStorage?.removeItem(key);
        } catch {
            // Ignore storage access failures and keep the account-backed preference.
        }
        return;
    }

    setWelcomeUiPreference(key, value);
}

function buildWelcomeTemplateData(chats, assistantPersonalities = null, homeCharacters = null) {
    const welcomePanelMode = getWelcomePanelMode();
    const conversationStage = document.getElementById('sb_conversation_stage');
    const hasActiveConversation = document.getElementById('sheld')?.dataset.sbConversationMode === 'on'
        && conversationStage instanceof HTMLElement
        && !conversationStage.hidden;
    const hasActiveChat = getCurrentChatId() !== undefined || Boolean(document.querySelector('#chat .mes')) || hasActiveConversation;
    const assistantVariant = getPermanentAssistantVariant();
    const pickerPersonalities = Array.isArray(assistantPersonalities)
        ? assistantPersonalities.map(personality => ({
            ...personality,
            genderLegend: t`${personality.name} gender`,
            portraitAlt: t`${personality.name} assistant portrait`,
            scratchpadAriaLabel: t`Ask ${personality.name} in Scratchpad`,
            variants: personality.variants.map(variant => {
                const label = assistantGenderLabel(variant.gender);
                return { ...variant, label, updateAriaLabel: t`Install updated ${personality.name} (${label}) copy`, selected: variant.gender === getAssistantGender(personality.id) };
            }),
            initialPortrait: personality.variants.find(variant => variant.gender === getAssistantGender(personality.id))?.portrait || '',
        }))
        : assistantPersonalities;
    const featuredHomeCharacters = Array.isArray(homeCharacters) && homeCharacters.length
        ? homeCharacters.map(character => ({
            ...character,
            displayTags: character.tags.slice(0, 6),
            tagsAriaLabel: t`Character tags`,
            lorebookSummary: character.lorebookName && character.lorebookEntryCount > 0
                ? t`${character.lorebookName} (${character.lorebookEntryCount} entries)`
                : character.lorebookName,
            purrksSummary: character.purrksCount > 0 ? formatInterfaceCount('catelier_purrks', character.purrksCount, { translate, getCurrentLocale }) : '',
            greetingsSummary: character.alternateGreetingCount > 0 ? formatLocaleSlots(translate('${0} greetings', 'scoped.home.greetings'), character.alternateGreetingCount + 1) : '',
            portraitAlt: formatLocaleSlots(translate('${0} portrait', 'scoped.home.portrait'), character.name),
            openLabel: t`Open ${character.name}`,
            openAriaLabel: t`Open ${character.name} in Roleplay`,
        }))
        : null;

    return {
        // The open button's caption is built here with t (key 'Open ${0}'), so its span can be marked as holding names.
        chats: chats.map(chat => ({ ...chat, open_label: t`Open ${`${chat.char_name}: ${chat.chat_name}`}` })),
        assistantPersonalities: pickerPersonalities,
        homeCharacters: featuredHomeCharacters,
        assistantVariant,
        empty: !chats.length,
        hasActiveChat,
        version: displayVersion,
        more: chats.length > getRecentChatsSettings().collapsedDisplayed,
        welcomePanelMode,
        assistantsCollapsed: getWelcomeUiPreference(assistantsCollapsedKey) === 'true',
        homeCharactersCollapsed: getWelcomeUiPreference(homeCharactersCollapsedKey) === 'true',
        welcomePanelFull: welcomePanelMode === WELCOME_PANEL_MODES.full,
        welcomePanelCompact: welcomePanelMode === WELCOME_PANEL_MODES.compact,
        welcomePanelListOnly: welcomePanelMode === WELCOME_PANEL_MODES.list,
        separateAgentRecentChats: shouldSeparateAgentRecentChats(),
    };
}

async function highlightLaunchpadItem(extensionId) {
    return Boolean(extensionId) && openShellTab('right:extensions');
}

globalThis.NeconyanShell = /** @type {any} */ (globalThis.NeconyanShell || {});
globalThis.NeconyanShell.highlightLaunchpadItem = highlightLaunchpadItem;

/**
 * Gets the filter bucket used by the Recent Chats tabs.
 * @param {RecentChat} chat Recent chat data
 * @returns {'agent'|'group'|'conversation'|'individual'}
 */
function getRecentChatType(chat) {
    if (chat.is_agent) {
        return 'agent';
    }

    if (chat.is_group) {
        return 'group';
    }

    if (chat.is_conversation) {
        return 'conversation';
    }

    return 'individual';
}

/**
 * Gets the filter bucket for a rendered Recent Chat item.
 * @param {Element} item Recent chat element
 * @returns {'agent'|'group'|'conversation'|'individual'}
 */
function getRecentChatItemType(item) {
    if (item instanceof HTMLElement && ['agent', 'group', 'conversation', 'individual'].includes(item.dataset.recentChatType || '')) {
        return /** @type {'agent'|'group'|'conversation'|'individual'} */ (item.dataset.recentChatType);
    }

    if (item.classList.contains('agent')) {
        return 'agent';
    }

    if (item.classList.contains('conversation')) {
        return 'conversation';
    }

    if (item.classList.contains('group')) {
        return 'group';
    }

    return 'individual';
}

/**
 * Applies the Recent Chats tab filter and per-filter collapsed state.
 * @param {HTMLElement} root Welcome panel root
 * @param {object} [options] Options
 * @param {boolean} [options.expanded] Whether all chats in the active filter should be shown
 */
function getExpandedRecentChatFilters(root) {
    return new Set((root.dataset.expandedRecentChatFilters || '').split(',').filter(Boolean));
}

function updateRecentChatFilterView(root, { expanded } = {}) {
    const filter = root.dataset.recentChatFilter || 'all';
    const expandedFilters = getExpandedRecentChatFilters(root);
    if (typeof expanded === 'boolean') {
        if (expanded) {
            expandedFilters.add(filter);
        } else {
            expandedFilters.delete(filter);
        }
        root.dataset.expandedRecentChatFilters = [...expandedFilters].join(',');
    }
    const filterExpanded = expandedFilters.has(filter);
    const chatItems = Array.from(root.querySelectorAll('.recentChat'));
    const { collapsedDisplayed } = getRecentChatsSettings();
    let matchingCount = 0;

    chatItems.forEach((chatItem) => {
        const chatType = getRecentChatItemType(chatItem);
        const matchesFilter = filter === 'all' || chatType === filter;
        const hiddenByLimit = matchesFilter && !filterExpanded && matchingCount >= collapsedDisplayed;

        if (matchesFilter) {
            matchingCount++;
        }

        chatItem.classList.toggle('recentChatFiltered', !matchesFilter);
        chatItem.classList.toggle('hidden', hiddenByLimit);
    });

    root.querySelectorAll('[data-recent-chat-empty-state="filtered"]').forEach((emptyState) => {
        emptyState.classList.toggle('displayNone', filter === 'all' || matchingCount > 0 || chatItems.length === 0);
    });

    root.querySelectorAll('button.showMoreChats').forEach((button) => {
        const hasMoreChats = matchingCount > collapsedDisplayed;
        const expandedAndVisible = filterExpanded && hasMoreChats;
        button.classList.toggle('displayNone', !hasMoreChats);
        button.classList.toggle('rotated', expandedAndVisible);
        button.setAttribute('aria-expanded', String(expandedAndVisible));
        button.textContent = expandedAndVisible ? 'Show fewer chats' : 'Show more chats';
        button.setAttribute('title', expandedAndVisible ? t`Show fewer recent chats` : t`Show more recent chats`);
    });
}

function setRecentChatFilter(root, filter) {
    root.dataset.recentChatFilter = filter;
    root.querySelectorAll('[data-recent-chat-filter]').forEach((button) => {
        const active = button.getAttribute('data-recent-chat-filter') === filter;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    updateRecentChatFilterView(root);
}

function openShellTab(route) {
    // Neconyan: accept historical launcher routes while opening relocated
    // World Info in the Characters panel instead of the old left shell.
    const normalizedRoute = route === 'left:world-info' ? 'characters:world-info' : route;
    const [shellKey, tabId] = String(normalizedRoute || '').split(':');

    if (!shellKey || !tabId) {
        return false;
    }

    if (globalThis.NeconyanShell?.openTab) {
        globalThis.NeconyanShell.openTab(shellKey, tabId);
        return true;
    }

    const fallbackRoute = {
        'left:presets': { selector: '#ai-config-button > .drawer-toggle', shellRoot: '#left-nav-panel' },
        'left:sampling': { selector: '#ai-config-button > .drawer-toggle', shellRoot: '#left-nav-panel', tabId: 'sampling' },
        'left:api': { selector: '#sys-settings-button > .drawer-toggle', shellRoot: '#left-nav-panel' },
        'left:agents': { selector: '#ai-config-button > .drawer-toggle', shellRoot: '#left-nav-panel', tabId: 'agents' },
        'characters:world-info': { selector: '#WI-SP-button > .drawer-toggle' },
        'right:settings': { selector: '#user-settings-button > .drawer-toggle', shellRoot: '#user-settings-block' },
        'right:extensions': { selector: '#extensions-settings-button > .drawer-toggle', shellRoot: '#user-settings-block' },
        'characters:persona': { selector: '#persona-management-button > .drawer-toggle' },
        'right:background': { selector: '#backgrounds-button > .drawer-toggle', shellRoot: '#user-settings-block' },
    }[normalizedRoute];

    if (!fallbackRoute) {
        return false;
    }

    const fallback = document.querySelector(fallbackRoute.selector);
    const shellRoot = fallbackRoute.shellRoot ? document.querySelector(fallbackRoute.shellRoot) : null;
    if (!(shellRoot instanceof HTMLElement) || !shellRoot.classList.contains('openDrawer')) {
        fallback?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    if (fallback && fallbackRoute.tabId) {
        window.requestAnimationFrame(() => {
            document.querySelector(`.sb-shell-tab[data-sb-tab="${fallbackRoute.tabId}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }
    return Boolean(fallback);
}

function focusWelcomeControl(route) {
    globalThis.NeconyanShell?.focusTab?.(route);
}

function focusSendTextarea(sendTextArea, { skipIOS = false } = {}) {
    if (typeof power_user !== 'undefined' && power_user?.auto_focus_chat_input === false) {
        return;
    }
    if (skipIOS && isIOSWebKitPlatform()) {
        return;
    }

    if (sendTextArea instanceof HTMLTextAreaElement) {
        sendTextArea.focus({ preventScroll: true });
    }
}

// Neconyan divergence: suppress the legacy chat shell briefly while Conversation Mode takes over from welcome-screen recent-chat entry points.
const conversationWelcomeOpeningVisibilityKey = 'sbConversationWelcomeOpeningVisibility';

function setConversationWelcomeOpeningSuppressed(suppressed) {
    [document.getElementById('chat'), document.getElementById('form_sheld')].forEach((element) => {
        if (!(element instanceof HTMLElement)) {
            return;
        }

        if (suppressed) {
            if (!(conversationWelcomeOpeningVisibilityKey in element.dataset)) {
                element.dataset[conversationWelcomeOpeningVisibilityKey] = element.style.visibility || 'default';
            }
            element.style.visibility = 'hidden';
            return;
        }

        if (!(conversationWelcomeOpeningVisibilityKey in element.dataset)) {
            return;
        }

        const previousVisibility = element.dataset[conversationWelcomeOpeningVisibilityKey] || 'default';
        element.style.visibility = previousVisibility === 'default' ? '' : previousVisibility;
        delete element.dataset[conversationWelcomeOpeningVisibilityKey];
    });
}

function clearConversationWelcomeOpeningSuppressionAfterRender() {
    const clearSuppression = () => setConversationWelcomeOpeningSuppressed(false);
    if (typeof requestAnimationFrame !== 'function') {
        setTimeout(clearSuppression, 0);
        return;
    }

    requestAnimationFrame(() => requestAnimationFrame(clearSuppression));
}

function setWelcomePanelMode(root, mode, { persist = true } = {}) {
    if (!(root instanceof HTMLElement)) {
        return;
    }

    const safeMode = isWelcomePanelMode(mode) ? mode : WELCOME_PANEL_MODES.full;
    const changed = root.dataset.homePanelMode !== safeMode;

    root.dataset.homePanelMode = safeMode;
    root.classList.toggle('welcomePanel--compact', safeMode === WELCOME_PANEL_MODES.compact);
    root.classList.toggle('welcomePanel--listOnly', safeMode === WELCOME_PANEL_MODES.list);

    // Full Home keeps its layout bar below the hero, so the reader scrolls down to reach it. List Home is
    // shorter and hides the hero, so without this the old offset carries over and starts it part-way down.
    if (changed) {
        root.closest('#neconyan-home-host')?.scrollTo({ top: 0 });
    }

    placeNeconyanHomeModes(root, safeMode);

    root.querySelectorAll('[data-welcome-panel-mode-target]').forEach((button) => {
        const isActive = button.getAttribute('data-welcome-panel-mode-target') === safeMode;
        button.classList.toggle('is-active', isActive);

        if (button instanceof HTMLButtonElement) {
            button.setAttribute('aria-pressed', String(isActive));
        }
    });

    if (persist) {
        setWelcomeUiPreference(welcomePanelModeKey, safeMode);
    }
}

function getNeconyanHomeActiveMode() {
    const mode = globalThis.NeconyanShell?.getActiveMode?.() || document.body?.dataset.neconyanChatMode;
    return NECONYAN_WORKSPACE_MODES.some(entry => entry.id === mode) ? mode : 'roleplay';
}

function createNeconyanHomeModes() {
    const idBase = `neconyan-home-modes-${++neconyanHomeModesCount}`;
    const activeMode = getNeconyanHomeActiveMode();
    const group = document.createElement('div');
    group.className = 'neconyan-home-modes sb-advanced-only';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', `${idBase}-title`);
    const title = document.createElement('h2');
    title.id = `${idBase}-title`;
    title.className = 'neconyan-home-modes-title';
    title.textContent = t`Modes`;
    const grid = document.createElement('div');
    grid.className = 'neconyan-home-modes-grid';

    for (const mode of NECONYAN_WORKSPACE_MODES) {
        const isNew = NECONYAN_HOME_NEW_MODES.includes(mode.id);
        const isActive = mode.id === activeMode;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'welcomeActionButton neconyan-mode-button neconyan-home-mode';
        button.classList.toggle('neconyan-home-mode-new', isNew);
        button.classList.toggle('is-active', isActive);
        button.dataset.action = 'open-home-mode';
        button.dataset.neconyanChatMode = mode.id;
        button.setAttribute('aria-pressed', String(isActive));
        button.setAttribute('aria-labelledby', `${idBase}-${mode.id}`);
        button.innerHTML = `<i class="fa-solid ${mode.icon}" aria-hidden="true"></i><span class="neconyan-home-mode-label"></span>${isNew ? '<span class="neconyan-home-mode-badge"></span>' : ''}<i class="fa-solid fa-check neconyan-home-mode-tick" aria-hidden="true"></i>`;
        const label = button.querySelector('.neconyan-home-mode-label');
        label.id = `${idBase}-${mode.id}`;
        label.textContent = translate(mode.label);
        const badge = button.querySelector('.neconyan-home-mode-badge');
        if (badge) {
            badge.id = `${idBase}-${mode.id}-new`;
            badge.textContent = translate('New', 'scoped.home.new_badge', { fallbackKey: 'New' });
            button.setAttribute('aria-describedby', badge.id);
        }
        grid.appendChild(button);
    }

    group.append(title, grid);
    return group;
}

function placeNeconyanHomeModes(root, mode) {
    const actions = root.querySelector('.neconyan-home-intro > .neconyan-home-actions');
    if (!actions) {
        return;
    }

    const group = root.querySelector('.neconyan-home-modes') || createNeconyanHomeModes();
    const primary = mode === WELCOME_PANEL_MODES.compact ? null : actions.querySelector(':scope > .neconyan-home-primary');
    if (primary) {
        if (primary.nextElementSibling !== group) primary.after(group);
    } else if (actions.lastElementChild !== group) {
        actions.appendChild(group);
    }
}

function bindTourImageFallbacks(panel) {
    if (!(panel instanceof HTMLElement)) return;
    panel.querySelectorAll('img[data-tour-image]').forEach(image => {
        if (!(image instanceof HTMLImageElement) || image.dataset.tourFallbackBound === 'true') return;
        image.dataset.tourFallbackBound = 'true';
        const showFallback = () => {
            image.hidden = true;
            const fallback = image.nextElementSibling;
            if (fallback instanceof HTMLElement) {
                fallback.hidden = false;
                fallback.removeAttribute('aria-hidden');
            }
        };
        image.addEventListener('error', showFallback);
        image.addEventListener('load', () => {
            image.hidden = false;
            if (image.nextElementSibling) image.nextElementSibling.hidden = true;
        });
        if (image.getAttribute('src') && image.complete && image.naturalWidth === 0) showFallback();
    });
}

function setTutorialUiState(panel, index, expanded, { persist = true } = {}) {
    if (!(panel instanceof HTMLElement)) {
        return;
    }

    const safeIndex = clamp(Number.parseInt(index, 10) || 0, 0, getActiveTutorialSteps().length - 1);
    panel.dataset.tutorialIndex = String(safeIndex);
    panel.dataset.tutorialExpanded = String(expanded);
    if (persist) {
        setWelcomeUiPreference(tutorialIndexKey, String(safeIndex));
    }
    syncTutorialCoachmark(panel);
}

function removeTutorialCoachmark() {
    activeTutorialPanel = null;
    document.getElementById('neconyan-tour-coachmark')?.remove();
    document.body.classList.remove('neconyan-tour-active');
    renderPanelLookNotice();
}

// One-time Home note about the Panels release (plan M75 3.6). The shell owns the state; this only draws it.
function renderPanelLookNotice(panel = document.querySelector('#neconyan-home-host .welcomePanel') || document.querySelector('.welcomePanel')) {
    const notice = window.NeconyanShell?.getPanelLookNotice?.() ?? null;
    const blocked = document.body.classList.contains('neconyan-tour-active');
    document.querySelectorAll('.neconyan-panels-notice').forEach((card) => {
        if (!notice || blocked || card.dataset.notice !== notice || card.parentElement !== panel) card.remove();
    });
    if (!notice || blocked || !(panel instanceof HTMLElement) || panel.querySelector(':scope > .neconyan-panels-notice')) {
        return;
    }
    const card = document.createElement('section');
    card.className = 'neconyan-panels-notice';
    card.dataset.notice = notice;
    card.setAttribute('aria-labelledby', 'neconyan-panels-notice-title');
    const heading = document.createElement('h2');
    heading.id = 'neconyan-panels-notice-title';
    const text = document.createElement('p');
    const actions = document.createElement('div');
    actions.className = 'neconyan-panels-notice-actions';
    const answer = (value, after = null) => {
        const host = card.parentElement;
        window.NeconyanShell?.answerPanelLookNotice?.(value);
        card.remove();
        const next = host?.querySelector('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
        if (next instanceof HTMLElement) next.focus({ preventScroll: true });
        after?.();
    };
    const button = (label, value, after = null) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'menu_button';
        element.textContent = label;
        element.addEventListener('click', () => answer(value, after));
        return element;
    };
    if (notice === 'choice') {
        heading.textContent = t`Panels now have their own look for each style`;
        text.textContent = t`Your Background Visibility setting is kept for messages and Home cards in every style. Side panels, such as Settings, stay at each style's own look. You can try each style's own look instead. Either way, you can change it later in Settings → Appearance → Panels.`;
        actions.append(button(t`Try the new defaults`, 'defaults'), button(t`Keep my setting`, 'keep'));
        card.append(heading, text, actions);
    } else {
        heading.textContent = t`Panels now follow your shell style`;
        text.textContent = t`Each shell style now has its own look for messages, Home cards and side panels. You can change it in Settings → Appearance → Panels.`;
        actions.append(button(t`Open Panels settings`, 'seen', () => window.NeconyanShell?.openPanelLookSettings?.()));
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'menu_button neconyan-panels-notice-close';
        close.setAttribute('aria-label', t`Dismiss this note`);
        close.title = t`Dismiss this note`;
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-xmark';
        icon.setAttribute('aria-hidden', 'true');
        close.append(icon);
        close.addEventListener('click', () => answer('seen'));
        card.append(close, heading, text, actions);
    }
    panel.prepend(card);
}

function buildTourParagraph(text) {
    const paragraph = document.createElement('p');
    String(t([text])).split('**').forEach((segment, index) => {
        if (!segment) return;
        if (index % 2 === 1) {
            const strong = document.createElement('strong');
            strong.textContent = segment;
            paragraph.append(strong);
        } else {
            paragraph.append(document.createTextNode(segment));
        }
    });
    return paragraph;
}

function renderTourCopy(host, text) {
    if (!(host instanceof HTMLElement)) return;
    host.parentElement?.querySelectorAll('[data-tour-extra-copy]').forEach(node => node.remove());
    const paragraphs = String(text ?? '').split('\n').filter(line => line.trim());
    if (!paragraphs.length) {
        host.replaceChildren();
        return;
    }
    host.replaceChildren(...buildTourParagraph(paragraphs[0]).childNodes);
    let anchor = host;
    for (const line of paragraphs.slice(1)) {
        const extra = buildTourParagraph(line);
        extra.dataset.tourExtraCopy = '';
        anchor.after(extra);
        anchor = extra;
    }
}

function syncTutorialCoachmark(panel) {
    const coachmark = document.getElementById('neconyan-tour-coachmark');
    if (!(coachmark instanceof HTMLElement) || activeTutorialPanel !== panel) {
        return;
    }

    // The meeting question comes first; Nori's Simple Mode question follows it.
    const meeting = panel.dataset.tutorialAskAssistants === 'true';
    const asking = meeting || panel.dataset.tutorialAskSimpleMode === 'true';
    const steps = getActiveTutorialSteps();
    const index = clamp(Number.parseInt(panel.dataset.tutorialIndex || '0', 10) || 0, 0, steps.length - 1);
    const count = steps.length;
    const step = meeting ? ASSISTANT_MEETING_STEP : asking ? SIMPLE_MODE_QUESTION_STEP : steps[index];
    const everyone = meeting || Boolean(step.ending);
    coachmark.classList.toggle('neconyan-tour-ending', everyone);
    coachmark.classList.toggle('neconyan-tour-meeting', meeting);
    coachmark.classList.toggle('neconyan-tour-asking', asking);
    coachmark.querySelector('[data-tour-coach-step]').textContent = asking ? t`Before we start` : t`Step ${index + 1} of ${count}`;
    coachmark.querySelector('[data-tour-coach-title]').textContent = t([step.title]);
    renderTourCopy(coachmark.querySelector('[data-tour-coach-body]'), step.body);
    const hint = coachmark.querySelector('[data-tour-coach-hint]');
    hint.textContent = step.hint ? t([step.hint]) : '';
    hint.hidden = !step.hint;
    coachmark.querySelector('[data-tour-coach-speaker]').textContent = step.speaker;
    const portraits = coachmark.querySelector('[data-tour-portraits]');
    portraits.replaceChildren();
    // While meeting, each portrait sits in its own row beside the three looks.
    for (const guide of meeting ? [] : everyone ? ASSISTANT_MEETING_GUIDES.map(([, entry]) => entry) : [step]) {
        const figure = document.createElement('figure');
        figure.innerHTML = '<div class="neconyan-tour-step-visual"><img width="512" height="768" data-tour-image><span class="neconyan-tour-image-fallback" hidden aria-hidden="true">🐾</span></div><figcaption></figcaption>';
        const image = figure.querySelector('img');
        image.dataset.assistantTourImage = guide.image;
        image.src = getAssistantTourSrc(guide.image);
        image.alt = t`${guide.speaker} speaking`;
        figure.querySelector('figcaption').textContent = everyone ? guide.speaker : '';
        portraits.append(figure);
    }
    bindTourImageFallbacks(coachmark);
    coachmark.querySelector('[data-tour-paw-stamp]').hidden = !step.ending;
    const actionHost = coachmark.querySelector('[data-tour-coach-actions]');
    if (actionHost instanceof HTMLElement && meeting) {
        renderAssistantMeetingChoices(panel, actionHost);
    } else if (actionHost instanceof HTMLElement && asking) {
        actionHost.replaceChildren();
        for (const [label, enabled] of [['Yes, keep it simple', true], ['No, show me everything', false]]) {
            const answer = document.createElement('button');
            answer.type = 'button';
            answer.className = enabled ? 'menu_button menu_button_primary' : 'menu_button';
            answer.textContent = t([label]);
            answer.dataset.tourSimpleModeAnswer = enabled ? 'on' : 'off';
            answer.addEventListener('click', () => answerSimpleModeQuestion(panel, enabled));
            actionHost.append(answer);
        }
    } else if (actionHost instanceof HTMLElement) {
        actionHost.replaceChildren();
        step.actions.forEach((definition) => {
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'menu_button';
            action.textContent = t([definition.label]);
            action.dataset.action = definition.type;
            action.dataset.actionValue = definition.value || '';
            if (definition.type === 'open-global-search') action.dataset.sbUniversalSearchTrigger = 'true';
            action.addEventListener('click', async () => {
                try {
                    await handleWelcomeAction(action);
                } catch (error) {
                    console.error('Tour action failed:', error);
                    toastr.error(t`Could not open that view. Try again.`);
                }
            });
            actionHost.append(action);
        });
    }
    const next = coachmark.querySelector('[data-tour-coach-next]');
    if (next instanceof HTMLButtonElement) {
        next.textContent = index >= count - 1 ? t`Finish` : t`Next`;
        next.hidden = asking;
    }
    const back = coachmark.querySelector('[data-tour-coach-back]');
    if (back instanceof HTMLButtonElement) {
        back.disabled = index === 0;
        back.hidden = asking;
    }
    coachmark.querySelector('[data-tour-content]').scrollTop = 0;
}

window.addEventListener('neconyan:assistant-gender-changed', () => {
    document.querySelectorAll('img[data-assistant-tour-image]').forEach(image => {
        image.src = getAssistantTourSrc(image.dataset.assistantTourImage);
    });
});

function answerSimpleModeQuestion(panel, enabled) {
    setSimpleModeEnabled(enabled);
    delete panel.dataset.tutorialAskSimpleMode;
    setTutorialUiState(panel, 0, true);
}

function renderAssistantMeetingChoices(panel, host) {
    host.replaceChildren();
    for (const [personality, guide] of ASSISTANT_MEETING_GUIDES) {
        const row = document.createElement('div');
        row.className = 'neconyan-tour-assistant-row';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', guide.speaker);
        const portrait = document.createElement('div');
        portrait.className = 'neconyan-tour-step-visual';
        portrait.innerHTML = '<img width="512" height="768" alt="" data-tour-image><span class="neconyan-tour-image-fallback" hidden aria-hidden="true">🐾</span>';
        const image = portrait.querySelector('img');
        image.dataset.assistantTourImage = guide.image;
        image.src = getAssistantTourSrc(guide.image);
        const name = document.createElement('span');
        name.textContent = guide.speaker;
        row.append(portrait, name);
        const chosen = getAssistantGender(personality);
        for (const [gender, label] of [['female', 'Female'], ['male', 'Male'], ['neutral', 'Neutral']]) {
            const choice = document.createElement('button');
            choice.type = 'button';
            choice.className = gender === chosen ? 'menu_button menu_button_primary' : 'menu_button';
            choice.textContent = t([label]);
            choice.dataset.tourAssistant = personality;
            choice.dataset.tourAssistantGender = gender;
            choice.setAttribute('aria-pressed', String(gender === chosen));
            choice.addEventListener('click', () => {
                setAssistantGender(personality, gender);
                row.querySelectorAll('button').forEach((button) => {
                    const pressed = button === choice;
                    button.setAttribute('aria-pressed', String(pressed));
                    button.classList.toggle('menu_button_primary', pressed);
                });
            });
            row.append(choice);
        }
        host.append(row);
    }
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'menu_button menu_button_primary';
    confirm.textContent = t`Nice to meet you!`;
    confirm.dataset.tourAssistantsConfirm = 'true';
    confirm.addEventListener('click', async () => {
        const controls = [...host.querySelectorAll('button')];
        controls.forEach((button) => { button.disabled = true; });
        // A failed install keeps the marker, so the next start retries; the tour goes on either way.
        await seedBundledAssistants();
        if (activeTutorialPanel !== panel) return;
        delete panel.dataset.tutorialAskAssistants;
        setTutorialUiState(panel, 0, true);
    });
    host.append(confirm);
    bindTourImageFallbacks(host);
}

function showTutorialCoachmark({ askSimpleMode = false, askAssistants = false } = {}) {
    let coachmark = document.getElementById('neconyan-tour-coachmark');
    if (!(coachmark instanceof HTMLElement)) {
        coachmark = document.createElement('aside');
        coachmark.id = 'neconyan-tour-coachmark';
        coachmark.className = 'neconyan-tour-coachmark';
        coachmark.setAttribute('role', 'region');
        coachmark.setAttribute('aria-label', 'Neconyan interactive tutorial');
        coachmark.innerHTML = `
            <strong>Neconyan tour</strong>
            <span data-tour-coach-step aria-live="polite"></span>
            <div data-tour-content><div class="neconyan-tour-coach-dialogue">
                <div data-tour-portraits></div>
                <div class="neconyan-tour-step-copy"><span class="neconyan-tour-speaker" data-tour-coach-speaker></span><strong data-tour-coach-title></strong><p data-tour-coach-body aria-live="polite"></p><p data-tour-coach-hint aria-live="polite" hidden></p><i class="fa-solid fa-paw" data-tour-paw-stamp hidden aria-hidden="true"></i></div>
            </div>
            <div data-tour-coach-actions></div></div>
            <div class="neconyan-tour-coachmark-actions">
                <button type="button" class="menu_button menu_button_icon" data-tour-coach-home>Home</button>
                <button type="button" class="menu_button menu_button_icon" data-tour-coach-back>Back</button>
                <button type="button" class="menu_button menu_button_icon" data-tour-coach-skip>Skip</button>
                <button type="button" class="menu_button menu_button_icon" data-tour-coach-next>Next</button>
            </div>
        `;
        coachmark.querySelector('[data-tour-coach-home]')?.addEventListener('click', () => {
            globalThis.NeconyanShell?.showHome?.();
        });
        coachmark.querySelector('[data-tour-coach-back]')?.addEventListener('click', () => {
            if (!activeTutorialPanel) return;
            const index = Number.parseInt(activeTutorialPanel.dataset.tutorialIndex || '0', 10) || 0;
            setTutorialUiState(activeTutorialPanel, index - 1, true);
        });
        coachmark.querySelector('[data-tour-coach-next]')?.addEventListener('click', () => {
            if (!activeTutorialPanel) return;
            const index = Number.parseInt(activeTutorialPanel.dataset.tutorialIndex || '0', 10) || 0;
            const lastIndex = getActiveTutorialSteps().length - 1;
            if (index >= lastIndex) {
                dismissTutorial(activeTutorialPanel, 'completed');
                return;
            }
            setTutorialUiState(activeTutorialPanel, index + 1, true);
        });
        coachmark.querySelector('[data-tour-coach-skip]')?.addEventListener('click', () => {
            if (activeTutorialPanel) {
                dismissTutorial(activeTutorialPanel, 'skipped');
            }
        });
        document.body.append(coachmark);
    }
    activeTutorialPanel = coachmark;
    document.body.classList.add('neconyan-tour-active');
    renderPanelLookNotice();
    const savedIndex = getWelcomeUiPreference(tutorialIndexKey) || 0;
    const atStart = (Number.parseInt(savedIndex, 10) || 0) === 0;
    if (askSimpleMode && atStart) {
        coachmark.dataset.tutorialAskSimpleMode = 'true';
    } else {
        delete coachmark.dataset.tutorialAskSimpleMode;
    }
    if (askAssistants && atStart) {
        coachmark.dataset.tutorialAskAssistants = 'true';
    } else {
        delete coachmark.dataset.tutorialAskAssistants;
        if (askAssistants) void seedBundledAssistants();
    }
    setTutorialUiState(coachmark, savedIndex, true, { persist: false });
}

function resumeTutorial() {
    const status = getWelcomeUiPreference(tutorialStatusKey);
    const meetAssistants = getWelcomeUiPreference(assistantSeedKey) === 'ask';
    if (status !== null && !['completed', 'skipped'].includes(status) && getWelcomeUiPreference(tutorialHiddenKey) !== 'true') {
        // Only the automatic first-run tour asks; Replay goes straight to the steps.
        showTutorialCoachmark({ askSimpleMode: getSimpleModePreference() === 'ask', askAssistants: meetAssistants });
    } else if (meetAssistants) {
        // The tour is closed but the assistants never arrived: install them quietly.
        void seedBundledAssistants();
    }
}

async function activateNeconyanModeFromWelcome(mode) {
    if (typeof globalThis.NeconyanShell?.activateMode === 'function') {
        return globalThis.NeconyanShell.activateMode(mode);
    }

    window.dispatchEvent(new CustomEvent('sb:activate-neconyan-mode', { detail: { mode } }));
    return false;
}

async function openRoleplayWorkspaceFromWelcome() {
    return activateNeconyanModeFromWelcome('roleplay');
}

async function dismissTutorial(panel, status) {
    if (!(panel instanceof HTMLElement) || !status || panel.dataset.tutorialSaving === 'true') {
        return false;
    }

    const previousStatus = getWelcomeUiPreference(tutorialStatusKey);
    const previousIndex = getWelcomeUiPreference(tutorialIndexKey);
    const previousExpanded = panel.dataset.tutorialExpanded !== 'false';
    const controls = [...panel.querySelectorAll('button')].map(button => [button, button.disabled]);
    panel.dataset.tutorialSaving = 'true';
    controls.forEach(([button]) => { button.disabled = true; });
    if (status) {
        setWelcomeUiPreference(tutorialStatusKey, status);
    }

    const currentIndex = Number.parseInt(panel.dataset.tutorialIndex || '0', 10) || 0;
    try {
        if (await saveSettings(0, { returnResult: true }) !== true) {
            throw new Error('Tutorial preference was not acknowledged by the server.');
        }
    } catch (error) {
        restoreWelcomeUiPreference(tutorialStatusKey, previousStatus);
        restoreWelcomeUiPreference(tutorialIndexKey, previousIndex);
        const restoredIndex = Number.parseInt(previousIndex ?? String(currentIndex), 10) || 0;
        setTutorialUiState(panel, restoredIndex, previousExpanded, { persist: false });
        if (previousExpanded) {
            showTutorialCoachmark({
                askSimpleMode: panel.dataset.tutorialAskSimpleMode === 'true',
                askAssistants: panel.dataset.tutorialAskAssistants === 'true',
            });
        } else {
            removeTutorialCoachmark();
        }
        console.error('Could not save the tutorial preference:', error);
        globalThis.toastr?.error?.('The tour is still here. Try again when the connection is ready.');
        return false;
    } finally {
        delete panel.dataset.tutorialSaving;
        controls.forEach(([button, disabled]) => { button.disabled = disabled; });
    }

    setTutorialUiState(panel, currentIndex, false, { persist: false });
    removeTutorialCoachmark();
    // Skipping before the meeting question still brings all three in, as Neutral unless chosen.
    void seedBundledAssistants();
    return true;
}

/* The archive extension owns the drawer, so reuse its launcher button for every entry point. */
function openNeconyanChatArchive() {
    const launcher = document.getElementById('sbca_drawer_button');
    if (launcher instanceof HTMLElement) {
        launcher.click();
        return true;
    }
    globalThis.toastr?.info?.('Chat Archive is still loading.', 'Chat Archive');
    return false;
}

async function handleWelcomeAction(button) {
    const action = button.dataset.action || '';
    const value = button.dataset.actionValue || '';
    switch (action) {
        case 'toggle-assistants': {
            const picker = button.closest('[data-assistant-picker]');
            if (!picker) break;
            const expanded = picker.classList.toggle('is-expanded');
            button.setAttribute('aria-expanded', String(expanded));
            button.textContent = expanded ? t`Hide assistants` : t`Show assistants`;
            break;
        }
        case 'collapse-assistants': {
            const picker = button.closest('[data-assistant-picker]');
            if (!picker) break;
            const collapsed = picker.classList.toggle('is-collapsed');
            setWelcomeUiPreference(assistantsCollapsedKey, collapsed);
            button.setAttribute('aria-expanded', String(!collapsed));
            button.querySelector('i')?.classList.replace(collapsed ? 'fa-chevron-up' : 'fa-chevron-down', collapsed ? 'fa-chevron-down' : 'fa-chevron-up');
            const label = button.querySelector('span');
            if (label) label.textContent = collapsed ? t`Expand` : t`Collapse`;
            break;
        }
        case 'collapse-home-characters': {
            const picker = button.closest('[data-home-character-picker]');
            if (!picker) break;
            const collapsed = picker.classList.toggle('is-collapsed');
            setWelcomeUiPreference(homeCharactersCollapsedKey, collapsed);
            button.setAttribute('aria-expanded', String(!collapsed));
            button.querySelector('i')?.classList.replace(collapsed ? 'fa-chevron-up' : 'fa-chevron-down', collapsed ? 'fa-chevron-down' : 'fa-chevron-up');
            const label = button.querySelector('span');
            if (label) label.textContent = collapsed ? t`Expand` : t`Collapse`;
            break;
        }
        case 'resume-chat':
            globalThis.NeconyanShell?.closeWorkspace?.();
            hideWelcomeHome();
            focusActiveComposer();
            break;
        case 'open-tab':
            openShellTab(value);
            focusWelcomeControl(value);
            break;
        case 'open-temporary-chat':
            await openNeconyanTemporaryChat();
            break;
        case 'open-roleplay':
            await openRoleplayWorkspaceFromWelcome();
            break;
        case 'open-conversation': {
            await activateNeconyanModeFromWelcome('conversation');
            break;
        }
        case 'open-meower':
        case 'open-story': {
            await activateNeconyanModeFromWelcome(action === 'open-meower' ? 'meower' : 'story');
            break;
        }
        case 'open-home-mode': {
            const mode = button.dataset.neconyanChatMode;
            if (NECONYAN_WORKSPACE_MODES.some(entry => entry.id === mode)) {
                await activateNeconyanModeFromWelcome(mode);
            }
            break;
        }
        case 'open-characters-menu':
        case 'open-import-characters':
            globalThis.NeconyanShell?.openCharacters?.();
            break;
        case 'find-characters':
            if (!await globalThis.NeconyanNativeTools?.activate?.(NECONYAN_RAIL_TOOL_ROUTES.botsearcher)) {
                openShellTab('characters:import');
            }
            break;
        case 'open-global-search':
            globalThis.NeconyanShell?.openGlobalSearch?.({ focusInput: true });
            break;
        case 'open-scratchpad':
            await openScratchpadFromWelcome(value);
            break;
        case 'open-chat-archive':
            openNeconyanChatArchive();
            break;
        case 'replay-tutorial':
            if (activeTutorialPanel?.dataset.tutorialSaving === 'true') break;
            setWelcomeUiPreference(tutorialStatusKey, 'pending');
            setWelcomeUiPreference(tutorialHiddenKey, '');
            setWelcomeUiPreference(tutorialIndexKey, '0');
            showTutorialCoachmark();
            activeTutorialPanel.querySelector('[data-tour-coach-next]')?.focus();
            break;
        case 'whats-new': {
            const { openWhatsNew } = await import('./neconyan-whats-new.js');
            await openWhatsNew();
            break;
        }
    }
}

/**
 * Marks the Home 'What's new' button once the browser is idle, so Home never waits on the changelog.
 * @param {HTMLElement} root Home panel
 */
function scheduleWhatsNewDot(root) {
    if (!root.querySelector('[data-action="whats-new"]')) return;
    const run = () => {
        import('./neconyan-whats-new.js')
            .then(({ syncWhatsNewButtons }) => syncWhatsNewButtons(root))
            .catch((error) => console.debug('What\'s new check skipped:', error));
    };
    if (typeof globalThis.requestIdleCallback === 'function') {
        globalThis.requestIdleCallback(run, { timeout: 4000 });
    } else {
        setTimeout(run, 1500);
    }
}

/**
 * Opens a welcome screen if no chat is currently active.
 * @param {object} param Additional parameters
 * @param {boolean} [param.force] If true, opens Home while a chat is active.
 * @param {boolean} [param.expand] If true, expands the recent chats section.
 * @returns {Promise<void>}
 */
export async function openWelcomeScreen({ force = false, expand = false } = {}) {
    if (force) {
        // An explicit Home open must not join an older request.
        invalidateRecentChats();
        homeCharacterCatalogPromise = null;
    }
    const requestId = ++welcomeRequestId;
    const currentChatId = getCurrentChatId();
    const hasActiveChat = currentChatId !== undefined || chat.length > 0;
    if (hasActiveChat && !force) {
        concealWelcomeHome();
        return;
    }

    const [recentChats, assistantPersonalities, homeCharacters] = await Promise.all([
        getRecentChats(),
        fetchAssistantCatalog(),
        fetchHomeCharacterCatalog(),
    ]);
    const chatAfterFetch = getCurrentChatId();
    if (chatAfterFetch !== currentChatId || requestId !== welcomeRequestId) {
        console.debug('Chat changed while fetching recent chats.');
        return;
    }

    await sendWelcomePanel(recentChats, expand, requestId, assistantPersonalities, homeCharacters);
}

let startupHomePromise = null;

/** Draws Home while extensions are still starting. APP_READY then keeps this Home instead of drawing another. */
export function openStartupHome() {
    // Tool buttons are known already, so show them now rather than pushing the sidebar down later.
    globalThis.NeconyanNativeTools?.mount();
    startupHomePromise ??= Promise.all([openWelcomeScreen(), refreshNeconyanRail()])
        .then(() => Boolean(getWelcomeHost()?.querySelector('.welcomePanel')))
        .catch(() => false);
    return startupHomePromise;
}

function assistantGenderLabel(gender) {
    return ({ male: t`Male`, female: t`Female`, neutral: t`Neutral` })[gender] || gender;
}

function setAssistantPickerBusy(root, busy) {
    root.dataset.assistantBusy = String(busy);
    root.querySelectorAll('[data-assistant-variant], [data-assistant-open], [data-assistant-update]').forEach(control => {
        control.disabled = busy || (control.matches('[data-assistant-open]') && !control.dataset.assistantVariant);
    });
}

function updateAssistantPickerRow(row) {
    const selected = row.querySelector('input[data-assistant-variant]:checked');
    const button = row.querySelector('[data-assistant-open]');
    const portrait = row.querySelector('[data-assistant-portrait]');
    const label = row.querySelector('[data-assistant-action-label]');
    const status = row.querySelector('[data-assistant-selection]');
    const name = row.dataset.assistantName || 'assistant';
    const gender = selected?.dataset.gender || '';
    const variant = selected?.value || '';
    row.dataset.selectedAssistantVariant = variant;
    row.classList.toggle('is-selected', Boolean(selected));
    if (button instanceof HTMLButtonElement) {
        button.dataset.assistantVariant = variant;
        button.disabled = !selected || row.closest('[data-assistant-picker]')?.dataset.assistantBusy === 'true';
        button.setAttribute('aria-label', selected ? t`Open ${name}, ${assistantGenderLabel(gender)}` : t`Choose a gender for ${name}`);
    }
    if (portrait instanceof HTMLImageElement && selected?.dataset.portrait) {
        portrait.src = selected.dataset.portrait;
        portrait.alt = `${name}, ${assistantGenderLabel(gender)}`;
    }
    if (label) label.textContent = selected ? t`Open ${name}, ${assistantGenderLabel(gender)}` : t`Choose a gender`;
    if (status) status.textContent = selected ? t`${assistantGenderLabel(gender)} selected.` : '';
}

function setAssistantPickerStatus(root, message, error = false) {
    const status = root.querySelector('[data-assistant-picker-status]');
    if (!(status instanceof HTMLElement)) return;
    status.textContent = message;
    status.classList.toggle('is-error', error);
}

function assertAssistantOpeningCurrent(origin) {
    if (origin.account !== getCurrentUserHandle() || origin.generation !== getChatGeneration() || is_send_press || is_group_generating || origin.isCurrent?.() === false) {
        throw new Error(uiText('The workspace changed. Your installed assistant is available in Characters.'));
    }
}

async function activateInstalledAssistant(assistantId, result, origin) {
    assertAssistantOpeningCurrent(origin);
    const previousAvatar = accountStorage.getItem(assistantAvatarKey);
    const previousVariant = accountStorage.getItem(assistantVariantKey);
    extension_settings.expressionOverrides ??= [];
    const overrides = extension_settings.expressionOverrides;
    let addedOverride;
    let shortcutAssigned = false;
    let opened = false;
    try {
        if (await flushCharacterSaveDebounced() === false) throw new Error(uiText('Save the current character before opening an assistant.'));
        assertAssistantOpeningCurrent(origin);
        await getCharacters();
        assertAssistantOpeningCurrent(origin);
        const characterId = characters.findIndex(character => character.avatar === result.avatar);
        if (characterId < 0) throw new Error(uiText('The installed assistant was not returned by the character list.'));

        const avatarStem = result.avatar.replace(/\.[^/.]+$/, '');
        if (!overrides.some(override => override?.name === avatarStem)) {
            addedOverride = { name: avatarStem, path: result.spriteFolder };
            overrides.push(addedOverride);
        }
        accountStorage.setItem(assistantAvatarKey, result.avatar);
        accountStorage.setItem(assistantVariantKey, assistantId);
        shortcutAssigned = true;
        if (await saveSettings(0, { returnResult: true }) !== true) throw new Error(uiText('The assistant was installed, but its shortcut could not be saved.'));
        assertAssistantOpeningCurrent(origin);
        const selected = await selectCharacterById(characterId, { switchMenu: false });
        // null: a newer chat open took over, which is the workspace changing rather than the chat failing to open.
        if (selected === null) throw new Error(uiText('The workspace changed. Your installed assistant is available in Characters.'));
        if (!selected) throw new Error(uiText('The assistant was installed, but its chat could not be opened.'));
        opened = true;
        if (origin.account !== getCurrentUserHandle() || characters[this_chid]?.avatar !== result.avatar || origin.isCurrent?.() === false) {
            throw new Error(uiText('The workspace changed before the assistant finished opening.'));
        }
        setActiveCharacter(result.avatar);
        syncNeconyanAssistantTools();
        saveSettingsDebounced();
        globalThis.NeconyanShell?.closeWorkspace?.();
        hideWelcomeHome();
        focusSendTextarea(document.getElementById('send_textarea'), { skipIOS: true });
        return result.avatar;
    } catch (error) {
        if (!opened && shortcutAssigned && origin.account === getCurrentUserHandle()
            && accountStorage.getItem(assistantAvatarKey) === result.avatar && accountStorage.getItem(assistantVariantKey) === assistantId) {
            if (previousAvatar === null) accountStorage.removeItem(assistantAvatarKey); else accountStorage.setItem(assistantAvatarKey, previousAvatar);
            if (previousVariant === null) accountStorage.removeItem(assistantVariantKey); else accountStorage.setItem(assistantVariantKey, previousVariant);
            if (addedOverride && overrides.includes(addedOverride) && addedOverride.path === result.spriteFolder) overrides.splice(overrides.indexOf(addedOverride), 1);
            try {
                if (await saveSettings(0, { returnResult: true }) !== true) throw new Error('Shortcut recovery failed.');
            } catch {
                const note = uiText('The previous shortcut could not be saved; retry before reloading.');
                error.messageParts = [...(error.messageParts ?? [error.message]), note];
                error.message += ` ${note}`;
            }
        }
        throw error;
    }
}

/**
 * Install Miso, Taro and Nori once for a new account, in the look chosen in the tour (Neutral otherwise).
 * Accounts without the marker are left alone. A failure keeps the marker so the next start retries.
 */
function seedBundledAssistants() {
    if (accountStorage.getItem(assistantSeedKey) !== 'ask') return Promise.resolve(false);
    assistantSeedPromise ??= (async () => {
        const account = getCurrentUserHandle();
        try {
            const installed = [];
            for (const personality of ['miso', 'taro', 'nori']) {
                const response = await fetch('/api/characters/assistants/install', {
                    method: 'POST', headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: `${personality}-${getAssistantGender(personality)}` }),
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.avatar || !result.spriteFolder) throw new Error(result.error || uiText('The assistant could not be installed.'));
                installed.push(result);
            }
            if (homeCharacterOpenPromise) {
                await homeCharacterOpenPromise.catch(() => {});
            }
            if (account !== getCurrentUserHandle()) return false;
            extension_settings.expressionOverrides ??= [];
            for (const result of installed) {
                const avatarStem = result.avatar.replace(/\.[^/.]+$/, '');
                if (!extension_settings.expressionOverrides.some(override => override?.name === avatarStem)) {
                    extension_settings.expressionOverrides.push({ name: avatarStem, path: result.spriteFolder });
                }
            }
            accountStorage.setItem(assistantSeedKey, 'done');
            if (await saveSettings(0, { returnResult: true }) !== true) {
                accountStorage.setItem(assistantSeedKey, 'ask');
                throw new Error(uiText('The assistants were installed, but that could not be saved.'));
            }
            assistantCatalogPromise = null;
            await getCharacters();
            if (document.body.classList.contains('neconyan-home-visible')) {
                await refreshWelcomeScreen();
            } else {
                invalidateRecentChats();
                await refreshNeconyanRail();
            }
            return true;
        } catch (error) {
            console.error('Could not install the bundled assistants:', error);
            globalThis.toastr?.warning?.(t`Miso, Taro and Nori could not move in yet. Neconyan will try again next time it opens.`);
            return false;
        } finally {
            assistantSeedPromise = null;
        }
    })();
    return assistantSeedPromise;
}

/** Open a bundled assistant through the same guarded installation path as the Home picker. */
export async function openBundledAssistant(assistantId, { isCurrent = () => true } = {}) {
    if (!/^(miso|taro|nori)-(male|female|neutral)$/.test(assistantId)) throw new Error(uiText('Choose Miso, Taro or Nori.'));
    if (assistantSelectionPending) throw new Error(uiText('An assistant is still opening. Try again in a moment.'));
    const origin = { account: getCurrentUserHandle(), generation: getChatGeneration(), isCurrent };
    assertAssistantOpeningCurrent(origin);
    assistantSelectionPending = true;
    try {
        const previousVariant = getPermanentAssistantVariant();
        const response = await fetch('/api/characters/assistants/install', {
            method: 'POST', headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: assistantId, preferred_avatar: previousVariant === assistantId ? getPermanentAssistantAvatar() : undefined }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.avatar || !result.spriteFolder) throw new Error(result.error || uiText('The assistant could not be installed.'));
        assistantCatalogPromise = null;
        return await activateInstalledAssistant(assistantId, result, origin);
    } finally {
        assistantSelectionPending = false;
        document.querySelectorAll('[data-assistant-picker]').forEach(picker => {
            setAssistantPickerBusy(picker, false);
            picker.querySelectorAll('.neconyan-assistant-row').forEach(updateAssistantPickerRow);
        });
    }
}

async function updateSelectedAssistant(root, button) {
    if (!(root instanceof HTMLElement) || !(button instanceof HTMLButtonElement) || assistantSelectionPending) return;
    if (is_send_press || is_group_generating) {
        setAssistantPickerStatus(root, 'Stop the current reply before installing an update.', true);
        return;
    }
    const assistantId = button.dataset.assistantId || '';
    const installedAvatar = button.dataset.assistantUpdateAvatar || '';
    const label = button.dataset.assistantLabel || 'assistant';
    const origin = { account: getCurrentUserHandle(), generation: getChatGeneration() };
    if (!assistantId || !installedAvatar) return;

    const review = document.createElement('div');
    const heading = document.createElement('p');
    heading.textContent = 'Install this assistant update?';
    const target = document.createElement('p');
    target.textContent = `A new copy of ${label} will be created. Your installed card and chats will be kept.`;
    review.append(heading, target);
    if (await callGenericPopup(review, POPUP_TYPE.CONFIRM, '', { wide: true }) !== POPUP_RESULT.AFFIRMATIVE) return;

    assistantSelectionPending = true;
    setAssistantPickerBusy(root, true);
    setAssistantPickerStatus(root, `Preparing an updated ${label} copy...`);
    try {
        assertAssistantOpeningCurrent(origin);
        const response = await fetch('/api/characters/assistants/update-copy', {
            method: 'POST',
            headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: assistantId, avatar: installedAvatar }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.avatar || !result.spriteFolder) throw new Error(result.error || uiText('The assistant update could not be installed.'));
        assistantCatalogPromise = null;
        await activateInstalledAssistant(assistantId, result, origin);
    } catch (error) {
        console.error('Neconyan assistant update failed:', error);
        setAssistantPickerStatus(root, error instanceof Error ? shownError(error) : 'The assistant update could not be installed. Try again.', true);
    } finally {
        assistantSelectionPending = false;
        setAssistantPickerBusy(root, false);
        root.querySelectorAll('.neconyan-assistant-row').forEach(updateAssistantPickerRow);
    }
}

async function openSelectedAssistant(root, row) {
    if (!(root instanceof HTMLElement) || !(row instanceof HTMLElement) || assistantSelectionPending) return;
    if (is_send_press || is_group_generating) {
        setAssistantPickerStatus(root, 'Stop the current reply before opening an assistant.', true);
        return;
    }
    const selected = row.querySelector('input[data-assistant-variant]:checked');
    if (!(selected instanceof HTMLInputElement) || !selected.value) {
        setAssistantPickerStatus(root, 'Choose Male, Female or Neutral first.', true);
        return;
    }

    const assistantId = selected.value;
    setAssistantPickerBusy(root, true);
    const assistantName = row.dataset.assistantName;
    setAssistantPickerStatus(root, assistantName ? `Preparing ${assistantName}...` : 'Preparing your assistant...');
    try {
        await openBundledAssistant(assistantId);
    } catch (error) {
        console.error('Neconyan assistant selection failed:', error);
        setAssistantPickerStatus(root, error instanceof Error ? shownError(error) : 'The assistant could not be opened. Try again.', true);
    } finally {
        assistantSelectionPending = false;
        setAssistantPickerBusy(root, false);
        root.querySelectorAll('.neconyan-assistant-row').forEach(updateAssistantPickerRow);
        document.querySelectorAll('[data-assistant-picker]').forEach(picker => {
            setAssistantPickerBusy(picker, false);
            picker.querySelectorAll('.neconyan-assistant-row').forEach(updateAssistantPickerRow);
        });
    }
}

function initializeAssistantPicker(root) {
    const picker = root.querySelector('[data-assistant-picker]');
    if (!(picker instanceof HTMLElement)) return;
    setAssistantPickerBusy(picker, assistantSelectionPending);
    picker.querySelectorAll('.neconyan-assistant-row').forEach(row => {
        row.querySelectorAll('input[data-assistant-variant]').forEach(input => input.addEventListener('change', () => {
            setAssistantGender(row.dataset.assistantPersonality, input.dataset.gender);
            updateAssistantPickerRow(row);
            setAssistantPickerStatus(picker, t`${row.dataset.assistantName || translate('Assistant')} is ready to open.`);
        }));
        row.querySelector('[data-assistant-open]')?.addEventListener('click', () => void openSelectedAssistant(picker, row));
        row.querySelector('[data-assistant-scratchpad]')?.addEventListener('click', () => void openScratchpadFromWelcome(row.dataset.assistantPersonality));
        row.querySelectorAll('[data-assistant-update]').forEach(button => button.addEventListener('click', () => void updateSelectedAssistant(picker, button)));
        updateAssistantPickerRow(row);
    });
    picker.querySelector('[data-assistant-catalog-retry]')?.addEventListener('click', async () => {
        const retry = picker.querySelector('[data-assistant-catalog-retry]');
        if (retry instanceof HTMLButtonElement) retry.disabled = true;
        setAssistantPickerStatus(picker, 'Trying the assistant catalog again...');
        await fetchAssistantCatalog({ retry: true });
        await refreshWelcomeScreen();
    });
}

function setHomeCharacterPickerBusy(root, busy) {
    root.dataset.homeCharacterBusy = String(busy);
    root.querySelectorAll('[data-home-character-open]').forEach(control => {
        control.disabled = busy;
    });
}

function setHomeCharacterPickerStatus(root, message, error = false) {
    const status = root.querySelector('[data-home-character-status]');
    if (!(status instanceof HTMLElement)) return;
    status.textContent = message;
    status.classList.toggle('is-error', error);
}

function assertHomeCharacterOpeningCurrent(origin) {
    if (origin.account !== getCurrentUserHandle() || origin.generation !== getChatGeneration() || is_send_press || is_group_generating || origin.isCurrent?.() === false) {
        throw new Error(uiText('The workspace changed. Your character is available in Characters.'));
    }
}

async function activateInstalledHomeCharacter(result, origin) {
    assertHomeCharacterOpeningCurrent(origin);
    extension_settings.expressionOverrides ??= [];
    const overrides = extension_settings.expressionOverrides;
    const spriteFolder = typeof result.spriteFolder === 'string' ? result.spriteFolder.trim() : '';
    let addedOverride;
    let overrideSaved = false;
    let opened = false;
    try {
        if (await flushCharacterSaveDebounced() === false) throw new Error(uiText('Save the current character before opening another.'));
        assertHomeCharacterOpeningCurrent(origin);
        await getCharacters();
        assertHomeCharacterOpeningCurrent(origin);
        const characterIndex = characters.findIndex(character => character.avatar === result.avatar);
        if (characterIndex < 0) throw new Error(uiText('The character was not returned by the character list.'));

        const avatarStem = result.avatar.replace(/\.[^/.]+$/, '');
        if (spriteFolder && !overrides.some(override => override?.name === avatarStem)) {
            addedOverride = { name: avatarStem, path: spriteFolder };
            overrides.push(addedOverride);
            if (await saveSettings(0, { returnResult: true }) !== true) {
                throw new Error(uiText('The character was added, but its expression folder could not be saved.'));
            }
            overrideSaved = true;
        }
        try {
            const { updateWorldInfoList } = await import('./world-info.js');
            await updateWorldInfoList();
        } catch (error) {
            console.warn('Could not refresh world info list after installing home character:', error);
        }
        const stylesPrefKey = `AllowGlobalStyles-${result.avatar}`;
        if (accountStorage.getItem(stylesPrefKey) === null) {
            // Keep bundled Creator's Notes CSS safely scoped to Creator's Notes on first open.
            accountStorage.setItem(stylesPrefKey, 'false');
        }
        assertHomeCharacterOpeningCurrent(origin);
        const selected = await selectCharacterById(characterIndex, { switchMenu: false });
        if (selected === null) throw new Error(uiText('The workspace changed. Your character is available in Characters.'));
        if (!selected) throw new Error(uiText('The character was added, but its chat could not be opened.'));
        opened = true;
        if (origin.account !== getCurrentUserHandle() || characters[this_chid]?.avatar !== result.avatar || origin.isCurrent?.() === false) {
            throw new Error(uiText('The workspace changed before the character finished opening.'));
        }
        setActiveCharacter(result.avatar);
        saveSettingsDebounced();
        const activeMode = globalThis.NeconyanShell?.getActiveMode?.();
        if (activeMode && activeMode !== 'roleplay') {
            await activateNeconyanModeFromWelcome('roleplay');
        }
        globalThis.NeconyanShell?.closeWorkspace?.();
        hideWelcomeHome();
        const effectiveSpriteFolder = overrides.find(override => override?.name === avatarStem)?.path || spriteFolder;
        if (effectiveSpriteFolder && !extension_settings.disabledExtensions?.includes('expressions')) {
            const lastCharacterMessage = Array.isArray(chat)
                ? [...chat].reverse().find(message => message && !message.is_user && !message.is_system)
                : null;
            if (lastCharacterMessage && !getSavedMessageExpression(lastCharacterMessage)) {
                try {
                    const { sendExpressionCall } = await import('./extensions/expressions/index.js');
                    await sendExpressionCall(effectiveSpriteFolder, 'neutral', { force: true });
                } catch (error) {
                    console.warn('Could not display initial expression sprite for home character:', error);
                }
            }
        }
        focusSendTextarea(document.getElementById('send_textarea'), { skipIOS: true });
        return result.avatar;
    } catch (error) {
        let failure = error;
        if (!opened && overrideSaved && addedOverride && origin.account === getCurrentUserHandle()
            && overrides.includes(addedOverride) && addedOverride.path === spriteFolder) {
            overrides.splice(overrides.indexOf(addedOverride), 1);
            try {
                if (await saveSettings(0, { returnResult: true }) !== true) throw new Error('Expression override recovery failed.');
            } catch {
                // The failure may be a string or a plain object rather than an Error; keep its text either way.
                const note = uiText('Expression settings could not be restored; retry before reloading.');
                const reason = error instanceof Error ? error.message : typeof error === 'string' ? error : error?.message;
                failure = error instanceof Error ? error : new Error();
                failure.messageParts = [...(error?.messageParts ?? [reason]), note].filter(part => typeof part === 'string' && part);
                failure.message = [reason, note].filter(part => typeof part === 'string' && part).join(' ');
            }
        }
        throw failure;
    }
}

/** Open a bundled non-assistant Home roleplay character lazily on demand. */
export async function openBundledHomeCharacter(characterId, { preferredAvatar = '', isCurrent = () => true } = {}) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(characterId || ''))) {
        throw new Error(uiText('Choose a valid Home character.'));
    }
    if (homeCharacterSelectionPending || assistantSelectionPending) {
        throw new Error(uiText('A character is still opening. Try again in a moment.'));
    }
    const origin = { account: getCurrentUserHandle(), generation: getChatGeneration(), isCurrent };
    assertHomeCharacterOpeningCurrent(origin);
    homeCharacterSelectionPending = true;
    try {
        if (assistantSeedPromise) {
            await assistantSeedPromise.catch(() => false);
            assertHomeCharacterOpeningCurrent(origin);
        }
        const openTask = (async () => {
            const response = await fetch('/api/characters/home/install', {
                method: 'POST',
                headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: characterId, preferred_avatar: preferredAvatar || undefined }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.avatar) {
                throw new Error(result.error || uiText('The character could not be opened.'));
            }
            homeCharacterCatalogPromise = null;
            return await activateInstalledHomeCharacter(result, origin);
        })();
        homeCharacterOpenPromise = openTask;
        return await openTask;
    } finally {
        homeCharacterOpenPromise = null;
        homeCharacterSelectionPending = false;
        document.querySelectorAll('[data-home-character-picker]').forEach(picker => {
            setHomeCharacterPickerBusy(picker, false);
        });
    }
}

async function openSelectedHomeCharacter(root, card) {
    if (!(root instanceof HTMLElement) || !(card instanceof HTMLElement) || homeCharacterSelectionPending || assistantSelectionPending) return;
    if (is_send_press || is_group_generating) {
        setHomeCharacterPickerStatus(root, t`Stop the current reply before opening a character.`, true);
        return;
    }
    const characterId = card.dataset.homeCharacterId || '';
    const characterName = card.dataset.homeCharacterName || 'your character';
    const preferredAvatar = card.dataset.homeCharacterAvatar || '';
    if (!characterId) return;

    setHomeCharacterPickerBusy(root, true);
    setHomeCharacterPickerStatus(root, t`Preparing ${characterName}...`);
    try {
        await openBundledHomeCharacter(characterId, { preferredAvatar });
    } catch (error) {
        console.error('Neconyan home character open failed:', error);
        setHomeCharacterPickerStatus(root, error instanceof Error ? shownError(error) : t`The character could not be opened. Try again.`, true);
    } finally {
        homeCharacterSelectionPending = false;
        setHomeCharacterPickerBusy(root, false);
        document.querySelectorAll('[data-home-character-picker]').forEach(picker => {
            setHomeCharacterPickerBusy(picker, false);
        });
    }
}

function initializeHomeCharacterPicker(root) {
    const picker = root.querySelector('[data-home-character-picker]');
    if (!(picker instanceof HTMLElement)) return;
    setHomeCharacterPickerBusy(picker, homeCharacterSelectionPending);
    picker.querySelectorAll('.neconyan-home-character-card').forEach(card => {
        card.querySelector('[data-home-character-open]')?.addEventListener('click', () => void openSelectedHomeCharacter(picker, card));
    });
}

/**
 * Sends the welcome panel to the chat.
 * @param {RecentChat[]} chats List of recent chats
 * @param {boolean} [expand=false] If true, expands the recent chats section
 * @param {number} requestId Current Home request; replaced requests cannot reopen it
 */
async function sendWelcomePanel(chats, expand, requestId, assistantPersonalities = null, homeCharacters = null) {
    try {
        const chatElement = document.getElementById('chat');
        if (!chatElement) {
            console.error('Chat element not found');
            return;
        }
        const templateData = buildWelcomeTemplateData(chats, assistantPersonalities, homeCharacters);
        const template = await renderTemplateAsync('/scripts/templates/welcomePanelOnboarding.html?v=20261208-model-sees-tooltips', templateData, true, true, true);
        if (requestId !== welcomeRequestId) {
            return;
        }
        // Parse into an inert template so WebKit does not start fetching the moving cat
        // before initializeNeconyanHome swaps it for the resting one under reduced motion.
        const parsed = document.createElement('template');
        parsed.innerHTML = template;
        const fragment = parsed.content;
        const nextPanel = fragment.querySelector('.welcomePanel');
        const welcomeHost = getWelcomeHost();
        if (!(welcomeHost instanceof HTMLElement)) {
            console.error('Neconyan Home host not found');
            return;
        }
        // DOMPurify trims attribute values. Restore saved identifiers after sanitisation
        // using DOM setters, so spaces remain significant without inserting HTML.
        fragment.querySelectorAll('.recentChat').forEach((item, index) => {
            const chat = chats[index];
            if (!chat) {
                return;
            }
            item.setAttribute('data-avatar', chat.avatar || '');
            item.setAttribute('data-file', chat.chat_name || '');
            item.setAttribute('data-group', String(chat.group || ''));
            item.setAttribute('data-conversation-branch-id', chat.conversation_branch_id || '');
            item.setAttribute('data-conversation-branch-name', chat.conversation_branch_name || '');
        });
        fragment.querySelectorAll('.welcomePanel').forEach((root) => {
            initializeNeconyanHome(root);
            initializeAssistantPicker(root);
            initializeHomeCharacterPicker(root);
            root.querySelectorAll('[data-welcome-panel-mode-target]').forEach((button) => {
                button.addEventListener('click', () => {
                    setWelcomePanelMode(root, button.getAttribute('data-welcome-panel-mode-target') || WELCOME_PANEL_MODES.full);
                });
            });
            root.querySelectorAll('[data-recent-chat-filter]').forEach((button) => {
                button.addEventListener('click', () => {
                    const filter = button.getAttribute('data-recent-chat-filter') || 'all';
                    setRecentChatFilter(root, filter);
                });
            });
            root.querySelectorAll('.recentChatsSettings').forEach((button) => {
                button.addEventListener('click', async (event) => {
                    event.stopPropagation();
                    await openRecentChatsSettingsPopup();
                });
            });

            setWelcomePanelMode(root, root.dataset.homePanelMode || getWelcomePanelMode(), { persist: false });
            scheduleWhatsNewDot(root);
        });
        fragment.querySelectorAll('.welcomeActionButton').forEach((button) => {
            if (button.dataset.action === 'open-global-search') button.dataset.sbUniversalSearchTrigger = 'true';
            button.addEventListener('click', async (event) => {
                event.preventDefault();
                try {
                    await handleWelcomeAction(button);
                } catch (error) {
                    console.error('Home action failed:', error);
                    toastr.error(t`Could not open that view. Try again.`);
                }
            });
        });
        fragment.querySelectorAll('.recentChatOpen').forEach((button) => {
            button.addEventListener('click', () => {
                const item = button.closest('.recentChat');
                if (!(item instanceof HTMLElement)) {
                    return;
                }
                const avatarId = item.getAttribute('data-avatar');
                const groupId = item.getAttribute('data-group');
                const fileName = item.getAttribute('data-file');
                const isConversation = item.getAttribute('data-recent-chat-type') === 'conversation';
                if (isConversation && avatarId) {
                    const branchId = item.getAttribute('data-conversation-branch-id');
                    void openNeconyanRecentChat({ avatar: avatarId, group: groupId, conversation_branch_id: branchId, is_conversation: true });
                    return;
                }
                if (avatarId && fileName) {
                    void openNeconyanRecentChat({ avatar: avatarId, chat_name: fileName });
                }
                if (groupId && fileName) {
                    void openNeconyanRecentChat({ group: groupId, chat_name: fileName, is_group: true });
                }
            });
        });
        fragment.querySelectorAll('button.showMoreChats').forEach((button) => {
            const showRecentChatsTitle = t`Show more recent chats`;
            const hideRecentChatsTitle = t`Show fewer recent chats`;

            button.setAttribute('title', button.classList.contains('rotated') ? hideRecentChatsTitle : showRecentChatsTitle);
            button.addEventListener('click', () => {
                const rotate = button.classList.contains('rotated');
                const root = button.closest('.welcomePanel');
                if (root instanceof HTMLElement) {
                    updateRecentChatFilterView(root, { expanded: !rotate });
                }
                button.setAttribute('title', rotate ? showRecentChatsTitle : hideRecentChatsTitle);
            });
        });
        fragment.querySelectorAll('button.openTemporaryChat').forEach((button) => {
            button.addEventListener('click', openNeconyanTemporaryChat);
        });
        fragment.querySelectorAll('.recentChat.group').forEach((groupChat) => {
            const groupId = groupChat.getAttribute('data-group');
            const group = groups.find(x => x.id === groupId);
            if (group) {
                const avatar = groupChat.querySelector('.avatar');
                if (!avatar) {
                    return;
                }
                const groupAvatar = getGroupAvatar(group);
                $(avatar).replaceWith(groupAvatar);
            }
        });
        fragment.querySelectorAll('.recentChat .renameChat').forEach((renameButton) => {
            renameButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const chatItem = renameButton.closest('.recentChat');
                if (!chatItem) {
                    return;
                }
                const avatarId = chatItem.getAttribute('data-avatar');
                const groupId = chatItem.getAttribute('data-group');
                const fileName = chatItem.getAttribute('data-file');
                const branchId = chatItem.getAttribute('data-conversation-branch-id');
                const branchName = chatItem.getAttribute('data-conversation-branch-name');
                if (chatItem.getAttribute('data-recent-chat-type') === 'conversation') {
                    if (avatarId && branchId && branchName) {
                        const recentChat = chats.find(chat => chat.is_conversation
                            && chat.avatar === avatarId
                            && String(chat.group || '') === String(groupId || '')
                            && chat.conversation_branch_id === branchId);
                        void renameRecentConversationChat(avatarId, groupId, branchId, branchName, recentChat);
                    }
                    return;
                }
                if (avatarId && fileName) {
                    void renameRecentCharacterChat(avatarId, fileName);
                }
                if (groupId && fileName) {
                    void renameRecentGroupChat(groupId, fileName);
                }
            });
        });
        fragment.querySelectorAll('.recentChat .deleteChat').forEach((deleteButton) => {
            deleteButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const chatItem = deleteButton.closest('.recentChat');
                if (!chatItem) {
                    return;
                }
                const avatarId = chatItem.getAttribute('data-avatar');
                const groupId = chatItem.getAttribute('data-group');
                const fileName = chatItem.getAttribute('data-file');
                const branchId = chatItem.getAttribute('data-conversation-branch-id');
                if (chatItem.getAttribute('data-recent-chat-type') === 'conversation') {
                    if (avatarId && branchId) {
                        const recentChat = chats.find(chat => chat.is_conversation
                            && chat.avatar === avatarId
                            && String(chat.group || '') === String(groupId || '')
                            && chat.conversation_branch_id === branchId);
                        void deleteRecentConversationChat(avatarId, groupId, branchId, recentChat);
                    }
                    return;
                }
                if (avatarId && fileName) {
                    void deleteRecentCharacterChat(avatarId, fileName);
                }
                if (groupId && fileName) {
                    void deleteRecentGroupChat(groupId, fileName);
                }
            });
        });
        fragment.querySelectorAll('.recentChat .pinChat').forEach((pinButton) => {
            pinButton.addEventListener('click', async (event) => {
                event.stopPropagation();
                const chatItem = pinButton.closest('.recentChat');
                if (!chatItem) {
                    return;
                }
                const avatarId = chatItem.getAttribute('data-avatar');
                const groupId = chatItem.getAttribute('data-group');
                const fileName = chatItem.getAttribute('data-file');
                const branchId = chatItem.getAttribute('data-conversation-branch-id');
                const isConversation = chatItem.getAttribute('data-recent-chat-type') === 'conversation';
                const recentChat = chats.find(c => isConversation
                    ? c.is_conversation && c.avatar === avatarId && String(c.group || '') === String(groupId || '') && c.conversation_branch_id === branchId
                    : c.chat_name === fileName && ((c.is_group && c.group === groupId) || (!c.is_group && c.avatar === avatarId)));
                if (!recentChat) {
                    console.error('Recent chat not found for pinning.');
                    return;
                }
                const currentlyPinned = PinnedChatsManager.isPinned(recentChat);
                PinnedChatsManager.toggle(recentChat, !currentlyPinned);
                await refreshWelcomeScreen({ flashChat: recentChat });
            });
        });
        chatElement.querySelector('#neconyan-home-skeleton')?.remove();
        const existingPanel = welcomeHost.querySelector('.welcomePanel');
        if (existingPanel && nextPanel) {
            existingPanel.replaceWith(nextPanel);
        } else if (nextPanel) {
            welcomeHost.replaceChildren(nextPanel);
        }
        welcomeHost.querySelectorAll('.welcomePanel').forEach((root) => {
            if (root instanceof HTMLElement) {
                updateRecentChatFilterView(root);
            }
        });
        renderPanelLookNotice(welcomeHost.querySelector('.welcomePanel'));
        const homeArriving = !document.body.classList.contains('neconyan-home-visible');
        document.body.classList.add('neconyan-home-visible');
        if (homeArriving) revealUi(welcomeHost);
        window.NeconyanFrontendIcon?.apply?.();
        if (expand) {
            welcomeHost.querySelectorAll('button.showMoreChats').forEach((button) => {
                if (button instanceof HTMLButtonElement) {
                    button.click();
                }
            });
        }
    } catch (error) {
        console.error('Welcome screen error:', error);
    }
}

const NECONYAN_RAIL_COLLAPSED_KEY = 'NeconyanWorkspaceRailCollapsed.v1';
const NECONYAN_RAIL_ORDER_KEY = 'NeconyanWorkspaceRailOrder.v1';
const NECONYAN_RAIL_SECTIONS_KEY = 'NeconyanWorkspaceRailSections.v1';
const NECONYAN_ISSUES_URL = 'https://github.com/platberlitz/Neconyan/issues';
let neconyanRailOrder;
const neconyanRailGroups = {};
const neconyanRailButtons = new Map();
let neconyanRailRefreshId = 0;
let neconyanRailRefreshTimer = 0;
let cancelNeconyanRailPress = () => {};

// Each saved list may hold buttons from other sections, so Persona can live in Workspace.
// Buttons in a fixed section (the chat modes) never leave it, and nothing else joins it.
function normalizeNeconyanRailLayout(saved, defaults, fixed = ['modes']) {
    const home = new Map(Object.entries(defaults).flatMap(([name, ids]) => ids.map(id => [id, name])));
    const placed = new Set();
    const layout = {};
    for (const name of Object.keys(defaults)) {
        const list = Array.isArray(saved?.[name]) ? saved[name] : [];
        layout[name] = list.filter(id => {
            if (!home.has(id) || placed.has(id)) return false;
            if (home.get(id) !== name && (fixed.includes(name) || fixed.includes(home.get(id)))) return false;
            placed.add(id);
            return true;
        });
    }
    // A destination added in an update slots in between its default neighbours when both are there; anything else goes last.
    for (const [name, ids] of Object.entries(defaults)) {
        const order = layout[name];
        ids.forEach((id, index) => {
            if (placed.has(id)) return;
            const before = ids[index - 1];
            const after = ids[index + 1];
            if (order.includes(before) && order.includes(after)) order.splice(order.indexOf(before) + 1, 0, id);
            else order.push(id);
            placed.add(id);
        });
    }
    return layout;
}

function saveNeconyanRailOrder() {
    accountStorage.setItem(NECONYAN_RAIL_ORDER_KEY, JSON.stringify(neconyanRailOrder));
}

function applyNeconyanRailOrder() {
    // Turning Edit off, Restore defaults and the X all lay the rows out again, so
    // a row still held under a finger goes back first instead of floating on.
    cancelNeconyanRailPress();
    const enabled = neconyanRailOrder.enabled;
    const defaults = Object.fromEntries(Object.entries(neconyanRailGroups).map(([name, group]) => [name, group.defaults]));
    const layout = normalizeNeconyanRailLayout(neconyanRailOrder, defaults);
    const removed = new Set((Array.isArray(neconyanRailOrder.removed) ? neconyanRailOrder.removed : []).filter(id => neconyanRailButtons.has(id)));
    neconyanRailOrder.removed = [...removed];
    for (const [name, { host }] of Object.entries(neconyanRailGroups)) {
        neconyanRailOrder[name] = layout[name];
        for (const id of neconyanRailOrder[name]) {
            const button = neconyanRailButtons.get(id);
            host.appendChild(button);
            if (enabled) button.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Delete');
            else button.removeAttribute('aria-keyshortcuts');
            button.toggleAttribute('data-neconyan-rail-removed', removed.has(id));
            const remove = button.querySelector('.neconyan-rail-remove');
            if (remove) {
                remove.classList.toggle('fa-xmark', !removed.has(id));
                remove.classList.toggle('fa-plus', removed.has(id));
                remove.title = removed.has(id) ? t`Add back to the sidebar` : t`Remove from the sidebar`;
            }
        }
        host.classList.toggle('neconyan-rail-reordering', enabled);
        const group = neconyanRailGroups[name];
        if (group?.sortableReady) {
            $(host).sortable('option', 'disabled', !enabled);
        }
    }
    const rail = document.getElementById('neconyan-workspace-rail');
    rail?.classList.toggle('neconyan-rail-is-reordering', enabled);
    const bar = rail?.querySelector('[data-neconyan-rail-reorder-bar]');
    if (bar) bar.hidden = !enabled;
    rail?.querySelectorAll('[data-neconyan-rail-reorder-toggle]').forEach(toggle => {
        toggle.setAttribute('aria-pressed', String(enabled));
    });
    document.querySelectorAll('[data-sb-rail-reorder-input]').forEach(input => {
        input.checked = enabled;
        input.disabled = false;
    });
    document.querySelectorAll('[data-sb-rail-order-reset]').forEach(button => { button.disabled = false; });
}

function setNeconyanRailReordering(enabled) {
    if (!neconyanRailOrder) return;
    neconyanRailOrder.enabled = Boolean(enabled);
    applyNeconyanRailOrder();
    saveNeconyanRailOrder();
}

// Restores the default order and brings back every removed button.
function resetNeconyanRailOrder() {
    if (!neconyanRailOrder) return;
    for (const name of Object.keys(neconyanRailGroups)) neconyanRailOrder[name] = [];
    neconyanRailOrder.removed = [];
    applyNeconyanRailOrder();
    saveNeconyanRailOrder();
}

function setNeconyanRailButtonRemoved(id, removed) {
    if (!neconyanRailOrder || !neconyanRailButtons.has(id)) return;
    const others = (neconyanRailOrder.removed || []).filter(other => other !== id);
    neconyanRailOrder.removed = removed ? [...others, id] : others;
    applyNeconyanRailOrder();
    saveNeconyanRailOrder();
}

// A long press on a grip opens the phone's text menu or selection, which
// cancels the touch before the 750 ms drag delay ends.
function preventNeconyanRailGripMenu(event) {
    if (neconyanRailOrder?.enabled && event.target?.closest?.('.neconyan-rail-grip')) event.preventDefault();
}

function initializeNeconyanRailOrder(rail) {
    try {
        neconyanRailOrder = JSON.parse(accountStorage.getItem(NECONYAN_RAIL_ORDER_KEY));
    } catch { /* A malformed saved preference falls back to the default order. */ }
    neconyanRailOrder = { ...neconyanRailOrder, enabled: neconyanRailOrder?.enabled === true };
    const status = document.createElement('span');
    status.className = 'sr-only';
    status.setAttribute('role', 'status');
    rail.appendChild(status);
    const nav = rail.querySelector('.neconyan-rail-nav');
    const labels = {
        primary: t`Workspace`, advanced: t`Fine-tuning`, lore: t`Characters & Lore`,
        appearance: t`Appearance`, finer: t`Troubleshooting`, modes: t`Modes`,
    };
    const isFixed = name => name === 'modes';
    const idOf = button => button.dataset.neconyanRoute || button.dataset.neconyanChatMode;
    let suppressClickUntil = 0;
    let railSorting = false;
    let cancellingDrag = false;
    let releaseScrollAnchor = null;
    // The browser can take a press away part-way: a system gesture or an alert
    // sends touchcancel or pointercancel, and switching apps blurs or hides the
    // page without any touchend. Put the row back where it started and drop the
    // press, so nothing is left floating and the next drag starts cleanly.
    // jQuery UI's cancel() runs stop on the way, which must not save.
    const cancelRailPress = () => {
        try {
            for (const { host, sortableReady } of Object.values(neconyanRailGroups)) {
                const sortable = sortableReady && $(host).sortable('instance');
                if (!sortable) continue;
                if (sortable.dragging) {
                    cancellingDrag = true;
                    try {
                        sortable.cancel();
                    } finally {
                        cancellingDrag = false;
                    }
                } else if (sortable._mouseMoveDelegate) {
                    // Still inside the hold delay: clear jQuery UI's timer and
                    // listeners. A list that was never pressed has no listeners
                    // of its own, and _mouseUp would then take every sortable's
                    // document listeners off with it.
                    sortable._mouseUp(new $.Event('mouseup', { target: null }));
                }
            }
        } finally {
            railSorting = false;
            releaseScrollAnchor?.();
        }
    };
    cancelNeconyanRailPress = cancelRailPress;
    // jQuery UI inserts the placeholder and measures the rows before its start
    // callback runs, so scroll anchoring has to be off from the moment the grip
    // is pressed. Otherwise the browser can scroll the list by a row to keep its
    // place, sliding the rows under the finger. Without a drag it comes back on
    // when the press ends; after a drag, in stop; after an interruption, in
    // cancelRailPress.
    const holdScrollAnchor = () => {
        if (releaseScrollAnchor) return;
        const scroller = rail.querySelector('.neconyan-rail-scroll');
        if (scroller) scroller.style.overflowAnchor = 'none';
        const controller = new AbortController();
        const signal = controller.signal;
        releaseScrollAnchor = () => {
            controller.abort();
            releaseScrollAnchor = null;
            if (scroller) scroller.style.overflowAnchor = '';
        };
        const onPressEnd = () => {
            if (!railSorting) releaseScrollAnchor?.();
        };
        for (const type of ['pointerup', 'mouseup', 'touchend']) {
            document.addEventListener(type, onPressEnd, { capture: true, signal });
        }
        for (const type of ['pointercancel', 'touchcancel']) {
            document.addEventListener(type, cancelRailPress, { capture: true, signal });
        }
        window.addEventListener('blur', cancelRailPress, { signal });
        window.addEventListener('pagehide', cancelRailPress, { signal });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') cancelRailPress();
        }, { signal });
    };
    const saveOrder = button => {
        for (const [name, { host }] of Object.entries(neconyanRailGroups)) {
            neconyanRailOrder[name] = [...host.children].map(idOf).filter(id => neconyanRailButtons.has(id));
        }
        saveNeconyanRailOrder();
        const host = button.parentElement;
        const visible = [...host.children].filter(child => !child.hidden);
        const position = visible.indexOf(button) + 1;
        status.textContent = t`${button.getAttribute('aria-label')} moved to position ${position} of ${visible.length} in ${labels[host.dataset.neconyanRailGroup]}.`;
    };
    const toggleRemoved = button => {
        const removed = !button.hasAttribute('data-neconyan-rail-removed');
        setNeconyanRailButtonRemoved(idOf(button), removed);
        const name = button.getAttribute('aria-label');
        status.textContent = removed ? t`${name} removed from the sidebar.` : t`${name} added back to the sidebar.`;
    };
    // A move past the top or bottom of a section continues into the next open section.
    const moveAcrossSections = (button, up) => {
        const from = button.parentElement.dataset.neconyanRailGroup;
        if (isFixed(from)) return false;
        const names = Object.keys(neconyanRailGroups).filter(name => !isFixed(name)
            && (name === from || neconyanRailGroups[name].host.getClientRects().length));
        const target = neconyanRailGroups[names[names.indexOf(from) + (up ? -1 : 1)]]?.host;
        if (!target) return false;
        if (up) target.appendChild(button);
        else target.prepend(button);
        return true;
    };
    for (const [name, selector] of Object.entries({
        primary: '[data-neconyan-primary-nav]', advanced: '[data-neconyan-advanced-nav]', lore: '[data-neconyan-lore-nav]',
        appearance: '[data-neconyan-appearance-nav]', finer: '[data-neconyan-finer-nav]', modes: '[data-neconyan-mode-nav]',
    })) {
        const host = rail.querySelector(selector);
        host.dataset.neconyanRailGroup = name;
        const defaults = [...host.children].map(idOf);
        const group = { host, defaults, sortableReady: false };
        neconyanRailGroups[name] = group;
        for (const button of host.children) {
            neconyanRailButtons.set(idOf(button), button);
            button.dataset.neconyanRailHome = name;
            const grip = document.createElement('span');
            grip.className = 'neconyan-rail-grip fa-solid fa-grip-vertical';
            grip.setAttribute('aria-hidden', 'true');
            grip.title = t`Drag to reorder`;
            const remove = document.createElement('span');
            remove.className = 'neconyan-rail-remove fa-solid fa-xmark';
            remove.setAttribute('aria-hidden', 'true');
            button.append(remove, grip);
        }
        // Capture before the buttons' native navigation listeners and Touch Punch's synthetic click.
        // Stopping here also keeps the phone drawer open while editing.
        host.addEventListener('click', event => {
            const button = event.target.closest('.neconyan-rail-button');
            const removing = neconyanRailOrder.enabled && button?.parentElement === host
                && (event.target.closest('.neconyan-rail-remove') || button.hasAttribute('data-neconyan-rail-removed'));
            if (removing || event.target.closest('.neconyan-rail-grip') || Date.now() < suppressClickUntil) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            if (removing && Date.now() >= suppressClickUntil) toggleRemoved(button);
        }, true);
        host.addEventListener('keydown', event => {
            if (neconyanRailOrder.enabled && event.key === 'Delete' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                const button = event.target.closest('.neconyan-rail-button');
                if (button?.parentElement !== host) return;
                event.preventDefault();
                event.stopPropagation();
                toggleRemoved(button);
                return;
            }
            if (!neconyanRailOrder.enabled || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
            const button = event.target.closest('.neconyan-rail-button');
            if (button?.parentElement !== host) return;
            event.preventDefault();
            event.stopPropagation();
            const up = event.key === 'ArrowUp';
            let sibling = up ? button.previousElementSibling : button.nextElementSibling;
            while (sibling?.hidden) sibling = up ? sibling.previousElementSibling : sibling.nextElementSibling;
            if (sibling) {
                if (up) host.insertBefore(button, sibling);
                else host.insertBefore(button, sibling.nextElementSibling);
            } else if (!moveAcrossSections(button, up)) {
                return;
            }
            button.focus({ preventScroll: true });
            button.scrollIntoView({ block: 'nearest' });
            saveOrder(button);
        });
        const ensureSortable = () => {
            // jQuery UI creates its drag machinery, including position
            // measurement, at construction time. Build it only when a reorder
            // gesture actually starts, not on every page load. Sections that
            // share buttons are built together, because a drop target must
            // already be a sortable when the drag starts.
            if (!neconyanRailOrder.enabled || group.sortableReady) {
                return;
            }
            const connected = isFixed(name) ? [group] : Object.entries(neconyanRailGroups)
                .filter(([other, candidate]) => !isFixed(other) && !candidate.sortableReady).map(([, candidate]) => candidate);
            for (const target of connected) {
                $(target.host).sortable({
                    items: '> .neconyan-rail-button', handle: '.neconyan-rail-grip', cancel: '',
                    axis: 'y', containment: isFixed(name) ? 'parent' : nav, delay: getSortableDelay(),
                    connectWith: isFixed(name) ? false : '[data-neconyan-rail-group]:not([data-neconyan-rail-group="modes"], [hidden])',
                    disabled: false, tolerance: 'pointer',
                    placeholder: 'neconyan-rail-placeholder',
                    start: (_event, ui) => {
                        ui.placeholder.outerHeight(ui.item.outerHeight());
                        suppressClickUntil = Infinity;
                        railSorting = true;
                        holdScrollAnchor();
                    },
                    stop: (_event, ui) => {
                        railSorting = false;
                        releaseScrollAnchor?.();
                        suppressClickUntil = Date.now() + 400;
                        if (!cancellingDrag) saveOrder(ui.item[0]);
                    },
                });
                target.sortableReady = true;
            }
            group.sortableReady = true;
        };
        // Capture runs before jQuery UI's own mousedown listener and before
        // Touch Punch's synthetic click, so the first drag is not lost.
        const ensureSortableFromGrip = event => {
            if (event.target?.closest?.('.neconyan-rail-grip') && neconyanRailOrder.enabled) {
                holdScrollAnchor();
                ensureSortable();
            }
        };
        host.addEventListener('pointerdown', ensureSortableFromGrip, true);
        host.addEventListener('mousedown', ensureSortableFromGrip, true);
        host.addEventListener('touchstart', ensureSortableFromGrip, { capture: true, passive: true });
        host.addEventListener('contextmenu', preventNeconyanRailGripMenu);
        host.addEventListener('selectstart', preventNeconyanRailGripMenu);
    }
    initializeNeconyanRailReorderControls(rail);
    applyNeconyanRailOrder();
}

// An Edit button beside every section heading, and the Restore defaults and Done bar shown while editing.
function initializeNeconyanRailReorderControls(rail) {
    const scroller = rail.querySelector('.neconyan-rail-scroll');
    const toggles = [];
    let opener = null;
    for (const [name, { host }] of Object.entries(neconyanRailGroups)) {
        const heading = host.previousElementSibling;
        if (!heading) continue;
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'neconyan-rail-icon-button';
        toggle.dataset.neconyanRailReorderToggle = name;
        toggle.title = t`Edit sidebar`;
        toggle.setAttribute('aria-label', t`Edit sidebar`);
        toggle.innerHTML = '<i class="fa-solid fa-pen" aria-hidden="true"></i>';
        toggle.addEventListener('click', () => {
            const enabled = !neconyanRailOrder.enabled;
            if (enabled) {
                opener = toggle;
                const sectionToggle = heading.querySelector('[data-neconyan-section-toggle]');
                if (sectionToggle?.getAttribute('aria-expanded') === 'false') sectionToggle.click();
            }
            // The bar appears above the list; keep the pressed button where the finger or pointer left it.
            const before = toggle.getBoundingClientRect().top;
            setNeconyanRailReordering(enabled);
            if (scroller) scroller.scrollTop += toggle.getBoundingClientRect().top - before;
        });
        let actions = heading.querySelector(':scope > .neconyan-rail-section-actions');
        if (!actions) {
            actions = document.createElement('span');
            actions.className = 'neconyan-rail-section-actions';
            heading.append(actions);
        }
        actions.append(toggle);
        toggles.push(toggle);
    }
    const bar = document.createElement('div');
    bar.className = 'neconyan-rail-reorder-bar';
    bar.dataset.neconyanRailReorderBar = '';
    bar.hidden = true;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', t`Edit sidebar`);
    const hint = document.createElement('p');
    hint.textContent = t`Drag the grips to move buttons, even into another section. Press X to remove one.`;
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'neconyan-rail-reorder-reset';
    reset.textContent = t`Restore defaults`;
    reset.title = t`Restore sidebar defaults`;
    reset.addEventListener('click', () => resetNeconyanRailOrder());
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'neconyan-rail-reorder-done';
    done.textContent = t`Done`;
    done.addEventListener('click', () => {
        setNeconyanRailReordering(false);
        const target = opener?.getClientRects().length ? opener : toggles.find(toggle => toggle.getClientRects().length);
        target?.focus({ preventScroll: true });
    });
    const buttons = document.createElement('div');
    buttons.append(reset, done);
    bar.append(hint, buttons);
    scroller?.prepend(bar);
}

function isNeconyanRailCollapsed() {
    return accountStorage.getItem(NECONYAN_RAIL_COLLAPSED_KEY) === 'true';
}

function initializeNeconyanRailSections(rail) {
    let saved;
    try {
        saved = JSON.parse(accountStorage.getItem(NECONYAN_RAIL_SECTIONS_KEY));
    } catch { /* Invalid saved sections use their default expanded state. */ }
    const collapsed = { ...saved };
    for (const [name, selector] of Object.entries({
        workspace: '[data-neconyan-primary-nav]', advanced: '[data-neconyan-advanced-nav]',
        lore: '[data-neconyan-lore-nav]', appearance: '[data-neconyan-appearance-nav]',
        quickActions: '[data-neconyan-quick-actions]', finer: '[data-neconyan-finer-nav]',
        modes: '[data-neconyan-mode-nav]', recent: '[data-neconyan-recent-list]',
    })) {
        const panel = rail.querySelector(selector);
        const heading = panel.previousElementSibling;
        const label = heading.querySelector('span') || heading;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'neconyan-rail-section-toggle';
        button.dataset.neconyanSectionToggle = name;
        button.setAttribute('aria-label', label.textContent);
        panel.id = `neconyan-rail-section-${name}`;
        button.setAttribute('aria-controls', panel.id);
        button.innerHTML = '<span></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i>';
        button.querySelector('span').textContent = label.textContent;
        if (label === heading) heading.replaceChildren(button);
        else label.replaceWith(button);
        heading.classList.add('neconyan-rail-section-collapsible');
        const actions = heading.querySelectorAll(':scope > .neconyan-rail-icon-button');
        if (actions.length) {
            const group = document.createElement('span');
            group.className = 'neconyan-rail-section-actions';
            group.append(...actions);
            heading.append(group);
        }
        const apply = () => {
            panel.hidden = collapsed[name] === true;
            button.setAttribute('aria-expanded', String(!panel.hidden));
        };
        apply();
        button.addEventListener('click', () => {
            collapsed[name] = !panel.hidden;
            apply();
            accountStorage.setItem(NECONYAN_RAIL_SECTIONS_KEY, JSON.stringify(collapsed));
        });
    }
}

function setNeconyanRailCollapsed(collapsed) {
    const nextCollapsed = Boolean(collapsed);
    accountStorage.setItem(NECONYAN_RAIL_COLLAPSED_KEY, String(nextCollapsed));
    document.documentElement.dataset.neconyanSidebar = nextCollapsed ? 'closed' : 'open';
    const toggle = document.getElementById('neconyan-sidebar-toggle');
    toggle?.setAttribute('aria-expanded', String(!nextCollapsed));
    toggle?.setAttribute('aria-label', nextCollapsed ? t`Expand sidebar` : t`Collapse sidebar`);
    if (toggle instanceof HTMLButtonElement) {
        toggle.title = nextCollapsed ? t`Expand sidebar` : t`Collapse sidebar`;
        toggle.innerHTML = `<i class="fa-solid ${nextCollapsed ? 'fa-angles-right' : 'fa-angles-left'}" aria-hidden="true"></i>`;
    }
}

// Rail routes that open a bundled extension; the shell hides each button until its extension is installed.
const NECONYAN_RAIL_TOOL_ROUTES = Object.freeze({
    'gallery': 'quick-image-gen',
    'image-sandbox': 'image-sandbox',
    'chat-archive': 'neconyan-chats-archive',
    'preset-tools': 'third-party/Neconyan-Preset-Tools',
    'chat-completion-tabs': 'third-party/ChatCompletionTabs',
    'prompt-tags': 'third-party/Neconyan-PromptTags',
    'macro-enhanced': 'third-party/MacroEnhanced',
    'prompting-lab': 'third-party/Neconyan-Prompting-Lab',
    'deep-swipe': 'third-party/Neconyan-Deep-Swipe',
    'botsearcher': 'third-party/Neconyan-BotSearcher',
    'world-info-lab': 'third-party/Neconyan-WorldInfo-Lab',
    'lorebook-distiller': 'third-party/Neconyan-Lorebook-Distiller',
    'time-machine': 'third-party/Neconyan-Time-Machine',
    'termeownal-ui': 'third-party/Neconyan-Terminal-UI',
    'css-snippets': 'css-snippets',
    'regex-agent-themes': 'third-party/Neconyan-Regex-Agent-Themes',
    'debugger': 'neconyan-debugger',
});

function appendNeconyanRailButtons(host, routes) {
    if (!(host instanceof HTMLElement)) return;
    for (const [route, label, icon] of routes) {
        const button = createNeconyanRailButton({
            label,
            icon,
            route,
            onClick: () => activateNeconyanRailRoute(route),
        });
        const toolId = NECONYAN_RAIL_TOOL_ROUTES[route];
        if (toolId) {
            button.dataset.neconyanRailTool = toolId;
            button.hidden = true;
        }
        host.appendChild(button);
    }
}

function createNeconyanRailButton({ label, icon, route = '', onClick }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'neconyan-rail-button';
    button.dataset.neconyanRoute = route;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span></span>`;
    button.querySelector('span').textContent = label;
    button.addEventListener('click', event => {
        event.preventDefault();
        onClick?.();
    });
    return button;
}

// Simple Mode gives a few sidebar pages a plainer name; the usual name returns with the full sidebar.
/**
 * Simple Mode's whole memory page: one switch, one button and the latest summary.
 * Memory Shard does the work; Mewmory stays one link away for finer control.
 */
async function openStorySoFar() {
    const memory = globalThis.NeconyanAgents?.memoryShard;
    const page = document.createElement('div');
    page.className = 'neconyan-story-so-far';
    const title = document.createElement('h3');
    title.textContent = t`Story so far`;
    const intro = document.createElement('p');
    intro.textContent = t`When a chat gets long, the LLM writes down what happened so your character does not forget.`;
    const toggle = document.createElement('label');
    toggle.className = 'checkbox_label';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.storySoFarEnabled = 'true';
    const toggleText = document.createElement('span');
    toggleText.textContent = t`Write down long chats for me`;
    toggle.append(input, toggleText);
    const summarise = document.createElement('button');
    summarise.type = 'button';
    summarise.className = 'menu_button';
    summarise.dataset.storySoFarSummarise = 'true';
    summarise.textContent = t`Summarise now`;
    const summary = document.createElement('div');
    summary.className = 'neconyan-story-so-far-summary';
    summary.dataset.storySoFarSummary = 'true';
    summary.setAttribute('role', 'status');
    const finer = document.createElement('button');
    finer.type = 'button';
    finer.className = 'menu_button';
    finer.dataset.storySoFarMewmory = 'true';
    finer.textContent = t`Want finer control? Open Mewmory`;
    page.append(title, intro, toggle, summarise, summary, finer);

    const sync = () => {
        const state = memory?.getState?.() ?? { available: false, enabled: false, canSummarise: false, summary: '' };
        input.checked = Boolean(state.enabled);
        input.disabled = !state.available;
        summarise.disabled = !state.enabled || !state.canSummarise;
        summary.textContent = state.summary
            || (state.available ? t`Nothing written down yet. Open a chat and keep talking; the LLM starts once it gets long.` : t`Agents are still loading. Try again in a moment.`);
    };
    input.addEventListener('change', async () => {
        input.disabled = true;
        if (await memory?.setEnabled?.(input.checked) === false) {
            toastr.warning(t`That could not be saved. Try again in a moment.`);
        }
        sync();
    });
    summarise.addEventListener('click', async () => {
        summarise.disabled = true;
        summary.textContent = t`Writing it down...`;
        try {
            await memory?.summariseNow?.();
        } catch (error) {
            console.error('Story so far could not be summarised', error);
            toastr.warning(t`The LLM could not write it down. Check your connection, then try again.`);
        }
        sync();
    });
    sync();

    const popup = callGenericPopup(page, POPUP_TYPE.TEXT, '', { okButton: t`Done` });
    finer.addEventListener('click', () => {
        page.closest('dialog')?.querySelector('.popup-button-ok')?.click();
        globalThis.NeconyanShell?.openTab?.('left', 'mewmory');
    });
    await popup;
}

function syncNeconyanRailSimpleLabels() {
    const simple = document.documentElement.classList.contains(SIMPLE_MODE_CLASS);
    for (const [route, simpleLabel] of Object.entries(SIMPLE_MODE_RAIL_LABELS)) {
        for (const button of document.querySelectorAll(`#neconyan-workspace-rail .neconyan-rail-button[data-neconyan-route="${route}"]`)) {
            const span = button.querySelector('span');
            if (!span) continue;
            button.dataset.neconyanRailFullLabel ||= span.textContent;
            const next = translate(simple ? simpleLabel : button.dataset.neconyanRailFullLabel);
            const current = span.textContent;
            if (current === next) continue;
            span.textContent = next;
            button.title = button.title.replace(current, next);
            button.setAttribute('aria-label', (button.getAttribute('aria-label') || current).replace(current, next));
        }
    }
}

function watchNeconyanRailSimpleLabels() {
    syncNeconyanRailSimpleLabels();
    // The class also changes when account settings arrive, which sends no event.
    new MutationObserver(syncNeconyanRailSimpleLabels).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

function createNeconyanRailModeButton(mode) {
    const definition = NECONYAN_WORKSPACE_MODES.find(entry => entry.id === mode);
    const label = definition?.label || mode[0].toUpperCase() + mode.slice(1);
    const icon = definition?.icon || 'fa-circle';
    const button = createNeconyanRailButton({ label, icon, onClick: () => {
        const activation = globalThis.NeconyanShell?.activateMode?.(mode);
        if (activation === undefined) {
            window.dispatchEvent(new CustomEvent('sb:activate-neconyan-mode', { detail: { mode } }));
        }
    } });
    button.classList.add('neconyan-mode-button');
    button.removeAttribute('data-neconyan-route');
    button.dataset.neconyanChatMode = mode;
    button.setAttribute('aria-pressed', 'false');
    return button;
}

async function openNeconyanTemporaryChat() {
    if (is_send_press || is_group_generating) {
        toastr.info(t`Stop the current reply before starting a new chat.`);
        return false;
    }
    const sendTextArea = document.getElementById('send_textarea');
    focusSendTextarea(sendTextArea);
    await newAssistantChat({ temporary: true });
    globalThis.NeconyanShell?.closeWorkspace?.();
    hideWelcomeHome();
    focusSendTextarea(sendTextArea, { skipIOS: true });
    return true;
}

async function openNeconyanRecentChat(recentChat) {
    const chatFileName = recentChat?.chat_name || String(recentChat?.file_name || '').replace(/\.jsonl$/, '');
    let result;
    if (recentChat?.is_conversation) {
        result = await openRecentConversationChat(recentChat.avatar, recentChat.group, recentChat.conversation_branch_id);
    } else if (recentChat?.is_group) {
        result = await openRecentGroupChat(recentChat.group, chatFileName);
    } else {
        result = await openRecentCharacterChat(recentChat?.avatar, chatFileName);
    }
    if (result === true) globalThis.NeconyanShell?.closeWorkspace?.();
    return result;
}

let railRouteRequest = 0;

/**
 * Opens General Scratchpad from Home, the tour or an assistant row.
 * @param {string} [assistant] Assistant id to talk to, such as 'taro'
 */
async function openScratchpadFromWelcome(assistant = '') {
    railRouteRequest += 1;
    try {
        const { openScratchpad } = await import('./scratchpad/index.js');
        await openScratchpad({ assistant });
    } catch (error) {
        console.error('[Neconyan] Scratchpad could not open', error);
        globalThis.toastr?.error?.(t`Scratchpad could not open. Try reloading the page.`);
    }
}

function activateNeconyanRailRoute(route) {
    const shell = globalThis.NeconyanShell;
    if (route === 'gallery') {
        return shell?.openGallery?.();
    }
    const request = ++railRouteRequest;
    globalThis.NeconyanNotes?.onRoute?.(route);
    globalThis.NeconyanScratchpad?.onRoute?.(route);
    globalThis.NeconyanGames?.onRoute?.(route);
    if (Object.hasOwn(NECONYAN_RAIL_TOOL_ROUTES, route)) {
        globalThis.NeconyanNativeTools?.activate?.(NECONYAN_RAIL_TOOL_ROUTES[route]);
        return;
    }
    switch (route) {
        case 'litterbox':
            void import('./litterbox/index.js').then(module => module.openLitterbox()).catch(error => {
                console.error('[Neconyan] The Litterbox could not open', error);
                globalThis.toastr?.error?.(t`The Litterbox could not open. Try reloading the page.`);
            });
            break;
        case 'usage':
            void import('./usage/index.js').then(module => module.openUsage()).catch(error => {
                console.error('[Neconyan] Usage could not open', error);
                globalThis.toastr?.error?.(t`Usage could not open. Try reloading the page.`);
            });
            break;
        case 'notes':
            void import('./notebooks/notes-app.js')
                .then(module => module.openNotes())
                .catch(error => {
                    console.error('[Neconyan] Notes could not open', error);
                    globalThis.toastr?.error?.(t`Notes could not open. Try reloading the page.`);
                });
            break;
        case 'scratchpad':
            void import('./scratchpad/index.js')
                .then(module => request === railRouteRequest && module.openScratchpad())
                .catch(error => {
                    console.error('[Neconyan] Scratchpad could not open', error);
                    globalThis.toastr?.error?.(t`Scratchpad could not open. Try reloading the page.`);
                });
            break;
        case 'home':
            if (shell?.showHome) {
                return shell.showHome();
            }
            return openWelcomeScreen({ force: true });
        case 'new-chat':
            return openNeconyanTemporaryChat();
        case 'characters':
            shell?.openTab?.('characters', 'characters');
            break;
        case 'model':
            shell?.openTab?.('left', 'api');
            break;
        case 'presets':
            shell?.openTab?.('left', 'presets');
            break;
        case 'sampling':
            shell?.openTab?.('left', 'sampling');
            break;
        case 'formatting':
            shell?.openTab?.('left', 'advanced-formatting');
            break;
        case 'expressions':
        case 'regex':
            if (shell?.openIncludedTool?.(route)) break;
            void shell?.openExtensionSettings?.(route);
            break;
        case 'agents':
            shell?.openTab?.('left', 'agents');
            break;
        case 'mewmory':
            shell?.openTab?.('left', 'mewmory');
            break;
        case 'lorebooks':
            shell?.openTab?.('characters', 'world-info');
            break;
        case 'extensions':
            shell?.openTab?.('right', 'extensions');
            break;
        case 'persona':
            shell?.openTab?.('characters', 'persona');
            break;
        case 'pathfinder':
            // The tool page waits for Agents and offers Retry when it has not arrived.
            if (!globalThis.NeconyanAgents && shell?.openIncludedTool?.('pathfinder')) break;
            void globalThis.NeconyanAgents?.openPathfinder?.();
            break;
        case 'dialogue-colors':
            if (shell?.openIncludedTool?.('sillytavern-character-colors')) break;
            void globalThis.NeconyanExtensions?.focusUnit?.('Dialogue Colors');
            break;
        case 'quick-image-gen':
            if (shell?.openIncludedTool?.('quick-image-gen')) break;
            shell?.openTab?.('right', 'extensions');
            void globalThis.NeconyanExtensions?.focusUnit?.('Quick Image Gen');
            break;
        case 'background':
            shell?.openTab?.('right', 'background');
            break;
        case 'settings':
            shell?.openTab?.('right', 'settings');
            break;
        case 'server':
        case 'console-logs':
            shell?.openTab?.('right', route);
            break;
        case 'search':
            shell?.openGlobalSearch?.({ focusInput: true });
            break;
        default:
            break;
    }
}

function getNeconyanRecentChatLabel(recentChat) {
    const label = String(recentChat?.chat_name || recentChat?.conversation_branch_name || 'Untitled chat').trim() || 'Untitled chat';
    // A group entry whose member has no name joins two stand-ins, 'Character' and the branch; the localiser matches whole labels only, so each part is translated here.
    const branch = String(recentChat?.conversation_branch_name || '').trim();
    if (recentChat?.conversation_label_named === false && branch && label === `Character · ${branch}`) {
        return `${translate('Character')} · ${translate(branch)}`;
    }
    return label;
}

/** Whether the label holds a name someone wrote. 'Untitled chat' and the 'Conversation Mode' stand-in are the app's own; a group entry's label is the member's name and the branch, so it counts when either is a name. A record without the origin field (every roleplay chat) counts as named. */
function isNeconyanRecentChatLabelNamed(recentChat) {
    return Boolean(String(recentChat?.chat_name || recentChat?.conversation_branch_name || '').trim()) && recentChat?.conversation_label_named !== false;
}

const neconyanRailRecentSnapshots = new WeakMap();

function renderNeconyanRailRecentChats(chats) {
    const recentHost = document.querySelector('#neconyan-workspace-rail [data-neconyan-recent-list]');
    if (!(recentHost instanceof HTMLElement)) {
        return;
    }

    const visibleChats = Array.isArray(chats) ? chats.slice(0, 6) : [];
    // Include the full action payload: retained buttons must still open the right chat.
    const snapshot = JSON.stringify([visibleChats, document.documentElement.lang,
        translate('Character'), translate('Group chat'), translate('Chat')]);
    if (neconyanRailRecentSnapshots.get(recentHost) === snapshot) return;
    neconyanRailRecentSnapshots.set(recentHost, snapshot);
    recentHost.replaceChildren();
    if (!visibleChats.length) {
        const empty = document.createElement('p');
        empty.className = 'neconyan-rail-empty';
        empty.textContent = 'No recent chats';
        recentHost.appendChild(empty);
        return;
    }

    for (const recentChat of visibleChats) {
        const label = getNeconyanRecentChatLabel(recentChat);
        const labelNamed = isNeconyanRecentChatLabelNamed(recentChat);
        // The owner is a name someone wrote, or the app's own 'Character', 'Group chat' or 'Chat'. The localiser skips a protected button whole, so those are translated here.
        const ownerNamed = Boolean(recentChat.char_name) && recentChat.char_name_named !== false;
        const owner = ownerNamed ? String(recentChat.char_name).trim() : translate(recentChat.char_name ? 'Character' : recentChat.is_group ? 'Group chat' : 'Chat');
        const button = createNeconyanRailButton({
            label,
            icon: recentChat.is_conversation ? 'fa-comments' : recentChat.is_group ? 'fa-users' : 'fa-message',
            route: 'recent-chat',
            onClick: () => void openNeconyanRecentChat(recentChat),
        });
        button.dataset.neconyanRecentKey = PinnedChatsManager.getKey(recentChat);
        if (labelNamed) {
            button.setAttribute('translate', 'no');
        }
        const detail = document.createElement('small');
        detail.textContent = owner;
        if (!labelNamed && ownerNamed) {
            detail.setAttribute('translate', 'no');
        }
        button.appendChild(detail);
        recentHost.appendChild(button);
    }
}

async function refreshNeconyanRail({ force = false } = {}) {
    const rail = document.getElementById('neconyan-workspace-rail');
    if (!(rail instanceof HTMLElement)) {
        return;
    }
    if (force) {
        invalidateRecentChats();
    }

    const refreshId = ++neconyanRailRefreshId;
    try {
        const chats = await getRecentChats();
        if (refreshId === neconyanRailRefreshId) {
            renderNeconyanRailRecentChats(chats);
        }
    } catch (error) {
        console.warn('Failed to refresh Neconyan recent chats.', error);
    }
}

function scheduleNeconyanRailRefresh({ invalidate = true } = {}) {
    if (invalidate) {
        invalidateRecentChats();
    }
    window.clearTimeout(neconyanRailRefreshTimer);
    neconyanRailRefreshTimer = window.setTimeout(() => {
        neconyanRailRefreshTimer = 0;
        void refreshNeconyanRail();
    }, 160);
}

let homeLibraryRefreshTimer = 0;

/** Home stays open behind a delete, so refresh its recent chats once the burst of events settles. */
function scheduleHomeLibraryRefresh() {
    if (!document.body.classList.contains('neconyan-home-visible')) {
        return;
    }
    window.clearTimeout(homeLibraryRefreshTimer);
    homeLibraryRefreshTimer = window.setTimeout(() => {
        homeLibraryRefreshTimer = 0;
        if (document.body.classList.contains('neconyan-home-visible')) {
            void refreshWelcomeScreen();
        }
    }, 160);
}

function ensureNeconyanRail() {
    if (!document.body || document.getElementById('neconyan-workspace-rail')) {
        return;
    }

    const rail = document.createElement('aside');
    rail.id = 'neconyan-workspace-rail';
    rail.className = 'neconyan-workspace-rail';
    rail.setAttribute('aria-label', 'Neconyan workspace navigation');
    rail.innerHTML = `
        <div class="neconyan-rail-brand">
            <img src="img/icon-64x64.png" alt="" width="28" height="28">
            <span>Neconyan</span>
            <button id="neconyan-sidebar-toggle" class="neconyan-rail-icon-button" type="button" aria-label="Collapse sidebar" aria-expanded="true" title="Collapse sidebar">
                <i class="fa-solid fa-angles-left" aria-hidden="true"></i>
            </button>
        </div>
        <button class="neconyan-rail-new" type="button" data-neconyan-route="new-chat">
            <i class="fa-solid fa-plus" aria-hidden="true"></i><span>New chat</span>
            ${NECONYAN_WHISKERS}
        </button>
        <div class="neconyan-rail-scroll">
            <nav class="neconyan-rail-nav" aria-label="Workspace">
                <div class="neconyan-rail-section-label">Workspace</div>
                <div data-neconyan-primary-nav></div>
                <section class="neconyan-rail-advanced neconyan-rail-fine-tuning" aria-labelledby="neconyan-rail-advanced-title">
                    <div id="neconyan-rail-advanced-title" class="neconyan-rail-section-heading"><span>Fine-tuning</span></div>
                    <div data-neconyan-advanced-nav></div>
                </section>
                <section class="neconyan-rail-advanced" aria-labelledby="neconyan-rail-lore-title">
                    <div id="neconyan-rail-lore-title" class="neconyan-rail-section-heading"><span>Characters &amp; Lore</span></div>
                    <div data-neconyan-lore-nav></div>
                </section>
                <section class="neconyan-rail-advanced" aria-labelledby="neconyan-rail-appearance-title">
                    <div id="neconyan-rail-appearance-title" class="neconyan-rail-section-heading"><span>Appearance</span></div>
                    <div data-neconyan-appearance-nav></div>
                </section>
                <section class="neconyan-rail-advanced" aria-labelledby="neconyan-rail-quick-actions-title">
                    <div id="neconyan-rail-quick-actions-title" class="neconyan-rail-section-heading"><span>Quick Actions</span><button class="neconyan-rail-icon-button" type="button" data-neconyan-edit-quick-actions aria-label="Edit Quick Actions" title="Edit Quick Actions"><i class="fa-solid fa-pen" aria-hidden="true"></i></button></div>
                    <div data-neconyan-quick-actions></div>
                </section>
                <section class="neconyan-rail-advanced neconyan-rail-finer" aria-labelledby="neconyan-rail-finer-title">
                    <div id="neconyan-rail-finer-title" class="neconyan-rail-section-heading"><span>Troubleshooting</span></div>
                    <div data-neconyan-finer-nav></div>
                </section>
                <div class="neconyan-rail-simple-exit" data-neconyan-simple-exit></div>
                <div class="neconyan-rail-section-label neconyan-rail-modes-label">Modes</div>
                <div data-neconyan-mode-nav></div>
            </nav>
            <div class="neconyan-rail-recent">
                <div class="neconyan-rail-section-heading"><span>Recent</span><button class="neconyan-rail-icon-button" type="button" data-neconyan-open-archive aria-label="Open Chat Archive" title="Open Chat Archive"><i class="fa-solid fa-box-archive" aria-hidden="true"></i></button><button class="neconyan-rail-icon-button" type="button" data-neconyan-refresh-recent aria-label="Refresh recent chats" title="Refresh recent chats"><i class="fa-solid fa-rotate" aria-hidden="true"></i></button></div>
                <div data-neconyan-recent-list></div>
            </div>
        </div>
        <div class="neconyan-rail-footer">
            <button class="neconyan-rail-footer-action" type="button" data-neconyan-route="search" data-sb-universal-search-trigger="true"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><span>Search</span><kbd>/</kbd></button>
            <button class="neconyan-rail-footer-action" type="button" data-neconyan-route="settings"><i class="fa-solid fa-gear" aria-hidden="true"></i><span>Settings</span></button>
        </div>
    `;

    appendNeconyanRailButtons(rail.querySelector('[data-neconyan-primary-nav]'), [
        ['home', 'Home', 'fa-house'],
        ['characters', 'Characters', 'fa-address-card'],
        ['model', 'Connections', 'fa-plug'],
        ['agents', 'Agents', 'fa-cat'],
        ['mewmory', 'Mewmory', 'fa-brain'],
        ['lorebooks', 'Lorebooks', 'fa-book-atlas'],
        ['notes', 'Notebooks', 'fa-note-sticky'],
        ['scratchpad', 'Scratchpad', 'fa-clipboard-list'],
        ['gallery', 'Gallery', 'fa-images'],
        ['chat-archive', 'Chat Archive', 'fa-box-archive'],
        ['litterbox', 'Litterbox', 'fa-trash-can'],
        ['usage', 'Usage', 'fa-chart-simple'],
        ['extensions', 'Extensions', 'fa-cubes'],
    ]);
    const scratchpadRailButton = rail.querySelector('[data-neconyan-primary-nav] [data-neconyan-route="scratchpad"]');
    if (scratchpadRailButton instanceof HTMLElement) {
        scratchpadRailButton.title = t`Scratchpad: ask Miso, Taro or Nori about Neconyan or any everyday question.`;
    }

    const simpleExit = createNeconyanRailButton({
        label: 'Show all features',
        icon: 'fa-layer-group',
        onClick: () => {
            setSimpleModeEnabled(false);
            toastr.info(t`Simple Mode is off. Turn it back on from Settings → Layout → Simple Mode.`);
        },
    });
    delete simpleExit.dataset.neconyanRoute;
    simpleExit.title = t`Simple Mode is on. Show every feature again.`;
    const simpleMemory = createNeconyanRailButton({
        label: 'Memory',
        icon: 'fa-book-bookmark',
        onClick: () => void openStorySoFar(),
    });
    delete simpleMemory.dataset.neconyanRoute;
    simpleMemory.dataset.neconyanSimpleMemory = 'true';
    simpleMemory.title = t`See what has been written down about this chat so far.`;
    const simpleUpdates = createNeconyanRailButton({
        label: 'Updates',
        icon: 'fa-cloud-arrow-down',
        onClick: () => window.NeconyanShell?.openTab?.('right', 'server'),
    });
    delete simpleUpdates.dataset.neconyanRoute;
    simpleUpdates.dataset.neconyanSimpleUpdates = 'true';
    const reloadWorkspace = () => void import('../script.js').then(({ reloadNeconyanWorkspace }) => reloadNeconyanWorkspace());
    const createReloadButton = (route = '') => createNeconyanRailButton({
        label: t`Reload Neconyan`, icon: 'fa-rotate', route, onClick: reloadWorkspace,
    });
    const simpleReload = createReloadButton();
    delete simpleReload.dataset.neconyanRoute;
    rail.querySelector('[data-neconyan-simple-exit]')?.append(simpleMemory, simpleUpdates, simpleReload, simpleExit);

    const modeNav = rail.querySelector('[data-neconyan-mode-nav]');
    if (modeNav instanceof HTMLElement) {
        for (const { id } of NECONYAN_WORKSPACE_MODES) {
            modeNav.appendChild(createNeconyanRailModeButton(id));
        }
    }

    appendNeconyanRailButtons(rail.querySelector('[data-neconyan-advanced-nav]'), [
        ['presets', 'Presets', 'fa-sliders'],
        ['sampling', 'Sampling', 'fa-wave-square'],
        ['formatting', 'Formatting', 'fa-text-height'],
        ['regex', translate('Regexes', 'ext_regex_title'), 'fa-code'],
        ['preset-tools', 'Preset Tools', 'fa-toolbox'],
        ['chat-completion-tabs', 'Chat Completion Tabs', 'fa-table-columns'],
        ['prompt-tags', 'Prompt Tags', 'fa-tags'],
        ['macro-enhanced', 'Macro Enhanced', 'fa-wand-magic-sparkles'],
        ['prompting-lab', 'Prompting Lab', 'fa-flask'],
        ['deep-swipe', 'Deep Swipe', 'fa-arrows-up-down'],
    ]);

    appendNeconyanRailButtons(rail.querySelector('[data-neconyan-lore-nav]'), [
        ['persona', 'Persona', 'fa-face-smile'],
        ['expressions', t`Character Expressions`, 'fa-masks-theater'],
        ['quick-image-gen', 'Quick Image Gen', 'fa-image'],
        ['image-sandbox', 'Image Sandbox', 'fa-paintbrush'],
        ['botsearcher', 'BotSearcher', 'fa-binoculars'],
        ['pathfinder', 'Pawthfinder', 'fa-diamond-turn-right'],
        ['world-info-lab', 'World Info Lab', 'fa-book-open-reader'],
        ['lorebook-distiller', 'Lorebook Distiller', 'fa-book-medical'],
        ['time-machine', 'Card & Lorebook Time Machine', 'fa-clock-rotate-left'],
    ]);

    appendNeconyanRailButtons(rail.querySelector('[data-neconyan-appearance-nav]'), [
        ['background', 'Background', 'fa-panorama'],
        ['dialogue-colors', 'Dialogue Colors', 'fa-palette'],
        ['termeownal-ui', 'Termeownal UI', 'fa-laptop-code'],
        ['css-snippets', 'CSS Snippets', 'fa-list-check'],
        ['regex-agent-themes', 'Regex Agent Themes', 'fa-brush'],
    ]);

    const finerNav = rail.querySelector('[data-neconyan-finer-nav]');
    appendNeconyanRailButtons(finerNav, [
        ['server', 'Server', 'fa-server'],
        ['console-logs', 'Console Logs', 'fa-terminal'],
        ['debugger', 'Debugger', 'fa-bug-slash'],
    ]);
    const reportIssueButton = createNeconyanRailButton({
        label: 'Report an Issue',
        icon: 'fa-bug',
        route: 'report-issue',
        onClick: () => window.open(NECONYAN_ISSUES_URL, '_blank', 'noopener,noreferrer'),
    });
    reportIssueButton.title = 'Opens the Neconyan GitHub issues page in a new tab';
    finerNav.append(createReloadButton('reload-workspace'), reportIssueButton);

    rail.querySelector('[data-neconyan-route="new-chat"]').addEventListener('click', () => activateNeconyanRailRoute('new-chat'));
    rail.querySelectorAll('[data-neconyan-route="search"], [data-neconyan-route="settings"]').forEach(button => {
        button.addEventListener('click', () => activateNeconyanRailRoute(button.dataset.neconyanRoute));
    });
    rail.querySelector('[data-neconyan-refresh-recent]').addEventListener('click', () => void refreshNeconyanRail({ force: true }));
    rail.querySelector('[data-neconyan-open-archive]').addEventListener('click', () => openNeconyanChatArchive());
    rail.querySelector('[data-neconyan-edit-quick-actions]').addEventListener('click', () => globalThis.NeconyanShell?.editQuickActions?.());
    rail.querySelector('#neconyan-sidebar-toggle').addEventListener('click', () => {
        const collapsed = document.documentElement.dataset.neconyanSidebar === 'closed';
        setNeconyanRailCollapsed(!collapsed);
    });

    document.body.insertBefore(rail, document.getElementById('sheld') || document.body.firstChild);
    initializeNeconyanRailSections(rail);
    initializeNeconyanRailOrder(rail);
    globalThis.NeconyanShell?.refreshRailQuickActions?.();
    globalThis.NeconyanNativeTools?.mount?.();
    initializeNeconyanHome(rail);
    document.body.classList.add('neconyan-rail-ready');
    window.dispatchEvent(new Event('neconyan:rail-ready'));
    setNeconyanRailCollapsed(isNeconyanRailCollapsed());
    void refreshNeconyanRail();
}

function getWelcomeHost() {
    const sheld = document.getElementById('sheld');
    if (!(sheld instanceof HTMLElement)) {
        return document.getElementById('chat');
    }

    let host = document.getElementById('neconyan-home-host');
    if (!(host instanceof HTMLElement)) {
        host = document.createElement('div');
        host.id = 'neconyan-home-host';
        host.setAttribute('role', 'region');
        host.setAttribute('aria-label', 'Home');
        sheld.prepend(host);
    }

    return host;
}

export function concealWelcomeHome() {
    welcomeRequestId++;
    const wasVisible = document.body.classList.contains('neconyan-home-visible');
    document.body.classList.remove('neconyan-home-visible');
    if (wasVisible) {
        clearHomePersonaChoice();
        // Every way out of Home passes here, so the chat it uncovers eases in.
        revealChat(document.getElementById('chat'));
        window.dispatchEvent(new Event('neconyan:home-hidden'));
    }
}

globalThis.NeconyanWelcome = {
    ...(globalThis.NeconyanWelcome ?? {}),
    concealHome: concealWelcomeHome,
    isRailReordering: () => neconyanRailOrder?.enabled,
    setRailReordering: setNeconyanRailReordering,
    resetRailOrder: resetNeconyanRailOrder,
    activateRoute: activateNeconyanRailRoute,
};

export function hideWelcomeHome() {
    concealWelcomeHome();
    document.querySelector('.welcomePanel')?.remove();
}

function focusActiveComposer() {
    if (typeof power_user !== 'undefined' && power_user?.auto_focus_chat_input === false) {
        return;
    }
    const conversationInput = document.getElementById('sb_conversation_input');
    const roleplayInput = document.getElementById('send_textarea');
    const activeComposer = conversationInput instanceof HTMLElement
        && document.getElementById('sheld')?.dataset.sbConversationMode === 'on'
        ? conversationInput
        : roleplayInput;
    activeComposer?.focus?.({ preventScroll: false });
}

/**
 * Opens a recent character chat.
 * @param {string} avatarId Avatar file name
 * @param {string} fileName Chat file name
 */
async function openRecentCharacterChat(avatarId, fileName) {
    const characterId = characters.findIndex(x => x.avatar === avatarId);
    if (characterId === -1) {
        console.error(`Character not found for avatar ID: ${avatarId}`);
        return false;
    }

    try {
        const selected = await selectCharacterById(characterId, { chatName: fileName });
        if (!selected) {
            // null: a newer open took over, so nothing failed. A character deleted while it opened has already said
            // 'Character not found.', and trying again would not help.
            const stillListed = characters.some(character => character.avatar === avatarId);
            if (selected === false && stillListed) toastr.warning(t`Could not open that recent chat. Try again.`);
            return false;
        }
        setActiveCharacter(avatarId);
        saveSettingsDebounced();
        const currentChatId = getCurrentChatId();
        if (currentChatId === fileName) {
            console.debug(`Chat ${fileName} is already open.`);
            hideWelcomeHome();
            return true;
        }
        await openCharacterChat(fileName);
        if (getCurrentChatId() === fileName) hideWelcomeHome();
        return getCurrentChatId() === fileName;
    } catch (error) {
        console.error('Error opening recent chat:', error);
        toastr.error(t`Could not open that recent chat. Try again.`);
        return false;
    }
}

/**
 * Opens a character in Conversation Mode from the welcome page.
 * @param {string} avatarId Avatar file name
 * @param {string} groupId Group ID, when opening a group-scoped Conversation
 * @param {string} branchId Conversation branch ID
 */
async function openRecentConversationChat(avatarId, groupId = '', branchId = '') {
    try {
        // A row keeps the pal it was drawn with; after a member edit the group's chat may sit with another pal.
        const target = groupId ? (await import('./neconyan-conversation/dm-edits.js')).resolveConversationHomeRowAvatar(avatarId, groupId) : avatarId;
        if (target === '') {
            toastr.warning(t`Could not open Conversation Mode for this chat.`);
            await refreshWelcomeScreen();
            return false;
        }
        const characterId = characters.findIndex(x => x.avatar === target);
        if (characterId === -1) {
            console.error(`Character not found for avatar ID: ${target}`);
            return false;
        }
        setConversationWelcomeOpeningSuppressed(true);
        const conversationModule = await import('./neconyan-conversation.js');
        const opened = conversationModule.openConversationWorkspaceForAvatar?.(target, {
            branchId,
            groupId: groupId || null,
            showToast: false,
        });
        if (!opened) {
            setConversationWelcomeOpeningSuppressed(false);
            toastr.warning(t`Could not open Conversation Mode for this chat.`);
            return false;
        }
        hideWelcomeHome();
        clearConversationWelcomeOpeningSuppressionAfterRender();
        return true;
    } catch (error) {
        setConversationWelcomeOpeningSuppressed(false);
        console.error('Error opening conversation chat:', error);
        toastr.error(t`Could not open that Conversation chat. Try again.`);
        return false;
    }
}

/**
 * Renames a Conversation Mode branch from the welcome page.
 * @param {string} avatarId Avatar file name
 * @param {string} groupId Group ID, when renaming a group-scoped Conversation
 * @param {string} branchId Conversation branch ID
 * @param {string} branchName Current branch name
 * @param {RecentChat|undefined} recentChat Recent chat record
 */
async function renameRecentConversationChat(avatarId, groupId, branchId, branchName, recentChat) {
    try {
        const target = groupId ? (await import('./neconyan-conversation/dm-edits.js')).resolveConversationHomeRowAvatar(avatarId, groupId) : avatarId;
        if (target === '') {
            toastr.warning(t`Could not rename Conversation chat.`);
            await refreshWelcomeScreen();
            return;
        }
        const popupText = await renderTemplateAsync('chatRename');
        const newName = await callGenericPopup(popupText, POPUP_TYPE.INPUT, branchName);
        if (!newName || typeof newName !== 'string' || newName === branchName) {
            return;
        }

        const conversationModule = await import('./neconyan-conversation.js');
        const renamed = conversationModule.renameConversationBranch?.(target, branchId, newName, { groupId });
        if (!renamed) {
            toastr.warning(t`Could not rename Conversation chat.`);
            return;
        }

        if (recentChat && !groupId) {
            PinnedChatsManager.rename(recentChat, newName.trim());
        }
        await refreshWelcomeScreen();
        toastr.success(t`Chat renamed.`);
    } catch (error) {
        console.error('Error renaming recent Conversation chat:', error);
        toastr.error(t`Could not rename that Conversation chat. Try again.`);
    }
}

/**
 * Deletes a Conversation Mode branch from the welcome page.
 * @param {string} avatarId Avatar file name
 * @param {string} groupId Group ID, when deleting a group-scoped Conversation
 * @param {string} branchId Conversation branch ID
 * @param {RecentChat|undefined} recentChat Recent chat record
 */
async function deleteRecentConversationChat(avatarId, groupId, branchId, recentChat) {
    try {
        const edits = await import('./neconyan-conversation/dm-edits.js');
        const target = groupId ? edits.resolveConversationHomeRowAvatar(avatarId, groupId) : avatarId;
        if (target === '') {
            toastr.warning(t`Could not delete Conversation chat.`);
            await refreshWelcomeScreen();
            return;
        }
        const chat = edits.describeConversationHomeChat(target, branchId, { groupId });
        if (chat.only) {
            // The DM's only chat: deleting it deletes the DM, exactly as the Pals bin button does (same words, same server request).
            const copy = edits.getConversationDmDeleteCopy({ avatar: target, groupId });
            // A string given to the popup is set as HTML and the copy holds a name someone else wrote, so it is escaped here, as the finished text.
            const move = await confirmDelete({ today: () => callGenericPopup(escapeHtml(copy.confirm), POPUP_TYPE.CONFIRM), ask: copy.ask });
            if (!move) {
                return;
            }
            try {
                if (!await edits.deleteConversationDm({ avatar: target, groupId, move })) return;
            } catch (error) {
                console.error('Error deleting recent Conversation DM:', error);
                toastr.error(copy.failed);
                await refreshWelcomeScreen();
                return;
            }
            if (recentChat) {
                PinnedChatsManager.remove(recentChat);
            }
            await refreshWelcomeScreen();
            if (!await move.offerUndo()) toastr.success(copy.success, '', { escapeHtml: true });
            return;
        }

        const confirm = await callGenericPopup(t`Delete the Chat File?`, POPUP_TYPE.CONFIRM);
        if (!confirm) {
            return;
        }

        const result = await edits.deleteConversationHomeChat(target, branchId, { groupId });
        if (!result.deleted) {
            toastr.warning(t`Could not delete Conversation chat.`);
            return;
        }
        if (!result.saved) {
            // The save notice has already said what happened.
            await refreshWelcomeScreen();
            return;
        }

        if (recentChat) {
            PinnedChatsManager.remove(recentChat);
        }
        await refreshWelcomeScreen();
        toastr.success(t`Chat deleted.`);
    } catch (error) {
        console.error('Error deleting recent Conversation chat:', error);
        toastr.error(t`Could not delete that Conversation chat. Try again.`);
    }
}

/**
 * Opens a recent group chat.
 * @param {string} groupId Group ID
 * @param {string} fileName Chat file name
 */
async function openRecentGroupChat(groupId, fileName) {
    const group = groups.find(x => x.id === groupId);
    if (!group) {
        console.error(`Group not found for ID: ${groupId}`);
        return false;
    }

    try {
        const selected = await openGroupById(groupId, { chatId: fileName });
        if (!selected) {
            // null: the open started but a newer one won, or its failure is already on screen.
            if (selected === false) toastr.warning(t`Could not open that recent group chat. Try again.`);
            return false;
        }
        setActiveGroup(groupId);
        saveSettingsDebounced();
        const currentChatId = getCurrentChatId();
        if (currentChatId === fileName) {
            console.debug(`Chat ${fileName} is already open.`);
            hideWelcomeHome();
            return true;
        }
        await openGroupChat(groupId, fileName);
        if (getCurrentChatId() === fileName) hideWelcomeHome();
        return getCurrentChatId() === fileName;
    } catch (error) {
        console.error('Error opening recent group chat:', error);
        toastr.error(t`Could not open that recent group chat. Try again.`);
        return false;
    }
}

/**
 * Renames a recent character chat.
 * @param {string} avatarId Avatar file name
 * @param {string} fileName Chat file name
 */
async function renameRecentCharacterChat(avatarId, fileName) {
    const characterId = characters.findIndex(x => x.avatar === avatarId);
    if (characterId === -1) {
        console.error(`Character not found for avatar ID: ${avatarId}`);
        return;
    }
    // renameGroupOrCharacterChat shows its own popup for every failure except an AbortError.
    let popupShown = false;
    try {
        const popupText = await renderTemplateAsync('chatRename');
        const newName = await callGenericPopup(popupText, POPUP_TYPE.INPUT, fileName);
        if (!newName || typeof newName !== 'string' || newName === fileName) {
            console.log('No new name provided, aborting');
            return;
        }
        await renameGroupOrCharacterChat({
            characterId: String(characterId),
            oldFileName: fileName,
            newFileName: newName,
            loader: false,
        }).catch((error) => {
            popupShown = error?.name !== 'AbortError';
            throw error;
        });
        await refreshWelcomeScreen();
        toastr.success(t`Chat renamed.`);
    } catch (error) {
        console.error('Error renaming recent character chat:', error);
        if (!popupShown) {
            toastr.error(t`Could not rename that recent chat. Try again.`);
        }
    }
}

/**
 * Renames a recent group chat.
 * @param {string} groupId Group ID
 * @param {string} fileName Chat file name
 */
async function renameRecentGroupChat(groupId, fileName) {
    const group = groups.find(x => x.id === groupId);
    if (!group) {
        console.error(`Group not found for ID: ${groupId}`);
        return;
    }
    let popupShown = false;
    try {
        const popupText = await renderTemplateAsync('chatRename');
        const newName = await callGenericPopup(popupText, POPUP_TYPE.INPUT, fileName);
        if (!newName || newName === fileName) {
            console.log('No new name provided, aborting');
            return;
        }
        await renameGroupOrCharacterChat({
            groupId: String(groupId),
            oldFileName: fileName,
            newFileName: String(newName),
            loader: false,
        }).catch((error) => {
            popupShown = error?.name !== 'AbortError';
            throw error;
        });
        await refreshWelcomeScreen();
        toastr.success(t`Group chat renamed.`);
    } catch (error) {
        console.error('Error renaming recent group chat:', error);
        if (!popupShown) {
            toastr.error(t`Could not rename that recent group chat. Try again.`);
        }
    }
}

/**
 * Deletes a recent character chat.
 * @param {string} avatarId Avatar file name
 * @param {string} fileName Chat file name
 */
async function deleteRecentCharacterChat(avatarId, fileName) {
    const characterId = characters.findIndex(x => x.avatar === avatarId);
    if (characterId === -1) {
        console.error(`Character not found for avatar ID: ${avatarId}`);
        return;
    }
    try {
        const move = await confirmDelete({
            today: () => callGenericPopup(t`Delete the Chat File?`, POPUP_TYPE.CONFIRM),
            ask: { title: t`Move this chat to the Litterbox?`, lines: [fileName], gone: { kind: 'chat', label: fileName } },
        });
        if (!move) {
            console.log('Deletion cancelled by user');
            return;
        }
        const deleted = await deleteCharacterChatByName(String(characterId), fileName, { move });
        if (!deleted) {
            return;
        }
        PinnedChatsManager.removeDeleted({ avatar: avatarId, fileName });
        await refreshWelcomeScreen();
        if (!await move.offerUndo()) toastr.success(t`Chat deleted.`);
    } catch (error) {
        console.error('Error deleting recent character chat:', error);
        toastr.error(t`Could not delete that recent chat. Try again.`);
    }
}

/**
 * Deletes a recent group chat.
 * @param {string} groupId Group ID
 * @param {string} fileName Chat file name
 */
async function deleteRecentGroupChat(groupId, fileName) {
    const group = groups.find(x => x.id === groupId);
    if (!group) {
        console.error(`Group not found for ID: ${groupId}`);
        return;
    }
    try {
        const move = await confirmDelete({
            today: () => callGenericPopup(t`Delete the Chat File?`, POPUP_TYPE.CONFIRM),
            ask: { title: t`Move this chat to the Litterbox?`, lines: [fileName], gone: { kind: 'chat', label: fileName } },
        });
        if (!move) {
            console.log('Deletion cancelled by user');
            return;
        }
        const deleted = await deleteGroupChatByName(groupId, fileName, { move });
        if (!deleted) {
            return;
        }
        PinnedChatsManager.removeDeleted({ group: groupId, fileName });
        await refreshWelcomeScreen();
        if (!await move.offerUndo()) toastr.success(t`Group chat deleted.`);
    } catch (error) {
        console.error('Error deleting recent group chat:', error);
        toastr.error(t`Could not delete that recent group chat. Try again.`);
    }
}

/**
 * Reopens the welcome screen and restores the scroll position.
 * @param {object} param Additional parameters
 * @param {RecentChat} [param.flashChat] Recent chat to flash (if any)
 * @returns {Promise<void>}
 */
async function refreshWelcomeScreen({ flashChat = null } = {}) {
    invalidateRecentChats();
    const chatElement = getWelcomeHost();
    if (!chatElement) {
        console.error('Chat element not found');
        return;
    }

    const scrollTop = chatElement.scrollTop;
    const scrollHeight = chatElement.scrollHeight;
    const currentPanel = getWelcomeHost()?.querySelector('.welcomePanel');
    const recentChatFilter = currentPanel instanceof HTMLElement ? currentPanel.dataset.recentChatFilter || 'all' : 'all';
    const expandedRecentChatFilters = currentPanel instanceof HTMLElement ? currentPanel.dataset.expandedRecentChatFilters || '' : '';

    const homePromise = openWelcomeScreen({ force: true });
    void refreshNeconyanRail();
    await homePromise;

    const nextPanel = getWelcomeHost()?.querySelector('.welcomePanel');
    if (nextPanel instanceof HTMLElement) {
        nextPanel.dataset.recentChatFilter = recentChatFilter;
        nextPanel.dataset.expandedRecentChatFilters = expandedRecentChatFilters;
        nextPanel.querySelectorAll('[data-recent-chat-filter]').forEach((button) => {
            const active = button.getAttribute('data-recent-chat-filter') === recentChatFilter;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        updateRecentChatFilterView(nextPanel);
    }

    // Restore scroll position or flash specific chat
    if (flashChat) {
        const recentChats = Array.from(chatElement.querySelectorAll('.recentChat'));
        const chatToFlash = recentChats.find(el => {
            const file = el.getAttribute('data-file');
            const group = el.getAttribute('data-group');
            const avatar = el.getAttribute('data-avatar');
            return file === flashChat.chat_name &&
                ((flashChat.is_group && group === flashChat.group) || (!flashChat.is_group && avatar === flashChat.avatar));
        });
        if (chatToFlash instanceof HTMLElement) {
            if (!isElementInViewport(chatToFlash)) {
                chatElement.scrollTop = chatToFlash.offsetTop - chatElement.offsetTop - (chatToFlash.clientHeight / 2);
            }
            flashHighlight($(chatToFlash), 1000);
        }
    } else {
        // Restore scroll position
        chatElement.scrollTop = scrollTop + (chatElement.scrollHeight - scrollHeight);
    }
}

/**
 * Opens a popup to configure recent chats settings.
 */
async function openRecentChatsSettingsPopup() {
    const settings = getRecentChatsSettings();

    const MIN_CHATS = 1;
    const MAX_CHATS = 1000;

    /** @type {import('./popup.js').CustomPopupInput} */
    const maxRecentChatsInput = {
        id: 'maxRecentChats',
        type: 'number',
        label: t`Max recent chats`,
        tooltip: t`${MIN_CHATS} - ${MAX_CHATS}`,
        defaultState: String(settings.maxDisplayed),
        min: MIN_CHATS,
        max: MAX_CHATS,
        step: 1,
    };

    /** @type {import('./popup.js').CustomPopupInput} */
    const collapsedRecentChatsInput = {
        id: 'collapsedRecentChats',
        type: 'number',
        label: t`Collapsed recent chats`,
        tooltip: t`${MIN_CHATS} - ${MAX_CHATS}`,
        defaultState: String(settings.collapsedDisplayed),
        min: MIN_CHATS,
        max: MAX_CHATS,
        step: 1,
    };

    await callGenericPopup(t`Recent Chats Settings`, POPUP_TYPE.CONFIRM, null, {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        customInputs: [maxRecentChatsInput, collapsedRecentChatsInput],
        onClose: (popup) => {
            if (!popup.result) {
                return;
            }

            const maxInputValue = popup.inputResults.get(maxRecentChatsInput.id)?.toString() ?? String(DEFAULT_MAX_DISPLAYED);
            const collapsedInputValue = popup.inputResults.get(collapsedRecentChatsInput.id)?.toString() ?? String(DEFAULT_COLLAPSED_DISPLAYED);

            const newMax = clamp(parseInt(maxInputValue) || DEFAULT_MAX_DISPLAYED, maxRecentChatsInput.min, maxRecentChatsInput.max);
            const newCollapsed = clamp(parseInt(collapsedInputValue) || DEFAULT_COLLAPSED_DISPLAYED, collapsedRecentChatsInput.min, newMax);

            saveRecentChatsSettings({ maxDisplayed: newMax, collapsedDisplayed: newCollapsed });
        },
    });

    await refreshWelcomeScreen();
}

/**
 * Gets the list of recent chats from the server.
 * @returns {Promise<RecentChat[]>} List of recent chats
 *
 * @typedef {object} RecentChat
 * @property {string} file_name Name of the chat file
 * @property {string} chat_name Name of the chat (without extension)
 * @property {string} file_size Size of the chat file
 * @property {number} chat_items Number of items in the chat
 * @property {string} mes Last message content
 * @property {string} last_mes Timestamp of the last message
 * @property {string} avatar Avatar URL
 * @property {string} char_thumbnail Thumbnail URL
 * @property {string} char_name Character or group name
 * @property {string} date_short Date in short format
 * @property {string} date_long Date in long format
 * @property {string} group Group ID (if applicable)
 * @property {boolean} is_group Indicates if the chat is a group chat
 * @property {boolean} hidden Chat will be hidden by default
 * @property {boolean} pinned Indicates if the chat is pinned
 * @property {boolean} is_agent Indicates if the chat contains Agent-authored edits or transform history
 * @property {boolean} [is_conversation] Indicates if the chat is a Conversation Mode branch
 * @property {string} [conversation_branch_id] Conversation Mode branch ID
 * @property {string} [conversation_branch_name] Conversation Mode branch name
 * @property {boolean} [conversation_label_named] False when chat_name holds no name someone wrote: the branch is unnamed and, for a group entry, the member has no name either; absent means a name was given
 * @property {boolean} [char_name_named] False when char_name is the 'Character' stand-in for a card with no name; absent means a name was given
 */
function shouldSeparateAgentRecentChats() {
    return Boolean(extension_settings?.inChatAgents?.globalSettings?.separateRecentChats);
}

function isAgentRecentChat(chatData) {
    const metadata = chatData?.chat_metadata;
    if (metadata?.inChatAgents || metadata?.agentChat || metadata?.isAgentChat) {
        return true;
    }

    const messages = Array.isArray(chatData?.preview_messages) ? chatData.preview_messages : [];
    return messages.some(message => Boolean(
        message?.extra?.[AGENT_MESSAGE_EXTRA_KEY] ||
        message?.extra?.[AGENT_PROMPT_TRANSFORM_HISTORY_KEY],
    ));
}

/**
 * Drops the request currently in flight. Completed responses are never kept, so
 * there is no permanent cache to expire and no time-based TTL.
 */
function invalidateRecentChats() {
    recentChatsInFlight = null;
}

/**
 * Identifies one server request shape. Account and option changes must not join
 * an older in-flight request.
 * @param {{maxDisplayed: number}} settings
 * @returns {string}
 */
function getRecentChatsRequestKey(settings) {
    const pinnedKey = PinnedChatsManager.getAll()
        .map(pinnedChat => PinnedChatsManager.getKey(pinnedChat))
        .sort()
        .join('\0');
    return [
        getCurrentUserHandle(),
        settings.maxDisplayed,
        shouldSeparateAgentRecentChats() ? 'agents' : 'plain',
        pinnedKey,
    ].join('\u0001');
}

/**
 * @param {{maxDisplayed: number}} settings
 * @returns {Promise<Array>}
 */
async function getRecentConversationChats(settings) {
    try {
        const conversationModule = await import('./neconyan-conversation.js');
        return conversationModule.getConversationWelcomeChats?.({ max: settings.maxDisplayed }) || [];
    } catch (error) {
        console.warn('Failed to load Conversation Mode recent chats', error);
        return [];
    }
}

/**
 * Fetches only the server list. Character names, thumbnails, pins and
 * Conversation entries are rebuilt on every read from current local state, so
 * this response can be shared safely between Home and the rail.
 * @param {{maxDisplayed: number}} settings
 * @returns {Promise<Array | null>}
 */
async function fetchRecentChatsData(settings) {
    try {
        const response = await fetch('/api/chats/recent', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ max: settings.maxDisplayed, pinned: PinnedChatsManager.getAll(), metadata: shouldSeparateAgentRecentChats(), previewMessages: shouldSeparateAgentRecentChats() ? 8 : 0 }),
            cache: 'no-cache',
            signal: AbortSignal.timeout(HOME_REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
            console.warn('Failed to fetch recent character chats');
            return null;
        }
        /** @type {RecentChat[]} */
        const data = await response.json();
        return Array.isArray(data) ? data : null;
    } catch (error) {
        // A slow or dropped request must not keep Home from opening.
        console.warn('Recent character chats did not load', error);
        return null;
    }
}

/**
 * Joins the request already in flight for the same account and option shape.
 * Once it completes the next consumer starts a fresh request.
 * @param {{maxDisplayed: number}} settings
 * @param {string} requestKey
 * @returns {Promise<Array | null>}
 */
function requestRecentChatsData(settings, requestKey) {
    const inFlight = recentChatsInFlight;
    if (inFlight?.key === requestKey) {
        return inFlight.promise.then(data => Array.isArray(data) ? structuredClone(data) : data);
    }

    const promise = fetchRecentChatsData(settings).finally(() => {
        if (recentChatsInFlight?.promise === promise) {
            recentChatsInFlight = null;
        }
    });
    recentChatsInFlight = { key: requestKey, promise };
    return promise.then(data => Array.isArray(data) ? structuredClone(data) : data);
}

async function getRecentChats() {
    const settings = getRecentChatsSettings();
    const finalizeRecentChats = chats => chats
        .slice(0, settings.maxDisplayed)
        .map((recentChat, index) => ({
            ...recentChat,
            hidden: index >= settings.collapsedDisplayed,
            pinned: PinnedChatsManager.isPinned(recentChat),
        }));

    const data = await requestRecentChatsData(settings, getRecentChatsRequestKey(settings));
    if (!Array.isArray(data) || data.length === 0) {
        return finalizeRecentChats(await getRecentConversationChats(settings));
    }

    const dataWithEntities = data
        .map(rawChat => {
            // Copy before adding display fields so the shared response is never
            // mutated by a Home or rail read.
            const chat = { ...rawChat };
            return {
                chat,
                character: characters.find(x => x.avatar === chat.avatar),
                group: groups.find(x => x.id === chat.group),
            };
        })
        .filter(t => t.character || t.group)
        .sort((a, b) => {
            const isAPinned = PinnedChatsManager.isPinned(a.chat);
            const isBPinned = PinnedChatsManager.isPinned(b.chat);
            const momentComparison = sortMoments(timestampToMoment(a.chat.last_mes), timestampToMoment(b.chat.last_mes));

            if (isAPinned && !isBPinned) {
                return -1;
            }
            if (!isAPinned && isBPinned) {
                return 1;
            }

            return momentComparison;
        });

    dataWithEntities.forEach(({ chat, character, group }) => {
        const chatTimestamp = timestampToMoment(chat.last_mes);
        chat.char_name = character?.name || group?.name || '';
        chat.date_short = chatTimestamp.format('l');
        chat.date_long = chatTimestamp.format('LL LT');
        chat.chat_name = chat.file_name.replace('.jsonl', '');
        chat.char_thumbnail = character ? getThumbnailUrlForViewport('avatar', character.avatar) : system_avatar;
        chat.is_group = !!group;
        chat.hidden = false;
        chat.avatar = chat.avatar || '';
        chat.group = chat.group || '';
        chat.pinned = PinnedChatsManager.isPinned(chat);
        chat.is_agent = shouldSeparateAgentRecentChats() && isAgentRecentChat(chat);
        chat.recent_chat_type = getRecentChatType(chat);
    });

    const roleplayChats = dataWithEntities.map(t => t.chat);
    const conversationChats = await getRecentConversationChats(settings);
    const mergedChats = [...roleplayChats, ...conversationChats].sort((first, second) => {
        const firstPinned = PinnedChatsManager.isPinned(first);
        const secondPinned = PinnedChatsManager.isPinned(second);

        if (firstPinned && !secondPinned) {
            return -1;
        }
        if (!firstPinned && secondPinned) {
            return 1;
        }

        return sortMoments(timestampToMoment(first.last_mes), timestampToMoment(second.last_mes));
    });
    return finalizeRecentChats(mergedChats);
}

export async function openPermanentAssistantChat() {
    const avatar = getPermanentAssistantAvatar();
    const characterId = characters.findIndex(character => character.avatar === avatar);
    if (characterId < 0) {
        await newAssistantChat({ temporary: true });
        return;
    }
    // Switching character is refused without a word while a reply is coming, so say why here.
    if (is_send_press || is_group_generating) {
        toastr.info(t`Stop the current reply before starting a new chat.`);
        return;
    }
    // A newer open, or one that failed and already said so, leaves no assistant to start a chat for.
    if (!await selectCharacterById(characterId)) {
        return;
    }
    await doNewChat({ deleteCurrentChat: false });
}

export async function openPermanentAssistantCard() {
    const avatar = getPermanentAssistantAvatar();
    const characterId = characters.findIndex(character => character.avatar === avatar);
    if (characterId < 0) {
        globalThis.NeconyanShell?.openCharacters?.();
        return;
    }
    await selectCharacterById(characterId);
}

export function assignCharacterAsAssistant(characterId) {
    const character = characters[characterId];
    if (!character) return;
    if (getPermanentAssistantAvatar() === character.avatar) {
        accountStorage.removeItem(assistantAvatarKey);
        accountStorage.removeItem(assistantVariantKey);
        toastr.info(t`Assistant shortcut cleared.`);
    } else {
        accountStorage.setItem(assistantAvatarKey, character.avatar);
        accountStorage.removeItem(assistantVariantKey);
        toastr.success(t`Assistant shortcut set to ${character.name}.`);
    }
    printCharactersDebounced();
}

/**
 * Shows the top bar and composer once Home or clearChat removes the boot skeleton from #chat.
 * A body-level :has(#neconyan-home-skeleton) rule did this before, but it made Chromium restyle
 * the whole page on every later DOM change.
 */
function releaseChromeAfterBootSkeleton() {
    const release = () => {
        if (document.getElementById('neconyan-home-skeleton')) {
            return false;
        }
        document.body.classList.remove('neconyan-home-booting');
        return true;
    };
    const chatElement = document.getElementById('chat');
    if (release() || !chatElement) {
        return;
    }
    const observer = new MutationObserver(() => {
        if (release()) {
            observer.disconnect();
        }
    });
    observer.observe(chatElement, { childList: true });
}

async function sha256Hex(text) {
    try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
        return undefined;
    }
}

async function saveChatMessageToNote(control) {
    const messageElement = control.closest('.mes');
    const messageId = Number(messageElement?.getAttribute('mesid'));
    const message = Number.isInteger(messageId) ? chat[messageId] : null;
    if (!message || typeof message.mes !== 'string') {
        return;
    }
    const selection = window.getSelection?.();
    const selected = selection && !selection.isCollapsed
        && messageElement.querySelector('.mes_text')?.contains(selection.anchorNode)
        ? selection.toString() : '';
    const text = selected.trim() ? selected : message.mes;
    const group = groups.find(item => String(item.id) === String(selected_group ?? ''));
    const avatar = characters[this_chid]?.avatar;
    const source = {
        chat: getCurrentChatId(),
        character: group ? `group:${group.id}` : avatar,
        speaker: message.name,
        messageId,
        messageSendDate: message.send_date === undefined || message.send_date === null ? undefined : String(message.send_date),
        swipe: Number.isInteger(message.swipe_id) ? message.swipe_id : undefined,
        messageHash: await sha256Hex(message.mes),
    };
    const notes = await import('./notebooks/notes-app.js');
    await notes.captureFromChat({ text, title: '', source, selection: Boolean(selected.trim()) });
}

function installChatNoteCapture() {
    document.addEventListener('click', event => {
        const control = event.target instanceof Element ? event.target.closest('.mes_save_note') : null;
        if (!control) {
            return;
        }
        event.preventDefault();
        void saveChatMessageToNote(control).catch(error => {
            console.error('[Neconyan] Could not save the message to a note', error);
            globalThis.toastr?.error?.(t`That message could not be saved to a note.`);
        });
    });
}

export function initWelcomeScreen() {
    releaseChromeAfterBootSkeleton();
    applySimpleMode();
    PinnedChatsManager.init();
    ensureNeconyanRail();
    watchNeconyanRailSimpleLabels();
    installChatNoteCapture();
    // The tour shows fewer steps in Simple Mode, so redraw an open tour when the choice changes.
    window.addEventListener(SIMPLE_MODE_EVENT, () => {
        if (activeTutorialPanel) setTutorialUiState(activeTutorialPanel, activeTutorialPanel.dataset.tutorialIndex, true, { persist: false });
    });
    window.addEventListener('sb:conversation-workspace-state-changed', event => {
        if (event?.detail?.open === true) {
            concealWelcomeHome();
        }
    });
    window.addEventListener('neconyan:hopper-state-changed', event => {
        if (event?.detail?.open === true) {
            concealWelcomeHome();
        }
    });
    window.addEventListener('neconyan:open-story', () => {
        concealWelcomeHome();
    });
    window.addEventListener('sb:panel-look-notice', () => renderPanelLookNotice());
    // One resume can fire focus, visibilitychange and pageshow together. Refresh
    // the recent list once per burst so another device or a server job is seen
    // without a permanent cache.
    const requestForegroundRefresh = createForegroundRefreshCoalescer({
        refresh: () => {
            if (document.body.classList.contains('neconyan-home-visible')) {
                void refreshWelcomeScreen();
                return;
            }
            invalidateRecentChats();
            void refreshNeconyanRail();
        },
        coalesceMs: 500,
        isActive: () => !document.hidden,
    }).request;
    window.addEventListener('pageshow', requestForegroundRefresh, { passive: true });
    window.addEventListener('focus', requestForegroundRefresh, { passive: true });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            requestForegroundRefresh();
        }
    });
    // Open Home before the other start-up listeners run. They can take seconds
    // (extensions, quick replies, imports), and none of that has to paint first.
    eventSource.makeFirst(event_types.APP_READY, async () => {
        resumeTutorial();
        const opensHome = getCurrentChatId() === undefined && chat.length === 0;
        const homePromise = !opensHome ? null : startupHomePromise
            ? startupHomePromise.then(drawn => drawn ? undefined : openWelcomeScreen())
            : openWelcomeScreen();
        // Start the rail read while Home is starting so both share one request.
        const railRefresh = refreshNeconyanRail();
        if (homePromise) {
            await homePromise;
        }
        syncAssistantTools();
        void railRefresh;
    });
    // Chat change opens Home through makeFirst. The wrapper invalidates before
    // openWelcomeScreen runs, matching the awaited listener order. A same-chat
    // refresh only caught the loaded chat up with its saved copy, so it must
    // not conceal Home and reopen that chat.
    eventSource.makeFirst(event_types.CHAT_CHANGED, async (_chatId, change) => {
        invalidateRecentChats();
        if (change?.sameChat === true) {
            return;
        }
        await openWelcomeScreen();
    });
    const syncAssistantTools = syncNeconyanAssistantTools;
    eventSource.on(event_types.CHAT_CHANGED, syncAssistantTools);
    eventSource.on(event_types.CHAT_LOADED, syncAssistantTools);
    eventSource.on(event_types.CHARACTER_EDITED, syncAssistantTools);
    eventSource.on(event_types.CHARACTER_RENAMED, syncAssistantTools);
    eventSource.on(event_types.CHARACTER_DELETED, syncAssistantTools);
    eventSource.on(event_types.GROUP_UPDATED, syncAssistantTools);
    eventSource.on(event_types.GROUP_CHAT_CREATED, syncAssistantTools);
    eventSource.on(event_types.GROUP_CHAT_DELETED, syncAssistantTools);
    const railRefreshEvents = [
        event_types.CHAT_CHANGED, event_types.CHAT_CREATED, event_types.GROUP_CHAT_CREATED,
        event_types.CHAT_DELETED, event_types.GROUP_CHAT_DELETED, event_types.GROUP_UPDATED,
        event_types.CHARACTER_DELETED, event_types.CHARACTER_RENAMED,
    ].filter(Boolean);
    for (const eventName of new Set(railRefreshEvents)) {
        eventSource.on(eventName, scheduleNeconyanRailRefresh);
    }
    const homeLibraryRefreshEvents = [
        event_types.CHAT_DELETED, event_types.GROUP_CHAT_DELETED, event_types.CHARACTER_DELETED,
    ].filter(Boolean);
    for (const eventName of new Set(homeLibraryRefreshEvents)) {
        eventSource.on(eventName, scheduleHomeLibraryRefresh);
    }
    window.addEventListener('neconyan:litterbox-restored', () => {
        invalidateRecentChats();
        homeCharacterCatalogPromise = null;
        scheduleNeconyanRailRefresh();
        if (document.body.classList.contains('neconyan-home-visible')) {
            void refreshWelcomeScreen();
        }
    });
    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, target => {
        if (target === 'set_as_assistant') assignCharacterAsAssistant(this_chid);
    });
    eventSource.on(event_types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
        homeCharacterCatalogPromise = null;
        if (accountStorage.getItem(assistantAvatarKey) === oldAvatar) {
            accountStorage.setItem(assistantAvatarKey, newAvatar);
        }
        syncAssistantTools();
    });
    eventSource.on(event_types.CHARACTER_DELETED, event => {
        homeCharacterCatalogPromise = null;
        syncAssistantTools();
        if (accountStorage.getItem(assistantAvatarKey) === event?.character?.avatar) {
            accountStorage.removeItem(assistantAvatarKey);
            accountStorage.removeItem(assistantVariantKey);
        }
    });
    eventSource.on(event_types.CHAT_RENAMED, async ({ avatarId, groupId, oldFileName, newFileName }) => {
        PinnedChatsManager.rename({ avatar: avatarId, group: groupId, file_name: oldFileName }, newFileName);
        scheduleNeconyanRailRefresh();
    });
}
