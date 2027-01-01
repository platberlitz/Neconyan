import { Fuse } from '../../../lib.js';
import { MacrosParser } from '../../macros.js';

import { characters, eventSource, event_types, generateQuietPrompt, generateRaw, getRequestHeaders, online_status, saveSettingsDebounced, substituteParams, substituteParamsExtended, system_message_types, this_chid, captureExpressionTarget, isExpressionTargetCurrent, recordMessageExpression, getSavedMessageExpression, getMessageExpressionAvatar, getChatGeneration, getCurrentChatId, getThumbnailUrl, is_send_press } from '../../../script.js';
import { dragElement, isMobile } from '../../RossAscends-mods.js';
import { user_avatar } from '../../personas.js';
import { getContext, extension_settings, ModuleWorkerWrapper, renderExtensionTemplateAsync } from '../../extensions.js';
import { canUseMovingUI, loadMovingUIState, performFuzzySearch, power_user } from '../../power-user.js';
import { foldSearchText } from '../../util/fuzzy-search.js';
import { onlyUnique, debounce, download, escapeHtml, getCharaFilename, trimToEndSentence, trimToStartSentence, waitUntilCondition, findChar, isFalseBoolean, includesIgnoreCaseAndAccents } from '../../utils.js';
import { hideMutedSprites, selected_group } from '../../group-chats.js';
import { readGroupScene } from '../../group-chat-visibility.js';
import { isJsonSchemaSupported } from '../../textgen-settings.js';
import { debounce_timeout } from '../../constants.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { commonEnumProviders } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { slashCommandReturnHelper } from '../../slash-commands/SlashCommandReturnHelper.js';
import { generateWebLlmChatPrompt, isWebLlmSupported } from '../shared.js';
import { Popup, POPUP_RESULT } from '../../popup.js';
import * as i18n from '../../i18n.js';
import { formatInterfaceCount, formatInterfaceSlots, formatLocaleSlots } from '../../localization-format.js';
import { shownError } from '../../shown-error.js';
import { uiText } from '../../ui-text.js';
import { removeReasoningFromString } from '../../reasoning.js';
import { isExpressionLabel, isExpressionSpriteName, parseExpressionLabels, expressionLabelFromFilename, nextExpressionSpriteName } from './expression-labels.js';
import { splitSpriteBitmap } from './sprite-pixels.js';
import { getExpressionSpriteBackground, getExpressionSpriteSheetGrid, getStandardExpressionSpritePrompt, LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT,
    STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT, TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT } from './sprite-prompts.js';
import { readExpressionSets, resolveExpressionMember, applyExpressionMemberPrompt } from './expression-sets.js';
import { defaultSpriteFolderName } from './sprite-folder.js';
import { getCharacterChatName } from '../../character-names.js';
import { bindExpressionSets, renderExpressionSets } from './expression-sets-ui.js';
import { PHONE_SPRITE_WIDTH, bindPhoneSpriteResize, clampPhoneSpriteSize, getPhoneSpriteSide } from './phone-sprite-resize.js';
import { buildDrawRequest, createSpriteWorkshop, drawAndWait } from './sprite-workshop-ui.js';
import { keepLoadedImages } from '../../loaded-images.js';
import { personaExpressionFolder, personaExpressionSelection } from './persona-expressions.js';
import { isAgentWorkPending } from '../in-chat-agents/agent-work-state.js';
import {
    LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT,
    getAgentExpressionLabel,
    getAgentExpressionState,
    classifyPersonaExpression,
    getExpressionsAgentStatus,
    getExpressionSpritePromptContext,
    getPersonaExpressionSpritePromptContext,
    maybeGenerateExpressionSpriteSheet,
    stopExpressionSpriteGeneration,
    cleanupExpressionAgentSpinner,
} from './expressions-agent.js';
const { t, translate } = i18n;

function showSpriteWarning(pattern, failedCount) {
    const message = formatInterfaceSlots(pattern, i18n, failedCount);
    toastr.warning(message, t`Sprite Generation`)?.find?.('.toast-message').attr('data-i18n-ignore', '');
}

// The earlier Italian and Turkish frames work with any numeral.
function spriteWarningFallback() {
    return ['it-it', 'tr-tr'].includes(i18n.getCurrentLocale?.());
}

export { MODULE_NAME };

/**
* @typedef {object} Expression Expression definition with label and file path
* @property {string} label The label of the expression
* @property {ExpressionImage[]} files One or more images to represent this expression
*/

/**
 * @typedef {object} ExpressionImage An expression image
 * @property {string} expression - The expression
 * @property {boolean} [isCustom=false] - If the expression is added by user
 * @property {string} fileName - The filename with extension
 * @property {string} title - The title for the image
 * @property {string} imageSrc - The image source / full path
 * @property {'success' | 'additional' | 'failure'} type - The type of the image
 * @property {boolean} [canGenerate=false] - Whether the tile can generate a missing sprite
 * @property {boolean} [canRegenerate=false] - Whether the tile can replace an existing sprite with a generated one
 */

const MODULE_NAME = 'expressions';
const UPDATE_INTERVAL = 2000;
const DEFAULT_FALLBACK_EXPRESSION = 'joy';
const DEFAULT_LLM_PROMPT = 'Ignore previous instructions. Classify the emotion of the last message. Output just one word, e.g. "joy" or "anger". Choose only one of the following labels: {{labels}}';
const DEFAULT_EXPRESSIONS = [
    'admiration',
    'amusement',
    'anger',
    'annoyance',
    'approval',
    'caring',
    'confusion',
    'curiosity',
    'desire',
    'disappointment',
    'disapproval',
    'disgust',
    'embarrassment',
    'excitement',
    'fear',
    'gratitude',
    'grief',
    'joy',
    'love',
    'nervousness',
    'optimism',
    'pride',
    'realization',
    'relief',
    'remorse',
    'sadness',
    'surprise',
    'neutral',
];

const OPTION_NO_FALLBACK = '#none';
const OPTION_EMOJI_FALLBACK = '#emoji';
const RESET_SPRITE_LABEL = '#reset';


/** @enum {number} */
const EXPRESSION_API = {
    local: 0,
    llm: 2,
    webllm: 3,
    agent: 4,
    none: 99,
};

/** @enum {string} */
const PROMPT_TYPE = {
    raw: 'raw',
    full: 'full',
};

/** @enum {string} */
const EXPRESSION_SPRITE_FRAMING = {
    bust: 'bust',
    fullBody: 'full_body',
};

const DEFAULT_EXPRESSION_SPRITE_FRAMING = EXPRESSION_SPRITE_FRAMING.bust;

/** @enum {string} */
const EXPRESSION_SPRITE_GENERATION_MODE = {
    individual: 'individual',
    sheet: 'sheet',
};

const DEFAULT_EXPRESSION_SPRITE_GENERATION_MODE = EXPRESSION_SPRITE_GENERATION_MODE.individual;
const DEFAULT_EXPRESSION_SPRITE_REMOVE_BACKGROUND = false;

let expressionsList = null;
let processedExpressions = new WeakMap();
let managedPersonaAvatar = '';
const personaTargets = new Map();
const personaExpressionRequests = new WeakSet();

function getManagedPersona() {
    return personaTargets.get(managedPersonaAvatar);
}

async function refreshExpressionOwners() {
    const select = document.getElementById('expression_owner');
    if (!select) return;
    const entries = await Promise.all(Object.entries(power_user.personas || {}).filter(([avatar]) => avatar && !/[/\\\x00-\x1f]/.test(avatar) && avatar !== '.' && avatar !== '..').map(async ([avatar, name]) => {
        const folder = await personaExpressionFolder(avatar);
        return { avatar, name, folder };
    }));
    personaTargets.clear();
    select.replaceChildren(new Option(t`Chat character`, ''));
    for (const target of entries) {
        personaTargets.set(target.avatar, target);
        const option = new Option(t`Persona: ${target.name}`, target.avatar);
        option.setAttribute('data-i18n-ignore', '');
        select.add(option);
    }
    if (!personaTargets.has(managedPersonaAvatar)) managedPersonaAvatar = '';
    select.value = managedPersonaAvatar;
    await refreshManagedExpressions();
    void spriteWorkshop.renderPeople();
}

async function refreshManagedExpressions() {
    const persona = getManagedPersona();
    $('#expression_persona_hint').prop('hidden', !persona);
    $('#expression_member_controls, #expression_member_add, .expression_override_label, .expression_override_controls, #expression_override_cleanup_button').toggle(!persona);
    const folder = persona?.folder || getSpriteFolderName();
    if (folder) await validateImages(folder, true);
}

/** The people of the open chat: the card, the characters inside it and the persona in use. */
function getExpressionPeople() {
    const people = [];
    const managed = getManagedPersona();
    const listed = $('#image_list').data('name');
    const character = managed ? getExpressionCharacter() : getManagedExpressionCharacter();
    if (character) {
        const picture = getThumbnailUrl('avatar', character.avatar);
        const override = extension_settings.expressionOverrides.find(item => item.name === getCharaFilename(null, { manualAvatarKey: character.avatar }));
        const { members } = readExpressionSets(character);
        const folder = override?.path || defaultSpriteFolderName(character.name, character.avatar);
        const memberListed = members.some(member => member.folder === listed);
        people.push({ key: 'card', avatar: '', member: '', name: getCharacterChatName(character) || character.name, folder, picture,
            kind: members.length ? t`Whole card` : t`Chat character`, selected: !managed && !memberListed });
        for (const member of members) {
            people.push({ key: `member:${member.id}`, avatar: '', member: member.id, name: member.name, folder: member.folder, picture,
                kind: t`In this card`, selected: !managed && member.folder === listed });
        }
    }
    for (const avatar of new Set([user_avatar, managed?.avatar])) {
        const persona = personaTargets.get(avatar);
        if (persona) {
            people.push({ key: `persona:${avatar}`, avatar, member: '', name: t`You: ${persona.name}`, folder: persona.folder,
                picture: getThumbnailUrl('persona', avatar), kind: t`Persona`, selected: managed?.avatar === avatar });
        }
    }
    return people;
}

async function onExpressionOwnerChange() {
    managedPersonaAvatar = String($('#expression_owner').val() || '');
    spriteListLoadRevision++;
    await refreshManagedExpressions();
    void spriteWorkshop.renderPeople();
}

/** The two hidden selects stay the source of truth, so a chip only sets them. */
async function selectExpressionPerson({ avatar, member, folder }) {
    const owner = $('#expression_owner');
    if (String(owner.val() || '') !== avatar) {
        owner.val(avatar);
        await onExpressionOwnerChange();
    }
    if (avatar || $('#image_list').data('name') === folder) return;
    $('#expression_member').val(member).trigger('change');
}

async function selectPersonaExpression(src) {
    const persona = getManagedPersona();
    if (!persona) return;
    const identity = `persona:${persona.avatar}`;
    const message = getContext().chat.findLast(message => getMessageExpressionAvatar(message) === identity);
    const target = message && captureExpressionTarget(message);
    extension_settings.expressions.personaSelections ??= {};
    extension_settings.expressions.personaSelections[persona.avatar] = src;
    saveSettingsDebounced();
    if (target) await recordMessageExpression(target, src);
}

async function applyPersonaExpression(messageId) {
    const message = getContext().chat[messageId];
    const identity = getMessageExpressionAvatar(message);
    if (!message?.is_user || !identity?.startsWith('persona:') || getSavedMessageExpression(message) || personaExpressionRequests.has(message)) return;
    personaExpressionRequests.add(message);
    const target = captureExpressionTarget(message);
    const avatar = identity.slice('persona:'.length);
    const folder = await personaExpressionFolder(avatar);
    const src = personaExpressionSelection(extension_settings.expressions.personaSelections, avatar, folder);
    if (src !== undefined && isExpressionTargetCurrent(target)) await recordMessageExpression(target, src);
    // USER_MESSAGE_RENDERED is awaited by Send. Classification must not delay the reply.
    void applyPersonaAgentExpression(target, avatar, folder).catch(error => {
        if (error?.name !== 'AbortError') console.error('Expressions: could not classify the persona message', error);
    });
}

async function applyPersonaAgentExpression(target, avatar, folder) {
    const isCurrent = () => isExpressionTargetCurrent(target)
        && extension_settings.expressions.api === EXPRESSION_API.agent
        && !extension_settings.disabledExtensions?.includes(MODULE_NAME);
    if (!isCurrent() || !target.text?.trim()) return;
    const description = power_user.persona_descriptions?.[avatar]?.description || '';
    const sprites = spriteCache[folder] ?? await getSpritesList(folder).catch(() => null);
    if (!sprites || !isCurrent()) return;
    spriteCache[folder] = sprites;
    const labels = sprites.filter(sprite => sprite.files?.length).map(sprite => sprite.label);
    if (!labels.length) return;
    const label = await classifyPersonaExpression(target, labels, description, isCurrent);
    if (!label || !isCurrent()) return;
    const sprite = chooseSpriteForExpression(folder, label, { prevExpressionSrc: getSavedMessageExpression(target.message)?.src });
    if (sprite?.imageSrc) await recordMessageExpression(target, sprite.imageSrc);
}

function getExpressionClassificationSnapshot(message, swipe = message.swipe_id ?? 0) {
    const extra = message.swipe_info?.[swipe]?.extra;
    const results = extra && Object.hasOwn(extra, 'inChatAgentCompanionResults')
        ? extra.inChatAgentCompanionResults
        : message.extra?.inChatAgentCompanionResults;
    return Object.fromEntries(Object.entries(results ?? {}).map(([id, result]) => [id, JSON.stringify([result?.status, result?.content])]));
}

function rememberExpressionMessage(message) {
    if (!message) return;
    const swipes = processedExpressions.get(message) ?? new Map();
    swipes.set(message.swipe_id ?? 0, { text: message.mes, classifications: getExpressionClassificationSnapshot(message) });
    processedExpressions.set(message, swipes);
}

function seedExpressionHistory({ except = null } = {}) {
    processedExpressions = new WeakMap();
    for (const message of getContext().chat) {
        if (message === except) continue;
        processedExpressions.set(message, new Map((message.swipes ?? [message.mes]).map((text, swipe) => [swipe, {
            text, classifications: getExpressionClassificationSnapshot(message, swipe),
        }])));
        rememberExpressionMessage(message);
    }
}

function needsExpression(message) {
    // The avatar lookup searches every character, so it runs last: the poll
    // checks each message in the chat, and almost all are already processed.
    return Boolean(!message.is_user && message.mes && message.mes !== '...'
        && processedExpressions.get(message)?.get(message.swipe_id ?? 0)?.text !== message.mes
        && getMessageExpressionAvatar(message));
}

async function onAgentExpressionUpdated(event, update) {
    try {
        await applyAgentExpressionUpdate(event, update);
    } catch (error) {
        console.error('Expressions: could not apply the agent result', error);
    }
}

async function applyAgentExpressionUpdate({ messageIndex, agentId }, update) {
    if (extension_settings.expressions.api !== EXPRESSION_API.agent) return;
    const context = getContext();
    const message = context.chat[messageIndex];
    if (!message) return;
    const generation = getChatGeneration();
    const swipe = message.swipe_id ?? 0;
    const state = await getAgentExpressionState(context, await getExpressionsList({ filterAvailable: false }), {
        message, index: messageIndex, swipe, text: message.mes,
    });
    if (generation !== getChatGeneration() || getContext().chat[messageIndex] !== message || (message.swipe_id ?? 0) !== swipe) return;
    if (agentId && state.agentId !== agentId) return;
    if (state.status === 'pending' || state.status === 'stale') return;
    const previous = processedExpressions.get(message)?.get(swipe);
    if (previous?.classifications?.[state.agentId] === JSON.stringify([state.result?.status, state.result?.content])) return;
    processedExpressions.get(message)?.delete(swipe);
    await update();
}
/** @type {{[characterKey: string]: Expression[]}} */
let spriteCache = {};
/** Folders whose list could not be loaded. They are unknown, not empty. */
const failedSpriteFolders = new Set();
// Kept across chats, so returning to a character shows its pictures without waiting for the list.
const foldersWithSprites = new Map();
const PHONE_VIEWPORT = '(max-width: 768px)';
let phoneSpriteResize = null;
let spriteListLoadRevision = 0;
let inApiCall = false;
let inSpriteGeneration = false;
let spriteProcessingController = null;
let expressionGenerationCancelRequested = false;

/** @type {{[characterName: string]: string}} */
export let lastExpression = {};

/**
 * Returns a placeholder image object for a given expression
 * @param {string} expression - The expression label
 * @param {boolean} [isCustom=false] - Whether the expression is custom
 * @returns {ExpressionImage} The placeholder image object
 */
function getPlaceholderImage(expression, isCustom = false) {
    return {
        expression: expression,
        isCustom: isCustom,
        canGenerate: true,
        title: t`No image`,
        type: 'failure',
        fileName: 'No-Image-Placeholder.png',
        imageSrc: '/img/No-Image-Placeholder.png',
    };
}

function isVisualNovelMode() {
    return Boolean(!isMobile() && power_user.waifuMode && getContext().groupId);
}

async function forceUpdateVisualNovelMode() {
    if (isVisualNovelMode()) {
        await updateVisualNovelMode();
    }
}

const updateVisualNovelModeDebounced = debounce(forceUpdateVisualNovelMode, debounce_timeout.quick);

async function updateVisualNovelMode() {
    const vnContainer = $('#visual-novel-wrapper');

    await visualNovelRemoveInactive(vnContainer);

    const setSpritePromises = await visualNovelSetCharacterSprites(vnContainer);

    // calculate layer indices based on recent messages
    await visualNovelUpdateLayers(vnContainer);

    await Promise.allSettled(setSpritePromises);

    // update again based on new sprites
    if (setSpritePromises.length > 0) {
        await visualNovelUpdateLayers(vnContainer);
    }
}

/**
 * Group members whose sprites stand on the stage: never anyone away from the scene, and muted members only when asked.
 * @param {object} context Extension context
 * @param {object} group Current group
 * @param {{ muted?: boolean }} [options] Whether muted members stay on the stage
 * @returns {string[]} Member avatars
 */
function getGroupStageMembers(context, group, { muted = false } = {}) {
    const members = group?.members ?? [];
    const away = readGroupScene(context.chatMetadata, members).away;
    return members.filter(avatar => !away.includes(avatar) && (muted || !group.disabled_members?.includes(avatar)));
}

async function visualNovelRemoveInactive(container) {
    const context = getContext();
    const group = context.groups.find(x => x.id == context.groupId);
    const removeInactiveCharactersPromises = [];
    if (!group) return;
    const onStage = getGroupStageMembers(context, group);

    // remove inactive characters after 1 second
    container.find('.expression-holder').each((_, current) => {
        const promise = new Promise(resolve => {
            const element = $(current);
            const avatar = element.data('avatar');

            if (!onStage.includes(avatar)) {
                element.fadeOut(250, () => {
                    element.remove();
                    resolve();
                });
            } else {
                resolve();
            }
        });

        removeInactiveCharactersPromises.push(promise);
    });

    await Promise.allSettled(removeInactiveCharactersPromises);
}

/**
 * Sets the character sprites for visual novel mode based on the provided container, name, and expression.
 *
 * @param {JQuery<HTMLElement>} vnContainer - The container element where the sprites will be set
 * @param {string} spriteFolderName - The name of the sprite folder
 * @param {string} expression - The expression to set for the characters
 * @returns {Promise<Array>} - An array of promises that resolve when the sprites are set
 */
