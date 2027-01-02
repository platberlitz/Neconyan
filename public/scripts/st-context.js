import {
    activateSendButtons,
    addOneMessage,
    appendMediaToMessage,
    callPopup,
    characters,
    chat,
    chat_metadata,
    closeCurrentChat,
    CONNECT_API_MAP,
    create_save,
    deactivateSendButtons,
    doNewChat,
    event_types,
    eventSource,
    extension_prompts,
    extractMessageFromData,
    Generate,
    willRunNativeRoleplayWorkflow,
    generateQuietPrompt,
    getCharacters,
    getCurrentChatId,
    getMaxContextTokens,
    getMaxPromptTokens,
    getRequestHeaders,
    getThumbnailUrl,
    getThumbnailUrlForViewport,
    main_api,
    max_context,
    menu_type,
    messageFormatting,
    name1,
    name2,
    online_status,
    openCharacterChat,
    openStandaloneChat,
    reloadCurrentChat,
    renameChat,
    saveChatConditional,
    saveMetadata,
    saveReply,
    saveSettingsDebounced,
    selectCharacterById,
    sendGenerationRequest,
    sendStreamingRequest,
    sendSystemMessage,
    setExtensionPrompt,
    stopGeneration,
    streamingProcessor,
    substituteParams,
    substituteParamsExtended,
    this_chid,
    updateChatMetadata,
    updateMessageBlock,
    updateMessageMetaBadges,
    updateMessageTokenAccounting,
    printMessages,
    redisplayChat,
    showMoreMessages,
    showNewerMessages,
    clearChat,
    unshallowCharacter,
    deleteLastMessage,
    getCharacterCardFields,
    swipe_right,
    swipe_left,
    generateRaw,
    generateRawData,
    showSwipeButtons,
    hideSwipeButtons,
    deleteMessage,
    refreshSwipeButtons,
    swipe,
    isSwipingAllowed,
    storySwipeBlockReason,
    guardActiveStoryRewrite,
    swipeState,
    ensureMessageMediaIsArray,
    getMediaDisplay,
    getMediaIndex,
    scrollChatToBottom,
    scrollOnMediaLoad,
    getOneCharacter,
    getCharacterSource,
    user_avatar,
    holdServerWrites,
} from '../script.js';
import {
    extension_settings,
    getExtensionManifest,
    ModuleWorkerWrapper,
    openThirdPartyExtensionMenu,
    renderExtensionTemplate,
    renderExtensionTemplateAsync,
    saveMetadataDebounced,
    setExtensionContextGetter,
    UNSET_VALUE,
    writeExtensionField,
    writeExtensionFieldBulk,
} from './extensions.js';
import { groups, openGroupChat, selected_group, unshallowGroupMembers } from './group-chats.js';
import { addLocaleData, getCurrentLocale, t, translate } from './i18n.js';
import { shownError } from './shown-error.js';
import { hideLoader, showLoader } from './loader.js';
import { loader } from './action-loader.js';
import { MacrosParser } from './macros.js';
import { getChatCompletionModel, getChatCompletionSamplerMetadata, oai_settings, promptManager } from './openai.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { power_user, registerDebugFunction } from './power-user.js';
import { getPresetManager } from './preset-manager.js';
import { humanizedDateTime, isMobile, shouldSendOnEnter } from './RossAscends-mods.js';
import { ScraperManager } from './scrapers.js';
import { executeSlashCommands, executeSlashCommandsWithOptions, registerSlashCommand } from './slash-commands.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { tag_map, tags, importTags } from './tags.js';
import { getTextGenServer, textgenerationwebui_settings } from './textgen-settings.js';
import { tokenizers, getTextTokens, getTokenCount, getTokenCountAsync, getTokenizerModel } from './tokenizers.js';
import { ToolManager } from './tool-calling.js';
import { accountStorage } from './util/AccountStorage.js';
import { getCurrentUserHandle } from './user.js';
import { timestampToMoment, uuidv4, importFromExternalUrl } from './utils.js';
import { addGlobalVariable, addLocalVariable, decrementGlobalVariable, decrementLocalVariable, deleteGlobalVariable, deleteLocalVariable, existsGlobalVariable, existsLocalVariable, getGlobalVariable, getLocalVariable, incrementGlobalVariable, incrementLocalVariable, setGlobalVariable, setLocalVariable } from './variables.js';
import { charUpdateAddAuxWorld, convertCharacterBook, createNewWorldInfo, createWorldInfoEntry, getWorldInfoLoadedRevision, getWorldInfoPrompt, loadWorldInfo, reloadEditor, saveWorldInfo, syncWIOriginalDataEntry, updateWorldInfoList, world_info, world_names } from './world-info.js';
import { ChatCompletionService, TextCompletionService } from './custom-request.js';
import { ConnectionManagerRequestService } from './extensions/shared.js';
import { updateReasoningUI, parseReasoningFromString, getReasoningTemplateByName } from './reasoning.js';
import { IGNORE_SYMBOL } from './constants.js';
import { getStandaloneChat } from './standalone-chat-source.js';
import { macros } from './macros/macro-system.js';
import { activeConnectionTakesTemperature } from './generation-temperature.js';
import { withoutThumbnailVersion } from './thumbnail-versions.js';