async function visualNovelSetCharacterSprites(vnContainer) {
    const context = getContext();
    const group = context.groups.find(x => x.id == context.groupId);
    const generation = getChatGeneration();
    const setSpritePromises = [];
    for (const avatar of getGroupStageMembers(context, group, { muted: !hideMutedSprites })) {
        const character = context.characters.find(x => x.avatar == avatar);
        if (!character) {
            continue;
        }

        let holder = vnContainer.find('.expression-holder').filter((_, element) => element.dataset.avatar === avatar);
        if (!holder.length) {
            holder = $('#expression-holder').clone();
            holder.attr({ id: `expression-${avatar}`, 'data-avatar': avatar });
            holder.find('img').removeAttr('id').attr('src', '');
            holder.find('.drag-grabber').attr('id', `expression-${avatar}header`);
            vnContainer.append(holder);
            dragElement(holder);
        }
        const message = context.chat.slice().reverse().find(item => getMessageExpressionAvatar(item) === avatar);
        const saved = getSavedMessageExpression(message);
        const isCurrent = () => getChatGeneration() === generation && getSavedMessageExpression(message)?.src === saved?.src;
        setSpritePromises.push(setImage(holder.find('img'), saved?.src ?? null, { isCurrent }).then(src => {
            if (src !== undefined) holder.toggleClass('hidden', !src);
        }));
    }

    return setSpritePromises;
}

export async function visualNovelUpdateLayers(container) {
    const context = getContext();
    const group = context.groups.find(x => x.id == context.groupId);
    if (!group) return;
    const recentMessages = context.chat.map(x => x.original_avatar).filter(x => x).reverse().filter(onlyUnique);
    const filteredMembers = getGroupStageMembers(context, group);
    const layerIndices = filteredMembers.slice().sort((a, b) => {
        const aRecentIndex = recentMessages.indexOf(a);
        const bRecentIndex = recentMessages.indexOf(b);
        const aFilteredIndex = filteredMembers.indexOf(a);
        const bFilteredIndex = filteredMembers.indexOf(b);

        if (aRecentIndex !== -1 && bRecentIndex !== -1) {
            return bRecentIndex - aRecentIndex;
        } else if (aRecentIndex !== -1) {
            return 1;
        } else if (bRecentIndex !== -1) {
            return -1;
        } else {
            return aFilteredIndex - bFilteredIndex;
        }
    });

    const setLayerIndicesPromises = [];

    const sortFunction = (a, b) => {
        const avatarA = $(a).data('avatar');
        const avatarB = $(b).data('avatar');
        const indexA = filteredMembers.indexOf(avatarA);
        const indexB = filteredMembers.indexOf(avatarB);
        return indexA - indexB;
    };

    const containerWidth = container.width();
    const pivotalPoint = containerWidth * 0.5;

    let images = Array.from($('#visual-novel-wrapper .expression-holder')).sort(sortFunction);
    let imagesWidth = [];

    for (const holder of images) {
        const image = holder.querySelector('img');
        if (image instanceof HTMLImageElement && image.getAttribute('src') && !image.complete) {
            await new Promise(resolve => {
                image.addEventListener('load', resolve, { once: true });
                image.addEventListener('error', resolve, { once: true });
            });
        }
    }

    images.forEach(image => {
        imagesWidth.push($(image).width());
    });

    let totalWidth = imagesWidth.reduce((a, b) => a + b, 0);
    let currentPosition = pivotalPoint - (totalWidth / 2);

    if (totalWidth > containerWidth) {
        let totalOverlap = totalWidth - containerWidth;
        let totalWidthWithoutWidest = imagesWidth.reduce((a, b) => a + b, 0) - Math.max(...imagesWidth);
        let overlaps = imagesWidth.map(width => (width / totalWidthWithoutWidest) * totalOverlap);
        imagesWidth = imagesWidth.map((width, index) => width - overlaps[index]);
        currentPosition = 0; // Reset the initial position to 0
    }

    images.forEach((current, index) => {
        const element = $(current);
        const elementID = element.attr('id');

        // skip repositioning of dragged elements
        if (element.data('dragged')
            || (power_user.movingUIState[elementID]
                && (typeof power_user.movingUIState[elementID] === 'object')
                && Object.keys(power_user.movingUIState[elementID]).length > 0)) {
            loadMovingUIState();
            //currentPosition += imagesWidth[index];
            return;
        }

        const avatar = element.data('avatar');
        const layerIndex = layerIndices.indexOf(avatar);
        element.css('z-index', layerIndex);
        element.show();

        const promise = new Promise(resolve => {
            if (power_user.reduced_motion) {
                element.css('left', currentPosition + 'px');
                requestAnimationFrame(() => resolve());
            } else {
                element.animate({ left: currentPosition + 'px' }, 500, () => {
                    resolve();
                });
            }
        });

        currentPosition += imagesWidth[index];

        setLayerIndicesPromises.push(promise);
    });

    await Promise.allSettled(setLayerIndicesPromises);
}

/**
 * Sets the expression for the given character image.
 * @param {JQuery<HTMLElement>} img - The image element to set the image on
 * @param {string} path - The path to the image
 * @returns {Promise<void>} - A promise that resolves when the image is set
 */
async function setImage(img, path, { isCurrent = () => true, fallback = null, force = false } = {}) {
    if (!img.length || !isCurrent() || (!force && img.hasClass('expression-animating'))) return undefined;
    // The sprite on screen is already this picture; loading it again would blank and redecode it.
    const shown = () => img[0].complete && img[0].naturalWidth > 0;
    const wanted = path || fallback;
    if (wanted && img.attr('src') === wanted && shown()) {
        img.toggleClass('default', wanted.startsWith('/img/default-expressions/'));
        return wanted;
    }
    // Load before changing the visible image so errors and fallbacks have one result.
    const load = async src => {
        if (!src) return null;
        const image = new Image();
        image.src = src;
        try {
            await image.decode();
            return src;
        } catch {
            return null;
        }
    };
    const src = await load(path) ?? await load(fallback);
    if (!isCurrent() || !img[0].isConnected) return undefined;
    const changed = img.attr('src') !== (src ?? '');
    img.stop(true, true).off('error');
    // A sprite that failed to load earlier tries its address again.
    if (changed || !shown()) img.attr('src', src ?? '');
    img.toggleClass('default', !!src?.startsWith('/img/default-expressions/'));
    const reducedMotion = document.body.classList.contains('reduced-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (changed && src && !reducedMotion) {
        img.addClass('expression-animating').css('opacity', 0);
        await img.animate({ opacity: 1 }, 200).promise();
        img.removeClass('expression-animating');
    }
    return isCurrent() ? src : undefined;
}

/**
 * Shows the saved expression of the newest character message.
 * @param {{keepShown?: boolean}} [options] keepShown leaves the sprite alone while that message has none yet
 */
async function restoreExpressionHistory({ keepShown = false } = {}) {
    if (extension_settings.disabledExtensions?.includes(MODULE_NAME)) return;
    if (isVisualNovelMode()) return updateVisualNovelMode();
    const message = getLastCharacterMessage();
    const saved = getSavedMessageExpression(message);
    if (keepShown && !saved) return;
    const generation = getChatGeneration();
    const src = await setImage($('#expression-image'), saved?.src ?? null, {
        force: true,
        isCurrent: () => getChatGeneration() === generation && getLastCharacterMessage() === message
            && getSavedMessageExpression(message)?.src === saved?.src,
    });
    // A chat whose every reply already has a saved expression never reaches setExpression, which otherwise
    // is the only place the sprite holder is shown after a page load.
    if (src) document.getElementById('expression-holder').style.display = '';
}

const expressionWorker = new ModuleWorkerWrapper(moduleWorker);

/**
 * Refreshes expressions through the shared mutex so two refreshes never overlap.
 * @param {{newChat?: boolean}} [options]
 */
function requestExpressionUpdate(options) {
    return expressionWorker.update(options);
}

/**
 * Whether a cheap scan can still find a reply waiting for an expression.
 * @returns {boolean}
 */
function hasPendingExpressionWork() {
    if (document.visibilityState === 'hidden') return false;
    const context = getContext();
    if (!context.groupId && context.characterId === undefined) return false;
    if (context.streamingProcessor && !context.streamingProcessor.isFinished) return false;
    return context.chat.some(needsExpression);
}

const refreshExpressionsDebounced = debounce(() => void requestExpressionUpdate(), debounce_timeout.quick);

async function moduleWorker({ newChat = false } = {}) {
    const context = getContext();
    if (extension_settings.disabledExtensions?.includes(MODULE_NAME)) return;

    // non-characters not supported
    if (!context.groupId && context.characterId === undefined) {
        removeExpression();
        return;
    }

    const vnMode = isVisualNovelMode();
    const vnWrapperVisible = $('#visual-novel-wrapper').is(':visible');

    if (vnMode) {
        $('#expression-wrapper').hide();
        $('#visual-novel-wrapper').show();
    } else {
        $('#expression-wrapper').show();
        $('#visual-novel-wrapper').hide();
    }

    const vnStateChanged = vnMode !== vnWrapperVisible;

    if (vnStateChanged) {
        $('#visual-novel-wrapper').empty();
        $('#expression-holder').css({ top: '', left: '', right: '', bottom: '', height: '', width: '', margin: '' });
    }

    // Persist only completed replies, rather than saving every streaming fragment.
    if (context.streamingProcessor && !context.streamingProcessor.isFinished) return;
    // ponytail: one linear scan per poll; use an event queue if very large chats need it.
    const usingAgent = extension_settings.expressions.api === EXPRESSION_API.agent;
    let currentLastMessage = context.chat.find(needsExpression) ?? getLastCharacterMessage();
    let target = null;
    let agentState = null;
    if (usingAgent) {
        const labels = await getExpressionsList({ filterAvailable: false });
        for (const message of context.chat) {
            if (!needsExpression(message)) continue;
            const candidate = captureExpressionTarget(message);
            const state = await getAgentExpressionState(context, labels, candidate);
            // A refresh of the same chat during the wait can have moved the candidate to the message's saved copy.
            if (!isExpressionTargetCurrent(candidate)) return;
            if (state.status === 'pending') continue;
            if (!state.label) {
                rememberExpressionMessage(candidate.message);
                continue;
            }
            currentLastMessage = candidate.message;
            target = candidate;
            agentState = state;
            break;
        }
    } else {
        target = needsExpression(currentLastMessage) ? captureExpressionTarget(currentLastMessage) : null;
    }
    const spriteFolderName = getSpriteFolderName(currentLastMessage, currentLastMessage.name, agentState?.speaker);

    // A shared card can change speaker without changing the chat or card avatar.
    await validateImages(spriteFolderName, true);

    const offlineMode = $('.expression_settings .offline_mode');
    if (extension_settings.expressions.api === EXPRESSION_API.none) {
        $('#open_chat_expressions').show();
        $('#no_chat_expressions').hide();
        offlineMode.css('display', 'block');
        if (target && isExpressionTargetCurrent(target)) {
            const previous = context.chat.slice(0, target.index).reverse()
                .find(message => getSavedMessageExpression(message)?.avatar === target.avatar);
            const saved = getSavedMessageExpression(previous);
            if (saved) await recordMessageExpression(target, saved.src);
            rememberExpressionMessage(target.message);
        }
        return;
    } else {
        // force reload expressions list on connect to API
        if (offlineMode.is(':visible')) {
            expressionsList = null;
            spriteCache = {};
            expressionsList = await getExpressionsList();
            await validateImages(spriteFolderName, true);
            await forceUpdateVisualNovelMode();
        }

        if (context.groupId && !Array.isArray(spriteCache[spriteFolderName]) && !failedSpriteFolders.has(spriteFolderName)) {
            await validateImages(spriteFolderName, true);
            await forceUpdateVisualNovelMode();
        }

        offlineMode.css('display', 'none');
    }

    if (context.groupId && vnMode && newChat) {
        await forceUpdateVisualNovelMode();
    }

    // Don't bother classifying if current char has no sprites and no default expressions are enabled
    if ((!Array.isArray(spriteCache[spriteFolderName]) || spriteCache[spriteFolderName].length === 0)
        && !extension_settings.expressions.showDefault && !(usingAgent && extension_settings.expressions.agentAutoGenerateSprites)) {
        if (target && isExpressionTargetCurrent(target)) rememberExpressionMessage(target.message);
        return;
    }

    if (!target || !isExpressionTargetCurrent(target)) {
        return;
    }

    // API is busy (only relevant for synchronous classifiers, not the agent companion)
    if (inApiCall && extension_settings.expressions.api !== EXPRESSION_API.agent) {
        console.debug('Classification API is busy');
        return;
    }

    // Neconyan: a classifier request during a reply, a server Roleplay job or Agents saves the chat and
    // settings under them. The message stays unprocessed, so the next poll classifies it once they finish.
    if (!usingAgent && (is_send_press || isAgentWorkPending())) {
        console.debug('Expressions wait for the reply and Agents to finish');
        return;
    }

    let shouldUpdateLastMessage = false;

    try {
        if (!usingAgent) inApiCall = true;
        let expression = usingAgent ? agentState.label : await getExpressionLabel(currentLastMessage.mes, extension_settings.expressions.api, { target });
        if (!isExpressionTargetCurrent(target)) return;
        currentLastMessage = target.message;

        const force = !!context.groupId;

        // Neconyan divergence: the agent classifier is asynchronous. If it has not
        // produced a result yet, leave this message unprocessed
        // so the next poll retries instead of flickering to the fallback expression.
        if (usingAgent && !expression) {
            shouldUpdateLastMessage = false;
            return;
        }

        const needsSprite = usingAgent && extension_settings.expressions.agentAutoGenerateSprites
            && !failedSpriteFolders.has(spriteFolderName) && !spriteCache[spriteFolderName]?.some(item => item.label === expression);
        // Leave the result unprocessed while another sprite is being generated; the next poll can retry it.
        if (needsSprite && inSpriteGeneration) return;
        shouldUpdateLastMessage = await sendExpressionCall(spriteFolderName, expression, { force, vnMode, target });

        // Neconyan divergence: optionally generate missing sprites via Quick Image Gen.
        // This runs after the expression is displayed so it never blocks the UI update.
        if (needsSprite && !inSpriteGeneration) {
            setExpressionGenerationBusy(true);
            const generationTarget = getExpressionGenerationTarget(spriteFolderName, currentLastMessage);
            generateAndUploadExpressionSprite(expression, spriteFolderName, { showToast: false, generationTarget }).then(async generated => {
                throwIfExpressionGenerationStopped();
                if (generated && isExpressionTargetCurrent(target)) {
                    await sendExpressionCall(spriteFolderName, expression, { force: true, vnMode, target });
                }
            }).catch((error) => {
                if (isExpressionGenerationAbortError(error)) return;
                console.error('[Expressions Agent] Auto sprite generation failed:', error);
            }).finally(() => {
                setExpressionGenerationBusy(false);
            });
        }
    } catch (error) {
        if (isExpressionGenerationAbortError(error)) console.debug('Expression classification was stopped', error);
        else console.warn('Expressions: could not show the expression for this message', error);
    } finally {
        inApiCall = false;
        // A refresh of the same chat can have moved the target to the message's saved copy.
        if (shouldUpdateLastMessage && isExpressionTargetCurrent(target)) {
            rememberExpressionMessage(target.message);
        }
    }
}

function getExpressionCharacter(message = getLastCharacterMessage()) {
    const context = getContext();
    const avatar = getFolderNameByMessage(message);
    return context.characters.find(character => character.avatar?.replace(/\.[^/.]+$/, '') === avatar)
        ?? (!context.groupId ? context.characters[context.characterId] : null);
}

function getExpressionFolderCharacter(folder, message = getLastCharacterMessage()) {
    const context = getContext();
    const current = getExpressionCharacter(message);
    const matches = character => {
        if (!character) return false;
        const stem = character.avatar?.replace(/\.[^/.]+$/, '');
        const override = extension_settings.expressionOverrides.find(item => item.name === stem)?.path;
        return readExpressionSets(character).members.some(member => member.folder === folder)
            || (override || defaultSpriteFolderName(character.name, character.avatar)) === folder;
    };
    // Imported copies can share a set folder. Prefer the actual message author.
    return (matches(current) ? current : context.characters.find(matches)) ?? current;
}

function getManagedExpressionCharacter() {
    if (getManagedPersona()) return null;
    const avatar = $('#image_list').data('avatar');
    return getContext().characters.find(character => character.avatar === avatar) ?? getExpressionCharacter();
}

function getSpriteFolderName(characterMessage = null, characterName = null, speaker = '') {
    const context = getContext();
    const message = characterMessage ?? getLastCharacterMessage();
    const savedSrc = message && !message.is_user ? getSavedMessageExpression(message)?.src : '';
    const character = getExpressionCharacter(message);
    const member = resolveExpressionMember(character, message, { speaker, savedSrc });
    if (member) return member.folder;
    const avatarFileName = getFolderNameByMessage(message);
    const expressionOverride = extension_settings.expressionOverrides.find(e => e.name == avatarFileName);

    if (expressionOverride && expressionOverride.path) {
        return expressionOverride.path;
    }

    // Uploads, sprite generation and server jobs use this folder too, whichever name the chat shows.
    if (character?.avatar) return defaultSpriteFolderName(character.name, character.avatar);
    return characterName ?? context.name2;
}

function getFolderNameByMessage(message) {
    const context = getContext();
    let avatarPath = '';

    if (context.groupId) {
        avatarPath = message.original_avatar || context.characters.find(x => message.force_avatar && message.force_avatar.includes(encodeURIComponent(x.avatar)))?.avatar;
    } else if (context.characterId !== undefined) {
        avatarPath = getCharaFilename();
    }

    if (!avatarPath) {
        return '';
    }

    const folderName = avatarPath.replace(/\.[^/.]+$/, '');
    return folderName;
}

/**
 * Update the expression for the given character.
 *
 * @param {string} spriteFolderName The character name, optionally with a sprite folder override, e.g. "folder/expression".
 * @param {string} expression The expression label, e.g. "amusement", "joy", etc.
 * @param {Object} [options] Additional options
 * @param {boolean} [options.force=false] If true, the expression will be sent even if it is the same as the current expression.
 * @param {boolean} [options.vnMode=null] If true, the expression will be sent in Visual Novel mode. If null, it will be determined by the current chat mode.
 * @param {string?} [options.overrideSpriteFile=null] - Set if a specific sprite file should be used. Must be sprite file name.
 */
export async function sendExpressionCall(spriteFolderName, expression, { force = false, vnMode = null, overrideSpriteFile = null, target = captureExpressionTarget(getLastCharacterMessage()) } = {}) {
    const generation = getChatGeneration();
    const chatId = getCurrentChatId();
    const isCurrent = () => !extension_settings.disabledExtensions?.includes(MODULE_NAME)
        && (target ? isExpressionTargetCurrent(target) : getChatGeneration() === generation && getCurrentChatId() === chatId);
    if (!isCurrent()) return false;
    if (vnMode === null) {
        vnMode = isVisualNovelMode();
    }

    if (vnMode) {
        await updateVisualNovelMode();
    }
    if (!isCurrent()) return false;
    const src = await setExpression(spriteFolderName, expression, { force, overrideSpriteFile, vnMode, target, isCurrent });
    if (src === undefined || !isCurrent()) return false;
    lastExpression[spriteFolderName] = expression;
    if (target) {
        await recordMessageExpression(target, src);
        if (isCurrent()) rememberExpressionMessage(target.message);
    }
    return true;
}