export function getContext() {
    return {
        accountStorage,
        /** The signed-in account handle; browser-local data uses it as its owner. */
        getCurrentUserHandle,
        get currentUserHandle() {
            return getCurrentUserHandle();
        },
        chat,
        characters,
        groups,
        name1,
        name2,
        userAvatar: user_avatar,
        characterId: this_chid,
        groupId: selected_group,
        chatId: selected_group
            ? groups.find(x => x.id == selected_group)?.chat_id
            : (this_chid === undefined ? getStandaloneChat()?.id : characters[this_chid]?.chat),
        /** Neconyan: the open chat that belongs to no character and no group (a blank Meownuscript story), or null. */
        standaloneStory: getStandaloneChat(),
        getCurrentChatId,
        getRequestHeaders,
        reloadCurrentChat,
        renameChat,
        closeCurrentChat,
        saveSettingsDebounced,
        onlineStatus: online_status,
        maxContext: Number(max_context),
        getMaxContextTokens,
        getMaxPromptTokens,
        chatMetadata: chat_metadata,
        saveMetadataDebounced,
        streamingProcessor,
        eventSource,
        eventTypes: event_types,
        addOneMessage,
        deleteLastMessage,
        deleteMessage,
        generate: Generate,
        willRunNativeRoleplayWorkflow,
        generationSupportsRequestControls: true,
        /**
         * True when `generate` and `generateRaw` send a one-request `temperature` on the active connection
         * (Chat or Text Completion) without a saved profile. A Story passage with `connectionProfileId` takes
         * it on any connection. Server-routed replies without a profile keep the saved temperature; the
         * GENERATION_AFTER_COMMANDS event carries `temperature` only when it is sent.
         */
        get generationTakesRequestTemperature() {
            return activeConnectionTakesTemperature(main_api);
        },
        sendStreamingRequest,
        sendGenerationRequest,
        stopGeneration,
        tokenizers,
        getTextTokens,
        /** @deprecated Use getTokenCountAsync instead */
        getTokenCount,
        getTokenCountAsync,
        extensionPrompts: extension_prompts,
        setExtensionPrompt,
        updateChatMetadata,
        saveChat: saveChatConditional,
        /**
         * Neconyan: call this if your extension keeps a copy of `chat` (all of it or some messages) or of `chatMetadata`
         * across an `await` and may put the copy back and save it. Take it in the same step as the copy, with no `await`
         * in between, and call the function it returns in a `finally` once the copy can no longer be put back, after
         * the save of what you put back has finished. Calling that function again does nothing.
         *
         * Neconyan's server sometimes changes an open chat itself: Mewmory shows hidden messages again, or a reply is
         * written on the server. The page then carries that change into its next save. While any hold is taken it does
         * not, and that save shows 'Chat integrity check failed' as before, so your copy cannot undo the server's change
         * without a word. Keep a hold only as long as the copy may be put back. A hold that is never released lasts
         * until the page is reloaded, for every chat: until then saves show that popup, as they did before Neconyan
         * learnt to catch up. Reading messages, or changing them in place, needs no hold.
         *
         * It protects only extensions that use it. Older versions have no such function:
         * `const release = context.holdServerWrites?.() ?? (() => {});`
         * @returns {() => void}
         */
        holdServerWrites,
        /** Starts a new chat with the open character or group, as the Start new chat menu item does. */
        doNewChat,
        openCharacterChat,
        openStandaloneChat,
        openGroupChat,
        saveMetadata,
        sendSystemMessage,
        activateSendButtons,
        deactivateSendButtons,
        saveReply,
        substituteParams,
        substituteParamsExtended,
        SlashCommandParser,
        SlashCommand,
        SlashCommandArgument,
        SlashCommandNamedArgument,
        SlashCommandEnumValue,
        ARGUMENT_TYPE,
        executeSlashCommandsWithOptions,
        /** @deprecated Use SlashCommandParser.addCommandObject() instead */
        registerSlashCommand,
        /** @deprecated Use executeSlashCommandWithOptions instead */
        executeSlashCommands,
        timestampToMoment,
        /** @deprecated Handlebars for extensions are no longer supported. */
        registerHelper: () => { },
        /** @deprecated Use `macros.register(name, { handler, description })` from scripts/macros/macro-system.js instead. */
        registerMacro: MacrosParser.registerMacro.bind(MacrosParser),
        /** @deprecated Use `macros.registry.unregisterMacro(name)` from scripts/macros/macro-system.js instead. */
        unregisterMacro: MacrosParser.unregisterMacro.bind(MacrosParser),
        registerFunctionTool: ToolManager.registerFunctionTool.bind(ToolManager),
        unregisterFunctionTool: ToolManager.unregisterFunctionTool.bind(ToolManager),
        isToolCallingSupported: ToolManager.isToolCallingSupported.bind(ToolManager),
        canPerformToolCalls: ToolManager.canPerformToolCalls.bind(ToolManager),
        ToolManager,
        registerDebugFunction,
        /** @deprecated Use renderExtensionTemplateAsync instead. */
        renderExtensionTemplate,
        renderExtensionTemplateAsync,
        registerDataBankScraper: ScraperManager.registerDataBankScraper.bind(ScraperManager),
        /** @deprecated Use callGenericPopup or Popup instead. */
        callPopup,
        callGenericPopup,
        /** @deprecated Use loader.show instead. */
        showLoader,
        /** @deprecated Use loader.hide instead. */
        hideLoader,
        mainApi: main_api,
        guardActiveStoryRoute: guardActiveStoryRewrite,
        extensionSettings: extension_settings,
        get vectors() {
            return globalThis.SillyTavern?.vectors ?? null;
        },
        get rag() {
            return globalThis.SillyTavern?.rag ?? null;
        },
        ModuleWorkerWrapper,
        getTokenizerModel,
        generateQuietPrompt,
        generateRaw,
        generateRawData,
        writeExtensionField,
        writeExtensionFieldBulk,
        getThumbnailUrl,
        getThumbnailUrlForViewport: (type, file, t = false) => withoutThumbnailVersion(getThumbnailUrlForViewport(type, file, t)),
        selectCharacterById,
        messageFormatting,
        shouldSendOnEnter,
        isMobile,
        t,
        translate,
        shownError,
        getCurrentLocale,
        addLocaleData,
        tags,
        tagMap: tag_map,
        menuType: menu_type,
        createCharacterData: create_save,
        /** @deprecated Legacy snake-case naming, compatibility with old extensions */
        event_types: event_types,
        Popup,
        POPUP_TYPE,
        POPUP_RESULT,
        promptManager,
        chatCompletionSettings: oai_settings,
        textCompletionSettings: textgenerationwebui_settings,
        powerUserSettings: power_user,
        worldInfoSettings: world_info,
        getCharacters,
        getOneCharacter,
        getCharacterCardFields,
        getCharacterSource,
        importFromExternalUrl,
        importTags,
        uuidv4,
        humanizedDateTime,
        updateMessageBlock,
        updateMessageMetaBadges,
        updateMessageTokenAccounting,
        redisplayChat,
        showMoreMessages,
        showNewerMessages,
        appendMediaToMessage,
        ensureMessageMediaIsArray,
        getMediaDisplay,
        getMediaIndex,
        scrollChatToBottom,
        scrollOnMediaLoad,
        macros,
        loader,
        swipe: {
            left: swipe_left,
            right: swipe_right,
            to: swipe,
            show: showSwipeButtons,
            hide: hideSwipeButtons,
            refresh: refreshSwipeButtons,
            isAllowed: isSwipingAllowed,
            storyBlockReason: storySwipeBlockReason,
            state: () => swipeState,
        },
        variables: {
            local: {
                get: getLocalVariable,
                set: setLocalVariable,
                del: deleteLocalVariable,
                add: addLocalVariable,
                inc: incrementLocalVariable,
                dec: decrementLocalVariable,
                has: existsLocalVariable,
            },
            global: {
                get: getGlobalVariable,
                set: setGlobalVariable,
                del: deleteGlobalVariable,
                add: addGlobalVariable,
                inc: incrementGlobalVariable,
                dec: decrementGlobalVariable,
                has: existsGlobalVariable,
            },
        },
        // Neconyan: Pathfinder and Companion lorebook writes use the core APIs through extension context.
        loadWorldInfo,
        getWorldInfoLoadedRevision,
        charUpdateAddAuxWorld,
        createNewWorldInfo,
        createWorldInfoEntry,
        saveWorldInfo,
        syncWIOriginalDataEntry,
        reloadWorldInfoEditor: reloadEditor,
        updateWorldInfoList,
        convertCharacterBook,
        getWorldInfoPrompt,
        getWorldInfoNames: () => Array.isArray(world_names) ? [...world_names] : [],
        CONNECT_API_MAP,
        getTextGenServer,
        extractMessageFromData,
        getPresetManager,
        getChatCompletionModel,
        getChatCompletionSamplerMetadata: (settings, model) => structuredClone(getChatCompletionSamplerMetadata(settings, model)),
        printMessages,
        clearChat,
        ChatCompletionService,
        TextCompletionService,
        ConnectionManagerRequestService,
        updateReasoningUI,
        parseReasoningFromString,
        getReasoningTemplateByName,
        unshallowCharacter,
        unshallowGroupMembers,
        getExtensionManifest,
        openThirdPartyExtensionMenu,
        symbols: {
            ignore: IGNORE_SYMBOL,
        },
        constants: {
            unset: UNSET_VALUE,
        },
    };
}

setExtensionContextGetter(getContext);

export default getContext;