/**
 * Slash command callback for /setspritefolder
 * @param {object} param Command parameters
 * @param {string} param.name Character name override
 * @param {string} folder Folder path, can be full or partial with leading slash
 * @returns {Promise<string>} Empty string
 */
async function setSpriteFolderCommand({ name }, folder) {
    if (!folder) {
        console.log('Clearing sprite set');
        folder = '';
    }

    if (folder.startsWith('/') || folder.startsWith('\\')) {
        const currentLastMessage = getLastCharacterMessage();
        if (currentLastMessage.name === null && !name) {
            toastr.error(t`Send a character message first, then set the sprites subfolder again.`, t`Add a name to the command, for example name="folder".`);
            return '';
        }
        folder = folder.slice(1);
        folder = `${name || currentLastMessage.name}/${folder}`;
    }

    $('#expression_override').val(folder.trim());
    onClickExpressionOverrideButton();

    // No need to resend the expression, the folder override will automatically update the currently displayed one.
    return '';
}

async function classifyCallback(/** @type {{api: string?, filter: string?, prompt: string?}} */ { api = null, filter = null, prompt = null }, text) {
    if (!text) {
        toastr.error(t`Type some text first, then try again.`);
        return '';
    }
    if (api && !Object.keys(EXPRESSION_API).includes(api)) {
        toastr.error(t`The selected classifier is not valid. Pick another one in the expression settings.`);
        return '';
    }

    const expressionApi = api ? EXPRESSION_API[api] : extension_settings.expressions.api;
    const filterAvailable = !isFalseBoolean(filter);

    if (expressionApi === EXPRESSION_API.none) {
        toastr.warning(t`Choose a classifier in the expression settings first.`);
        return '';
    }

    let label;
    try {
        label = await getExpressionLabel(text, expressionApi, { filterAvailable: filterAvailable, customPrompt: prompt });
    } catch (error) {
        if (!isExpressionGenerationAbortError(error)) throw error;
        console.debug('Classification was stopped', error);
        return '';
    }
    console.debug(`Classification result for "${text}": ${label}`);
    return label;
}

/** @type {(args: {type: 'expression' | 'sprite'}, searchTerm: string, options?: {folder?: string?}) => Promise<string>} */
async function setSpriteSlashCommand({ type }, searchTerm, { folder = null } = {}) {
    type ??= 'expression';
    searchTerm = searchTerm.trim().toLowerCase();
    if (!searchTerm) {
        toastr.error(t`Type an expression or sprite name.`, t`Set Sprite`);
        return '';
    }

    const currentLastMessage = getLastCharacterMessage();
    const target = captureExpressionTarget(currentLastMessage);
    rememberExpressionMessage(currentLastMessage);
    const spriteFolderName = folder || getSpriteFolderName(currentLastMessage, currentLastMessage?.name);

    let label = searchTerm;

    /** @type {string?} */
    let spriteFile = null;

    await validateImages(spriteFolderName);

    // Handle reset as a special term and just reset the sprite via expression call
    if (searchTerm === RESET_SPRITE_LABEL) {
        await sendExpressionCall(spriteFolderName, label, { force: true, target });
        return lastExpression[spriteFolderName] ?? '';
    }

    switch (type) {
        case 'expression': {
            // Fuzzy search for expression
            const existingExpressions = getCachedExpressions().map(x => ({ label: x }));
            const results = performFuzzySearch('expression-expressions', existingExpressions, [
                { name: 'label', weight: 1 },
            ], searchTerm);
            const matchedExpression = results[0]?.item;
            if (!matchedExpression) {
                toastr.warning(t`No expression found for search term ${searchTerm}`, t`Set Sprite`);
                return '';
            }

            label = matchedExpression.label;
            break;
        }
        case 'sprite': {
            // Fuzzy search for sprite file
            const sprites = (spriteCache[spriteFolderName] ?? []).flatMap(x => x.files);
            const results = performFuzzySearch('expression-expressions', sprites, [
                { name: 'title', weight: 1 },
                { name: 'fileName', weight: 1 },
            ], searchTerm);
            const matchedSprite = results[0]?.item;
            if (!matchedSprite) {
                toastr.warning(t`No sprite file found for search term ${searchTerm}`, t`Set Sprite`);
                return '';
            }

            label = matchedSprite.expression;
            spriteFile = matchedSprite.fileName;
            break;
        }
        default: throw Error('Invalid sprite set type: ' + type);
    }

    await sendExpressionCall(spriteFolderName, label, { force: true, overrideSpriteFile: spriteFile, target });

    return label;
}

/**
 * @param {string} expressionName - Label of the expression to set as fallback
 */
function setFallBackExpressionSlashCommand(args, expressionName) {
    expressionName = expressionName.trim().toLowerCase();

    if (!expressionName) return extension_settings?.expressions?.fallback_expression || '';

    const select = /** @type {HTMLSelectElement} */(document.getElementById('expression_fallback'));
    const fallbackExpressions = Array
        .from(select?.options || [])
        .map(option => option.value)
        .filter(expression => expression?.length > 0);

    const expressionMatch = fallbackExpressions.find(expression => includesIgnoreCaseAndAccents(expression, expressionName));

    if (!expressionMatch) {
        toastr.warning(t`No expression found for search term ${expressionName}`, t`Set Fallback Expression`);
        return '';
    }

    $(select).val(expressionMatch).trigger('change');

    return expressionMatch;
}

/**
 * Returns the sprite folder name (including override) for a character.
 * @param {object} char Character object
 * @param {string} char.avatar Avatar filename with extension
 * @returns {string} Sprite folder name
 * @throws {Error} If character not found or avatar not set
 */
function spriteFolderNameFromCharacter(char) {
    const member = resolveExpressionMember(char);
    if (member) return member.folder;
    const avatarFileName = char.avatar.replace(/\.[^/.]+$/, '');
    const expressionOverride = extension_settings.expressionOverrides.find(e => e.name === avatarFileName);
    return expressionOverride?.path || defaultSpriteFolderName(char.name, char.avatar);
}

/**
 * Chooses a name without overwriting another expression or taking its empty slot.
 * @param {string} expression - The base expression to be used as the prefix for the sprite name.
 * @param {string} spriteFolderName - The folder whose complete file list must be reserved.
 * @returns {string} - A unique sprite name with the format "expression-index".
 */
function generateUniqueSpriteName(expression, spriteFolderName) {
    const filenames = (spriteCache[spriteFolderName] || []).flatMap(sprite => sprite.files.map(file => file.fileName));
    return nextExpressionSpriteName(expression, filenames, extension_settings.expressions.custom || []);
}

/**
 * Slash command callback for /uploadsprite
 *
 * label= is required
 * if name= is provided, it will be used as a findChar lookup
 * if name= is not provided, the last character's name will be used
 * if folder= is a full path, it will be used as the folder
 * if folder= is a partial path, it will be appended to the character's name
 * if folder= is not provided, the character's override folder will be used, if set
 *
 * @param {object} args
 * @param {string} args.name Character name or avatar key, passed through findChar
 * @param {string} args.label Expression label
 * @param {string} [args.folder=null] Optional sprite folder path, processed using backslash rules
 * @param {string?} [args.spriteName=null] Optional sprite name
 * @param {string} imageUrl Image URI to fetch and upload
 * @returns {Promise<string>} the sprite name
 */
async function uploadSpriteCommand({ name, label, folder = null, spriteName = null }, imageUrl) {
    if (!imageUrl) throw new Error('Image URL is required');
    if (!label || typeof label !== 'string') {
        toastr.error(t`Expression label is required`, t`Error Uploading Sprite`);
        return '';
    }

    label = label.toLowerCase().trim();
    if (!isExpressionLabel(label)) {
        toastr.error(t`Use 1 to 80 letters, numbers, dashes or underscores, starting with a letter.`, t`Error Uploading Sprite`);
        return '';
    }

    spriteName = spriteName || label;
    if (!validateExpressionSpriteName(label, spriteName)) {
        toastr.error(t`Invalid sprite name. Must follow the naming pattern for expression sprites.`, t`Error Uploading Sprite`);
        return '';
    }

    if (!folder || folder.startsWith('/') || folder.startsWith('\\')) {
        name = name || getLastCharacterMessage().original_avatar || getLastCharacterMessage().name;
        const char = findChar({ name });
        if (!char) {
            toastr.error(t`Character not found. Check the name= value, or send a character message first.`, t`Error Uploading Sprite`);
            return '';
        }
        folder = folder ? `${defaultSpriteFolderName(char.name, char.avatar)}/${folder.slice(1)}` : spriteFolderNameFromCharacter(char);
    }

    try {
        const response = await fetch(imageUrl);
        if (response.ok === false) throw new Error(formatLocaleSlots(uiText('Could not download the sprite (${0}).'), response.status));
        const blob = await response.blob();
        const file = new File([blob], 'image.png', { type: 'image/png' });

        const formData = new FormData();
        formData.append('name', folder); // this is the folder or character name
        formData.append('label', label); // this is the expression label
        formData.append('avatar', file); // this is the image file
        formData.append('spriteName', spriteName); // this is a redundant comment

        const uploaded = await handleFileUpload('/api/sprites/upload', formData);
        if (uploaded === null) {
            throw new Error(formatLocaleSlots(uiText('Sprite upload failed for ${0} (${1})'), name, label));
        }
        console.debug(`[${MODULE_NAME}] Upload of ${imageUrl} completed for ${name} with label ${label}`);
    } catch (error) {
        console.error(`[${MODULE_NAME}] Error uploading file:`, error);
        throw error;
    }

    return spriteName;
}

function setExpressionGenerationBusy(isBusy) {
    inSpriteGeneration = !!isBusy;
    $('#expressions_agent_sprite_matting, #expressions_agent_sprite_upscale, #expressions_agent_sprite_background, #expressions_agent_sprite_remove_background').prop('disabled', inSpriteGeneration);
    $('#expressions_upload_sprite_sheet, #expressions_redo_sprite_cleanup, #expressions_remove_all_sprites')
        .toggleClass('disabled', inSpriteGeneration)
        .attr('aria-disabled', String(inSpriteGeneration));
    spriteWorkshop.busyChanged();

    if (!inSpriteGeneration) {
        expressionGenerationCancelRequested = false;
    }
}

function isExpressionGenerationAbortError(error) {
    return error?.name === 'AbortError';
}

function throwIfExpressionGenerationStopped() {
    if (expressionGenerationCancelRequested) {
        throw new DOMException('Expression sprite generation stopped by user', 'AbortError');
    }
}

async function requestExpressionGenerationStop() {
    if (!inSpriteGeneration) {
        toastr.info(t`No sprite generation is running.`, t`Sprite Generation`);
        return;
    }

    expressionGenerationCancelRequested = true;
    spriteProcessingController?.abort();
    const stopped = await stopExpressionSpriteGeneration();
    toastr.info(stopped ? t`Stopping sprite generation...` : t`Stopping after the current step...`, t`Sprite Generation`);
}

function getExpressionSpriteGenerationMode() {
    const mode = extension_settings.expressions.agentSpriteGenerationMode;
    return Object.values(EXPRESSION_SPRITE_GENERATION_MODE).includes(mode)
        ? mode
        : DEFAULT_EXPRESSION_SPRITE_GENERATION_MODE;
}

function getExpressionGenerationTarget(spriteFolderName, currentLastMessage = getLastCharacterMessage()) {
    const persona = [...personaTargets.values()].find(target => target.folder === spriteFolderName);
    if (persona) {
        const description = power_user.persona_descriptions?.[persona.avatar]?.description || '';
        return { characterName: persona.name, characterAvatar: null, uploadName: persona.name,
            promptContext: getPersonaExpressionSpritePromptContext(persona.name, description) };
    }
    const context = getContext();
    const folderCharacterName = String(spriteFolderName || '').split('/')[0];
    const character = getExpressionFolderCharacter(spriteFolderName, currentLastMessage);

    const characterName = getCharacterChatName(character) || currentLastMessage.name || context.name2 || folderCharacterName || 'character';
    const characterAvatar = character?.avatar || currentLastMessage.original_avatar || null;
    const member = readExpressionSets(character).members.find(item => item.folder === spriteFolderName);
    return { characterName, characterAvatar, uploadName: characterAvatar || characterName,
        promptContext: applyExpressionMemberPrompt(getExpressionSpritePromptContext(characterName, characterAvatar), member) };
}

/** Queues one missing face while chatting. An existing neutral picture is its reference; a base is never drawn unasked. */
async function generateAndUploadExpressionSprite(expression, spriteFolderName, { generationTarget = null } = {}) {
    if (!expression || !spriteFolderName) return false;
    throwIfExpressionGenerationStopped();
    const target = generationTarget ?? getExpressionGenerationTarget(spriteFolderName);
    const drawn = await drawAndWait(buildDrawRequest(extension_settings.expressions, spriteFolderName, target, [{ label: expression }], false),
        { check: throwIfExpressionGenerationStopped });
    if (drawn) await refreshSpriteFolder(spriteFolderName);
    return drawn;
}

/** Reads one folder again after its pictures changed, and redraws the page only when it shows that folder. */
async function refreshSpriteFolder(name) {
    const generation = getChatGeneration();
    delete spriteCache[name];
    if ($('#image_list').data('name') !== name) return;
    await fetchImagesNoCache();
    if (generation === getChatGeneration() && $('#image_list').data('name') === name) await validateImages(name);
}

function updateExpressionLibraryControls() {
    const person = getExpressionPeople().find(item => item.selected);
    const reason = person?.member
        ? t`The Library keeps one set per card, so sets for a single character inside a shared card cannot be copied.`
        : '';
    $('#expression_library_to, #expression_library_from').prop('disabled', !person || !!reason);
    const note = $('#expression_library_note');
    if (reason || note.data('folder') !== person?.folder) {
        note.text(reason).prop('hidden', !reason).data('folder', person?.folder);
    }
}

async function openExpressionLibrary(direction) {
    const person = getExpressionPeople().find(item => item.selected);
    if (!person || person.member) return;
    const persona = personaTargets.get(person.avatar);
    const character = getManagedPersona() ? getExpressionCharacter() : getManagedExpressionCharacter();
    try {
        const { openLibraryCopy } = await import('./library-copy-ui.js');
        const result = await openLibraryCopy({
            direction,
            kind: persona ? 'persona' : 'character',
            avatar: persona ? persona.avatar : character.avatar,
            name: persona ? persona.name : person.name,
            folder: person.folder,
            picture: person.picture,
        });
        if (result) $('#expression_library_note').text(result).prop('hidden', false).data('folder', person.folder);
    } catch (error) {
        toastr.error(shownError(error), t`Character Expressions`);
    }
}

async function onExpressionsCopiedFromLibrary({ detail: { folder, added } }) {
    if (added.length) {
        await renderAdditionalExpressionSettings();
        expressionsList = null;
        spriteCache = {};
    }
    await refreshSpriteFolder(folder);
}

const spriteWorkshop = createSpriteWorkshop({
    settings: () => extension_settings.expressions,
    save: () => saveSettingsDebounced(),
    getPeople: getExpressionPeople,
    selectPerson: selectExpressionPerson,
    loadSprites: async folder => spriteCache[folder] ?? await getSpritesList(folder),
    getTarget: folder => getExpressionGenerationTarget(folder),
    refresh: refreshSpriteFolder,
    showInChat: tile => showExpressionImage(tile),
    upload: (label, fileName) => uploadExpressionImage(label, fileName),
    deleteFace: (label, fileName) => confirmDeleteExpression(label, fileName),
    deleteFaces: deleteExpressionFaces,
    nextSpriteName: generateUniqueSpriteName,
    isSheetMode: () => getExpressionSpriteGenerationMode() === EXPRESSION_SPRITE_GENERATION_MODE.sheet,
    runSheet: generateExpressionSheets,
    isBusy: () => inSpriteGeneration,
    stopBrowserRun: requestExpressionGenerationStop,
});

function loadImageElement(src) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Failed to load generated sprite sheet image.'));
        image.src = src;
    });
}

function canvasToPngObjectUrl(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (!blob) {
                reject(new Error('Failed to split generated sprite sheet.'));
                return;
            }
            resolve(URL.createObjectURL(blob));
        }, 'image/png');
    });
}

async function postProcessSpriteCanvas(canvas) {
    const context = canvas.getContext('2d');
    spriteProcessingController = new AbortController();
    try {
        const { enhanceSpriteBitmap } = await import('./sprite-enhancement.js');
        const pixels = await enhanceSpriteBitmap(context.getImageData(0, 0, canvas.width, canvas.height), extension_settings.expressions, {
            headers: getRequestHeaders(), signal: spriteProcessingController.signal, check: throwIfExpressionGenerationStopped,
        });
        canvas.width = pixels.width; canvas.height = pixels.height;
        context.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
    } finally { spriteProcessingController = null; }
}

async function postProcessSpriteImage(imageUrl) {
    throwIfExpressionGenerationStopped();
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(formatLocaleSlots(uiText('Failed to fetch expression sprite: ${0}'), response.status));

    const blob = await response.blob();
    const sourceUrl = URL.createObjectURL(blob);
    try {
        const image = await loadImageElement(sourceUrl);
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        if (!width || !height) throw new Error('Expression sprite has invalid dimensions.');

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas is not available for expression sprite cleanup.');
        context.drawImage(image, 0, 0, width, height);
        await postProcessSpriteCanvas(canvas);
        return await canvasToPngObjectUrl(canvas);
    } finally {
        URL.revokeObjectURL(sourceUrl);
    }
}

async function splitSpriteSheetImage(imageUrl, grid, tileCount) {
    throwIfExpressionGenerationStopped();
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(formatLocaleSlots(uiText('Failed to fetch generated sprite sheet: ${0}'), response.status));

    const blob = await response.blob();
    const sourceUrl = URL.createObjectURL(blob);
    const tileUrls = [];

    try {
        const image = await loadImageElement(sourceUrl);
        const sourceWidth = image.naturalWidth || image.width;
        const sourceHeight = image.naturalHeight || image.height;
        if (!sourceWidth || !sourceHeight) throw new Error('Generated sprite sheet has invalid dimensions.');

        const source = document.createElement('canvas');
        source.width = sourceWidth;
        source.height = sourceHeight;
        const sourceContext = source.getContext('2d');
        if (!sourceContext) throw new Error('Canvas is not available for sprite sheet splitting.');
        sourceContext.drawImage(image, 0, 0);
        const tiles = splitSpriteBitmap(sourceContext.getImageData(0, 0, sourceWidth, sourceHeight), grid, tileCount, {
            check: throwIfExpressionGenerationStopped,
        });
        for (const tile of tiles) {
            throwIfExpressionGenerationStopped();
            const canvas = document.createElement('canvas');
            canvas.width = tile.width;
            canvas.height = tile.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas is not available for sprite sheet splitting.');
            context.putImageData(new ImageData(tile.data, tile.width, tile.height), 0, 0);
            await postProcessSpriteCanvas(canvas);
            tileUrls.push(await canvasToPngObjectUrl(canvas));
        }

        return tileUrls;
    } catch (error) {
        tileUrls.forEach(url => URL.revokeObjectURL(url));
        throw error;
    } finally {
        URL.revokeObjectURL(sourceUrl);
    }
}

async function splitAndUploadExpressionSpriteSheet(imageUrl, grid, expressions, spriteFolderName, {
    splitErrorMessage = t`Sprite sheet could not be split into expression sprites.`,
    generationTarget = getExpressionGenerationTarget(spriteFolderName),
} = {}) {
    const labels = Array.isArray(expressions) ? expressions.filter(Boolean) : [];
    if (labels.length === 0) return { generatedCount: 0, failedCount: 0 };

    if (!imageUrl || !grid?.columns || !grid?.rows) {
        return { generatedCount: 0, failedCount: labels.length };
    }

    const { uploadName } = generationTarget;
    /** @type {string[]} */
    let tileUrls = [];
    try {
        tileUrls = await splitSpriteSheetImage(imageUrl, grid, labels.length);
    } catch (error) {
        if (isExpressionGenerationAbortError(error)) throw error;
        console.error('[Expressions] Failed to split sprite sheet:', error);
        toastr.warning(splitErrorMessage, t`Sprite Generation`);
        return { generatedCount: 0, failedCount: labels.length };
    }

    let generatedCount = 0;
    let failedCount = Math.max(0, labels.length - tileUrls.length);

    try {
        for (let index = 0; index < labels.length && index < tileUrls.length; index++) {
            throwIfExpressionGenerationStopped();
            const expression = labels[index];
            let uploadedSpriteName = '';
            try {
                uploadedSpriteName = await uploadSpriteCommand({
                    name: uploadName,
                    label: expression,
                    folder: spriteFolderName,
                    spriteName: expression,
                }, tileUrls[index]);
            } catch (error) {
                if (isExpressionGenerationAbortError(error)) throw error;
                console.error('[Expressions] Sprite sheet tile upload failed:', error);
            }
            throwIfExpressionGenerationStopped();
            setExpressionGenerationBusy(inSpriteGeneration);

            if (uploadedSpriteName) generatedCount++;
            else failedCount++;
        }
    } finally {
        tileUrls.forEach(url => URL.revokeObjectURL(url));
    }

    return { generatedCount, failedCount };
}

async function generateAndUploadExpressionSpriteSheet(expressions, spriteFolderName, generationTarget = getExpressionGenerationTarget(spriteFolderName)) {
    const labels = Array.isArray(expressions) ? expressions.filter(Boolean) : [];
    if (labels.length === 0) return { generatedCount: 0, failedCount: 0 };

    const { characterName, characterAvatar, promptContext } = generationTarget;
    throwIfExpressionGenerationStopped();
    const sheet = await maybeGenerateExpressionSpriteSheet(labels, characterName, characterAvatar, promptContext);
    throwIfExpressionGenerationStopped();
    if (!sheet?.imageUrl) {
        return { generatedCount: 0, failedCount: labels.length };
    }

    return splitAndUploadExpressionSpriteSheet(sheet.imageUrl, sheet.grid, labels, spriteFolderName, {
        splitErrorMessage: t`Generated sheet could not be split into expression sprites.`,
        generationTarget,
    });
}

async function withExpressionGenerationLock(task) {
    if (inSpriteGeneration) {
        toastr.info(t`Sprite generation is already running.`, t`Sprite Generation`);
        return null;
    }

    setExpressionGenerationBusy(true);
    try {
        return await task();
    } catch (error) {
        if (isExpressionGenerationAbortError(error)) {
            toastr.info(t`Sprite generation stopped.`, t`Sprite Generation`);
            return null;
        }
        throw error;
    } finally {
        setExpressionGenerationBusy(false);
    }
}

async function getMissingSpriteLabels(spriteFolderName) {
    await validateImages(spriteFolderName);
    const labels = await getExpressionsList();
    return labels.filter(label => !(spriteCache[spriteFolderName]?.find(x => x.label === label)?.files?.length > 0));
}

function getSpriteFilesForFolder(spriteFolderName) {
    const seen = new Set();
    return (spriteCache[spriteFolderName] || [])
        .flatMap(sprite => (sprite.files || []).map(file => ({
            label: file.expression || sprite.label,
            fileName: file.fileName,
            imageSrc: file.imageSrc,
            spriteName: withoutExtension(file.fileName || ''),
        })))
        .filter(file => {
            if (!file.label || !file.spriteName || !file.imageSrc) return false;
            const key = `${file.label}/${file.spriteName}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

async function deleteExpressionSpriteFile(name, label, spriteName) {
    const result = await fetch('/api/sprites/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ name, label, spriteName }),
    });

    if (!result.ok) {
        const refusal = await result.json().catch(() => null);
        throw Object.assign(new Error(formatLocaleSlots(uiText('Sprite delete failed with status ${0}'), result.status)), { reason: refusal?.error });
    }
}

async function onClickExportSprites() {
    const name = $('#image_list').data('name');
    if (!name) return;
    const downloadName = (getManagedPersona()?.name || name).replace(/[/\\:*?"<>|]/g, '-');
    const button = $('#expressions_export_sprites').prop('disabled', true);
    try {
        const response = await fetch('/api/sprites/export', {
            method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name }),
        });
        if (response.status === 404) {
            toastr.info(t`This set has no images to export.`, t`Export expressions`);
            return;
        }
        if (!response.ok) throw new Error(formatLocaleSlots(uiText('Sprite export failed (${0}).'), response.status));
        download(await response.blob(), `${downloadName}-expressions.zip`, 'application/zip');
    } catch (error) {
        console.error('[Expressions] Export failed:', error);
        toastr.error(t`Could not export these expressions. Please try again.`, t`Export expressions`);
    } finally {
        button.prop('disabled', false);
    }
}

async function reprocessExpressionSpriteFile(name, uploadName, file) {
    let processedUrl = null;
    try {
        processedUrl = await postProcessSpriteImage(file.imageSrc);
        throwIfExpressionGenerationStopped();
        const uploadedSpriteName = await uploadSpriteCommand({
            name: uploadName,
            label: file.label,
            folder: name,
            spriteName: file.spriteName,
        }, processedUrl);
        throwIfExpressionGenerationStopped();
        setExpressionGenerationBusy(inSpriteGeneration);
        return Boolean(uploadedSpriteName);
    } finally {
        if (processedUrl) URL.revokeObjectURL(processedUrl);
    }
}


async function onClickRemoveAllSprites(event) {
    event.stopPropagation();

    if (inSpriteGeneration) {
        toastr.info(t`Stop sprite generation before removing sprites.`, t`Sprite Generation`);
        return;
    }

    const name = $('#image_list').data('name');
    const generation = getChatGeneration();
    if (!name) {
        toastr.warning(t`Open a chat before removing expression sprites.`, t`Sprite Generation`);
        return;
    }

    await validateImages(name);
    const spriteFiles = getSpriteFilesForFolder(name);
    if (spriteFiles.length === 0) {
        toastr.info(t`This sprite set has no images to remove.`, t`Sprite Generation`);
        return;
    }

    const confirmed = await Popup.show.confirm(
        t`Remove All Sprites`,
        t`Remove ${spriteFiles.length} sprite image(s) from ${escapeHtml(name)}? This cannot be undone.`,
    );

    if (!confirmed) return;

    await withExpressionGenerationLock(async () => {
        const deleteToast = toastr.info(t`Removing expression sprites...`, t`Sprite Generation`, { timeOut: 0, extendedTimeOut: 0 });
        let deletedCount = 0;
        let failedCount = 0;

        try {
            for (const file of spriteFiles) {
                throwIfExpressionGenerationStopped();
                try {
                    await deleteExpressionSpriteFile(name, file.label, file.spriteName);
                    deletedCount++;
                } catch (error) {
                    failedCount++;
                    console.error(`[${MODULE_NAME}] Failed to delete sprite ${file.fileName}:`, error);
                }
            }
        } finally {
            toastr.clear(deleteToast);
            delete spriteCache[name];
            if (generation === getChatGeneration() && $('#image_list').data('name') === name) await validateImages(name, true);
        }

        if (deletedCount > 0) {
            toastr.success(t`Removed ${deletedCount} expression sprite(s).`, t`Sprite Generation`);
        }

        if (failedCount > 0) {
            showSpriteWarning(translate('Expression sprites that could not be removed: ${0}. Try again in a moment.', 'scoped.expressions.remove_failed', {
                fallbackKey: spriteWarningFallback() ? '${0} expression sprite(s) could not be removed. Try again in a moment.' : undefined,
            }), failedCount);
        }
    });
}

async function onClickRedoSpriteCleanup(event) {
    event.stopPropagation();

    if (inSpriteGeneration) {
        toastr.info(t`Wait for sprite generation to finish, or stop it, before redoing cleanup.`, t`Sprite Generation`);
        return;
    }

    const name = $('#image_list').data('name');
    const generation = getChatGeneration();
    const { uploadName } = getExpressionGenerationTarget(name);
    if (!name) {
        toastr.warning(t`Open a chat before cleaning expression sprites.`, t`Sprite Generation`);
        return;
    }

    await validateImages(name);
    const spriteFiles = getSpriteFilesForFolder(name);
    if (spriteFiles.length === 0) {
        toastr.info(t`This sprite set has no images to clean.`, t`Sprite Generation`);
        return;
    }

    const confirmed = await Popup.show.confirm(
        t`Redo Crop and Transparency`,
        t`Reprocess ${spriteFiles.length} sprite image(s) in ${escapeHtml(name)} with the improved crop and transparency cleanup? Existing sprite files will be overwritten.`,
    );

    if (!confirmed) return;

    await withExpressionGenerationLock(async () => {
        const cleanupToast = toastr.info(t`Cleaning expression sprites...`, t`Sprite Generation`, { timeOut: 0, extendedTimeOut: 0 });
        let cleanedCount = 0;
        let failedCount = 0;

        try {
            for (const file of spriteFiles) {
                try {
                    throwIfExpressionGenerationStopped();
                    const cleaned = await reprocessExpressionSpriteFile(name, uploadName, file);
                    if (cleaned) cleanedCount++;
                    else failedCount++;
                } catch (error) {
                    if (isExpressionGenerationAbortError(error)) throw error;
                    failedCount++;
                    console.error(`[${MODULE_NAME}] Failed to clean sprite ${file.fileName}:`, error);
                }
            }
        } finally {
            toastr.clear(cleanupToast);
            delete spriteCache[name];
            if (generation === getChatGeneration() && $('#image_list').data('name') === name) await validateImages(name, true);
        }

        if (cleanedCount > 0) {
            toastr.success(t`Cleaned ${cleanedCount} expression sprite(s).`, t`Sprite Generation`);
        }

        if (failedCount > 0) {
            showSpriteWarning(translate('Expression sprites that could not be cleaned up: ${0}. Try again in a moment.', 'scoped.expressions.cleanup_failed', {
                fallbackKey: spriteWarningFallback() ? '${0} expression sprite(s) could not be cleaned up. Try again in a moment.' : undefined,
            }), failedCount);
        }
    });
}

async function onClickUploadSpriteSheet(event) {
    event.stopPropagation();

    const spriteFolderName = $('#image_list').data('name');
    const generationTarget = getExpressionGenerationTarget(spriteFolderName);
    if (!spriteFolderName) {
        toastr.warning(t`Open a chat before uploading a character sheet.`, t`Sprite Generation`);
        return;
    }

    const missingLabels = await getMissingSpriteLabels(spriteFolderName);
    if (missingLabels.length === 0) {
        toastr.success(t`This sprite set already has images for every expression.`, t`Sprite Generation`);
        return;
    }

    if (missingLabels.length > 64) {
        toastr.warning(t`A character sheet supports up to 64 expressions. Upload individual images or generate the missing images in batches.`, t`Sprite Generation`);
        return;
    }
    const grid = getExpressionSpriteSheetGrid(missingLabels.length);
    const confirmed = await Popup.show.confirm(
        t`Upload Character Sheet`,
        t`Upload a character sheet for ${missingLabels.length} missing sprite(s) in ${escapeHtml(spriteFolderName)}. The extension will split it as a ${grid.columns} x ${grid.rows} grid, left-to-right, top-to-bottom in this order: ${escapeHtml(missingLabels.join(', '))}.`,
    );

    if (!confirmed) return;

    const handleSheetUploadChange = async (e) => {
        const input = e.target;
        const file = input.files?.[0];

        try {
            if (!file) return;

            await withExpressionGenerationLock(async () => {
                const uploadToast = toastr.info(t`Splitting uploaded character sheet...`, t`Sprite Generation`, { timeOut: 0, extendedTimeOut: 0 });
                const sourceUrl = URL.createObjectURL(file);
                let generatedCount = 0;
                let failedCount = 0;

                try {
                    const result = await splitAndUploadExpressionSpriteSheet(sourceUrl, grid, missingLabels, spriteFolderName, {
                        splitErrorMessage: t`Uploaded sheet could not be split into expression sprites.`,
                        generationTarget,
                    });
                    generatedCount = result.generatedCount;
                    failedCount = result.failedCount;
                } finally {
                    URL.revokeObjectURL(sourceUrl);
                    toastr.clear(uploadToast);
                }

                if (generatedCount > 0) {
                    toastr.success(t`Uploaded ${generatedCount} expression sprite(s).`, t`Sprite Generation`);
                }

                if (failedCount > 0) {
                    showSpriteWarning(translate('Expression sprites that could not be uploaded from the sheet: ${0}. Check that the image grid is laid out as expected, then try again.', 'scoped.expressions.sheet_upload_failed', {
                        fallbackKey: spriteWarningFallback() ? '${0} expression sprite(s) could not be uploaded from the sheet. Check that the image grid is laid out as expected, then try again.' : undefined,
                    }), failedCount);
                }
            });
        } finally {
            input.form?.reset();
        }
    };

    $('#expression_upload_sheet')
        .off('change')
        .on('change', handleSheetUploadChange)
        .trigger('click');
}

/** Sheet mode draws in this page, one sheet of up to 64 faces at a time. */
async function generateExpressionSheets(missingLabels, spriteFolderName) {
    const generationTarget = getExpressionGenerationTarget(spriteFolderName);
    const { spriteCues, spriteGlobalCues } = extension_settings.expressions;
    generationTarget.promptContext = { ...generationTarget.promptContext, cues: spriteCues?.[spriteFolderName] || '', globalCues: spriteGlobalCues || '' };
    await withExpressionGenerationLock(async () => {
        const generationToast = toastr.info(t`Generating missing expression sprites...`, t`Sprite Generation`, { timeOut: 0, extendedTimeOut: 0 });
        let generatedCount = 0;
        let failedCount = 0;

        try {
            for (let start = 0; start < missingLabels.length; start += 64) {
                const result = await generateAndUploadExpressionSpriteSheet(missingLabels.slice(start, start + 64), spriteFolderName, generationTarget);
                generatedCount += result.generatedCount;
                failedCount += result.failedCount;
            }
        } finally {
            toastr.clear(generationToast);
        }

        if (generatedCount > 0) {
            toastr.success(t`Generated ${generatedCount} expression sprite(s).`, t`Sprite Generation`);
        }

        if (failedCount > 0) {
            showSpriteWarning(translate('Expression sprites that could not be generated: ${0}. Check your Quick Image Gen settings, then try again.', 'scoped.expressions.generate_failed', {
                fallbackKey: spriteWarningFallback() ? '${0} expression sprite(s) could not be generated. Check your Quick Image Gen settings, then try again.' : undefined,
            }), failedCount);
        }
    });
}

/**
 * Processes the classification text to reduce the amount of text sent to the API.
 * Quotes and asterisks are to be removed. If the text is less than 300 characters, it is returned as is.
 * If the text is more than 300 characters, the first and last 150 characters are returned.
 * The result is trimmed to the end of sentence.
 * @param {string} text The text to process.
 * @returns {string}
 */
function sampleClassifyText(text) {
    if (!text) {
        return text;
    }

    // Replace macros, remove asterisks and quotes
    let result = substituteParams(text).replace(/[*"]/g, '');

    // If using LLM api there is no need to check length of characters
    if (extension_settings.expressions.api === EXPRESSION_API.llm) {
        return result.trim();
    }

    const SAMPLE_THRESHOLD = 500;
    const HALF_SAMPLE_THRESHOLD = SAMPLE_THRESHOLD / 2;

    if (text.length < SAMPLE_THRESHOLD) {
        result = trimToEndSentence(result);
    } else {
        result = trimToEndSentence(result.slice(0, HALF_SAMPLE_THRESHOLD)) + ' ' + trimToStartSentence(result.slice(-HALF_SAMPLE_THRESHOLD));
    }

    return result.trim();
}

/**
 * Gets the classification prompt for the LLM API.
 * @param {string[]} labels A list of labels to search for.
 * @returns {Promise<string>} Prompt for the LLM API.
 */
async function getLlmPrompt(labels) {
    return substituteParamsExtended(String(extension_settings.expressions.llmPrompt), { labels: formatLlmLabels(labels) });
}

/** @param {string[]} labels */
function formatLlmLabels(labels) {
    return labels.map(x => `"${x}"`).join(', ');
}

/**
 * Fills a /classify prompt= override with the same label list as the saved prompt.
 * @param {string?} customPrompt
 * @param {string[]} labels
 */
function getCustomLlmPrompt(customPrompt, labels) {
    return customPrompt ? substituteParamsExtended(customPrompt, { labels: formatLlmLabels(labels) }) : '';
}

/**
 * Parses the emotion response from the LLM API.
 * @param {string} emotionResponse The response from the LLM API.
 * @param {string[]} labels A list of labels to search for.
 * @returns {string} The parsed emotion or the fallback expression.
 */
function parseLlmResponse(emotionResponse, labels) {
    try {
        const parsedEmotion = JSON.parse(emotionResponse);
        const response = parsedEmotion?.emotion?.trim()?.toLowerCase();

        if (!response || !labels.includes(response)) {
            console.debug(`Parsed emotion response: ${response} not in labels: ${labels}`);
            throw new Error('Emotion not in labels');
        }

        return response;
    } catch {
        // Clean possible reasoning from response
        emotionResponse = removeReasoningFromString(emotionResponse);

        const fuse = new Fuse(labels, { includeScore: true });
        console.debug('Using fuzzy search in labels:', labels);
        const result = fuse.search(emotionResponse);
        if (result.length > 0) {
            console.debug(`fuzzy search found: ${result[0].item} as closest for the LLM response:`, emotionResponse);
            return result[0].item;
        }
        const lowerCaseResponse = String(emotionResponse || '').toLowerCase();
        for (const label of labels) {
            if (lowerCaseResponse.includes(label.toLowerCase())) {
                console.debug(`Found label ${label} in the LLM response:`, emotionResponse);
                return label;
            }
        }
    }

    throw new Error('Could not parse emotion response ' + emotionResponse);
}

/**
 * Gets the JSON schema for the LLM API.
 * @param {string[]} emotions A list of emotions to search for.
 * @returns {object} The JSON schema for the LLM API.
 */
function getJsonSchema(emotions) {
    return {
        $schema: 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            emotion: {
                type: 'string',
                enum: emotions,
            },
        },
        required: [
            'emotion',
        ],
        additionalProperties: false,
    };
}

function onTextGenSettingsReady(args, emotions = getCachedExpressions()) {
    // Only call if inside an API call
    if (inApiCall && extension_settings.expressions.api === EXPRESSION_API.llm && isJsonSchemaSupported()) {
        Object.assign(args, {
            top_k: 1,
            stop: [],
            stopping_strings: [],
            custom_token_bans: [],
            json_schema: getJsonSchema(emotions),
        });
    }
}

/**
 * Retrieves the label of an expression via classification based on the provided text.
 * Optionally allows to override the expressions API being used.
 * @param {string} text - The text to classify and retrieve the expression label for.
 * @param {EXPRESSION_API} [expressionsApi=extension_settings.expressions.api] - The expressions API to use for classification.
 * @param {object} [options={}] - Optional arguments.
 * @param {boolean?} [options.filterAvailable=null] - Whether to filter available expressions. If not specified, uses the extension setting.
 * @param {string?} [options.customPrompt=null] - The custom prompt to use for classification.
 * @returns {Promise<string?>} - The label of the expression.
 */
export async function getExpressionLabel(text, expressionsApi = extension_settings.expressions.api, { filterAvailable = null, customPrompt = null, target = null } = {}) {
    // Return if text is undefined, saving a costly fetch request
    if (!text) {
        return extension_settings.expressions.fallback_expression;
    }

    if (extension_settings.expressions.translate && typeof globalThis.translate === 'function') {
        text = await globalThis.translate(text, 'en');
    }

    text = sampleClassifyText(text);

    filterAvailable ??= extension_settings.expressions.filterAvailable;
    if (filterAvailable && ![EXPRESSION_API.llm, EXPRESSION_API.webllm].includes(expressionsApi)) {
        console.debug('Filter available is only supported for LLM and WebLLM expressions');
    }

    try {
        switch (expressionsApi) {
            // Local BERT pipeline
            case EXPRESSION_API.local: {
                const localResult = await fetch('/api/extra/classify', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ text: text }),
                });

                if (localResult.ok) {
                    const data = await localResult.json();
                    const label = data?.classification?.[0]?.label;
                    if (label) return label;
                }
                console.warn('Local classifier gave no result. Using fallback expression', localResult.status);
                return extension_settings.expressions.fallback_expression;
            }
            // Using LLM
            case EXPRESSION_API.llm: {
                try {
                    await waitUntilCondition(() => online_status !== 'no_connection', 3000, 250);
                } catch (error) {
                    console.warn('No LLM connection. Using fallback expression', error);
                    return extension_settings.expressions.fallback_expression;
                }

                const expressionsList = await getExpressionsList({ filterAvailable: filterAvailable });
                const prompt = getCustomLlmPrompt(customPrompt, expressionsList) || await getLlmPrompt(expressionsList);
                const applySchema = args => {
                    eventSource.removeListener(event_types.TEXT_COMPLETION_SETTINGS_READY, applySchema);
                    onTextGenSettingsReady(args, expressionsList);
                };
                eventSource.on(event_types.TEXT_COMPLETION_SETTINGS_READY, applySchema);

                let emotionResponse;
                try {
                    inApiCall = true;
                    switch (extension_settings.expressions.promptType) {
                        case PROMPT_TYPE.raw:
                            emotionResponse = await generateRaw({ prompt: text, systemPrompt: prompt });
                            break;
                        case PROMPT_TYPE.full:
                            emotionResponse = await generateQuietPrompt({ quietPrompt: prompt });
                            break;
                    }
                } finally {
                    eventSource.removeListener(event_types.TEXT_COMPLETION_SETTINGS_READY, applySchema);
                    inApiCall = false;
                }
                return parseLlmResponse(emotionResponse, expressionsList);
            }
            // Using WebLLM
            case EXPRESSION_API.webllm: {
                if (!isWebLlmSupported()) {
                    console.warn('WebLLM is not supported. Using fallback expression');
                    return extension_settings.expressions.fallback_expression;
                }

                const expressionsList = await getExpressionsList({ filterAvailable: filterAvailable });
                const prompt = getCustomLlmPrompt(customPrompt, expressionsList) || await getLlmPrompt(expressionsList);
                const messages = [
                    { role: 'user', content: text + '\n\n' + prompt },
                ];

                const emotionResponse = await generateWebLlmChatPrompt(messages);
                return parseLlmResponse(emotionResponse, expressionsList);
            }
            // Neconyan divergence: In-Chat Agent companion classifier.
            // Reads the emotion the companion agent already classified for the latest
            // assistant reply instead of making a blocking API call here.
            case EXPRESSION_API.agent: {
                const agentLabel = await getAgentExpressionLabel(undefined, await getExpressionsList({ filterAvailable: false }), target);
                if (agentLabel) return agentLabel;
                // Not ready yet (agent pending/missing) - return empty so the fallback is used.
                return '';
            }
            // None
            case EXPRESSION_API.none: {
                // Return empty, the fallback expression will be used
                return '';
            }
            default: {
                toastr.error(t`The selected classifier is not valid. Pick another one in the expression settings.`);
                return '';
            }
        }
    } catch (error) {
        // Neconyan: a stopped classification is not a classifier problem, and its fallback would be a wrong guess.
        if (isExpressionGenerationAbortError(error)) throw error;
        toastr.error(t`Could not work out the expression for this message. Check your classifier settings, then try again.`);
        console.error(error);
        return extension_settings.expressions.fallback_expression;
    }
}

function getLastCharacterMessage() {
    const context = getContext();
    const reversedChat = context.chat.slice().reverse();

    for (let mes of reversedChat) {
        if (mes.is_user || mes.is_system || mes.extra?.type === system_message_types.NARRATOR) {
            continue;
        }

        return mes;
    }

    return { mes: '', name: null, original_avatar: null, force_avatar: null };
}

function removeExpression() {
    $('img.expression').off('error');
    // This runs on every idle check with no chat open, so an image that is already empty is left alone.
    $('img.expression').filter((_, image) => Boolean(image.getAttribute('src'))).prop('src', '');
    $('img.expression').removeClass('default');
    if (!getManagedPersona()) {
        hideSpriteLoadError();
        $('#open_chat_expressions').hide();
        $('#no_chat_expressions').show();
    }
}

function noteFolderSprites(folder, sprites) {
    foldersWithSprites.set(folder, sprites.some(sprite => sprite.files?.length > 0));
    updateMobileExpressionDisplay();
}

function openChatHasSprites() {
    const context = getContext();
    const group = context.groupId ? context.groups.find(item => item.id === context.groupId) : null;
    const characters = group ? context.characters.filter(character => group.members?.includes(character.avatar))
        : [context.characters[context.characterId]].filter(Boolean);
    return characters.some(character => {
        const stem = character.avatar?.replace(/\.[^/.]+$/, '');
        const override = extension_settings.expressionOverrides.find(item => item.name === stem)?.path;
        return [override || defaultSpriteFolderName(character.name, character.avatar),
            ...readExpressionSets(character).members.map(member => member.folder)].some(folder => foldersWithSprites.get(folder));
    });
}

// Until someone chooses for themselves, characters with sprites show them on phones.
function phoneExpressionsOn() {
    const saved = extension_settings.expressions.mobilePortraits;
    return typeof saved === 'boolean' ? saved : openChatHasSprites();
}

function getPhoneSprite() {
    return {
        size: clampPhoneSpriteSize(extension_settings.expressions.mobilePortraitSize),
        side: getPhoneSpriteSide(extension_settings.expressions.mobilePortraitSide),
    };
}

function previewPhoneSprite(size) {
    document.getElementById('chat')?.style.setProperty(PHONE_SPRITE_WIDTH, `${size}vw`);
}

function savePhoneSprite({ size, side }) {
    if (size !== undefined) extension_settings.expressions.mobilePortraitSize = clampPhoneSpriteSize(size);
    if (side !== undefined) extension_settings.expressions.mobilePortraitSide = getPhoneSpriteSide(side);
    updateMobileExpressionDisplay();
    saveSettingsDebounced();
}

function updateMobileExpressionDisplay() {
    const { size, side } = getPhoneSprite();
    const enabled = phoneExpressionsOn();
    const visible = enabled && !document.body.classList.contains('neco-own-surface') && window.matchMedia(PHONE_VIEWPORT).matches;
    const changed = document.body.classList.contains('neconyan-mobile-expressions') !== visible;
    if (!visible) phoneSpriteResize?.close();
    previewPhoneSprite(size);
    document.body.classList.toggle('neconyan-mobile-expressions-right', side === 'right');
    document.body.classList.toggle('neconyan-mobile-expressions', visible);
    $('#expressions_mobile_portraits').prop('checked', enabled);
    $('#expressions_mobile_portraits_auto').prop('hidden', typeof extension_settings.expressions.mobilePortraits === 'boolean');
    $('#expression_phone_size').val(size);
    $('#expression_phone_size_value').text(`${size}%`);
    $('#expression_phone_side [data-value]').each(function () {
        this.setAttribute('aria-pressed', String(this.dataset.value === side));
    });
    if (visible && !phoneSpriteResize) {
        phoneSpriteResize = bindPhoneSpriteResize({ get: getPhoneSprite, preview: previewPhoneSprite, save: savePhoneSprite, label: text => translate(text) });
    }
    if (changed) document.dispatchEvent(new Event('sb:expression-display-updated'));
}

function showSpriteLoadError(folder) {
    $('#no_chat_expressions').hide();
    $('#open_chat_expressions').addClass('expression_unloaded').show();
    $('#expression_load_error').prop('hidden', false).data('folder', folder);
    // Name the person whose pictures failed, not whoever was listed before.
    const persona = getManagedPersona();
    const character = persona ? null : getExpressionFolderCharacter(folder);
    $('#image_list').empty().data('name', folder).data('avatar', persona?.avatar || character?.avatar || '');
    $('#image_list_header_name').text(persona?.name || folder);
    if (!persona) renderExpressionSets(character, folder);
    void spriteWorkshop.renderPeople();
}

function hideSpriteLoadError() {
    $('#open_chat_expressions').removeClass('expression_unloaded');
    $('#expression_load_error').prop('hidden', true);
}

/**
 * Validate a character's sprites, and redraw the sprites list if not done before or forced to redraw.
 * @param {string} spriteFolderName - The character sprite folder to validate
 * @param {boolean} [forceRedrawCached=false] - Whether to force redrawing the sprites list even if it's already been drawn before
 */
async function validateImages(spriteFolderName, forceRedrawCached = false) {
    if (!spriteFolderName) {
        return;
    }

    const managedAvatar = managedPersonaAvatar;
    const draw = !managedAvatar || getManagedPersona()?.folder === spriteFolderName;
    const revision = draw ? ++spriteListLoadRevision : spriteListLoadRevision;
    const generation = getChatGeneration();
    const chatId = getCurrentChatId();
    const isCurrent = () => (!draw || (revision === spriteListLoadRevision && managedAvatar === managedPersonaAvatar))
        && generation === getChatGeneration() && chatId === getCurrentChatId();
    const labels = await getExpressionsList();
    if (!isCurrent()) return;

    if (spriteCache[spriteFolderName]) {
        if (draw && forceRedrawCached && (failedSpriteFolders.size || $('#image_list').data('name') !== spriteFolderName
            || $('#image_list').data('avatar') !== (getManagedPersona()?.avatar || getExpressionFolderCharacter(spriteFolderName)?.avatar || ''))) {
            console.debug('force redrawing character sprites list');
            await drawSpritesList(spriteFolderName, labels, spriteCache[spriteFolderName], isCurrent);
        }

        return;
    }

    let sprites;
    try {
        sprites = await getSpritesList(spriteFolderName);
    } catch (error) {
        // An unread folder is not an empty one: drawing into it could replace pictures nobody saw.
        console.warn('The sprite list could not be loaded.', error);
        if (!isCurrent()) return;
        failedSpriteFolders.add(spriteFolderName);
        if (draw) showSpriteLoadError(spriteFolderName);
        return;
    }
    if (!isCurrent()) return;
    failedSpriteFolders.delete(spriteFolderName);
    const validExpressions = draw ? await drawSpritesList(spriteFolderName, labels, sprites, isCurrent) : sprites;
    if (!isCurrent()) return;
    spriteCache[spriteFolderName] = validExpressions;
    noteFolderSprites(spriteFolderName, validExpressions);
}

/**
 * Takes a given sprite as returned from the server, and enriches it with additional data for display/sorting
 * @param {{ path: string, label: string }} sprite
 * @returns {ExpressionImage}
 */
function getExpressionImageData(sprite) {
    const fileName = decodeURIComponent(sprite.path.split('/').pop().split('?')[0]);
    const fileNameWithoutExtension = fileName.replace(/\.[^/.]+$/, '');
    // Newly added labels may not have reached the debounced settings save yet.
    const expression = expressionLabelFromFilename(fileName, extension_settings.expressions.custom);
    return {
        expression,
        fileName: fileName,
        title: fileNameWithoutExtension,
        imageSrc: sprite.path,
        type: 'success',
        canRegenerate: true,
        isCustom: extension_settings.expressions.custom?.includes(expression),
    };
}

/**
 * Populate the character expression list with sprites for the given character.
 * @param {string} spriteFolderName - The name of the character to populate the list for
 * @param {string[]} labels - An array of expression labels that are valid
 * @param {Expression[]} sprites - An array of sprites
 * @returns {Promise<Expression[]>} An array of valid expression labels
 */
async function drawSpritesList(spriteFolderName, labels, sprites, isCurrent = () => true) {
    /** @type {Expression[]} */
    let validExpressions = [];

    if (!Array.isArray(labels)) {
        return [];
    }

    const items = [];
    const available = new Set(sprites.map(sprite => sprite.label));
    const sorted = [...new Set([...labels, ...available])].sort((a, b) => Number(available.has(b)) - Number(available.has(a)) || a.localeCompare(b));
    for (const expression of sorted) {
        const isCustom = !DEFAULT_EXPRESSIONS.includes(expression);
        const images = sprites
            .filter(s => s.label === expression)
            .map(s => s.files)
            .flat();

        if (images.length === 0) {
            const listItem = await getListItem(expression, {
                isCustom,
                images: [getPlaceholderImage(expression, isCustom)],
            });
            items.push(listItem);
            continue;
        }

        validExpressions.push({ label: expression, files: images });

        // Render main = first file, additional = rest
        let listItem = await getListItem(expression, {
            isCustom,
            images,
        });
        items.push(listItem);
    }
    if (!isCurrent()) return validExpressions;
    hideSpriteLoadError();
    $('#no_chat_expressions').hide();
    $('#open_chat_expressions').show();
    const persona = getManagedPersona();
    const character = persona ? null : getExpressionFolderCharacter(spriteFolderName);
    const list = $('#image_list');
    const next = $('<div>').append(items);
    const focused = list[0]?.contains(document.activeElement) ? document.activeElement.closest('.expression_list_item') : null;
    if (list[0]) keepLoadedImages(list[0], next[0], { selector: '.expression_list_image' });
    list.empty().data('name', spriteFolderName).data('avatar', persona?.avatar || character?.avatar || '').append(next.contents());
    if (focused) {
        const same = list.children().toArray().filter(tile => tile.dataset.expression === focused.dataset.expression);
        (same.find(tile => tile.dataset.filename === focused.dataset.filename) ?? same[0])?.focus({ preventScroll: true });
    }
    $('#image_list_header_name').text(persona?.name || spriteFolderName);
    if (!persona) renderExpressionSets(character, spriteFolderName);
    updateExpressionProgress(validExpressions.length, sorted.length);
    filterExpressionImages();
    const person = getExpressionPeople().find(item => item.selected);
    updateExpressionLibraryControls();
    spriteWorkshop.drawn({ folder: spriteFolderName, labels: sorted, sprites: validExpressions, name: person?.name || spriteFolderName,
        kind: persona ? t`Persona` : person?.member ? t`In this card` : t`Chat character`, picture: person?.picture || '' });
    return validExpressions;
}

/**
 * Shows how many expressions in the open set have an image.
 * @param {number} ready Expressions with at least one image
 * @param {number} total Expressions in the set
 */
function updateExpressionProgress(ready, total) {
    const missing = Math.max(0, total - ready);
    const fraction = total > 0 ? Math.min(1, ready / total) : 0;
    $('#expression_progress_label').attr('data-i18n-ignore', '').text(formatInterfaceSlots(
        translate('${0} of ${1} ready', 'scoped.expressions.image_progress', { fallbackKey: '${0} of ${1} expressions have an image' }),
        i18n, ready, total,
    ));
    $('#expression_progress_bar')
        .attr({ 'aria-valuemax': total, 'aria-valuenow': ready })
        .css('--expression-progress', fraction.toFixed(4))
        .toggleClass('complete', total > 0 && missing === 0);
    const counts = { all: total, ready, missing };
    $('#expression_visibility .expression_filter_count').each(function () {
        $(this).text(String(counts[this.dataset.count] ?? ''));
    });
}

function getExpressionVisibility() {
    return String($('#expression_visibility .expression_filter_option[aria-pressed="true"]').data('value') || 'all');
}

function onExpressionVisibilityClick() {
    $('#expression_visibility .expression_filter_option').attr('aria-pressed', 'false');
    $(this).attr('aria-pressed', 'true');
    filterExpressionImages();
}

function filterExpressionImages() {
    const query = foldSearchText($('#expression_search').val() || '').trim();
    const mode = getExpressionVisibility();
    let shown = 0;
    const items = $('#image_list .expression_list_item');
    items.each(function () {
        const missing = this.dataset.expressionType === 'failure';
        const visible = foldSearchText(this.dataset.expression).includes(query) && (mode === 'all' || (mode === 'missing' ? missing : !missing));
        $(this).toggle(visible);
        if (visible) shown++;
    });
    let message = '';
    if (items.length && !shown) {
        if (query) message = t`No expressions match '${query}'.`;
        else if (mode === 'missing') message = t`Every expression has an image. Nicely done.`;
        else message = t`No images yet. Generate or upload some to fill this list.`;
    }
    $('#expression_count').text(message).toggleClass('empty', Boolean(message));
}

/**
 * Renders a list item template for the expressions list.
 * @param {string} expression Expression name
 * @param {object} args Arguments object
 * @param {ExpressionImage[]} [args.images] Array of image objects
 * @param {boolean} [args.isCustom=false] If expression is added by user
 * @returns {Promise<string>} Rendered list item template
 */
async function getListItem(expression, { images, isCustom = false } = {}) {
    const decorated = (images ?? []).map(image => ({ ...image, isMissing: image.type === 'failure', isExtra: image.type === 'additional' }));
    return renderExtensionTemplateAsync(MODULE_NAME, 'list-item', { expression, images: decorated, isCustom: isCustom ?? false });
}

/**
 * Fetches and processes the list of sprites for a given character name.
 * Retrieves sprite data from the server and organizes it into labeled groups.
 *
 * @param {string} name - The character name to fetch sprites for
 * @returns {Promise<Expression[]>} A promise that resolves to an array of grouped expression objects, each containing a label and associated image data
 */

async function getSpritesList(name) {
    console.debug('getting sprites list');

    const result = await fetch(`/api/sprites/get?name=${encodeURIComponent(name)}`);
    if (!result.ok) throw new Error(formatLocaleSlots(uiText('Sprite list failed with status ${0}'), result.status));
    /** @type {{ label: string, path: string }[]} */
    const sprites = await result.json();

    /** @type {Expression[]} */
    const grouped = sprites.reduce((acc, sprite) => {
        const imageData = getExpressionImageData(sprite);
        let existingExpression = acc.find(exp => exp.label === imageData.expression);
        if (existingExpression) {
            existingExpression.files.push(imageData);
        } else {
            acc.push({ label: imageData.expression, files: [imageData] });
        }

        return acc;
    }, []);

    // Sort the sprites for each expression alphabetically, but keep the main expression file at the front
    for (const expression of grouped) {
        expression.files.sort((a, b) => {
            if (a.title === expression.label) return -1;
            if (b.title === expression.label) return 1;
            return a.title.localeCompare(b.title);
        });

        // Mark all besides the first sprite as 'additional'
        for (let i = 1; i < expression.files.length; i++) {
            expression.files[i].type = 'additional';
        }
    }

    return grouped;
}

async function renderAdditionalExpressionSettings() {
    renderCustomExpressions();
    await renderFallbackExpressionPicker();
}

function renderCustomExpressions() {
    if (!Array.isArray(extension_settings.expressions.custom)) {
        extension_settings.expressions.custom = [];
    }

    const customExpressions = extension_settings.expressions.custom.sort((a, b) => a.localeCompare(b));
    $('#expression_custom').empty();

    for (const expression of customExpressions) {
        const option = document.createElement('option');
        option.value = expression;
        option.text = expression;
        option.setAttribute('data-i18n-ignore', '');
        $('#expression_custom').append(option);
    }

    if (customExpressions.length === 0) {
        $('#expression_custom').append($('<option value="" disabled selected></option>').text(t`[ No custom expressions ]`));
    }
}

async function renderFallbackExpressionPicker() {
    const expressions = await getExpressionsList();

    const defaultPicker = $('#expression_fallback');
    defaultPicker.empty();


    addOption(OPTION_NO_FALLBACK, t`[ No fallback ]`, !extension_settings.expressions.fallback_expression && !extension_settings.expressions.showDefault);
    addOption(OPTION_EMOJI_FALLBACK, t`[ Default emojis ]`, !!extension_settings.expressions.showDefault);

    for (const expression of expressions) {
        addOption(expression, expression, expression == extension_settings.expressions.fallback_expression).setAttribute('data-i18n-ignore', '');
    }

    /** @type {(value: string, label: string, isSelected: boolean) => HTMLOptionElement} */
    function addOption(value, label, isSelected) {
        const option = document.createElement('option');
        option.value = value;
        option.text = label;
        option.selected = isSelected;
        defaultPicker.append(option);
        return option;
    }
}

/**
 * Retrieves a unique list of cached expressions.
 * Combines the default expressions list with custom user-defined expressions.
 *
 * @returns {string[]} An array of unique expression labels
 */

function getCachedExpressions() {
    if (!Array.isArray(expressionsList)) {
        return [];
    }

    return [...expressionsList, ...(extension_settings.expressions.custom || [])].filter(onlyUnique);
}

export async function getExpressionsList({ filterAvailable = false } = {}) {
    // If there is no cached list, load and cache it
    if (!Array.isArray(expressionsList)) {
        expressionsList = await resolveExpressionsList();
    }

    const expressions = getCachedExpressions();

    // Filtering is only available for llm and webllm APIs
    if (!filterAvailable || ![EXPRESSION_API.llm, EXPRESSION_API.webllm].includes(extension_settings.expressions.api)) {
        return expressions;
    }

    // Get expressions with available sprites
    const currentLastMessage = selected_group ? getLastCharacterMessage() : null;
    const spriteFolderName = getSpriteFolderName(currentLastMessage, currentLastMessage?.name);

    return expressions.filter(label => {
        const expression = spriteCache[spriteFolderName]?.find(x => x.label === label);
        return (expression?.files.length ?? 0) > 0;
    });

    /**
     * Returns the list of expressions from the API or fallback in offline mode.
     * @returns {Promise<string[]>}
     */
    async function resolveExpressionsList() {
        // See if we can retrieve a specific expression list from the API
        try {
            // If running the local classify model (not using the LLM), we ask that one
            if (extension_settings.expressions.api == EXPRESSION_API.local) {
                const apiResult = await fetch('/api/extra/classify/labels', {
                    method: 'POST',
                    headers: getRequestHeaders({ omitContentType: true }),
                });

                if (apiResult.ok) {
                    const data = await apiResult.json();
                    expressionsList = data.labels;
                    return expressionsList;
                }
            }
        } catch (error) {
            console.log(error);
        }

        // If there was no specific list, or an error, just return the default expressions
        expressionsList = DEFAULT_EXPRESSIONS.slice();
        return expressionsList;
    }
}

/**
 * Selects a sprite from the given sprite folder for the given expression.
 *
 * If multiple sprites are allowed for the expression, it will randomly select one.
 * If the rerollIfSame option is enabled, it will only select a different sprite if the previous sprite was the same.
 * If the overrideSpriteFile option is set, it will look for the sprite with the given file name instead of randomly selecting one.
 *
 * @param {string} spriteFolderName - The name of the sprite folder
 * @param {string} expression - The expression to find the sprite for
 * @param {object} [options] - Options to select the sprite
 * @param {string} [options.prevExpressionSrc=null] - The source of the previous expression
 * @param {string} [options.overrideSpriteFile=null] - The file name of the sprite to select
 * @returns {ExpressionImage?} - The selected sprite
 */
function chooseSpriteForExpression(spriteFolderName, expression, { prevExpressionSrc = null, overrideSpriteFile = null } = {}) {
    if (!spriteCache[spriteFolderName]) return null;
    if (expression === RESET_SPRITE_LABEL) return null;

    // Search for sprites of that expression - or fallback expression sprites if enabled
    let sprite = spriteCache[spriteFolderName].find(x => x.label === expression);
    if (!(sprite?.files.length > 0) && extension_settings.expressions.fallback_expression) {
        sprite = spriteCache[spriteFolderName].find(x => x.label === extension_settings.expressions.fallback_expression);
        console.debug('Expression', expression, 'not found. Using fallback expression', extension_settings.expressions.fallback_expression);
    }
    if (!(sprite?.files.length > 0)) return null;

    let spriteFile = sprite.files[0];

    // If a specific sprite file should be set, we are looking it up here
    if (overrideSpriteFile) {
        const searched = sprite.files.find(x => x.fileName === overrideSpriteFile);
        if (searched) spriteFile = searched;
        else toastr.warning(t`Couldn't find sprite file ${overrideSpriteFile} for expression ${expression}.`, t`Sprite Not Found`);
    } else if (extension_settings.expressions.allowMultiple && sprite.files.length > 1) {
        // Else calculate next expression, if multiple are allowed
        let possibleFiles = sprite.files;
        if (extension_settings.expressions.rerollIfSame) {
            possibleFiles = possibleFiles.filter(x => !prevExpressionSrc || x.imageSrc !== prevExpressionSrc);
        }
        spriteFile = possibleFiles[Math.floor(Math.random() * possibleFiles.length)];
    }

    return spriteFile;
}

/**
 * Set the expression of a character.
 * @param {string} spriteFolderName - The name of the character (folder name - can also be a costume override)
 * @param {string} expression - The expression or sprite name to set
 * @param {Object} options - Optional parameters
 * @param {boolean} [options.force=false] - Whether to force the expression change even if Visual Novel mode is on
 * @param {string?} [options.overrideSpriteFile=null] - Set if a specific sprite file should be used. Must be sprite file name.
 * @returns {Promise<void>} A promise that resolves when the expression has been set.
 */
async function setExpression(spriteFolderName, expression, { force = false, overrideSpriteFile = null, vnMode = false, target = null, isCurrent = () => true } = {}) {
    await validateImages(spriteFolderName);
    if (!isCurrent()) return undefined;
    const emoji = DEFAULT_EXPRESSIONS.includes(expression) ? expression : DEFAULT_FALLBACK_EXPRESSION;
    const fallback = extension_settings.expressions.showDefault && expression !== RESET_SPRITE_LABEL
        ? `/img/default-expressions/${emoji}.png` : null;
    // An older reply can be classified late; save its expression without replacing the newer one on screen.
    if (target?.message && !isLatestSpeakerMessage(target, vnMode)) {
        const spriteFile = chooseSpriteForExpression(spriteFolderName, expression, { overrideSpriteFile });
        return spriteFile?.imageSrc ?? fallback;
    }
    const img = vnMode
        ? $('#visual-novel-wrapper .expression-holder').filter((_, element) => element.dataset.avatar === target?.avatar).find('img')
        : $('#expression-image');
    const prevExpressionSrc = img.attr('src');
    const spriteFile = chooseSpriteForExpression(spriteFolderName, expression, { prevExpressionSrc: prevExpressionSrc, overrideSpriteFile: overrideSpriteFile });
    const src = await setImage(img, spriteFile?.imageSrc ?? null, { isCurrent, fallback, force });
    if (src === undefined) return undefined;
    img.attr({ 'data-sprite-folder-name': spriteFolderName, 'data-expression': expression,
        'data-sprite-filename': spriteFile?.fileName ?? null, title: expression });
    img.parent().toggleClass('hidden', vnMode && !src);
    if (!vnMode) document.getElementById('expression-holder').style.display = '';
    return src;
}

/**
 * Whether the target is the newest reply from its speaker, so its expression belongs on screen.
 * @param {{message: object, avatar?: string}} target
 * @param {boolean} vnMode
 */
function isLatestSpeakerMessage(target, vnMode) {
    if (!vnMode) return getLastCharacterMessage() === target.message;
    const latest = getContext().chat.findLast(message => !message.is_user && !message.is_system
        && getMessageExpressionAvatar(message) === target.avatar);
    return !latest || latest === target.message;
}

function showExpressionImage(tile) {
    const persona = getManagedPersona();
    if (persona) {
        const filename = $(tile).attr('data-filename');
        const file = spriteCache[persona.folder]?.flatMap(expression => expression.files).find(file => file.fileName === filename);
        if (file) void selectPersonaExpression(file.imageSrc);
        return;
    }
    // The tile belongs to the set on screen, which can be a card member's set rather than the last speaker's.
    const folder = String($('#image_list').data('name') || '') || null;
    // If there is no expression image and we clicked on the placeholder, we remove the sprite by calling via the expression label
    const request = $(tile).attr('data-expression-type') === 'failure'
        ? setSpriteSlashCommand({ type: 'expression' }, String($(tile).attr('data-expression') || ''), { folder })
        : setSpriteSlashCommand({ type: 'sprite' }, String($(tile).attr('data-filename') || ''), { folder });
    request.catch(error => {
        console.error('Expressions: could not show the chosen image', error);
        toastr.error(t`That image could not be shown. Try again.`);
    });
}

async function onClickExpressionAddCustom() {
    const template = await renderExtensionTemplateAsync(MODULE_NAME, 'add-custom-expression');
    const expressionName = await Popup.show.input(t`Add expressions`, template, '', { rows: 4 });

    if (!expressionName) {
        console.debug('No custom expression name provided');
        return;
    }

    const { added, invalid } = parseExpressionLabels(expressionName, await getExpressionsList());
    if (invalid.length) {
        toastr.warning(t`Use 1 to 80 letters, numbers, dashes or underscores, starting with a letter.`, t`Add expressions`);
        return;
    }
    if (!added.length) return;

    // Add custom expression into settings
    extension_settings.expressions.custom.push(...added);
    await renderAdditionalExpressionSettings();
    saveSettingsDebounced();

    // Force refresh sprites list
    expressionsList = null;
    spriteCache = {};
    if (getManagedPersona()) await refreshManagedExpressions();
    void requestExpressionUpdate();
}

async function onClickExpressionRemoveCustom() {
    const selectedExpression = String($('#expression_custom').val());
    const noCustomExpressions = extension_settings.expressions.custom.length === 0;

    if (!selectedExpression || noCustomExpressions) {
        console.debug('No custom expression selected');
        return;
    }

    const template = await renderExtensionTemplateAsync(MODULE_NAME, 'remove-custom-expression', { expression: selectedExpression });
    const confirmation = await Popup.show.confirm(null, template);

    if (!confirmation) {
        console.debug('Custom expression removal cancelled');
        return;
    }

    // Remove custom expression from settings
    const index = extension_settings.expressions.custom.indexOf(selectedExpression);
    extension_settings.expressions.custom.splice(index, 1);
    if (selectedExpression == extension_settings.expressions.fallback_expression) {
        toastr.warning(t`'${selectedExpression}' was also the fallback expression, so the fallback is now '${DEFAULT_FALLBACK_EXPRESSION}'.`, t`Remove custom expression`);
        extension_settings.expressions.fallback_expression = DEFAULT_FALLBACK_EXPRESSION;
    }
    await renderAdditionalExpressionSettings();
    saveSettingsDebounced();

    // Force refresh sprites list
    expressionsList = null;
    spriteCache = {};
    if (getManagedPersona()) await refreshManagedExpressions();
    void requestExpressionUpdate();
}

function onExpressionApiChanged() {
    const tempApi = this.value;
    if (tempApi) {
        extension_settings.expressions.api = Number(tempApi);
        $('.expression_llm_prompt_block').toggle([EXPRESSION_API.llm, EXPRESSION_API.webllm].includes(extension_settings.expressions.api));
        $('.expression_prompt_type_block').toggle(extension_settings.expressions.api === EXPRESSION_API.llm);
        $('.expression_agent_block').toggle(extension_settings.expressions.api === EXPRESSION_API.agent);
        if (extension_settings.expressions.api === EXPRESSION_API.agent) {
            updateExpressionsAgentStatus();
        }
        expressionsList = null;
        spriteCache = {};
        if (getManagedPersona()) void refreshManagedExpressions();
        void requestExpressionUpdate();
        saveSettingsDebounced();
    }
}

async function updateExpressionsAgentStatus() {
    const statusEl = $('#expressions_agent_status_text');
    if (!statusEl.length) return;

    const { status } = await getExpressionsAgentStatus();
    if (status === 'ready') {
        statusEl.text(t`Expressions Agent is enabled and ready.`);
        statusEl.removeClass('unavailable').addClass('available');
    } else {
        const messages = {
            missing: t`Add the Expressions Agent template from the Agents library.`,
            disabled: t`Enable Agents and the Expressions Agent for this chat type.`,
            inline: t`In the Expressions Agent, set 'Where results go' to 'Companion note'.`,
            hidden: t`Unhide the Expressions Agent to allow automatic classification.`,
            manual: t`Set the Expressions Agent to run automatically.`,
        };
        statusEl.text(messages[status]);
        statusEl.removeClass('available').addClass('unavailable');
    }
}

async function onExpressionFallbackChanged() {
    /** @type {HTMLSelectElement} */
    const select = this;
    const selectedValue = select.value;

    switch (selectedValue) {
        case OPTION_NO_FALLBACK:
            extension_settings.expressions.fallback_expression = null;
            extension_settings.expressions.showDefault = false;
            break;
        case OPTION_EMOJI_FALLBACK:
            extension_settings.expressions.fallback_expression = null;
            extension_settings.expressions.showDefault = true;
            break;
        default:
            extension_settings.expressions.fallback_expression = selectedValue;
            extension_settings.expressions.showDefault = false;
            break;
    }

    const img = $('img.expression');
    const spriteFolderName = img.attr('data-sprite-folder-name');
    const expression = img.attr('data-expression');

    if (spriteFolderName && expression) {
        await sendExpressionCall(spriteFolderName, expression, { force: true });
    }

    saveSettingsDebounced();
}

/**
 * Handles the file upload process for a sprite image.
 * @param {string} url URL to upload the file to
 * @param {FormData} formData FormData object containing the file and other data to upload
 * @returns {Promise<any>} - The response data from the server
 */
async function handleFileUpload(url, formData) {
    const generation = getChatGeneration();
    const chatId = getCurrentChatId();
    const listedFolder = $('#image_list').data('name');
    const canRefresh = () => generation === getChatGeneration() && chatId === getCurrentChatId()
        && listedFolder === $('#image_list').data('name');
    try {
        const result = await fetch(url, {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: formData,
            cache: 'no-cache',
        });

        if (!result.ok) {
            const refusal = await result.json().catch(() => null);
            throw Object.assign(new Error(formatLocaleSlots(uiText('Upload failed with status ${0}'), result.status)), { reason: refusal?.error });
        }

        const data = await result.json();

        // Refresh sprites list
        const name = formData.get('name').toString();
        delete spriteCache[name];
        if (canRefresh() && listedFolder === name) {
            await fetchImagesNoCache();
            if (canRefresh()) await validateImages(name);
        }

        return data ?? {};
    } catch (error) {
        console.error('Error uploading image:', error);
        toastr.error(error.reason || t`Could not upload the image. Try again.`);
        // null tells callers the upload did not happen; {} used to look like success.
        return null;
    }
}

/**
 * Removes the file extension from a file name
 * @param {string} fileName The file name to remove the extension from
 * @returns {string} The file name without the extension
 */
function withoutExtension(fileName) {
    return fileName.replace(/\.[^/.]+$/, '');
}

function validateExpressionSpriteName(expression, spriteName) {
    return isExpressionSpriteName(expression, spriteName, extension_settings.expressions.custom || []);
}

function uploadExpressionImage(expression, clickedFileName = null) {
    const name = $('#image_list').data('name');

    const handleExpressionUploadChange = async (e) => {
        const file = e.target.files[0];

        if (!file || !file.name) {
            console.debug('No valid file selected');
            return;
        }

        const existingFiles = spriteCache[name]?.find(x => x.label === expression)?.files || [];

        let spriteName = expression;

        if (extension_settings.expressions.allowMultiple) {
            const matchesExisting = existingFiles.some(x => x.fileName === file.name);
            const fileNameWithoutExtension = withoutExtension(file.name);
            const validFileName = validateExpressionSpriteName(expression, fileNameWithoutExtension);

            if (!clickedFileName && validFileName) {
                // If there is no expression yet and it's a valid expression, we just take it
                spriteName = fileNameWithoutExtension;
            } else if (clickedFileName === file.name) {
                // If the filename matches the one that was clicked, we just take it and replace it
                spriteName = fileNameWithoutExtension;
            } else if (!matchesExisting && validFileName) {
                // If it's a valid filename and there's no existing file with the same name, we just take it
                spriteName = fileNameWithoutExtension;
            } else {
                /** @type {import('../../popup.js').CustomPopupButton[]} */
                const customButtons = [];
                if (clickedFileName) {
                    customButtons.push({
                        text: t`Replace Existing`,
                        result: POPUP_RESULT.NEGATIVE,
                        action: () => {
                            console.debug('Replacing existing sprite');
                            spriteName = withoutExtension(clickedFileName);
                        },
                    });
                }

                spriteName = null;
                const suggestedSpriteName = generateUniqueSpriteName(expression, name);

                const message = await renderExtensionTemplateAsync(MODULE_NAME, 'templates/upload-expression', { expression, clickedFileName });

                const input = await Popup.show.input(t`Upload Expression Sprite`, message,
                    suggestedSpriteName, { customButtons: customButtons });

                if (input) {
                    if (!validateExpressionSpriteName(expression, input)) {
                        toastr.warning(t`The name you entered does not follow the naming schema for the selected expression '${expression}'.`, t`Invalid Expression Sprite Name`);
                        e.target.form.reset();
                        return;
                    }
                    spriteName = input;
                }
            }
        } else {
            spriteName = withoutExtension(expression);
        }

        if (!spriteName) {
            toastr.warning(t`Cancelled uploading sprite.`, t`Upload Cancelled`);
            // Reset the input
            e.target.form.reset();
            return;
        }

        const formData = new FormData();
        formData.append('name', name);
        formData.append('label', expression);
        formData.append('avatar', file);
        formData.append('spriteName', spriteName);

        await handleFileUpload('/api/sprites/upload', formData);

        // Reset the input
        e.target.form.reset();
    };

    $('#expression_upload')
        .off('change')
        .on('change', handleExpressionUploadChange)
        .trigger('click');
}

async function onClickExpressionOverrideButton() {
    const context = getContext();
    const currentLastMessage = getLastCharacterMessage();
    const target = captureExpressionTarget(currentLastMessage);
    rememberExpressionMessage(currentLastMessage);
    const avatarFileName = getFolderNameByMessage(currentLastMessage);

    // If the avatar name couldn't be found, abort.
    if (!avatarFileName) {
        console.debug(`Could not find filename for character with name ${currentLastMessage.name} and ID ${context.characterId}`);
        toastr.warning(t`There is no character here to use that folder. Open a chat with a character, then try again.`, t`Image folder`);
        return;
    }

    const overridePath = String($('#expression_override').val());
    const existingOverrideIndex = extension_settings.expressionOverrides.findIndex((e) =>
        e.name == avatarFileName,
    );

    // If the path is empty, delete the entry from overrides
    if (overridePath === undefined || overridePath.length === 0) {
        if (existingOverrideIndex === -1) {
            return;
        }

        extension_settings.expressionOverrides.splice(existingOverrideIndex, 1);
        console.debug(`Removed existing override for ${avatarFileName}`);
    } else {
        // Properly override objects and clear the sprite cache of the previously set names
        const existingOverride = extension_settings.expressionOverrides[existingOverrideIndex];
        if (existingOverride) {
            Object.assign(existingOverride, { path: overridePath });
            delete spriteCache[existingOverride.name];
        } else {
            const characterOverride = { name: avatarFileName, path: overridePath };
            delete spriteCache[getSpriteFolderName(currentLastMessage, currentLastMessage.name)];
            extension_settings.expressionOverrides.push(characterOverride);
        }

        console.debug(`Added/edited expression override for character with filename ${avatarFileName} to folder ${overridePath}`);
    }

    saveSettingsDebounced();

    // Refresh sprites list. Assume the override path has been properly handled.
    try {
        inApiCall = true;
        $('#visual-novel-wrapper').empty();
        const name = overridePath.length === 0 ? getSpriteFolderName(currentLastMessage, currentLastMessage.name) : overridePath;
        await validateImages(name, true);
        const expression = await getExpressionLabel(currentLastMessage.mes, extension_settings.expressions.api, { target });
        await sendExpressionCall(name, expression, { force: true, target });
        forceUpdateVisualNovelMode();
    } catch (error) {
        console.warn(`Setting expression override for ${avatarFileName} failed:`, error);
        toastr.error(t`The folder was saved, but its picture could not be shown. Check the folder name, then press Use folder again.`, t`Image folder`);
    } finally {
        inApiCall = false;
    }
}

async function onClickExpressionOverrideRemoveAllButton() {
    // Remove all the overrided entries from sprite cache
    for (const element of extension_settings.expressionOverrides) {
        delete spriteCache[element.name];
    }

    extension_settings.expressionOverrides = [];
    saveSettingsDebounced();

    console.debug('All expression image overrides have been cleared.');

    // Refresh sprites list to use the default name if applicable
    try {
        $('#visual-novel-wrapper').empty();
        const currentLastMessage = getLastCharacterMessage();
        const target = captureExpressionTarget(currentLastMessage);
        rememberExpressionMessage(currentLastMessage);
        const name = getSpriteFolderName(currentLastMessage, currentLastMessage.name);
        await validateImages(name, true);
        const expression = await getExpressionLabel(currentLastMessage.mes, extension_settings.expressions.api, { target });
        await sendExpressionCall(name, expression, { force: true, target });
        forceUpdateVisualNovelMode();

        console.debug(extension_settings.expressionOverrides);
    } catch (error) {
        console.warn('The current expression could not be set:', error);
        toastr.error(t`The folders were reset, but the picture could not be refreshed. Open the chat again to refresh it.`, t`Image folder`);
    }
}

async function onClickExpressionUploadPackButton() {
    const name = $('#image_list').data('name');

    const handleFileUploadChange = async (e) => {
        const file = e.target.files[0];

        if (!file) {
            return;
        }

        const formData = new FormData();
        formData.append('name', name);
        formData.append('avatar', file);

        const uploadToast = toastr.info(t`Please wait...`, t`Upload is processing`, { timeOut: 0, extendedTimeOut: 0 });
        try {
            const result = await handleFileUpload('/api/sprites/upload-zip', formData);
            const count = result?.count;

            // Only show success message if at least one image was uploaded
            if (count) {
                toastr.success(t`Uploaded ${count} image(s) for ${name}`);
            } else if (result) {
                toastr.warning(t`That ZIP has no pictures that can be used. Name each picture after its expression, such as joy.png, then upload the ZIP again.`, t`Upload ZIP`);
            }
        } finally {
            toastr.clear(uploadToast);
            e.target.form.reset();
        }
    };

    $('#expression_upload_pack')
        .off('change')
        .on('change', handleFileUploadChange)
        .trigger('click');
}

async function confirmDeleteExpression(expression, fileName) {
    const name = $('#image_list').data('name');
    const confirmation = await Popup.show.confirm(t`Delete Expression`, $('<div>')
        .append($('<p>').text(t`Are you sure you want to delete this expression? Once deleted, it's gone forever!`))
        .append($('<code>').text(fileName)));
    if (confirmation) await deleteExpressionFaces(name, [{ label: expression, fileName }]);
}

async function deleteExpressionFaces(name, faces) {
    let failed = 0;
    let reason = '';
    for (const { label, fileName } of faces) {
        try {
            await deleteExpressionSpriteFile(name, label, withoutExtension(fileName));
        } catch (error) {
            console.error('[Expressions] Could not delete a picture:', error);
            failed++;
            reason ||= error.reason;
        }
    }
    if (failed) toastr.error(faces.length === 1 ? reason || t`Could not delete the image. Try again in a moment.` : t`${failed} pictures could not be deleted. Try again in a moment.`);
    await refreshSpriteFolder(name);
}

function setExpressionOverrideHtml(forceClear = false) {
    const currentLastMessage = getLastCharacterMessage();
    const avatarFileName = getFolderNameByMessage(currentLastMessage);
    if (!avatarFileName) {
        return;
    }

    const expressionOverride = extension_settings.expressionOverrides.find((e) =>
        e.name == avatarFileName,
    );

    if (expressionOverride && expressionOverride.path) {
        $('#expression_override').val(expressionOverride.path);
    } else if (expressionOverride) {
        extension_settings.expressionOverrides.splice(extension_settings.expressionOverrides.indexOf(expressionOverride), 1);
        saveSettingsDebounced();
    }

    if (forceClear && !expressionOverride) {
        $('#expression_override').val('');
    }
}

async function fetchImagesNoCache() {
    const promises = [];
    $('#image_list img').each(function () {
        const src = $(this).attr('src');

        if (!src) {
            return;
        }

        const promise = fetch(src, {
            method: 'GET',
            cache: 'no-cache',
            headers: {
                'Cache-Control': 'no-cache',
                'Pragma': 'no-cache',
                'Expires': '0',
            },
        });
        promises.push(promise);
    });

    return await Promise.allSettled(promises);
}

function migrateSettings() {
    if (Number(extension_settings.expressions.api) === 1) {
        extension_settings.expressions.api = EXPRESSION_API.none;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.api === undefined) {
        extension_settings.expressions.api = EXPRESSION_API.none;
        saveSettingsDebounced();
    }

    if (Object.keys(extension_settings.expressions).includes('local')) {
        if (extension_settings.expressions.local) {
            extension_settings.expressions.api = EXPRESSION_API.local;
        }

        delete extension_settings.expressions.local;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.llmPrompt === undefined) {
        extension_settings.expressions.llmPrompt = DEFAULT_LLM_PROMPT;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.allowMultiple === undefined) {
        extension_settings.expressions.allowMultiple = true;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.showDefault && extension_settings.expressions.fallback_expression) {
        extension_settings.expressions.showDefault = false;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.promptType === undefined) {
        extension_settings.expressions.promptType = PROMPT_TYPE.raw;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.agentAutoGenerateSprites === undefined) {
        extension_settings.expressions.agentAutoGenerateSprites = false;
        saveSettingsDebounced();
    }

    if (extension_settings.expressions.agentUseQigLlmProfile === undefined) {
        extension_settings.expressions.agentUseQigLlmProfile = false;
        saveSettingsDebounced();
    }

    if (!Object.values(EXPRESSION_SPRITE_FRAMING).includes(extension_settings.expressions.agentSpriteFraming)) {
        extension_settings.expressions.agentSpriteFraming = DEFAULT_EXPRESSION_SPRITE_FRAMING;
        saveSettingsDebounced();
    }

    if (!Object.values(EXPRESSION_SPRITE_GENERATION_MODE).includes(extension_settings.expressions.agentSpriteGenerationMode)) {
        extension_settings.expressions.agentSpriteGenerationMode = DEFAULT_EXPRESSION_SPRITE_GENERATION_MODE;
        saveSettingsDebounced();
    }

    if (typeof extension_settings.expressions.agentSpriteRemoveBackground !== 'boolean') {
        extension_settings.expressions.agentSpriteRemoveBackground = DEFAULT_EXPRESSION_SPRITE_REMOVE_BACKGROUND;
        saveSettingsDebounced();
    }

    if (!['green', 'magenta', 'white'].includes(extension_settings.expressions.agentSpriteBackground)) {
        extension_settings.expressions.agentSpriteBackground = 'green';
        saveSettingsDebounced();
    }
    const previousDefaultSpritePrompt = TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT.replace(
        'true transparent background.\nIf true alpha transparency is unavailable, use flat pure white only. Never draw a checkerboard or transparency grid.',
        'transparent background.',
    );
    const previousPlainBackgroundDefaultSpritePrompt = previousDefaultSpritePrompt.replace('transparent background.', 'plain white or transparent background.');
    // An empty prompt means 'the standard text for the chosen pose', so later wording changes need no migration.
    const standardSpritePrompts = [undefined, LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT, TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT,
        previousDefaultSpritePrompt, previousPlainBackgroundDefaultSpritePrompt,
        STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT, LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT];
    if (standardSpritePrompts.includes(extension_settings.expressions.agentSpritePrompt)) {
        extension_settings.expressions.agentSpritePrompt = '';
        saveSettingsDebounced();
    }
    if (!['lively', 'steady'].includes(extension_settings.expressions.spritePoseVariety)) {
        extension_settings.expressions.spritePoseVariety = String(extension_settings.expressions.agentSpritePrompt).trim() ? 'steady' : 'lively';
        saveSettingsDebounced();
    }
    if (!extension_settings.expressions.spriteCues || typeof extension_settings.expressions.spriteCues !== 'object') extension_settings.expressions.spriteCues = {};
    extension_settings.expressions.spriteGlobalCues ??= '';
    extension_settings.expressions.spriteBatchScope ??= 'core';
}

// Moving UI restores the holder while it is hidden. Once a sprite is visible,
// keep its handles clear of the docked rail and composer without editing the
// saved layout. The same image serves tile selection and history restoration.
function bindExpressionMovement() {
    const holder = document.getElementById('expression-holder');
    const image = document.getElementById('expression-image');
    const chat = document.getElementById('sheld');
    const composer = document.getElementById('form_sheld');
    let editing = false;
    let frame = 0;

    function place() {
        frame = 0;
        if (editing) return;
        const eligible = canUseMovingUI() && this_chid !== undefined && !selected_group
            && document.body.matches('.neconyan[data-neconyan-chat-mode="roleplay"]:not(.waifuMode, .ripplestyle, .neconyan-home-visible, .sbterm, .neco-own-surface)');
        const ready = eligible && !!image.getAttribute('src') && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
        holder.classList.toggle('expression-empty', canUseMovingUI() && !power_user.waifuMode && !image.getAttribute('src'));
        holder.classList.toggle('expression-movable', ready);
        if (!ready || !image.getClientRects().length || getComputedStyle(image).visibility !== 'visible') {
            holder.style.removeProperty('--expression-shift');
            holder.style.removeProperty('--expression-available-height');
            return;
        }

        // Offsets ignore our translation, so expanding and collapsing the
        // sidebar always starts from the user's original coordinates.
        const area = chat.getBoundingClientRect();
        const form = composer.getBoundingClientRect();
        const x = holder.offsetLeft;
        const width = holder.offsetWidth;
        const grip = document.getElementById('expression-holderheader');
        const left = Math.min(x + grip.offsetLeft < area.left ? area.left : x, area.right - width);
        const bottom = left + width > form.left && left < form.right ? form.top : area.bottom;
        // Cap the displayed height only. A tall saved sprite regains its
        // original dimensions when the composer no longer constrains it.
        const available = `${bottom - area.top}px`;
        if (holder.style.getPropertyValue('--expression-available-height') !== available) {
            holder.style.setProperty('--expression-available-height', available);
        }
        const y = holder.offsetTop;
        const top = Math.max(area.top, Math.min(y, bottom - holder.offsetHeight));
        const shift = `${left - x}px ${top - y}px`;
        if (holder.style.getPropertyValue('--expression-shift') !== shift) holder.style.setProperty('--expression-shift', shift);
    }

    function schedule() {
        if (!frame && !editing) frame = requestAnimationFrame(place);
    }

    // Firefox needs the holder itself to accept the press for native resize.
    // The transparent corner starts hit testing without blocking chat clicks
    // elsewhere in the image.
    holder.addEventListener('pointermove', event => {
        if (!holder.classList.contains('expression-movable')) return;
        const corner = event.target === holder && event.offsetX > holder.clientWidth - 16 && event.offsetY > holder.clientHeight - 16;
        holder.classList.toggle('expression-resizing-corner', corner);
    });
    holder.addEventListener('pointerleave', () => holder.classList.remove('expression-resizing-corner'));

    // The shared drag helper reads actual screen coordinates. Give native
    // resize and drag an unshifted starting box, restoring it on a plain click.
    holder.addEventListener('mousedown', event => {
        if (!holder.classList.contains('expression-movable')) return;
        const before = holder.getBoundingClientRect();
        if (event.target !== document.getElementById('expression-holderheader')
            && (event.clientX <= before.right - 16 || event.clientY <= before.bottom - 16)) return;
        editing = true;
        const previous = holder.style.cssText;
        holder.style.removeProperty('--expression-shift');
        holder.style.setProperty('left', `${before.left}px`, 'important');
        holder.style.setProperty('top', `${before.top}px`, 'important');
        document.addEventListener('mouseup', () => {
            editing = false;
            const after = holder.getBoundingClientRect();
            if (before.x === after.x && before.y === after.y && before.width === after.width && before.height === after.height) {
                holder.style.cssText = previous;
            }
            schedule();
        }, { once: true });
    }, true);

    const layout = new ResizeObserver(schedule);
    for (const element of [holder, chat, composer]) layout.observe(element);
    const changes = new MutationObserver(schedule);
    changes.observe(document.body, { attributeFilter: ['class', 'data-neconyan-chat-mode'] });
    changes.observe(image, { attributeFilter: ['src', 'class'] });
    changes.observe(holder, { attributeFilter: ['style'] });
    image.addEventListener('load', schedule);
    image.addEventListener('error', schedule);
    window.addEventListener('resize', schedule);
}

export async function init() {
    function addExpressionImage() {
        const html = `
        <div id="expression-wrapper">
            <div id="expression-holder" class="expression-holder" style="display:none;">
                <div id="expression-holderheader" class="fa-solid fa-grip drag-grabber"></div>
                <img id="expression-image" class="expression">
            </div>
        </div>`;
        $('body').append(html);
        loadMovingUIState();
    }
    function addVisualNovelMode() {
        const html = `
        <div id="visual-novel-wrapper">
        </div>`;
        const element = $(html);
        element.hide();
        $('body').append(element);
    }
    async function addSettings() {
        const template = await renderExtensionTemplateAsync(MODULE_NAME, 'settings');
        $('#expressions_container').append(template);
        $('#expression_owner').on('change', onExpressionOwnerChange);
        $('#expression_persona_clear').on('click', () => selectPersonaExpression(null));
        $('#expression_add_many').on('click', onClickExpressionAddCustom);
        $('#expression_search').on('input', filterExpressionImages);
        $('#expression_visibility').on('click', '.expression_filter_option', onExpressionVisibilityClick);
        bindExpressionSets({ getCharacter: getManagedExpressionCharacter, refresh: async () => {
            const character = getManagedExpressionCharacter();
            const last = getLastCharacterMessage();
            const message = getExpressionCharacter(last)?.avatar === character?.avatar ? last
                : { name: character?.name, original_avatar: character?.avatar };
            const folder = getSpriteFolderName(message, character?.name);
            delete spriteCache[folder];
            await validateImages(folder, true);
        } });
        $('#expression_override_button').on('click', onClickExpressionOverrideButton);
        $('#expression_upload_pack_button').on('click', onClickExpressionUploadPackButton);
        $('#expressions_export_sprites').on('click', onClickExportSprites);
        $('#expressions_upload_sprite_sheet').on('click', onClickUploadSpriteSheet);
        $('#expressions_redo_sprite_cleanup').on('click', onClickRedoSpriteCleanup);
        $('#expressions_remove_all_sprites').on('click', onClickRemoveAllSprites);
        setExpressionGenerationBusy(inSpriteGeneration);
        $('#expressions_mobile_portraits').on('input', function () {
            extension_settings.expressions.mobilePortraits = this.checked;
            updateMobileExpressionDisplay();
            saveSettingsDebounced();
        });
        $('#expression_phone_size').on('input', function () {
            savePhoneSprite({ size: Number(this.value) });
        });
        $('#expression_phone_side').on('click', '[data-value]', function () {
            savePhoneSprite({ side: this.dataset.value });
        });
        window.matchMedia(PHONE_VIEWPORT).addEventListener('change', updateMobileExpressionDisplay);
        let phoneOwnSurface = document.body.classList.contains('neco-own-surface');
        new MutationObserver(() => {
            const current = document.body.classList.contains('neco-own-surface');
            if (current === phoneOwnSurface) return;
            phoneOwnSurface = current;
            updateMobileExpressionDisplay();
        }).observe(document.body, { attributeFilter: ['class'] });
        updateMobileExpressionDisplay();
        $('#expression_translate').prop('checked', extension_settings.expressions.translate).on('input', function () {
            extension_settings.expressions.translate = !!$(this).prop('checked');
            saveSettingsDebounced();
        });
        $('#expressions_allow_multiple').prop('checked', extension_settings.expressions.allowMultiple).on('input', function () {
            extension_settings.expressions.allowMultiple = !!$(this).prop('checked');
            saveSettingsDebounced();
        });
        $('#expressions_reroll_if_same').prop('checked', extension_settings.expressions.rerollIfSame).on('input', function () {
            extension_settings.expressions.rerollIfSame = !!$(this).prop('checked');
            saveSettingsDebounced();
        });
        $('#expressions_filter_available').prop('checked', extension_settings.expressions.filterAvailable).on('input', function () {
            extension_settings.expressions.filterAvailable = !!$(this).prop('checked');
            saveSettingsDebounced();
        });
        $('#expression_override_cleanup_button').on('click', onClickExpressionOverrideRemoveAllButton);
        $(document).on('dragstart', '.expression', (e) => {
            e.preventDefault();
            return false;
        });
        $(window).on('resize', () => updateVisualNovelModeDebounced());
        $('#open_chat_expressions').hide();

        await renderAdditionalExpressionSettings();
        $('#expression_api').val(extension_settings.expressions.api ?? EXPRESSION_API.none);
        $('.expression_llm_prompt_block').toggle([EXPRESSION_API.llm, EXPRESSION_API.webllm].includes(extension_settings.expressions.api));
        $('.expression_agent_block').toggle(extension_settings.expressions.api === EXPRESSION_API.agent);
        $('#expressions_agent_auto_generate_sprites')
            .prop('checked', extension_settings.expressions.agentAutoGenerateSprites)
            .on('input', function () {
                extension_settings.expressions.agentAutoGenerateSprites = !!$(this).prop('checked');
                if (extension_settings.expressions.agentAutoGenerateSprites && extension_settings.expressions.api !== EXPRESSION_API.agent) {
                    $('#expression_api').val(EXPRESSION_API.agent).trigger('change');
                    toastr.info(t`Classifier API switched to In-Chat Agent for expression auto-generation.`, t`Expressions Agent`);
                    return;
                }
                saveSettingsDebounced();
            });
        $('#expressions_agent_use_qig_llm_profile')
            .prop('checked', extension_settings.expressions.agentUseQigLlmProfile)
            .on('input', function () {
                extension_settings.expressions.agentUseQigLlmProfile = !!$(this).prop('checked');
                saveSettingsDebounced();
            });
        $('#expressions_agent_sprite_generation_mode')
            .val(getExpressionSpriteGenerationMode())
            .on('change', function () {
                const mode = String($(this).val() || '');
                extension_settings.expressions.agentSpriteGenerationMode = Object.values(EXPRESSION_SPRITE_GENERATION_MODE).includes(mode)
                    ? mode
                    : DEFAULT_EXPRESSION_SPRITE_GENERATION_MODE;
                saveSettingsDebounced();
            });
        $('#expressions_agent_sprite_framing')
            .val(extension_settings.expressions.agentSpriteFraming)
            .on('change', function () {
                const framing = String($(this).val() || '');
                extension_settings.expressions.agentSpriteFraming = Object.values(EXPRESSION_SPRITE_FRAMING).includes(framing)
                    ? framing
                    : DEFAULT_EXPRESSION_SPRITE_FRAMING;
                saveSettingsDebounced();
            });
        $('#expressions_agent_sprite_background').val(extension_settings.expressions.agentSpriteBackground).on('change', function () {
            extension_settings.expressions.agentSpriteBackground = getExpressionSpriteBackground(this.value);
            saveSettingsDebounced();
        });
        const modelControls = $('#expressions_agent_sprite_matting, #expressions_agent_sprite_upscale');
        $('#expressions_agent_sprite_matting').prop('checked', !!extension_settings.expressions.agentSpriteMatting);
        $('#expressions_agent_sprite_upscale').val([2, 4].includes(Number(extension_settings.expressions.agentSpriteUpscale)) ? String(extension_settings.expressions.agentSpriteUpscale) : '0');
        modelControls.on('change', async function () {
            const matting = this.id === 'expressions_agent_sprite_matting';
            const key = matting ? 'agentSpriteMatting' : 'agentSpriteUpscale';
            const value = matting ? this.checked : Number(this.value);
            const previous = extension_settings.expressions[key] || (matting ? false : 0);
            const status = $('#expressions_model_status');
            modelControls.prop('disabled', true);
            try {
                if (value) {
                    status.text(t`Preparing the optional model. The first download can take a few minutes...`);
                    const response = await fetch('/api/sprites/models/install', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ kind: matting ? 'matting' : 'upscale' }) });
                    if (!response.ok) {
                        const error = await response.json().catch(() => ({}));
                        throw new Error(error.error || t`Could not prepare the sprite model. Please try again.`);
                    }
                }
                extension_settings.expressions[key] = value;
                saveSettingsDebounced();
                status.text(value ? t`Model ready. It will run on generated images and when you use 'Redo cleanup'.` : '');
            } catch (error) {
                if (matting) this.checked = previous;
                else this.value = String(previous);
                status.text(shownError(error));
            } finally { modelControls.prop('disabled', inSpriteGeneration); }
        });
        $('#expressions_agent_sprite_remove_background')
            .prop('checked', !!extension_settings.expressions.agentSpriteRemoveBackground)
            .on('input', function () {
                extension_settings.expressions.agentSpriteRemoveBackground = !!$(this).prop('checked');
                saveSettingsDebounced();
            });
        $('#expressions_agent_sprite_prompt')
            .val(extension_settings.expressions.agentSpritePrompt || getStandardExpressionSpritePrompt(extension_settings.expressions.spritePoseVariety))
            .on('input', function () {
                const prompt = String($(this).val());
                const standard = getStandardExpressionSpritePrompt(extension_settings.expressions.spritePoseVariety);
                extension_settings.expressions.agentSpritePrompt = prompt === standard ? '' : prompt;
                saveSettingsDebounced();
            });
        $('#expressions_agent_sprite_prompt_restore').on('click', function () {
            extension_settings.expressions.agentSpritePrompt = '';
            $('#expressions_agent_sprite_prompt').val(getStandardExpressionSpritePrompt(extension_settings.expressions.spritePoseVariety)).trigger('input');
        });
        spriteWorkshop.bind();
        $('#expression_load_retry').on('click', () => validateImages(String($('#expression_load_error').data('folder')), true));
        $('#expression_library_to').on('click', () => openExpressionLibrary('to-library'));
        $('#expression_library_from').on('click', () => openExpressionLibrary('from-library'));
        document.addEventListener('neconyan:expressions-library-copied', onExpressionsCopiedFromLibrary);
        updateExpressionsAgentStatus();
        $('#expression_llm_prompt').val(extension_settings.expressions.llmPrompt ?? '');
        $('#expression_llm_prompt').on('input', function () {
            extension_settings.expressions.llmPrompt = String($(this).val());
            saveSettingsDebounced();
        });
        $('#expression_llm_prompt_restore').on('click', function () {
            $('#expression_llm_prompt').val(DEFAULT_LLM_PROMPT);
            extension_settings.expressions.llmPrompt = DEFAULT_LLM_PROMPT;
            saveSettingsDebounced();
        });
        $('#expression_prompt_raw').on('input', function () {
            extension_settings.expressions.promptType = PROMPT_TYPE.raw;
            saveSettingsDebounced();
        });
        $('#expression_prompt_full').on('input', function () {
            extension_settings.expressions.promptType = PROMPT_TYPE.full;
            saveSettingsDebounced();
        });
        $(`input[name="expression_prompt_type"][value="${extension_settings.expressions.promptType}"]`).prop('checked', true);
        $('.expression_prompt_type_block').toggle(extension_settings.expressions.api === EXPRESSION_API.llm);

        $('#expression_custom_add').on('click', onClickExpressionAddCustom);
        $('#expression_custom_remove').on('click', onClickExpressionRemoveCustom);
        $('#expression_fallback').on('change', onExpressionFallbackChanged);
        $('#expression_api').on('change', onExpressionApiChanged);
    }

    addExpressionImage();
    addVisualNovelMode();
    migrateSettings();
    await addSettings();
    await refreshExpressionOwners();
    seedExpressionHistory();
    eventSource.on('in_chat_agent_companion_results_updated', event => onAgentExpressionUpdated(event, requestExpressionUpdate));
    // The timer is a fallback for a missed event or a classifier that is still
    // pending, not a reason to rescan an idle chat every two seconds.
    setInterval(() => {
        if (!hasPendingExpressionWork()) return;
        void requestExpressionUpdate();
    }, UPDATE_INTERVAL);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void requestExpressionUpdate();
    });
    for (const eventType of [event_types.MESSAGE_RECEIVED, event_types.CHARACTER_MESSAGE_RENDERED, event_types.MESSAGE_UPDATED]) {
        eventSource.on(eventType, refreshExpressionsDebounced);
    }
    eventSource.on(event_types.GENERATION_ENDED, refreshExpressionsDebounced);
    void requestExpressionUpdate();
    dragElement($('#expression-holder'));
    bindExpressionMovement();
    eventSource.on(event_types.CHAT_CHANGED, (_chatId, change) => {
        // A saved reply refreshes the open chat. Its sprites stay on screen until the restore below picks them.
        const sameChat = change?.sameChat === true;
        // A saved reply arrives as part of that refresh and still needs its expression.
        const newest = sameChat ? getLastCharacterMessage() : null;
        seedExpressionHistory({ except: newest && !getSavedMessageExpression(newest) ? newest : null });
        if (!sameChat) {
            // character changed
            removeExpression();
            spriteCache = {};
            failedSpriteFolders.clear();
            updateMobileExpressionDisplay();
        }
        if (getManagedPersona()) void refreshManagedExpressions();
        lastExpression = {};
        cleanupExpressionAgentSpinner();

        //clear expression
        let imgElement = document.getElementById('expression-image');
        if (!sameChat && imgElement && imgElement instanceof HTMLImageElement) {
            imgElement.src = '';
        }

        setExpressionOverrideHtml(true); // force-clear, as the character might not have an override defined

        if (!sameChat && isVisualNovelMode()) {
            $('#visual-novel-wrapper').empty();
            updateVisualNovelModeDebounced();
        }

        void requestExpressionUpdate({ newChat: true });
        // The saved reply has no expression yet; the sprite stays until one is picked, as it does in the browser.
        void restoreExpressionHistory({ keepShown: sameChat });
    });
    eventSource.on(event_types.MESSAGE_SWIPED, messageId => {
        const message = getContext().chat[messageId];
        if (message?.swipes?.[message.swipe_id] === message.mes && message.mes !== '...') {
            rememberExpressionMessage(message);
            void restoreExpressionHistory();
        }
    });
    eventSource.on(event_types.MESSAGE_DELETED, () => void restoreExpressionHistory());
    document.addEventListener('sb:chat-style-updated', () => void restoreExpressionHistory());
    eventSource.on(event_types.USER_MESSAGE_RENDERED, applyPersonaExpression);
    eventSource.on(event_types.PERSONA_CHANGED, refreshExpressionOwners);
    eventSource.on(event_types.PERSONA_UPDATED, refreshExpressionOwners);
    eventSource.on(event_types.PERSONA_CREATED, refreshExpressionOwners);
    eventSource.on(event_types.MOVABLE_PANELS_RESET, updateVisualNovelModeDebounced);
    eventSource.on(event_types.GROUP_UPDATED, updateVisualNovelModeDebounced);
    document.addEventListener('neconyan:group-scene-changed', () => updateVisualNovelModeDebounced());
    // Refresh the agent status when settings change (e.g. the user enables the
    // Expressions Agent template in In-Chat Agents after this panel was opened).
    eventSource.on(event_types.SETTINGS_UPDATED, () => {
        if (extension_settings.expressions.api === EXPRESSION_API.agent) {
            updateExpressionsAgentStatus();
        }
        // A settings save can switch the visual-novel view, the classifier or
        // the default sprites, all of which the old poll used to pick up.
        refreshExpressionsDebounced();
    });

    const localEnumProviders = {
        expressions: () => {
            const currentLastMessage = selected_group ? getLastCharacterMessage() : null;
            const spriteFolderName = getSpriteFolderName(currentLastMessage, currentLastMessage?.name);
            const expressions = getCachedExpressions();
            return expressions.map(expression => {
                const spriteCount = spriteCache[spriteFolderName]?.find(x => x.label === expression)?.files.length ?? 0;
                const isCustom = extension_settings.expressions.custom?.includes(expression);
                const subtitle = spriteCount == 0 ? '❌ No sprites available for this expression' :
                    spriteCount > 1 ? formatInterfaceCount('expression_sprites', spriteCount, i18n) : null;
                return new SlashCommandEnumValue(expression,
                    subtitle,
                    isCustom ? enumTypes.name : enumTypes.enum,
                    isCustom ? 'C' : 'D');
            });
        },
        sprites: () => {
            const currentLastMessage = selected_group ? getLastCharacterMessage() : null;
            const spriteFolderName = getSpriteFolderName(currentLastMessage, currentLastMessage?.name);
            const sprites = spriteCache[spriteFolderName]?.map(x => x.files)?.flat() ?? [];
            return sprites.map(x => {
                return new SlashCommandEnumValue(x.title,
                    x.title !== x.expression ? x.expression : null,
                    x.isCustom ? enumTypes.name : enumTypes.enum,
                    x.isCustom ? 'C' : 'D');
            });
        },
    };

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-set',
        aliases: ['sprite', 'emote'],
        callback: setSpriteSlashCommand,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'type',
                description: 'Whether to set an expression or a specific sprite.',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
                defaultValue: 'expression',
                enumList: ['expression', 'sprite'],
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'expression label to set',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: (executor, _) => {
                    // Check if command is used to set a sprite, then use those enums
                    const type = executor.namedArgumentList.find(it => it.name == 'type')?.value || 'expression';
                    if (type == 'sprite') return localEnumProviders.sprites();
                    else return [
                        ...localEnumProviders.expressions(),
                        new SlashCommandEnumValue(RESET_SPRITE_LABEL, 'Resets the expression (to either default or no sprite)', enumTypes.enum, '❌'),
                    ];
                },
            }),
        ],
        helpString: 'Force sets the expression for the current character.',
        returns: 'The currently set expression label after setting it.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-fallback',
        callback: setFallBackExpressionSlashCommand,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'expression label to set',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
                enumProvider: () => [
                    new SlashCommandEnumValue('#none', 'Sets the fallback expression to no image'),
                    new SlashCommandEnumValue('#emoji', 'Sets the fallback expression to emojis'),
                    ...localEnumProviders.expressions(),
                ],
            }),
        ],
        helpString: `
            <div>
                Gets the currently selected expression fallback for all characters.<br />
                If a valid expression label is sent, it will be set as the new fallback.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/expression-fallback | /echo</code></pre>
                        <small>Returns the currently selected fallback.</small>
                    </li>
                    <li>
                        <pre><code>/expression-fallback admiration</code></pre>
                        <small>Sets a new expression as fallback.</small>
                    </li>
                </ul>
            </div>
        `,
        returns: 'The currently set expression label after setting it.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-folder-override',
        aliases: ['spriteoverride', 'costume'],
        callback: setSpriteFolderCommand,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'name',
                description: 'Character name to set a subfolder for. If not provided, the character who last sent a message will be used.',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.characters('character'),
                isRequired: false,
                acceptsMultiple: false,
            }),
        ],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'optional folder', [ARGUMENT_TYPE.STRING], false,
            ),
        ],
        helpString: `
            <div>
                Sets an override sprite folder for the current character.<br />
                In groups, this will apply to the character who last sent a message.
            </div>
            <div>
                If the name starts with a slash or a backslash, selects a sub-folder in the character-named folder. Empty value to reset to default.
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-last',
        aliases: ['lastsprite'],
        /** @type {(args: object, name: string) => Promise<string>} */
        callback: async (_, name) => {
            if (typeof name !== 'string') throw new Error('name must be a string');
            if (!name) {
                if (selected_group) {
                    toastr.error(t`In group chats, you must specify a character name.`, t`No character name specified`);
                    return '';
                }
                name = characters[this_chid]?.avatar;
            }

            const char = findChar({ name: name });
            if (!char) toastr.warning(t`Couldn't find character ${name}.`, t`Character not found`);

            const member = resolveExpressionMember(char, getLastCharacterMessage());
            const sprite = lastExpression[member?.folder ?? (char ? spriteFolderNameFromCharacter(char) : name)] ?? '';
            return sprite;
        },
        returns: 'the last set expression for the named character.',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Character name - or unique character identifier (avatar key). If not provided, the current character for this chat will be used (does not work in group chats)',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.characters('character'),
            }),
        ],
        helpString: 'Returns the last set expression for the named character.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-list',
        aliases: ['expressions'],
        /** @type {(args: {return: string, filter: string}) => Promise<string>} */
        callback: async (args) => {
            let returnType =
                /** @type {import('../../slash-commands/SlashCommandReturnHelper.js').SlashCommandReturnType} */
                (args.return);

            const list = await getExpressionsList({ filterAvailable: !isFalseBoolean(args.filter) });

            return await slashCommandReturnHelper.doReturn(returnType ?? 'pipe', list, { objectToStringFunc: list => list.join(', ') });
        },
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'return',
                description: 'The way how you want the return value to be provided',
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'pipe',
                enumList: slashCommandReturnHelper.enumList({ allowObject: true }),
                forceEnum: true,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'filter',
                description: 'Filter the list to only include expressions that have available sprites for the current character.',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                enumList: commonEnumProviders.boolean('trueFalse')(),
                defaultValue: 'true',
            }),
        ],
        returns: 'The comma-separated list of available expressions, including custom expressions.',
        helpString: 'Returns a list of available expressions, including custom expressions.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-classify',
        aliases: ['classify'],
        callback: classifyCallback,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'api',
                description: 'The Classifier API to classify with. If not specified, the configured one will be used.',
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: Object.keys(EXPRESSION_API).map(api => new SlashCommandEnumValue(api, null, enumTypes.enum)),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'filter',
                description: 'Filter the list to only include expressions that have available sprites for the current character.',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                enumList: commonEnumProviders.boolean('trueFalse')(),
                defaultValue: 'true',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'prompt',
                description: 'Custom prompt for classification. Only relevant if Classifier API is set to LLM.',
                typeList: [ARGUMENT_TYPE.STRING],
            }),
        ],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'text', [ARGUMENT_TYPE.STRING], true,
            ),
        ],
        returns: 'emotion classification label for the given text',
        helpString: `
            <div>
                Performs an emotion classification of the given text and returns a label.
            </div>
            <div>
                Allows to specify which Classifier API to perform the classification with.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/classify I am so happy today!</code></pre>
                    </li>
                </ul>
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'expression-upload',
        aliases: ['uploadsprite'],
        /** @type {(args: {name: string, label: string, folder: string?, spriteName: string?}, url: string) => Promise<string>} */
        callback: async (args, url) => {
            return await uploadSpriteCommand(args, url);
        },
        returns: 'the resulting sprite name',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'URL of the image to upload',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
            }),
        ],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'name',
                description: 'Character name or avatar key (default is current character)',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'label',
                description: 'Sprite label/expression name',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: localEnumProviders.expressions,
                isRequired: true,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'folder',
                description: 'Override folder to upload into',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'spriteName',
                description: 'Override sprite name to allow multiple sprites per expressions. Has to follow the naming pattern. If unspecified, the label will be used as sprite name.',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
        ],
        helpString: `
            <div>
                Upload a sprite from a URL.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/uploadsprite name=Miruku label=joy /user/images/Miruku/joy.png</code></pre>
                    </li>
                </ul>
            </div>
        `,
    }));

    const getAvailableExpressionsList = (includeMissing = false) => {
        const expressions = getCachedExpressions();

        if (includeMissing && extension_settings.expressions.agentAutoGenerateSprites) {
            return expressions.length ? expressions : [...DEFAULT_EXPRESSIONS, ...(extension_settings.expressions.custom ?? [])].filter(onlyUnique);
        }

        const currentLastMessage = selected_group ? getLastCharacterMessage() : null;
        const spriteFolderName = getSpriteFolderName(currentLastMessage, currentLastMessage?.name);

        if (!spriteCache[spriteFolderName] || expressions.length === 0) {
            return expressions.length === 0 ? DEFAULT_EXPRESSIONS : expressions;
        }

        const available = expressions.filter(label => {
            const expression = spriteCache[spriteFolderName]?.find(x => x.label === label);
            return (expression?.files.length ?? 0) > 0;
        });

        if (available.length === 0) {
            return expressions;
        }
        return available;
    };

    MacrosParser.registerMacro('availableSprites', () => {
        return getAvailableExpressionsList().join(', ');
    }, 'Returns a comma-separated list of expressions that have available sprites for the current character.');

    MacrosParser.registerMacro('availableExpressions', () => {
        return getAvailableExpressionsList(true).join(', ');
    }, 'Returns expression labels, including missing sprites when automatic sprite generation is enabled.');
}
